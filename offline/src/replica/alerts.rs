//! Actions on an alert that was already delivered. A notification can outlive
//! an edit, a sync or another device's choice. Compare it with the working
//! plan first, then save the same command as the editor would.
use super::*;
use chrono::NaiveDate;

/// What a notification or card showed.
#[derive(Deserialize)]
pub(super) struct Shown {
    id: String,
    at: i64,
    #[serde(default)]
    basis: Basis,
}

/// The records behind its one-tap completion. An alert with a fixed clock
/// keeps its ID when its session moves, and a deadline when its rule changes.
#[derive(Serialize, Deserialize, Default, PartialEq)]
struct Basis {
    /// Start and minutes of the timed block.
    session: Option<(i32, i32)>,
    /// The current deadline and how completing the task advances it.
    task: Option<(Option<NaiveDate>, bool, Option<u32>)>,
}

impl Basis {
    fn new(item: &Item, alarm: &time::Alarm) -> Self {
        Self {
            session: item
                .plans
                .iter()
                .find(|p| Some(p.id) == alarm.plan_id)
                .and_then(|p| Some((p.start?, p.minutes))),
            task: Some((item.due, item.monthly, item.month_anchor)),
        }
    }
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
    /// Each scheduled alert with what its notification can offer, and those
    /// `active` ones on screen that are still valid at the time they showed.
    pub(super) fn alarm_rows(
        &self,
        from: DateTime<Utc>,
        through: DateTime<Utc>,
        now: DateTime<Utc>,
        active: &[Shown],
    ) -> Vec<Value> {
        let ids: Vec<_> = active.iter().map(|a| a.id.clone()).collect();
        let mut alarms = time::alarms_with_active(&self.working, from, through, &ids);
        for shown in active {
            if !alarms.iter().any(|a| a.id == shown.id && a.at == shown.at)
                && let Ok((alarm, _)) = self.shown(shown, now)
            {
                alarms.retain(|a| a.id != shown.id);
                alarms.push(time::Alarm {
                    at: shown.at,
                    ..alarm
                });
            }
        }
        // The plan can have another alert for the same occurrence at that
        // moment. They count as one. Keep the one already on screen.
        let on_screen = |a: &time::Alarm| active.iter().any(|s| s.id == a.id && s.at == a.at);
        alarms.sort_by_key(|a| (a.at, !on_screen(a)));
        let mut rung = BTreeSet::new();
        alarms.retain(|a| rung.insert((a.at, a.item_id, a.plan_id, a.day)));
        let items: BTreeMap<_, _> = self.working.items.iter().map(|i| (i.id, i)).collect();
        alarms
            .into_iter()
            .map(|alarm| {
                let mut row = json!(alarm);
                if let Some(item) = items.get(&alarm.item_id) {
                    row["primary"] = json!(primary(item, &alarm));
                    row["basis"] = json!(Basis::new(item, &alarm));
                    // An appointment has no completion, which leaves room for
                    // one more quick snooze.
                    if item.event {
                        row["at_start"] = json!(
                            time::silent_start(&self.working, &alarm)
                                .map(|t| t.timestamp_millis())
                                .filter(|t| *t > alarm.at)
                        );
                    }
                }
                row
            })
            .collect()
    }

    /// A delivered alert stands until it is dismissed, moved later or loses
    /// its source. A snooze that rang offline is never sent, so the plan can
    /// return to an earlier time while that notification is still open.
    fn shown(&self, shown: &Shown, now: DateTime<Utc>) -> Result<(time::Alarm, &Item)> {
        time::alarm(&self.working, &shown.id)
            .filter(|a| a.at == shown.at || (a.at < shown.at && shown.at <= now.timestamp_millis()))
            .and_then(|a| {
                let item = self.working.items.iter().find(|i| i.id == a.item_id)?;
                Some((a, item))
            })
            .ok_or_else(time::stale_alert)
    }

