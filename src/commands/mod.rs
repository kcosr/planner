//! Planning commands run inside the same write transaction as revision checks,
//! retry receipts, change notifications and storage. A client edits a task or
//! *one* of its placements, never a mass replacement of its calendar.
use crate::{
    model::{Data, Error, Item, Plan, Result},
    registry::{Context, input, output},
    time::{self, Scope},
};
use chrono::NaiveDate;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

mod bulk;
mod catalog;
mod checklist;
mod duplicate;
mod notes;
mod recurrence;
mod reminders;
mod schedule;
mod tasks;
pub(crate) use duplicate::insert_copy;

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Kind {
    List,
    Tag,
    View,
    Task,
    Event,
    DayEntry,
    Session,
    EventTime,
    Step,
}

#[derive(Serialize, JsonSchema)]
struct Overlap {
    item_id: Uuid,
    plan_id: Uuid,
    day: NaiveDate,
    /// Local start as HH:MM.
    start: String,
    minutes: i32,
    title: String,
}

impl From<time::Overlap> for Overlap {
    fn from(o: time::Overlap) -> Self {
        Self {
            item_id: o.item_id,
            plan_id: o.plan_id,
            day: o.day,
            start: hhmm(o.start),
            minutes: o.minutes,
            title: o.title,
        }
    }
}

/// A compact receipt. Follow the IDs with authorized queries for the full record.
#[derive(Serialize, JsonSchema)]
struct Change {
    /// Stable ID of the affected item, placement, checklist step, list, tag or saved view.
    id: Uuid,
    kind: Kind,
    /// Revision of this row after the write, or its last revision if removed.
    revision: i64,
    /// True only if the row referenced by id was removed.
    removed: bool,
    /// Task or event behind a placement or checklist step, or the edited task/event itself.
    item_id: Option<Uuid>,
    item_revision: Option<i64>,
    /// For placements, the ID of the resulting single plan or series.
    plan_id: Option<Uuid>,
    /// Original repeat plan, including after a single occurrence or future split.
    series_id: Option<Uuid>,
    /// Revision to use next on that original plan, null if it was retired.
    series_revision: Option<i64>,
    /// True if the original plan no longer exists.
    series_removed: bool,
    /// Civil date of a placement in the Planner zone.
    day: Option<NaiveDate>,
    /// Local start as HH:MM. An untimed Day list entry has no start.
    start: Option<String>,
    minutes: Option<i32>,
    /// Deadline after setting it, completing or reopening a repeating task, or correcting its history.
    due: Option<NaiveDate>,
    /// The affected entry in a repeating task's history.
    completion_id: Option<Uuid>,
    /// Overlaps on the requested day, or on the day of each copied session. Null when unrelated or without access to both kinds of commitment.
    overlaps: Option<Vec<Overlap>>,
    /// Trigger affected by dismiss_reminder or snooze_reminder.
    alarm_id: Option<String>,
    /// Revision of the reminder after the override.
    alarm_revision: Option<i64>,
    /// New snooze time in UTC milliseconds, if set.
    snoozed_until: Option<i64>,
}

