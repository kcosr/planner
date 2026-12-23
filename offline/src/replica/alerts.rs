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
/// A repeat counted from an early completion can return to the same date.
#[derive(Serialize, Deserialize, Default, PartialEq)]
struct Basis {
    /// Compare the whole title without putting unbounded text in an Android intent.
    title_digest: Option<String>,
    /// Start and minutes of the timed block.
    session: Option<(i32, i32)>,
    /// Whether Complete affects only this Day entry. Changing a repeat
    /// can change the scope of this button without changing the alert ID.
    #[serde(default)]
    routine: bool,
    /// The current deadline, how completing the task advances it and the last
    /// completion in its history.
    task: Option<(Option<NaiveDate>, Option<DueRepeat>, Option<Uuid>)>,
}

impl Basis {
    fn new(item: &Item, alarm: &time::Alarm) -> Self {
        let plan = item.plans.iter().find(|p| Some(p.id) == alarm.plan_id);
        Self {
            title_digest: Some(format!("{:x}", Sha256::digest(item.title.as_bytes()))),
            session: plan.and_then(|p| Some((p.start?, p.minutes))),
            routine: plan.is_some_and(Plan::routine),
            task: Some((
                item.due,
                item.due_repeat,
                item.completions.last().map(|c| c.id),
            )),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Choice {
    Snooze,
    Dismiss,
    /// A routine's Day entry, the task everywhere, or its current deadline.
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

/// The task as complete_task leaves it when the work is done on this date.
fn completed(item: &Item, on: NaiveDate) -> Option<Item> {
    let mut next = item.clone();
    if item.due_repeat.is_none() {
        next.done = true;
    } else if time::recorded(item, on).is_none() {
        time::complete(&mut next, Uuid::nil(), on).ok()?;
    }
    Some(next)
}

/// The one-tap action for this kind of alert. An appointment has none. An
/// older repeating deadline still comes first. If completing it would leave
/// the date of this alert open, its details must be shown.
fn primary(item: &Item, alarm: &time::Alarm, on: NaiveDate, routine: bool) -> Option<&'static str> {
    let finishes = || completed(item, on).is_some_and(|i| i.done || time::settled(&i, alarm.day));
    match alarm.kind.as_str() {
        "session" => Some("finish"),
        "due" if item.due == Some(alarm.day) => Some("complete"),
        "day" if routine || finishes() => Some("complete"),
        _ => None,
    }
}

// Match the fields behind an alarm and its buttons, ignoring changes such as
// checklist steps, stars, tags, notes and device preferences. A sync may
// reorder items or keep only a subset of the local edits.
fn schedule_changed(before: &Data, after: &Data) -> bool {
    if ["zone", "defaults", "due_time", "enabled", OVERRIDES]
        .iter()
        .any(|key| before.settings.get(*key) != after.settings.get(*key))
    {
        return true;
    }
    let scheduled = |i: &&Item| !i.done && (!i.due_alert.is_empty() || !i.plans.is_empty());
    let mut old: std::collections::HashMap<_, _> = before
        .items
        .iter()
        .filter(scheduled)
        .map(|i| (i.id, i))
        .collect();
    for item in after.items.iter().filter(scheduled) {
        let Some(prior) = old.remove(&item.id) else {
            return true;
        };
        if prior.title != item.title
            || prior.event != item.event
            || prior.due != item.due
            || prior.due_alert != item.due_alert
            || prior.due_repeat != item.due_repeat
            || prior.completions != item.completions
            || prior.timing != item.timing
            || !prior.same_schedule(item)
        {
            return true;
        }
    }
    !old.is_empty()
}

impl State {
    pub(super) fn replace_working(&mut self, next: Data) {
        if schedule_changed(&self.working, &next) {
            self.alarm_generation = self.generation;
        }
        self.working = next;
    }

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
        let mut alarms = time::alarms_with_active(&self.working, from, through, &ids, now);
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
        let mut starts = BTreeMap::new();
        alarms
            .into_iter()
            .map(|alarm| {
                let mut row = json!(alarm);
                if let Some(item) = items.get(&alarm.item_id) {
                    // Nobody can answer a notification before it appears.
                    let rings = DateTime::from_timestamp_millis(alarm.at).unwrap_or(now);
                    let on = self.working.today(rings.max(now));
                    let basis = Basis::new(item, &alarm);
                    row["primary"] = json!(primary(item, &alarm, on, basis.routine));
                    if basis.routine {
                        // A snooze can ring on a later date. Keep the notification
                        // through that local day, even across a clock change.
                        let day = self.working.today(rings);
                        row["expires_at"] =
                            json!(time::resolve(self.working.zone(), day, 1440).timestamp_millis());
                    }
                    row["basis"] = json!(basis);
                    // An appointment has no completion, which leaves room for
                    // one more quick snooze.
                    if item.event
                        && let Some(id) = alarm.plan_id
                    {
                        let start = starts.entry((id, alarm.day)).or_insert_with(|| {
                            let plan = item.plans.iter().find(|p| p.id == id)?;
                            time::silent_start_for(&self.working, item, plan, &alarm)
                                .map(|t| t.timestamp_millis())
                        });
                        row["at_start"] = json!(start.filter(|t| *t > alarm.at));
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
        time::displayed_alarm(&self.working, &shown.id, shown.at, now)
            .filter(|(a, _)| {
                a.at == shown.at || (a.at < shown.at && shown.at <= now.timestamp_millis())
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
        let basis = Basis::new(item, &alarm);
        let next_due = if basis.routine {
            None
        } else {
            completed(item, self.working.today(now))
                .filter(|next| !next.done)
                .and_then(|next| next.due)
        };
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
            "zone":self.working.zone().name(),"today":self.working.today(now),"snooze":snooze,
            "repeat":plan.is_some_and(|p| p.repeat.is_some()),"others":others,
            "event":item.event,"finish":alarm.kind == "session",
            "due":item.due,"next_due":next_due,
            "basis":basis,"alarm":alarm,
        }))
    }

    fn local(&self, at: i64) -> Option<String> {
        let at = DateTime::from_timestamp_millis(at)?;
        let local = at.with_timezone(&self.working.zone());
        Some(local.format("%Y-%m-%dT%H:%M").to_string())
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
        let finish = |name: &str| -> Result<_> {
            let plan = item
                .plans
                .iter()
                .find(|p| Some(p.id) == alarm.plan_id)
                .ok_or_else(time::stale_alert)?;
            let mut args = json!({"id":plan.id,"expected_revision":plan.revision});
            if plan.repeat.is_some() {
                args["occurrence"] = json!(alarm.day);
            }
            Ok(("batch", step(name, args)))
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
            Choice::Complete if item.event => {
                return Err(Error::invalid("An appointment has no completion."));
            }
            Choice::Complete if basis != act.shown.basis => return Err(time::stale_alert()),
            Choice::Complete if basis.routine => finish("finish_day_entry")?,
            Choice::Complete => {
                let mut args = json!({"id":item.id,"expected_revision":item.revision});
                if item.due_repeat.is_some() {
                    // The deadline shown in its details. The alert can be for
                    // a planned day or a later occurrence.
                    args["occurrence"] = json!(item.due);
                }
                ("batch", step("complete_task", args))
            }
            Choice::Finish => {
                if alarm.kind != "session" {
                    return Err(Error::invalid("This reminder has no work session."));
                }
                if basis.session != act.shown.basis.session
                    || basis.title_digest != act.shown.basis.title_digest
                {
                    return Err(time::stale_alert());
                }
                finish("finish_session")?
            }
        };
        let task = item.id;
        let mut result = self.commit(id, input, kind, body.clone(), now)?;
        result["until"] = body["until"].clone();
        result["until_local"] = json!(body["until"].as_i64().and_then(|at| self.local(at)));
        result["today"] = json!(self.working.today(now));
        if let Some(item) = self.working.items.iter().find(|i| i.id == task)
            && matches!(act.action, Choice::Complete)
            && !basis.routine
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

    /// A split, including a pre-upgrade drag, can change the plan ID for one date.
    /// Move the whole chain of local choices to its current reminder ID.
    pub(super) fn rekey_routine(&mut self, previous: &Data, next: &Data) {
        let Some(id) = self.alarm_id() else { return };
        let Some(new) = time::rekey_routine(id, previous, next) else {
            return;
        };
        let old = id.to_owned();
        for data in [&mut self.before, &mut self.proposed] {
            if let Some(map) = data
                .settings
                .get_mut(OVERRIDES)
                .and_then(Value::as_object_mut)
                && let Some(entry) = map.remove(&old)
            {
                map.insert(new.clone(), entry);
            }
        }
        self.body["id"] = json!(new);
    }

    /// The server also refuses a snooze that ran out while it was in transit.
    /// Nothing is left to decide.
    pub(super) fn expired(&self, now: DateTime<Utc>) -> bool {
        self.action == "snooze_reminder"
            && self.body["until"]
                .as_i64()
                .is_some_and(|until| until <= now.timestamp_millis())
    }

    /// A server snooze can keep a very old trigger actionable. Use its
    /// effective time rather than the original time encoded in its ID.
    pub(super) fn obsolete_dismissal(&self, data: &Data, now: DateTime<Utc>) -> bool {
        self.action == "dismiss_reminder"
            && self
                .alarm_id()
                .and_then(|id| time::alarm(data, id))
                .is_some_and(|alarm| alarm.at < time::override_cutoff(now))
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

/// Retire an intermediate snooze only when the next choice for this same
/// trigger was made from the exact time it produced. Repeating this step
/// leaves the last snooze or dismissal based on the original trigger.
pub(super) fn relink(retired: &Action, rest: &mut [Action], server: &Data) -> bool {
    let (Some(id), Some(skipped)) = (retired.alarm_id(), retired.body["until"].as_i64()) else {
        return false;
    };
    let time = |data: &Data| data.settings.get(OVERRIDES)?.get(id)?["at"].as_i64();
    // Another device can have chosen the same time. Then nothing was skipped.
    if time(server) == Some(skipped) {
        return false;
    }
    let Some(next) = rest
        .iter_mut()
        .find(|a| a.alarm_id() == Some(id))
        .filter(|a| a.conflict.is_none() && time(&a.before) == Some(skipped))
    else {
        return false;
    };
    let Some(entries) = next
        .before
        .settings
        .get_mut(OVERRIDES)
        .and_then(Value::as_object_mut)
    else {
        return false;
    };
    match retired
        .before
        .settings
        .get(OVERRIDES)
        .and_then(|v| v.get(id))
    {
        Some(entry) => entries.insert(id.to_owned(), entry.clone()),
        None => entries.remove(id),
    };
    true
}
