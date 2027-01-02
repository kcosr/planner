//! Reconcile user intent, never a replacement task. A parent item revision also
//! advances when any of its placements changes, so compare placements by UUID.
use super::*;
use crate::changes::name_key;
use chrono::NaiveDate;

const SCHEDULE_SETTINGS: [&str; 3] = ["zone", "defaults", "due_time"];
pub(super) type Fields = BTreeMap<String, Value>;
// Only a task and its completion ID together identify a history entry.
// A completion ID alone can also be the ID of any unrelated record.
#[derive(Default)]
pub(super) struct Aliases {
    pub(super) records: BTreeMap<Uuid, Uuid>,
    pub(super) history: BTreeMap<(Uuid, Uuid), Uuid>,
}

impl Aliases {
    fn is_empty(&self) -> bool {
        self.records.is_empty() && self.history.is_empty()
    }

    fn extend(&mut self, other: Self) {
        self.records.extend(other.records);
        self.history.extend(other.history);
    }
}

/// Computed once for each waiting save during a replay. The fields
/// describe the action after resolving any earlier identity aliases.
pub(super) struct Dependencies {
    writes: Vec<String>,
    history: BTreeSet<(Uuid, Uuid)>,
    pub(super) steps: BTreeSet<Uuid>,
    schedule: bool,
    ids: BTreeSet<String>,
    neighbors: BTreeSet<String>,
    // A series can be a target or a neighbor on several independent dates.
    day_refs: BTreeSet<(NaiveDate, Uuid)>,
    series_from: BTreeMap<Uuid, NaiveDate>,
    links: BTreeSet<String>,
}

impl Dependencies {
    fn touches_order(&self, key: &str) -> bool {
        let Some(path) = key.strip_suffix("/order") else {
            return false;
        };
        if let Some((day, id)) = day_position(key) {
            return self.day_refs.contains(&(day, id))
                || self.series_from.get(&id).is_some_and(|from| day >= *from);
        }
        path.rsplit('/')
            .next()
            .is_some_and(|id| self.neighbors.contains(id))
    }

    pub(super) fn depends_on(&self, prior: &Self) -> bool {
        !self.history.is_disjoint(&prior.history)
            || prior.writes.iter().any(|k| {
                let id = k.rsplit('/').next().unwrap_or("");
                self.writes.iter().any(|a| overlap(a, k))
                    || self.links.contains(k)
                    || self.schedule
                        && matches!(
                            k.as_str(),
                            "settings/zone" | "settings/due_time" | "settings/defaults"
                        )
                    || (!k.contains('/') || k.contains("/plan/")) && self.ids.contains(id)
                    || self.touches_order(k)
            })
    }
}

/// Retain only rows needed to compare or reverse a single phone action.
pub(super) fn difference(a: &Data, b: &Data) -> Data {
    macro_rules! changed {
        ($rows:ident) => {{
            let by_id: BTreeMap<_, _> = b.$rows.iter().map(|v| (v.id, v)).collect();
            a.$rows
                .iter()
                .filter(|v| by_id.get(&v.id) != Some(v))
                .cloned()
                .collect()
        }};
    }
    Data {
        lists: changed!(lists),
        tags: changed!(tags),
        items: changed!(items),
        views: changed!(views),
        settings: a
            .settings
            .iter()
            .filter(|(k, v)| b.settings.get(*k) != Some(v))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
    }
}

pub(super) fn steps(body: &Value) -> &[Value] {
    body["steps"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn reorders<'a>(body: &'a Value, command: &str) -> impl Iterator<Item = (Uuid, &'a Value)> {
    steps(body)
        .iter()
        .filter(move |s| s["name"] == command)
        .filter_map(|s| {
            let args = &s["arguments"];
            Some((uuid(&args["id"]).ok()?, args))
        })
}

// Keep repeating positions outside the schedule's "plan/ID" path. A check
// changes the series' skipped dates without moving any of its other dates.
type Position = (Uuid, Option<NaiveDate>);

// A server move must stay visible even if a later phone renumbering
// happens to assign the same number. Only an agreed drag can settle it.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ReplayOrder {
    Known,
    Changed,
}
pub(super) type ReplayOrders = BTreeMap<Position, ReplayOrder>;

fn day_position(path: &str) -> Option<(NaiveDate, Uuid)> {
    let (day, id) = path
        .split_once("/day/")?
        .1
        .strip_suffix("/order")?
        .split_once('/')?;
    Some((day.parse().ok()?, id.parse().ok()?))
}

fn position_field(task: Uuid, id: Uuid, day: Option<NaiveDate>) -> String {
    match day {
        Some(d) => format!("{task}/day/{d}/{id}/order"),
        None => format!("{task}/plan/{id}/order"),
    }
}

fn occurrence(args: &Value) -> Option<NaiveDate> {
    args["occurrence"].as_str()?.parse().ok()
}

fn day_entry(data: &Data, task: Uuid, id: Uuid, day: NaiveDate) -> Option<&Plan> {
    data.items
        .iter()
        .find(|i| i.id == task)?
        .plans
        .iter()
        .find(|p| p.id == id && p.on_day_list(day))
}

fn positioned(mut rows: Vec<(i64, Uuid)>, target: (i64, Uuid), args: &Value) -> bool {
    rows.sort_unstable();
    rows.binary_search(&target).is_ok_and(|at| {
        if let Ok(after) = uuid(&args["after"]) {
            at > 0 && rows[at - 1].1 == after
        } else {
            rows.get(at + 1).map(|row| row.1) == uuid(&args["before"]).ok()
        }
    })
}

fn check_day_position(
    data: &Data,
    day: NaiveDate,
    target: (i64, Uuid),
    args: &Value,
) -> Result<()> {
    let rows = data
        .items
        .iter()
        .flat_map(|i| &i.plans)
        .filter(|p| p.on_day_list(day))
        .map(|p| (p.order_on(day), p.id))
        .collect();
    if !positioned(rows, target, args) {
        return Err(conflict(
            "The Day list changed. Check where this entry belongs.",
        ));
    }
    Ok(())
}

fn content<T: Serialize>(record: &T) -> Value {
    let mut v = json!(record);
    // The server may clamp a capture time from a fast phone clock or learn an
    // older one from its log. Neither is an edit anybody made.
    if let Some(o) = v.as_object_mut() {
        o.remove("revision");
        o.remove("created_at");
    }
    for children in ["plans", "checklist"] {
        if let Some(rows) = v.get_mut(children).and_then(Value::as_array_mut) {
            for row in rows {
                let fields = row.as_object_mut().unwrap();
                fields.remove("revision");
                // A session converted from a Day entry can still carry its
                // old numeric position. It is not part of its schedule.
                if children == "plans" && fields.get("start").is_some_and(Value::is_number) {
                    fields.remove("order");
                }
            }
        }
    }
    v
}

// A Day-list decision reviews the named task, its deadlines and its schedule.
// An unrelated note, URL, estimate, checklist, star, tag, list order or keep choice need
// not interrupt delivery of the entire selection. Keep other command checks strict.
fn decision_content(name: &str, item: &Item) -> Value {
    let mut value = content(item);
    value.as_object_mut().unwrap().remove("order");
    for plan in value["plans"].as_array_mut().unwrap() {
        plan.as_object_mut().unwrap().remove("day_orders");
    }
    if matches!(
        name,
        "add_to_day_list" | "move_day_entry" | "move_session_to_day_list"
    ) && let Some(fields) = value.as_object_mut()
    {
        for key in [
            "notes",
            "url",
            "estimate_minutes",
            "checklist",
            "focus",
            "tags",
            "keep_on_list",
        ] {
            fields.remove(key);
        }
    }
    value
}

