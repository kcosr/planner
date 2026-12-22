use crate::model::{Error, Item, Plan, Result};
use chrono::{Datelike, Days, Months, NaiveDate};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

fn in_month(day: NaiveDate, anchor: u32) -> Option<NaiveDate> {
    if !(1..=31).contains(&anchor) {
        return None;
    }
    (anchor.min(28)..=anchor)
        .rev()
        .find_map(|n| day.with_day(n))
}

/// Project from an original day of month, so February does not shift March.
pub fn next_month(day: NaiveDate, anchor: u32) -> Option<NaiveDate> {
    in_month(day.checked_add_months(Months::new(1))?, anchor)
}

/// Compute offsets relative to the root. Never advance one occurrence at a
/// time from a historical start to answer a query far into the future.
fn offset(p: &Plan, day: NaiveDate) -> u32 {
    if day <= p.day {
        return 0;
    }
    match p.repeat.as_deref() {
        Some("daily") => (day - p.day).num_days() as u32,
        Some("weekly") => ((day - p.day).num_days() / 7) as u32,
        Some("monthly") => {
            ((day.year() - p.day.year()) * 12 + day.month() as i32 - p.day.month() as i32) as u32
        }
        _ => 0,
    }
}

fn nth(p: &Plan, i: u32) -> Option<NaiveDate> {
    if i == 0 {
        return Some(p.day);
    }
    match p.repeat.as_deref() {
        Some("daily") => p.day.checked_add_days(Days::new(u64::from(i))),
        Some("weekly") => p.day.checked_add_days(Days::new(u64::from(i) * 7)),
        Some("monthly") => in_month(
            p.day.checked_add_months(Months::new(i))?,
            p.month_anchor.unwrap_or_else(|| p.day.day()),
        ),
        _ => None,
    }
}

pub(super) fn matches_rule(p: &Plan, day: NaiveDate) -> bool {
    day >= p.day && p.until.is_none_or(|until| day <= until) && nth(p, offset(p, day)) == Some(day)
}

/// Test a single civil date without expanding the whole range.
pub fn occurs(p: &Plan, day: NaiveDate) -> bool {
    matches_rule(p, day) && !p.skip.contains(&day)
}

fn between(p: &Plan, from: NaiveDate, to: NaiveDate) -> impl Iterator<Item = NaiveDate> + '_ {
    let through = p.until.map_or(to, |end| end.min(to));
    let skip: HashSet<_> = p.skip.iter().copied().collect();
    (offset(p, from)..)
        .map_while(move |i| nth(p, i))
        .take_while(move |day| *day <= through)
        .filter(move |day| *day >= from && !skip.contains(day))
}

pub fn next_occurrence(p: &Plan, from: NaiveDate) -> Option<NaiveDate> {
    between(p, from, NaiveDate::MAX).next()
}

pub fn occurrences(p: &Plan, from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    between(p, from, to).collect()
}

/// Dates earlier than the current deadline were already settled.
pub fn due_dates(item: &Item, from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    let Some(day) = item.due else {
        return Vec::new();
    };
    if !recurring_deadline(item) {
        return if (from..=to).contains(&day) {
            vec![day]
        } else {
            Vec::new()
        };
    }
    occurrences(
        &Plan {
            day,
            repeat: Some("monthly".into()),
            month_anchor: item.month_anchor,
            ..Plan::default()
        },
        from,
        to,
    )
}

/// Does completing this task move its deadline to another date? This and
/// `due_dates` are the only places that know the kinds of repeating deadline.
pub fn recurring_deadline(item: &Item) -> bool {
    item.monthly
}

/// A repeating deadline or any repeating placement makes an item recurring.
pub fn recurring(item: &Item) -> bool {
    recurring_deadline(item) || item.plans.iter().any(|p| p.repeat.is_some())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    /// Change only the selected occurrence. An exception becomes an independent plan.
    Once,
    /// Keep earlier occurrences and change the selected occurrence and all later ones.
    Future,
    /// Apply the change from the first occurrence of this series.
    All,
}

/// Apply a change to one series, leaving other placements untouched.
/// `change.day` describes the selected occurrence, even for an all-series edit.
/// Caller stamps the revisions of all returned records in one transaction.
pub fn split_series(
    root: &Plan,
    day: NaiveDate,
    change: Option<Plan>,
    scope: Scope,
) -> Result<Vec<Plan>> {
    if !occurs(root, day) {
        return Err(Error::new(
            "occurrence_missing",
            "This date is not an occurrence of the selected plan.",
        ));
    }
    let repeating = root.repeat.is_some();
    let mut out = Vec::new();
    if repeating && scope != Scope::All {
        let mut old = root.clone();
        if scope == Scope::Once {
            old.skip.push(day);
            old.skip.sort_unstable();
        } else if day > root.day {
            old.until = day.pred_opt();
            old.skip.retain(|d| *d < day);
        }
        if (scope == Scope::Once || day > root.day) && next_occurrence(&old, old.day).is_some() {
            out.push(old);
        }
    }
    let Some(mut next) = change else {
        return Ok(out);
    };
    let shift = next.day - day;
    let advance = |d: NaiveDate| {
        d.checked_add_signed(shift)
            .ok_or_else(|| Error::invalid("The shifted series exceeds the calendar range."))
    };
    if repeating && scope != Scope::All {
        next.id = Uuid::new_v4();
        next.revision = 0;
    } else {
        next.id = root.id;
        next.revision = root.revision;
    }
    if repeating && scope == Scope::Once {
        next.repeat = None;
    }
    if next.repeat.is_none() {
        next.month_anchor = None;
        next.until = None;
        next.skip.clear();
    } else if repeating {
        if next.until == root.until {
            next.until = root.until.map(advance).transpose()?;
        }
        if scope == Scope::All {
            next.day = advance(root.day)?;
        }
        next.month_anchor = if next.repeat.as_deref() == Some("monthly")
            && next.repeat == root.repeat
            && shift.is_zero()
        {
            Some(root.month_anchor.unwrap_or_else(|| root.day.day()))
        } else {
            None
        };
        // Preserve exceptions by ordinal where the interval hasn't changed.
        // This matters when a shifted monthly series crosses a short month.
        next.skip.clear();
        if root.repeat == next.repeat {
            let index = if scope == Scope::All {
                0
            } else {
                offset(root, day)
            };
            for exception in &root.skip {
                if let Some(n) = offset(root, *exception).checked_sub(index)
                    && nth(root, n + index) == Some(*exception)
                    && let Some(revised) = nth(&next, n)
                    && next.until.is_none_or(|end| revised <= end)
                {
                    next.skip.push(revised);
                }
            }
        } else {
            // There is no ordinal mapping across different intervals. Do
            // keep detached dates covered by the new rule so a completed
            // or moved occurrence does not gain a second, open copy.
            for &d in &root.skip {
                if (scope == Scope::All || d >= day) && matches_rule(&next, d) {
                    next.skip.push(d);
                }
            }
        }
    }
    super::validate_plan(&next)?;
    out.push(next);
    Ok(out)
}
