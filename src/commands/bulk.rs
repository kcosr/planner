//! Prepare only the requested rows. Share validation, recurrence and deadline
//! rules with single-task commands, and publish nothing until all rows pass.
use super::*;
use schedule::{Deadline, Decisions};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct MoveDayEntries {
    /// Destination date. Each task must be absent from that date's Day list.
    day: NaiveDate,
    /// One untimed entry per task. Append to the destination in this order.
    #[schemars(length(min = 1))]
    entries: Vec<DayEntry>,
    /// Echo the supplied list only after deciding to plan beyond each deadline.
    #[serde(default)]
    confirm_past_due: Vec<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct DayEntry {
    /// schedule.plan_id from get_day_list, including for a series.
    id: Uuid,
    /// schedule.plan_revision of the Day entry.
    expected_revision: i64,
    /// item_revision of the task behind this entry.
    expected_task_revision: i64,
    /// Original date of the selected occurrence. Required for a series.
    occurrence: Option<NaiveDate>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct DayMoves {
    /// One move_day_entry receipt per entry in request order.
    entries: Vec<Change>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct UpdateTasks {
    /// Each task once, with its current revision. New positions follow this order.
    #[schemars(length(min = 1))]
    tasks: Vec<Edit>,
    /// Move the tasks to the end of this list. Tasks already there keep their position. Requires move_task_to_list.
    list_id: Option<Uuid>,
    /// Existing tag IDs to add. Requires attach_tag.
    #[serde(default)]
    add_tags: Vec<Uuid>,
    /// Tag IDs to remove. Requires detach_tag.
    #[serde(default)]
    remove_tags: Vec<Uuid>,
    /// Add or remove the star. Requires set_starred.
    starred: Option<bool>,
    /// Add to this date's untimed list, keeping all other plans. Requires add_to_day_list.
    day: Option<NaiveDate>,
    /// Insert new Day entries first on that date. Existing entries keep their position.
    #[serde(default)]
    day_at_top: bool,
    /// True completes each task, or records one completion of a repeating task and moves its deadline, and requires complete_task. False reopens and requires reopen_task. For a repeating task it removes the latest completion, which also requires delete_completion.
    done: Option<bool>,
    /// Echo the supplied list only after deciding to plan beyond each deadline.
    #[serde(default)]
    confirm_past_due: Vec<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateTasks {
    /// Stable UUID of the home list for every task.
    list_id: Uuid,
    /// Insert the group first in the list. Defaults to appending at the end.
    #[serde(default)]
    at_top: bool,
    /// Existing tag IDs for every task. Requires attach_tag.
    #[serde(default)]
    tags: Vec<Uuid>,
    /// Star every task. Requires set_starred.
    #[serde(default)]
    starred: bool,
    /// Also add every task to this date's untimed list. Requires add_to_day_list.
    day: Option<NaiveDate>,
    /// Insert the group first on that date.
    #[serde(default)]
    day_at_top: bool,
    /// The new tasks in display order.
    #[schemars(length(min = 1))]
    tasks: Vec<NewTask>,
    /// Echo the supplied list only after deciding to plan beyond each deadline.
    #[serde(default)]
    confirm_past_due: Vec<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct NewTask {
    /// A new UUID if the client needs to know the ID before sending.
    id: Option<Uuid>,
    #[schemars(length(min = 1))]
    title: String,
    /// Full plain text or Markdown.
    #[serde(default)]
    notes: String,
    /// Optional absolute HTTP or HTTPS link.
    #[serde(default)]
    url: String,
    /// Existing tag IDs in addition to the shared tags. Requires attach_tag.
    #[serde(default)]
    tags: Vec<Uuid>,
    /// Estimated effort in whole minutes.
    #[schemars(range(min = 1, max = 1440))]
    estimate_minutes: Option<i32>,
    /// Optional deadline. Requires set_due_date.
    due: Option<NaiveDate>,
}

/// Receipts in the order of the request.
#[derive(Serialize, JsonSchema)]
pub(super) struct TaskChanges {
    tasks: Vec<TaskChange>,
}

#[derive(Serialize, JsonSchema)]
struct TaskChange {
    id: Uuid,
    /// Revision to use next on this task.
    revision: i64,
    /// False if the task already had everything requested.
    changed: bool,
    /// Day list entry for the requested date, new or already present.
    day_entry_id: Option<Uuid>,
    day_entry_revision: Option<i64>,
    /// Deadline of a repeating task after completing or reopening it.
    due: Option<NaiveDate>,
    /// The history entry that completing added or reopening removed.
    completion_id: Option<Uuid>,
}

/// Name every stale or unavailable task at once instead of the first one.
fn check_current(data: &Data, tasks: &[Edit]) -> Result<Vec<usize>> {
    let mut seen = HashSet::new();
    if tasks.is_empty() || !tasks.iter().all(|t| seen.insert(t.id)) {
        return Err(Error::invalid("Choose one or more tasks, each only once."));
    }
    let known: HashMap<_, _> = data
        .items
        .iter()
        .enumerate()
        .filter(|(_, i)| !i.event && seen.contains(&i.id))
        .map(|(index, i)| (i.id, index))
        .collect();
    let mut indices = Vec::with_capacity(tasks.len());
    let (mut changed, mut missing) = (Vec::new(), Vec::new());
    for task in tasks {
        match known.get(&task.id) {
            None => missing.push(task.id),
            Some(&idx) if data.items[idx].revision != task.expected_revision => {
                changed.push(task.id)
            }
            Some(&idx) => indices.push(idx),
        }
    }
    if changed.is_empty() && missing.is_empty() {
        return Ok(indices);
    }
    Err(Error::new(
        "conflict",
        "Some of these tasks changed or are unavailable. Nothing was saved. Read them again before retrying.",
    )
    .details(json!({"changed":changed,"missing":missing})))
}

// Assign positions in display order. Only keys are reversed for a group
// inserted first. Warnings, receipts and the tasks stay in request order.
fn orders(values: impl Iterator<Item = i64>, top: bool, count: usize) -> Result<Vec<i64>> {
    let mut orders = Vec::with_capacity(count);
    if count != 0 {
        let mut next = catalog::insertion_order(values, top)?;
        orders.push(next);
        for _ in 1..count {
            next = catalog::insertion_order(std::iter::once(next), top)?;
            orders.push(next);
        }
        if top {
            orders.reverse();
        }
    }
    Ok(orders)
}

/// Resolve only requested plans in one pass and report every stale entry.
fn day_indices(data: &Data, entries: &[DayEntry]) -> Result<Vec<(usize, usize)>> {
    let mut requested = HashSet::new();
    if entries.is_empty() || !entries.iter().all(|e| requested.insert(e.id)) {
        return Err(Error::invalid(
            "Choose one or more Day entries, each only once.",
        ));
    }
    let mut known = HashMap::new();
    for (i, item) in data.items.iter().enumerate() {
        for (j, plan) in item.plans.iter().enumerate() {
            if plan.start.is_none() && requested.contains(&plan.id) {
                known.insert(plan.id, (i, j));
            }
        }
    }
    let mut tasks = HashSet::new();
    let mut indices = Vec::with_capacity(entries.len());
    let (mut changed, mut missing) = (Vec::new(), Vec::new());
    for entry in entries {
        let Some(&(i, j)) = known.get(&entry.id) else {
            missing.push(entry.id);
            continue;
        };
        let item = &data.items[i];
        let plan = &item.plans[j];
        if !tasks.insert(i) {
            return Err(Error::invalid("Move only one Day entry per task."));
        }
        if plan.revision != entry.expected_revision || item.revision != entry.expected_task_revision
        {
            changed.push(entry.id);
        } else if plan.repeat.is_some() && entry.occurrence.is_none() {
            return Err(Error::invalid(
                "Specify the occurrence date for this repeating plan.",
            ));
        } else if entry.occurrence.is_some_and(|day| !time::occurs(plan, day)) {
            missing.push(entry.id);
        } else {
            indices.push((i, j));
        }
    }
    if changed.is_empty() && missing.is_empty() {
        return Ok(indices);
    }
    Err(Error::new(
        "conflict",
        "Some Day entries or their tasks changed or are unavailable. Nothing was moved. Read them again before retrying.",
    )
    .details(json!({"changed":changed,"missing":missing})))
}

pub(super) fn move_day_entries(
    a: MoveDayEntries,
    data: &mut Data,
    ctx: &Context,
) -> Result<DayMoves> {
    ctx.require("move_day_entry")?;
    let indices = day_indices(data, &a.entries)?;
    let positions = orders(schedule::day_keys(data, a.day), false, indices.len())?;
    let mut decisions = Decisions::new(a.confirm_past_due);
    let mut rows = Vec::with_capacity(indices.len());
    let mut entries = Vec::with_capacity(indices.len());
    for ((entry, (i, j)), order) in a.entries.into_iter().zip(indices).zip(positions) {
        let item = &data.items[i];
        let old = &item.plans[j];
        let from = entry.occurrence.unwrap_or(old.day);
        if item.done {
            return Err(Error::invalid("Leave completed tasks out of the move."));
        }
        if old.finished {
            return Err(Error::invalid("Reopen this occurrence before moving it."));
        }
        if time::settled(item, a.day) {
            return Err(Error::invalid(
                "Work on the destination date is already complete.",
            ));
        }
        if from == a.day {
            return Err(Error::invalid("Choose a different date for the move."));
        }
        let next = Plan {
            day: a.day,
            order,
            ..old.clone()
        };
        let splits = time::split_series(old, from, Some(next), Scope::Once)?;
        let next = splits.last().expect("nonempty replacement");
        decisions.plan(
            |d| {
                d.source_plan_id = Some(old.id);
                d.source_occurrence = old.repeat.is_some().then_some(from);
            },
            |ack| schedule::deadline(item, next, ack, ctx),
        )?;
        let (moved, receipt) = schedule::replacement(item, j, splits, a.day, ctx)?;
        rows.push((i, moved));
        entries.push(receipt);
    }
    decisions.finish()?;
    for (i, item) in rows {
        data.items[i] = item;
    }
    Ok(DayMoves { entries })
}

struct Pending {
    index: Option<usize>,
    item: Item,
    day_entry: Option<(Uuid, i64)>,
    completion_id: Option<Uuid>,
    due: Option<NaiveDate>,
}

impl Pending {
    fn new(index: Option<usize>, item: Item) -> Self {
        Self {
            index,
            item,
            day_entry: None,
            completion_id: None,
            due: None,
        }
    }
}

fn finish(
    data: &mut Data,
    ctx: &Context,
    mut rows: Vec<Pending>,
    day: Option<NaiveDate>,
    top: bool,
    confirmations: Vec<Deadline>,
) -> Result<TaskChanges> {
    // Completing or reopening can move a deadline. Check the proposed
    // placement against the deadline that will actually be saved.
    for row in &rows {
        time::validate_item(&row.item)?;
    }
    let mut created: Vec<_> = rows
        .iter()
        .filter(|r| r.index.is_none())
        .map(|r| r.item.id)
        .collect();
    let mut decisions = Decisions::new(confirmations);
    if let Some(day) = day {
        let mut missing = 0;
        for row in &mut rows {
            if let Some(p) = row.item.plans.iter().find(|p| p.on_day_list(day)) {
                row.day_entry = Some((p.id, p.revision));
            } else {
                missing += 1;
            }
        }
        let positions = orders(schedule::day_keys(data, day), top, missing)?;
        let new = rows
            .iter_mut()
            .enumerate()
            .filter(|(_, row)| row.day_entry.is_none());
        for ((number, row), order) in new.zip(positions) {
            let plan = Plan {
                id: Uuid::new_v4(),
                day,
                minutes: 60,
                order,
                ..Default::default()
            };
            time::validate_plan(&plan)?;
            let accepted = decisions.plan(
                |d| d.row = d.task_id.is_none().then_some(number as u32),
                |ack| schedule::deadline(&row.item, &plan, ack, ctx),
            )?;
            if accepted.is_some() {
                created.push(plan.id);
                row.day_entry = Some((plan.id, ctx.seq + 1));
                row.item.plans.push(plan);
            }
        }
    }
    // Reject collisions before asking for confirmations on an invalid group.
    check_new_ids(data, created.into_iter())?;
    decisions.finish()?;
    let mut tasks = Vec::with_capacity(rows.len());
    for row in rows {
        let differs = row.index.is_none_or(|n| data.items[n] != row.item);
        tasks.push(TaskChange {
            id: row.item.id,
            revision: changed(row.item.revision, differs, ctx),
            changed: differs,
            day_entry_id: row.day_entry.map(|e| e.0),
            day_entry_revision: row.day_entry.map(|e| e.1),
            due: row.due,
            completion_id: row.completion_id,
        });
        if let Some(index) = row.index {
            if differs {
                data.items[index] = row.item;
            }
        } else {
            data.items.push(row.item);
        }
    }
    Ok(TaskChanges { tasks })
}

pub(super) fn update_tasks(a: UpdateTasks, data: &mut Data, ctx: &Context) -> Result<TaskChanges> {
    let effects = [
        ("move_task_to_list", a.list_id.is_some()),
        ("attach_tag", !a.add_tags.is_empty()),
        ("detach_tag", !a.remove_tags.is_empty()),
        ("set_starred", a.starred.is_some()),
        ("add_to_day_list", a.day.is_some()),
        ("complete_task", a.done == Some(true)),
        ("reopen_task", a.done == Some(false)),
    ];
    if !effects.iter().any(|(_, wanted)| *wanted) {
        return Err(Error::invalid(
            "Choose a list, tags, star, day or completion to change.",
        ));
    }
    for (grant, _) in effects.iter().filter(|(_, wanted)| *wanted) {
        ctx.require(grant)?;
    }
    let mut tags = HashSet::new();
    if !a
        .add_tags
        .iter()
        .chain(&a.remove_tags)
        .all(|t| tags.insert(t))
    {
        return Err(Error::invalid("Choose each tag once, to add or remove."));
    }
    let indices = check_current(data, &a.tasks)?;
    if !tags.is_empty() {
        let known: HashSet<_> = data.tags.iter().map(|tag| tag.id).collect();
        if !tags.iter().all(|t| known.contains(*t)) {
            return Err(not_found());
        }
    }
    let mut rows: Vec<_> = indices
        .into_iter()
        .map(|idx| Pending::new(Some(idx), data.items[idx].clone()))
        .collect();
    if let Some(list) = a.list_id {
        catalog::check_source(data, list, &[])?;
        let existing = data
            .items
            .iter()
            .filter(|i| i.list == list)
            .map(|i| i.order);
        let count = rows.iter().filter(|r| r.item.list != list).count();
        let moved = rows.iter_mut().filter(|r| r.item.list != list);
        for (row, order) in moved.zip(orders(existing, false, count)?) {
            row.item.list = list;
            row.item.order = order;
        }
    }
    let removed: HashSet<_> = a.remove_tags.into_iter().collect();
    let today = data.today(ctx.now);
    for row in &mut rows {
        if !removed.is_empty() {
            row.item.tags.retain(|id| !removed.contains(id));
        }
        if !a.add_tags.is_empty() {
            let present: HashSet<_> = row.item.tags.iter().copied().collect();
            row.item
                .tags
                .extend(a.add_tags.iter().filter(|id| !present.contains(*id)));
        }
        if let Some(starred) = a.starred {
            row.item.focus = starred;
        }
        if let Some(done) = a.done {
            (row.completion_id, row.due) = recurrence::set_done(&mut row.item, done, today, ctx)?;
        }
    }
    finish(data, ctx, rows, a.day, a.day_at_top, a.confirm_past_due)
}

pub(super) fn create_tasks(a: CreateTasks, data: &mut Data, ctx: &Context) -> Result<TaskChanges> {
    ctx.require("create_task")?;
    if a.starred {
        ctx.require("set_starred")?;
    }
    if a.day.is_some() {
        ctx.require("add_to_day_list")?;
    }
    let tagged = !a.tags.is_empty() || a.tasks.iter().any(|t| !t.tags.is_empty());
    if tagged {
        ctx.require("attach_tag")?;
    }
    if a.tasks.iter().any(|t| t.due.is_some()) {
        ctx.require("set_due_date")?;
    }
    if a.tasks.is_empty() {
        return Err(Error::invalid("Add one or more tasks."));
    }
    catalog::check_source(data, a.list_id, &a.tags)?;
    let shared: HashSet<_> = a.tags.iter().copied().collect();
    let known: HashSet<_> = if tagged {
        data.tags.iter().map(|t| t.id).collect()
    } else {
        HashSet::new()
    };
    let existing = data
        .items
        .iter()
        .filter(|i| i.list == a.list_id)
        .map(|i| i.order);
    let positions = orders(existing, a.at_top, a.tasks.len())?;
    let mut rows = Vec::with_capacity(a.tasks.len());
    for (task, order) in a.tasks.into_iter().zip(positions) {
        let mut tags = a.tags.clone();
        let mut added = HashSet::new();
        for id in task.tags.into_iter().filter(|t| !shared.contains(t)) {
            if !known.contains(&id) {
                return Err(not_found());
            }
            if !added.insert(id) {
                return Err(Error::invalid("Choose each tag once."));
            }
            tags.push(id);
        }
        let item = Item {
            id: task.id.unwrap_or_else(Uuid::new_v4),
            list: a.list_id,
            order,
            title: tasks::checked_title(task.title)?,
            notes: task.notes,
            url: task.url.trim().to_owned(),
            estimate_minutes: task.estimate_minutes,
            tags,
            due: task.due,
            focus: a.starred,
            created_at: tasks::capture_time(None, ctx),
            ..Default::default()
        };
        rows.push(Pending::new(None, item));
    }
    finish(data, ctx, rows, a.day, a.day_at_top, a.confirm_past_due)
}