// Atomic semantic fields. Completing a repeating task changes the due date,
// never 'done'. Tag membership is independent.
fn item_fields(old: &Item, i: &Item) -> Fields {
    let mut fields = BTreeMap::from([
        ("title".into(), json!(i.title)),
        ("notes".into(), json!(i.notes)),
        ("url".into(), json!(i.url)),
        ("estimate_minutes".into(), json!(i.estimate_minutes)),
        ("focus".into(), json!(i.focus)),
        ("timing".into(), json!(i.timing)),
        ("keep_on_list".into(), json!(i.keep_on_list)),
        ("list".into(), json!(i.list)),
        ("order".into(), json!(i.order)),
        ("event".into(), json!(i.event)),
        (
            "deadline".into(),
            json!([i.done, i.due, i.due_repeat, i.due_alert]),
        ),
    ]);
    // Existing entries keep their IDs. The next deadline an entry led to also
    // decides which dates read as done. New ones are compared by the deadline
    // they settled, so two devices recording one occurrence meet.
    let known: BTreeSet<_> = old.completions.iter().map(|c| c.id).collect();
    let mut repeated = BTreeMap::new();
    for c in &i.completions {
        let (key, value) = if known.contains(&c.id) {
            (c.id.to_string(), json!([c.completed_on, c.next_due]))
        } else {
            let n: &mut u32 = repeated.entry(c.due).or_default();
            *n += 1;
            (
                format!("{}/{}", c.due, *n - 1),
                json!([c.completed_on, c.next_due]),
            )
        };
        fields.insert(format!("completion/{key}"), value);
    }
    for tag in &i.tags {
        fields.insert(format!("tag/{tag}"), json!(true));
    }
    for plan in &i.plans {
        let mut p = content(plan);
        p.as_object_mut().unwrap().remove("order");
        p.as_object_mut().unwrap().remove("day_orders");
        fields.insert(format!("plan/{}", plan.id), p);
        // Converting a Day entry leaves its old position on the record.
        // Only untimed entries use this field. Sessions follow the clock.
        if plan.start.is_none() {
            fields.insert(format!("plan/{}/order", plan.id), json!(plan.order));
            for (day, order) in &plan.day_orders {
                fields.insert(format!("day/{day}/{}/order", plan.id), json!(order));
            }
        }
    }
    // Checking, renaming and moving a step are separate decisions.
    for step in &i.checklist {
        let path = format!("step/{}", step.id);
        fields.insert(format!("{path}/title"), json!(step.title));
        fields.insert(format!("{path}/done"), json!(step.done));
        fields.insert(format!("{path}/order"), json!(step.order));
    }
    fields
}

fn delta(a: &Data, b: &Data) -> Fields {
    let mut out = Fields::new();
    macro_rules! compare {
        ($rows:ident,$fields:expr) => {{
            let mut prior: BTreeMap<_, _> = a.$rows.iter().map(|r| (r.id, r)).collect();
            for row in &b.$rows {
                let Some(old) = prior.remove(&row.id) else {
                    out.insert(row.id.to_string(), content(row));
                    continue;
                };
                if old == row {
                    continue;
                }
                let mut left: Fields = $fields(old, old);
                let right: Fields = $fields(old, row);
                for (k, v) in right {
                    if left.remove(&k).as_ref() != Some(&v) {
                        out.insert(format!("{}/{}", row.id, k), v);
                    }
                }
                for k in left.keys() {
                    out.insert(format!("{}/{}", row.id, k), Value::Null);
                }
            }
            for id in prior.keys() {
                out.insert(id.to_string(), Value::Null);
            }
        }};
    }
    compare!(items, item_fields);
    compare!(lists, |_, l: &List| BTreeMap::from([
        ("name".into(), json!(l.name)),
        ("color".into(), json!(l.color)),
        ("keep_on_list".into(), json!(l.keep_on_list)),
        ("exclude_from_search".into(), json!(l.exclude_from_search)),
        ("order".into(), json!(l.order))
    ]));
    compare!(tags, |_, t: &Tag| BTreeMap::from([(
        "name".into(),
        json!(t.name)
    )]));
    compare!(views, |_, v: &View| BTreeMap::from([
        ("name".into(), json!(v.name)),
        (
            "filter".into(),
            json!([
                v.lists,
                v.exclude_lists,
                v.tags_all,
                v.tags_any,
                v.tags_none,
                v.focus_on_open,
                v.overdue,
                v.due_within_days,
                v.no_upcoming,
                v.untagged,
                v.recurring,
                v.has_time_slot,
                v.estimate
            ])
        )
    ]));
    for key in a.settings.keys().chain(b.settings.keys()) {
        if a.settings.get(key) == b.settings.get(key) {
            continue;
        }
        if key == OVERRIDES {
            for id in [&a.settings, &b.settings]
                .into_iter()
                .filter_map(|settings| settings.get(key)?.as_object())
                .flat_map(|o| o.keys())
            {
                let at = |data: &Data| data.settings.get(key)?.get(id)?.get("at").cloned();
                if at(a) != at(b) {
                    out.insert(format!("alarm/{id}"), json!([at(b).is_some(), at(b)]));
                }
            }
        } else {
            out.insert(format!("settings/{key}"), json!(b.settings.get(key)));
        }
    }
    out
}

fn overlap(a: &str, b: &str) -> bool {
    a == b
        || a.strip_prefix(b).is_some_and(|s| s.starts_with('/'))
        || b.strip_prefix(a).is_some_and(|s| s.starts_with('/'))
}

fn revision(data: &Data, id: &Value) -> Option<i64> {
    let id = uuid(id).ok()?;
    data.items
        .iter()
        .find(|t| t.id == id)
        .map(|t| t.revision)
        .or_else(|| {
            data.items
                .iter()
                .flat_map(|t| &t.plans)
                .find(|p| p.id == id)
                .map(|p| p.revision)
        })
        .or_else(|| {
            data.items
                .iter()
                .flat_map(|t| &t.checklist)
                .find(|s| s.id == id)
                .map(|s| s.revision)
        })
        .or_else(|| data.lists.iter().find(|l| l.id == id).map(|l| l.revision))
        .or_else(|| data.tags.iter().find(|l| l.id == id).map(|l| l.revision))
        .or_else(|| data.views.iter().find(|l| l.id == id).map(|l| l.revision))
}

/// Replace a request to duplicate with the exact new record it produces here.
/// The source can change or disappear on the server before this is delivered,
/// and later phone edits refer to the plan identifiers chosen now.
fn capture_copy(step: &mut Value, data: &Data, now: DateTime<Utc>) -> Result<()> {
    let context = Context {
        now,
        seq: 0,
        epoch: Uuid::nil(),
        grants: None,
    };
    let args = step["arguments"].take();
    let at_top = args["at_top"] == true;
    let mut scratch = data.clone();
    let change = commands::run("duplicate_task", args, &mut scratch, &context).map_err(|e| {
        let Some(mut details) = e.details.clone().filter(|_| e.code == "deadline_warning") else {
            return e;
        };
        details["step"] = json!(0);
        e.details(details)
    })?;
    let id = uuid(&change["id"])?;
    let copy = scratch
        .items
        .iter()
        .find(|i| i.id == id)
        .ok_or_else(|| Error::invalid("The task could not be copied."))?;
    let mut args = json!(copy);
    let fields = args.as_object_mut().unwrap();
    let list = fields.remove("list").unwrap();
    fields.insert("list_id".into(), list);
    fields.insert("at_top".into(), json!(at_top));
    *step = json!({"name":"insert_copy","arguments":args});
    Ok(())
}

/// Capture every implicit identifier, relative date and capture time once. These travel with
/// the command group through restarts and later edits may refer to them.
pub(super) fn capture(body: &mut Value, data: &Data, now: DateTime<Utc>) -> Result<()> {
    let steps = body["steps"]
        .as_array_mut()
        .ok_or_else(|| Error::invalid("Missing batch steps."))?;
    if steps.iter().any(|s| s["name"] == "duplicate_task") {
        let [step] = steps.as_mut_slice() else {
            return Err(Error::invalid("Duplicate one task at a time."));
        };
        capture_copy(step, data, now)?;
        // The source was current when the copy was taken. The saved record
        // stands on its own, so later changes to the source cannot block it.
        if let Some(guard) = body.get_mut("guard") {
            let rows: Vec<batch::Guard> = parse(guard.take())?;
            batch::check_guard(data, &rows)?;
            *guard = json!([]);
        }
        return Ok(());
    }
    let mut added_series = BTreeSet::new();
    for step in steps.iter_mut() {
        let name = step["name"].as_str().unwrap_or("").to_owned();
        let args = &mut step["arguments"];
        if !args.is_object() {
            return Err(Error::invalid("Missing command arguments."));
        }
        if (name.starts_with("create_")
            || matches!(name.as_str(), "schedule_session" | "add_to_day_list"))
            && args["id"].is_null()
        {
            args["id"] = json!(Uuid::new_v4());
        }
        if matches!(name.as_str(), "create_task" | "create_event")
            && args.get("created_at").is_none()
        {
            args["created_at"] = json!(now);
        }
        if name == "create_event" && args["plan_id"].is_null() {
            args["plan_id"] = json!(Uuid::new_v4());
        }
        if name == "create_task" && args["session"].is_object() && args["session"]["id"].is_null() {
            args["session"]["id"] = json!(Uuid::new_v4());
        }
        if name == "create_task"
            && let Some(steps) = args.get_mut("checklist").and_then(Value::as_array_mut)
        {
            for step in steps
                .iter_mut()
                .filter(|s| s.is_object() && s["id"].is_null())
            {
                step["id"] = json!(Uuid::new_v4());
            }
        }
        if name == "add_to_day_list" && args["day"].is_null() {
            args["day"] = json!(data.today(now));
        }
        if name == "defer_plan" {
            return Err(Error::invalid(
                "Choose a concrete date and time before saving.",
            ));
        }
        if !args["occurrence"].is_null()
            && args["scope"] != "all"
            && args["exception_id"].is_null()
            && !matches!(
                name.as_str(),
                "delete_event"
                    | "unschedule_session"
                    | "remove_from_day_list"
                    | "reorder_day_entry"
            )
            && let Ok(id) = uuid(&args["id"])
            && (added_series.contains(&id)
                || data
                    .items
                    .iter()
                    .flat_map(|i| &i.plans)
                    .any(|p| p.repeat.is_some() && p.id == id))
        {
            args["exception_id"] = json!(Uuid::new_v4());
        }
        // A later step can check one date of a series added in this
        // transaction. Replay must produce the same ID as the first save.
        let rule = &args["rule"]["action"];
        if rule == "set"
            || (args["scope"] == "future" && rule != "remove")
            || (args["repeat"].is_string()
                && matches!(
                    name.as_str(),
                    "add_to_day_list" | "schedule_session" | "set_recurrence"
                ))
        {
            added_series.insert(uuid(&args["exception_id"]).or_else(|_| uuid(&args["id"]))?);
        }
    }
    completions::capture(steps, data, now);
    Ok(())
}

