//! A repeating deadline keeps one task. Completing it settles the current
//! occurrence, records when the work was done and moves the deadline.
use super::series::in_month;
use crate::model::{Error, Item, Result};
use chrono::{Datelike, Days, Months, NaiveDate};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const MAX_DAYS: u32 = 36_500;

/// Fixed schedules follow the calendar however late the work is done. A rule
/// after completion counts from the date the work was actually done.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "every", rename_all = "snake_case", deny_unknown_fields)]
pub enum DueRepeat {
    /// The next calendar day.
    Daily {},
    /// The deadline's weekday each week.
    Weekly {},
    /// Each month. Shorter months use their last day without losing the anchor.
    Monthly {
        /// Intended day of the month, 1 to 31.
        #[schemars(range(min = 1, max = 31))]
        day: u32,
    },
    /// The deadline's month each year. February 29 falls on the 28th between leap years.
    Yearly {
        /// Intended day of that month, 1 to 31.
        #[schemars(range(min = 1, max = 31))]
        day: u32,
    },
    /// A number of days after the actual completion date.
    AfterCompletion {
        #[schemars(range(min = 1, max = 36500))]
        days: u32,
    },
}

/// One settled occurrence of a repeating deadline.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Completion {
    /// Stable within its task.
    pub id: Uuid,
    /// The deadline this completion settled.
    pub due: NaiveDate,
    /// Actual completion date in Planner's zone.
    pub completed_on: NaiveDate,
}

impl DueRepeat {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Daily {} => "daily",
            Self::Weekly {} => "weekly",
            Self::Monthly { .. } => "monthly",
            Self::Yearly { .. } => "yearly",
            Self::AfterCompletion { .. } => "after completion",
        }
    }

    /// Keep an intended day that a shorter month hides. Any other date is a
    /// new anchor.
    pub fn anchored(self, due: NaiveDate) -> Self {
        let keep = |day| {
            if in_month(due, day) == Some(due) {
                day
            } else {
                due.day()
            }
        };
        match self {
            Self::Monthly { day } => Self::Monthly { day: keep(day) },
            Self::Yearly { day } => Self::Yearly { day: keep(day) },
            rule => rule,
        }
    }

    pub(super) fn validate(self, due: NaiveDate) -> Result<()> {
        match self {
            Self::Monthly { day } | Self::Yearly { day } if in_month(due, day) != Some(due) => Err(
                Error::invalid("The repeat day must be from 1 to 31 and match the due date."),
            ),
            Self::AfterCompletion { days } if !(1..=MAX_DAYS).contains(&days) => Err(
                Error::invalid("Repeat from 1 to 36500 days after completion."),
            ),
            _ => Ok(()),
        }
    }

    /// Always project from the current deadline, never from a clipped date.
    fn nth(self, due: NaiveDate, n: u32) -> Option<NaiveDate> {
        if n == 0 {
            return Some(due);
        }
        let days = |step: u64| due.checked_add_days(Days::new(u64::from(n) * step));
        let months = |step: u32, day| {
            in_month(
                due.checked_add_months(Months::new(n.checked_mul(step)?))?,
                day,
            )
        };
        match self {
            Self::Daily {} => days(1),
            Self::Weekly {} => days(7),
            Self::Monthly { day } => months(1, day),
            Self::Yearly { day } => months(12, day),
            // Later dates depend on when the work is done.
            Self::AfterCompletion { .. } => None,
        }
    }

    // The last ordinal that cannot be past `from`, so distant queries never
    // expand the dates in between.
    fn offset(self, due: NaiveDate, from: NaiveDate) -> u32 {
        if from <= due {
            return 0;
        }
        let n = match self {
            Self::Daily {} => (from - due).num_days(),
            Self::Weekly {} => (from - due).num_days() / 7,
            Self::Monthly { .. } => {
                i64::from((from.year() - due.year()) * 12 + from.month() as i32)
                    - i64::from(due.month())
            }
            Self::Yearly { .. } => i64::from(from.year() - due.year()),
            Self::AfterCompletion { .. } => 0,
        };
        u32::try_from(n).unwrap_or_default()
    }
}

fn upcoming(item: &Item, from: NaiveDate) -> impl Iterator<Item = NaiveDate> + '_ {
    item.due.into_iter().flat_map(move |due| {
        let first = item.due_repeat.map_or(0, |rule| rule.offset(due, from));
        (first..)
            .map_while(move |n| match item.due_repeat {
                Some(rule) => rule.nth(due, n),
                None => (n == 0).then_some(due),
            })
            .filter(move |day| *day >= from)
    })
}

/// The first current or projected deadline on or after a date. Dates before
/// the current deadline were already settled.
pub fn next_due(item: &Item, from: NaiveDate) -> Option<NaiveDate> {
    upcoming(item, from).next()
}

pub fn due_dates(item: &Item, from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    upcoming(item, from).take_while(|day| *day <= to).collect()
}

/// A completed repeating task stays open for its next deadline. The dates it
/// has already dealt with still read as done, up to the completion date and on
/// the deadline it settled. While the current deadline is no later than the
/// date, there is more to catch up on.
pub fn settled(item: &Item, day: NaiveDate) -> bool {
    let Some(due) = item
        .due
        .filter(|due| item.due_repeat.is_some() && day < *due)
    else {
        return false;
    };
    item.completions
        .iter()
        .rev()
        .any(|c| c.due == day || day <= c.completed_on && c.completed_on < due)
}

/// Settle exactly one occurrence. A late completion never skips a deadline.
pub fn complete(item: &mut Item, id: Uuid, completed_on: NaiveDate) -> Result<()> {
    let (Some(due), Some(rule)) = (item.due, item.due_repeat) else {
        return Err(Error::invalid("This task has no repeating deadline."));
    };
    let next = match rule {
        DueRepeat::AfterCompletion { days } => days_after(completed_on, days),
        rule => rule.nth(due, 1),
    };
    item.due = Some(next.ok_or_else(out_of_range)?);
    item.completions.push(Completion {
        id,
        due,
        completed_on,
    });
    Ok(())
}

/// Reverse the latest completion and restore the deadline it settled.
pub fn revert(item: &mut Item) -> Option<Completion> {
    let last = item.completions.pop()?;
    item.due = Some(last.due);
    item.due_repeat = item.due_repeat.map(|rule| rule.anchored(last.due));
    Some(last)
}

/// Correct the date in the history. If the current deadline was counted from
/// this completion, count again from the corrected date. A deadline that has
/// since been moved stays where the owner put it.
pub fn correct(item: &mut Item, id: Uuid, completed_on: NaiveDate) -> Result<bool> {
    let index = item
        .completions
        .iter()
        .position(|c| c.id == id)
        .ok_or_else(|| Error::new("not_found", "That completion is no longer in the history."))?;
    let previous = std::mem::replace(&mut item.completions[index].completed_on, completed_on);
    if index + 1 == item.completions.len()
        && let Some(DueRepeat::AfterCompletion { days }) = item.due_repeat
        && item.due == days_after(previous, days)
    {
        let next = days_after(completed_on, days).ok_or_else(out_of_range)?;
        let moved = item.due != Some(next);
        item.due = Some(next);
        return Ok(moved);
    }
    Ok(false)
}

fn days_after(day: NaiveDate, days: u32) -> Option<NaiveDate> {
    day.checked_add_days(Days::new(u64::from(days)))
}

fn out_of_range() -> Error {
    Error::invalid("The next deadline exceeds the date range.")
}
