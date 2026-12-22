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
    /// The current deadline, how completing the task advances it and the last
    /// completion in its history.
    task: Option<(Option<NaiveDate>, Option<DueRepeat>, Option<Uuid>)>,
}

impl Basis {
    fn new(item: &Item, alarm: &time::Alarm) -> Self {
        Self {
            title_digest: Some(format!("{:x}", Sha256::digest(item.title.as_bytes()))),
            session: item
                .plans
                .iter()
                .find(|p| Some(p.id) == alarm.plan_id)
                .and_then(|p| Some((p.start?, p.minutes))),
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
    /// The task everywhere, or the current occurrence of its deadline.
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
fn primary(item: &Item, alarm: &time::Alarm, on: NaiveDate) -> Option<&'static str> {
    let finishes = || completed(item, on).is_some_and(|i| i.done || time::settled(&i, alarm.day));
    match alarm.kind.as_str() {
        "session" => Some("finish"),
        "due" if item.due == Some(alarm.day) => Some("complete"),
        "day" if finishes() => Some("complete"),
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
            || prior.plans != item.plans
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
        let mut starts = BTreeMap::new();
        alarms
            .into_iter()
            .map(|alarm| {
                let mut row = json!(alarm);
                if let Some(item) = items.get(&alarm.item_id) {
                    // Nobody can answer a notification before it appears.
                    let rings = DateTime::from_timestamp_millis(alarm.at).unwrap_or(now);
                    let on = self.working.today(rings.max(now));
                    row["primary"] = json!(primary(item, &alarm, on));
                    row["basis"] = json!(Basis::new(item, &alarm));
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
        let next_due = completed(item, self.working.today(now))
            .filter(|next| !next.done)
            .and_then(|next| next.due);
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
            "basis":Basis::new(item, &alarm),"alarm":alarm,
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
                if basis != act.shown.basis {
                    return Err(time::stale_alert());
                }
                let mut args = json!({"id":item.id,"expected_revision":item.revision});
                if item.due_repeat.is_some() {
                    // The deadline shown in its details. The alert can be for
                    // a planned day or a later occurrence.
                    args["occurrence"] = json!(item.due);
                }
                ("batch", step("complete_task", args))
            }
            Choice::Finish => {
                let plan = item
                    .plans
                    .iter()
                    .find(|p| alarm.kind == "session" && Some(p.id) == alarm.plan_id)
                    .ok_or_else(|| Error::invalid("This reminder has no work session."))?;
                if basis.session != act.shown.basis.session
                    || basis.title_digest != act.shown.basis.title_digest
                {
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
        result["today"] = json!(self.working.today(now));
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

    /// Follow the phone's own choices for this trigger. A dismissal of
    /// the last snooze supersedes those intermediate times. A different
    /// trigger or a later choice based on another time cannot do that.
    pub(super) fn dismissed_later<'a>(&self, rest: impl Iterator<Item = &'a Action>) -> bool {
        let Some(id) = self.alarm_id() else {
            return false;
        };
        let mut shown = &self.body["until"];
        for next in rest.filter(|a| a.alarm_id() == Some(id)) {
            if next.conflict.is_some()
                || next
                    .before
                    .settings
                    .get(OVERRIDES)
                    .and_then(|v| v.get(id))
                    .map(|v| &v["at"])
                    != Some(shown)
            {
                return false;
            }
            if next.action == "dismiss_reminder" {
                return true;
            }
            shown = &next.body["until"];
        }
        false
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
