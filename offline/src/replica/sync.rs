use super::*;
use merge::Aliases;
use std::collections::VecDeque;

const FIRST_SYNC_FORMAT: i64 = 9;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Removed {
    items: Vec<Uuid>,
    lists: Vec<Uuid>,
    views: Vec<Uuid>,
    tags: Vec<Uuid>,
    settings: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pull {
    #[serde(rename = "protocol")]
    _protocol: i64,
    format: i64,
    device_id: Uuid,
    epoch: Uuid,
    after: Option<i64>,
    seq: i64,
    alarm_seq: i64,
    complete: bool,
    removed: Removed,
    #[serde(flatten)]
    data: Data,
}

impl Pull {
    fn read(arg: Value) -> Result<Self> {
        if arg.get("after").is_none() {
            return Err(Error::invalid("Missing snapshot cursor."));
        }
        let incompatible =
            || Error::new("wrong_format", "Update Planner before syncing this plan.");
        // The protocol versions the wire and command contract. The format number is
        // the SQL migration watermark. It may advance without changing the
        // protocol, but a changed watermark always requires a full pull.
        // Compare it first, so an older record shape still says which side to update.
        let protocol = arg["protocol"].as_i64().ok_or_else(incompatible)?;
        check_sync_protocol(protocol, SYNC_PROTOCOL)?;
        let pull: Pull = serde_json::from_value(arg).map_err(|_| incompatible())?;
        if pull.format < FIRST_SYNC_FORMAT {
            return Err(incompatible());
        }
        if pull.format > FIRST_SYNC_FORMAT {
            // Reject unknown settings even while no user edits are queued.
            // All record types and the envelope reject unknown fields, so
            // upgrading storage cannot silently strip planning data.
            let mut settings = Data::default();
            for (k, value) in &pull.data.settings {
                if k != OVERRIDES {
                    changes::preference(
                        &mut settings,
                        pull.device_id,
                        changes::Preference {
                            key: k.clone(),
                            previous: Value::Null,
                            value: value.clone(),
                        },
                    )
                    .map_err(|_| incompatible())?;
                }
            }
            for key in &pull.removed.settings {
                if key != OVERRIDES {
                    changes::stored_preference(pull.device_id, key).map_err(|_| incompatible())?;
                }
            }
        }
        if !pull.complete
            || pull.seq < 1
            || pull.alarm_seq > pull.seq
            || pull.device_id.is_nil()
            || pull.epoch.is_nil()
            || pull
                .data
                .settings
                .keys()
                .chain(&pull.removed.settings)
                .any(|k| k.starts_with("device/"))
        {
            return Err(Error::invalid("Incomplete or invalid download."));
        }
        Ok(pull)
    }

    fn apply(self, mut data: Data) -> Result<Data> {
        let full = self.after.is_none();
        if full {
            data = Data::default();
        }
        macro_rules! merge {
            ($rows:ident) => {{
                let mut ids = BTreeSet::new();
                for id in self.removed.$rows {
                    if full || !ids.insert(id) {
                        return Err(Error::invalid("Unexpected deletion."));
                    }
                }
                for record in &self.data.$rows {
                    if !(1..=self.seq).contains(&record.revision) || !ids.insert(record.id) {
                        return Err(Error::invalid("Invalid or repeated record."));
                    }
                }
                data.$rows.retain(|r| !ids.contains(&r.id));
                data.$rows.extend(self.data.$rows);
            }};
        }
        if self
            .data
            .items
            .iter()
            .flat_map(|i| {
                let plans = i.plans.iter().map(|p| p.revision);
                plans.chain(i.checklist.iter().map(|s| s.revision))
            })
            .any(|revision| !(1..=self.seq).contains(&revision))
        {
            return Err(Error::invalid("Invalid plan or checklist revision."));
        }
        merge!(lists);
        merge!(tags);
        merge!(views);
        merge!(items);
        for key in self.removed.settings {
            if full || self.data.settings.contains_key(&key) {
                return Err(Error::invalid("Unexpected settings deletion."));
            }
            data.settings.remove(&key);
        }
        data.settings.extend(self.data.settings);
        if !data.settings.contains_key("zone") {
            return Err(Error::invalid("Missing calendar zone."));
        }
        db::normalize(&mut data);
        changes::validate(&data)?;
        Ok(data)
    }
}

// Revision numbers belong to their own replica. Compare all other fields,
// including generated IDs, order, completion history and creation times.
fn same_rows(expected: &Data, mut received: Data) -> bool {
    rules::stamp(expected, &mut received, 1).is_ok() && *expected == received
}

impl State {
    pub(super) fn bootstrap(arg: Value) -> Result<Self> {
        let pull = Pull::read(arg)?;
        if pull.after.is_some() {
            return Err(Error::invalid(
                "Download a complete plan before opening it.",
            ));
        }
        let (device_id, epoch, format, seq) = (pull.device_id, pull.epoch, pull.format, pull.seq);
        let data = pull.apply(Data::default())?;
        Ok(Self {
            device_id,
            epoch,
            format: Some(format),
            after: Some(seq),
            base: Some(data.clone()),
            ..Self::new(data, seq)?
        })
    }

    pub(super) fn pull(&mut self, arg: Value, now: DateTime<Utc>) -> Result<()> {
        let pull = Pull::read(arg)?;
        if self.base.is_none() || self.device_id != pull.device_id || self.epoch != pull.epoch {
            return Err(Error::new(
                "wrong_epoch",
                "This download belongs to another plan or pairing.",
            ));
        }
        if self.after.is_some_and(|seq| seq > pull.seq)
            || self.format.is_some_and(|format| format > pull.format)
        {
            return Err(Error::new(
                "rollback",
                "The server is behind the phone's last sync.",
            ));
        }
        if pull.after.is_some() && (self.after != pull.after || self.format != Some(pull.format)) {
            return Err(Error::new(
                "stale_cursor",
                "Fetch from this phone's last complete cursor.",
            ));
        }
        let mut confirmed = None;
        if let Some(attempt) = self.flight.take() {
            let Some(receipt) = attempt.accepted else {
                return Err(conflict(
                    "Check the outstanding save before downloading changes.",
                ));
            };
            if pull.seq < receipt.seq {
                return Err(Error::new(
                    "rollback",
                    "The server has not included a confirmed edit.",
                ));
            }
            // With no outside changes, the working plan already contains the
            // result of applying the remaining batches to this acknowledged
            // prefix. Never reuse it across a review, undo, import, reminder
            // expiry or schedule decision. Check both images after validation.
            if receipt.undoable
                && pull.after == pull.seq.checked_sub(1)
                && pull.seq == receipt.seq
                && self.queue.len() >= 3
                && self.queue[0].id == attempt.action_id
                && self.queue.iter().all(|a| {
                    a.action == "batch"
                        && a.conflict.is_none()
                        && a.blocked_by.is_none()
                        && a.before.settings.is_empty()
                        && a.proposed.settings.is_empty()
                })
            {
                confirmed = Some(self.queue.remove(0));
            } else {
                self.queue.retain(|a| a.id != attempt.action_id);
            }
            if !receipt.undoable {
                self.queue.retain(|a| {
                    a.action != "undo" || a.body["undo_id"] != json!(attempt.operation_id)
                });
                if self
                    .undo
                    .as_ref()
                    .is_some_and(|u| u.action.id == attempt.action_id)
                {
                    self.undo = None;
                }
            }
        } else if pull.after == Some(pull.seq) && self.queue.is_empty() {
            return Ok(());
        }
        self.trim_receipts();
        self.generation = self.next()?.max(pull.seq);
        self.after = Some(pull.seq);
        self.format = Some(pull.format);
        let prior = self.base.take().unwrap();
        let next = pull.apply(prior.clone())?;
        if let Some(action) = confirmed
            && same_rows(&action.before, merge::difference(&prior, &next))
            && same_rows(&action.proposed, merge::difference(&next, &prior))
        {
            self.base = Some(next);
            return Ok(());
        }
        for a in &mut self.queue {
            a.rekey_routine(&prior, &next);
            if a.conflict.is_some() || a.blocked_by.is_some() {
                checklist::remember_order(a, &prior, &next);
            }
        }
        self.base = Some(next);
        self.replay(now)
    }

    /// Replay in save order. Block only the intents that depend on an
    /// unresolved edit. An edit to a different placement can still be sent.
    pub(super) fn replay(&mut self, now: DateTime<Utc>) -> Result<()> {
        let base = self
            .base
            .as_ref()
            .ok_or_else(|| Error::invalid("Not paired."))?;
        let mut data = base.clone();
        let mut aliases = Aliases::default();
        let mut positioned = merge::ReplayOrders::new();
        let mut blocked = Vec::<(usize, merge::Dependencies)>::new();
        let mut rest = VecDeque::from(std::mem::take(&mut self.queue));
        while let Some(mut a) = rest.pop_front() {
            a.remap(&aliases);
            let neighbors = a.rebase_orders(base, &data, &aliases, &positioned);
            if a.expired(now) || a.obsolete_dismissal(&data, now) {
                if self.flight.as_ref().is_some_and(|f| f.action_id == a.id) {
                    // Its receipt decides. Show the time it was sent with.
                    a.keep(&mut data, self.generation);
                    self.queue.push(a);
                } else {
                    // Nothing is left to choose, even after a conflict.
                    alerts::relink(&a, rest.make_contiguous(), &data);
                }
                continue;
            }
            let mut dependency = (!blocked.is_empty()).then(|| a.dependencies());
            a.blocked_by = None;
            let mut removed = false;
            if let Some(own) = &dependency {
                let waiting = || {
                    blocked
                        .iter()
                        .map(|(i, prior)| (&self.queue[*i], &prior.steps))
                };
                let shared = waiting()
                    .find_map(|(prior, changes)| {
                        checklist::share_removed(&own.steps, changes, &data).then_some(prior)
                    })
                    .or_else(|| checklist::arranged_around(&a, &own.steps, waiting(), &data));
                removed = shared.is_some();
                a.blocked_by = blocked
                    .iter()
                    .find(|(_, prior)| own.depends_on(prior))
                    .map(|(i, _)| self.queue[*i].id)
                    .or_else(|| shared.map(|prior| prior.id));
            }
            if removed
                || a.snooze_conflict()
                || a.conflict
                    .as_ref()
                    .is_some_and(|e| e.code == "day_entry_exists")
            {
                // Recheck against the latest trigger. A matching time, a
                // dismissal or a removed source leaves nothing to review.
                // A competing Day entry may also have moved off this date.
                a.conflict = None;
            }
            if a.blocked_by.is_none() && a.conflict.is_none() {
                // Coalescing may change the action's IDs or steps. Cache
                // the final dependencies only if it enters review.
                dependency = None;
                let result = (|| {
                    a.check_replayed_orders(&data, &positioned)?;
                    a.aliases(&data, &mut aliases, false)?;
                    let Some(body) = a.body_for(&data, now, false)? else {
                        return Ok(None);
                    };
                    let next = a.apply_to(&data, self.device_id, self.generation, now, body)?;
                    Ok(Some(next))
                })();
                if result.is_ok() {
                    positioned.extend(neighbors);
                    positioned.extend(
                        a.replayed_positions()
                            .map(|key| (key, merge::ReplayOrder::Known)),
                    );
                }
                match result {
                    Ok(None) => {
                        if self.undo.as_ref().is_some_and(|u| u.action.id == a.id) {
                            self.undo = None;
                        }
                        continue;
                    }
                    Ok(Some(next)) => {
                        if let Some(undo) = self.undo.as_mut().filter(|u| u.action.id == a.id) {
                            undo.action =
                                Action::new(a.id, a.action.clone(), a.body.clone(), &data, &next);
                        }
                        data = next;
                    }
                    Err(problem) => a.conflict = Some(problem),
                }
            }
            // Only the phone's final choice belongs in review. A later
            // snooze or dismissal replaces the time it was made against.
            if a.snooze_conflict()
                && self.flight.as_ref().is_none_or(|f| f.action_id != a.id)
                && alerts::relink(&a, rest.make_contiguous(), &data)
            {
                continue;
            }
            // This is the plan a review of the change would start from.
            a.limit = a.conflict.as_ref().and_then(|_| a.history_limit(&data));
            if a.conflict.is_some() || a.blocked_by.is_some() {
                blocked.push((
                    self.queue.len(),
                    dependency.unwrap_or_else(|| a.dependencies()),
                ));
            }
            self.queue.push(a);
        }
        // A display-only group must never influence validation or order
        // calculations for commands which can be sent independently.
        for (i, _) in blocked {
            self.queue[i].waiting(&mut data, self.epoch, self.generation);
        }
        // Preserve the edit version of unchanged rows across a pull. Even
        // when server revisions coincide with earlier phone generations, a
        // changed record always receives a new local version.
        rules::stamp(&self.working, &mut data, self.generation)?;
        self.replace_working(data);
        Ok(())
    }

    /// Retire expired snoozes and obsolete dismissals. Leaving them under
    /// review would ask for a decision without effect and hold back edits.
    pub(super) fn settle(&mut self, now: DateTime<Utc>) -> Result<()> {
        let over = |a: &Action| {
            (a.conflict.is_some() || a.blocked_by.is_some())
                && (a.expired(now)
                    || self
                        .base
                        .as_ref()
                        .is_some_and(|data| a.obsolete_dismissal(data, now)))
        };
        let rang = |a: &Action| {
            a.conflict.is_some()
                && self
                    .base
                    .as_ref()
                    .and_then(|data| a.competing_snooze(data))
                    .is_some_and(|at| at <= now.timestamp_millis())
        };
        if !self.queue.iter().any(|a| over(a) || rang(a)) {
            return Ok(());
        }
        self.generation = self.next()?;
        if self.base.is_some() {
            return self.replay(now);
        }
        // A detached copy keeps its differences for review but has no server
        // plan to rebuild from. Its working plan already stands by itself.
        self.queue.retain(|a| !over(a));
        Ok(())
    }

    pub(super) fn attempt(&mut self, now: DateTime<Utc>) -> Result<Value> {
        self.settle(now)?;
        while let Some(base) = &self.base {
            let Some(index) = self
                .queue
                .iter()
                .position(|a| a.conflict.is_none() && a.blocked_by.is_none())
            else {
                break;
            };
            let a = &self.queue[index];
            let body = match a.body_for(base, now, false) {
                Ok(Some(body)) => body,
                result => {
                    // A fresh attempt is against confirmed state alone. If
                    // that invalidates an intent, quarantine it durably and
                    // re-evaluate dependents before choosing another action.
                    if let Err(problem) = result {
                        self.queue[index].conflict = Some(problem);
                    } else {
                        if self
                            .undo
                            .as_ref()
                            .is_some_and(|undo| undo.action.id == a.id)
                        {
                            self.undo = None;
                        }
                        let retired = self.queue.remove(index);
                        if retired.expired(now) {
                            alerts::relink(&retired, &mut self.queue[index..], base);
                        }
                    }
                    self.generation = self.next()?;
                    self.replay(now)?;
                    continue;
                }
            };
            let operation_id = Uuid::new_v4();
            let bytes = json!({
                "protocol":SYNC_PROTOCOL,"epoch":self.epoch,"after":self.after,"format":self.format,
                "operation_id":operation_id,"action":a.action,"body":body,
            })
            .to_string();
            if let Some(undo) = self.undo.as_mut().filter(|u| u.action.id == a.id) {
                undo.operation_id = Some(operation_id);
            }
            self.flight = Some(Attempt {
                action_id: a.id,
                operation_id,
                bytes: bytes.clone(),
                accepted: None,
            });
            return Ok(Value::String(bytes));
        }
        Ok(Value::Null)
    }

    pub(super) fn receipt(&mut self, arg: Value, now: DateTime<Utc>) -> Result<()> {
        let Some(mut attempt) = self.flight.take() else {
            return Err(conflict("No outstanding save."));
        };
        if uuid(&arg["operation_id"])? != attempt.operation_id || attempt.accepted.is_some() {
            return Err(conflict("This reply belongs to an earlier save."));
        }
        if !arg["error"].is_null() {
            let problem: Error = parse(arg["error"].clone())?;
            if problem.retryable
                || matches!(
                    problem.code.as_str(),
                    "wrong_epoch"
                        | "rollback"
                        | "unauthorized"
                        | "operation_mismatch"
                        | "internal"
                        | "storage_error"
                        | "serialization_error"
                        | "invalid_record"
                )
            {
                return Err(problem);
            }
            let undo_id = json!(attempt.operation_id);
            if self
                .queue
                .iter()
                .any(|a| a.action == "undo" && a.body["undo_id"] == undo_id)
            {
                // Undo raced with a transmission that provably did not commit.
                self.queue.retain(|a| {
                    a.id != attempt.action_id
                        && !(a.action == "undo" && a.body["undo_id"] == undo_id)
                });
            } else {
                if let Some(undo) = self
                    .undo
                    .as_mut()
                    .filter(|u| u.action.id == attempt.action_id)
                {
                    undo.operation_id = None;
                }
                if !matches!(
                    problem.code.as_str(),
                    "stale_head" | "cancelled" | "wrong_format"
                ) {
                    let action = self
                        .queue
                        .iter_mut()
                        .find(|a| a.id == attempt.action_id)
                        .ok_or_else(|| conflict("Missing action."))?;
                    if !action.expired(now) {
                        action.conflict = Some(problem);
                    }
                }
            }
            self.generation = self.next()?;
            self.replay(now)?;
        } else {
            let receipt: Receipt = parse(arg["receipt"].clone())?;
            if Some(receipt.seq) < self.after {
                return Err(Error::new("rollback", "Invalid save sequence."));
            }
            attempt.accepted = Some(receipt);
            self.flight = Some(attempt);
        }
        Ok(())
    }

    pub(super) fn join(&mut self, mut remote: Self, arg: &Value) -> Result<()> {
        if self
            .queue
            .iter()
            .any(|a| a.conflict.is_some() || a.blocked_by.is_some())
        {
            return Err(conflict(
                "Resolve the phone's outstanding differences before importing.",
            ));
        }
        let additions = import::build(&self.working, &remote.working, arg, self.recovery.as_ref())?;
        remote.generation = remote.generation.max(self.generation) + 1;
        let next = import::merge(
            &remote.working,
            &additions,
            remote.device_id,
            remote.generation,
        )?;
        if next != remote.working {
            remote.queue.push(Action::new(
                Uuid::new_v4(),
                "import".into(),
                json!(additions),
                &remote.working,
                &next,
            ));
        }
        remote.working = next;
        remote.alarm_generation = remote.generation;
        *self = remote;
        Ok(())
    }
}
