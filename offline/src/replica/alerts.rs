//! Actions on an alert that was already delivered. A notification can outlive
//! an edit, a sync or another device's choice. Compare it with the working
//! plan first, then save the same command as the editor would.
use super::*;
use chrono::NaiveDate;

const STALE: &str = "stale_alert";

/// What the notification showed. A snooze keeps the ID and moves the time.
#[derive(Deserialize)]
struct Shown {
    id: String,
    at: i64,
    /// The task's deadline at that moment. A monthly completion advances it
    /// while an alert for the task's Day entry stays valid.
    due: Option<NaiveDate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Choice {
    Snooze,
    Dismiss,
    /// The task everywhere, or its current monthly deadline.
    Complete,
    /// Only this occurrence of a work session.
    Finish,
}

#[derive(Deserialize)]
struct Act {
    #[serde(flatten)]
    shown: Shown,
    action: Choice,
    /// Elapsed minutes from now.
    minutes: Option<i64>,
    /// A concrete time the owner picked.
    until: Option<i64>,
}

/// The one-tap action for this kind of alert. An appointment has none. An
/// older monthly deadline still comes first, so its details must be shown.
fn primary(item: &Item, alarm: &time::Alarm) -> Option<&'static str> {
    match alarm.kind.as_str() {
        "session" => Some("finish"),
        "day" => Some("complete"),
        "due" if item.due == Some(alarm.day) => Some("complete"),
        _ => None,
    }
}

impl State {
    /// Each scheduled alert with what its notification can offer.
    pub(super) fn alarm_rows(&self, alarms: Vec<time::Alarm>) -> Vec<Value> {
        let items: BTreeMap<_, _> = self.working.items.iter().map(|i| (i.id, i)).collect();
        alarms
            .into_iter()
            .map(|alarm| {
                let mut row = json!(alarm);
                if let Some(item) = items.get(&alarm.item_id) {
                    row["due"] = json!(item.due);
                    row["primary"] = json!(primary(item, &alarm));
                }
                row
            })
            .collect()
    }

    fn shown(&self, shown: &Shown) -> Result<(time::Alarm, &Item)> {
        time::alarm(&self.working, &shown.id)
            .filter(|a| a.at == shown.at)
            .and_then(|a| {
                let item = self.working.items.iter().find(|i| i.id == a.item_id)?;
                Some((a, item))
            })
            .ok_or_else(|| Error::new(STALE, "This reminder changed. Check it in Planner."))
    }

    /// Everything a native picker needs, without opening the web interface.
    pub(super) fn alert(&self, arg: Value, now: DateTime<Utc>) -> Result<Value> {
        let shown: Shown = parse(arg)?;
        let (alarm, item) = self.shown(&shown)?;
        let next_due = item.due.filter(|_| item.monthly).and_then(|due| {
            let anchor = item.month_anchor.unwrap_or(chrono::Datelike::day(&due));
            time::next_month(due, anchor)
        });
        Ok(json!({
            "zone":self.working.zone().name(),
            "snooze":time::snooze_choices(&self.working, &alarm, now),
            "event":item.event,"finish":alarm.kind == "session",
            "due":item.due,"next_due":next_due,"alarm":alarm,
        }))
    }

