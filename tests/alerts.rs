//! Snooze times shared by every client, and the commands an agent uses for the
//! choices a reminder offers in the app. The TypeScript copy reads the same
//! cases in web/test/snooze.test.ts.
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use planner::{
    changes, commands,
    model::{Data, DueRepeat, Error, Item, List, Plan},
    registry::{Context, tool},
    time,
};
use serde_json::{Value, json};
use uuid::Uuid;

fn cases() -> Value {
    serde_json::from_str(include_str!("data/snooze.json")).unwrap()
}

fn utc(value: &Value) -> DateTime<Utc> {
    value.as_str().unwrap().parse().unwrap()
}

/// Every write validates its published input and output schema, like an agent.
struct Plans {
    data: Data,
    ctx: Context,
    task: Uuid,
}

impl Plans {
    fn new(zone: &str, now: DateTime<Utc>, item: Item) -> Self {
        let list = List {
            id: Uuid::new_v4(),
            name: "Inbox".into(),
            revision: 1,
            ..List::default()
        };
        let item = Item {
            id: Uuid::new_v4(),
            title: "Pay power bill".into(),
            list: list.id,
            revision: 1,
            ..item
        };
        let task = item.id;
        let data = Data {
            lists: vec![list],
            items: vec![item],
            settings: [("zone".to_owned(), json!(zone))].into(),
            ..Data::default()
        };
        changes::validate(&data).unwrap();
        let ctx = Context {
            now,
            seq: 1,
            epoch: Uuid::new_v4(),
            grants: None,
        };
        Self { data, ctx, task }
    }

    fn item(&self) -> &Item {
        self.data.items.iter().find(|i| i.id == self.task).unwrap()
    }

    fn alarms(&self) -> Vec<time::Alarm> {
        let through = self.ctx.now + chrono::Duration::days(30);
        time::alarms(&self.data, self.ctx.now, through)
    }

    fn alarm(&self, kind: &str, day: &str) -> time::Alarm {
        let day: NaiveDate = day.parse().unwrap();
        self.alarms()
            .into_iter()
            .find(|a| a.kind == kind && a.day == day)
            .unwrap()
    }

    fn try_call(&mut self, name: &str, args: Value) -> Result<Value, Error> {
        let op = tool(name).unwrap();
        let mut wire = args.clone();
        wire["operation_id"] = json!(Uuid::new_v4());
        op.validate_input(&wire).unwrap();
        let mut next = self.data.clone();
        let result = commands::run(name, args, &mut next, &self.ctx)?;
        op.validate_output(&result).unwrap();
        changes::validate(&next).unwrap();
        time::prune_overrides_after(&self.data, &mut next, self.ctx.now);
        // Revisions are normally stamped while persisting the change.
        for item in &mut next.items {
            if self.data.items.iter().all(|old| old != item) {
                item.revision = self.ctx.seq + 1;
                for plan in &mut item.plans {
                    plan.revision = self.ctx.seq + 1;
                }
            }
        }
        self.data = next;
        self.ctx.seq += 1;
        Ok(result)
    }

    fn call(&mut self, name: &str, args: Value) -> Value {
        self.try_call(name, args)
            .unwrap_or_else(|e| panic!("{name}: {e:?}"))
    }
}

fn session(day: &str, start: i32) -> Plan {
    Plan {
        id: Uuid::new_v4(),
        day: day.parse().unwrap(),
        start: Some(start),
        minutes: 30,
        revision: 1,
        ..Plan::default()
    }
}

#[test]
fn quick_choices_match_the_cases_shared_with_the_web_app() {
    for case in cases()["choices"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let plan = case.get("session").map(|s| Plan {
            alert: s["alert"].as_str().unwrap().into(),
            carry: s["carry"].as_str().map(Into::into),
            ..session(
                s["day"].as_str().unwrap(),
                s["start"].as_i64().unwrap() as i32,
            )
        });
        let now = utc(&case["now"]);
        let day = plan.as_ref().map_or(now.date_naive(), |p| p.day);
        let mut plans = Plans::new(
            case["zone"].as_str().unwrap(),
            now,
            Item {
                plans: plan.clone().into_iter().collect(),
                ..Item::default()
            },
        );
        // Alerts of this occurrence that were snoozed or dismissed by now.
        for (original, until) in case["session"]["handled"].as_object().into_iter().flatten() {
            let original = utc(&json!(original));
            let id = time::alarms(&plans.data, original, original).remove(0).id;
            let until = (!until.is_null()).then(|| utc(until));
            time::set_override(&mut plans.data, &id, until, 2).unwrap();
        }
        if let Some(rings) = case["session"]["rings"].as_array() {
            let later: Vec<_> = plans.alarms().iter().map(|a| a.at).collect();
            let rings = rings.iter().map(|at| utc(at).timestamp_millis());
            let own = utc(&case["at"]).timestamp_millis();
            assert!(
                later.into_iter().filter(|at| *at != own).eq(rings),
                "{name}"
            );
        }
        let alarm = time::Alarm {
            id: "trigger".into(),
            at: utc(&case["at"]).timestamp_millis(),
            title: String::new(),
            body: String::new(),
            item_id: plans.task,
            plan_id: plan.map(|p| p.id),
            day,
            kind: "session".into(),
            lead: None,
            revision: 1,
        };
        let actual = time::snooze_choices(&plans.data, &alarm, now);
        assert!(actual.is_sorted_by_key(|c| c.at), "{name}");
        for choice in &actual {
            let elapsed = choice.minutes.map(|m| now.timestamp_millis() + m * 60_000);
            assert!(elapsed.is_none_or(|at| at == choice.at), "{name}");
        }
        let actual: serde_json::Map<_, _> = actual
            .into_iter()
            .map(|c| (c.choice.to_owned(), json!(c.at)))
            .collect();
        let expected: serde_json::Map<_, _> = case["expected"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(key, at)| (key.clone(), json!(utc(at).timestamp_millis())))
            .collect();
        assert_eq!(actual, expected, "{name}");
    }
}

