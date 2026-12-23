use super::*;
use chrono::{DateTime, Utc};
use schedule::Target;

#[derive(Deserialize, JsonSchema, Copy, Clone)]
#[serde(rename_all = "snake_case")]
pub(super) enum Source {
    /// A task's deadline, with when_due.
    Deadline,
    /// The task or appointment's default timing, with minutes_before or off.
    Item,
    /// Day entry with a local clock, or timed plan with minutes_before or off. For a series, specify occurrence and scope.
    Plan,
    /// A fixed clock reminder carried into a session from a Day list.
    CarriedClock,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(super) enum DueTiming {
    OnDate,
    DayBefore,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Reminder {
    /// Source ID. Use a task/event ID for deadline or item. Use a plan ID otherwise.
    id: Uuid,
    expected_revision: i64,
    source: Source,
    /// Required when the selected plan repeats.
    occurrence: Option<NaiveDate>,
    /// Optional new UUID for an exception or future split of a repeating plan.
    exception_id: Option<Uuid>,
    /// Required when the selected plan repeats.
    scope: Option<Scope>,
    /// At the owner's preferred deadline reminder time.
    when_due: Option<DueTiming>,
    /// Local HH:MM for an untimed entry or retained clock.
    clock: Option<String>,
    /// Nonempty list of lead times. Use [0] for at start or [15,0] for both.
    #[schemars(length(min = 1))]
    minutes_before: Option<Vec<u32>>,
    /// True to mute inherited timed notifications.
    #[serde(default)]
    off: bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ClearReminder {
    id: Uuid,
    expected_revision: i64,
    source: Source,
    /// Required when the selected plan repeats.
    occurrence: Option<NaiveDate>,
    /// Optional new UUID for an exception or future split of a repeating plan.
    exception_id: Option<Uuid>,
    /// Required when the selected plan repeats.
    scope: Option<Scope>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Dismiss {
    /// Stable ID of the generated alarm.
    id: String,
    /// Current reminder revision.
    expected_revision: i64,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Snooze {
    /// Stable ID of the generated alarm.
    id: String,
    expected_revision: i64,
    /// Future time, UTC milliseconds since the Unix epoch. Must exceed this alarm's current trigger. Use either until or day with clock.
    until: Option<i64>,
    /// Local date in Planner's calendar zone. Requires clock.
    day: Option<NaiveDate>,
    /// Local HH:MM on that day. A clock skipped or repeated by a time change resolves like a session start.
    clock: Option<String>,
}

impl Snooze {
    fn until(&self, data: &Data) -> Result<DateTime<Utc>> {
        match (self.until, self.day, &self.clock) {
            (Some(ms), None, None) => DateTime::from_timestamp_millis(ms)
                .ok_or_else(|| Error::invalid("Choose a future snooze time.")),
            (None, Some(day), Some(clock)) => {
                Ok(time::resolve(data.zone(), day, parse_clock(clock)?))
            }
            _ => Err(Error::invalid(
                "Specify either until, or both day and clock.",
            )),
        }
    }
}

enum Timing {
    Due(DueTiming),
    Clock(String),
    Leads(String),
    Clear,
}

fn timed(t: Timing) -> Result<String> {
    match t {
        Timing::Leads(value) => Ok(value),
        Timing::Clear => Ok(String::new()),
        _ => Err(Error::invalid(
            "Use minutes_before or off for timed alerts.",
        )),
    }
}

fn fixed(t: Timing) -> Result<Option<String>> {
    match t {
        Timing::Clock(value) => Ok(Some(value)),
        Timing::Clear => Ok(None),
        _ => Err(Error::invalid("Choose a local clock time as HH:MM.")),
    }
}

fn set(a: ClearReminder, timing: Timing, data: &mut Data, ctx: &Context) -> Result<Change> {
    match a.source {
        Source::Deadline | Source::Item => {
            if a.occurrence.is_some() || a.scope.is_some() || a.exception_id.is_some() {
                return Err(Error::invalid("Choose a plan to target an occurrence."));
            }
            tasks::edit(data, ctx, a.id, a.expected_revision, None, |i| {
                if matches!(a.source, Source::Deadline) {
                    if i.due.is_none() {
                        return Err(Error::invalid(
                            "Set a task deadline before adding a due reminder.",
                        ));
                    }
                    i.due_alert = match timing {
                        Timing::Due(DueTiming::OnDate) => "on",
                        Timing::Due(DueTiming::DayBefore) => "before",
                        Timing::Clear => "",
                        _ => {
                            return Err(Error::invalid("Choose when_due for a deadline reminder."));
                        }
                    }
                    .into();
                } else {
                    i.timing = timed(timing)?;
                }
                Ok(())
            })
        }
        Source::Plan | Source::CarriedClock => {
            let target = Target::get(
                data,
                a.id,
                a.expected_revision,
                a.occurrence,
                a.scope,
                a.exception_id,
            )?;
            let mut p = target.current();
            if matches!(a.source, Source::CarriedClock) {
                if p.start.is_none() {
                    return Err(Error::invalid("Choose source plan for a Day list entry."));
                }
                p.carry = fixed(timing)?;
            } else if p.start.is_none() {
                p.alert = fixed(timing)?.unwrap_or_default();
            } else {
                p.alert = timed(timing)?;
            }
            target.update(data, ctx, p)
        }
    }
}

pub(super) fn set_reminder(a: Reminder, data: &mut Data, ctx: &Context) -> Result<Change> {
    let timing = match (a.when_due, a.clock, a.minutes_before, a.off) {
        (Some(t), None, None, false) => Timing::Due(t),
        (None, Some(t), None, false) => {
            parse_clock(&t)?;
            Timing::Clock(t)
        }
        (None, None, Some(mut leads), false) if !leads.is_empty() => {
            leads.sort_unstable_by(|a, b| b.cmp(a));
            leads.dedup();
            Timing::Leads(
                leads
                    .iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>()
                    .join(","),
            )
        }
        (None, None, None, true) => Timing::Leads("off".into()),
        _ => {
            return Err(Error::invalid(
                "Specify exactly one of when_due, clock, minutes_before or off.",
            ));
        }
    };
    set(
        ClearReminder {
            id: a.id,
            expected_revision: a.expected_revision,
            source: a.source,
            occurrence: a.occurrence,
            exception_id: a.exception_id,
            scope: a.scope,
        },
        timing,
        data,
        ctx,
    )
}

pub(super) fn delete_reminder(a: ClearReminder, data: &mut Data, ctx: &Context) -> Result<Change> {
    set(a, Timing::Clear, data, ctx)
}

fn override_trigger(
    data: &mut Data,
    id: &str,
    revision: i64,
    until: Option<DateTime<Utc>>,
    ctx: &Context,
) -> Result<Change> {
    let alarm = time::alarm(data, id).ok_or_else(not_found)?;
    check_revision(alarm.revision, revision)?;
    if until.is_none() && alarm.at < time::override_cutoff(ctx.now) {
        return Err(time::stale_alert());
    }
    time::set_override(data, id, until, ctx.seq + 1)?;
    let item = &data.items[item_index(data, alarm.item_id)?];
    let mut change = Change::item(item, item.revision);
    change.alarm_revision = Some(ctx.seq + 1);
    change.day = Some(alarm.day);
    change.plan_id = alarm.plan_id;
    change.alarm_id = Some(alarm.id);
    change.snoozed_until = until.map(|d| d.timestamp_millis());
    Ok(change)
}

pub(super) fn dismiss_reminder(a: Dismiss, data: &mut Data, ctx: &Context) -> Result<Change> {
    override_trigger(data, &a.id, a.expected_revision, None, ctx)
}
pub(super) fn snooze_reminder(a: Snooze, data: &mut Data, ctx: &Context) -> Result<Change> {
    let until = a.until(data)?;
    if until <= ctx.now {
        return Err(Error::invalid("Choose a future snooze time."));
    }
    override_trigger(data, &a.id, a.expected_revision, Some(until), ctx)
}
