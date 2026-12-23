use super::{clock, due_dates, occurrences, occurs, resolve, settled};
use crate::model::{Data, Error, Item, Plan, Result};
use chrono::{DateTime, Days, Duration, NaiveDate, Utc};
use chrono_tz::Tz;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize, JsonSchema, PartialEq, Eq)]
pub struct Alarm {
    /// Stable per source, occurrence and original trigger. A snooze keeps this ID.
    pub id: String,
    /// UTC milliseconds since Unix epoch. Reflects any snooze.
    pub at: i64,
    pub title: String,
    pub body: String,
    pub item_id: Uuid,
    pub plan_id: Option<Uuid>,
    /// Date of the event, deadline, session or Day list entry in Planner's zone.
    pub day: NaiveDate,
    /// due, day, session or event
    pub kind: String,
    /// Elapsed minutes before start. Absent for fixed local clocks.
    pub lead: Option<i32>,
    /// Latest revision of the owning item or this trigger’s snooze.
    pub revision: i64,
}

impl Alarm {
    /// A new local day retires an old routine card. An explicit snooze can
    /// move its delivery onto a later day, including on an offline phone.
    fn routine_expired(&self, item: &Item, at: i64, start_of_today: i64) -> bool {
        at < start_of_today
            && self
                .plan_id
                .is_some_and(|id| item.plans.iter().any(|p| p.id == id && p.routine()))
    }
}

pub fn due_minute(data: &Data) -> i32 {
    data.settings
        .get("due_time")
        .and_then(Value::as_str)
        .and_then(clock)
        .unwrap_or(540)
}

/// Elapsed lead times and fixed civil clocks behave differently across DST.
#[derive(Clone, Copy, Debug, Ord, PartialOrd, Eq, PartialEq)]
enum Trigger {
    Lead(i32),
    Clock(i32),
}

fn triggers(plan: &Plan, item: &Item, defaults: &str) -> Vec<Trigger> {
    if plan.start.is_none() {
        return clock(&plan.alert).map(Trigger::Clock).into_iter().collect();
    }
    let value = [plan.alert.as_str(), item.timing.as_str(), defaults]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or_default();
    let mut out: Vec<_> = value
        .split(',')
        .filter_map(|s| s.parse().ok())
        .map(Trigger::Lead)
        .collect();
    if let Some(at) = plan.carry.as_deref().and_then(clock) {
        out.push(Trigger::Clock(at));
    }
    out.sort_unstable();
    out.dedup();
    out
}

/// Whether this occurrence still alerts at a given time. A fixed clock can
/// coincide with a start. Each alert may be snoozed or dismissed by itself.
pub(super) fn alerts_at(
    data: &Data,
    item: &Item,
    plan: &Plan,
    day: NaiveDate,
    at: DateTime<Utc>,
) -> bool {
    triggers(plan, item, data.defaults())
        .into_iter()
        .filter_map(|trigger| {
            let original = trigger.instant(data.zone(), day, plan.start)?;
            let id = build(item, Some(plan), day, original.timestamp_millis(), trigger).id;
            lookup(data, &id, AlarmKey::parse(&id)?, item)
        })
        .any(|a| a.at == at.timestamp_millis())
}

/// Nominal wall minutes from midnight for human-readable timing rules. Use
/// alarms() for the actual UTC trigger around clock changes.
pub fn reminder_times(plan: &Plan, item: &Item, defaults: &str) -> Vec<i32> {
    let mut times: Vec<_> = triggers(plan, item, defaults)
        .into_iter()
        .map(|t| match t {
            Trigger::Clock(m) => m,
            Trigger::Lead(n) => plan.start.unwrap_or_default() - n,
        })
        .collect();
    times.sort_unstable();
    times.dedup();
    times
}

fn due_trigger(data: &Data, item: &Item) -> Option<Trigger> {
    match item.due_alert.as_str() {
        "on" => Some(Trigger::Clock(due_minute(data))),
        "before" => Some(Trigger::Clock(due_minute(data) - 1440)),
        _ => None,
    }
}

// A Day list entry asks for the task itself. Booked time keeps its reminder
// after an early completion because each session is finished separately.
fn quiet(item: &Item, plan: &Plan, day: NaiveDate) -> bool {
    plan.start.is_none() && settled(item, day)
}

impl Trigger {
    fn instant(self, zone: Tz, day: NaiveDate, start: Option<i32>) -> Option<DateTime<Utc>> {
        match self {
            Self::Lead(n) => {
                resolve(zone, day, start?).checked_sub_signed(Duration::minutes(n.into()))
            }
            Self::Clock(m) => Some(resolve(zone, day, m)),
        }
    }

