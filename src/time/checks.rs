use crate::model::{Data, Error, Item, Plan, Result};
use chrono::{DateTime, Datelike, NaiveDate};
use chrono_tz::Tz;
use serde_json::Value;
use std::collections::{BTreeSet, HashSet};

/// Minutes after midnight for a 24-hour HH:MM string.
pub fn clock(value: &str) -> Option<i32> {
    let [a, b, b':', c, d] = *value.as_bytes() else {
        return None;
    };
    if ![a, b, c, d].iter().all(u8::is_ascii_digit) {
        return None;
    }
    let hours = (a - b'0') * 10 + (b - b'0');
    let minutes = (c - b'0') * 10 + (d - b'0');
    (hours < 24 && minutes < 60).then_some(i32::from(hours) * 60 + i32::from(minutes))
}

fn validate_date(value: NaiveDate) -> Result<()> {
    if !(1..=9999).contains(&value.year()) {
        return Err(Error::invalid(
            "Choose a date between 0001-01-01 and 9999-12-31.",
        ));
    }
    Ok(())
}

fn validate_leads(value: &str) -> Result<()> {
    if value.is_empty() || value == "off" {
        return Ok(());
    }
    if value
        .split(',')
        .any(|v| !v.bytes().all(|b| b.is_ascii_digit()) || v.parse::<i32>().is_err())
    {
        return Err(Error::invalid(
            "Use off, inherit by leaving empty, or specify nonnegative whole minutes separated by commas.",
        ));
    }
    Ok(())
}

fn validate_anchor(anchor: Option<u32>, monthly: bool) -> Result<()> {
    if let Some(n) = anchor
        && (!monthly || !(1..=31).contains(&n))
    {
        return Err(Error::invalid(
            "Use a monthly day from 1 to 31 only with a monthly schedule.",
        ));
    }
    Ok(())
}

pub fn validate_plan(plan: &Plan) -> Result<()> {
    validate_date(plan.day)?;
    if plan.routine && (plan.start.is_some() || plan.repeat.is_some()) {
        return Err(Error::invalid(
            "Only a detached Day list occurrence can carry a routine marker.",
        ));
    }
    if !plan.day_orders.is_empty() && (plan.start.is_some() || plan.repeat.is_none()) {
        return Err(Error::invalid(
            "Only a repeating Day entry can have positions for individual dates.",
        ));
    }
    if let Some(start) = plan.start {
        if !(0..1440).contains(&start) || !(1..=1440 - start).contains(&plan.minutes) {
            return Err(Error::invalid(
                "A time block needs a positive duration and must end by midnight.",
            ));
        }
        validate_leads(&plan.alert)?;
        if plan
            .carry
            .as_ref()
            .is_some_and(|s| !s.is_empty() && clock(s).is_none())
        {
            return Err(Error::invalid(
                "Use HH:MM for the retained Day list reminder.",
            ));
        }
    } else {
        if plan.finished && !plan.routine {
            return Err(Error::invalid(
                "Only a single routine occurrence can have its own Day list check mark.",
            ));
        }
        if plan.carry.as_ref().is_some_and(|v| !v.is_empty()) {
            return Err(Error::invalid(
                "A Day list entry has one optional clock reminder.",
            ));
        }
        if !plan.alert.is_empty() && clock(&plan.alert).is_none() {
            return Err(Error::invalid("Use HH:MM for a Day list reminder."));
        }
    }
    validate_anchor(plan.month_anchor, plan.repeat.as_deref() == Some("monthly"))?;
    match plan.repeat.as_deref() {
        Some("daily" | "weekly" | "monthly") => {
            if plan.finished {
                return Err(Error::invalid("Choose one occurrence to finish."));
            }
            if let Some(end) = plan.until {
                validate_date(end)?;
                if end < plan.day {
                    return Err(Error::invalid(
                        "The repeat end must be on or after the start.",
                    ));
                }
            }
            let mut skipped = HashSet::new();
            for day in &plan.skip {
                validate_date(*day)?;
                if !super::series::matches_rule(plan, *day) || !skipped.insert(*day) {
                    return Err(Error::invalid(
                        "A skipped date must identify a distinct occurrence of this series.",
                    ));
                }
            }
            for &day in plan.day_orders.keys() {
                validate_date(day)?;
                if skipped.contains(&day) || !super::series::matches_rule(plan, day) {
                    return Err(Error::invalid(
                        "A Day list position must belong to an occurrence of this series.",
                    ));
                }
            }
            if super::next_occurrence(plan, plan.day).is_none() {
                return Err(Error::invalid(
                    "No dates remain in this series. Each matching date was completed, moved or skipped. Choose another repeat or a later end date.",
                ));
            }
        }
        Some(_) => return Err(Error::invalid("Choose daily, weekly or monthly.")),
        None if plan.until.is_some() || !plan.skip.is_empty() => {
            return Err(Error::invalid(
                "Only repeating plans have an end date or skipped dates.",
            ));
        }
        None => {}
    }
    Ok(())
}