impl Change {
    fn row(id: Uuid, kind: Kind, revision: i64) -> Self {
        Self {
            id,
            kind,
            revision,
            removed: false,
            item_id: None,
            item_revision: None,
            plan_id: None,
            series_id: None,
            series_revision: None,
            series_removed: false,
            day: None,
            start: None,
            minutes: None,
            due: None,
            completion_id: None,
            overlaps: None,
            alarm_id: None,
            alarm_revision: None,
            snoozed_until: None,
        }
    }
    fn item(item: &Item, revision: i64) -> Self {
        let mut r = Self::row(
            item.id,
            if item.event { Kind::Event } else { Kind::Task },
            revision,
        );
        r.item_id = Some(item.id);
        r.item_revision = Some(revision);
        r
    }
    fn plan(item: &Item, p: &Plan, revision: i64) -> Self {
        let mut r = Self::item(item, revision).with_plan(p);
        r.id = p.id;
        r.kind = if item.event {
            Kind::EventTime
        } else if p.start.is_some() {
            Kind::Session
        } else {
            Kind::DayEntry
        };
        r
    }
    fn with_plan(mut self, p: &Plan) -> Self {
        self.plan_id = Some(p.id);
        self.day = Some(p.day);
        self.start = p.start.map(hhmm);
        self.minutes = p.start.map(|_| p.minutes);
        self
    }
    fn series(&mut self, old: &Plan, revision: Option<i64>) {
        if old.repeat.is_some() {
            self.series_id = Some(old.id);
            self.series_revision = revision;
            self.series_removed = revision.is_none();
        }
    }
    fn remove(mut self) -> Self {
        self.removed = true;
        self
    }
    fn advisory(
        mut self,
        data: &Data,
        ctx: &Context,
        day: NaiveDate,
        start: i32,
        minutes: i32,
    ) -> Self {
        if ctx.can_all(&["list_events", "list_sessions"]) {
            let found = time::overlaps(data, day, start, minutes, self.plan_id.map(|id| (id, day)));
            let rows = self.overlaps.get_or_insert_default();
            for o in found.into_iter().map(Overlap::from) {
                if !rows
                    .iter()
                    .any(|r| r.plan_id == o.plan_id && r.day == o.day)
                {
                    rows.push(o);
                }
            }
        }
        self
    }
}

fn used_ids(data: &Data) -> impl Iterator<Item = Uuid> + '_ {
    data.lists
        .iter()
        .map(|l| l.id)
        .chain(data.tags.iter().map(|t| t.id))
        .chain(data.views.iter().map(|v| v.id))
        .chain(data.items.iter().flat_map(|item| {
            std::iter::once(item.id)
                .chain(item.plans.iter().map(|p| p.id))
                .chain(item.checklist.iter().map(|s| s.id))
        }))
}

fn id_in_use() -> Error {
    Error::new("conflict", "The supplied identifier is already in use.")
}

fn new_id(data: &Data, id: Option<Uuid>) -> Result<Uuid> {
    let id = id.unwrap_or_else(Uuid::new_v4);
    if id.is_nil() {
        return Err(Error::invalid("Choose a nonzero UUID."));
    }
    if used_ids(data).any(|used| used == id) {
        return Err(id_in_use());
    }
    Ok(id)
}

/// Index only the incoming IDs, and walk the existing records once per group.
fn check_new_ids(data: &Data, ids: impl Iterator<Item = Uuid>) -> Result<()> {
    let mut requested = std::collections::HashSet::new();
    for id in ids {
        if id.is_nil() {
            return Err(Error::invalid("Choose a nonzero UUID."));
        }
        if !requested.insert(id) {
            return Err(id_in_use());
        }
    }
    if !requested.is_empty() && used_ids(data).any(|id| requested.contains(&id)) {
        return Err(id_in_use());
    }
    Ok(())
}

fn not_found() -> Error {
    Error::new("not_found", "The requested record is unavailable.")
}

fn check_revision(actual: i64, expected: i64) -> Result<()> {
    if expected != actual {
        return Err(Error::new(
            "conflict",
            "This record changed. Read its current revision before editing again.",
        ));
    }
    Ok(())
}

fn hhmm(minutes: i32) -> String {
    format!("{:02}:{:02}", minutes / 60, minutes % 60)
}

fn parse_clock(clock: &str) -> Result<i32> {
    time::clock(clock)
        .ok_or_else(|| Error::invalid("Use local time as HH:MM, from 00:00 through 23:59."))
}

fn item_index(data: &Data, id: Uuid) -> Result<usize> {
    data.items
        .iter()
        .position(|x| x.id == id)
        .ok_or_else(not_found)
}

fn plan_index(data: &Data, id: Uuid) -> Result<(usize, usize)> {
    data.items
        .iter()
        .enumerate()
        .find_map(|(i, item)| item.plans.iter().position(|p| p.id == id).map(|j| (i, j)))
        .ok_or_else(not_found)
}