impl Action {
    pub(super) fn new(id: Uuid, action: String, body: Value, before: &Data, after: &Data) -> Self {
        let mut save = Self {
            id,
            action,
            body,
            before: difference(before, after),
            proposed: difference(after, before),
            conflict: None,
            blocked_by: None,
            reviewed_note: None,
            confirmed: None,
            limit: None,
        };
        if save.action == "import" {
            // These rows were mapped in the preview. Keep the same originals
            // on both sides so they are visible for review but never written.
            let lists: BTreeSet<_> = save
                .proposed
                .items
                .iter()
                .map(|i| i.list)
                .chain(
                    save.proposed
                        .views
                        .iter()
                        .flat_map(|v| v.list_ids().copied()),
                )
                .collect();
            let tags: BTreeSet<_> = save
                .proposed
                .items
                .iter()
                .flat_map(|i| i.tags.iter().copied())
                .chain(
                    save.proposed
                        .views
                        .iter()
                        .flat_map(|v| v.tag_ids().copied()),
                )
                .collect();
            for side in [&mut save.before, &mut save.proposed] {
                side.lists.extend(
                    before
                        .lists
                        .iter()
                        .filter(|l| lists.contains(&l.id))
                        .cloned(),
                );
                side.tags
                    .extend(before.tags.iter().filter(|t| tags.contains(&t.id)).cloned());
            }
        }
        if save.action == "import"
            || save.action == "batch"
                && save.proposed.items.iter().any(|i| {
                    let prior = save.before.items.iter().find(|old| old.id == i.id);
                    i.plans.iter().any(|p| {
                        !prior.is_some_and(|old| old.plans.iter().any(|q| p.same_schedule(q)))
                    }) || i.due.is_some()
                        && !prior
                            .is_some_and(|old| old.due == i.due && old.due_alert == i.due_alert)
                })
        {
            for key in SCHEDULE_SETTINGS {
                if let Some(value) = before.settings.get(key) {
                    save.before.settings.insert(key.into(), value.clone());
                    save.proposed
                        .settings
                        .entry(key.into())
                        .or_insert_with(|| value.clone());
                }
            }
        }
        save
    }

    pub(super) fn project(&self, data: &Data) -> Data {
        macro_rules! select {
            ($table:ident $(, $name:ident)?) => {{
                let ids: BTreeSet<_> = self
                    .before
                    .$table
                    .iter()
                    .chain(&self.proposed.$table)
                    .map(|r| r.id)
                    .collect();
                // Name collisions can involve different IDs. Include the
                // matching row of this type in Review, never in the merge.
                $(let names: BTreeSet<_> = self.proposed.$table.iter()
                    .filter(|_| self.conflict.is_some())
                    .map(|r| name_key(&r.$name)).collect();)?
                data.$table
                    .iter()
                    .filter(|r| ids.contains(&r.id)
                        $(|| !names.is_empty() && names.contains(&name_key(&r.$name)))?)
                    .cloned()
                    .collect()
            }};
        }
        Data {
            lists: select!(lists, name),
            tags: select!(tags),
            items: select!(items),
            views: select!(views, name),
            settings: self
                .before
                .settings
                .keys()
                .chain(self.proposed.settings.keys())
                .map(String::as_str)
                .chain(
                    SCHEDULE_SETTINGS
                        .into_iter()
                        .filter(|_| self.before.settings.contains_key("zone")),
                )
                .filter_map(|k| data.settings.get(k).map(|v| (k.to_string(), v.clone())))
                .collect(),
        }
    }

    // Rebalanced neighbors may precede the dragged task in the saved diff.
    // Explain the actual two choices using the latest server titles and order.
    pub(super) fn day_move_summary(&self, data: &Data) -> Option<String> {
        let [step] = steps(&self.body) else {
            return None;
        };
        if step["name"] != "reorder_day_entry" {
            return None;
        }
        let (task, plan, args) = self.day_reorders().next()?;
        let day = occurrence(args).unwrap_or(plan.day);
        let mut rows: Vec<_> = data
            .items
            .iter()
            .filter_map(|i| {
                let p = i.plans.iter().find(|p| p.on_day_list(day))?;
                Some((p.order_on(day), p.id, i))
            })
            .collect();
        rows.sort_unstable_by_key(|r| (r.0, r.1));
        let n = rows
            .iter()
            .position(|(_, id, i)| *id == plan.id && i.id == task)?;
        let title = |id| rows.iter().find(|r| r.1 == id).map(|r| &r.2.title);
        let phone = if let Ok(id) = uuid(&args["before"]) {
            format!("before “{}”", title(id)?)
        } else if let Ok(id) = uuid(&args["after"]) {
            format!("after “{}”", title(id)?)
        } else {
            "to the end".into()
        };
        let server = if n > 0 {
            format!("after “{}”", rows[n - 1].2.title)
        } else {
            "first".into()
        };
        Some(format!(
            "This phone moved “{}” {phone}. On the server it is {server}.",
            rows[n].2.title
        ))
    }

    pub(super) fn title(&self) -> String {
        if let Some((task, _, _)) = self.day_reorders().next()
            && let Some(item) = self.proposed.items.iter().find(|i| i.id == task)
        {
            return item.title.clone();
        }
        for data in [&self.proposed, &self.before] {
            if let Some(item) = data.items.first() {
                return item.title.clone();
            }
            if let Some(list) = data.lists.first() {
                return list.name.clone();
            }
            if let Some(tag) = data.tags.first() {
                return format!("#{}", tag.name);
            }
            if let Some(view) = data.views.first() {
                return view.name.clone();
            }
        }
        self.body["key"].as_str().unwrap_or("Reminder").to_owned()
    }

    fn day_reorders(&self) -> impl Iterator<Item = (Uuid, &Plan, &Value)> {
        reorders(&self.body, "reorder_day_entry").filter_map(|(id, args)| {
            self.proposed.items.iter().find_map(|i| {
                let plan = i.plans.iter().find(|p| p.id == id && p.start.is_none())?;
                Some((i.id, plan, args))
            })
        })
    }

    // A one-time row keeps its ID across dates. Check where it left,
    // then let subsequent drags follow the position it received on arrival.
    fn transfers(&self) -> impl Iterator<Item = (Uuid, &Plan)> {
        steps(&self.body).iter().filter_map(|step| {
            let name = step["name"].as_str()?;
            if !matches!(name, "move_day_entry" | "schedule_day_entry") {
                return None;
            }
            let args = &step["arguments"];
            let id = uuid(&args["id"]).ok()?;
            self.before.items.iter().find_map(|item| {
                let old = item
                    .plans
                    .iter()
                    .find(|p| p.id == id && p.start.is_none() && p.repeat.is_none())?;
                (name == "schedule_day_entry" || args["day"] != json!(old.day))
                    .then_some((item.id, old))
            })
        })
    }

