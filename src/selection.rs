//! A pairing's current window can answer a read, or leave its last selection
//! when the owner switches apps. Neither action writes to the plan or sync log.
use crate::{
    auth::{self, Channel, Key},
    db::{self, Database},
    model::{Error, Result},
    queries::fold,
    registry::{self, Tool},
};
use chrono::{DateTime, NaiveDate, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::Row;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::watch;
use uuid::Uuid;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    /// Pairing name or UUID. Omit to find the only device with selected tasks.
    device: Option<String>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Action {
    Reply,
    Leave,
    Return,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Report {
    source: Uuid,
    action: Action,
    sequence: u64,
    request_id: Option<Uuid>,
    tasks: Vec<Uuid>,
    day: Option<NaiveDate>,
    #[serde(default)]
    hidden_count: u32,
    // The server cursor at which these rows were displayed, never a phone's
    // local generation. Missing or uncertain cursors cannot authorize a subset.
    after: Option<i64>,
    #[serde(default)]
    pending: bool,
}

struct Capture {
    report: Report,
    at: DateTime<Utc>,
    read: AtomicBool,
}

#[derive(Clone, Copy, Default)]
pub(crate) struct Signal {
    pub source: Option<Uuid>,
    pub read: Option<Uuid>,
}

#[derive(Default)]
struct Hub {
    enabled: bool,
    windows: HashMap<Uuid, Window>,
}

// A new stream takes over the pairing and invalidates all prior reports,
// including those still being sent by a previous tab or Android process.
struct Window {
    signal: watch::Sender<Signal>,
    active: Instant,
    sequence: u64,
    left: Option<Arc<Capture>>,
    read: Option<watch::Sender<Option<Arc<Capture>>>>,
}

#[derive(Default, Clone)]
pub(crate) struct Selections {
    hub: Arc<Mutex<Hub>>,
    // Keep the commit and its grant notification ordered across concurrent edits.
    pub access: Arc<tokio::sync::Mutex<()>>,
}

impl Selections {
    pub fn configure(&self, enabled: bool, revoked: Option<Uuid>) {
        let mut hub = self.hub.lock().unwrap();
        if let Some(id) = revoked {
            hub.windows.remove(&id);
        }
        if hub.enabled != enabled {
            hub.enabled = enabled;
            hub.windows.retain(|_, w| {
                w.left = None;
                w.read = None;
                w.sequence = 0;
                w.signal
                    .send(Signal {
                        source: enabled.then(Uuid::new_v4),
                        read: None,
                    })
                    .is_ok()
            });
        }
    }

    pub fn connect(&self, device: Uuid) -> watch::Receiver<Signal> {
        let mut hub = self.hub.lock().unwrap();
        let (signal, rx) = watch::channel(Signal {
            source: hub.enabled.then(Uuid::new_v4),
            read: None,
        });
        hub.windows.insert(
            device,
            Window {
                signal,
                active: Instant::now(),
                sequence: 0,
                left: None,
                read: None,
            },
        );
        rx
    }

    pub fn report(&self, id: Uuid, report: Report) -> Result<()> {
        if report.sequence == 0
            || (report.action == Action::Reply) != report.request_id.is_some()
            || (report.action == Action::Return && !report.tasks.is_empty())
            || report.tasks.iter().collect::<HashSet<_>>().len() != report.tasks.len()
        {
            return Err(Error::invalid("Invalid selection report"));
        }
        let mut hub = self.hub.lock().unwrap();
        // A server restart or a newer window can retire a source before the
        // client learns about it. Do not acknowledge a lost departure.
        let w = hub
            .windows
            .get_mut(&id)
            .filter(|w| w.signal.borrow().source == Some(report.source))
            .ok_or_else(|| Error::new("selection_expired", "Reconnect to share selected tasks."))?;
        let signal = *w.signal.borrow();
        if w.sequence >= report.sequence {
            return Ok(());
        }
        if report.action == Action::Reply && (report.request_id != signal.read || w.read.is_none())
        {
            return Ok(());
        }
        w.sequence = report.sequence;
        if report.action == Action::Return {
            w.active = Instant::now();
            w.left = None;
            w.read = None;
            return Ok(());
        }
        let captured = Arc::new(Capture {
            report,
            at: Utc::now(),
            read: AtomicBool::new(false),
        });
        if captured.report.action == Action::Leave {
            w.active = Instant::now();
            w.left = Some(captured.clone());
        }
        if let Some(read) = w.read.take() {
            let _ = read.send(Some(captured));
        }
        Ok(())
    }
}

struct Probe {
    device: Uuid,
    source: Uuid,
    answer: Option<watch::Receiver<Option<Arc<Capture>>>>,
}

impl Window {
    fn probe(&mut self, device: Uuid) -> Option<Probe> {
        let source = self.signal.borrow().source?;
        let answer = if self.left.is_some() {
            None
        } else if self.signal.is_closed() || self.read.as_ref().is_some_and(|tx| !tx.is_closed()) {
            // A reply already in transit might predate this request. Neither
            // reuse it nor supersede the first agent's outstanding question.
            return None;
        } else {
            let (tx, rx) = watch::channel(None);
            self.read = Some(tx);
            self.signal.send_modify(|s| s.read = Some(Uuid::new_v4()));
            Some(rx)
        };
        Some(Probe {
            device,
            source,
            answer,
        })
    }

    fn capture(&self, probe: &Probe) -> Option<Arc<Capture>> {
        if self.signal.borrow().source != Some(probe.source) {
            return None;
        }
        self.left.clone().or_else(|| {
            let capture = probe.answer.as_ref()?.borrow().clone()?;
            (capture.report.sequence == self.sequence && !self.signal.is_closed())
                .then_some(capture)
        })
    }
}

#[derive(Clone, Serialize, JsonSchema)]
struct Device {
    id: Uuid,
    name: String,
}

#[derive(Serialize, JsonSchema)]
struct Task {
    task_id: Uuid,
    /// Server task revision. Use as expected_task_revision on move_day_entries.
    revision: i64,
    title: String,
    /// Whether the task itself is complete. Leave completed tasks out of Day moves.
    done: bool,
    /// For Day selections, the untimed placement, including a routine's series ID.
    plan_id: Option<Uuid>,
    plan_revision: Option<i64>,
    /// For a series, plan_id@YYYY-MM-DD. Use the day as occurrence in commands.
    occurrence_id: Option<String>,
    /// Use finish_day_entry or reopen_day_entry for this routine date.
    routine: Option<bool>,
    finished: Option<bool>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Status {
    Live,
    Departed,
    Empty,
    Unavailable,
    Stale,
    SyncRequired,
    ChooseDevice,
}

#[derive(Serialize, JsonSchema)]
pub(crate) struct Reply {
    status: Status,
    message: String,
    /// When true, resolve the ambiguity with the owner before changing anything.
    confirm: bool,
    device: Option<Device>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    choices: Vec<Device>,
    /// Server time when the device reported this selection.
    captured_at: Option<DateTime<Utc>>,
    /// The selected Day list date. Null for Lists.
    day: Option<NaiveDate>,
    /// Only actionable selected rows, in display order.
    tasks: Vec<Task>,
    /// Filtered-out selections are never included in tasks.
    hidden_count: u32,
}

impl Reply {
    fn new(status: Status) -> Self {
        let message = match status {
            Status::Unavailable => {
                "No selection could be confirmed. Ask the owner to reopen Planner."
            }
            Status::ChooseDevice => "Ask which device the owner means and read again using its ID.",
            Status::Empty => "No visible tasks were selected on this device.",
            Status::Stale => {
                "A selected task or Day entry changed. Refresh the selection before acting."
            }
            Status::SyncRequired => {
                "Sync the device and select the tasks again. Do not act on a subset."
            }
            Status::Live => "The device just confirmed these selected tasks.",
            Status::Departed => {
                "These tasks were selected when the owner left Planner. Name the tasks and device. Confirm ambiguous requests and deletions."
            }
        };
        Self {
            message: message.into(),
            confirm: !matches!(status, Status::Live | Status::Departed),
            status,
            device: None,
            choices: vec![],
            captured_at: None,
            day: None,
            tasks: vec![],
            hidden_count: 0,
        }
    }
}

async fn authorize(key: &Key, tx: &mut db::Tx<'_>) -> Result<BTreeSet<String>> {
    let grants = key.verify(tx).await?.grants.ok_or_else(auth::forbidden)?;
    if !grants.contains("get_selection") || !grants.contains("list_tasks") {
        return Err(auth::forbidden());
    }
    Ok(grants)
}

async fn devices(tx: &mut db::Tx<'_>, name: Option<&str>) -> Result<Vec<Device>> {
    let id = name.and_then(|name| name.parse::<Uuid>().ok());
    let mut devices = Vec::new();
    for row in sqlx::query(
        "SELECT id,name FROM devices WHERE kind='device' AND revoked IS NULL ORDER BY name,id",
    )
    .fetch_all(&mut **tx)
    .await?
    {
        let device = Device {
            id: db::id_from(&row)?,
            name: row.get("name"),
        };
        if name.is_none_or(|n| {
            id.map_or_else(|| fold(n.trim()) == fold(&device.name), |i| i == device.id)
        }) {
            devices.push(device);
        }
    }
    Ok(devices)
}

pub(crate) async fn get(db: &Database, key: &Key, tool: &Tool, args: Value) -> Result<Value> {
    if key.channel != Channel::Agent {
        return Err(auth::forbidden());
    }
    let mut tx = db.pool.begin().await?;
    authorize(key, &mut tx).await?;
    tool.validate_input(&args)?;
    let Request { device } = registry::input(args)?;
    let sources = devices(&mut tx, device.as_deref()).await?;
    tx.commit().await?;
    let mut probes = {
        let mut hub = db.selections.hub.lock().unwrap();
        sources
            .into_iter()
            .filter_map(|d| hub.windows.get_mut(&d.id)?.probe(d.id))
            .collect::<Vec<_>>()
    };
    // Ask all eligible devices together without holding a database connection.
    // Each answer stays private to the pending read, even across a timeout.
    let _ = tokio::time::timeout(Duration::from_millis(1800), async {
        for probe in &mut probes {
            if let Some(rx) = &mut probe.answer {
                let _ = rx.changed().await;
            }
        }
    })
    .await;
    let mut tx = db.pool.begin().await?;
    let grants = authorize(key, &mut tx).await?;
    let current = devices(&mut tx, device.as_deref()).await?;
    let snapshot = db.snapshot(&mut tx).await?;
    tx.commit().await?;
    let reply = resolve(db, probes, current, &grants, device.is_some(), &snapshot)?;
    let value = registry::output(&reply)?;
    tool.validate_output(&value)?;
    Ok(value)
}

fn resolve(
    db: &Database,
    probes: Vec<Probe>,
    current: Vec<Device>,
    grants: &BTreeSet<String>,
    explicit: bool,
    snapshot: &db::Snapshot,
) -> Result<Reply> {
    let mut candidates = Vec::new();
    let mut empty = Vec::new();
    let mut uncertain = false;
    let mut last_active = None;
    {
        let hub = db.selections.hub.lock().unwrap();
        for device in current {
            let Some(w) = hub.windows.get(&device.id) else {
                continue;
            };
            last_active = last_active.max(Some(w.active));
            let capture = probes
                .iter()
                .find(|p| p.device == device.id)
                .and_then(|p| w.capture(p));
            let Some(capture) = capture else {
                uncertain |= !w.signal.is_closed() || w.left.is_some();
                continue;
            };
            let report = &capture.report;
            if report.tasks.is_empty() {
                // An empty Day bar must neither block a Lists selection
                // elsewhere nor disclose hidden Day rows without access.
                let hidden = if report.day.is_none() || grants.contains("get_day_list") {
                    report.hidden_count
                } else {
                    0
                };
                empty.push((device, hidden, w.active));
            } else {
                candidates.push((device, capture, w.active));
            }
        }
    }
    if candidates.len() > 1 {
        let mut reply = Reply::new(Status::ChooseDevice);
        reply.choices = candidates
            .into_iter()
            .map(|(device, _, _)| device)
            .collect();
        return Ok(reply);
    }
    let Some((device, capture, active)) = candidates.pop() else {
        if !uncertain
            && let Some((device, hidden, _)) = empty
                .into_iter()
                .max_by_key(|(_, hidden, active)| (*hidden > 0, *active))
        {
            let mut reply = Reply::new(Status::Empty);
            reply.device = Some(device);
            reply.hidden_count = hidden;
            return Ok(reply);
        }
        return Ok(Reply::new(Status::Unavailable));
    };
    let report = &capture.report;
    if report.day.is_some() && !grants.contains("get_day_list") {
        return Err(auth::forbidden());
    }
    let Some(after) = report
        .after
        .filter(|&a| !report.pending && (1..=snapshot.seq).contains(&a))
    else {
        return Ok(Reply::new(Status::SyncRequired));
    };
    let data = &snapshot.data;
    let items = data
        .items
        .iter()
        .filter(|i| !i.event)
        .map(|i| (i.id, i))
        .collect::<HashMap<_, _>>();
    let mut tasks = Vec::with_capacity(report.tasks.len());
    for id in &report.tasks {
        let Some(item) = items.get(id).filter(|i| i.revision <= after) else {
            return Ok(Reply::new(Status::Stale));
        };
        let plan = if let Some(day) = report.day {
            let Some(p) = item
                .plans
                .iter()
                .find(|p| p.on_day_list(day) && p.revision <= after)
            else {
                return Ok(Reply::new(Status::Stale));
            };
            Some(p)
        } else {
            None
        };
        tasks.push(Task {
            task_id: *id,
            title: item.title.clone(),
            done: item.done,
            revision: item.revision,
            plan_id: plan.map(|p| p.id),
            plan_revision: plan.map(|p| p.revision),
            occurrence_id: plan
                .filter(|p| p.repeat.is_some())
                .zip(report.day)
                .map(|(p, day)| format!("{}@{day}", p.id)),
            routine: plan.map(|p| p.routine()),
            finished: plan.map(|p| p.finished),
        });
    }
    let left = report.action == Action::Leave;
    let mut reply = Reply::new(if left { Status::Departed } else { Status::Live });
    let repeated = left && capture.read.swap(true, Ordering::Relaxed);
    if uncertain
        || repeated
        || (!explicit && last_active > Some(active))
        || (left
            && capture.at.with_timezone(&data.zone()).date_naive()
                != Utc::now().with_timezone(&data.zone()).date_naive())
    {
        reply.confirm = true;
        reply.message =
            "Confirm these tasks and the device with the owner before making changes.".into();
    }
    reply.device = Some(device);
    reply.captured_at = Some(capture.at);
    reply.day = report.day;
    reply.tasks = tasks;
    reply.hidden_count = report.hidden_count;
    Ok(reply)
}