    // Invert each lead separately so even a long lead never causes expansion
    // of every intervening day. Allow for zone offsets and skipped civil dates.
    fn days(self, from: DateTime<Utc>, through: DateTime<Utc>) -> (NaiveDate, NaiveDate) {
        let n = match self {
            Self::Lead(n) => n,
            Self::Clock(m) => -m,
        };
        let near = |date: DateTime<Utc>| {
            date.checked_add_signed(Duration::minutes(n.into())).map_or(
                if n < 0 {
                    NaiveDate::MIN
                } else {
                    NaiveDate::MAX
                },
                |t| t.date_naive(),
            )
        };
        (
            near(from)
                .checked_sub_days(Days::new(2))
                .unwrap_or(NaiveDate::MIN),
            near(through)
                .checked_add_days(Days::new(2))
                .unwrap_or(NaiveDate::MAX),
        )
    }
}

fn build(item: &Item, plan: Option<&Plan>, day: NaiveDate, at: i64, trigger: Trigger) -> Alarm {
    let kind = match plan {
        None => "due",
        Some(p) if p.start.is_none() => "day",
        Some(_) if item.event => "event",
        _ => "session",
    };
    let body = match plan {
        Some(Plan { start: Some(t), .. }) => format!(
            "{} · {day} at {:02}:{:02}",
            if item.event {
                "Appointment"
            } else {
                "Work session"
            },
            t / 60,
            t % 60
        ),
        Some(_) => format!("Day list · {day}"),
        None => format!("Due {day}"),
    };
    let id = format!(
        "{}:{}:{day}:{at}",
        item.id,
        plan.map(|p| p.id.to_string()).unwrap_or_default()
    );
    Alarm {
        id,
        at,
        title: item.title.clone(),
        body,
        item_id: item.id,
        plan_id: plan.map(|p| p.id),
        day,
        kind: kind.into(),
        lead: match trigger {
            Trigger::Lead(n) => Some(n),
            Trigger::Clock(_) => None,
        },
        revision: item.revision,
    }
}

const OVERRIDES: &str = "reminder_overrides";

struct AlarmKey {
    item_id: Uuid,
    plan_id: Option<Uuid>,
    day: NaiveDate,
    instant: i64,
}

impl AlarmKey {
    fn parse(id: &str) -> Option<Self> {
        let mut parts = id.split(':');
        let item_id = Uuid::parse_str(parts.next()?).ok()?;
        let placement = parts.next()?;
        let plan_id = if placement.is_empty() {
            None
        } else {
            Some(Uuid::parse_str(placement).ok()?)
        };
        let day = parts.next()?.parse().ok()?;
        let instant = parts.next()?.parse().ok()?;
        parts.next().is_none().then_some(Self {
            item_id,
            plan_id,
            day,
            instant,
        })
    }

    // Check the original trigger, even if the caller dismissed or snoozed it.
    fn source<'a>(&self, data: &Data, item: &'a Item) -> Option<(Option<&'a Plan>, Trigger)> {
        if item.done {
            return None;
        }
        let (plan, times) = if let Some(plan_id) = self.plan_id {
            let p = item
                .plans
                .iter()
                .find(|p| p.id == plan_id && !p.finished && occurs(p, self.day))?;
            if quiet(item, p, self.day) {
                return None;
            }
            (Some(p), triggers(p, item, data.defaults()))
        } else {
            if due_dates(item, self.day, self.day).is_empty() {
                return None;
            }
            (None, vec![due_trigger(data, item)?])
        };
        let zone = data.zone();
        let trigger = times.into_iter().find(|t| {
            t.instant(zone, self.day, plan.and_then(|p| p.start))
                .is_some_and(|t| t.timestamp_millis() == self.instant)
        })?;
        Some((plan, trigger))
    }

    // Reordering one date of a routine gives it a separate plan ID. A
    // snooze or dismissal follows this switch, including in reverse on Undo.
    // Never transfer it to an existing entry moved in from a different day.
    fn rekey_routine(
        &self,
        previous: &Data,
        old: &Item,
        data: &Data,
        new: &Item,
    ) -> Option<String> {
        let (Some(from), trigger) = self.source(previous, old)? else {
            return None;
        };
        let to = new.plans.iter().find(|p| p.on_day_list(self.day))?;
        if !from.routine()
            || !to.routine()
            || from.routine == to.routine
            || from.id == to.id
            || from.routine && new.plans.iter().any(|p| p.id == from.id)
            || to.routine && old.plans.iter().any(|p| p.id == to.id)
        {
            return None;
        }
        let moved = Self {
            plan_id: Some(to.id),
            ..*self
        };
        // Both the local clock and the original instant must still match.
        (moved.source(data, new)?.1 == trigger)
            .then(|| build(new, Some(to), self.day, self.instant, trigger).id)
    }
}

