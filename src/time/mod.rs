//! Shared civil calendar, occurrence and notification rules.
//!
//! Dates stay in the owner's named calendar zone. Only delivery times and
//! intervals are UTC instants. All public date and trigger ranges are inclusive.
mod alarms;
mod checks;
mod deadlines;
mod series;
mod snooze;

pub use alarms::{
    Alarm, alarm, alarms, alarms_with_active, due_minute, imported_overrides, override_cutoff,
    prune_overrides, prune_overrides_after, rekey_routine, reminder_times, restore_overrides,
    set_override, stale_alert,
};
pub(crate) use alarms::{check_new_snooze, displayed_alarm};
pub use checks::{clock, validate_item, validate_plan, validate_settings};
pub use deadlines::{
    Completion, DueRepeat, Settled, complete, correct, due_dates, next_due, recorded, revert,
    settled,
};
pub use series::{Scope, next_occurrence, occurrences, occurs, split_series};
pub use snooze::{SnoozeChoice, silent_start, silent_start_for, snooze_choices};

use crate::model::{Data, Item, Plan, View};
use chrono::{DateTime, Duration, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::{GapInfo, Tz};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Use the earlier instant for a repeated wall time. In a spring-forward gap,
/// keep the offset from the start of the skipped interval (02:20 → 03:20
/// for a one-hour jump). Midnight of the next day is minute 1440.
pub fn resolve(zone: Tz, day: NaiveDate, minute: i32) -> DateTime<Utc> {
    let local = day
        .and_time(NaiveTime::MIN)
        .checked_add_signed(Duration::minutes(i64::from(minute)))
        .unwrap_or(if minute < 0 {
            chrono::NaiveDateTime::MIN
        } else {
            chrono::NaiveDateTime::MAX
        });
    if let Some(when) = zone.from_local_datetime(&local).earliest() {
        return when.to_utc();
    }
    if let Some(GapInfo {
        begin: Some((start, _)),
        end: Some(end),
    }) = GapInfo::new(&local, &zone)
    {
        return end.to_utc() + (local - start);
    }
    // Chrono's representable boundary can have no matching instant.
    if local < DateTime::UNIX_EPOCH.naive_utc() {
        DateTime::<Utc>::MIN_UTC
    } else {
        DateTime::<Utc>::MAX_UTC
    }
}

/// A session lasts its advertised number of minutes even across a clock change.
pub fn bounds(
    zone: Tz,
    day: NaiveDate,
    start: i32,
    minutes: i32,
) -> (DateTime<Utc>, DateTime<Utc>) {
    let from = resolve(zone, day, start);
    (
        from,
        from.checked_add_signed(Duration::minutes(i64::from(minutes)))
            .unwrap_or(DateTime::<Utc>::MAX_UTC),
    )
}

pub fn missed(data: &Data, item: &Item, plan: &Plan, day: NaiveDate, now: DateTime<Utc>) -> bool {
    if item.event || item.done || plan.finished || plan.routine() || settled(item, day) {
        return false;
    }
    ended(data, plan, day, now)
}

pub fn ended(data: &Data, plan: &Plan, day: NaiveDate, now: DateTime<Utc>) -> bool {
    match plan.start {
        Some(start) => bounds(data.zone(), day, start, plan.minutes).1 <= now,
        None => day < data.today(now),
    }
}

/// The earliest still-open placement. A block starting yesterday can run
/// into today when the local clock advances.
pub fn next_open(
    data: &Data,
    item: &Item,
    plan: &Plan,
    now: DateTime<Utc>,
    history: Option<&Settled>,
) -> Option<NaiveDate> {
    if item.done || plan.finished {
        return None;
    }
    let open = |from| history.map_or(Some(from), |h| h.next_unsettled(from));
    let today = data.today(now);
    let mut day = next_occurrence(plan, open(today.pred_opt().unwrap_or(today))?)?;
    while ended(data, plan, day, now) || history.is_some_and(|h| h.contains(day)) {
        day = next_occurrence(plan, open(day.succ_opt()?)?)?;
    }
    Some(day)
}

/// Saved views match overdue deadlines or a projected date in the window.
pub fn deadline_matches(view: &View, item: &Item, today: NaiveDate) -> bool {
    !item.done
        && (view.overdue && item.due.is_some_and(|due| due < today)
            || view.due_within_days.is_some_and(|days| {
                next_due(item, today).is_some_and(|due| (due - today).num_days() <= i64::from(days))
            }))
}

#[derive(Debug, Clone, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
pub struct Overlap {
    pub item_id: Uuid,
    pub plan_id: Uuid,
    pub day: NaiveDate,
    /// Local minute of the day.
    pub start: i32,
    pub minutes: i32,
    pub title: String,
}

/// Compare all commitments, regardless of the current list or saved view.
/// Adjacent intervals do not conflict. An edit can exclude its original occurrence.
pub fn overlaps(
    data: &Data,
    day: NaiveDate,
    start: i32,
    minutes: i32,
    ignore: Option<(Uuid, NaiveDate)>,
) -> Vec<Overlap> {
    let zone = data.zone();
    let (from, until) = bounds(zone, day, start, minutes);
    let mut result = Vec::new();
    // Across a clock change, a full day's elapsed time can spill over midnight.
    for d in [day.pred_opt(), Some(day), day.succ_opt()]
        .into_iter()
        .flatten()
    {
        for item in &data.items {
            for p in &item.plans {
                let Some(s) = p.start else { continue };
                if ignore == Some((p.id, d)) || !occurs(p, d) {
                    continue;
                }
                let (left, right) = bounds(zone, d, s, p.minutes);
                if left < until && right > from {
                    result.push(Overlap {
                        item_id: item.id,
                        plan_id: p.id,
                        day: d,
                        start: s,
                        minutes: p.minutes,
                        title: item.title.clone(),
                    });
                }
            }
        }
    }
    result.sort_by_key(|o| (o.day, o.start, o.item_id, o.plan_id));
    result
}