fn changed(current: i64, differs: bool, ctx: &Context) -> i64 {
    if differs { ctx.seq + 1 } else { current }
}

#[derive(Deserialize, JsonSchema, Clone)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    /// Stable ID of the record being changed.
    id: Uuid,
    /// Current revision of that record. Re-read after a conflict.
    expected_revision: i64,
}

macro_rules! commands {
    ($($access:ident $module:ident::$op:ident($args:ty) $(-> $out:ty)? => $description:literal;)*) => {
        crate::registry::command_catalog! { $($access $op($args) $(-> $out)? => $description;)* }

        pub fn run(name:&str,args:Value,data:&mut Data,ctx:&Context)->Result<Value>{
            ctx.require(name)?;
            match name{
                $(stringify!($op) => output(&$module::$op(input::<$args>(args)?,data,ctx)?),)*
                _=>Err(not_found())
            }
        }
    };
}

commands! {
    write catalog::create_list(catalog::CreateName) => "Create a home list with a unique list name. A saved view can share the name. Optionally supply a new UUID.";
    write catalog::rename_list(catalog::Rename) => "Rename a list while preserving its tasks, events, saved views and placements.";
    write catalog::set_list_color(catalog::ListColor) => "Choose the list marker color across devices or restore the automatic theme color. Keeps the list name and order.";
    write catalog::set_list_exclude_from_search(catalog::ListSearch) => "Set whether Search everywhere omits this list's contents by default in the owner's UI. List browsing and agent search are unaffected.";
    write catalog::set_list_keep_on_list(catalog::ListKeep) => "Leave every task in a list out of Calendar's Unscheduled section and count, or show them there again. Nothing else changes. Use set_keep_on_list for one task.";
    write catalog::reorder_list(catalog::Position) => "Move a list immediately before or after a neighbor, or to the end.";
    delete catalog::delete_list(Edit) => "Delete an empty list. Move its tasks and events out first and remove it from saved views. Keeps at least one list.";
    write catalog::create_tag(catalog::CreateName) => "Create a reusable cross-list label. Leave out the leading #.";
    write catalog::rename_tag(catalog::Rename) => "Rename a tag everywhere without moving tasks.";
    write catalog::attach_tag(catalog::Label) => "Add a tag to one task or event. Does not change list membership.";
    write catalog::detach_tag(catalog::Label) => "Remove a tag from one task or event without deleting either record.";
    delete catalog::delete_tag(Edit) => "Remove a tag and detach it from all items. Update any saved view that filters by it first.";
    write catalog::create_view(catalog::CreateView) => "Save a uniquely named view with explicit lists or all_lists and optional exclude_lists. The name may match a list. Use focus_on_open to keep, turn on or turn off Focus. Combine tags with due_within_days, overdue, no_upcoming, untagged, recurring, has_time_slot and task estimate filters.";
    write catalog::rename_view(catalog::Rename) => "Rename a saved view without changing the lists or filters it displays.";
    write catalog::update_view(catalog::UpdateView) => "Replace the complete saved filter. Supply focus_on_open and either lists or all_lists. Omitted tag groups, exclusions and conditions clear. Tasks and events keep their original lists.";
    delete catalog::delete_view(Edit) => "Delete a saved view without changing any underlying records.";
    write tasks::create_task(tasks::CreateTask) => "Create a task in one home list. Optionally supply a new ID, notes, URL, tags, checklist, effort estimate, deadline, deadline repeat or first session. Extra actions need their own permissions.";
    write tasks::update_task(tasks::TextEdit) => "Change the task title, full notes, URL or effort estimate. Omitted fields stay intact. Placement, list, deadline, checklist and completion use separate tools.";
    write notes::append_note(notes::Append) => "Add a paragraph to the end of a task or event’s notes. Keeps the existing notes and every other field, including changes made since you last read it. Use update_task or update_event to rewrite the notes.";
    write tasks::move_task_to_list(tasks::MoveList) => "Change one task’s home list, preserving its tags, deadline and all placements.";
    write catalog::reorder_task(catalog::Position) => "Move a task immediately before or after a task in its own list, or to the end.";
    write tasks::set_starred(tasks::Star) => "Add a task or event to Focus or remove the star. Its home list stays the same.";
    write tasks::set_keep_on_list(tasks::Keep) => "Leave one task out of Calendar's Unscheduled section and count, or show it there again. It stays in its list and search and can still be scheduled.";
    write recurrence::set_due_date(recurrence::Due) => "Set or move a deadline, optionally repeating daily, weekly, monthly, yearly or a number of days after completion. Sessions and Day list dates stay put. Due reminders follow the new date.";
    write recurrence::clear_due_date(Edit) => "Clear a deadline. Remove explicit due reminders and repeating rules before clearing.";
    write recurrence::complete_task(recurrence::Complete) => "Complete a task everywhere. A repeating task instead records one completion and moves its deadline to the next occurrence, staying open. Pass occurrence and completed_on for the work you mean, and retry with identical arguments and the same operation_id. Keeps sessions, Day list entries and checklist steps as they are.";
    write recurrence::reopen_task(Edit) => "Mark a completed task open again without changing its plans. For a repeating task, remove the latest completion and restore the deadline it settled, which also requires delete_completion.";
    write recurrence::update_completion(recurrence::Correct) => "Correct the actual completion date in a repeating task's history. If the current deadline was counted from that completion, it moves too and requires set_due_date.";
    delete recurrence::delete_completion(recurrence::Forget) => "Remove one entry from a repeating task's history. Leaves the task and its current deadline alone. Use reopen_task to undo the latest completion.";
    write bulk::create_tasks(bulk::CreateTasks) -> bulk::TaskChanges => "Create several tasks in one list, all or none, in the given order. Also requires create_task and the permission for each tag, star, deadline or Day list effect.";
    write bulk::update_tasks(bulk::UpdateTasks) -> bulk::TaskChanges => "Move, tag, star, add to a day, complete or reopen several tasks, all or none. Keeps existing plans and checklist steps. Completing or reopening a repeating task works as in complete_task and reopen_task. Each effect also requires its own single-task permission.";
    write duplicate::duplicate_task(duplicate::Duplicate) => "Copy a task as a new open task with its notes, URL, estimate, star, keep-on-list choice, tags and checklist, all steps unchecked. Optionally copy its deadline with the repeat and unfinished plans from today on. Never copies completions or other history. Also requires get_task, create_task and the permissions for what it copies.";
    delete tasks::delete_task(Edit) => "Permanently remove one task, including its Day entries, work sessions, checklist, deadline, completion history and associated reminders.";
    write checklist::create_step(checklist::CreateStep) => "Add one checklist step to a task, at the end or next to an existing step. Steps have no schedule, deadline or reminder of their own.";
    write checklist::rename_step(checklist::RenameStep) => "Replace the full text of one checklist step. Keeps its position and whether it is checked.";
    write checklist::complete_step(Edit) => "Check off one checklist step. The task stays open, even after its last step. Use complete_task to finish the task.";
    write checklist::reopen_step(Edit) => "Uncheck one checklist step without reopening its task.";
    write checklist::reorder_step(catalog::Position) => "Move a checklist step immediately before or after another step of the same task, or to the end.";
    delete checklist::delete_step(Edit) => "Permanently remove one checklist step. Keeps its task and the other steps.";
    write schedule::add_to_day_list(schedule::AddDay) => "Add a task to a day’s untimed list, defaulting to Today. Optionally repeat daily, weekly or monthly. Returns the same entry if already present. Never books time.";
    write schedule::move_day_entry(schedule::MoveDay) => "Move an untimed entry. For a series specify occurrence and scope. Keeps its clock reminder. A duplicate destination leaves both entries untouched.";
    write bulk::move_day_entries(bulk::MoveDayEntries) -> bulk::DayMoves => "Move one open Day entry per task to a common date, all or none, in the given order. Exclude completed tasks and finished entries. Moves only the named occurrence of a series. Keeps clock reminders, deadlines and other plans. Also requires move_day_entry.";
    write catalog::reorder_day_entry(catalog::DayPosition) => "Reorder an untimed Day entry on one date using the neighbor’s plan ID. For a series, specify occurrence. The series keeps its ID and its order on other dates.";
    write schedule::remove_from_day_list(schedule::RemovePlan) => "Remove an untimed entry, occurrence or series, retaining its task, deadline and all timed sessions.";
    write schedule::finish_day_entry(schedule::Finish) => "Check off one occurrence of a repeating Day entry. Pass occurrence on the series. The task and its deadline stay unchanged.";
    write schedule::reopen_day_entry(schedule::Finish) => "Uncheck a completed Day list occurrence by its detached plan ID. Keeps the task and its deadline unchanged.";
    write schedule::schedule_session(schedule::Schedule) => "Book another work session for a task. Keeps every Day entry. Use local HH:MM. Overlaps are allowed. A deadline warning requires an explicit decision.";
    write schedule::schedule_day_entry(schedule::ConvertDay) => "Convert a Day entry to a timed session. For a series specify occurrence and scope. Its clock reminder follows it. To keep both placements use schedule_session.";
    write schedule::move_session_to_day_list(schedule::ConvertSession) => "Convert one occurrence into an untimed entry. Convert its relative alerts explicitly. Never moves the deadline.";
    write schedule::reschedule_session(schedule::Reschedule) => "Move or resize a session. Recurring edits require occurrence and scope. Keeps unrelated sessions, the task and its deadline.";
    write schedule::finish_session(schedule::Finish) => "Mark one work session finished. For a series, pass the occurrence date. The task remains open.";
    write schedule::reopen_session(schedule::Finish) => "Reopen one completed session. Does not reopen the parent task.";
    write schedule::unschedule_session(schedule::RemovePlan) => "Remove a work session, occurrence or series while preserving its task and other plans.";
    write schedule::defer_plan(schedule::Defer) => "Move a Day entry, session or appointment to later today or next week. Also requires the appropriate move permission. Keeps the deadline.";
    write tasks::create_event(tasks::CreateEvent) => "Add a meeting or appointment to a list at a local time, optionally repeating. An event can have notes and a URL and has no completion checkbox.";
    write tasks::update_event(tasks::EventEdit) => "Change event title, notes, URL or list. Use reschedule_event for time changes.";
    write schedule::reschedule_event(schedule::Reschedule) => "Move or resize an appointment using the event plan ID. Choose occurrence and scope for repeats.";
    delete schedule::delete_event(schedule::DeleteEvent) => "Permanently delete an event or a specific occurrence or series. Use the event ID and event revision.";
    write reminders::set_reminder(reminders::Reminder) => "Set or replace an alert for a deadline, Day entry, task, event, session or occurrence. Use delete_reminder to return to inherited timings.";
    delete reminders::delete_reminder(reminders::ClearReminder) => "Remove an explicit reminder. Timed plans return to inherited settings. Other schedules and deadlines are unchanged.";
    write reminders::dismiss_reminder(reminders::Dismiss) => "Dismiss one generated alarm by reminder ID. Future occurrences and reminder rules remain scheduled.";
    write reminders::snooze_reminder(reminders::Snooze) => "Move one generated alert to a future instant, or to a local day and clock in Planner's zone. Does not move a session or deadline.";
    write schedule::set_recurrence(schedule::Recurrence) => "Add or edit a daily, weekly or monthly repeat on a Day entry, session or appointment. Use set_due_date to repeat a deadline. Set an inclusive end date to stop, or omit it to resume indefinitely.";
    delete schedule::delete_recurrence(schedule::ClearRecurrence) => "Remove the repeat rule from a Day entry, session, appointment or task deadline. Keeps the first available occurrence, or the current due date and completion history.";
}