    pub(super) fn alert_action(&mut self, arg: Value, now: DateTime<Utc>) -> Result<Value> {
        let (id, input) = Self::identify(&arg)?;
        if let Some(prior) = self.saved(id, &input)? {
            return Ok(prior);
        }
        let act: Act = parse(arg)?;
        let (alarm, item) = self.shown(&act.shown)?;
        let guard = json!({"id":alarm.id,"expected_revision":alarm.revision});
        let step = |name: &str, arguments: Value| {
            json!({
                "guard":[{"id":item.id,"revision":item.revision}],
                "steps":[{"name":name,"arguments":arguments}],
            })
        };
        let (kind, body) = match act.action {
            Choice::Dismiss => ("dismiss_reminder", guard),
            Choice::Snooze => {
                let until = match (act.minutes, act.until) {
                    (Some(n), None) if n > 0 => now
                        .timestamp_millis()
                        .saturating_add(n.saturating_mul(60_000)),
                    (None, Some(until)) if until > now.timestamp_millis() => until,
                    _ => return Err(Error::invalid("Choose a later time for this reminder.")),
                };
                let mut body = guard;
                body["until"] = json!(until);
                ("snooze_reminder", body)
            }
            Choice::Complete => {
                if item.event {
                    return Err(Error::invalid("An appointment has no completion."));
                }
                if item.due != act.shown.due {
                    return Err(Error::new(
                        STALE,
                        "This task's deadline changed. Check it in Planner.",
                    ));
                }
                (
                    "batch",
                    step(
                        "complete_task",
                        json!({"id":item.id,"expected_revision":item.revision}),
                    ),
                )
            }
            Choice::Finish => {
                let plan = item
                    .plans
                    .iter()
                    .find(|p| alarm.kind == "session" && Some(p.id) == alarm.plan_id)
                    .ok_or_else(|| Error::invalid("This reminder has no work session."))?;
                let mut args = json!({"id":plan.id,"expected_revision":plan.revision});
                if plan.repeat.is_some() {
                    args["occurrence"] = json!(alarm.day);
                }
                ("batch", step("finish_session", args))
            }
        };
        let task = item.id;
        let mut result = self.commit(id, input, kind, body.clone(), now)?;
        result["until"] = body["until"].clone();
        if let Some(item) = self.working.items.iter().find(|i| i.id == task)
            && matches!(act.action, Choice::Complete)
            && !item.done
        {
            result["next_due"] = json!(item.due);
        }
        Ok(result)
    }
}

/// Queue the instant alone. A wall-clock time must not move if the calendar
/// zone changes before the next sync.
pub(super) fn concrete(body: &mut Value, data: &Data) -> Result<()> {
    if body["day"].is_null() && body["clock"].is_null() {
        return Ok(());
    }
    if !body["until"].is_null() {
        return Err(Error::invalid(
            "Specify either until, or both day and clock.",
        ));
    }
    let day: NaiveDate = parse(body["day"].take())?;
    let minute = body["clock"]
        .as_str()
        .and_then(time::clock)
        .ok_or_else(|| Error::invalid("Use local time as HH:MM, from 00:00 through 23:59."))?;
    let until = time::resolve(data.zone(), day, minute).timestamp_millis();
    let fields = body.as_object_mut().expect("checked by the caller");
    fields.remove("day");
    fields.remove("clock");
    fields.insert("until".into(), json!(until));
    Ok(())
}

impl Action {
    fn alarm_id(&self) -> Option<&str> {
        matches!(self.action.as_str(), "snooze_reminder" | "dismiss_reminder")
            .then(|| self.body["id"].as_str())?
    }

    /// The server also refuses a snooze that ran out while it was in transit.
    /// Nothing is left to decide.
    pub(super) fn expired(&self, now: DateTime<Utc>) -> bool {
        self.action == "snooze_reminder"
            && self.body["until"]
                .as_i64()
                .is_some_and(|until| until <= now.timestamp_millis())
    }
}

/// An offline phone can snooze the same alert several times. Once an earlier
/// step expires unsent, the next one starts from what the server last had.
pub(super) fn relink(retired: &Action, rest: &mut [Action], server: &Data, now: DateTime<Utc>) {
    let Some(id) = retired.alarm_id().filter(|_| retired.expired(now)) else {
        return;
    };
    let at = |data: &Data| {
        let entry = data.settings.get(OVERRIDES)?.get(id)?;
        Some((entry["at"].clone(), entry.clone()))
    };
    let time = |data: &Data| at(data).map(|(at, _)| at);
    // Another device can have chosen the same time. Then nothing was skipped.
    let skipped = time(&retired.proposed);
    if time(server) == skipped {
        return;
    }
    let Some(next) = rest
        .iter_mut()
        .find(|a| a.alarm_id() == Some(id))
        .filter(|a| time(&a.before) == skipped)
    else {
        return;
    };
    let entries = next
        .before
        .settings
        .entry(OVERRIDES.into())
        .or_insert_with(|| json!({}));
    if let Some(entries) = entries.as_object_mut() {
        match at(&retired.before) {
            Some((_, entry)) => entries.insert(id.to_owned(), entry),
            None => entries.remove(id),
        };
    }
}
