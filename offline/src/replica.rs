//! A transition takes the last committed phone state and returns its replacement.
//! Java writes that replacement in one SQLite transaction before exposing the
//! result, issuing network I/O or scheduling alarms. Failed transitions publish
//! nothing. Server cursors, local generations and delivery IDs are independent.
use crate::{batch, changes, commands, db, import, model::*, registry::Context, rules, time};
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

mod actions;
mod alerts;
mod checklist;
mod completions;
#[cfg(test)]
mod list_tests;
mod merge;
mod sync;
#[cfg(test)]
mod tests;
mod upgrade;

const VERSION: i64 = 4;
const OVERRIDES: &str = "reminder_overrides";

#[derive(Serialize, Deserialize)]
struct State {
    version: i64,
    device_id: Uuid,
    epoch: Uuid,
    format: Option<i64>,
    after: Option<i64>,
    generation: i64,
    // Existing phone copies start tracking schedule changes on their next save.
    #[serde(default)]
    alarm_generation: i64,
    base: Option<Data>,
    recovery: Option<Data>,
    // Preserve the last confirmed server cursor even after detach issues
    // a fresh private identity. A restored server may have lost those edits.
    recovery_origin: Option<(Uuid, i64)>,
    working: Data,
    queue: Vec<Action>,
    flight: Option<Attempt>,
    undo: Option<Undo>,
    receipts: BTreeMap<Uuid, LocalReceipt>,
}

#[derive(Serialize, Deserialize)]
struct Attempt {
    action_id: Uuid,
    operation_id: Uuid,
    // Send these bytes on every retry, even after upgrading the app.
    bytes: String,
    accepted: Option<Receipt>,
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    seq: i64,
    undoable: bool,
}

#[derive(Serialize, Deserialize)]
struct LocalReceipt {
    input: String,
    /// The whole reply. A repeated request must not lose any of it.
    result: Value,
}

#[derive(Serialize, Deserialize)]
struct Undo {
    action: Action,
    operation_id: Option<Uuid>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Action {
    id: Uuid,
    action: String,
    body: Value,
    // Only affected records, including full parent records for changed plans.
    before: Data,
    proposed: Data,
    conflict: Option<Error>,
    blocked_by: Option<Uuid>,
    // Review replaced a conditional append with an explicit note rewrite.
    // The accepted address, including an empty one, is in before.items.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reviewed_note: Option<Uuid>,
    // Checklist order by task, kept only while a removed step may come back.
    #[serde(skip_serializing_if = "Option::is_none")]
    confirmed: Option<BTreeMap<Uuid, Vec<Uuid>>>,
    /// Why a review can only keep the server's history or save a copy.
    limit: Option<completions::Limit>,
}

fn parse<T: DeserializeOwned>(v: Value) -> Result<T> {
    serde_json::from_value(v).map_err(|_| Error::invalid("Invalid data for this operation."))
}

fn uuid(v: &Value) -> Result<Uuid> {
    let id: Uuid = parse(v.clone())?;
    if id.is_nil() {
        return Err(Error::invalid("Missing identifier."));
    }
    Ok(id)
}

fn conflict(reason: &str) -> Error {
    Error::new("conflict", reason)
}

fn instant(v: &Value) -> Result<DateTime<Utc>> {
    v.as_i64()
        .and_then(DateTime::from_timestamp_millis)
        .ok_or_else(|| Error::invalid("Invalid time."))
}

impl State {
    fn new(mut data: Data, generation: i64) -> Result<Self> {
        db::normalize(&mut data);
        changes::validate(&data)?;
        Ok(Self {
            version: VERSION,
            device_id: Uuid::new_v4(),
            epoch: Uuid::new_v4(),
            format: None,
            after: None,
            generation,
            alarm_generation: generation,
            base: None,
            recovery: None,
            recovery_origin: None,
            working: data,
            queue: Vec::new(),
            flight: None,
            undo: None,
            receipts: BTreeMap::new(),
        })
    }

    fn init(zone: &Value) -> Result<Self> {
        let data = Data {
            lists: vec![List {
                id: Uuid::new_v4(),
                name: "Inbox".into(),
                revision: 1,
                ..List::default()
            }],
            settings: BTreeMap::from([("zone".into(), zone.clone())]),
            ..Data::default()
        };
        Self::new(data, 1)
    }