/// Match a pending offline reminder action to a reordered Day occurrence.
pub fn rekey_routine(id: &str, previous: &Data, next: &Data) -> Option<String> {
    let key = AlarmKey::parse(id)?;
    let old = previous.items.iter().find(|i| i.id == key.item_id)?;
    let new = next.items.iter().find(|i| i.id == key.item_id)?;
    key.rekey_routine(previous, old, next, new)
}

/// Reconstruct a trigger directly from the current records. Stale IDs for
/// moved or deleted occurrences never revive reminders by themselves.
pub fn alarm(data: &Data, id: &str) -> Option<Alarm> {
    alarm_with_item(data, id).map(|(alarm, _)| alarm)
}

fn alarm_with_item<'a>(data: &'a Data, id: &str) -> Option<(Alarm, &'a Item)> {
    let key = AlarmKey::parse(id)?;
    let item = data.items.iter().find(|i| i.id == key.item_id)?;
    Some((lookup(data, id, key, item)?, item))
}

/// A newly requested snooze cannot revive a retired routine clock. Replaying
/// a choice already made offline uses the original command without this check.
pub(crate) fn check_new_snooze(data: &Data, id: &str, now: DateTime<Utc>) -> Result<()> {
    if let Some((alarm, item)) = alarm_with_item(data, id)
        && alarm.routine_expired(
            item,
            alarm.at,
            resolve(data.zone(), data.today(now), 0).timestamp_millis(),
        )
    {
        return Err(stale_alert());
    }
    Ok(())
}

/// Apply the same cutoff to a button still on screen when the day changes.
/// A locally delivered snooze can have a later time than the stored reminder.
pub(crate) fn displayed_alarm<'a>(
    data: &'a Data,
    id: &str,
    at: i64,
    now: DateTime<Utc>,
) -> Option<(Alarm, &'a Item)> {
    let (alert, item) = alarm_with_item(data, id)?;
    let today = resolve(data.zone(), data.today(now), 0);
    (!alert.routine_expired(item, at, today.timestamp_millis())).then_some((alert, item))
}

fn lookup(data: &Data, id: &str, key: AlarmKey, item: &Item) -> Option<Alarm> {
    let (plan, trigger) = key.source(data, item)?;
    let mut alarm = build(item, plan, key.day, key.instant, trigger);
    if alarm.id != id {
        return None;
    }
    if let Some(value) = data.settings.get(OVERRIDES).and_then(|v| v.get(id)) {
        alarm.at = value.get("at")?.as_i64()?;
        alarm.revision = alarm.revision.max(value.get("revision")?.as_i64()?);
    }
    Some(alarm)
}

/// A dismissed or moved alert keeps its ID and leaves its work unchanged, so
/// anything that acts on one compares what was on screen.
pub fn stale_alert() -> Error {
    Error::new("stale_alert", "This reminder changed. Check it in Planner.")
}

/// Move a phone's exceptions with newly imported items. Dismissals and
/// snoozes refer to a civil occurrence and a particular timing rule, not just
/// an instant. Rebuild keys in the receiving plan's zone, including DST gaps.
pub fn imported_overrides(
    source: &Data,
    destination: &Data,
    imported: &[Item],
    ids: &HashMap<Uuid, Uuid>,
) -> Map<String, Value> {
    let Some(entries) = source.settings.get(OVERRIDES).and_then(Value::as_object) else {
        return Map::new();
    };
    let originals: HashMap<_, _> = source.items.iter().map(|i| (i.id, i)).collect();
    let copies: HashMap<_, _> = imported.iter().map(|i| (i.id, i)).collect();
    entries
        .iter()
        .filter_map(|(id, value)| {
            let key = AlarmKey::parse(id)?;
            let (_, original) = key.source(source, originals.get(&key.item_id)?)?;
            let item = copies.get(ids.get(&key.item_id)?)?;
            let (plan, trigger) = if let Some(id) = key.plan_id {
                let mapped = ids.get(&id)?;
                let plan = item.plans.iter().find(|p| p.id == *mapped)?;
                if !triggers(plan, item, destination.defaults()).contains(&original) {
                    return None;
                }
                (Some(plan), original)
            } else {
                (None, due_trigger(destination, item)?)
            };
            let at = trigger
                .instant(destination.zone(), key.day, plan.and_then(|p| p.start))?
                .timestamp_millis();
            if value["at"].as_i64().is_some_and(|ms| ms <= at) {
                return None;
            }
            let new_id = build(item, plan, key.day, at, trigger).id;
            let mut record = json!({"at":value["at"],"revision":value["revision"]});
            // A dismissal expires relative to the snoozed time, even when
            // the original trigger was more than 30 days before import.
            if value["at"].is_null()
                && let Some(ms) = value["dismissed_snooze"].as_i64()
                && ms > at
            {
                record["dismissed_snooze"] = json!(ms);
            }
            Some((new_id, record))
        })
        .collect()
}

