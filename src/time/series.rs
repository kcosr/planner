use crate::model::{Error, Plan, Result};
use chrono::{Datelike, Days, Months, NaiveDate};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

pub(super) fn in_month(day: NaiveDate, anchor: u32) -> Option<NaiveDate> {
    if !(1..=31).contains(&anchor) {
        return None;
    }
    (anchor.min(28)..=anchor)
        .rev()
        .find_map(|n| day.with_day(n))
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

/// Whether two repeating Day entries share any actual date. Test the
/// sparser rule against the other, starting at the later root. Weekly
/// weekdays and monthly anchors can rule out a match without enumerating
/// an endless pair. Different anchors from the 28th on can meet in February.
pub(super) fn intersect(a: &Plan, b: &Plan) -> bool {
    let first = a.day.max(b.day);
    let last = a
        .until
        .into_iter()
        .chain(b.until)
        .min()
        .unwrap_or_else(|| NaiveDate::from_ymd_opt(9999, 12, 31).unwrap());
    if first > last {
        return false;
    }
    let frequency = |p: &Plan| match p.repeat.as_deref() {
        Some("weekly") => 7,
        Some("monthly") => 30,
        _ => 1,
    };
    let (a, b) = if frequency(a) < frequency(b) {
        (b, a)
    } else {
        (a, b)
    };
    if a.repeat == b.repeat {
        if a.repeat.as_deref() == Some("weekly") && a.day.weekday() != b.day.weekday() {
            return false;
        }
        if a.repeat.as_deref() == Some("monthly") {
            let x = a.month_anchor.unwrap_or(a.day.day());
            let y = b.month_anchor.unwrap_or(b.day.day());
            if x != y && x.min(y) < 28 {
                // The initial occurrence always uses its explicit start day.
                return occurs(a, first) && occurs(b, first);
            }
        }
    }
    let skips: HashSet<_> = b.skip.iter().copied().collect();
    between(a, first, last).any(|d| !skips.contains(&d) && matches_rule(b, d))
}

pub fn next_occurrence(p: &Plan, from: NaiveDate) -> Option<NaiveDate> {
    between(p, from, NaiveDate::MAX).next()
}

pub fn occurrences(p: &Plan, from: NaiveDate, to: NaiveDate) -> Vec<NaiveDate> {
    between(p, from, to).collect()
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
            old.day_orders.remove(&day);
        } else if day > root.day {
            old.until = day.pred_opt();
            old.skip.retain(|d| *d < day);
            old.day_orders.retain(|d, _| *d < day);
        }
        if (scope == Scope::Once || day > root.day) && next_occurrence(&old, old.day).is_some() {
            out.push(old);
        }
    }
    let Some(mut next) = change else {
        return Ok(out);
    };
    // An unchecked routine leaves no backlog. Converting from a later
    // occurrence must not turn earlier dates into missed timed sessions.
    if scope == Scope::All && root.routine() && day > root.day && next.start.is_some() {
        return Err(Error::invalid(
            "To keep earlier Day entries untimed, schedule this occurrence or this and future occurrences.",
        ));
    }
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
        next.routine = root.start.is_none() && next.start.is_none();
    }
    if next.start.is_some() || next.repeat.is_some() {
        next.routine = false;
    }
    if next.repeat.is_none() {
        if root.routine() && next.start.is_none() && next.day == day {
            next.order = root.order_on(day);
        }
        next.month_anchor = None;
        next.until = None;
        next.skip.clear();
    } else if repeating {
        if next.until == root.until {
            next.until = root.until.map(advance).transpose()?;
        }
        let monthly = next.repeat.as_deref() == Some("monthly") && next.repeat == root.repeat;
        next.month_anchor = monthly.then(|| {
            if shift.is_zero() {
                root.month_anchor.unwrap_or_else(|| root.day.day())
            } else {
                next.day.day()
            }
        });
        if scope == Scope::All {
            // The selected date might be clipped (January 31 -> February
            // 28). Keep its ordinal and use the new intended day even if the
            // root month itself has to clip it.
            next.day = if monthly && !shift.is_zero() {
                next.day
                    .checked_sub_months(Months::new(offset(root, day)))
                    .ok_or_else(|| {
                        Error::invalid("The shifted series exceeds the calendar range.")
                    })?
            } else {
                advance(root.day)?
            };
        }
        // Session exceptions follow the shifted schedule. A Day occurrence
        // checked on Tuesday is still Tuesday's work after a series edit.
        next.skip.clear();
        if root.repeat == next.repeat && (root.start.is_some() || next.start.is_some()) {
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
            // Keep detached dates covered by the new rule so a completed
            // or moved occurrence does not gain a second, open copy.
            for &d in &root.skip {
                if (scope == Scope::All || d >= day) && matches_rule(&next, d) {
                    next.skip.push(d);
                }
            }
        }
    }
    // Positions stay on their calendar dates. Only retained Day occurrences
    // can inherit them, and no position on one date becomes a series default.
    next.day_orders = if next.start.is_none() && next.repeat.is_some() {
        root.day_orders
            .iter()
            .filter(|&(&d, _)| (scope == Scope::All || d >= day) && matches_rule(&next, d))
            .map(|(&d, &order)| (d, order))
            .collect()
    } else {
        Default::default()
    };
    super::validate_plan(&next)?;
    out.push(next);
    Ok(out)
}
