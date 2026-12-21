use crate::{
    auth::{self, Channel, Key},
    changes, commands,
    db::{self, Database, Snapshot},
    model::*,
    queries,
    registry::{self, Context, Tool},
};
use chrono::Utc;
use serde_json::{Value, json};
use sqlx::Row;
use std::{collections::HashMap, sync::Arc};
use uuid::Uuid;

pub async fn run(db: &Database, key: &Key, name: &str, args: Value) -> Result<Value> {
    let t = registry::tool(name)?;
    if key.channel == Channel::Native {
        return Err(auth::forbidden());
    }
    if t.kind != "read" {
        return mutate(db, key, Some(t), name, args).await;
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
    mutate(db, key, None, name, args).await
}
fn uuid(v: &Value) -> Result<Uuid> {
    v.as_str()
        .and_then(|s| s.parse::<Uuid>().ok())
        .filter(|u| !u.is_nil())
        .ok_or_else(|| Error::invalid("Expected a UUID"))
}
// Persist stamps every changed item (including a placement edit) with seq.
// Compare by ID so moving a task in the sidebar doesn't invalidate the queue.
// The client advances cached reminder revisions on all item deltas.
fn schedule_changed(old: &Data, new: &Data, seq: i64) -> bool {
    if old.items.len() != new.items.len()
        || old.settings.keys().chain(new.settings.keys()).any(|key| {
            !key.starts_with("device/")
                && !matches!(key.as_str(), "shared" | "themes")
                && old.settings.get(key) != new.settings.get(key)
        })
    {
        return true;
    }
    let mut changed: HashMap<_, _> = new
        .items
        .iter()
        .filter(|i| i.revision == seq)
        .map(|i| (i.id, i))
        .collect();
    for before in &old.items {
        if changed.is_empty() {
            break;
        }
        if let Some(after) = changed.remove(&before.id)
            && (before.title != after.title
                || before.event != after.event
                || before.done != after.done
                || before.due != after.due
                || before.due_alert != after.due_alert
                || before.monthly != after.monthly
                || before.month_anchor != after.month_anchor
                || before.timing != after.timing
                || before.plans != after.plans)
        {
            return true;
        }
    }
    // An insertion and a deletion in the same batch can leave the count equal.
    !changed.is_empty()
}

async fn mutate(
    store: &Database,
    key: &Key,
    tool: Option<&'static Tool>,
    name: &str,
    mut args: Value,
) -> Result<Value> {
    let mut tx = store.write().await?;
    let actor = key.verify(&mut tx).await?;
    let ctx_grants = actor.grants;
    if ctx_grants.as_ref().is_some_and(|g| !g.contains(name)) {
        return Err(auth::forbidden());
    }
    if let Some(t) = tool {
        t.validate_input(&args)?
    }
    let op = uuid(&args["operation_id"])?;
    let mut required = std::collections::BTreeSet::<String>::new();
    let input = auth::hash(&db::encode(&(name, &args))?);
    let owner = actor.id.to_string();
    if let Some(row) =
        sqlx::query("SELECT input,authority,response FROM receipts WHERE actor=? AND op=?")
            .bind(&owner)
            .bind(op.to_string())
            .fetch_optional(&mut *tx)
            .await?
    {
        let used: std::collections::BTreeSet<String> = serde_json::from_slice(row.get("authority"))
            .map_err(|_| Error::new("invalid_record", "Invalid grants record"))?;
        if ctx_grants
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
        return db::decode(row.get("response"));
    }
    let s = store.snapshot(&mut tx).await?;
    let ctx = Context {
        now: Utc::now(),
        seq: s.seq,
        epoch: s.epoch,
        grants: ctx_grants,
    };
    let seq = s.seq + 1;
    let mut data = (*s.data).clone();
    args.as_object_mut()
        .ok_or_else(|| Error::invalid("Expected operation arguments"))?
        .remove("operation_id");
    let mut action = name.to_owned();
    let mut presentation_only = false;
    let mut result = if let Some(t) = tool {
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
            "undo" => {
                let undo = uuid(&args["undo_id"])?;
                let (prior, at): (String, i64) = sqlx::query_as(
                    "SELECT undo,seq FROM receipts WHERE actor=? AND op=? AND undo IS NOT NULL",
                )
                .bind(&owner)
                .bind(undo.to_string())
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| Error::new("conflict", "Nothing left to undo"))?;
                let (edits, removed) = db::decode(&prior)?;
                changes::undo(&mut tx, &mut data, edits, at).await?;
                crate::time::restore_overrides(&mut data, removed);
                sqlx::query("UPDATE receipts SET undo=NULL WHERE actor=? AND op=?")
                    .bind(&owner)
                    .bind(undo.to_string())
                    .execute(&mut *tx)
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
        crate::time::prune_overrides(&mut data, ctx.now)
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
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO changes VALUES(?,?,?,?,?)")
            .bind(seq)
            .bind(&owner)
            .bind(op.to_string())
            .bind(&action)
            .bind(ctx.now.to_rfc3339())
            .execute(&mut *tx)
            .await?;
        let inverse = changes::persist(&mut tx, &s.data, &mut data, seq, name == "undo").await?;
        if schedule_changed(&s.data, &data, seq) {
            sqlx::query("UPDATE alarm_clock SET seq=? WHERE singleton=1")
                .bind(seq)
                .execute(&mut *tx)
                .await?;
        }
        if name == "batch" && !inverse.is_empty() {
            result["undoable"] = json!(true);
            sqlx::query("UPDATE receipts SET undo=NULL WHERE actor=? AND undo IS NOT NULL")
                .bind(&owner)
                .execute(&mut *tx)
                .await?;
            Some(db::encode(&(inverse, removed))?)
        } else {
            None
        }
    };
    sqlx::query(
        "INSERT INTO receipts(actor,op,input,authority,response,undo,seq) VALUES(?,?,?,?,?,?,?)",
    )
    .bind(owner)
    .bind(op.to_string())
    .bind(input)
    .bind(db::encode(&required)?.into_bytes())
    .bind(db::encode(&result)?)
    .bind(undo)
    .bind(seq)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    store
        .committed(Snapshot {
            seq,
            epoch: s.epoch,
            data: Arc::new(data),
        })
        .await;
    Ok(result)
}