/// None dismisses one trigger. A snooze may cross calendar dates without
/// shifting the session, its recurrence, other alerts or the deadline.
pub fn set_override(
    data: &mut Data,
    id: &str,
    until: Option<DateTime<Utc>>,
    revision: i64,
) -> Result<()> {
    let current = alarm(data, id)
        .ok_or_else(|| Error::new("not_found", "That alert is no longer scheduled."))?;
    let at = until.map(|t| t.timestamp_millis());
    if at.is_some_and(|ms| ms <= current.at) {
        return Err(Error::invalid(
            "Choose a snooze time later than the current reminder.",
        ));
    }
    let records = data
        .settings
        .entry(OVERRIDES.into())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| Error::invalid("Invalid reminder overrides."))?;
    let mut value = json!({"at":at,"revision":revision});
    // A snooze can be weeks after the original trigger. Retain a dismissal
    // of that snooze for the same period as any other delivered alert.
    if at.is_none() && AlarmKey::parse(id).is_some_and(|key| key.instant != current.at) {
        value["dismissed_snooze"] = json!(current.at);
    }
    records.insert(id.to_owned(), value);
    Ok(())
}

pub fn override_cutoff(now: DateTime<Utc>) -> i64 {
    now.timestamp_millis() - Duration::days(30).num_milliseconds()
}

/// Keep exceptions for 30 days after their effective trigger. Immediately
/// remove orphaned exceptions, including ones for future occurrences. Return
/// only the unexpired orphans for the owning client's last Undo receipt.
pub fn prune_overrides(data: &mut Data, now: DateTime<Utc>) -> Map<String, Value> {
    prune(None, data, now)
}

/// Completing an after-completion deadline early can leave its next occurrence
/// at exactly the same instant. The old exception still belongs to the work
/// just settled. Retire it with the other orphans so Undo can restore it.
pub fn prune_overrides_after(
    previous: &Data,
    data: &mut Data,
    now: DateTime<Utc>,
) -> Map<String, Value> {
    prune(Some(previous), data, now)
}

fn prune(previous: Option<&Data>, data: &mut Data, now: DateTime<Utc>) -> Map<String, Value> {
    // Temporarily detach the map to evaluate the plan independently of the
    // overrides. Index sources once rather than searching all tasks per entry.
    let Some(Value::Object(mut records)) = data.settings.remove(OVERRIDES) else {
        return Map::new();
    };
    let mut removed = Map::new();
    let mut moved = Map::new();
    let cutoff = override_cutoff(now);
    let items: HashMap<_, _> = data.items.iter().map(|i| (i.id, i)).collect();
    let prior = previous.map(|d| d.items.iter().map(|i| (i.id, i)).collect::<HashMap<_, _>>());
    records.retain(|id, value| {
        let Some(key) = AlarmKey::parse(id) else {
            return false;
        };
        let effective = value
            .get("at")
            .and_then(Value::as_i64)
            .or_else(|| value.get("dismissed_snooze").and_then(Value::as_i64))
            .unwrap_or(key.instant);
        if effective < cutoff {
            return false;
        }
        let current = items.get(&key.item_id);
        let newly_settled = key.plan_id.is_none()
            && current
                .and_then(|i| i.completions.last())
                .is_some_and(|last| {
                    last.due == key.day
                        && last.next_due == key.day
                        && prior
                            .as_ref()
                            .and_then(|items| items.get(&key.item_id))
                            .is_some_and(|old| !old.completions.iter().any(|c| c.id == last.id))
                });
        if newly_settled || current.and_then(|i| key.source(data, i)).is_none() {
            if let Some(previous) = previous
                && let Some(old) = prior.as_ref().and_then(|items| items.get(&key.item_id))
                && let Some(current) = current
                && let Some(new_id) = key.rekey_routine(previous, old, data, current)
            {
                moved.insert(new_id, value.take());
            } else {
                removed.insert(id.clone(), value.take());
            }
            return false;
        }
        true
    });
    // Prefer the live action even if Undo also supplied the old override.
    records.extend(moved);
    if !records.is_empty() {
        data.settings
            .insert(OVERRIDES.into(), Value::Object(records));
    }
    removed
}

