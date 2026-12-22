//! One task keeps a repeating deadline and the history of its completions.
use super::*;
use crate::time::DueRepeat;
use chrono::{Datelike, Duration};
use tasks::edit;

/// How a deadline moves when the task is completed. Monthly and yearly rules
/// remember an intended day through shorter months.
#[derive(Deserialize, JsonSchema)]
#[serde(tag = "every", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Repeat {
    /// The next calendar day.
    Daily {},
    /// The due date's weekday each week.
    Weekly {},
    /// Once a month.
    Monthly {
        /// Intended day, defaulting to the due date's. February's last day can stand for the 29th, 30th or 31st.
        #[schemars(range(min = 1, max = 31))]
        day: Option<u32>,
    },
    /// The due date's month once a year.
    Yearly {
        /// Intended day, defaulting to the due date's. Pass 29 with February 28 to follow leap years.
        #[schemars(range(min = 1, max = 31))]
        day: Option<u32>,
    },
    /// A number of days after the actual completion date.
    AfterCompletion {
        #[schemars(range(min = 1, max = 36500))]
        days: u32,
    },
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Due {
    /// Task ID.
    id: Uuid,
    expected_revision: i64,
    due: NaiveDate,
    /// Start or change the repeat. Requires set_recurrence. Omit to keep the
    /// current rule, which follows the new date. Remove it with delete_recurrence.
    due_repeat: Option<Repeat>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Complete {
    /// Task ID.
    id: Uuid,
    expected_revision: i64,
    /// The deadline you read. If it has moved on, an occurrence already in the history changes nothing and any other date conflicts.
    /// An early completion can leave an after_completion deadline on the same date. Another completed_on is then new work. To retry, resend
    /// identical arguments with the same operation_id.
    occurrence: Option<NaiveDate>,
    /// Repeating tasks only. Actual completion date in Planner's zone, defaulting to today. Cannot be in the future. Keep the original date when retrying later.
    completed_on: Option<NaiveDate>,
    /// Repeating tasks only. Optional new UUID for the history entry.
    completion_id: Option<Uuid>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Correct {
    /// Task ID.
    id: Uuid,
    /// Current task revision.
    expected_revision: i64,
    /// Entry from list_completions.
    completion_id: Uuid,
    /// Actual completion date in Planner's zone. Cannot be in the future.
    completed_on: NaiveDate,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Forget {
    /// Task ID.
    id: Uuid,
    /// Current task revision.
    expected_revision: i64,
    /// Entry from list_completions.
    completion_id: Uuid,
}

/// Fix the intended day before storing a rule. Later projections start here.
pub(super) fn rule(
    repeat: Option<Repeat>,
    due: Option<NaiveDate>,
    ctx: &Context,
) -> Result<Option<DueRepeat>> {
    let Some(repeat) = repeat else {
        return Ok(None);
    };
    ctx.require("set_recurrence")?;
    let due = due.ok_or_else(|| Error::invalid("A repeating deadline needs a due date."))?;
    let day = |day: Option<u32>| day.unwrap_or_else(|| due.day());
    Ok(Some(match repeat {
        Repeat::Daily {} => DueRepeat::Daily {},
        Repeat::Weekly {} => DueRepeat::Weekly {},
        Repeat::Monthly { day: d } => DueRepeat::Monthly { day: day(d) },
        Repeat::Yearly { day: d } => DueRepeat::Yearly { day: day(d) },
        Repeat::AfterCompletion { days } => DueRepeat::AfterCompletion { days },
    }))
}

fn checked_day(day: NaiveDate, data: &Data, ctx: &Context) -> Result<NaiveDate> {
    // Allow an owner's offline phone to run slightly ahead around midnight.
    // Agents always use the calendar date on the server.
    let now = if ctx.grants.is_none() {
        ctx.now + Duration::hours(1)
    } else {
        ctx.now
    };
    if day > data.today(now) {
        return Err(Error::invalid(
            "A completion date cannot be in the future. Use Planner's local date.",
        ));
    }
    Ok(day)
}

pub(super) fn set_due_date(a: Due, data: &mut Data, ctx: &Context) -> Result<Change> {
    let repeat = rule(a.due_repeat, Some(a.due), ctx)?;
    let mut change = edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        i.due_repeat = repeat.or(i.due_repeat.map(|rule| rule.anchored(a.due)));
        i.due = Some(a.due);
        Ok(())
    })?;
    change.due = Some(a.due);
    Ok(change)
}

pub(super) fn clear_due_date(a: Edit, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        if i.due_repeat.is_some() || !i.due_alert.is_empty() {
            return Err(Error::new(
                "conflict",
                "Clear the due reminder and the repeat rule before removing the deadline.",
            ));
        }
        i.due = None;
        Ok(())
    })
}