    pub(super) fn replayed_positions(&self) -> impl Iterator<Item = Position> + '_ {
        self.positioned()
            .chain(self.transfers().map(|(_, p)| (p.id, None)))
    }

    fn positioned(&self) -> impl Iterator<Item = Position> + '_ {
        let ordinary = steps(&self.body).iter().filter_map(|s| {
            let name = s["name"].as_str()?;
            if name.starts_with("reorder_") && name != "reorder_day_entry" {
                Some((uuid(&s["arguments"]["id"]).ok()?, None))
            } else {
                None
            }
        });
        ordinary.chain(
            self.day_reorders()
                .map(|(_, p, args)| (p.id, p.repeat.as_ref().and(occurrence(args)))),
        )
    }

    // A prior unopposed renumbering can change both numeric positions.
    // When the server also moved this entry, compare the requested neighbor.
    pub(super) fn check_replayed_orders(&self, data: &Data, prior: &ReplayOrders) -> Result<()> {
        if prior.is_empty() {
            return Ok(());
        }
        for (item, old) in self.transfers() {
            if prior.get(&(old.id, None)) == Some(&ReplayOrder::Changed)
                && day_entry(data, item, old.id, old.day).is_some()
            {
                return Err(conflict(
                    "The Day list changed. Check where this entry belongs.",
                ));
            }
        }
        for (item, plan, args) in self.day_reorders() {
            let date = plan.repeat.as_ref().and(occurrence(args));
            let day = date.unwrap_or(plan.day);
            if prior.get(&(plan.id, date)) == Some(&ReplayOrder::Changed)
                && let Some(live) = day_entry(data, item, plan.id, day)
            {
                check_day_position(data, day, (live.order_on(day), plan.id), args)?;
            }
        }
        Ok(())
    }

    // A prior phone save can place an entry at a different numeric position
    // on each replay. Remember that position for later edits, even after the
    // prior save is acknowledged. Leave the requested neighbors intact.
    pub(super) fn rebase_orders(
        &mut self,
        base: &Data,
        replayed: &Data,
        aliases: &Aliases,
        prior: &ReplayOrders,
    ) -> Vec<(Position, ReplayOrder)> {
        let mut neighbors = Vec::new();
        if self.action != "batch" {
            return neighbors;
        }
        // An earlier save may have inserted a row, moved it to this list,
        // or moved it beside a neighbor whose own position changed.
        let rebase = |id, old: &mut i64, confirmed: Option<i64>, live: Option<i64>| {
            if let Some(order) = live
                && match prior.get(&(id, None)) {
                    Some(order) => *order == ReplayOrder::Known,
                    None => confirmed.is_none_or(|c| c == *old),
                }
            {
                *old = order;
            }
        };
        for (id, _) in reorders(&self.body, "reorder_task") {
            if let Some(old) = self.before.items.iter_mut().find(|i| i.id == id) {
                let order = |d: &Data| {
                    d.items
                        .iter()
                        .find(|i| i.id == id && i.list == old.list)
                        .map(|i| i.order)
                };
                rebase(id, &mut old.order, order(base), order(replayed));
            }
        }
        for (id, _) in reorders(&self.body, "reorder_list") {
            if let Some(old) = self.before.lists.iter_mut().find(|l| l.id == id) {
                let order = |d: &Data| d.lists.iter().find(|l| l.id == id).map(|l| l.order);
                rebase(id, &mut old.order, order(base), order(replayed));
            }
        }
        let moved: BTreeSet<_> = reorders(&self.body, "reorder_step")
            .map(|(id, _)| id)
            .collect();
        if !moved.is_empty() {
            let orders = |d: &Data| {
                d.items
                    .iter()
                    .flat_map(|i| {
                        i.checklist
                            .iter()
                            .filter(|s| moved.contains(&s.id))
                            .map(|s| ((i.id, s.id), s.order))
                    })
                    .collect::<BTreeMap<_, _>>()
            };
            let (confirmed, live) = (orders(base), orders(replayed));
            for item in &mut self.before.items {
                for step in &mut item.checklist {
                    let key = (item.id, step.id);
                    rebase(
                        step.id,
                        &mut step.order,
                        confirmed.get(&key).copied(),
                        live.get(&key).copied(),
                    );
                }
            }
        }
        let dates: BTreeSet<_> = self
            .day_reorders()
            .map(|(_, p, args)| occurrence(args).unwrap_or(p.day))
            .collect();
        let mut sources: BTreeMap<_, _> = self
            .before
            .items
            .iter_mut()
            .flat_map(|i| &mut i.plans)
            .filter(|p| p.start.is_none())
            .map(|p| ((p.id, p.day), (p, None)))
            .collect();
        if sources.is_empty() {
            return neighbors;
        }
        // An equivalent addition can have a different default order.
        // It may also carry a separate, competing drag on a later date.
        let adopted: BTreeSet<_> = aliases.records.values().copied().collect();
        for p in base.items.iter().flat_map(|i| &i.plans) {
            if p.start.is_none()
                && let Some((_, confirmed)) = sources.get_mut(&(p.id, p.day))
            {
                *confirmed = Some(p);
            }
        }
        // A successful reorder establishes its target's position even if
        // the neighbor had moved first and no numeric change was needed.
        // A bystander's renumbering must never hide a competing server move.
        for p in replayed.items.iter().flat_map(|i| &i.plans) {
            if p.start.is_some() {
                continue;
            }
            let Some((old, confirmed)) = sources.remove(&(p.id, p.day)) else {
                continue;
            };
            // A tight gap renumbers neighbors as well as the dragged entry.
            // Rebase them on the same date so a second renumbering can follow
            // the first, even after the first save leaves the queue.
            for &day in &dates {
                if !p.on_day_list(day) || !old.on_day_list(day) {
                    continue;
                }
                let position = (p.id, old.repeat.as_ref().map(|_| day));
                if let Some(c) = confirmed {
                    let status = prior.get(&position).copied().unwrap_or_else(|| {
                        let status = if c.on_day_list(day) && c.order_on(day) == old.order_on(day) {
                            ReplayOrder::Known
                        } else {
                            ReplayOrder::Changed
                        };
                        neighbors.push((position, status));
                        status
                    });
                    if status == ReplayOrder::Changed {
                        continue;
                    }
                }
                if old.repeat.is_some() {
                    // Copy the actual override. A phone-created series may also
                    // have a new default when its addition is replayed.
                    if let Some(&order) = p.day_orders.get(&day) {
                        old.day_orders.insert(day, order);
                    } else {
                        old.day_orders.remove(&day);
                    }
                }
            }
            rebase(
                p.id,
                &mut old.order,
                confirmed
                    .filter(|_| !adopted.contains(&p.id))
                    .map(|c| c.order),
                Some(p.order),
            );
        }
        neighbors
    }

    fn writes(&self) -> Fields {
        let mut fields = delta(&self.before, &self.proposed);
        if self.action == "batch" {
            // A server-side renumbering may touch an entire list. Only the
            // explicit target is being moved. Regenerate all other positions.
            fields.retain(|key, value| {
                if key.starts_with("alarm/") {
                    return false;
                } // derived pruning
                // Removing a step also ends any move still waiting for it.
                !key.ends_with("/order") || value.is_null() && key.contains("/step/")
            });
            let targets: BTreeSet<_> = self.positioned().collect();
            // A replayed addition can now have the same numeric position
            // the user originally got by dragging. It may still be on the
            // wrong side of the named neighbor. Preserve the reorder intent.
            if !targets.is_empty() {
                for list in &self.proposed.lists {
                    if targets.contains(&(list.id, None)) {
                        fields.insert(format!("{}/order", list.id), json!(list.order));
                    }
                }
                for item in &self.proposed.items {
                    if targets.contains(&(item.id, None)) {
                        fields.insert(format!("{}/order", item.id), json!(item.order));
                    }
                    for step in &item.checklist {
                        if targets.contains(&(step.id, None)) {
                            fields.insert(
                                format!("{}/step/{}/order", item.id, step.id),
                                json!(step.order),
                            );
                        }
                    }
                }
                for (task, p, args) in self.day_reorders() {
                    let day = p.repeat.as_ref().and(occurrence(args));
                    // A move back to the default removes the override.
                    let value = match day {
                        Some(d) => json!(p.day_orders.get(&d)),
                        None => json!(p.order),
                    };
                    fields.insert(position_field(task, p.id, day), value);
                }
            }
        }
        fields
    }

    pub(super) fn fields(&self) -> Vec<String> {
        self.writes().into_keys().collect()
    }

    pub(super) fn depends_on(&self, predecessor: &Action) -> bool {
        self.dependencies().depends_on(&predecessor.dependencies())
    }

    pub(super) fn dependencies(&self) -> Dependencies {
        let writes = self.fields();
        let schedule = writes
            .iter()
            .any(|k| k.contains("/plan/") || k.ends_with("/deadline") || k.starts_with("alarm/"))
            || self
                .proposed
                .items
                .iter()
                .any(|i| !i.plans.is_empty() && !self.before.items.iter().any(|p| p.id == i.id));
        // References include a changed list/tag, the neighbor of a reorder,
        // the root of a split and a parent that's only being scheduled.
        let mut ids = BTreeSet::new();
        let mut neighbors = BTreeSet::new();
        let mut day_refs = BTreeSet::new();
        let mut series_from = BTreeMap::<Uuid, NaiveDate>::new();
        let mut links = BTreeSet::new();
        if let Some(id) = self.reviewed_note {
            links.insert(format!("{id}/url"));
        }
        for s in steps(&self.body) {
            let a = &s["arguments"];
            if s["name"] == "append_note"
                && a["expected_url"].is_string()
                && let Some(task) = a["id"].as_str()
            {
                links.insert(format!("{task}/url"));
            }
            if let (Some(day), Ok(id)) = (occurrence(a), uuid(&a["id"])) {
                // Splitting or ending a series can remove dates from the
                // original ID. Wait for outstanding moves on those dates.
                let from = match a["scope"].as_str() {
                    Some("all") => Some(NaiveDate::MIN),
                    Some("future") => Some(day),
                    _ => None,
                };
                if let Some(from) = from {
                    let entry = series_from.entry(id).or_insert(from);
                    *entry = (*entry).min(from);
                } else {
                    day_refs.insert((day, id));
                }
            }
            neighbors.extend(
                ["before", "after"]
                    .into_iter()
                    .filter_map(|k| a[k].as_str().map(str::to_owned)),
            );
            for k in [
                "id", "task_id", "list_id", "tag_id", "before", "after", "plan_id",
            ] {
                if let Some(id) = a[k].as_str() {
                    ids.insert(id.to_owned());
                }
            }
            for k in [
                "lists",
                "exclude_lists",
                "tags",
                "tags_all",
                "tags_any",
                "tags_none",
            ] {
                if let Some(arr) = a[k].as_array() {
                    ids.extend(arr.iter().filter_map(Value::as_str).map(str::to_owned));
                }
            }
        }
        for (_, p, args) in self.day_reorders() {
            let day = occurrence(args).unwrap_or(p.day);
            for id in ["before", "after"]
                .iter()
                .filter_map(|k| uuid(&args[k]).ok())
            {
                day_refs.insert((day, id));
            }
        }
        if let Some(id) = self.body["id"].as_str() {
            ids.extend(id.split(':').take(2).map(str::to_owned));
        }
        Dependencies {
            steps: checklist::changed(&writes),
            history: self.completions(),
            writes,
            schedule,
            ids,
            neighbors,
            day_refs,
            series_from,
            links,
        }
    }

    // Appending keeps whatever the notes say when it is applied, so both
    // additions survive an edit on the server. A batch that also replaces the
    // notes still needs a decision, as does an item that no longer exists.
    fn appended_notes(&self) -> BTreeSet<String> {
        let ids = |append: bool| {
            steps(&self.body)
                .iter()
                .filter(move |s| {
                    if append {
                        s["name"] == "append_note"
                    } else {
                        s["arguments"].get("notes").is_some()
                    }
                })
                .filter_map(|s| s["arguments"]["id"].as_str())
                .map(|id| format!("{id}/notes"))
                .collect::<BTreeSet<_>>()
        };
        &ids(true) - &ids(false)
    }

    /// A full rewrite uses the ordinary revision-checked update command.
    /// Preserve the link locally before assigning a newer revision on replay.
    pub(super) fn keep_note_condition(&mut self, prior: &Action) {
        let [item] = prior.proposed.items.as_slice() else {
            return;
        };
        let id = item.id;
        let on_item = |step: &Value| uuid(&step["arguments"]["id"]).ok() == Some(id);
        if prior.reviewed_note != Some(id)
            && !steps(&prior.body).iter().any(|s| {
                s["name"] == "append_note"
                    && s["arguments"]["expected_url"].is_string()
                    && on_item(s)
            })
        {
            return;
        }
        if steps(&self.body)
            .iter()
            .any(|s| s["arguments"]["notes"].is_string() && on_item(s))
            && let Some(old) = self.before.items.iter().find(|i| i.id == id)
            && self
                .proposed
                .items
                .iter()
                .any(|i| i.id == id && i.notes != old.notes)
        {
            self.reviewed_note = Some(id);
        }
    }

    // A link-based append is only satisfied when the same item still
    // represents the chosen page, even if the text already matches.
    fn check_links(&self, current: &Data) -> Result<()> {
        let check = |task: Uuid, url: &str| {
            if let Some(item) = current.items.iter().find(|i| i.id == task)
                && !(url == item.url
                    || !url.is_empty() && crate::links::Link::parse(url)?.matches(&item.url))
            {
                return Err(conflict(
                    "The link on this item changed. Check that the note still belongs here.",
                ));
            }
            Ok(())
        };
        if let Some(task) = self.reviewed_note {
            let old = self
                .before
                .items
                .iter()
                .find(|i| i.id == task)
                .ok_or_else(|| conflict("Review the link before saving this note."))?;
            check(task, &old.url)?;
        }
        let mut changed = BTreeSet::new();
        for s in steps(&self.body) {
            let a = &s["arguments"];
            let Some(id) = a["id"].as_str() else { continue };
            if s["name"] == "append_note"
                && let Some(url) = a["expected_url"].as_str()
                && !changed.contains(id)
            {
                check(uuid(&a["id"])?, url)?;
            }
            // The command itself checks a link set earlier in this batch.
            if let Some(link) = a["url"].as_str()
                && let Ok(task) = uuid(&a["id"])
                && self
                    .before
                    .items
                    .iter()
                    .find(|i| i.id == task)
                    .is_none_or(|i| i.url != link)
            {
                changed.insert(id);
            }
        }
        Ok(())
    }

    // Equal order numbers on different replicas can refer to different
    // neighbors. Only accept a matching number if the command's requested
    // position is already satisfied on the destination list or date.
    fn check_positions(&self, current: &Data, remote: &Fields) -> Result<()> {
        for (id, args) in reorders(&self.body, "reorder_list") {
            if let Some(list) = self.proposed.lists.iter().find(|l| l.id == id)
                && remote.get(&format!("{id}/order")) == Some(&json!(list.order))
                && !positioned(
                    current.lists.iter().map(|l| (l.order, l.id)).collect(),
                    (list.order, id),
                    args,
                )
            {
                return Err(conflict(
                    "The list order changed. Check where this list belongs.",
                ));
            }
        }
        for (id, args) in reorders(&self.body, "reorder_step") {
            if let Some((task, step)) = self
                .proposed
                .items
                .iter()
                .find_map(|i| Some((i.id, i.checklist.iter().find(|s| s.id == id)?)))
                && remote.get(&format!("{task}/step/{id}/order")) == Some(&json!(step.order))
                && let Some(live) = current.items.iter().find(|i| i.id == task)
                && !positioned(
                    live.checklist.iter().map(|s| (s.order, s.id)).collect(),
                    (step.order, id),
                    args,
                )
            {
                return Err(conflict(
                    "The checklist changed. Check where this step belongs.",
                ));
            }
        }
        for (id, args) in reorders(&self.body, "reorder_task") {
            let Some(task) = self.proposed.items.iter().find(|i| i.id == id) else {
                continue;
            };
            if remote.get(&format!("{id}/order")) != Some(&json!(task.order)) {
                continue;
            }
            let rows = current
                .items
                .iter()
                .filter(|i| !i.event && i.list == task.list)
                .map(|i| (i.order, i.id))
                .collect();
            if !positioned(rows, (task.order, id), args) {
                return Err(conflict("The list changed. Check where this task belongs."));
            }
        }
        for (item, plan, args) in self.day_reorders() {
            let date = plan.repeat.as_ref().and(occurrence(args));
            let day = date.unwrap_or(plan.day);
            // A saved edit can detach the occurrence and reorder the resulting
            // row in the same batch. Until replay, a competing move on the
            // server still belongs to the original occurrence.
            let root = steps(&self.body).iter().find_map(|step| {
                let a = &step["arguments"];
                (uuid(&a["exception_id"]).ok() == Some(plan.id) && occurrence(a) == Some(day))
                    .then(|| uuid(&a["id"]).ok())?
            });
            let id = root.unwrap_or(plan.id);
            let target = if root.is_some() || date.is_some() {
                // A series may acquire a different default or stop repeating.
                // In either case a day-specific drag still needs a valid target.
                let Some(old) = day_entry(&self.before, item, id, day) else {
                    continue; // Added within this batch.
                };
                let Some(live) = day_entry(current, item, id, day).filter(|p| p.repeat.is_some())
                else {
                    return Err(conflict(
                        "The repeating Day entry changed. Check the date before moving it.",
                    ));
                };
                if old.order_on(day) == live.order_on(day) {
                    continue;
                }
                (live.order_on(day), id)
            } else {
                if remote.get(&position_field(item, id, None)) != Some(&json!(plan.order)) {
                    continue;
                }
                (plan.order, id)
            };
            check_day_position(current, day, target, args)?;
        }
        Ok(())
    }

    // Compare the fields this action changes, including changes made to a
    // record since deleted. Unrelated placements can pass independently.
    fn compare(&self, current: &Data, appended: &BTreeSet<String>) -> Result<bool> {
        if self.action == "import"
            && (self.before.lists.iter().any(|old| {
                !current
                    .lists
                    .iter()
                    .any(|l| l.id == old.id && l.name == old.name)
            }) || self.before.tags.iter().any(|old| {
                !current
                    .tags
                    .iter()
                    .any(|t| t.id == old.id && t.name == old.name)
            }))
        {
            return Err(conflict(
                "A list or tag selected for import changed. Check the current destination.",
            ));
        }
        if matches!(self.action.as_str(), "import" | "batch")
            && self.before.settings.contains_key("zone")
            && SCHEDULE_SETTINGS
                .iter()
                .any(|&k| self.before.settings.get(k) != current.settings.get(k))
        {
            return Err(conflict(
                "Calendar or reminder settings changed. Check the time zone and alert choices before applying.",
            ));
        }
        let mut local = self.writes();
        self.drop_settled(current, &mut local)?;
        let remote = delta(&self.before, &self.project(current));
        self.check_positions(current, &remote)?;
        self.check_links(current)?;
        if local.iter().all(|(k, v)| remote.get(k) == Some(v)) {
            return Ok(true);
        }
        for (key, value) in &local {
            if remote.get(key) == Some(value) {
                continue;
            }
            // Numeric order can change as a side effect of a neighbor
            // rebalance. It never alters what the user chose to delete.
            if remote
                .keys()
                .filter(|k| *k != key || !appended.contains(key))
                .any(|k| {
                    overlap(key, k)
                        && (!(value.is_null()
                            && day_position(key).is_none()
                            && k.ends_with("/order"))
                            || checklist::moved(&self.before, current, k))
                })
            {
                return Err(conflict(
                    "This value also changed on the server. Compare both versions.",
                ));
            }
        }
        Ok(false)
    }

    pub(super) fn snooze_conflict(&self) -> bool {
        self.action == "snooze_reminder"
            && self.conflict.as_ref().is_some_and(|e| e.code == "conflict")
    }

    /// A dismissal or a changed trigger has no new time to compare.
    fn snooze_times(&self, data: &Data) -> Option<(i64, i64)> {
        if !self.snooze_conflict() {
            return None;
        }
        let id = self.body["id"].as_str()?;
        let at = data.settings.get(OVERRIDES)?.get(id)?["at"].as_i64()?;
        Some((self.body["until"].as_i64()?, at))
    }

    pub(super) fn competing_snooze(&self, data: &Data) -> Option<i64> {
        let (mine, other) = self.snooze_times(data)?;
        (mine != other).then_some(other)
    }

    pub(super) fn snooze_applied(&self, data: &Data) -> bool {
        self.snooze_times(data).is_some_and(|(mine, at)| mine == at)
    }

    pub(super) fn alarm_body(
        &self,
        data: &Data,
        now: DateTime<Utc>,
        force: bool,
    ) -> Result<Option<Value>> {
        let id = self.body["id"]
            .as_str()
            .ok_or_else(|| Error::invalid("Missing reminder."))?;
        let Some(alarm) = time::alarm(data, id) else {
            return Ok(None);
        };
        if self.action == "dismiss_reminder" && alarm.at < time::override_cutoff(now) {
            return Ok(None);
        }
        if self.action == "snooze_reminder" {
            let until = self.body["until"]
                .as_i64()
                .ok_or_else(|| Error::invalid("Missing snooze time."))?;
            if until <= now.timestamp_millis() || until == alarm.at {
                return Ok(None);
            }
            // A server snooze that already rang no longer competes with
            // the phone's later reminder. A dismissal still wins above.
            if !force
                && alarm.at > now.timestamp_millis()
                && self
                    .before
                    .settings
                    .get(OVERRIDES)
                    .and_then(|v| v.get(id))
                    .map(|v| &v["at"])
                    != data
                        .settings
                        .get(OVERRIDES)
                        .and_then(|v| v.get(id))
                        .map(|v| &v["at"])
            {
                return Err(conflict("The reminder was snoozed to a different time."));
            }
        }
        let mut body = self.body.clone();
        body["expected_revision"] = json!(alarm.revision);
        Ok(Some(body))
    }

    pub(super) fn body_for(
        &self,
        data: &Data,
        now: DateTime<Utc>,
        force: bool,
    ) -> Result<Option<Value>> {
        if matches!(self.action.as_str(), "snooze_reminder" | "dismiss_reminder") {
            return self.alarm_body(data, now, force);
        }
        let appended = self.appended_notes();
        if !force && self.compare(data, &appended)? {
            return Ok(None);
        }
        let mut body = self.body.clone();
        if self.action == "preference" {
            body["previous"] = json!(data.settings.get(body["key"].as_str().unwrap_or("")));
        }
        if self.action != "batch" {
            return Ok(Some(body));
        }
        if let Some(guards) = body.get_mut("guard").and_then(Value::as_array_mut) {
            for guard in guards {
                if let Some(r) = revision(data, &guard["id"]) {
                    guard["revision"] = json!(r);
                }
            }
        }
        let steps = body["steps"]
            .as_array_mut()
            .ok_or_else(|| Error::invalid("Missing steps."))?;
        checklist::rebase(steps, self, data, force);
        let mut written = BTreeSet::new();
        steps.retain_mut(|s| {
            let name = s["name"].as_str().unwrap_or("").to_owned();
            let args = &mut s["arguments"];
            let id = uuid(&args["id"]).ok();
            if args.get("expected_revision").is_some()
                && let Some(r) = revision(data, &args["id"])
            {
                args["expected_revision"] = json!(r);
            }
            // A catalog deletion already removed the corresponding
            // memberships. Keep independent additions in the same batch.
            if name == "detach_tag"
                && let Ok(tag) = uuid(&args["tag_id"])
                && !data.tags.iter().any(|t| t.id == tag)
                && self
                    .before
                    .items
                    .iter()
                    .any(|old| Some(old.id) == id && old.tags.contains(&tag))
                && data
                    .items
                    .iter()
                    .any(|i| Some(i.id) == id && !i.tags.contains(&tag))
            {
                return false;
            }
            // The owner compared the links and chose to apply this anyway.
            // Keep even a missing link as a condition. Another device can
            // still point the task at a page the owner has not seen.
            if force
                && args.get("expected_url").is_some()
                && !written.contains(&(id, "url"))
                && let Some(item) = data.items.iter().find(|i| Some(i.id) == id)
            {
                args["expected_url"] = json!(item.url);
            }
            if name == "append_note" {
                // A reviewed link change or another step can still require
                // this batch after the entire note has already converged.
                if let Some(task) = id
                    && appended.contains(&format!("{task}/notes"))
                    && let Some(mine) = self.proposed.items.iter().find(|i| i.id == task)
                    && data
                        .items
                        .iter()
                        .any(|i| i.id == task && i.notes == mine.notes)
                {
                    return false;
                }
                written.insert((id, "notes"));
            }
            if matches!(name.as_str(), "update_task" | "update_event")
                && let Some(old) = self.before.items.iter().find(|i| Some(i.id) == id)
            {
                let fields = args.as_object_mut().unwrap();
                for (key, val) in [
                    ("title", json!(old.title)),
                    ("notes", json!(old.notes)),
                    ("url", json!(old.url)),
                    ("estimate_minutes", json!(old.estimate_minutes)),
                    ("list_id", json!(old.list)),
                ] {
                    if fields.get(key) == Some(&val) && !written.contains(&(id, key)) {
                        fields.remove(key);
                    } else if fields.contains_key(key) {
                        written.insert((id, key));
                    }
                }
                if fields.len() == 2 {
                    return false;
                }
            }
            // A local revision can be translated to its server revision only
            // when all content behind that decision is still identical.
            if let Ok(task) = uuid(&args["confirm_past_due"]["task_id"])
                && let Some(old) = self.before.items.iter().find(|i| i.id == task)
                && let Some(current) = data.items.iter().find(|i| i.id == task)
                && decision_content(&name, old) == decision_content(&name, current)
            {
                args["confirm_past_due"]["revision"] = json!(current.revision);
            }
            true
        });
        self.rebase_completions(steps, data, now, force)?;
        Ok((force || !steps.is_empty()).then_some(body))
    }
}

