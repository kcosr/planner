//! Changes to several tasks in one request. Every task goes through its
//! single-task command, so permissions and planning rules stay identical. The
//! work happens on a scratch copy that is kept only if every task succeeds.
use super::*;
use schedule::{Deadline, Decisions};
use std::collections::{HashMap, HashSet};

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
fn check_current(data: &Data, tasks: &[Edit]) -> Result<()> {
    let mut seen = HashSet::new();
    if tasks.is_empty() || !tasks.iter().all(|t| seen.insert(t.id)) {
        return Err(Error::invalid("Choose one or more tasks, each only once."));
    }
    let known: HashMap<_, _> = data
        .items
        .iter()
        .filter(|i| !i.event)
        .map(|i| (i.id, i.revision))
        .collect();
    let (mut changed, mut missing) = (Vec::new(), Vec::new());
    for task in tasks {
        match known.get(&task.id) {
            None => missing.push(task.id),
            Some(revision) if *revision != task.expected_revision => changed.push(task.id),
            Some(_) => {}
        }
    }
    if changed.is_empty() && missing.is_empty() {
        return Ok(());
    }
    Err(Error::new(
        "conflict",
        "Some of these tasks changed or are unavailable. Nothing was saved. Read them again before retrying.",
    )
    .details(json!({"changed":changed,"missing":missing})))
}

fn add_to_day(
    data: &mut Data,
    ctx: &Context,
    tasks: &[Uuid],
    day: NaiveDate,
    at_top: bool,
    decisions: &mut Decisions,
) -> Result<HashMap<Uuid, (Uuid, i64)>> {
    let mut entries = HashMap::new();
    let mut rows: Vec<_> = (0u32..).zip(tasks.iter().copied()).collect();
    // Repeatedly inserting first reverses the group, so start with its end.
    if at_top {
        rows.reverse();
    }
    for (row, task_id) in rows {
        let entry = decisions.plan(
            // An existing task is already identified by its ID and revision.
            |decision| decision.row = decision.task_id.is_none().then_some(row),
            |confirm_past_due| {
                schedule::add_to_day_list(
                    schedule::AddDay {
                        id: None,
                        task_id,
                        day: Some(day),
                        at_top,
                        confirm_past_due,
                    },
                    data,
                    ctx,
                )
            },
        )?;
        if let Some(entry) = entry {
            entries.insert(task_id, (entry.id, entry.revision));
        }
    }
    Ok(entries)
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
    check_current(data, &a.tasks)?;

    let mut next = data.clone();
    for task in &a.tasks {
        let Edit {
            id,
            expected_revision,
        } = *task;
        if let Some(list_id) = a.list_id {
            let step = tasks::MoveList {
                id,
                expected_revision,
                list_id,
            };
            tasks::move_task_to_list(step, &mut next, ctx)?;
        }
        for (tag_ids, attach) in [(&a.add_tags, true), (&a.remove_tags, false)] {
            for &tag_id in tag_ids {
                let step = catalog::Label {
                    id,
                    expected_revision,
                    tag_id,
                };
                if attach {
                    catalog::attach_tag(step, &mut next, ctx)?;
                } else {
                    catalog::detach_tag(step, &mut next, ctx)?;
                }
            }
        }
        if let Some(starred) = a.starred {
            let step = tasks::Star {
                id,
                expected_revision,
                starred,
            };
            tasks::set_starred(step, &mut next, ctx)?;
        }
    }
    let ids: Vec<_> = a.tasks.iter().map(|t| t.id).collect();
    let mut settled = HashMap::new();
    for task in a.tasks {
        let id = task.id;
        // Each revision was current, so this is the occurrence that was read.
        let change = match a.done {
            Some(true) => recurrence::complete_task(task.into(), &mut next, ctx)?,
            Some(false) => recurrence::reopen_task(task, &mut next, ctx)?,
            None => continue,
        };
        settled.insert(id, (change.due, change.completion_id));
    }
    // Completing or reopening can move a deadline. Check the day against the
    // deadline that will be saved with it.
    let mut decisions = Decisions::new(a.confirm_past_due);
    let entries = match a.day {
        Some(day) => add_to_day(&mut next, ctx, &ids, day, a.day_at_top, &mut decisions)?,
        None => HashMap::new(),
    };
    decisions.finish()?;
    let mut receipt = receipts(data, &next, &ids, &entries, ctx)?;
    for task in &mut receipt.tasks {
        (task.due, task.completion_id) = settled.remove(&task.id).unwrap_or_default();
    }
    *data = next;
    Ok(receipt)
}

pub(super) fn create_tasks(a: CreateTasks, data: &mut Data, ctx: &Context) -> Result<TaskChanges> {
    // Tags and deadlines are checked by create_task for the tasks that use them.
    ctx.require("create_task")?;
    if a.starred {
        ctx.require("set_starred")?;
    }
    if a.day.is_some() {
        ctx.require("add_to_day_list")?;
    }
    if a.tasks.is_empty() {
        return Err(Error::invalid("Add one or more tasks."));
    }
    let mut next = data.clone();
    let mut tasks = a.tasks;
    for task in &mut tasks {
        task.id.get_or_insert_with(Uuid::new_v4);
    }
    let ids: Vec<_> = tasks.iter().filter_map(|t| t.id).collect();
    if a.at_top {
        tasks.reverse();
    }
    for task in tasks {
        let mut tags = a.tags.clone();
        tags.extend(task.tags.into_iter().filter(|t| !a.tags.contains(t)));
        let step = tasks::CreateTask {
            id: task.id,
            list_id: a.list_id,
            at_top: a.at_top,
            title: task.title,
            notes: task.notes,
            url: task.url,
            tags,
            checklist: Vec::new(),
            due: task.due,
            due_repeat: None,
            session: None,
            confirm_past_due: None,
            created_at: None,
        };
        let id = tasks::create_task(step, &mut next, ctx)?.id;
        if a.starred {
            let step = tasks::Star {
                id,
                expected_revision: 0,
                starred: true,
            };
            tasks::set_starred(step, &mut next, ctx)?;
        }
    }
    let mut decisions = Decisions::new(a.confirm_past_due);
    let entries = match a.day {
        Some(day) => add_to_day(&mut next, ctx, &ids, day, a.day_at_top, &mut decisions)?,
        None => HashMap::new(),
    };
    decisions.finish()?;
    let receipt = receipts(data, &next, &ids, &entries, ctx)?;
    *data = next;
    Ok(receipt)
}

fn receipts(
    before: &Data,
    after: &Data,
    ids: &[Uuid],
    entries: &HashMap<Uuid, (Uuid, i64)>,
    ctx: &Context,
) -> Result<TaskChanges> {
    let old: HashMap<_, _> = before.items.iter().map(|i| (i.id, i)).collect();
    let new: HashMap<_, _> = after.items.iter().map(|i| (i.id, i)).collect();
    let tasks = ids
        .iter()
        .map(|id| {
            let item = new.get(id).ok_or_else(not_found)?;
            let differs = old.get(id) != Some(item);
            let entry = entries.get(id);
            Ok(TaskChange {
                id: *id,
                revision: changed(item.revision, differs, ctx),
                changed: differs,
                day_entry_id: entry.map(|e| e.0),
                day_entry_revision: entry.map(|e| e.1),
                due: None,
                completion_id: None,
            })
        })
        .collect::<Result<_>>()?;
    Ok(TaskChanges { tasks })
}
