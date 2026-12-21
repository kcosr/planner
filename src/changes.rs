//! Owner editors can submit several related changes at once. The same
//! postconditions, revisions, change log and receipts apply to agent writes.
use crate::{
    db::{self, Tx},
    model::*,
    registry::input,
    time,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    pub kind: String,
    pub id: Uuid,
    pub revision: i64,
    pub value: Option<Value>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preference {
    pub key: String,
    pub previous: Value,
    pub value: Value,
}
fn conflict() -> Error {
    Error::new(
        "conflict",
        "This record changed. Refresh and check the new version before trying again.",
    )
}
fn local_toggle(key: &str) -> bool {
    matches!(
        key,
        "singleKeys" | "compact" | "confirmDayRemoval" | "confirmUnschedule" | "addToTop"
    )
}
fn local(key: &str) -> bool {
    local_toggle(key) || matches!(key, "desktop" | "phone" | "appearance" | "calendarPane")
}
impl Preference {
    pub(crate) fn presentation_only(&self) -> bool {
        local(&self.key) || matches!(self.key.as_str(), "themes" | "shared")
    }
}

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

pub fn settings_for(data: &Data, actor: Uuid) -> std::collections::BTreeMap<String, &Value> {
    let prefix = format!("device/{actor}/");
    data.settings
        .iter()
        .filter_map(|(k, v)| {
            if k.starts_with("device/") {
                k.strip_prefix(&prefix).map(|key| (key.to_owned(), v))
            } else if k == "reminder_overrides" {
                None
            } else {
                Some((k.clone(), v))
            }
        })
        .collect()
}
pub fn preference(data: &mut Data, actor: Uuid, patch: Preference) -> Result<()> {
    let Preference {
        key,
        previous,
        value,
    } = patch;
    if !local(&key)
        && !matches!(
            key.as_str(),
            "enabled" | "defaults" | "zone" | "due_time" | "themes" | "shared"
        )
    {
        return Err(Error::invalid("Unknown preference"));
    }
    let stored = if local(&key) {
        format!("device/{actor}/{key}")
    } else {
        key.clone()
    };
    if data.settings.get(&stored).unwrap_or(&Value::Null) != &previous {
        return Err(conflict());
    }
    if value.is_null() && key == "zone" {
        return Err(Error::invalid("Choose a calendar time zone"));
    }
    if value.is_null() {
        data.settings.remove(&stored);
    } else {
        if key == "calendarPane"
            && !matches!(value.as_str(), Some("Day list" | "Both" | "Schedule"))
        {
            return Err(Error::invalid("Choose Day list, Both or Schedule"));
        }
        if (key == "enabled" || local_toggle(&key)) && !value.is_boolean() {
            return Err(Error::invalid("Choose on or off"));
        }
        if matches!(
            key.as_str(),
            "zone" | "defaults" | "due_time" | "appearance"
        ) && !value.is_string()
        {
            return Err(Error::invalid("Choose a valid text setting"));
        }
        if matches!(key.as_str(), "desktop" | "phone" | "shared") {
            let order = value["order"]
                .as_array()
                .ok_or_else(|| Error::invalid("Expected an ordered field list"))?;
            let fields = [
                "list", "deadline", "notes", "tags", "schedule", "timing", "url", "addToTop",
            ];
            if order.len() != fields.len()
                || !fields.iter().all(|s| order.iter().any(|v| v == s))
                || !value["pinned"]
                    .as_array()
                    .is_some_and(|a| a.iter().all(|v| order.contains(v)))
            {
                return Err(Error::invalid("Invalid editor layout"));
            }
        }
        data.settings.insert(stored, value);
    }
    time::validate_settings(data)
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
fn unique(name: &str, names: &mut HashSet<String>) -> Result<()> {
    if name.trim().is_empty() || name != name.trim() {
        return Err(Error::invalid(
            "Enter a name without surrounding whitespace",
        ));
    }
    if !names.insert(name.case_fold().nfc().collect()) {
        return Err(Error::new("conflict", "Choose a different name."));
    }
    Ok(())
}
fn check_refs<'a>(refs: impl IntoIterator<Item = &'a Uuid>, all: &HashSet<Uuid>) -> Result<()> {
    let mut seen = HashSet::new();
    for id in refs {
        if !all.contains(id) || !seen.insert(id) {
            return Err(Error::invalid("Unknown or repeated reference"));
        }
    }
    Ok(())
}
pub(crate) fn validate_view(v: &View, lists: &HashSet<Uuid>, tags: &HashSet<Uuid>) -> Result<()> {
    if !v.lists.is_empty() && !v.exclude_lists.is_empty() {
        return Err(Error::invalid("Use exclusions only with all lists."));
    }
    check_refs(v.list_ids(), lists)?;
    check_refs(v.tag_ids(), tags)
        .map_err(|_| Error::invalid("Choose existing tags and use each in only one group."))
}
pub fn validate(data: &Data) -> Result<()> {
    time::validate_settings(data)?;
    let mut ids = HashSet::from([Uuid::nil()]);
    for name in ["Everything", "Focus", "Unscheduled"] {
        ids.insert(Uuid::new_v5(
            &Uuid::NAMESPACE_URL,
            format!("planner:views:{name}").as_bytes(),
        ));
    }
    let mut identity = |id: Uuid| {
        if ids.insert(id) {
            Ok(())
        } else {
            Err(Error::invalid("An identifier is missing or repeated"))
        }
    };
    let mut names: HashSet<_> = ["everything", "focus", "all tasks", "unscheduled", "starred"]
        .into_iter()
        .map(str::to_owned)
        .collect();
    let mut lists = HashSet::new();
    let mut tags = HashSet::new();
    let mut tag_names = HashSet::new();
    for l in &data.lists {
        identity(l.id)?;
        unique(&l.name, &mut names)?;
        List::validate_color(&l.color)?;
        lists.insert(l.id);
    }
    if lists.is_empty() {
        return Err(Error::invalid("Keep at least one list"));
    }
    for t in &data.tags {
        identity(t.id)?;
        if t.name.starts_with('#') {
            return Err(Error::invalid("Store tag names without #"));
        }
        unique(&t.name, &mut tag_names)?;
        tags.insert(t.id);
    }
    for v in &data.views {
        identity(v.id)?;
        unique(&v.name, &mut names)?;
        validate_view(v, &lists, &tags)?;
    }
    for i in &data.items {
        identity(i.id)?;
        if i.title.trim().is_empty() {
            return Err(Error::invalid("A title is required"));
        }
        if !lists.contains(&i.list) {
            return Err(Error::new(
                "conflict",
                "Move tasks and events out of the list before deleting it",
            ));
        }
        check_refs(&i.tags, &tags)?;
        time::validate_item(i)?;
        for p in &i.plans {
            identity(p.id)?;
        }
    }
    Ok(())
}

fn index_plans(data: &Data) -> HashMap<Uuid, (Uuid, &Plan)> {
    data.items
        .iter()
        .flat_map(|i| i.plans.iter().map(move |p| (p.id, (i.id, p))))
        .collect()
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
    for item in &mut new.items {
        for p in &mut item.plans {
            if let Some((parent, prev)) = originals.get(&p.id) {
                if *parent != item.id {
                    return Err(Error::invalid("Cannot transfer sessions between items"));
                }
                p.revision = prev.revision;
                if p != *prev {
                    p.revision = seq
                }
            } else {
                if !undoing && db::changed_after(tx, "plans", &p.id.to_string(), 0).await? {
                    return Err(conflict());
                }
                p.revision = seq
            }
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
                if let Some(was) = previous {
                    r.revision = was.revision;
                    if was == r {
                        continue;
                    }
                } else if !undoing && db::changed_after(tx, kind, &r.id.to_string(), 0).await? {
                    return Err(conflict());
                }
                r.revision = seq;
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