fn remap(id: &mut Uuid, map: &Aliases) {
    if let Some(new) = map.records.get(id) {
        *id = *new;
    }
}

fn remap_alarm(key: &str, map: &Aliases) -> String {
    key.split(':')
        .map(|s| {
            Uuid::parse_str(s)
                .ok()
                .and_then(|id| map.records.get(&id))
                .map(ToString::to_string)
                .unwrap_or_else(|| s.to_string())
        })
        .collect::<Vec<_>>()
        .join(":")
}

fn remap_data(data: &mut Data, map: &Aliases) {
    for l in &mut data.lists {
        remap(&mut l.id, map);
    }
    for tag in &mut data.tags {
        remap(&mut tag.id, map);
    }
    for view in &mut data.views {
        remap(&mut view.id, map);
        for id in view
            .lists
            .iter_mut()
            .chain(&mut view.exclude_lists)
            .chain(&mut view.tags_all)
            .chain(&mut view.tags_any)
            .chain(&mut view.tags_none)
        {
            remap(id, map);
        }
    }
    for i in &mut data.items {
        let task = i.id;
        remap(&mut i.id, map);
        remap(&mut i.list, map);
        for t in &mut i.tags {
            remap(t, map);
        }
        for p in &mut i.plans {
            remap(&mut p.id, map);
        }
        for step in &mut i.checklist {
            remap(&mut step.id, map);
        }
        for c in &mut i.completions {
            if let Some(id) = map.history.get(&(task, c.id)) {
                c.id = *id;
            }
        }
    }
    if let Some(entries) = data
        .settings
        .get_mut(OVERRIDES)
        .and_then(Value::as_object_mut)
    {
        *entries = std::mem::take(entries)
            .into_iter()
            .map(|(id, v)| (remap_alarm(&id, map), v))
            .collect();
    }
}