#[test]
fn an_agent_can_snooze_to_a_local_time_across_clock_changes() {
    for case in cases()["local"].as_array().unwrap() {
        let at = utc(&case["at"]);
        let now = at - chrono::Duration::days(3);
        let day = now.date_naive();
        let mut plans = Plans::new(
            case["zone"].as_str().unwrap(),
            now,
            Item {
                due: day.succ_opt(),
                due_alert: "on".into(),
                ..Item::default()
            },
        );
        let alarm = plans.alarms().remove(0);
        let result = plans.call(
            "snooze_reminder",
            json!({"id":alarm.id,"expected_revision":alarm.revision,
                "day":case["day"],"clock":case["clock"]}),
        );
        assert_eq!(result["snoozed_until"], at.timestamp_millis(), "{case}");
        assert_eq!(plans.alarms()[0].at, at.timestamp_millis());
        assert_eq!(plans.item().due, day.succ_opt(), "the deadline stays put");
    }
}

#[test]
fn a_snooze_needs_exactly_one_future_time() {
    let now = Utc.with_ymd_and_hms(2027, 1, 13, 15, 0, 0).unwrap();
    let mut plans = Plans::new(
        "America/New_York",
        now,
        Item {
            plans: vec![session("2027-01-13", 660)],
            ..Item::default()
        },
    );
    let alarm = plans.alarm("session", "2027-01-13");
    let before = plans.data.clone();
    for args in [
        json!({}),
        json!({"day":"2027-01-14"}),
        json!({"clock":"09:00"}),
        json!({"day":"2027-01-14","clock":"09:00","until":alarm.at + 60_000}),
        json!({"day":"2027-01-14","clock":"25:00"}),
        json!({"day":"2027-01-13","clock":"09:00"}),
        // Later than now, yet earlier than the alert itself.
        json!({"day":"2027-01-13","clock":"10:30"}),
        json!({"until":now.timestamp_millis()}),
    ] {
        let mut args = args;
        args["id"] = json!(alarm.id);
        args["expected_revision"] = json!(alarm.revision);
        let error = plans.try_call("snooze_reminder", args.clone()).unwrap_err();
        assert_eq!(error.code, "invalid_input", "{args}");
        assert_eq!(plans.data, before);
    }
}