    /// Check an edit made from a card before it is saved here. Its queued copy
    /// carries only the work: handling the alert later on another device does
    /// not undo a session that this phone had already finished.
    pub(super) fn require_alert(&self, body: &mut Value, now: DateTime<Utc>) -> Result<()> {
        let Some(shown) = body.as_object_mut().and_then(|b| b.remove("alert")) else {
            return Ok(());
        };
        self.shown(&parse(shown)?, now).map(|_| ())
    }

    /// Everything a native picker needs, without opening the web interface.
    /// Local times come from the engine's zone rules, not the phone's.
    pub(super) fn alert(&self, arg: Value, now: DateTime<Utc>) -> Result<Value> {
        let shown: Shown = parse(arg)?;
        let (alarm, item) = self.shown(&shown, now)?;
        let next_due = item.due.filter(|_| item.monthly).and_then(|due| {
            let anchor = item.month_anchor.unwrap_or(chrono::Datelike::day(&due));
            time::next_month(due, anchor)
        });
        let snooze: Vec<_> = time::snooze_choices(&self.working, &alarm, now)
            .into_iter()
            .map(|choice| {
                let mut row = json!(choice);
                row["local"] = json!(self.local(choice.at));
                row
            })
            .collect();
        let plan = item.plans.iter().find(|p| Some(p.id) == alarm.plan_id);
        let others = item
            .plans
            .iter()
            .any(|p| !p.finished && (Some(p.id) != alarm.plan_id || p.repeat.is_some()));
        Ok(json!({
            "zone":self.working.zone().name(),"today":self.today(now),"snooze":snooze,
            "repeat":plan.is_some_and(|p| p.repeat.is_some()),"others":others,
            "event":item.event,"finish":alarm.kind == "session",
            "due":item.due,"next_due":next_due,
            "basis":Basis::new(item, &alarm),"alarm":alarm,
        }))
    }

    fn local(&self, at: i64) -> Option<String> {
        let at = DateTime::from_timestamp_millis(at)?;
        let local = at.with_timezone(&self.working.zone());
        Some(local.format("%Y-%m-%dT%H:%M").to_string())
    }

    fn today(&self, now: DateTime<Utc>) -> NaiveDate {
        now.with_timezone(&self.working.zone()).date_naive()
    }

    pub(super) fn alert_action(&mut self, arg: Value, now: DateTime<Utc>) -> Result<Value> {
        let (id, input) = Self::identify(&arg)?;
        if let Some(prior) = self.saved(id, &input)? {
            return Ok(prior);
        }
        self.settle(now)?;
        let act: Act = parse(arg)?;
        let (alarm, item) = self.shown(&act.shown, now)?;
        let basis = Basis::new(item, &alarm);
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
                if basis.task != act.shown.basis.task {
                    return Err(time::stale_alert());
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
                if basis.session != act.shown.basis.session {
                    return Err(time::stale_alert());
                }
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
        result["until_local"] = json!(body["until"].as_i64().and_then(|at| self.local(at)));
        result["today"] = json!(self.today(now));
        if let Some(item) = self.working.items.iter().find(|i| i.id == task)
            && matches!(act.action, Choice::Complete)
            && !item.done
        {
            result["next_due"] = json!(item.due);
        }
        self.receipts.get_mut(&id).expect("committed above").result = result.clone();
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

    pub(super) fn keep(&self, data: &mut Data, seq: i64) {
        let until = self.body["until"]
            .as_i64()
            .and_then(DateTime::from_timestamp_millis);
        if let Some(id) = self.alarm_id() {
            // An alert that lost its source since has no time to keep.
            let _ = time::set_override(data, id, until, seq);
        }
    }
}

/// An offline phone can snooze the same alert several times. Once an earlier
/// step expires unsent, the next one starts from what the server last had.
pub(super) fn relink(retired: &Action, rest: &mut [Action], server: &Data) {
    let Some(id) = retired.alarm_id() else {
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
