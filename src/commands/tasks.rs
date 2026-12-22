use super::*;
use chrono::{DateTime, Datelike, SubsecRound, Utc};
use schedule::{Deadline, Frequency, Slot};
use serde::Deserializer;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateTask {
    /// A new UUID if the client needs to know the ID before sending.
    id: Option<Uuid>,
    /// Stable UUID of the home list.
    list_id: Uuid,
    /// Insert first in the home list. Defaults to appending at the end.
    #[serde(default)]
    at_top: bool,
    #[schemars(length(min = 1))]
    title: String,
    /// Full plain text or Markdown.
    #[serde(default)]
    notes: String,
    /// Optional absolute HTTP or HTTPS link.
    #[serde(default)]
    url: String,
    /// Existing tag IDs. Requires attach_tag.
    #[serde(default)]
    tags: Vec<Uuid>,
    /// Optional deadline. Requires set_due_date.
    due: Option<NaiveDate>,
    /// Also book a first block. Requires schedule_session.
    session: Option<Slot>,
    /// Echo only after deciding to plan beyond the deadline.
    confirm_past_due: Option<Deadline>,
    /// When the task was first captured, if that was earlier than this request. Leave it out for now. Null records that the time is unknown. A future time is recorded as now.
    #[serde(
        default,
        deserialize_with = "stated",
        skip_serializing_if = "Option::is_none"
    )]
    created_at: Option<Option<DateTime<Utc>>>,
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
    id: Uuid,
    expected_revision: i64,
    list_id: Uuid,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Star {
    id: Uuid,
    expected_revision: i64,
    starred: bool,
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

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Due {
    /// Task ID.
    id: Uuid,
    expected_revision: i64,
    due: NaiveDate,
    /// Start repeating monthly. Omitting this preserves an existing repeat.
    #[serde(default)]
    monthly: bool,
}

fn checked_title(title: String) -> Result<String> {
    if title.trim().is_empty() {
        return Err(Error::invalid("A title is required."));
    }
    Ok(title)
}

/// Leaving the time out means now. An explicit null says that nobody recorded
/// it, and stays unknown. Milliseconds are enough to sort by, and match the
/// phone's clock. A phone running ahead must not date its captures after
/// everyone else's.
fn capture_time(claimed: Option<Option<DateTime<Utc>>>, ctx: &Context) -> Option<DateTime<Utc>> {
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
    if !item.tags.is_empty() {
        ctx.require("attach_tag")?;
    }
    if item.due.is_some() {
        ctx.require("set_due_date")?;
    }
    catalog::check_source(data, item.list, &item.tags)?;
    item.order = catalog::insertion_order(
        data.items
            .iter()
            .filter(|i| i.list == item.list)
            .map(|i| i.order),
        at_top,
    )?;
    let mut change = Change::item(&item, ctx.seq + 1);
    if let Some(slot) = slot {
        if !item.event {
            ctx.require("schedule_session")?;
        }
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
    let item = Item {
        id: new_id(data, a.id)?,
        list: a.list_id,
        title: checked_title(a.title)?,
        notes: a.notes,
        url: a.url.trim().to_owned(),
        tags: a.tags,
        due: a.due,
        created_at: capture_time(a.created_at, ctx),
        ..Default::default()
    };
    add(data, ctx, item, a.at_top, a.session, a.confirm_past_due)
}

pub(super) fn create_event(a: CreateEvent, data: &mut Data, ctx: &Context) -> Result<Change> {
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
    if a.title.is_none() && a.notes.is_none() && a.url.is_none() {
        return Err(Error::invalid("Supply a title, notes or URL."));
    }
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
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
pub(super) fn set_due_date(a: Due, data: &mut Data, ctx: &Context) -> Result<Change> {
    if a.monthly {
        ctx.require("set_recurrence")?;
    }
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        i.monthly |= a.monthly;
        if i.due != Some(a.due) || i.month_anchor.is_none() {
            i.month_anchor = i.monthly.then(|| a.due.day());
        }
        i.due = Some(a.due);
        Ok(())
    })
}
pub(super) fn clear_due_date(a: Edit, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        if i.monthly || !i.due_alert.is_empty() {
            return Err(Error::new(
                "conflict",
                "Clear the due reminder and monthly repetition before removing the deadline.",
            ));
        }
        i.due = None;
        i.month_anchor = None;
        Ok(())
    })
}
pub(super) fn complete_task(a: Edit, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        if let Some(day) = i.due.filter(|_| i.monthly) {
            let anchor = *i.month_anchor.get_or_insert(day.day());
            i.due = Some(
                time::next_month(day, anchor)
                    .ok_or_else(|| Error::invalid("The next deadline exceeds the date range."))?,
            );
        } else {
            i.done = true;
        }
        Ok(())
    })
}
pub(super) fn reopen_task(a: Edit, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        i.done = false;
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