#[test]
fn an_agent_handles_one_repeating_alert_without_touching_the_rest() {
    let now = Utc.with_ymd_and_hms(2027, 1, 13, 8, 0, 0).unwrap();
    let daily = Plan {
        repeat: Some("daily".into()),
        ..session("2027-01-13", 540)
    };
    let mut plans = Plans::new(
        "UTC",
        now,
        Item {
            plans: vec![daily.clone()],
            due: "2027-01-31".parse().ok(),
            due_alert: "on".into(),
            due_repeat: Some(DueRepeat::Monthly { day: 31 }),
            ..Item::default()
        },
    );
    let revision = |p: &Plans, id| {
        let plan = p.item().plans.iter().find(|x| x.id == id).unwrap();
        plan.revision
    };
    let total = plans.alarms().len();

    // Snooze one occurrence. Tomorrow's alert and the deadline stay put.
    let first = plans.alarm("session", "2027-01-13");
    plans.call(
        "snooze_reminder",
        json!({"id":first.id,"expected_revision":first.revision,"day":"2027-01-13","clock":"10:30"}),
    );
    assert_eq!(plans.alarms().len(), total);
    let snoozed = plans.alarm("session", "2027-01-13");
    assert_eq!(snoozed.id, first.id);
    assert_eq!(
        snoozed.at,
        utc(&json!("2027-01-13T10:30:00Z")).timestamp_millis()
    );

    // The revision from before the snooze is out of date.
    let stale = plans.try_call(
        "dismiss_reminder",
        json!({"id":first.id,"expected_revision":first.revision}),
    );
    assert_eq!(stale.unwrap_err().code, "conflict");

    // Finish only this occurrence. Its snooze goes with it.
    let done = plans.call(
        "finish_session",
        json!({"id":daily.id,"expected_revision":revision(&plans, daily.id),
            "occurrence":first.day}),
    );
    assert_ne!(done["id"], json!(daily.id));
    assert_eq!(done["series_id"], json!(daily.id));
    assert_eq!(plans.alarms().len(), total - 1);
    assert!(!plans.data.settings.contains_key("reminder_overrides"));
    assert!(!plans.item().done);

    // Move the next occurrence. Its alert follows and the others remain.
    let second = plans.alarm("session", "2027-01-14");
    let moved = plans.call(
        "reschedule_session",
        json!({"id":daily.id,"expected_revision":revision(&plans, daily.id),
            "occurrence":"2027-01-14","scope":"once","day":"2027-01-14","start":"16:00","minutes":30}),
    );
    assert_eq!(moved["start"], "16:00");
    assert!(time::alarm(&plans.data, &second.id).is_none());
    assert_eq!(
        plans.alarm("session", "2027-01-14").at,
        utc(&json!("2027-01-14T16:00:00Z")).timestamp_millis()
    );
    assert_eq!(plans.alarms().len(), total - 1);

    // Completing the monthly task advances its deadline and ends this alert.
    let due = plans.alarm("due", "2027-01-31");
    let revision = plans.item().revision;
    let task = plans.task;
    plans.call(
        "complete_task",
        json!({"id":task,"expected_revision":revision,"occurrence":due.day}),
    );
    assert_eq!(plans.item().due, "2027-02-28".parse().ok());
    assert!(!plans.item().done);
    assert!(time::alarm(&plans.data, &due.id).is_none());

    // The next alert is for February. March cannot be settled ahead of it.
    let later = plans.try_call(
        "complete_task",
        json!({"id":task,"expected_revision":plans.item().revision,"occurrence":"2027-03-31"}),
    );
    assert_eq!(later.unwrap_err().code, "conflict");
    assert_eq!(plans.item().completions.len(), 1);
}

#[test]
fn reject_expired_dismissal_but_retain_a_recent_snooze_of_an_old_alarm() {
    let mut plans = Plans::new(
        "UTC",
        utc(&json!("2027-01-01T08:00:00Z")),
        Item {
            due: Some("2027-01-01".parse().unwrap()),
            due_alert: "on".into(),
            ..Default::default()
        },
    );
    let id = plans.alarm("due", "2027-01-01").id;
    let then = utc(&json!("2027-03-01T11:00:00Z"));
    plans.ctx.now = then;
    let error = plans
        .try_call("dismiss_reminder", json!({"id":id,"expected_revision":1}))
        .unwrap_err();
    assert_eq!(error.code, "stale_alert");
    time::set_override(&mut plans.data, &id, Some(then), 2).unwrap();
    plans.ctx.seq = 2;
    plans.call("dismiss_reminder", json!({"id":id,"expected_revision":2}));
    assert!(time::alarm(&plans.data, &id).is_none());
    time::prune_overrides(&mut plans.data, then + chrono::Duration::days(31));
    assert!(time::alarm(&plans.data, &id).is_some());
}

#[test]
fn early_completion_rearms_same_day_reminder_and_undo_restores_the_previous_exception() {
    for snooze in [false, true] {
        let mut plans = Plans::new(
            "UTC",
            utc(&json!("2027-01-08T08:00:00Z")),
            Item {
                due: Some("2027-01-15".parse().unwrap()),
                due_alert: "on".into(),
                due_repeat: Some(DueRepeat::AfterCompletion { days: 7 }),
                ..Default::default()
            },
        );
        let alarm = plans.alarm("due", "2027-01-15");
        let later = utc(&json!("2027-01-15T14:00:00Z"));
        time::set_override(&mut plans.data, &alarm.id, snooze.then_some(later), 2).unwrap();
        plans.ctx.seq = 2;
        let before = plans.data.clone();
        plans.call(
            "complete_task",
            json!({"id":plans.task,"expected_revision":1}),
        );
        assert_eq!(plans.alarm("due", "2027-01-15").at, alarm.at);
        let mut current = plans.data.clone();
        current.settings = before.settings.clone();
        let removed = time::prune_overrides_after(&before, &mut current, plans.ctx.now);
        assert!(removed.contains_key(&alarm.id));
        time::restore_overrides(&mut current, removed);
        assert_eq!(current.settings, before.settings);
        // A dismissal made for the new occurrence survives a retry.
        time::set_override(&mut plans.data, &alarm.id, None, 4).unwrap();
        plans.call(
            "complete_task",
            json!({"id":plans.task,"expected_revision":3}),
        );
        assert!(time::alarm(&plans.data, &alarm.id).is_none());
    }
}
