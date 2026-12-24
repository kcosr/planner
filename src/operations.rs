use crate::{
    auth::{self, Actor, Channel, Key},
    changes, commands,
    db::{self, Database, Snapshot, Tx},
    model::*,
    queries,
    registry::{self, Context, Tool},
};
use chrono::{SubsecRound, Utc};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::{
    collections::{BTreeSet, HashMap},
    sync::Arc,
};
use uuid::Uuid;

pub async fn run(db: &Database, key: &Key, name: &str, args: Value) -> Result<Value> {
    let t = registry::tool(name)?;
    if key.channel == Channel::Native {
        return Err(auth::forbidden());
    }
    if t.kind == "selection" {
        return crate::selection::get(db, key, t, args).await;
    }
    if t.kind == "display" {
        return crate::display::show(db, key, t, args).await;
    }
    if t.kind != "read" {
        return mutate(db, key, Route::Tool(t), args).await;
    }
    let mut tx = db.pool.begin().await?;
    let actor = key.verify(&mut tx).await?;
    let s = db.snapshot(&mut tx).await?;
    // Page cursors track planning data. The snapshot cache, write revisions
    // and change stream still track every committed change, including layout.
    let planning_seq = changes::planning_sequence(&mut tx).await?;
    tx.commit().await?;
    let ctx = Context {
        now: Utc::now(),
        seq: planning_seq,
        epoch: s.epoch,
        grants: actor.grants,
    };
    ctx.require(name)?;
    tokio::task::spawn_blocking(move || {
        t.validate_input(&args)?;
        let v = queries::run(t.name, args, &s.data, &ctx)?;
        t.validate_output(&v)?;
        Ok(v)
    })
    .await
    .map_err(|_| Error::new("internal", "Query interrupted"))?
}
pub async fn edit(db: &Database, key: &Key, name: &str, args: Value) -> Result<Value> {
    if key.channel != Channel::Browser {
        return Err(auth::forbidden());
    }
    mutate(db, key, Route::Editor(name), args).await
}

pub async fn sync(db: &Database, key: &Key, params: Value, settle: bool) -> Result<Value> {
    if key.channel != Channel::Native {
        return Err(auth::forbidden());
    }
    mutate(db, key, Route::Sync { settle }, params).await
}

