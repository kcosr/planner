//! Shared owner-edit postconditions for server transactions and phone projections.
use crate::{model::*, time};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preference {
    pub key: String,
    pub previous: Value,
    pub value: Value,
}
pub(crate) fn conflict() -> Error {
    Error::new(
        "conflict",
        "This record changed. Refresh and check the new version before trying again.",
    )
}
fn local_toggle(key: &str) -> bool {
    matches!(
        key,
        "singleKeys"
            | "compact"
            | "confirmDayRemoval"
            | "confirmUnschedule"
            | "addToTop"
            | "showListNames"
            | "showTags"
            | "showEstimates"
            | "keepSidebarOpen"
    )
}
pub(crate) fn local(key: &str) -> bool {
    local_toggle(key) || matches!(key, "desktop" | "phone" | "appearance" | "calendarPane")
}
impl Preference {
    pub(crate) fn presentation_only(&self) -> bool {
        local(&self.key) || matches!(self.key.as_str(), "themes" | "shared")
    }
}

pub fn setting_name<'a>(prefix: &str, key: &'a str, native: bool) -> Option<&'a str> {
    if key.starts_with("device/") {
        key.strip_prefix(prefix)
    } else if key == "reminder_overrides" && !native {
        None
    } else {
        Some(key)
    }
}

pub fn settings_for(data: &Data, actor: Uuid) -> std::collections::BTreeMap<String, &Value> {
    let prefix = format!("device/{actor}/");
    data.settings
        .iter()
        .filter_map(|(k, v)| Some((setting_name(&prefix, k, false)?.to_owned(), v)))
        .collect()
}

pub fn stored_preference(actor: Uuid, key: &str) -> Result<String> {
    if local(key) {
        return Ok(format!("device/{actor}/{key}"));
    }
    match key {
        "enabled" | "defaults" | "zone" | "due_time" | "themes" | "shared" => Ok(key.to_owned()),
        _ => Err(Error::invalid("Unknown preference")),
    }
}

pub fn preference(data: &mut Data, actor: Uuid, patch: Preference) -> Result<()> {
    let Preference {
        key,
        previous,
        value,
    } = patch;
    let stored = stored_preference(actor, &key)?;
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
                "list",
                "deadline",
                "notes",
                "checklist",
                "tags",
                "schedule",
                "timing",
                "url",
                "addToTop",
            ];
            let schedule = [
                "placement",
                "repeat",
                "reminder",
                "freeTime",
                "additional",
                "defer",
                "finished",
            ];
            if value.get("schedulePins").is_some_and(|pins| {
                !pins.as_array().is_some_and(|pins| {
                    let mut seen = HashSet::new();
                    pins.iter().all(|p| {
                        p.as_str()
                            .is_some_and(|key| schedule.contains(&key) && seen.insert(key))
                    })
                })
            }) {
                return Err(Error::invalid("Invalid scheduling fields"));
            }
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

pub(crate) const RESERVED_NAMES: [&str; 5] =
    ["everything", "focus", "all tasks", "unscheduled", "starred"];

pub(crate) fn name_key(name: &str) -> String {
    name.case_fold().nfc().collect()
}
fn unique(name: &str, names: &mut HashSet<String>) -> Result<()> {
    if name.trim().is_empty() || name != name.trim() {
        return Err(Error::invalid(
            "Enter a name without surrounding whitespace",
        ));
    }
    if !names.insert(name_key(name)) {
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
    if v.untagged && !(v.tags_all.is_empty() && v.tags_any.is_empty()) {
        return Err(Error::invalid(
            "An untagged view cannot also require a tag.",
        ));
    }
    if v.due_within_days.is_some_and(|n| n > View::MAX_DUE_WITHIN) {
        return Err(Error::invalid(
            "Choose 0 to 366 days for upcoming deadlines.",
        ));
    }
    v.estimate.validate()?;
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
    let mut list_names: HashSet<_> = RESERVED_NAMES.into_iter().map(str::to_owned).collect();
    let mut view_names = list_names.clone();
    let mut lists = HashSet::new();
    let mut tags = HashSet::new();
    let mut tag_names = HashSet::new();
    for l in &data.lists {
        identity(l.id)?;
        unique(&l.name, &mut list_names)?;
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
        unique(&v.name, &mut view_names)?;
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
        for step in &i.checklist {
            identity(step.id)?;
        }
    }
    Ok(())
}

pub(crate) fn index_plans(data: &Data) -> HashMap<Uuid, (Uuid, &Plan)> {
    data.items
        .iter()
        .flat_map(|i| i.plans.iter().map(move |p| (p.id, (i.id, p))))
        .collect()
}

// Revisions are assigned only after every command has succeeded. Ignore any
// revision on the proposal itself, including values copied by Undo or import.
macro_rules! stamp_row {
    ($row:ident, $original:expr, $seq:expr) => {{
        let changed = if let Some(previous) = $original {
            $row.revision = previous.revision;
            $row != previous
        } else {
            true
        };
        if changed {
            $row.revision = $seq;
        }
        changed
    }};
}
pub(crate) use stamp_row;

pub(crate) fn stamp_plans(
    data: &mut Data,
    originals: &HashMap<Uuid, (Uuid, &Plan)>,
    seq: i64,
) -> Result<Vec<Uuid>> {
    let mut added = Vec::new();
    for item in &mut data.items {
        for plan in &mut item.plans {
            let previous = originals.get(&plan.id).copied();
            if previous.is_some_and(|(parent, _)| parent != item.id) {
                return Err(Error::invalid("Cannot transfer sessions between items"));
            }
            if previous.is_none() {
                added.push(plan.id);
            }
            stamp_row!(plan, previous.map(|(_, p)| p), seq);
        }
    }
    Ok(added)
}

pub(crate) fn index_steps(data: &Data) -> HashMap<Uuid, (Uuid, &Step)> {
    data.items
        .iter()
        .flat_map(|i| i.checklist.iter().map(move |s| (s.id, (i.id, s))))
        .collect()
}

// Steps are stored inside their task. Stamp them first, since a new step
// revision is part of the parent record. Returns the steps that were added.
pub(crate) fn stamp_steps(
    data: &mut Data,
    originals: &HashMap<Uuid, (Uuid, &Step)>,
    seq: i64,
) -> Result<Vec<Uuid>> {
    let mut added = vec![];
    for item in &mut data.items {
        for step in &mut item.checklist {
            let previous = originals.get(&step.id).copied();
            if previous.is_some_and(|(parent, _)| parent != item.id) {
                return Err(Error::invalid(
                    "Cannot transfer checklist steps between tasks",
                ));
            }
            if previous.is_none() {
                added.push(step.id);
            }
            stamp_row!(step, previous.map(|(_, s)| s), seq);
        }
    }
    Ok(added)
}
