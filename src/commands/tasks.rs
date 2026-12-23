use super::*;
use chrono::{DateTime, SubsecRound, Utc};
use recurrence::Repeat;
use schedule::{Deadline, Frequency, Slot};
use serde::Deserializer;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateTask {
    /// A new UUID if the client needs to know the ID before sending.
    pub(super) id: Option<Uuid>,
    /// Stable UUID of the home list.
    pub(super) list_id: Uuid,
    /// Insert first in the home list. Defaults to appending at the end.
    #[serde(default)]
    pub(super) at_top: bool,
    #[schemars(length(min = 1))]
    pub(super) title: String,
    /// Full plain text or Markdown.
    #[serde(default)]
    pub(super) notes: String,
    /// Optional absolute HTTP or HTTPS link.
    #[serde(default)]
    pub(super) url: String,
    /// Existing tag IDs. Requires attach_tag.
    #[serde(default)]
    pub(super) tags: Vec<Uuid>,
    /// Checklist steps in order, all unchecked. Requires create_step.
    #[serde(default)]
    pub(super) checklist: Vec<checklist::NewStep>,
    /// Estimated effort in whole minutes. Used as the default duration for new sessions.
    #[schemars(range(min = 1, max = 1440))]
    pub(super) estimate_minutes: Option<i32>,
    /// Optional deadline. Requires set_due_date.
    pub(super) due: Option<NaiveDate>,
    /// Repeat that deadline. Requires set_recurrence.
    pub(super) due_repeat: Option<Repeat>,
    /// Also book a first block. Requires schedule_session.
    pub(super) session: Option<Slot>,
    /// Echo only after deciding to plan beyond the deadline.
    pub(super) confirm_past_due: Option<Deadline>,
    /// When the task was first captured, if that was earlier than this request. Leave it out for now. Null records that the time is unknown. A future time is recorded as now.
    #[serde(
        default,
        deserialize_with = "stated",
        skip_serializing_if = "Option::is_none"
    )]
    pub(super) created_at: Option<Option<DateTime<Utc>>>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateEvent {
    id: Option<Uuid>,
    /// The appointment's source list.
    list_id: Uuid,
    #[schemars(length(min = 1))]
    title: String,
    #[serde(default)]
    notes: String,
    /// Optional absolute HTTP or HTTPS link.
    #[serde(default)]
    url: String,
    /// Existing tag IDs. Requires attach_tag.
    #[serde(default)]
    tags: Vec<Uuid>,
    /// Optional ID for the first scheduled time, distinct from the event ID.
    plan_id: Option<Uuid>,
    day: NaiveDate,
    /// Start in Planner’s zone, HH:MM.
    start: String,
    /// Length, default 60 minutes. End by local midnight.
    #[schemars(range(min = 1, max = 1440))]
    minutes: Option<i32>,
    /// Requires set_recurrence.
    repeat: Option<Frequency>,
    /// Last possible date, inclusive.
    until: Option<NaiveDate>,
    /// When the appointment was first captured, if earlier than this request. Leave it out for now. Null records that the time is unknown. A future time is recorded as now.
    #[serde(
        default,
        deserialize_with = "stated",
        skip_serializing_if = "Option::is_none"
    )]
    created_at: Option<Option<DateTime<Utc>>>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct TextEdit {
    id: Uuid,
    expected_revision: i64,
    title: Option<String>,
    /// Replace the full notes. Pass an empty string to clear.
    notes: Option<String>,
    /// Replace the HTTP or HTTPS link. Pass an empty string to clear.
    url: Option<String>,
    /// Set the estimate in whole minutes. Pass null to clear it. Existing sessions keep their duration.
    #[serde(
        default,
        deserialize_with = "stated",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(range(min = 1, max = 1440))]
    estimate_minutes: Option<Option<i32>>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct EventEdit {
    id: Uuid,
    expected_revision: i64,
    title: Option<String>,
    notes: Option<String>,
    /// Replace the HTTP or HTTPS link. Pass an empty string to clear.
    url: Option<String>,
    /// Move the appointment to this source list.
    list_id: Option<Uuid>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct MoveList {
    pub(super) id: Uuid,
    pub(super) expected_revision: i64,
    pub(super) list_id: Uuid,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Star {
    pub(super) id: Uuid,
    pub(super) expected_revision: i64,
    pub(super) starred: bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Keep {
    /// Task ID.
    id: Uuid,
    expected_revision: i64,
    /// True leaves this task out of Calendar's Unscheduled section. False returns it unless its whole list is kept.
    keep_on_list: bool,
}

pub(super) fn checked_title(title: String) -> Result<String> {
    if title.trim().is_empty() {
        return Err(Error::invalid("A title is required."));
    }
    Ok(title)
}

/// Leaving the time out means now. An explicit null says that nobody recorded
/// it, and stays unknown. Milliseconds are enough to sort by, and match the
/// phone's clock. A phone running ahead must not date its captures after
/// everyone else's.
pub(super) fn capture_time(
    claimed: Option<Option<DateTime<Utc>>>,
    ctx: &Context,
) -> Option<DateTime<Utc>> {
    let at = claimed.unwrap_or(Some(ctx.now))?;
    Some(at.min(ctx.now).trunc_subsecs(3))
}

/// Tell an explicit null apart from a field that was left out.
fn stated<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    value: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(value).map(Some)
}

fn add(
    data: &mut Data,
    ctx: &Context,
    mut item: Item,
    at_top: bool,
    slot: Option<Slot>,
    ack: Option<Deadline>,
) -> Result<Change> {
    catalog::check_source(data, item.list, &item.tags)?;
    item.order = catalog::insertion_order(
        data.items
            .iter()
            .filter(|i| i.list == item.list)
            .map(|i| i.order),
        at_top,
    )?;
    let mut change = Change::item(&item, ctx.seq + 1);
    if let Some(mut slot) = slot {
        slot.minutes = slot.minutes.or(item.estimate_minutes);
        let p = slot.build(data, ctx)?;
        if p.id == item.id {
            return Err(Error::invalid("The item and plan need separate IDs."));
        }
        schedule::deadline(&item, &p, ack, ctx)?;
        change = change.with_plan(&p).advisory(
            data,
            ctx,
            p.day,
            p.start.expect("slot is timed"),
            p.minutes,
        );
        item.plans.push(p);
    }
    time::validate_item(&item)?;
    data.items.push(item);
    Ok(change)
}

pub(super) fn create_task(a: CreateTask, data: &mut Data, ctx: &Context) -> Result<Change> {
    if !a.tags.is_empty() {
        ctx.require("attach_tag")?;
    }
    if a.due.is_some() {
        ctx.require("set_due_date")?;
    }
    if !a.checklist.is_empty() {
        ctx.require("create_step")?;
    }
    if let Some(slot) = &a.session {
        ctx.require("schedule_session")?;
        if slot.repeat.is_some() {
            ctx.require("set_recurrence")?;
        }
    }
    let due_repeat = recurrence::rule(a.due_repeat, a.due, ctx)?;
    let item = Item {
        id: new_id(data, a.id)?,
        list: a.list_id,
        title: checked_title(a.title)?,
        notes: a.notes,
        url: a.url.trim().to_owned(),
        tags: a.tags,
        due: a.due,
        due_repeat,
        checklist: checklist::build(data, a.checklist)?,
        estimate_minutes: a.estimate_minutes,
        created_at: capture_time(a.created_at, ctx),
        ..Default::default()
    };
    add(data, ctx, item, a.at_top, a.session, a.confirm_past_due)
}

pub(super) fn create_event(a: CreateEvent, data: &mut Data, ctx: &Context) -> Result<Change> {
    if !a.tags.is_empty() {
        ctx.require("attach_tag")?;
    }
    if a.repeat.is_some() {
        ctx.require("set_recurrence")?;
    }
    let item = Item {
        id: new_id(data, a.id)?,
        list: a.list_id,
        title: checked_title(a.title)?,
        notes: a.notes,
        url: a.url.trim().to_owned(),
        tags: a.tags,
        event: true,
        created_at: capture_time(a.created_at, ctx),
        ..Default::default()
    };
    let slot = Slot {
        id: a.plan_id,
        day: a.day,
        start: a.start,
        minutes: a.minutes,
        repeat: a.repeat,
        until: a.until,
    };
    add(data, ctx, item, false, Some(slot), None)
}

pub(super) fn edit(
    data: &mut Data,
    ctx: &Context,
    id: Uuid,
    rev: i64,
    event: Option<bool>,
    update: impl FnOnce(&mut Item) -> Result<()>,
) -> Result<Change> {
    let idx = item_index(data, id)?;
    let original = &data.items[idx];
    if event.is_some_and(|event| original.event != event) {
        return Err(not_found());
    }
    check_revision(original.revision, rev)?;
    let mut item = original.clone();
    update(&mut item)?;
    time::validate_item(&item)?;
    let change = Change::item(&item, changed(rev, item != *original, ctx));
    data.items[idx] = item;
    Ok(change)
}

fn text(
    item: &mut Item,
    title: Option<String>,
    notes: Option<String>,
    url: Option<String>,
) -> Result<()> {
    if let Some(s) = title {
        item.title = checked_title(s)?;
    }
    if let Some(s) = notes {
        item.notes = s;
    }
    if let Some(s) = url {
        item.url = s.trim().to_owned();
    }
    Ok(())
}

pub(super) fn update_task(a: TextEdit, data: &mut Data, ctx: &Context) -> Result<Change> {
    if a.title.is_none() && a.notes.is_none() && a.url.is_none() && a.estimate_minutes.is_none() {
        return Err(Error::invalid("Supply a title, notes, URL or estimate."));
    }
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        if let Some(estimate) = a.estimate_minutes {
            i.estimate_minutes = estimate;
        }
        text(i, a.title, a.notes, a.url)
    })
}
pub(super) fn update_event(a: EventEdit, data: &mut Data, ctx: &Context) -> Result<Change> {
    if let Some(list) = a.list_id {
        catalog::check_source(data, list, &[])?;
    } else if a.title.is_none() && a.notes.is_none() && a.url.is_none() {
        return Err(Error::invalid("Supply a title, notes, URL or list_id."));
    }
    edit(data, ctx, a.id, a.expected_revision, Some(true), |i| {
        if let Some(list) = a.list_id {
            i.list = list;
        }
        text(i, a.title, a.notes, a.url)
    })
}
pub(super) fn move_task_to_list(a: MoveList, data: &mut Data, ctx: &Context) -> Result<Change> {
    catalog::check_source(data, a.list_id, &[])?;
    let order = catalog::insertion_order(
        data.items
            .iter()
            .filter(|i| i.list == a.list_id)
            .map(|i| i.order),
        false,
    )?;
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        if i.list != a.list_id {
            i.list = a.list_id;
            i.order = order;
        }
        Ok(())
    })
}
pub(super) fn set_starred(a: Star, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, None, |i| {
        i.focus = a.starred;
        Ok(())
    })
}
pub(super) fn set_keep_on_list(a: Keep, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        i.keep_on_list = a.keep_on_list;
        Ok(())
    })
}
pub(super) fn delete_task(a: Edit, data: &mut Data, _: &Context) -> Result<Change> {
    let idx = item_index(data, a.id)?;
    if data.items[idx].event {
        return Err(not_found());
    }
    check_revision(data.items[idx].revision, a.expected_revision)?;
    Ok(Change::item(&data.items.remove(idx), a.expected_revision).remove())
}