fn remap_args(value: &mut Value, map: &Aliases) {
    if let Some(obj) = value.as_object_mut() {
        if let Some(task) = obj.get("id").and_then(|v| uuid(v).ok())
            && let Some(id) = obj.get_mut("completion_id")
            && let Ok(original) = uuid(id)
            && let Some(replacement) = map.history.get(&(task, original))
        {
            *id = json!(replacement);
        }
        for (key, v) in obj.iter_mut() {
            match key.as_str() {
                "id" | "task_id" | "plan_id" | "tag_id" | "list_id" | "exception_id" | "before"
                | "after" => {
                    if let Some(s) = v.as_str() {
                        *v = json!(remap_alarm(s, map));
                    }
                }
                "tags" | "lists" | "exclude_lists" | "tags_all" | "tags_none" | "tags_any" => {
                    if let Some(values) = v.as_array_mut() {
                        for id in values {
                            if let Ok(old) = uuid(id)
                                && let Some(mapped) = map.records.get(&old)
                            {
                                *id = json!(mapped);
                            }
                        }
                    }
                }
                "arguments" | "confirm_past_due" | "session" => remap_args(v, map),
                "guard" | "steps" | "checklist" | "plans" => {
                    if let Some(values) = v.as_array_mut() {
                        for item in values {
                            remap_args(item, map);
                        }
                    }
                }
                _ => {}
            }
        }
    }
}