#[derive(Clone, Copy)]
enum Route<'a> {
    Tool(&'static Tool),
    Editor(&'a str),
    Sync { settle: bool },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Push {
    protocol: i64,
    format: i64,
    after: i64,
    action: String,
    body: Value,
}

fn stale() -> Error {
    Error::new(
        "stale_head",
        "The shared plan changed. Refresh before sending this change.",
    )
}

impl Push {
    async fn check(&self, tx: &mut Tx<'_>, head: i64, actor: Uuid) -> Result<()> {
        check_sync_protocol(SYNC_PROTOCOL, self.protocol)?;
        if self.format != crate::sync::format(tx).await? {
            return Err(Error::new(
                "wrong_format",
                "Update Planner and refresh the plan before syncing.",
            ));
        }
        if self.after > head {
            return Err(Error::new(
                "rollback",
                "The server is behind the phone’s saved position.",
            ));
        }
        if self.after < 1 || !self.body.is_object() {
            return Err(Error::invalid("Expected a valid position and action body."));
        }
        // A preference guards its own previous value. Other changes may depend
        // on absence, order, or neighbors beyond the explicit revision guards.
        if self.action != "preference" && changes::planning_sequence(tx).await? > self.after {
            return Err(stale());
        }
        if self.action == "import"
            && let Some(settings) = self.body["settings"].as_object()
        {
            // Reminder overrides are already covered by the planning head.
            for key in settings.keys().filter(|k| *k != "reminder_overrides") {
                let stored = changes::stored_preference(actor, key)?;
                if db::changed_after(tx, "settings", &stored, self.after).await? {
                    return Err(stale());
                }
            }
        }
        Ok(())
    }
}

fn uuid(v: &Value) -> Result<Uuid> {
    v.as_str()
        .and_then(|s| s.parse::<Uuid>().ok())
        .filter(|u| !u.is_nil())
        .ok_or_else(|| Error::invalid("Expected a UUID"))
}
// Persist stamps changed items, including placement edits. Deletions are in
// the inverse but absent from the new snapshot. Keep the ordinary unscheduled
// task path cheap even when a batch replaces one task with another.
fn schedule_changed(old: &Data, new: &Data, seq: i64, inverse: &[changes::Edit]) -> bool {
    if old.settings.keys().chain(new.settings.keys()).any(|key| {
        !key.starts_with("device/")
            && !matches!(key.as_str(), "shared" | "themes")
            && old.settings.get(key) != new.settings.get(key)
    }) {
        return true;
    }
    if !inverse.iter().any(|e| e.kind == "items") {
        return false;
    }
    let removed = inverse
        .iter()
        .filter(|e| e.kind == "items" && e.revision == 0)
        .map(|e| (e.id, None));
    let mut changed: HashMap<_, _> = new
        .items
        .iter()
        .filter(|i| i.revision == seq)
        .map(|i| (i.id, Some(i)))
        .chain(removed)
        .collect();
    let has_alerts = |item: &Item| {
        !item.done
            && (!item.due_alert.is_empty()
                || item.plans.iter().any(|plan| {
                    !plan.finished
                        && !crate::time::reminder_times(plan, item, new.defaults()).is_empty()
                }))
    };
    for before in &old.items {
        if changed.is_empty() {
            break;
        }
        let Some(after) = changed.remove(&before.id) else {
            continue;
        };
        let Some(after) = after else {
            if has_alerts(before) {
                return true;
            }
            continue;
        };
        if before.title != after.title
            || before.event != after.event
            || before.done != after.done
            || before.due != after.due
            || before.due_alert != after.due_alert
            || before.due_repeat != after.due_repeat
            || before.completions != after.completions
            || before.timing != after.timing
            || !before.same_schedule(after)
        {
            return true;
        }
    }
    changed.values().any(|row| row.is_none_or(has_alerts))
}

struct Applied {
    result: Value,
    required: BTreeSet<String>,
    undo: Option<String>,
    snapshot: Snapshot,
}

async fn mutate(store: &Database, key: &Key, route: Route<'_>, args: Value) -> Result<Value> {
    // Stream the canonical request into the digest before taking the writer
    // lock. A phone import can be much larger than ordinary editor traffic.
    let name = match route {
        Route::Tool(t) => t.name,
        Route::Editor(name) => name,
        // Settle and push address exactly the same immutable attempt.
        Route::Sync { .. } => "sync",
    };
    let mut digest = Sha256::new();
    serde_json::to_writer(&mut digest, &(name, &args))
        .map_err(|_| Error::new("serialization_error", "Could not identify this operation"))?;
    let input = digest.finalize().to_vec();

    let mut tx = store.write().await?;
    let actor = key.verify(&mut tx).await?;
    let owner = actor.id.to_string();
    let s = store.snapshot(&mut tx).await?;
    match route {
        Route::Tool(t) => {
            if actor.grants.as_ref().is_some_and(|g| !g.contains(t.name)) {
                return Err(auth::forbidden());
            }
            t.validate_input(&args)?;
        }
        Route::Editor(_) => {}
        Route::Sync { .. } => {
            actor.owner()?;
            if uuid(&args["epoch"])? != s.epoch {
                return Err(Error::new(
                    "wrong_epoch",
                    "This phone is bound to a different plan.",
                ));
            }
        }
    }
    let op = uuid(&args["operation_id"])?;
    if let Some(row) =
        sqlx::query("SELECT input,authority,response FROM receipts WHERE actor=? AND op=?")
            .bind(&owner)
            .bind(op.to_string())
            .fetch_optional(&mut *tx)
            .await?
    {
        let used: BTreeSet<String> = serde_json::from_slice(row.get("authority"))
            .map_err(|_| Error::new("invalid_record", "Invalid grants record"))?;
        if actor
            .grants
            .as_ref()
            .is_some_and(|current| !used.is_subset(current))
        {
            return Err(Error::new(
                "grants_changed",
                "The original permissions changed. Re-read the affected record before proceeding.",
            ));
        }
        if row.get::<Vec<u8>, _>("input") != input {
            return Err(Error::new(
                "operation_mismatch",
                "Use a new operation_id for a different request",
            ));
        }
        let response: Value = db::decode(row.get("response"))?;
        if matches!(route, Route::Sync { .. })
            && let Some(error) = response.get("error")
        {
            let mut rejection: Error = serde_json::from_value(error.clone())
                .map_err(|_| Error::new("invalid_record", "Invalid sync receipt"))?;
            // Distinguish the durable outcome of this attempt from an older
            // endpoint rejecting the settlement request itself.
            if matches!(route, Route::Sync { settle: true }) && rejection.code == "wrong_format" {
                rejection.details = Some(json!({"settled": true}));
            }
            return Err(rejection);
        }
        return Ok(response);
    }

    let native = matches!(route, Route::Sync { .. });
    if native {
        sqlx::query("SAVEPOINT attempt").execute(&mut *tx).await?;
    }
    let outcome = apply(&mut tx, &s, actor, op, route, args).await;
    let (response, authority, undo, seq) = match &outcome {
        Ok(done) => (
            db::encode(&done.result)?,
            db::encode(&done.required)?,
            done.undo.as_deref(),
            done.snapshot.seq,
        ),
        // A rejected attempt must stay rejected, even if a delayed copy arrives
        // after the plan has changed. Roll back Undo, records and metadata, then
        // commit only a receipt while retaining the same immediate write lock.
        Err(e)
            if native
                && !e.retryable
                && !matches!(
                    e.code.as_str(),
                    "internal"
                        | "storage_error"
                        | "invalid_record"
                        | "serialization_error"
                        | "contract_error"
                ) =>
        {
            sqlx::query("ROLLBACK TO attempt").execute(&mut *tx).await?;
            (db::encode(&json!({"error":e}))?, "[]".into(), None, s.seq)
        }
        Err(e) => return Err(e.clone()),
    };
    sqlx::query(
        "INSERT INTO receipts(actor,op,input,authority,response,undo,seq) VALUES(?,?,?,?,?,?,?)",
    )
    .bind(owner)
    .bind(op.to_string())
    .bind(input)
    .bind(authority.into_bytes())
    .bind(response)
    .bind(undo)
    .bind(seq)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let done = outcome?;
    if done.snapshot.seq != s.seq {
        store.committed(done.snapshot).await;
    }
    Ok(done.result)
}

async fn apply(
    tx: &mut Tx<'_>,
    s: &Snapshot,
    actor: Actor,
    op: Uuid,
    route: Route<'_>,
    mut args: Value,
) -> Result<Applied> {
    let params = args
        .as_object_mut()
        .ok_or_else(|| Error::invalid("Expected operation arguments"))?;
    params.remove("operation_id");
    let push;
    let (name, tool) = match route {
        Route::Tool(t) => (t.name, Some(t)),
        Route::Editor(name) => (name, None),
        // Settlement only needs the authenticated binding, ID and input hash.
        // Never require a previous protocol's body to pass today's schema.
        Route::Sync { settle: true } => {
            return Err(Error::new(
                "cancelled",
                "The attempt was cancelled before delivery.",
            ));
        }
        Route::Sync { settle: false } => {
            params.remove("epoch");
            push = registry::input::<Push>(args)?;
            push.check(tx, s.seq, actor.id).await?;
            args = push.body;
            (push.action.as_str(), None)
        }
    };
    let owner = actor.id.to_string();
    let mut required = BTreeSet::new();
    let ctx = Context {
        now: Utc::now(),
        seq: s.seq,
        epoch: s.epoch,
        grants: actor.grants,
    };
    let seq = s.seq + 1;
    let mut data = (*s.data).clone();
    let mut action = name.to_owned();
    let mut presentation_only = false;
    let mut result = if let Some(t) = tool {
        if t.name == "snooze_reminder"
            && let Some(id) = args["id"].as_str()
        {
            crate::time::check_new_snooze(&data, id, ctx.now)?;
        }
        let (value, used) = registry::with_grants(|| commands::run(t.name, args, &mut data, &ctx))?;
        required = used;
        t.validate_output(&value)?;
        value
    } else {
        match name {
            "preference" => {
                let patch: changes::Preference = registry::input(args)?;
                presentation_only = patch.presentation_only();
                changes::preference(&mut data, actor.id, patch)?;
            }
            "batch" => action = crate::batch::run(&mut data, &ctx, args)?,
            "snooze_reminder" | "dismiss_reminder" if matches!(route, Route::Sync { .. }) => {
                commands::run(name, args, &mut data, &ctx)?;
            }
            "import" if matches!(route, Route::Sync { .. }) => {
                let mut additions: Data = registry::input(args)?;
                // A phone running ahead must not date its captures after
                // everyone else's. Its own preview shows what it recorded.
                for at in additions.items.iter_mut().flat_map(|i| &mut i.created_at) {
                    if *at > ctx.now {
                        *at = ctx.now.trunc_subsecs(3);
                    }
                }
                crate::import::apply(&mut data, actor.id, additions, seq)?;
            }
            "undo" => {
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct Undo {
                    undo_id: Uuid,
                }
                let Undo { undo_id: undo } = registry::input(args)?;
                let (prior, at): (String, i64) = sqlx::query_as(
                    "SELECT undo,seq FROM receipts WHERE actor=? AND op=? AND undo IS NOT NULL",
                )
                .bind(&owner)
                .bind(undo.to_string())
                .fetch_optional(&mut **tx)
                .await?
                .ok_or_else(|| Error::new("conflict", "Nothing left to undo"))?;
                let (edits, removed) = db::decode(&prior)?;
                changes::undo(tx, &mut data, edits, at).await?;
                crate::time::restore_overrides(&mut data, removed);
                sqlx::query("UPDATE receipts SET undo=NULL WHERE actor=? AND op=?")
                    .bind(&owner)
                    .bind(undo.to_string())
                    .execute(&mut **tx)
                    .await?;
            }
            _ => return Err(Error::new("not_found", "Unknown operation")),
        }
        json!({"seq":seq,"undoable":false})
    };
    changes::validate(&data)?;
    db::normalize(&mut data);
    // A preference such as theme selection should never change reminder data.
    let removed = if presentation_only {
        Default::default()
    } else {
        crate::time::prune_overrides_after(&s.data, &mut data, ctx.now)
    };
    let unchanged = data == *s.data;
    let seq = if unchanged { s.seq } else { seq };
    if unchanged && tool.is_none() {
        result["seq"] = json!(seq)
    }
    let undo = if unchanged {
        None
    } else {
        sqlx::query("UPDATE meta SET seq=?")
            .bind(seq)
            .execute(&mut **tx)
            .await?;
        sqlx::query("INSERT INTO changes VALUES(?,?,?,?,?)")
            .bind(seq)
            .bind(&owner)
            .bind(op.to_string())
            .bind(&action)
            .bind(ctx.now.to_rfc3339())
            .execute(&mut **tx)
            .await?;
        let inverse = changes::persist(tx, &s.data, &mut data, seq, name == "undo").await?;
        if schedule_changed(&s.data, &data, seq, &inverse) {
            sqlx::query("UPDATE alarm_clock SET seq=? WHERE singleton=1")
                .bind(seq)
                .execute(&mut **tx)
                .await?;
        }
        if name == "batch" && !inverse.is_empty() {
            result["undoable"] = json!(true);
            sqlx::query("UPDATE receipts SET undo=NULL WHERE actor=? AND undo IS NOT NULL")
                .bind(&owner)
                .execute(&mut **tx)
                .await?;
            Some(db::encode(&(inverse, removed))?)
        } else {
            None
        }
    };
    Ok(Applied {
        result,
        required,
        undo,
        snapshot: Snapshot {
            seq,
            epoch: s.epoch,
            data: Arc::new(data),
        },
    })
}
