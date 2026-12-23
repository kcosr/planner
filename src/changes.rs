//! Owner editors can submit several related changes at once. The same
//! postconditions, revisions, change log and receipts apply to agent writes.
use crate::{
    db::{self, Tx},
    model::*,
    registry::input,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    pub kind: String,
    pub id: Uuid,
    pub revision: i64,
    pub value: Option<Value>,
}

mod rules;
pub use rules::{Preference, preference, setting_name, settings_for, stored_preference, validate};
pub(crate) use rules::{RESERVED_NAMES, name_key, validate_view};
use rules::{conflict, index_plans, index_steps, stamp_plans, stamp_row, stamp_steps};

/// Read the latest planning change in the same snapshot as the query. The
/// (seq,kind,id) primary key covers this backwards walk. Device preferences,
/// shared editor layout and theme definitions only affect presentation.
pub(crate) async fn planning_sequence(tx: &mut Tx<'_>) -> Result<i64> {
    let latest = sqlx::query_scalar(
        "SELECT seq FROM change_records
         WHERE kind <> 'settings' OR (id NOT GLOB 'device/*' AND id NOT IN ('shared', 'themes'))
         ORDER BY seq DESC LIMIT 1",
    )
    .fetch_optional(&mut **tx)
    .await?;
    // Bootstrapping the first list and calendar zone starts at revision 1.
    Ok(latest.unwrap_or(1))
}

pub(crate) async fn undo(
    tx: &mut Tx<'_>,
    data: &mut Data,
    edits: Vec<Edit>,
    undo: i64,
) -> Result<()> {
    let mut seen = HashSet::new();
    for Edit {
        kind,
        id,
        revision,
        value,
    } in edits
    {
        if !seen.insert(id) {
            return Err(Error::invalid("Each edit must have a distinct identifier"));
        }
        macro_rules! change {
            ($table:ident,$ty:ty) => {{
                let index = data.$table.iter().position(|x| x.id == id);
                match index {
                    Some(i) if data.$table[i].revision == revision => {}
                    None if revision == 0 && value.is_some() => {
                        if db::changed_after(tx, &kind, &id.to_string(), undo).await? {
                            return Err(conflict());
                        }
                    }
                    _ => return Err(conflict()),
                }
                if let Some(v) = value {
                    let mut updated: $ty = input(v)?;
                    if updated.id != id {
                        return Err(Error::invalid("Record IDs cannot change"));
                    }
                    updated.revision = revision;
                    if let Some(idx) = index {
                        data.$table[idx] = updated
                    } else {
                        data.$table.push(updated)
                    }
                } else if let Some(idx) = index {
                    data.$table.remove(idx);
                }
            }};
        }
        match kind.as_str() {
            "lists" => change!(lists, List),
            "items" => change!(items, Item),
            "tags" => change!(tags, Tag),
            "views" => change!(views, View),
            _ => return Err(Error::invalid("Unknown record kind")),
        }
    }
    Ok(())
}

fn checklists(data: &Data) -> impl Iterator<Item = (Uuid, &[Step])> {
    data.items
        .iter()
        .filter(|item| !item.checklist.is_empty())
        .map(|item| (item.id, item.checklist.as_slice()))
}

/// Stamp server revisions only on changed records. Plan changes also touch the
/// parent revision so an old editor cannot silently replace a newer session.
pub async fn persist(
    tx: &mut Tx<'_>,
    old: &Data,
    new: &mut Data,
    seq: i64,
    undoing: bool,
) -> Result<Vec<Edit>> {
    db::normalize(new);
    let mut inverse = vec![];
    let originals = index_plans(old);
    for id in stamp_plans(new, &originals, seq)? {
        if !undoing && db::changed_after(tx, "plans", &id.to_string(), 0).await? {
            return Err(conflict());
        }
    }
    // Compare both the owning task and the full step (including revision).
    // Unrelated writes need no step index. A transfer must still be rejected.
    if checklists(old).ne(checklists(new)) {
        let mut steps = index_steps(old);
        for id in stamp_steps(new, &steps, seq)? {
            if !undoing && db::changed_after(tx, "steps", &id.to_string(), 0).await? {
                return Err(conflict());
            }
            db::log_change(tx, seq, "steps", &id.to_string(), false).await?;
        }
        // Only vanished identities need tombstones, including those whose
        // whole task was removed. Reuse the old index to find them.
        for step in new.items.iter().flat_map(|i| &i.checklist) {
            steps.remove(&step.id);
        }
        for id in steps.into_keys() {
            db::log_change(tx, seq, "steps", &id.to_string(), true).await?;
        }
    }
    let current = index_plans(new);
    // Remove changed slots first so two placements can swap dates atomically.
    for (id, (_, prev)) in &originals {
        let now = current.get(id);
        if now.is_none_or(|(_, p)| *p != *prev) {
            db::save_record(tx, "plans", *id, None, None).await?;
            db::log_change(tx, seq, "plans", &id.to_string(), now.is_none()).await?;
        }
    }
    macro_rules! table {
        ($name:ident) => {{
            let kind = stringify!($name);
            let mut prev = old
                .$name
                .iter()
                .map(|r| (r.id, r))
                .collect::<HashMap<_, _>>();
            for r in &mut new.$name {
                let previous = prev.remove(&r.id);
                if !stamp_row!(r, previous, seq) {
                    continue;
                }
                if previous.is_none()
                    && !undoing
                    && db::changed_after(tx, kind, &r.id.to_string(), 0).await?
                {
                    return Err(conflict());
                }
                inverse.push(Edit {
                    kind: kind.into(),
                    id: r.id,
                    revision: seq,
                    value: previous.map(|v| json!(v)),
                });
                db::save_record(tx, kind, r.id, Some(json!(r)), None).await?;
                db::log_change(tx, seq, kind, &r.id.to_string(), false).await?;
            }
            for (id, r) in prev {
                inverse.push(Edit {
                    kind: kind.into(),
                    id,
                    revision: 0,
                    value: Some(json!(r)),
                });
                db::save_record(tx, kind, id, None, None).await?;
                db::log_change(tx, seq, kind, &id.to_string(), true).await?;
            }
        }};
    }
    table!(lists);
    table!(tags);
    table!(views);
    table!(items);
    for item in &new.items {
        for p in &item.plans {
            if p.revision == seq {
                db::save_record(tx, "plans", p.id, Some(json!(p)), Some(item.id)).await?;
                if !originals.contains_key(&p.id) {
                    db::log_change(tx, seq, "plans", &p.id.to_string(), false).await?
                }
            }
        }
    }
    for k in old
        .settings
        .keys()
        .chain(new.settings.keys())
        .collect::<std::collections::BTreeSet<_>>()
    {
        if old.settings.get(k) == new.settings.get(k) {
            continue;
        }
        let value = new.settings.get(k);
        if let Some(v) = value {
            sqlx::query("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
                .bind(k).bind(db::encode(v)?).execute(&mut **tx).await?;
        } else {
            sqlx::query("DELETE FROM settings WHERE key=?")
                .bind(k)
                .execute(&mut **tx)
                .await?;
        }
        db::log_change(tx, seq, "settings", k, value.is_none()).await?;
    }
    Ok(inverse)
}
