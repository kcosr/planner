//! A pull is one consistent read, including authentication, change records and
//! the final records they refer to. Nothing outside the transaction can move H.
use crate::{
    changes,
    db::{self, Database},
    model::{Data, Error, Item, List, Result, Tag, View},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::SqliteConnection;
use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
};
use uuid::Uuid;

// Migrations can change stored records without emitting change records.
pub async fn format(tx: &mut SqliteConnection) -> Result<i64> {
    Ok(
        sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations WHERE success=1")
            .fetch_one(tx)
            .await?,
    )
}

#[derive(Serialize)]
pub struct Info {
    device_id: Uuid,
    epoch: Uuid,
    seq: i64,
    format: i64,
    protocol: i64,
    alarm_seq: i64,
}

pub async fn info(tx: &mut SqliteConnection, device_id: Uuid) -> Result<Info> {
    let (epoch, seq, alarm_seq): (String, i64, i64) =
        sqlx::query_as("SELECT meta.epoch, meta.seq, alarm_clock.seq FROM meta, alarm_clock")
            .fetch_one(&mut *tx)
            .await?;
    Ok(Info {
        device_id,
        epoch: epoch
            .parse()
            .map_err(|_| Error::new("invalid_record", "Invalid database identifier"))?,
        seq,
        format: format(tx).await?,
        protocol: crate::model::SYNC_PROTOCOL,
        alarm_seq,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Cursor {
    after: Option<i64>,
    epoch: Option<Uuid>,
    format: Option<i64>,
}

#[derive(Serialize, Default)]
struct Removed {
    items: Vec<String>,
    lists: Vec<String>,
    tags: Vec<String>,
    views: Vec<String>,
    settings: Vec<String>,
}

pub struct Pull {
    info: Info,
    native: bool,
    after: Option<i64>,
    removed: Removed,
    data: Arc<Data>,
}

pub async fn pull(
    db: &Database,
    tx: &mut SqliteConnection,
    device_id: Uuid,
    native: bool,
    cursor: Cursor,
) -> Result<Pull> {
    let info = info(tx, device_id).await?;
    if cursor.epoch.is_some_and(|epoch| epoch != info.epoch) {
        return Err(Error::new(
            "wrong_epoch",
            "The server is using a different database.",
        ));
    }
    if cursor.after.is_some_and(|after| after > info.seq) {
        return Err(Error::new(
            "rollback",
            "The server is behind this device's last sync.",
        ));
    }
    let after = cursor
        .after
        .filter(|n| *n >= 1 && cursor.epoch.is_some() && cursor.format == Some(info.format));
    let mut removed = Removed::default();
    let data = match after {
        None => db.snapshot(tx).await?.data,
        Some(n) if n == info.seq => Arc::default(),
        Some(n) => Arc::new(delta(tx, n, info.seq, &mut removed).await?),
    };
    let prefix = format!("device/{device_id}/");
    removed.settings = removed
        .settings
        .iter()
        .filter_map(|key| changes::setting_name(&prefix, key, native).map(str::to_owned))
        .collect();
    Ok(Pull {
        info,
        native,
        after,
        removed,
        data,
    })
}

impl Pull {
    pub fn unchanged(&self) -> bool {
        self.after == Some(self.info.seq)
    }

    // Send an ordinary edit with its headers in a single response. Streaming
    // even a one-row change adds a worker handoff and can cost a delayed ACK.
    // Bound this fast path by encoded bytes, since a single note can be large.
    pub fn small_delta(&self) -> Option<Vec<u8>> {
        self.after?;
        let mut bytes = vec![0; 16 * 1024];
        let mut output = bytes.as_mut_slice();
        serde_json::to_writer(&mut output, &self.payload()).ok()?;
        let spare = output.len();
        bytes.truncate(bytes.len() - spare);
        Some(bytes)
    }

    // Borrow the immutable snapshot after releasing SQLite's read transaction.
    // Full pulls don't clone the library or convert large notes into a JSON DOM.
    pub fn payload(&self) -> impl Serialize + '_ {
        #[derive(Serialize)]
        struct Payload<'a> {
            #[serde(flatten)]
            info: &'a Info,
            after: Option<i64>,
            items: &'a [Item],
            lists: &'a [List],
            tags: &'a [Tag],
            views: &'a [View],
            settings: BTreeMap<&'a str, &'a Value>,
            removed: &'a Removed,
            complete: bool,
        }
        let prefix = format!("device/{}/", self.info.device_id);
        let settings = self
            .data
            .settings
            .iter()
            .filter_map(|(key, value)| {
                changes::setting_name(&prefix, key, self.native).map(|name| (name, value))
            })
            .collect();
        Payload {
            info: &self.info,
            after: self.after,
            items: &self.data.items,
            lists: &self.data.lists,
            tags: &self.data.tags,
            views: &self.data.views,
            settings,
            removed: &self.removed,
            complete: true,
        }
    }
}

async fn delta(
    tx: &mut SqliteConnection,
    after: i64,
    head: i64,
    removed: &mut Removed,
) -> Result<Data> {
    // Range-scan the log once and coalesce IDs before doing indexed point
    // lookups. Presence at H decides delete vs upsert even across Undo. A
    // placement or checklist change always touches its parent, so send the
    // whole item.
    let rows = sqlx::query_as::<_, (String, String, Option<String>)>(
        "WITH changed AS (
             SELECT DISTINCT kind, id FROM change_records
             WHERE seq > ? AND seq <= ? AND kind NOT IN ('plans', 'steps') ORDER BY seq
         )
         SELECT kind, id, CASE kind
             WHEN 'items' THEN (SELECT body FROM items WHERE id=changed.id)
             WHEN 'lists' THEN (SELECT body FROM lists WHERE id=changed.id)
             WHEN 'tags' THEN (SELECT body FROM tags WHERE id=changed.id)
             WHEN 'views' THEN (SELECT body FROM views WHERE id=changed.id)
             WHEN 'settings' THEN (SELECT value FROM settings WHERE key=changed.id)
         END FROM changed",
    )
    .bind(after)
    .bind(head)
    .fetch_all(&mut *tx)
    .await?;
    let mut data = Data::default();
    let mut positions = HashMap::new();
    for (kind, id, body) in rows {
        match (kind.as_str(), body) {
            ("items", Some(body)) => {
                positions.insert(id, data.items.len());
                data.items.push(db::decode(&body)?);
            }
            ("lists", Some(body)) => data.lists.push(db::decode(&body)?),
            ("tags", Some(body)) => data.tags.push(db::decode(&body)?),
            ("views", Some(body)) => data.views.push(db::decode(&body)?),
            ("settings", Some(body)) => {
                data.settings.insert(id, db::decode(&body)?);
            }
            ("items", None) => removed.items.push(id),
            ("lists", None) => removed.lists.push(id),
            ("tags", None) => removed.tags.push(id),
            ("views", None) => removed.views.push(id),
            ("settings", None) => removed.settings.push(id),
            _ => return Err(Error::new("invalid_record", "Unknown change record")),
        }
    }
    if !positions.is_empty() {
        // Use by_item without a parameter per ID or a query per task.
        let plans = sqlx::query_as::<_, (String, String)>(
            "SELECT item,body FROM plans WHERE item IN (SELECT key FROM json_each(?))",
        )
        .bind(db::encode(&positions)?)
        .fetch_all(tx)
        .await?;
        for (id, body) in plans {
            data.items[positions[&id]].plans.push(db::decode(&body)?);
        }
    }
    db::normalize(&mut data);
    Ok(data)
}
