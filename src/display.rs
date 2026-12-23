//! A display request belongs to one live event stream. It never enters the
//! plan, Undo, the phone's offline queue or the change feed.
use crate::{
    auth::{self, Channel, Key},
    db::{self, Database},
    model::{Error, Result},
    queries::{
        display::{Show, Target},
        fold,
    },
    registry::{self, Context, Tool},
};
use chrono::Utc;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::{
    collections::{BTreeSet, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;
use uuid::Uuid;

const LIFETIME: Duration = Duration::from_secs(60);
const RETRY_WINDOW: Duration = Duration::from_secs(600);
const MAX_RECEIPTS: usize = 512;

#[derive(Clone, Serialize, JsonSchema)]
struct Device {
    id: Uuid,
    name: String,
}

#[derive(Clone, Copy, PartialEq, Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Status {
    ChooseDevice,
    Unavailable,
    Sent,
    Offered,
    Opened,
    Dismissed,
}

#[derive(Clone, Serialize, JsonSchema)]
pub(crate) struct Reply {
    /// Only opened confirms navigation. Sent is unconfirmed.
    status: Status,
    message: String,
    /// For choose_device, ask which device the owner means. Then use a new operation ID.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    choices: Vec<Device>,
}
impl Reply {
    fn new(status: Status) -> Self {
        let message = match status {
            Status::ChooseDevice => "Ask which connected device to use. No screen changed.",
            Status::Unavailable => "The requested Planner screen is unavailable.",
            Status::Sent => "Request sent. The device has not confirmed opening it.",
            Status::Offered => "The device offered to open the request.",
            Status::Opened => "The device opened the requested screen.",
            Status::Dismissed => "The request was dismissed.",
        };
        Self {
            status,
            message: message.into(),
            choices: vec![],
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Offer,
    Open,
    Opened,
    Dismiss,
    Unavailable,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Response {
    request_id: Uuid,
    action: Action,
}

struct Window {
    device: Uuid,
    hint: watch::Sender<Uuid>,
}
struct Pending {
    request: Uuid,
    device: Uuid,
    window: watch::Sender<Uuid>,
    agent: Key,
    target: Arc<Target>,
    opening: bool,
}
struct Receipt {
    created: Instant,
    actor: Uuid,
    operation: Uuid,
    input: [u8; 32],
    required: BTreeSet<String>,
    reply: watch::Sender<Reply>,
    pending: Option<Pending>,
}
impl Receipt {
    fn finish(&mut self, status: Status) {
        self.pending = None;
        self.reply.send_replace(Reply::new(status));
    }
}

#[derive(Default)]
struct Hub {
    windows: Vec<Window>,
    receipts: VecDeque<Receipt>,
}

#[derive(Clone, Default)]
pub(crate) struct Displays(Arc<Mutex<Hub>>);

impl Displays {
    // Never hold the lock while checking credentials, resolving a selection
    // or waiting for an acknowledgement.
    fn hub(&self) -> std::sync::MutexGuard<'_, Hub> {
        let mut hub = self.0.lock().unwrap();
        hub.windows.retain(|w| !w.hint.is_closed());
        hub.receipts.retain(|r| r.created.elapsed() < RETRY_WINDOW);
        for r in &mut hub.receipts {
            if r.pending
                .as_ref()
                .is_some_and(|p| p.window.is_closed() || r.created.elapsed() >= LIFETIME)
            {
                r.finish(Status::Unavailable);
            }
        }
        hub
    }

    pub fn connect(&self, device: Uuid) -> watch::Receiver<Uuid> {
        let (hint, receiver) = watch::channel(Uuid::nil());
        self.hub().windows.push(Window { device, hint });
        receiver
    }
}

impl Hub {
    fn previous(
        &self,
        actor: Uuid,
        operation: Uuid,
        input: &[u8; 32],
        ctx: &Context,
    ) -> Result<Option<watch::Receiver<Reply>>> {
        let Some(r) = self
            .receipts
            .iter()
            .find(|r| r.actor == actor && r.operation == operation)
        else {
            return Ok(None);
        };
        if !r.required.iter().all(|name| ctx.can(name)) {
            return Err(Error::new(
                "grants_changed",
                "The original display permissions are no longer granted",
            ));
        }
        if r.input != *input {
            return Err(Error::new(
                "operation_mismatch",
                "Use a new operation ID for a different request",
            ));
        }
        Ok(Some(r.reply.subscribe()))
    }

    fn send(
        &mut self,
        devices: Vec<Device>,
        name: Option<&str>,
        agent: &Key,
        target: Target,
    ) -> (Reply, Option<Pending>) {
        // Two tabs with the same pairing count once. Only the most recently
        // connected visible tab of the chosen device receives the hint.
        let id = name.and_then(|s| s.parse::<Uuid>().ok());
        let matches = devices
            .into_iter()
            .filter(|d| {
                let selected = match (name, id) {
                    (_, Some(id)) => id == d.id,
                    (Some(s), None) => fold(s.trim()) == fold(&d.name),
                    (None, None) => true,
                };
                selected && self.windows.iter().any(|w| w.device == d.id)
            })
            .collect::<Vec<_>>();
        let device = match matches.as_slice() {
            [] => return (Reply::new(Status::Unavailable), None),
            [one] => one.id,
            _ => {
                let mut reply = Reply::new(Status::ChooseDevice);
                reply.choices = matches;
                return (reply, None);
            }
        };
        let window = self
            .windows
            .iter()
            .rev()
            .find(|w| w.device == device)
            .unwrap()
            .hint
            .clone();
        for prior in &mut self.receipts {
            if prior.pending.as_ref().is_some_and(|p| p.device == device) {
                prior.finish(Status::Dismissed);
            }
        }
        let request = Uuid::new_v4();
        if window.send(request).is_err() {
            return (Reply::new(Status::Unavailable), None);
        }
        (
            Reply::new(Status::Sent),
            Some(Pending {
                request,
                device,
                window,
                agent: agent.clone(),
                target: Arc::new(target),
                opening: false,
            }),
        )
    }

    fn pending(&mut self, device: Uuid, request: Uuid) -> Option<&mut Receipt> {
        self.receipts.iter_mut().find(|r| {
            r.pending
                .as_ref()
                .is_some_and(|p| p.device == device && p.request == request)
        })
    }
}

pub(crate) async fn show(
    db: &Database,
    key: &Key,
    tool: &'static Tool,
    args: Value,
) -> Result<Value> {
    if key.channel != Channel::Agent {
        return Err(auth::forbidden());
    }
    let mut tx = db.pool.begin().await?;
    let actor = key.verify(&mut tx).await?;
    let grants = actor.grants.ok_or_else(auth::forbidden)?;
    if !grants.contains(tool.name) {
        return Err(auth::forbidden());
    }
    tool.validate_input(&args)?;
    let input: [u8; 32] = Sha256::digest(args.to_string()).into();
    let show: Show = registry::input(args)?;
    let snapshot = db.snapshot(&mut tx).await?;
    let ctx = Context {
        now: Utc::now(),
        grants: Some(grants),
        seq: snapshot.seq,
        epoch: snapshot.epoch,
    };
    let devices = sqlx::query(
        "SELECT id,name FROM devices WHERE kind='device' AND revoked IS NULL ORDER BY name,id",
    )
    .fetch_all(&mut *tx)
    .await?
    .iter()
    .map(|r| {
        Ok(Device {
            id: db::id_from(r)?,
            name: r.get("name"),
        })
    })
    .collect::<Result<Vec<_>>>()?;
    tx.commit().await?;
    let displays = db.displays.clone();
    let key = key.clone();
    let mut reply = tokio::task::spawn_blocking(move || -> Result<_> {
        let operation = show.operation_id;
        if let Some(previous) = displays.hub().previous(actor.id, operation, &input, &ctx)? {
            return Ok(previous);
        }
        let (target, required) = registry::with_grants(|| show.resolve(&snapshot.data, &ctx))?;
        let mut hub = displays.hub();
        if let Some(previous) = hub.previous(actor.id, operation, &input, &ctx)? {
            return Ok(previous);
        }
        if hub.receipts.len() >= MAX_RECEIPTS {
            hub.receipts.pop_front();
        }
        let (result, pending) = hub.send(devices, show.device.as_deref(), &key, target);
        let (reply, receiver) = watch::channel(result);
        hub.receipts.push_back(Receipt {
            created: Instant::now(),
            actor: actor.id,
            operation,
            input,
            required,
            reply,
            pending,
        });
        Ok(receiver)
    })
    .await
    .map_err(|_| Error::new("internal", "Display request interrupted"))??;
    // Don't tie up a writer or a connection while a device responds.
    let _ = tokio::time::timeout(
        Duration::from_millis(1500),
        reply.wait_for(|r| r.status != Status::Sent),
    )
    .await;
    let value = registry::output(&*reply.borrow())?;
    tool.validate_output(&value)?;
    Ok(value)
}

// The hint carries no selection. Recheck both credentials and all grants
// before releasing any selection, including Open on an earlier offer.
pub(crate) async fn respond(db: &Database, device: &Key, response: Response) -> Result<Value> {
    let mut tx = db.pool.begin().await?;
    let id = device.verify(&mut tx).await?.id;
    let request = response.request_id;
    let empty = json!({"target":null});
    let (agent, target) = {
        let mut hub = db.displays.hub();
        let Some(r) = hub.pending(id, request) else {
            return Ok(empty);
        };
        let p = r.pending.as_ref().unwrap();
        (p.agent.clone(), p.target.clone())
    };
    let actor = agent.verify(&mut tx).await;
    let snapshot = if matches!(response.action, Action::Open | Action::Offer) {
        Some(db.snapshot(&mut tx).await?)
    } else {
        None
    };
    tx.commit().await?;
    let stale = snapshot.is_some_and(|s| s.seq != target.seq && !target.available(&s.data));
    let mut hub = db.displays.hub();
    let Some(r) = hub.pending(id, request) else {
        return Ok(empty);
    };
    let authorized = match actor {
        Ok(actor) => actor
            .grants
            .is_some_and(|set| set.contains("show_on_device") && r.required.is_subset(&set)),
        Err(e) if e.code == "unauthorized" => false,
        Err(e) => return Err(e),
    };
    if !authorized || stale {
        r.finish(Status::Unavailable);
        return Ok(empty);
    }
    let p = r.pending.as_mut().unwrap();
    match response.action {
        Action::Open | Action::Offer => {
            p.opening = matches!(response.action, Action::Open);
            if !p.opening {
                r.reply.send_replace(Reply::new(Status::Offered));
            }
            drop(hub);
            return Ok(json!({"target":target.payload()}));
        }
        Action::Opened if p.opening => r.finish(Status::Opened),
        Action::Opened => return Err(Error::invalid("Open the request before confirming it")),
        Action::Dismiss => r.finish(Status::Dismissed),
        Action::Unavailable => r.finish(Status::Unavailable),
    }
    Ok(empty)
}