    fn next(&self) -> Result<i64> {
        self.generation
            .checked_add(1)
            .ok_or_else(|| Error::invalid("Local revision overflow."))
    }

    fn status(&self) -> Value {
        let conflicts: Vec<_> = self
            .queue
            .iter()
            .filter_map(|a| {
                let problem = a.conflict.as_ref()?;
                let base = self.base.as_ref().unwrap_or(&self.working);
                let current = a.project(base);
                let order = a.day_move_summary(base);
                let fields = a.fields();
                let later_snooze = a.competing_snooze(base)
                    .filter(|at| a.body["until"].as_i64().is_some_and(|mine| mine < *at));
                let limit = match self.base {
                    Some(_) => a.limit,
                    None => a.history_limit(&self.working),
                };
                Some(json!({
                    "id":a.id,"action":a.action,"title":a.title(),"reason":problem.message,"code":problem.code,
                    "original":a.before,"phone":a.proposed,"server":current,
                    "fields":fields,"order_summary":order,"limit":limit,"later_snooze":later_snooze,"waiting_list":self.waiting_list(),"review_seq":self.generation,
                }))
            })
            .collect();
        json!({
            "mode":if self.base.is_some() {"paired"} else {"local"},
            "device_id":self.device_id, "seq":self.generation,"generation":self.generation,"alarm_seq":self.alarm_generation,
            // A receipt can confirm a revision newer than the last complete pull.
            // Keep that lower bound separate from the incremental pull cursor.
            "confirmed":self.after.max(self.flight.as_ref().and_then(|f| f.accepted.as_ref()).map(|r| r.seq)),
            "after":self.after,"epoch":self.epoch,"format":self.format,"protocol":SYNC_PROTOCOL,
            "pending":self.queue.len(),
            "blocked":self.queue.iter().filter(|a| a.blocked_by.is_some()).count(),
            "conflicts":conflicts,
            "in_flight":self.flight.as_ref().is_some_and(|f|f.accepted.is_none()),
            "awaiting_pull":self.flight.as_ref().is_some_and(|f|f.accepted.is_some()),
            "undo_id":self.undo.as_ref().map(|u| u.action.id),
        })
    }

