//! Plan a single owner-reviewed import. All references are translated before
//! validation. The resulting rows and their IDs are frozen in the outbox.
use crate::{
    additions,
    changes::{self, name_key},
    model::{Data, Error, Item, List, Result, Tag, View, normalize},
    registry::input,
    rules, time,
};
use chrono::{DateTime, Duration};
use serde::{Deserialize, Serialize};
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

fn stamp(phone: &Data, remote: &Data, arg: &Value, recovery: Option<&Data>) -> Result<String> {
    let mut digest = Sha256::new();
    let snapshot = &arg["remote"];
    serde_json::to_writer(
        &mut digest,
        &(
            &arg["local_seq"],
            phone,
            recovery,
            &arg["review_confirmed"],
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

fn unique_copy(name: &str, reserved: &mut HashSet<String>) -> String {
    let mut copy = format!("{name} (phone)");
    let mut n = 2;
    while !reserved.insert(name_key(&copy)) {
        copy = format!("{name} (phone {n})");
        n += 1;
    }
    copy
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    List,
    Tag,
    View,
}

// Both the collision decision and the suggested copy name are scoped to
// one kind. A list can have the same label as the view filtering it.
struct Names {
    server: HashMap<String, Uuid>,
    reserved: HashSet<String>,
}

impl Names {
    fn new<T>(phone: &[T], remote: &[T], label: fn(&T) -> (&str, Uuid)) -> Self {
        let server: HashMap<_, _> = remote
            .iter()
            .map(label)
            .map(|(name, id)| (name_key(name), id))
            .collect();
        let mut reserved: HashSet<_> = server.keys().cloned().collect();
        reserved.extend(phone.iter().map(label).map(|(name, _)| name_key(name)));
        Self { server, reserved }
    }
}

struct Mapping {
    ids: HashMap<Uuid, Uuid>,
    occupied: HashSet<Uuid>,
    lists: Names,
    tags: Names,
    views: Names,
    collisions: Vec<Value>,
    choices: Option<HashMap<Uuid, Choice>>,
}

impl Mapping {
    fn new(
        phone: &Data,
        remote: &Data,
        choices: Option<HashMap<Uuid, Choice>>,
        recovering: bool,
    ) -> Self {
        // A previous sync may have left deletion history for any record
        // in a detached copy. Always allocate new IDs for recovered additions.
        let all_ids = |data: &Data| -> HashSet<Uuid> {
            data.lists
                .iter()
                .map(|l| l.id)
                .chain(data.tags.iter().map(|t| t.id))
                .chain(data.views.iter().map(|v| v.id))
                .chain(data.items.iter().map(|i| i.id))
                .chain(data.items.iter().flat_map(|i| i.plans.iter().map(|p| p.id)))
                .chain(
                    data.items
                        .iter()
                        .flat_map(|i| i.checklist.iter().map(|s| s.id)),
                )
                .chain(
                    data.items
                        .iter()
                        .flat_map(|i| i.completions.iter().map(|c| c.id)),
                )
                .collect()
        };
        let mut occupied = all_ids(remote);
        if recovering {
            occupied.extend(all_ids(phone));
        }
        Self {
            ids: HashMap::new(),
            occupied,
            choices,
            lists: Names::new(&phone.lists, &remote.lists, |l| (&l.name, l.id)),
            tags: Names::new(&phone.tags, &remote.tags, |t| (&t.name, t.id)),
            views: Names::new(&phone.views, &remote.views, |v| (&v.name, v.id)),
            collisions: vec![],
        }
    }

    fn reserve(&mut self, id: &mut Uuid) {
        while !self.occupied.insert(*id) {
            *id = Uuid::new_v4();
        }
    }

    fn copy_id(&mut self, id: &mut Uuid) {
        let original = *id;
        self.reserve(id);
        self.ids.insert(original, *id);
    }

    fn translate(&self, ids: &mut Vec<Uuid>) {
        // A server rename and a phone addition can point two names at the
        // same list or tag. Keep one membership, preserving its position.
        let mut seen = HashSet::new();
        ids.retain_mut(|id| {
            if let Some(mapped) = self.ids.get(id) {
                *id = *mapped;
            }
            seen.insert(*id)
        });
    }

    fn names(&mut self, kind: Kind) -> &mut Names {
        match kind {
            Kind::List => &mut self.lists,
            Kind::Tag => &mut self.tags,
            Kind::View => &mut self.views,
        }
    }

    fn skip_choice(&mut self, kind: Kind, id: Uuid, name: &str) {
        if self.names(kind).server.contains_key(&name_key(name))
            && let Some(choices) = &mut self.choices
        {
            choices.remove(&id);
        }
    }

    fn resolve_name(&mut self, kind: Kind, id: Uuid, name: &mut String) -> Result<bool> {
        let Some(&existing) = self.names(kind).server.get(&name_key(name)) else {
            return Ok(true);
        };
        let target = matches!(kind, Kind::List).then_some(existing);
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
        let rename = unique_copy(name, &mut self.names(kind).reserved);
        let mut collision = json!({"id":id,"kind":kind,"name":name,"rename":rename});
        if let Some(target) = target {
            collision["target"] = json!(target);
        }
        self.collisions.push(collision);
        *name = rename;
        Ok(true)
    }
}

#[derive(Default)]
struct Catalog<'a> {
    lists: HashMap<Uuid, &'a List>,
    tags: HashMap<Uuid, &'a Tag>,
    views: HashMap<Uuid, &'a View>,
}

impl<'a> Catalog<'a> {
    fn new(data: &'a Data) -> Self {
        Self {
            lists: data.lists.iter().map(|l| (l.id, l)).collect(),
            tags: data.tags.iter().map(|t| (t.id, t)).collect(),
            views: data.views.iter().map(|v| (v.id, v)).collect(),
        }
    }

    fn contains(&self, id: Uuid) -> bool {
        self.lists.contains_key(&id) || self.tags.contains_key(&id) || self.views.contains_key(&id)
    }
}

fn same_filters(a: &View, b: &View) -> bool {
    let conditions = |v: &View| {
        (
            v.focus_on_open,
            v.overdue,
            v.due_within_days,
            v.no_upcoming,
            v.untagged,
            v.recurring,
            v.has_time_slot,
            v.estimate,
        )
    };
    conditions(a) == conditions(b)
        && [
            (&a.lists, &b.lists),
            (&a.exclude_lists, &b.exclude_lists),
            (&a.tags_all, &b.tags_all),
            (&a.tags_any, &b.tags_any),
            (&a.tags_none, &b.tags_none),
        ]
        .into_iter()
        .all(|(x, y)| x == y || x.iter().collect::<HashSet<_>>() == y.iter().collect())
}

// Only propose phone edits that have not already reached the server. List
// positions can change during rebalancing and carry no edit intent here.
fn catalog_copies(
    phone: &Data,
    original: &Catalog,
    review_confirmed: bool,
    server: &Catalog,
    map: &mut Mapping,
    differing: &mut Vec<Value>,
    ignore: &mut HashSet<Uuid>,
) -> HashMap<Uuid, String> {
    let mut copies = HashMap::new();
    let mut offer =
        |id: Uuid, kind: Kind, name: &str, before: &str, current: &str, extra: &[(&str, bool)]| {
            let mut changes = vec![];
            if (review_confirmed || name != before) && name != current {
                changes.push("name");
            }
            changes.extend(
                extra
                    .iter()
                    .filter(|(_, edited)| *edited)
                    .map(|(key, _)| *key),
            );
            if changes.is_empty() {
                return;
            }
            let names = map.names(kind);
            let title = if names.server.contains_key(&name_key(name)) {
                unique_copy(name, &mut names.reserved)
            } else {
                name.to_owned()
            };
            differing.push(
                json!({"id":id,"kind":kind,"title":title,"server_title":current,"changes":changes}),
            );
            if !ignore.remove(&id) {
                copies.insert(id, title);
            }
        };
    for list in &phone.lists {
        if let (Some(old), Some(live)) = (original.lists.get(&list.id), server.lists.get(&list.id))
        {
            let color = (review_confirmed || !list.color.eq_ignore_ascii_case(&old.color))
                && !list.color.eq_ignore_ascii_case(&live.color);
            let keep = (review_confirmed || list.keep_on_list != old.keep_on_list)
                && list.keep_on_list != live.keep_on_list;
            let search = (review_confirmed || list.exclude_from_search != old.exclude_from_search)
                && list.exclude_from_search != live.exclude_from_search;
            offer(
                list.id,
                Kind::List,
                &list.name,
                &old.name,
                &live.name,
                &[
                    ("color", color),
                    ("keep_on_list", keep),
                    ("exclude_from_search", search),
                ],
            );
        }
    }
    for tag in &phone.tags {
        if let (Some(old), Some(live)) = (original.tags.get(&tag.id), server.tags.get(&tag.id)) {
            offer(tag.id, Kind::Tag, &tag.name, &old.name, &live.name, &[]);
        }
    }
    for view in &phone.views {
        if let (Some(old), Some(live)) = (original.views.get(&view.id), server.views.get(&view.id))
        {
            let filters =
                (review_confirmed || !same_filters(view, old)) && !same_filters(view, live);
            offer(
                view.id,
                Kind::View,
                &view.name,
                &old.name,
                &live.name,
                &[("filters", filters)],
            );
        }
    }
    copies
}

fn same_item(phone: &Item, server: &Item) -> bool {
    if phone == server {
        return true;
    }
    let mut candidate = phone.clone();
    candidate.revision = server.revision;
    // An older copy has no capture time. That is not a phone edit.
    candidate.created_at = server.created_at;
    for (p, other) in candidate.plans.iter_mut().zip(&server.plans) {
        p.revision = other.revision;
    }
    for (s, other) in candidate.checklist.iter_mut().zip(&server.checklist) {
        s.revision = other.revision;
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

pub fn preview(phone: &Data, remote: &Data, arg: &Value, recovery: Option<&Data>) -> Result<Value> {
    let (added, mut summary) = plan(
        phone,
        remote,
        recovery,
        arg["review_confirmed"] == true,
        None,
        None,
        HashSet::new(),
    )?;
    summary["examples"] = json!(examples(phone, remote, added, &arg["now"]));
    summary["stamp"] = json!(stamp(phone, remote, arg, recovery)?);
    Ok(summary)
}

pub fn build(phone: &Data, remote: &Data, arg: &Value, recovery: Option<&Data>) -> Result<Data> {
    if arg["stamp"] != stamp(phone, remote, arg, recovery)? {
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
    let ignore = arg.get("ignore").cloned().map(input).transpose()?;
    let restore = arg
        .get("restore")
        .cloned()
        .map(input)
        .transpose()?
        .unwrap_or_default();
    let (data, _) = plan(
        phone,
        remote,
        recovery,
        arg["review_confirmed"] == true,
        Some(choices),
        ignore,
        restore,
    )?;
    Ok(data)
}

fn plan(
    phone: &Data,
    remote: &Data,
    recovery: Option<&Data>,
    review_confirmed: bool,
    choices: Option<HashMap<Uuid, Choice>>,
    ignore: Option<HashSet<Uuid>>,
    mut restore: HashSet<Uuid>,
) -> Result<(Data, Value)> {
    let preview = choices.is_none();
    let mut map = Mapping::new(phone, remote, choices, recovery.is_some());
    let mut added = Data::default();
    let mut matched_tags = vec![];
    let mut differing = vec![];
    let mut missing = vec![];
    let mut unchanged = HashSet::new();
    let mut duplicates = 0;
    let server = Catalog::new(remote);
    let items: HashMap<_, _> = remote.items.iter().map(|i| (i.id, i)).collect();
    let titles: HashSet<_> = remote.items.iter().map(|i| name_key(&i.title)).collect();

    let known: HashMap<_, _> = recovery
        .into_iter()
        .flat_map(|d| &d.items)
        .map(|i| (i.id, i))
        .collect();
    let catalog = recovery.map(Catalog::new).unwrap_or_default();
    // The native review sends an explicit ignore list, including an
    // empty array when the owner selected every copy. An absent choice
    // must never implicitly duplicate an existing list, tag or view.
    let reviewed = preview || ignore.is_some();
    let mut ignore = ignore.unwrap_or_default();
    let copies = if reviewed && recovery.is_some() {
        catalog_copies(
            phone,
            &catalog,
            review_confirmed,
            &server,
            &mut map,
            &mut differing,
            &mut ignore,
        )
    } else {
        HashMap::new()
    };
    // A missing confirmed record may be a deliberate deletion or omitted
    // from a restored server backup. Only the owner can choose to recover it.
    let mut selected = |id: Uuid, kind: &str, title: &str| {
        if !known.contains_key(&id) && !catalog.contains(id) {
            return true;
        }
        missing.push(json!({"id":id,"kind":kind,"title":title}));
        preview || restore.remove(&id)
    };

    // Select additions before resolving their list and tag references. A
    // selected task or saved view can require a missing parent as well.
    let mut required = HashSet::new();
    for original in &phone.items {
        if let Some(existing) = items.get(&original.id) {
            if same_item(original, existing)
                || !review_confirmed
                    && known
                        .get(&original.id)
                        .is_some_and(|prior| same_item(original, prior))
            {
                unchanged.insert(original.id);
                continue;
            }
            if ignore.remove(&original.id) {
                continue;
            }
            differing.push(
                json!({"id":original.id,"kind":if original.event {"event"} else {"task"},"title":original.title,"server_title":existing.title}),
            );
        } else {
            if !selected(
                original.id,
                if original.event { "event" } else { "task" },
                &original.title,
            ) {
                continue;
            }
            if titles.contains(&name_key(&original.title)) {
                duplicates += 1;
            }
        }
        required.insert(original.list);
        required.extend(&original.tags);
        added.items.push(original.clone());
    }

    // Retain existing identities for unselected edits. Only incoming rows
    // should follow a newly copied list or tag, never the server's own rows.
    for view in &phone.views {
        if server.views.contains_key(&view.id) {
            if !copies.contains_key(&view.id) {
                continue;
            }
        } else if !selected(view.id, "view", &view.name) {
            map.skip_choice(Kind::View, view.id, &view.name);
            continue;
        }
        required.extend(view.list_ids());
        required.extend(view.tag_ids());
        added.views.push(view.clone());
    }
    for mut list in phone.lists.iter().cloned() {
        if let Some(copy) = copies.get(&list.id) {
            list.name.clone_from(copy);
        } else if server.lists.contains_key(&list.id) {
            continue;
        } else {
            if !selected(list.id, "list", &list.name) && !required.contains(&list.id) {
                map.skip_choice(Kind::List, list.id, &list.name);
                continue;
            }
            if !map.resolve_name(Kind::List, list.id, &mut list.name)? {
                continue;
            }
        }
        map.copy_id(&mut list.id);
        added.lists.push(list);
    }
    for mut tag in phone.tags.iter().cloned() {
        if let Some(copy) = copies.get(&tag.id) {
            tag.name.clone_from(copy);
        } else if server.tags.contains_key(&tag.id) {
            continue;
        } else if let Some(&id) = map.tags.server.get(&name_key(&tag.name)) {
            // Merging tags across filter groups can turn a valid view
            // into a contradiction. Offer a distinct name in the preview.
            let separate = phone.views.iter().any(|v| {
                let groups = [&v.tags_all, &v.tags_any, &v.tags_none];
                groups
                    .iter()
                    .any(|g| g.contains(&id) && !g.contains(&tag.id))
                    && groups.iter().any(|g| g.contains(&tag.id))
            });
            if !separate {
                map.ids.insert(tag.id, id);
                matched_tags.push(&server.tags[&id].name);
                continue;
            }
            if !selected(tag.id, "tag", &tag.name) && !required.contains(&tag.id) {
                map.skip_choice(Kind::Tag, tag.id, &tag.name);
                continue;
            }
            map.resolve_name(Kind::Tag, tag.id, &mut tag.name)?;
        } else if !selected(tag.id, "tag", &tag.name) && !required.contains(&tag.id) {
            continue;
        }
        map.copy_id(&mut tag.id);
        added.tags.push(tag);
    }
    for view in &mut added.views {
        if let Some(copy) = copies.get(&view.id) {
            view.name.clone_from(copy);
        } else {
            map.resolve_name(Kind::View, view.id, &mut view.name)?;
        }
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
    }
    let kept_lists: HashSet<_> = phone
        .lists
        .iter()
        .filter(|l| l.keep_on_list)
        .map(|l| l.id)
        .collect();
    for item in &mut added.items {
        map.copy_id(&mut item.id);
        {
            let list = map.ids.get(&item.list).copied().unwrap_or(item.list);
            // Joining an existing list adopts its settings. Tasks that were
            // out of Unscheduled on the phone must not all reappear there.
            if !item.event
                && kept_lists.contains(&item.list)
                && server.lists.get(&list).is_some_and(|l| !l.keep_on_list)
            {
                item.keep_on_list = true;
            }
            item.list = list;
        }
        map.translate(&mut item.tags);
        for p in &mut item.plans {
            map.copy_id(&mut p.id);
        }
        for step in &mut item.checklist {
            map.copy_id(&mut step.id);
        }
        // A completion ID is local to its task. It may also name a tag,
        // so it must never redirect another record in the shared ID map.
        for completion in &mut item.completions {
            map.reserve(&mut completion.id);
        }
    }
    if !ignore.is_empty() || !restore.is_empty() || map.choices.is_some_and(|v| !v.is_empty()) {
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
        "differing":differing, "missing":missing, "duplicates":duplicates,
        "from_zone":phone.zone().name(), "to_zone":remote.zone().name(),
        "reminders":reminders, "untransferred":untransferred
    });
    Ok((added, summary))
}