pub fn validate_item(item: &Item) -> Result<()> {
    if let Some(minutes) = item.estimate_minutes {
        if item.event {
            return Err(Error::invalid("Only a task can have an estimate."));
        }
        if !(1..=1440).contains(&minutes) {
            return Err(Error::invalid("Use an estimate from 1 to 1440 minutes."));
        }
    }
    if !item.url.is_empty() && !crate::links::web_link(&item.url) {
        return Err(Error::invalid(
            "Enter a web address starting with https:// or http://.",
        ));
    }
    if let Some(due) = item.due {
        validate_date(due)?;
        if let Some(rule) = item.due_repeat {
            rule.validate(due)?;
        }
    } else if item.due_repeat.is_some() || !item.due_alert.is_empty() {
        return Err(Error::invalid(
            "A deadline is required to repeat or remind on a due date.",
        ));
    }
    if !matches!(item.due_alert.as_str(), "" | "before" | "on") {
        return Err(Error::invalid("Use on, before or an empty due reminder."));
    }
    validate_leads(&item.timing)?;
    if item.event
        && (item.done
            || item.due.is_some()
            || !item.completions.is_empty()
            || item.plans.is_empty())
    {
        return Err(Error::invalid(
            "An event requires a scheduled time and has no completion state or deadline.",
        ));
    }
    if item.event && !item.checklist.is_empty() {
        return Err(Error::invalid("Only a task can have a checklist."));
    }
    if item.checklist.iter().any(|s| s.title.trim().is_empty()) {
        return Err(Error::invalid("Enter text for each checklist step."));
    }
    let mut completions = HashSet::new();
    for c in &item.completions {
        validate_date(c.due)?;
        validate_date(c.completed_on)?;
        validate_date(c.next_due)?;
        if c.id.is_nil() || !completions.insert(c.id) {
            return Err(Error::invalid("Each completion needs its own identifier."));
        }
    }
    let mut single_days = BTreeSet::new();
    let mut series = Vec::new();
    for plan in &item.plans {
        validate_plan(plan)?;
        if item.event && (plan.start.is_none() || plan.finished) {
            return Err(Error::invalid(
                "An event time requires a start and cannot be marked finished.",
            ));
        }
        if plan.start.is_none() {
            if plan.repeat.is_some() {
                series.push(plan);
            } else if !single_days.insert(plan.day) {
                return Err(day_entry_exists());
            }
        }
    }
    for (n, &plan) in series.iter().enumerate() {
        // Checking off a routine adds one skip and one detached entry. Index
        // those skips once, even for a daily task with years of history.
        let skips: HashSet<_> = plan.skip.iter().copied().collect();
        if single_days
            .range(plan.day..=plan.until.unwrap_or(NaiveDate::MAX))
            .any(|d| !skips.contains(d) && super::series::matches_rule(plan, *d))
            || series[..n]
                .iter()
                .any(|other| super::series::intersect(plan, other))
        {
            return Err(day_entry_exists());
        }
    }
    Ok(())
}

fn day_entry_exists() -> Error {
    Error::new(
        "day_entry_exists",
        "This task is already on that day's list.",
    )
}

pub fn validate_settings(data: &Data) -> Result<()> {
    let s = &data.settings;
    if let Some(zone) = s.get("zone")
        && zone.as_str().and_then(|v| v.parse::<Tz>().ok()).is_none()
    {
        return Err(Error::invalid(
            "Choose a named calendar time zone, such as America/New_York.",
        ));
    }
    if s.get("enabled").is_some_and(|v| !v.is_boolean()) {
        return Err(Error::invalid("Allow notifications must be on or off."));
    }
    if let Some(value) = s.get("defaults") {
        validate_leads(
            value
                .as_str()
                .ok_or_else(|| Error::invalid("Default timing must be a string."))?,
        )?;
    }
    if let Some(value) = s.get("due_time")
        && value.as_str().and_then(clock).is_none()
    {
        return Err(Error::invalid("Use HH:MM for the deadline reminder time."));
    }
    if let Some(value) = s.get("reminder_overrides") {
        let Some(map) = value.as_object() else {
            return Err(Error::invalid("Invalid reminder overrides."));
        };
        if map.values().any(|v| {
            v.get("revision").and_then(Value::as_i64).is_none()
                || !v.get("at").is_some_and(|at| {
                    at.is_null()
                        || at
                            .as_i64()
                            .and_then(DateTime::from_timestamp_millis)
                            .is_some()
                })
        }) {
            return Err(Error::invalid("Invalid snooze time."));
        }
    }
    Ok(())
}