    fn alarms(&self, now: DateTime<Utc>, arg: &Value) -> Result<Value> {
        let from = arg.get("from").map(instant).transpose()?.unwrap_or(now);
        let active: Vec<alerts::Shown> = arg
            .get("active")
            .cloned()
            .map(parse)
            .transpose()?
            .unwrap_or_default();
        let through = now
            .checked_add_signed(Duration::days(30))
            .ok_or_else(|| Error::invalid("Invalid time."))?;
        Ok(json!({
            "alarm_seq":self.alarm_generation,"enabled":self.working.enabled(),"through":through.timestamp_millis(),
            "alarms":self.alarm_rows(from,through,now,&active)
        }))
    }
}

#[derive(Deserialize)]
struct Request {
    now: i64,
    state: Option<State>,
    op: String,
    arg: Value,
}

// Only a plan from an earlier version is converted through a JSON tree. It
// stays as saved until the next change is written.
fn request(bytes: &[u8]) -> Result<Request> {
    let unreadable = |_| {
        Error::new(
            "invalid_record",
            "Cannot read this plan. Keep the original and check the app version.",
        )
    };
    let current = serde_json::from_slice::<Request>(bytes);
    if let Ok(request) = &current
        && request
            .state
            .as_ref()
            .is_none_or(|s| !(1..VERSION).contains(&s.version))
    {
        return current.map_err(unreadable);
    }
    let mut saved: Value = serde_json::from_slice(bytes).map_err(unreadable)?;
    if !saved["state"]["version"]
        .as_i64()
        .is_some_and(|v| (1..VERSION).contains(&v))
    {
        return current.map_err(unreadable);
    }
    upgrade::state(&mut saved["state"]);
    serde_json::from_value(saved).map_err(unreadable)
}

#[derive(Serialize)]
struct Header<T> {
    result: T,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<Value>,
}

#[derive(Serialize)]
struct Snapshot {
    device_id: Uuid,
    epoch: Uuid,
    seq: i64,
    alarm_seq: i64,
    undo_id: Option<Uuid>,
    #[serde(flatten)]
    data: Data,
}

fn frame<T: Serialize>(result: T, state: Option<State>) -> Result<Vec<u8>> {
    let fail = |_| Error::new("serialization_error", "Could not store the plan.");
    let header = Header {
        result,
        status: state.as_ref().map(State::status),
    };
    let mut bytes = serde_json::to_vec(&header).map_err(fail)?;
    if let Some(state) = state {
        bytes.push(b'\n');
        serde_json::to_writer(&mut bytes, &state).map_err(fail)?;
    }
    Ok(bytes)
}

/// The caller writes the second frame into SQLite. Encode and decode the
/// large private state directly, without a JSON value tree for each record.
pub fn run_bytes(bytes: &[u8]) -> Result<Vec<u8>> {
    let Request {
        state,
        op,
        now,
        mut arg,
    } = request(bytes)?;
    let now =
        DateTime::from_timestamp_millis(now).ok_or_else(|| Error::invalid("Invalid time."))?;
    if !arg.is_object() {
        return Err(Error::invalid("Expected an object."));
    }
    let Some(mut state) = state else {
        let state = match op.as_str() {
            "init" => State::init(&arg["zone"])?,
            "pull" => State::bootstrap(arg)?,
            _ => return Err(Error::invalid("No plan is open.")),
        };
        return frame(Value::Null, Some(state));
    };
    if state.version == 2 {
        upgrade::day_reorders(&mut state);
    }
    if state.version == 3 {
        state.version = VERSION;
    }
    if state.version != VERSION {
        return Err(Error::new(
            "wrong_format",
            "Update Planner to read this plan.",
        ));
    }
    if state.alarm_generation == 0 {
        state.alarm_generation = state.generation;
    }
    let result = match op.as_str() {
        "status" => return frame(state.status(), None),
        "snapshot" => {
            state.working.settings.remove(OVERRIDES);
            return frame(
                Snapshot {
                    device_id: state.device_id,
                    epoch: state.epoch,
                    seq: state.generation,
                    alarm_seq: state.alarm_generation,
                    undo_id: state.undo.map(|u| u.action.id),
                    data: state.working,
                },
                None,
            );
        }
        "alarms" => return frame(state.alarms(now, &arg)?, None),
        "alert" => return frame(state.alert(arg, now)?, None),
        "alert_action" => state.alert_action(arg, now)?,
        "edit" => state.edit(arg, now)?,
        "pull" => {
            state.pull(arg, now)?;
            Value::Null
        }
        "attempt" => {
            if let Some(f) = &state.flight {
                return frame(f.accepted.is_none().then_some(&f.bytes), None);
            }
            let prior = state.generation;
            let result = state.attempt(now)?;
            if result.is_null() && state.generation == prior {
                return frame(result, None);
            }
            result
        }
        "receipt" => {
            state.receipt(arg, now)?;
            Value::Null
        }
        "resolve" => {
            state.resolve(&arg, now)?;
            Value::Null
        }
        "detach" => {
            state.detach()?;
            Value::Null
        }
        "preview" | "import" => {
            if state.base.is_some() {
                return Err(Error::invalid("Only a phone-only copy can be imported."));
            }
            arg["local_seq"] = json!(state.generation);
            arg["now"] = json!(now.timestamp_millis());
            let remote = State::bootstrap(arg["remote"].clone())?;
            arg["review_confirmed"] = json!(
                state.recovery.is_some()
                    && state.recovery_origin.is_none_or(
                        |(epoch, seq)| remote.epoch != epoch || remote.after < Some(seq)
                    )
            );
            if op == "preview" {
                return frame(
                    import::preview(
                        &state.working,
                        &remote.working,
                        &arg,
                        state.recovery.as_ref(),
                    )?,
                    None,
                );
            }
            state.join(remote, &arg)?;
            Value::Null
        }
        _ => return Err(Error::invalid("Unknown offline operation.")),
    };
    frame(result, Some(state))
}

// The JNI adapter calls run_bytes directly.
#[cfg(test)]
pub fn run(request: Value) -> Result<Value> {
    let bytes = run_bytes(request.to_string().as_bytes())?;
    let mut frames = bytes.split(|b| *b == b'\n');
    let mut response: Value = serde_json::from_slice(frames.next().unwrap()).unwrap();
    if let Some(state) = frames.next() {
        response["state"] = serde_json::from_slice(state).unwrap();
    }
    Ok(response)
}