/// Called after applying the inverse edit and before normal write pruning.
/// Never replace a newer action performed on another device.
pub fn restore_overrides(data: &mut Data, removed: Map<String, Value>) {
    if removed.is_empty() {
        return;
    }
    if let Value::Object(current) = data
        .settings
        .entry(OVERRIDES.into())
        .or_insert_with(|| json!({}))
    {
        for (id, value) in removed {
            current.entry(id).or_insert(value);
        }
    }
}

/// Expand the agenda of alerts independently of the global delivery switch.
/// Disabled devices still need to review their schedules. Never post when
/// data.enabled() is false. Both endpoints are inclusive.
pub fn alarms(data: &Data, from: DateTime<Utc>, through: DateTime<Utc>) -> Vec<Alarm> {
    // A historical query covers the full range, including earlier routines.
    alarms_with_active(data, from, through, &[], from)
}

/// Revalidate any cards still open before the start of the delivery window.
/// Never widen recurrence expansion or redeliver other past occurrences.
pub fn alarms_with_active(
    data: &Data,
    from: DateTime<Utc>,
    through: DateTime<Utc>,
    active: &[String],
    now: DateTime<Utc>,
) -> Vec<Alarm> {
    if through < from {
        return vec![];
    }
    let zone = data.zone();
    // The grace window can start on the previous date. Today's routines
    // start fresh even if the client last refreshed before midnight.
    let today = resolve(zone, data.today(now), 0);
    let overrides = data.settings.get(OVERRIDES).and_then(Value::as_object);
    // Collapse a retained clock and a relative reminder if they fire at the
    // same instant on one occurrence. Keep simultaneous commitments separate.
    let mut result = BTreeMap::new();
    let mut emit = |alert: Alarm| {
        result
            .entry((alert.at, alert.item_id, alert.plan_id, alert.day))
            .or_insert(alert);
    };
    for item in data.items.iter().filter(|i| !i.done) {
        let mut expand = |plan: Option<&Plan>, trigger: Trigger| {
            let (first, last) = trigger.days(from, through);
            let dates = match plan {
                Some(p) => occurrences(p, first, last),
                None => due_dates(item, first, last),
            };
            for day in dates {
                let Some(instant) = trigger.instant(zone, day, plan.and_then(|p| p.start)) else {
                    continue;
                };
                if instant < from
                    || instant > through
                    || plan.is_some_and(|p| p.routine() && instant < today || quiet(item, p, day))
                {
                    continue;
                }
                let alert = build(item, plan, day, instant.timestamp_millis(), trigger);
                if !overrides.is_some_and(|v| v.contains_key(&alert.id)) {
                    emit(alert);
                }
            }
        };
        if let Some(due) = due_trigger(data, item) {
            expand(None, due);
        }
        for p in item.plans.iter().filter(|p| !p.finished) {
            for trigger in triggers(p, item, data.defaults()) {
                expand(Some(p), trigger);
            }
        }
    }
    if overrides.is_none() && active.is_empty() {
        return result.into_values().collect();
    }
    let items: HashMap<_, _> = data.items.iter().map(|i| (i.id, i)).collect();
    let indexed = |id: &str| {
        let key = AlarmKey::parse(id)?;
        let item = items.get(&key.item_id)?;
        lookup(data, id, key, item)
            .filter(|a| !a.routine_expired(item, a.at, today.timestamp_millis()))
    };
    // A snoozed trigger may originally have been outside this query window.
    if let Some(overrides) = overrides {
        for (id, value) in overrides {
            if let Some(at) = value
                .get("at")
                .and_then(Value::as_i64)
                .and_then(DateTime::from_timestamp_millis)
                && (from..=through).contains(&at)
                && let Some(alert) = indexed(id)
            {
                emit(alert);
            }
        }
    }
    for id in active {
        if let Some(alert) = indexed(id)
            && alert.at < from.timestamp_millis()
        {
            emit(alert);
        }
    }
    result.into_values().collect()
}