type Outcome = (Option<Uuid>, Option<NaiveDate>);

fn complete(item: &mut Item, day: NaiveDate, given: Option<Uuid>) -> Result<Outcome> {
    if item.done {
        return Ok((None, None));
    }
    if item.due_repeat.is_some() {
        if let Some(c) = time::recorded(item, day) {
            return Ok((Some(c.id), item.due));
        }
        let id = given.unwrap_or_else(Uuid::new_v4);
        time::complete(item, id, day)?;
        return Ok((Some(id), item.due));
    }
    item.done = true;
    Ok((None, None))
}

/// Single-task and bulk edits share completion and reopen semantics.
pub(super) fn set_done(
    item: &mut Item,
    done: bool,
    today: NaiveDate,
    ctx: &Context,
) -> Result<Outcome> {
    if done {
        return complete(item, today, None);
    }
    if item.done {
        item.done = false;
    } else if item.due_repeat.is_some() {
        // Require the grant before inspecting whether a history entry exists.
        ctx.require("delete_completion")?;
        if let Some(c) = time::revert(item) {
            return Ok((Some(c.id), Some(c.due)));
        }
    }
    Ok((None, None))
}

pub(super) fn complete_task(a: Complete, data: &mut Data, ctx: &Context) -> Result<Change> {
    let today = data.today(ctx.now);
    let completed_on = a
        .completed_on
        .map(|day| checked_day(day, data, ctx))
        .transpose()?;
    let mut outcome = (None, None);
    let mut change = edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        if let Some(day) = a.occurrence.filter(|day| i.due != Some(*day)) {
            // Another device can settle the same occurrence before this one.
            if let Some(c) = i.completions.iter().rev().find(|c| c.due == day) {
                outcome = (Some(c.id), i.due);
                return Ok(());
            }
            return Err(Error::new(
                "conflict",
                "The deadline is no longer on that date. Read the task before completing it.",
            ));
        }
        if !i.done
            && i.due_repeat.is_none()
            && (completed_on.is_some() || a.completion_id.is_some())
        {
            return Err(Error::invalid(
                "Only a repeating task records completion dates.",
            ));
        }
        outcome = complete(i, completed_on.unwrap_or(today), a.completion_id)?;
        Ok(())
    })?;
    (change.completion_id, change.due) = outcome;
    Ok(change)
}

pub(super) fn reopen_task(a: Edit, data: &mut Data, ctx: &Context) -> Result<Change> {
    let mut outcome = (None, None);
    let today = data.today(ctx.now);
    let mut change = edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        outcome = set_done(i, false, today, ctx)?;
        Ok(())
    })?;
    (change.completion_id, change.due) = outcome;
    Ok(change)
}

pub(super) fn update_completion(a: Correct, data: &mut Data, ctx: &Context) -> Result<Change> {
    let day = checked_day(a.completed_on, data, ctx)?;
    let mut due = None;
    let mut change = edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        if time::correct(i, a.completion_id, day)? {
            ctx.require("set_due_date")?;
            due = i.due;
        }
        Ok(())
    })?;
    change.completion_id = Some(a.completion_id);
    change.due = due;
    Ok(change)
}

pub(super) fn delete_completion(a: Forget, data: &mut Data, ctx: &Context) -> Result<Change> {
    let mut change = edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
        let index = i
            .completions
            .iter()
            .position(|c| c.id == a.completion_id)
            .ok_or_else(not_found)?;
        i.completions.remove(index);
        Ok(())
    })?;
    change.completion_id = Some(a.completion_id);
    Ok(change)
}