impl Action {
    pub(super) fn remap(&mut self, map: &Aliases) {
        if map.is_empty() {
            return;
        }
        remap_args(&mut self.body, map);
        remap_data(&mut self.before, map);
        remap_data(&mut self.proposed, map);
        if let Some(id) = &mut self.reviewed_note {
            remap(id, map);
        }
        for ids in self.confirmed.iter_mut().flat_map(BTreeMap::values_mut) {
            for id in ids {
                remap(id, map);
            }
        }
    }

    // A selection is appended in order, or prepended in reverse. An
    // already present member is equivalent only if the matching members
    // together occupy that edge in the requested order. Place any missing
    // members first, then fit the existing entries beside them.
    fn place_day_groups(
        &self,
        current: &Data,
        aliases: &Aliases,
        reviewed: bool,
        replacements: &mut Vec<Value>,
    ) -> Result<()> {
        let commands = steps(&self.body);
        let edges: BTreeSet<_> = commands
            .iter()
            .filter(|s| s["name"] == "add_to_day_list")
            .filter_map(|s| {
                let args = &s["arguments"];
                Some((args["day"].as_str()?, args["at_top"] == true))
            })
            .collect();
        for &(day, top) in &edges {
            // The same selection can also move a Day entry or detach a
            // session. Its commands follow the same insertion order.
            let mut group = Vec::new();
            for s in commands {
                let a = &s["arguments"];
                if a["day"] != day {
                    continue;
                }
                match s["name"].as_str() {
                    Some("add_to_day_list") if (a["at_top"] == true) == top => {
                        group.push(uuid(&a["id"])?)
                    }
                    Some("move_day_entry" | "move_session_to_day_list")
                        if !edges.contains(&(day, !top)) =>
                    {
                        group.push(uuid(
                            a.get("exception_id")
                                .filter(|id| !id.is_null())
                                .unwrap_or(&a["id"]),
                        )?)
                    }
                    _ => {}
                }
            }
            let matched: Vec<_> = group
                .iter()
                .filter_map(|id| aliases.records.get(id).copied())
                .collect();
            if matched.is_empty() {
                continue;
            }
            let day: chrono::NaiveDate = parse(json!(day))?;
            let mut existing = current
                .items
                .iter()
                .flat_map(|i| &i.plans)
                .filter(|p| p.on_day_list(day))
                .collect::<Vec<_>>();
            existing.sort_unstable_by_key(|p| (p.order_on(day), p.id));
            if top {
                existing.reverse();
            }
            let edge = existing.iter().map(|p| p.id).collect::<Vec<_>>();
            let agrees = edge.ends_with(&matched);
            if !agrees && !reviewed {
                return Err(conflict(
                    "This day already has a different order for the selected tasks.",
                ));
            }
            let first_missing = group
                .iter()
                .position(|id| !aliases.records.contains_key(id))
                .unwrap_or(group.len());
            // The matching prefix is already in place unless its order
            // was disputed. Work inward from the outermost inserted row.
            let rest = if agrees {
                &group[first_missing..]
            } else {
                &group[..]
            };
            let mut neighbor = group
                .iter()
                .rev()
                .find(|id| !aliases.records.contains_key(id))
                .or_else(|| edge.last())
                .copied();
            for id in rest.iter().rev() {
                if let Some(&canonical) = aliases.records.get(id) {
                    if let Some(anchor) = neighbor.filter(|n| *n != canonical) {
                        // body_for supplies the current revision just like
                        // it does for reorders issued directly by the user.
                        let mut args = json!({"id":canonical,"expected_revision":0});
                        if existing
                            .iter()
                            .any(|p| p.id == canonical && p.repeat.is_some())
                        {
                            args["occurrence"] = json!(day);
                        }
                        let outward = Some(id) == rest.last();
                        args[if top == outward { "before" } else { "after" }] = json!(anchor);
                        replacements.push(json!({"name":"reorder_day_entry","arguments":args}));
                    }
                    neighbor = Some(canonical);
                } else {
                    neighbor = Some(*id);
                }
            }
        }
        Ok(())
    }

    // A check from a Day row or notification is a single step. Detaching
    // other dates changes the same series' skip list, but not this check.
    // Concurrent checks of this date can produce two IDs for the same row.
    fn rebase_day_check(&mut self, current: &Data, map: &mut Aliases) -> Result<()> {
        let [step] = steps(&self.body) else {
            return Ok(());
        };
        let args = &step["arguments"];
        if step["name"] != "finish_day_entry" || args["exception_id"].is_null() {
            return Ok(());
        }
        let root = uuid(&args["id"])?;
        let child = uuid(&args["exception_id"])?;
        let day = parse(args["occurrence"].clone())?;
        let Some((task, old)) = self
            .before
            .items
            .iter_mut()
            .find_map(|i| Some((i.id, i.plans.iter_mut().find(|p| p.id == root)?)))
        else {
            return Ok(());
        };
        let (Some(live), Some(mine)) = (
            current.items.iter().find(|i| i.id == task),
            self.proposed.items.iter_mut().find(|i| i.id == task),
        ) else {
            return Ok(());
        };
        if let Some(series) = live.plans.iter().find(|p| p.id == root) {
            if series.skip == old.skip {
                return Ok(());
            }
            // Do not hide a rule, clock or other change to the series.
            let mut same = series.clone();
            same.revision = old.revision;
            same.skip.clone_from(&old.skip);
            same.order = old.order;
            same.day_orders.clone_from(&old.day_orders);
            let skipped: BTreeSet<_> = series.skip.iter().copied().collect();
            if same != *old || old.skip.iter().any(|d| !skipped.contains(d)) {
                return Ok(());
            }
            old.skip.clone_from(&series.skip);
            old.skip.retain(|&d| d != day);
            if let Some(next) = mine.plans.iter_mut().find(|p| p.id == root) {
                next.skip.clone_from(&old.skip);
                next.skip.push(day);
                next.skip.sort_unstable();
            }
            if series.on_day_list(day) {
                return Ok(());
            }
        }
        // A removed or rescheduled date must stay in review. Only adopt an
        // equivalent detached check so a later reopen targets the right row.
        if let Some(checked) = live.plans.iter().find(|p| p.on_day_list(day))
            && let Some(local) = mine.plans.iter().find(|p| p.id == child)
        {
            let mut same = checked.clone();
            same.id = child;
            same.revision = local.revision;
            same.order = local.order;
            if same == *local {
                let mut adopted = Aliases::default();
                adopted.records.insert(child, checked.id);
                self.remap(&adopted);
                map.extend(adopted);
            }
        }
        Ok(())
    }

