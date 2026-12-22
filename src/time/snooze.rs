//! Concrete snooze times for one alert. Work a quick choice out when it is
//! shown and save the instant. A later sync or retry can never shift it.
use super::{Alarm, alarms::alerts_at, resolve};
use crate::model::{Data, Item, Plan};
use chrono::{DateTime, Duration, Timelike, Utc};
use serde::Serialize;

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub struct SnoozeChoice {
    /// 10m, 30m, 1h, at_start, later_today or tomorrow
    pub choice: &'static str,
    /// Elapsed minutes, counted from the moment of the choice. Absent for a
    /// wall-clock time.
    pub minutes: Option<i64>,
    /// UTC milliseconds since the Unix epoch.
    pub at: i64,
}

const MORNING: i32 = 9 * 60;
const EVENING: i32 = 21 * 60;

/// Later today is about three hours away, on a half hour between 9 AM and
/// 9 PM. Offer it only while it differs clearly from an hour's snooze.
fn later_today(minute: i32) -> Option<i32> {
    let target = ((minute + 180 + 29) / 30 * 30).clamp(MORNING, EVENING);
    (target - minute >= 90).then_some(target)
}

/// The start of a session or appointment, unless it already has its own alert.
pub fn silent_start(data: &Data, alarm: &Alarm) -> Option<DateTime<Utc>> {
    let item = data.items.iter().find(|i| i.id == alarm.item_id)?;
    let plan = item.plans.iter().find(|p| Some(p.id) == alarm.plan_id)?;
    silent_start_for(data, item, plan, alarm)
}

/// Use the caller's indexed sources when building an entire alarm queue.
pub fn silent_start_for(
    data: &Data,
    item: &Item,
    plan: &Plan,
    alarm: &Alarm,
) -> Option<DateTime<Utc>> {
    let start = resolve(data.zone(), alarm.day, plan.start?);
    (!alerts_at(data, item, plan, alarm.day, start)).then_some(start)
}

/// Every choice is later than both now and the alert's current time. The
/// TypeScript copy must match tests/data/snooze.json as well.
pub fn snooze_choices(data: &Data, alarm: &Alarm, now: DateTime<Utc>) -> Vec<SnoozeChoice> {
    let zone = data.zone();
    let local = now.with_timezone(&zone);
    let today = local.date_naive();
    let mut result: Vec<_> = [("10m", 10), ("30m", 30), ("1h", 60)]
        .into_iter()
        .map(|(choice, minutes)| (choice, Some(minutes), now + Duration::minutes(minutes)))
        .collect();
    let mut fixed = |choice, at| result.push((choice, None, at));
    if let Some(start) = silent_start(data, alarm) {
        fixed("at_start", start);
    }
    if let Some(minute) = later_today((local.hour() * 60 + local.minute()) as i32) {
        fixed("later_today", resolve(zone, today, minute));
    }
    if let Some(tomorrow) = today.succ_opt() {
        fixed("tomorrow", resolve(zone, tomorrow, MORNING));
    }
    result.retain(|(_, _, at)| *at > now && at.timestamp_millis() > alarm.at);
    result.sort_by_key(|(_, _, at)| *at);
    result
        .into_iter()
        .map(|(choice, minutes, at)| SnoozeChoice {
            choice,
            minutes,
            at: at.timestamp_millis(),
        })
        .collect()
}
