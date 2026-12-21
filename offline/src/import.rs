//! Plan a single owner-reviewed import. All references are translated before
//! validation. The resulting rows and their IDs are frozen in the outbox.
use crate::{
    additions,
    changes::{self, name_key},
    model::{Data, Error, Item, Result, normalize},
    registry::input,
    rules, time,
};
use chrono::{DateTime, Duration};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub fn merge(base: &Data, import: &Data, device: Uuid, seq: i64) -> Result<Data> {
    let mut data = rules::scoped(base, device, |data| {
        additions::apply(data, device, import.clone(), seq)
    })?;
    normalize(&mut data);
    Ok(data)
}

fn stamp(phone: &Data, remote: &Data, arg: &Value) -> Result<String> {
    let mut digest = Sha256::new();
    let snapshot = &arg["remote"];
    serde_json::to_writer(
        &mut digest,
        &(
            &arg["local_seq"],
            phone,
            &snapshot["device_id"],
            &snapshot["epoch"],
            &snapshot["seq"],
            &snapshot["format"],
            remote,
        ),
    )
    .map_err(|_| Error::invalid("Unable to compare plans."))?;
    Ok(format!("{:x}", digest.finalize()))
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Choice {
    Target(Uuid),
    Rename(String),
}

struct Mapping {
    ids: HashMap<Uuid, Uuid>,
    occupied: HashSet<Uuid>,
    names: HashSet<String>,
    reserved: HashSet<String>,
    collisions: Vec<Value>,
    choices: Option<HashMap<Uuid, Choice>>,
}

impl Mapping {
    fn new(phone: &Data, remote: &Data, choices: Option<HashMap<Uuid, Choice>>) -> Self {
        let names = |data: &Data| -> HashSet<String> {
            data.lists
                .iter()
                .map(|l| name_key(&l.name))
                .chain(data.views.iter().map(|v| name_key(&v.name)))
                .collect()
        };
        let names_on_server = names(remote);
        let occupied = remote
            .lists
            .iter()
            .map(|l| l.id)
            .chain(remote.tags.iter().map(|t| t.id))
            .chain(remote.views.iter().map(|v| v.id))
            .chain(remote.items.iter().map(|i| i.id))
            .chain(
                remote
                    .items
                    .iter()
                    .flat_map(|i| i.plans.iter().map(|p| p.id)),
            )
            .collect();
        Self {
            ids: HashMap::new(),
            occupied,
            choices,
            reserved: names(phone).union(&names_on_server).cloned().collect(),
            names: names_on_server,
            collisions: vec![],
        }
    }

    fn copy_id(&mut self, id: &mut Uuid) {
        let original = *id;
        while !self.occupied.insert(*id) {
            *id = Uuid::new_v4();
        }
        self.ids.insert(original, *id);
    }

    fn translate(&self, ids: &mut [Uuid]) {
        for id in ids {
            if let Some(mapped) = self.ids.get(id) {
                *id = *mapped;
            }
        }
    }

    // Lists share a namespace with saved views. A view cannot take the place
    // of a list, even if their labels happen to match.
    fn resolve_name(
        &mut self,
        kind: &str,
        id: Uuid,
        name: &mut String,
        target: Option<Uuid>,
    ) -> Result<bool> {
        if !self.names.contains(&name_key(name)) {
            return Ok(true);
        }
        if let Some(choices) = &mut self.choices {
            return match choices.remove(&id) {
                Some(Choice::Target(selected)) if Some(selected) == target => {
                    self.ids.insert(id, selected);
                    Ok(false)
                }
                Some(Choice::Rename(rename)) => {
                    *name = rename;
                    Ok(true)
                }
                _ => Err(Error::invalid(
                    "Choose a destination for each conflicting name.",
                )),
            };
        }
        let mut rename = format!("{name} (phone)");
        let mut n = 2;
        while !self.reserved.insert(name_key(&rename)) {
            rename = format!("{name} (phone {n})");
            n += 1;
        }
        let mut collision = json!({"id":id,"kind":kind,"name":name,"rename":rename});
        if let Some(target) = target {
            collision["target"] = json!(target);
        }
        self.collisions.push(collision);
        *name = rename;
        Ok(true)
    }
}

fn same_item(phone: &Item, server: &Item) -> bool {
    if phone == server {
        return true;
    }
    let mut candidate = phone.clone();
    candidate.revision = server.revision;
    for (p, other) in candidate.plans.iter_mut().zip(&server.plans) {
        p.revision = other.revision;
    }
    candidate == *server
}

fn trigger_item(id: &str) -> Option<Uuid> {
    id.split_once(':')?.0.parse().ok()
}

// Show actual upcoming alerts, including inherited timings, DST transitions
// and translated snoozes. Project one item at a time to bound a large import.
fn examples(phone: &Data, remote: &Data, mut added: Data, now: &Value) -> Vec<String> {
    let Some(from) = now.as_i64().and_then(DateTime::from_timestamp_millis) else {
        return vec![];
    };
    let Some(through) = from.checked_add_signed(Duration::days(30)) else {
        return vec![];
    };
    if !remote.enabled() {
        return vec![];
    }
    let mut sample = Data::default();
    for key in ["zone", "defaults", "due_time"] {
        if let Some(value) = remote.settings.get(key) {
            sample.settings.insert(key.into(), value.clone());
        }
    }
    let mut overrides = HashMap::<Uuid, Map<String, Value>>::new();
    if let Some(Value::Object(entries)) = added.settings.remove("reminder_overrides") {
        for (id, value) in entries {
            if let Some(item) = trigger_item(&id) {
                overrides.entry(item).or_default().insert(id, value);
            }
        }
    }
    let mut examples = Vec::new();
    for item in added.items {
        if let Some(entries) = overrides.remove(&item.id) {
            sample
                .settings
                .insert("reminder_overrides".into(), Value::Object(entries));
        } else {
            sample.settings.remove("reminder_overrides");
        }
        sample.items.clear();
        sample.items.push(item);
        if let Some(alert) = time::alarms(&sample, from, through).first()
            && let Some(at) = DateTime::from_timestamp_millis(alert.at)
        {
            let mut example = format!(
                "{} · {} {}",
                alert.title,
                at.with_timezone(&remote.zone()).format("%b %-d %H:%M"),
                remote.zone()
            );
            if phone.zone() != remote.zone() {
                example.push_str(&format!(
                    " ({} {})",
                    at.with_timezone(&phone.zone()).format("%b %-d %H:%M"),
                    phone.zone()
                ));
            }
            examples.push(example);
            if examples.len() == 3 {
                break;
            }
        }
    }
    examples
}

pub fn preview(phone: &Data, remote: &Data, arg: &Value) -> Result<Value> {
    let (added, mut summary) = plan(phone, remote, None, HashSet::new())?;
    summary["examples"] = json!(examples(phone, remote, added, &arg["now"]));
    summary["stamp"] = json!(stamp(phone, remote, arg)?);
    Ok(summary)
}

pub fn build(phone: &Data, remote: &Data, arg: &Value) -> Result<Data> {
    if arg["stamp"] != stamp(phone, remote, arg)? {
        return Err(Error::new(
            "conflict",
            "The plan changed. Review the latest import before continuing.",
        ));
    }
    let choices = arg
        .get("choices")
        .cloned()
        .map(input)
        .transpose()?
        .unwrap_or_default();
    let ignore = arg
        .get("ignore")
        .cloned()
        .map(input)
        .transpose()?
        .unwrap_or_default();
    let (data, _) = plan(phone, remote, Some(choices), ignore)?;
    Ok(data)
}

fn plan(
    phone: &Data,
    remote: &Data,
    choices: Option<HashMap<Uuid, Choice>>,
    mut ignore: HashSet<Uuid>,
) -> Result<(Data, Value)> {
    let mut map = Mapping::new(phone, remote, choices);
    let mut added = Data::default();
    let mut matched_tags = vec![];
    let mut differing = vec![];
    let mut unchanged = HashSet::new();
    let mut duplicates = 0;
    let lists: HashMap<_, _> = remote
        .lists
        .iter()
        .map(|l| (name_key(&l.name), l))
        .collect();
    let tags: HashMap<_, _> = remote.tags.iter().map(|t| (name_key(&t.name), t)).collect();
    let views: HashMap<_, _> = remote.views.iter().map(|v| (v.id, v)).collect();
    let items: HashMap<_, _> = remote.items.iter().map(|i| (i.id, i)).collect();
    let titles: HashSet<_> = remote.items.iter().map(|i| name_key(&i.title)).collect();

    for mut list in phone.lists.iter().cloned() {
        let existing = lists.get(&name_key(&list.name));
        if let Some(old) = existing {
            list.revision = old.revision;
            if &list == *old {
                continue;
            }
        }
        if map.resolve_name("list", list.id, &mut list.name, existing.map(|l| l.id))? {
            map.copy_id(&mut list.id);
            added.lists.push(list);
        }
    }
    for mut tag in phone.tags.iter().cloned() {
        if let Some(existing) = tags.get(&name_key(&tag.name)) {
            map.ids.insert(tag.id, existing.id);
            matched_tags.push(&existing.name);
        } else {
            map.copy_id(&mut tag.id);
            added.tags.push(tag);
        }
    }
    for mut view in phone.views.iter().cloned() {
        if let Some(old) = views.get(&view.id) {
            view.revision = old.revision;
            if &view == *old {
                continue;
            }
        }
        map.resolve_name("view", view.id, &mut view.name, None)?;
        map.copy_id(&mut view.id);
        for group in [
            &mut view.lists,
            &mut view.exclude_lists,
            &mut view.tags_all,
            &mut view.tags_any,
            &mut view.tags_none,
        ] {
            map.translate(group);
        }
        added.views.push(view);
    }
    for original in &phone.items {
        if let Some(existing) = items.get(&original.id) {
            if same_item(original, existing) {
                unchanged.insert(original.id);
                continue;
            }
            if ignore.remove(&original.id) {
                continue;
            }
            differing.push(
                json!({"id":original.id,"title":original.title,"server_title":existing.title}),
            );
        } else if titles.contains(&name_key(&original.title)) {
            duplicates += 1;
        }
        let mut item = original.clone();
        map.copy_id(&mut item.id);
        map.translate(std::slice::from_mut(&mut item.list));
        map.translate(&mut item.tags);
        for p in &mut item.plans {
            map.copy_id(&mut p.id);
        }
        added.items.push(item);
    }
    if !ignore.is_empty() || map.choices.is_some_and(|v| !v.is_empty()) {
        return Err(Error::invalid(
            "Review the current differences before continuing.",
        ));
    }

    // Use the destination plan's shared preferences. This phone retains its
    // own controls, regardless of the new pairing identifier.
    added.settings.extend(
        phone
            .settings
            .iter()
            .filter(|(k, _)| changes::local(k))
            .map(|(k, v)| (k.clone(), v.clone())),
    );
    let overrides = phone
        .settings
        .get("reminder_overrides")
        .and_then(Value::as_object);
    let reminders = overrides.map_or(0, Map::len);
    // Already synchronized dismissals or snoozes on an identical task do not
    // need to be imported again, even if the recorded revisions differ.
    let present = overrides
        .into_iter()
        .flatten()
        .filter(|(id, value)| {
            trigger_item(id).is_some_and(|item| unchanged.contains(&item))
                && remote
                    .settings
                    .get("reminder_overrides")
                    .and_then(|v| v.get(id))
                    .is_some_and(|server| server["at"] == value["at"])
        })
        .count();
    let transferred = time::imported_overrides(phone, remote, &added.items, &map.ids);
    let untransferred = reminders - transferred.len() - present;
    if !transferred.is_empty() {
        added
            .settings
            .insert("reminder_overrides".into(), Value::Object(transferred));
    }
    let summary = json!({
        "lists":added.lists.len(), "views":added.views.len(), "tags":added.tags.len(), "items":added.items.len(),
        "matched_tags":matched_tags, "collisions":map.collisions, "unchanged":unchanged.len(),
        "differing":differing, "duplicates":duplicates,
        "from_zone":phone.zone().name(), "to_zone":remote.zone().name(),
        "reminders":reminders, "untransferred":untransferred
    });
    Ok((added, summary))
}