    // Coalesce the domain identities that are unique independent of their
    // UUID. Never rewrite arbitrary text, e.g. notes containing a UUID.
    pub(super) fn aliases(
        &mut self,
        current: &Data,
        map: &mut Aliases,
        reviewed: bool,
    ) -> Result<()> {
        if self.action != "batch" {
            return Ok(());
        }
        self.rebase_day_check(current, map)?;
        if reviewed {
            let restored = checklist::replacements(steps(&self.body), &self.before, current);
            self.remap(&restored);
            map.extend(restored);
        }
        let mut adopted = Aliases::default();
        self.adopt_completions(current, &mut adopted, reviewed);
        let mut days = Vec::new();
        let mut replacements = Vec::new();
        for step in steps(&self.body) {
            let a = &step["arguments"];
            if step["name"] == "create_tag" {
                let key = name_key(a["name"].as_str().unwrap_or("").trim());
                if let Some(tag) = current.tags.iter().find(|t| name_key(&t.name) == key) {
                    adopted.records.insert(uuid(&a["id"])?, tag.id);
                }
            }
            if step["name"] != "add_to_day_list" {
                continue;
            }
            let task = uuid(&a["task_id"])?;
            let Some(item) = current.items.iter().find(|i| i.id == task) else {
                continue;
            };
            let day = parse(a["day"].clone())?;
            let Some(canonical) = item.plans.iter().find(|p| p.on_day_list(day)) else {
                continue;
            };
            let id = uuid(&a["id"])?;
            let Some(proposed) = self
                .proposed
                .items
                .iter()
                .find(|i| i.id == task)
                .and_then(|i| i.plans.iter().find(|p| p.id == id))
            else {
                continue;
            };
            let mut p = proposed.clone();
            p.id = canonical.id;
            p.revision = canonical.revision;
            p.order = canonical.order;
            p.day_orders.clone_from(&canonical.day_orders);
            if p != *canonical && (p.routine() || canonical.routine()) {
                // An occurrence is not interchangeable with a whole series,
                // even after the owner reviews it. Replacing an entry in this
                // case could silently lose the remaining dates or their checks.
                return Err(Error::new(
                    "day_entry_exists",
                    "This date already has a Day entry. Keep the server version or save a copy to preserve both schedules.",
                ));
            }
            if !reviewed && p != *canonical {
                return Err(conflict(
                    "This day already has a different order or reminder for the task.",
                ));
            }
            // add_to_day_list is idempotent. When the user keeps the
            // phone version, explicitly edit the canonical server entry.
            if p.alert != canonical.alert {
                let mut args = json!({"id":p.id,"expected_revision":p.revision,"source":"plan"});
                let name = if p.alert.is_empty() {
                    "delete_reminder"
                } else {
                    args["clock"] = json!(p.alert);
                    "set_reminder"
                };
                replacements.push(json!({"name":name,"arguments":args}));
            }
            adopted.records.insert(id, p.id);
            days.push((task, p));
        }
        if adopted.is_empty() {
            return Ok(());
        }
        if !days.is_empty() {
            self.place_day_groups(current, &adopted, reviewed, &mut replacements)?;
        }
        self.proposed
            .tags
            .retain(|t| !adopted.records.contains_key(&t.id));
        if let Some(steps) = self.body.get_mut("steps").and_then(Value::as_array_mut) {
            steps.retain(|s| {
                !uuid(&s["arguments"]["id"]).is_ok_and(|id| adopted.records.contains_key(&id))
            });
            steps.extend(replacements);
        }
        self.remap(&adopted);
        for (task, p) in days {
            if let Some(item) = self.before.items.iter_mut().find(|i| i.id == task) {
                item.plans.push(p.clone());
            }
            if let Some(plan) = self
                .proposed
                .items
                .iter_mut()
                .find(|i| i.id == task)
                .and_then(|i| i.plans.iter_mut().find(|x| x.id == p.id))
            {
                *plan = p;
            }
        }
        map.extend(adopted);
        Ok(())
    }

    pub(super) fn apply_to(
        &self,
        current: &Data,
        device: Uuid,
        seq: i64,
        now: DateTime<Utc>,
        body: Value,
    ) -> Result<Data> {
        match self.action.as_str() {
            "undo" => self.inverse(current, seq, now),
            "import" => import::merge(current, &parse(body)?, device, seq),
            action => rules::apply(current, device, seq, now, action, body),
        }
    }

    // The inverse is stored as before=post-edit, proposed=pre-edit. Refuse
    // to replace any subsequently changed parent, matching the server guard.
    pub(super) fn inverse(&self, current: &Data, seq: i64, now: DateTime<Utc>) -> Result<Data> {
        let mut next = current.clone();
        macro_rules! restore {
            ($rows:ident) => {{
                let ids: BTreeSet<_> = self
                    .before
                    .$rows
                    .iter()
                    .chain(&self.proposed.$rows)
                    .map(|r| r.id)
                    .collect();
                for id in &ids {
                    let old = self.before.$rows.iter().find(|r| r.id == *id);
                    let live = current.$rows.iter().find(|r| r.id == *id);
                    if old.map(content) != live.map(content) {
                        return Err(conflict("Changes since the original save prevent Undo."));
                    }
                }
                next.$rows.retain(|r| !ids.contains(&r.id));
                next.$rows.extend(self.proposed.$rows.iter().cloned());
            }};
        }
        restore!(items);
        // The saved copy can predate the first download that knew when an
        // item was created. Undo reverses the edit, not what was learned.
        for id in self.proposed.items.iter().map(|i| i.id) {
            let live = current.items.iter().find(|i| i.id == id);
            if let Some(at) = live.and_then(|i| i.created_at)
                && let Some(item) = next.items.iter_mut().find(|i| i.id == id)
            {
                item.created_at = Some(at);
            }
        }
        restore!(lists);
        restore!(tags);
        restore!(views);
        if let Some(entries) = self
            .proposed
            .settings
            .get(OVERRIDES)
            .and_then(Value::as_object)
        {
            let restore = entries
                .iter()
                .filter(|(k, _)| {
                    self.before
                        .settings
                        .get(OVERRIDES)
                        .is_none_or(|v| v.get(*k).is_none())
                })
                .map(|(id, v)| (id.clone(), v.clone()))
                .collect();
            time::restore_overrides(&mut next, restore);
        }
        time::prune_overrides_after(current, &mut next, now);
        changes::validate(&next)?;
        rules::stamp(current, &mut next, seq)?;
        Ok(next)
    }

    /// Project pending choices for this phone only. Neither a local alarm
    /// time nor a synthetic destination belongs in an outgoing command.
    pub(super) fn waiting(&self, data: &mut Data, plan: Uuid, seq: i64) {
        // Arm just the later snooze now. The phone may stay offline with
        // no further sync or user action until Android wakes it to ring.
        if self
            .snooze_times(data)
            .is_some_and(|(mine, other)| mine > other)
        {
            self.keep(data, seq);
        }
        if self.action == "preference"
            && self.body["key"] == "enabled"
            && self.body["value"] == false
        {
            data.settings.insert("enabled".into(), json!(false));
        }
        for item in &self.proposed.items {
            if self.before.items.iter().any(|i| i.id == item.id)
                || data.items.iter().any(|i| i.id == item.id)
            {
                continue;
            }
            let mut candidate = data.clone();
            let mut item = item.clone();
            if !candidate.lists.iter().any(|l| l.id == item.list) {
                let id = Uuid::new_v5(&plan, b"waiting-for-review");
                if !candidate.lists.iter().any(|l| l.id == id) {
                    let mut name = "Waiting for review".to_string();
                    while candidate
                        .lists
                        .iter()
                        .any(|l| name_key(&l.name) == name_key(&name))
                    {
                        name.push('*');
                    }
                    candidate.lists.push(List {
                        id,
                        name,
                        order: candidate
                            .lists
                            .iter()
                            .map(|l| l.order)
                            .max()
                            .unwrap_or_default()
                            .saturating_add(1024),
                        revision: seq,
                        ..List::default()
                    });
                }
                item.list = id;
            }
            item.tags
                .retain(|id| candidate.tags.iter().any(|t| t.id == *id));
            candidate.items.push(item);
            if changes::validate(&candidate).is_ok()
                && rules::stamp(data, &mut candidate, seq).is_ok()
            {
                *data = candidate;
            }
        }
    }
}
