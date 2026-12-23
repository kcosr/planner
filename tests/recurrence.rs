//! One stable task, a deadline that advances and the history it leaves behind.
use chrono::{DateTime, Duration, NaiveDate, Utc};
use planner::{
    changes, commands,
    db::Database,
    model::{Completion, Data, DueRepeat, Item, List, Plan},
    queries,
    registry::{Context, tool},
    time,
};
use serde_json::{Value, json};
use uuid::Uuid;

const TASK: Uuid = Uuid::from_u128(10);
const LIST: Uuid = Uuid::from_u128(1);

fn day(s: &str) -> NaiveDate {
    s.parse().unwrap()
}
fn days(dates: &[&str]) -> Vec<NaiveDate> {
    dates.iter().map(|d| day(d)).collect()
}
fn repeating(due: &str, rule: DueRepeat) -> Item {
    Item {
        id: TASK,
        revision: 5,
        list: LIST,
        title: "Water filter".into(),
        due: Some(day(due)),
        due_repeat: Some(rule),
        ..Item::default()
    }
}

struct Plans {
    data: Data,
    ctx: Context,
}
impl Plans {
    fn new(now: &str) -> Self {
        Self {
            data: Data {
                lists: vec![List {
                    id: LIST,
                    revision: 1,
                    name: "Home".into(),
                    ..List::default()
                }],
                ..Data::default()
            },
            ctx: Context {
                now: now.parse::<DateTime<Utc>>().unwrap(),
                seq: 5,
                epoch: Uuid::from_u128(99),
                grants: None,
            },
        }
    }
    fn with(now: &str, item: Item) -> Self {
        let mut plans = Self::new(now);
        plans.data.items.push(item);
        plans
    }
    fn item(&self) -> &Item {
        &self.data.items[0]
    }
    fn allow(&mut self, grants: &[&str]) {
        self.ctx.grants = Some(grants.iter().map(|g| g.to_string()).collect());
    }
    /// Check the input and output that HTTP, CLI and MCP share.
    fn call(&mut self, name: &str, args: Value) -> Value {
        let tool = tool(name).unwrap();
        let mut wire = args.clone();
        wire["operation_id"] = json!(Uuid::new_v4());
        tool.validate_input(&wire).unwrap();
        let before = self.data.clone();
        let out = commands::run(name, args, &mut self.data, &self.ctx).unwrap();
        tool.validate_output(&out).unwrap();
        changes::validate(&self.data).unwrap();
        for item in &mut self.data.items {
            if before.items.iter().find(|i| i.id == item.id) != Some(item) {
                item.revision = self.ctx.seq + 1;
            }
        }
        self.ctx.seq += 1;
        out
    }
    fn edit(&mut self, name: &str, mut args: Value) -> Value {
        args["id"] = json!(TASK);
        args["expected_revision"] = json!(self.item().revision);
        self.call(name, args)
    }
    fn refuse(&mut self, name: &str, mut args: Value) -> String {
        args["id"] = json!(TASK);
        args["expected_revision"] = json!(self.item().revision);
        let before = self.data.clone();
        let error = commands::run(name, args, &mut self.data, &self.ctx).unwrap_err();
        assert_eq!(self.data, before);
        error.code
    }
    fn read(&self, name: &str, args: Value) -> Value {
        let tool = tool(name).unwrap();
        tool.validate_input(&args).unwrap();
        let out = queries::run(name, args, &self.data, &self.ctx).unwrap();
        tool.validate_output(&out).unwrap();
        out
    }
    fn count(&self, name: &str, args: Value) -> usize {
        self.read(name, args)["rows"].as_array().unwrap().len()
    }
}

#[test]
fn every_fixed_rule_projects_from_its_anchor() {
    for (due, rule, from, to, expected) in [
        (
            "2027-02-27",
            DueRepeat::Daily {},
            "2027-02-26",
            "2027-03-01",
            &["2027-02-27", "2027-02-28", "2027-03-01"][..],
        ),
        (
            "2027-12-24",
            DueRepeat::Weekly {},
            "2027-12-30",
            "2028-01-08",
            &["2027-12-31", "2028-01-07"],
        ),
        (
            "2027-01-31",
            DueRepeat::Monthly { day: 31 },
            "2027-01-01",
            "2027-04-30",
            &["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"],
        ),
        (
            "2028-02-29",
            DueRepeat::Yearly { day: 29 },
            "2028-01-01",
            "2032-12-31",
            &[
                "2028-02-29",
                "2029-02-28",
                "2030-02-28",
                "2031-02-28",
                "2032-02-29",
            ],
        ),
        (
            "2027-02-10",
            DueRepeat::AfterCompletion { days: 90 },
            "2027-01-01",
            "2028-01-01",
            &["2027-02-10"],
        ),
    ] {
        let item = repeating(due, rule);
        time::validate_item(&item).unwrap();
        assert_eq!(
            time::due_dates(&item, day(from), day(to)),
            days(expected),
            "{rule:?}"
        );
        for d in day(from).iter_days().take_while(|d| *d <= day(to)) {
            let next = days(expected).into_iter().find(|e| *e >= d);
            assert_eq!(
                time::next_due(&item, d).filter(|n| *n <= day(to)),
                next,
                "{rule:?} {d}"
            );
        }
    }
    // Distant queries jump to the date instead of walking there.
    let old = repeating("0001-01-31", DueRepeat::Monthly { day: 31 });
    assert_eq!(
        time::next_due(&old, day("9999-02-01")),
        Some(day("9999-02-28"))
    );
    let last = repeating("9999-12-31", DueRepeat::Daily {});
    assert_eq!(time::next_due(&last, day("9999-12-31")), last.due);
}

#[test]
fn completing_moves_one_occurrence_and_keeps_the_same_task() {
    for (due, rule, expected) in [
        (
            "2027-01-13",
            json!({"every":"daily"}),
            ["2027-01-14", "2027-01-15"],
        ),
        (
            "2027-01-13",
            json!({"every":"weekly"}),
            ["2027-01-20", "2027-01-27"],
        ),
        (
            "2027-01-31",
            json!({"every":"monthly"}),
            ["2027-02-28", "2027-03-31"],
        ),
        (
            "2028-02-29",
            json!({"every":"yearly"}),
            ["2029-02-28", "2030-02-28"],
        ),
        (
            "2027-01-05",
            json!({"every":"after_completion","days":90}),
            ["2027-04-13", "2027-04-13"],
        ),
    ] {
        let mut p = Plans::new("2027-01-13T11:15:00Z");
        p.call(
            "create_task",
            json!({"id":TASK,"list_id":LIST,"title":"Water filter","due":due,"due_repeat":rule}),
        );
        let mut settled = due;
        for next in &expected {
            let out = p.edit("complete_task", json!({"occurrence":settled}));
            assert_eq!(out["due"], *next, "{rule}");
            assert_eq!(p.item().due, Some(day(next)), "{rule}");
            assert!(!p.item().done);
            let last = p.item().completions.last().unwrap();
            assert_eq!(out["completion_id"], json!(last.id));
            assert_eq!(
                (last.due, last.completed_on),
                (day(settled), day("2027-01-13"))
            );
            settled = next;
        }
        assert_eq!(p.data.items.len(), 1);
        assert_eq!(p.item().completions.len(), 2);
        // Two reverts walk back through the exact same dates.
        assert_eq!(p.edit("reopen_task", json!({}))["due"], expected[0]);
        assert_eq!(p.edit("reopen_task", json!({}))["due"], due);
        assert!(p.item().completions.is_empty());
        time::validate_item(p.item()).unwrap();
        // With no history left there is nothing to reopen.
        let before = p.item().clone();
        p.edit("reopen_task", json!({}));
        assert_eq!(*p.item(), before);
    }
}

#[test]
fn the_planner_zone_decides_the_completion_date() {
    let mut p = Plans::with(
        "2027-01-14T03:30:00Z",
        repeating("2027-01-13", DueRepeat::AfterCompletion { days: 1 }),
    );
    p.data
        .settings
        .insert("zone".into(), json!("America/New_York"));
    p.edit("complete_task", json!({}));
    assert_eq!(p.item().completions[0].completed_on, day("2027-01-13"));
    assert_eq!(p.item().due, Some(day("2027-01-14")));
    // A delayed delivery keeps the day the work was done.
    p.edit("complete_task", json!({"completed_on":"2027-01-10"}));
    assert_eq!(p.item().completions[1].completed_on, day("2027-01-10"));
    // Allow a phone clock slightly ahead at midnight, not a future date.
    assert_eq!(
        p.refuse("complete_task", json!({"completed_on":"2027-01-14"})),
        "invalid_input"
    );
    p.ctx.now = "2027-01-14T04:30:00Z".parse().unwrap();
    p.edit("complete_task", json!({"completed_on":"2027-01-14"}));
}

#[test]
fn a_repeated_occurrence_never_advances_twice() {
    let mut p = Plans::with(
        "2027-02-03T12:00:00Z",
        repeating("2027-01-31", DueRepeat::Monthly { day: 31 }),
    );
    let first = p.edit("complete_task", json!({"occurrence":"2027-01-31"}));
    let after = p.item().clone();
    let again = p.edit(
        "complete_task",
        json!({"occurrence":"2027-01-31","completion_id":Uuid::from_u128(7)}),
    );
    assert_eq!(*p.item(), after);
    assert_eq!(again["completion_id"], first["completion_id"]);
    assert_eq!(again["due"], "2027-02-28");
    assert_eq!(
        p.refuse("complete_task", json!({"occurrence":"2027-03-31"})),
        "conflict"
    );
    // The revision still guards a request without an occurrence.
    let stale = json!({"id":TASK,"expected_revision":5});
    assert_eq!(
        commands::run("complete_task", stale, &mut p.data, &p.ctx)
            .unwrap_err()
            .code,
        "conflict"
    );
    let id = p.item().completions[0].id;
    assert_eq!(
        p.refuse("complete_task", json!({"completion_id":id})),
        "invalid_input"
    );
}

#[test]
fn ordinary_tasks_and_events_keep_their_completion_rules() {
    let mut p = Plans::with(
        "2027-01-13T12:00:00Z",
        Item {
            due_repeat: None,
            ..repeating("2027-01-13", DueRepeat::Daily {})
        },
    );
    assert_eq!(
        p.refuse("complete_task", json!({"completed_on":"2027-01-13"})),
        "invalid_input"
    );
    let out = p.edit("complete_task", json!({"occurrence":"2027-01-13"}));
    assert!(p.item().done && p.item().completions.is_empty());
    assert_eq!(
        (&out["completion_id"], &out["due"]),
        (&Value::Null, &Value::Null)
    );
    p.edit("reopen_task", json!({}));
    assert!(!p.item().done);
    assert_eq!(p.item().due, Some(day("2027-01-13")));

    let mut event = repeating("2027-01-13", DueRepeat::Daily {});
    event.event = true;
    event.plans = vec![Plan {
        id: Uuid::from_u128(20),
        day: day("2027-01-13"),
        start: Some(540),
        minutes: 30,
        ..Plan::default()
    }];
    assert!(time::validate_item(&event).is_err());
}

#[test]
fn rules_can_change_and_stop_without_losing_history() {
    let mut p = Plans::with(
        "2027-02-01T12:00:00Z",
        repeating("2027-01-31", DueRepeat::Monthly { day: 31 }),
    );
    p.edit("complete_task", json!({}));
    // Moving onto another month's last day keeps the anchor. Other days replace it.
    p.edit("set_due_date", json!({"due":"2027-04-30"}));
    assert_eq!(p.item().due_repeat, Some(DueRepeat::Monthly { day: 31 }));
    p.edit("set_due_date", json!({"due":"2027-04-14"}));
    assert_eq!(p.item().due_repeat, Some(DueRepeat::Monthly { day: 14 }));
    p.edit(
        "set_due_date",
        json!({"due":"2027-02-28","due_repeat":{"every":"yearly","day":29}}),
    );
    assert_eq!(
        time::next_due(p.item(), day("2028-01-01")),
        Some(day("2028-02-29"))
    );
    assert_eq!(p.refuse("clear_due_date", json!({})), "conflict");
    for (due, rule) in [
        ("2027-02-27", json!({"every":"monthly","day":31})),
        ("2027-02-28", json!({"every":"monthly","day":27})),
        ("2027-02-28", json!({"every":"yearly","day":32})),
        ("2027-02-28", json!({"every":"after_completion","days":0})),
        (
            "2027-02-28",
            json!({"every":"after_completion","days":36501}),
        ),
        ("2027-02-28", json!({"every":"after_completion"})),
        ("2027-02-28", json!({"every":"hourly"})),
        ("2027-02-28", json!({"every":"daily","day":3})),
    ] {
        assert_eq!(
            p.refuse("set_due_date", json!({"due":due,"due_repeat":rule})),
            "invalid_input",
            "{rule}"
        );
    }
    p.edit("delete_recurrence", json!({}));
    assert_eq!(p.item().due_repeat, None);
    assert_eq!(p.item().completions.len(), 1);
    p.edit("clear_due_date", json!({}));
    assert_eq!(p.item().completions.len(), 1);
    // The task is ordinary again.
    p.edit("complete_task", json!({}));
    assert!(p.item().done);

    let mut last = Plans::with(
        "2027-02-01T12:00:00Z",
        repeating("9999-12-31", DueRepeat::Daily {}),
    );
    assert_eq!(last.refuse("complete_task", json!({})), "invalid_input");
}

#[test]
fn correcting_history_only_moves_a_deadline_it_determined() {
    let mut p = Plans::with(
        "2027-04-20T12:00:00Z",
        repeating("2027-01-05", DueRepeat::AfterCompletion { days: 90 }),
    );
    p.edit("complete_task", json!({"completed_on":"2027-01-13"}));
    let first =
        p.edit("complete_task", json!({"completed_on":"2027-04-15"}))["completion_id"].clone();
    let earlier = p.item().completions[0].id;
    let out = p.edit(
        "update_completion",
        json!({"completion_id":first,"completed_on":"2027-04-10"}),
    );
    assert_eq!(out["due"], "2027-07-09");
    let out = p.edit(
        "update_completion",
        json!({"completion_id":earlier,"completed_on":"2027-01-12"}),
    );
    assert_eq!(out["due"], Value::Null);
    assert_eq!(p.item().due, Some(day("2027-07-09")));
    p.edit("set_due_date", json!({"due":"2027-08-01"}));
    p.edit(
        "update_completion",
        json!({"completion_id":first,"completed_on":"2027-04-11"}),
    );
    assert_eq!(p.item().due, Some(day("2027-08-01")));
    assert_eq!(
        p.refuse(
            "update_completion",
            json!({"completion_id":first,"completed_on":"2027-04-22"})
        ),
        "invalid_input"
    );
    p.edit("delete_completion", json!({"completion_id":first}));
    assert_eq!(p.item().due, Some(day("2027-08-01")));
    assert_eq!(p.item().completions.len(), 1);
    assert_eq!(
        p.refuse("delete_completion", json!({"completion_id":first})),
        "not_found"
    );
}

#[test]
fn agents_need_a_grant_for_each_part_of_a_repeat() {
    let mut p = Plans::with(
        "2027-04-20T12:00:00Z",
        repeating("2027-04-20", DueRepeat::AfterCompletion { days: 7 }),
    );
    p.allow(&[
        "complete_task",
        "list_tasks",
        "get_task",
        "update_completion",
    ]);
    let id = p.edit("complete_task", json!({}))["completion_id"].clone();
    let correction = json!({"completion_id":id,"completed_on":"2027-04-19"});
    assert_eq!(
        p.refuse("update_completion", correction.clone()),
        "forbidden"
    );
    let row = p.read("get_task", json!({"id":TASK}));
    assert_eq!(
        row["due_repeat"],
        json!({"every":"after_completion","days":7})
    );
    assert!(row.get("completions").is_none() && row.get("completion_count").is_none());
    assert!(
        row["excluded"]
            .as_array()
            .unwrap()
            .contains(&json!("completion"))
    );
    for name in ["list_completions", "search"] {
        let args = json!({"kinds":["completion"]});
        assert_eq!(
            queries::run(name, args, &p.data, &p.ctx).unwrap_err().code,
            "forbidden"
        );
    }

    // Reopening would delete the entry. An ordinary task has none to lose.
    p.allow(&["reopen_task"]);
    assert_eq!(p.refuse("reopen_task", json!({})), "forbidden");
    p.allow(&["reopen_task", "delete_completion"]);
    let kept = p.data.clone();
    p.edit("reopen_task", json!({}));
    assert!(p.item().completions.is_empty());
    p.data = kept;
    p.data.items[0].done = true;
    p.allow(&["reopen_task"]);
    p.edit("reopen_task", json!({}));
    assert!(!p.item().done);
    assert_eq!(p.item().completions.len(), 1);

    p.allow(&["set_due_date", "update_completion"]);
    p.edit("update_completion", correction);
    assert_eq!(p.item().due, Some(day("2027-04-26")));
    assert_eq!(
        p.refuse(
            "set_due_date",
            json!({"due":"2027-05-01","due_repeat":{"every":"daily"}})
        ),
        "forbidden"
    );
    // Moving a deadline keeps its rule without permission to define one.
    p.edit("set_due_date", json!({"due":"2027-05-01"}));
    assert_eq!(
        p.refuse("delete_completion", json!({"completion_id":id})),
        "forbidden"
    );
}

#[test]
fn history_is_readable_by_date_task_and_words() {
    let mut p = Plans::with(
        "2027-01-20T12:00:00Z",
        repeating("2027-01-10", DueRepeat::Weekly {}),
    );
    p.edit("complete_task", json!({"completed_on":"2027-01-12"}));
    p.edit("complete_task", json!({"completed_on":"2027-01-20"}));
    p.data.items.push(Item {
        id: Uuid::from_u128(11),
        list: LIST,
        title: "Ordinary".into(),
        done: true,
        ..Item::default()
    });
    let page = p.read("list_completions", json!({}));
    let rows = page["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["kind"], "completion");
    assert_eq!(rows[0]["completion"]["due"], "2027-01-10");
    assert_eq!(rows[0]["completion"]["completed_on"], "2027-01-12");
    assert_eq!(rows[0]["item_id"], json!(TASK));
    let latest = p.read("list_completions", json!({"descending":true,"limit":1}));
    assert_eq!(latest["rows"][0], rows[1]);
    assert!(latest["next_cursor"].is_string());
    for (args, expected) in [
        (json!({"date":"today"}), 1),
        (json!({"from":"2027-01-01","to":"2027-01-19"}), 1),
        (json!({"item_id":TASK,"list":"Home"}), 2),
        (json!({"item_id":Uuid::from_u128(11)}), 0),
        (json!({"text":"filter 2027-01-17"}), 1),
        (json!({"status":"open"}), 2),
        (json!({"status":"completed"}), 0),
    ] {
        assert_eq!(
            p.count("list_completions", args.clone()),
            expected,
            "{args}"
        );
    }
    let invalid = json!({"placement":"day"});
    assert!(queries::run("list_completions", invalid, &p.data, &p.ctx).is_err());

    let task = p.read("get_task", json!({"id":TASK}));
    assert_eq!(task["completion_count"], 2);
    assert_eq!(task["last_completed"], "2027-01-20");
    assert_eq!(task["completions"][0]["due"], "2027-01-17");
    // Search includes the task once and its history only on request.
    assert_eq!(p.count("search", json!({"text":"filter"})), 1);
    assert_eq!(
        p.count("search", json!({"text":"filter","kinds":["completion"]})),
        2
    );
    assert_eq!(p.count("list_tasks", json!({"recurring":true})), 1);
    assert_eq!(p.count("list_tasks", json!({"recurring":false})), 1);
    assert_eq!(p.count("list_tasks", json!({"text":"repeats weekly"})), 1);
    for (args, expected) in [
        (json!({"due_from":"2027-01-24","due_to":"2027-01-24"}), 1),
        (json!({"due_from":"2027-01-25","due_to":"2027-01-30"}), 0),
        (json!({"due_from":"2030-01-01","due_to":"2030-01-07"}), 1),
        (json!({"due_to":"2027-01-23"}), 0),
    ] {
        assert_eq!(p.count("list_tasks", args.clone()), expected, "{args}");
    }

    let item = &mut p.data.items[0];
    let entry = item.completions[0].clone();
    item.completions = (0..45)
        .map(|n| Completion {
            id: Uuid::from_u128(1000 + n),
            ..entry.clone()
        })
        .collect();
    let task = p.read("get_task", json!({"id":TASK}));
    assert_eq!(task["completion_count"], 45);
    assert_eq!(task["completions"].as_array().unwrap().len(), 20);
}

#[test]
fn a_settled_date_reads_as_done_while_the_task_stays_open() {
    let entry = |n: u128, d: &str| Plan {
        id: Uuid::from_u128(n),
        day: day(d),
        alert: "18:00".into(),
        ..Plan::default()
    };
    let session = |n: u128, d: &str| Plan {
        id: Uuid::from_u128(n),
        day: day(d),
        start: Some(17 * 60),
        minutes: 30,
        ..Plan::default()
    };
    let mut item = repeating("2027-01-15", DueRepeat::Weekly {});
    item.due_alert = "on".into();
    item.plans = vec![
        entry(20, "2027-01-12"),
        entry(21, "2027-01-13"),
        session(22, "2027-01-13"),
        entry(23, "2027-01-15"),
        entry(24, "2027-01-22"),
    ];
    let plans = item.plans.clone();
    let mut p = Plans::with("2027-01-13T12:00:00Z", item);
    let (now, through) = (p.ctx.now, p.ctx.now + Duration::days(10));
    let alerts = |p: &Plans| -> Vec<(String, NaiveDate)> {
        time::alarms(&p.data, now, through)
            .into_iter()
            .map(|a| (a.kind, a.day))
            .collect()
    };
    let before = alerts(&p);
    assert!(before.contains(&("day".into(), day("2027-01-13"))));
    assert_eq!(
        p.count("get_day_list", json!({"date":"today","status":"open"})),
        1
    );
    let card = time::alarms(&p.data, now, now + Duration::hours(8))
        .into_iter()
        .find(|a| a.kind == "day")
        .unwrap();

    p.edit("complete_task", json!({}));
    assert_eq!(p.item().plans, plans, "completion never edits a plan");
    for (d, settled) in [
        ("2027-01-12", true),
        ("2027-01-13", true),
        ("2027-01-14", false),
        ("2027-01-15", true),
        ("2027-01-22", false),
    ] {
        assert_eq!(time::settled(p.item(), day(d)), settled, "{d}");
    }
    let row = &p.read("get_day_list", json!({"date":"today"}))["rows"][0];
    assert_eq!(
        (&row["done"], &row["due"]),
        (&json!(true), &json!("2027-01-22"))
    );
    for (name, args, expected) in [
        ("get_day_list", json!({"date":"today","status":"open"}), 0),
        (
            "get_day_list",
            json!({"date":"today","status":"completed"}),
            1,
        ),
        (
            "get_day_list",
            json!({"date":"2027-01-22","status":"open"}),
            1,
        ),
        ("list_tasks", json!({"date":"today","status":"open"}), 0),
        ("list_tasks", json!({"status":"open"}), 1),
        ("list_tasks", json!({"status":"completed"}), 0),
        ("list_tasks", json!({"placement":"upcoming"}), 1),
        (
            "query_view",
            json!({"view":"Everything","layout":"missed"}),
            0,
        ),
    ] {
        assert_eq!(p.count(name, args.clone()), expected, "{name} {args}");
    }
    // Day list alerts stop for settled dates. A booked session keeps its own.
    let after = alerts(&p);
    assert!(!after.contains(&("day".into(), day("2027-01-13"))));
    assert!(!after.contains(&("day".into(), day("2027-01-15"))));
    assert!(after.contains(&("session".into(), day("2027-01-13"))));
    assert!(after.contains(&("day".into(), day("2027-01-22"))));
    assert!(after.contains(&("due".into(), day("2027-01-22"))));
    assert!(!after.contains(&("due".into(), day("2027-01-15"))));
    assert!(time::alarm(&p.data, &card.id).is_none());

    p.edit("reopen_task", json!({}));
    assert_eq!(alerts(&p), before);
}

#[test]
fn an_early_completion_onto_the_same_date_counts_once() {
    let mut p = Plans::with(
        "2027-01-08T12:00:00Z",
        repeating("2027-01-15", DueRepeat::AfterCompletion { days: 7 }),
    );
    let first = p.edit("complete_task", json!({"occurrence":"2027-01-15"}));
    assert_eq!(p.item().due, Some(day("2027-01-15")));
    let after = p.item().clone();
    // Another device, agent or notification with the current revision.
    for args in [
        json!({"occurrence":"2027-01-15"}),
        json!({"occurrence":"2027-01-15","completed_on":"2027-01-08","completion_id":Uuid::from_u128(7)}),
        json!({}),
    ] {
        let again = p.edit("complete_task", args.clone());
        assert_eq!(*p.item(), after, "{args}");
        assert_eq!(again["completion_id"], first["completion_id"]);
        assert_eq!(again["due"], "2027-01-15");
    }
    // The date is open again for the next completion, which counts normally.
    assert!(!time::settled(p.item(), day("2027-01-15")));
    p.ctx.now = "2027-01-14T12:00:00Z".parse().unwrap();
    p.edit("complete_task", json!({"occurrence":"2027-01-15"}));
    assert_eq!(p.item().completions.len(), 2);
    assert_eq!(p.item().due, Some(day("2027-01-21")));

    // The occurrence alone does not identify the work. January 8 is still the
    // deadline after January 1, so a later day is more work.
    let mut p = Plans::with(
        "2027-01-02T12:00:00Z",
        repeating("2027-01-08", DueRepeat::AfterCompletion { days: 7 }),
    );
    let done = json!({"occurrence":"2027-01-08","completed_on":"2027-01-01"});
    let first = p.edit("complete_task", done.clone());
    assert_eq!(first["due"], "2027-01-08");
    let again = p.edit("complete_task", done);
    assert_eq!(again["completion_id"], first["completion_id"]);
    assert_eq!(p.item().completions.len(), 1);
    let next = p.edit("complete_task", json!({"occurrence":"2027-01-08"}));
    assert_eq!(next["due"], "2027-01-09");
    assert_eq!(p.item().completions.len(), 2);

    // The deadline can also return to an earlier date through other dates.
    let mut p = Plans::with(
        "2027-01-12T12:00:00Z",
        repeating("2027-01-15", DueRepeat::AfterCompletion { days: 3 }),
    );
    p.edit("complete_task", json!({"completed_on":"2027-01-08"}));
    p.edit("complete_task", json!({"occurrence":"2027-01-11"}));
    assert_eq!(p.item().due, Some(day("2027-01-15")));
    p.edit(
        "complete_task",
        json!({"occurrence":"2027-01-15","completed_on":"2027-01-08"}),
    );
    assert_eq!(p.item().completions.len(), 2);

    // Moving a deadline back is a decision to do it again, even that day.
    for rule in [DueRepeat::Weekly {}, DueRepeat::AfterCompletion { days: 7 }] {
        let mut p = Plans::with("2027-01-13T12:00:00Z", repeating("2027-01-13", rule));
        p.edit("complete_task", json!({}));
        p.edit("set_due_date", json!({"due":"2027-01-13"}));
        p.edit("complete_task", json!({"occurrence":"2027-01-13"}));
        assert_eq!(p.item().completions.len(), 2, "{rule:?}");
        assert_eq!(p.item().due, Some(day("2027-01-20")));
    }
}

#[test]
fn settled_dates_survive_stopping_clearing_and_restarting() {
    let entry = |n: u128, d: &str| Plan {
        id: Uuid::from_u128(n),
        day: day(d),
        alert: "18:00".into(),
        ..Plan::default()
    };
    let mut item = repeating("2027-01-15", DueRepeat::Weekly {});
    item.plans = vec![
        entry(20, "2027-01-11"),
        entry(21, "2027-01-13"),
        entry(22, "2027-01-15"),
    ];
    let mut p = Plans::with("2027-01-13T12:00:00Z", item);
    p.edit("complete_task", json!({}));
    let check = |p: &Plans, state: &str| {
        for d in ["2027-01-11", "2027-01-13", "2027-01-15"] {
            assert!(time::settled(p.item(), day(d)), "{state} {d}");
        }
        let later = p.ctx.now + Duration::days(4);
        assert!(
            time::alarms(&p.data, p.ctx.now, later).is_empty(),
            "{state}"
        );
        let view = json!({"view":"Everything","layout":"missed"});
        assert_eq!(p.count("query_view", view.clone()), 0, "{state}");
        let mut next_week = p.ctx.clone();
        next_week.now += Duration::days(7);
        let out = queries::run("query_view", view, &p.data, &next_week).unwrap();
        assert_eq!(out["rows"], json!([]), "{state}");
    };
    check(&p, "repeating");
    p.edit("delete_recurrence", json!({}));
    check(&p, "stopped");
    p.edit("clear_due_date", json!({}));
    check(&p, "cleared");
    p.edit(
        "set_due_date",
        json!({"due":"2027-01-22","due_repeat":{"every":"daily"}}),
    );
    check(&p, "restarted");
    // Restarting today opens today again without reviving earlier dates.
    p.edit("set_due_date", json!({"due":"2027-01-13"}));
    assert!(time::settled(p.item(), day("2027-01-11")));
    assert!(!time::settled(p.item(), day("2027-01-13")));
    assert_eq!(
        p.count("get_day_list", json!({"date":"today","status":"open"})),
        1
    );
}

#[test]
fn a_late_completion_stays_settled_after_skipping_ahead_and_clearing() {
    let mut item = repeating("2027-01-10", DueRepeat::Daily {});
    item.plans = vec![Plan {
        id: Uuid::from_u128(20),
        day: day("2027-01-13"),
        alert: "18:00".into(),
        ..Plan::default()
    }];
    let mut p = Plans::with("2027-01-13T12:00:00Z", item);
    p.edit("complete_task", json!({}));
    assert_eq!(p.item().due, Some(day("2027-01-11")));
    assert!(!time::settled(p.item(), day("2027-01-13")));
    p.edit("set_due_date", json!({"due":"2027-01-20"}));
    let through = p.ctx.now + Duration::days(1);
    for command in ["", "delete_recurrence", "clear_due_date"] {
        if !command.is_empty() {
            p.edit(command, json!({}));
        }
        assert!(time::settled(p.item(), day("2027-01-13")), "{command}");
        assert!(
            time::alarms(&p.data, p.ctx.now, through).is_empty(),
            "{command}"
        );
    }
    assert!(!time::settled(p.item(), day("2027-01-14")));
}

#[test]
fn an_unbounded_search_finds_a_missed_date_after_settled_ones() {
    let mut item = repeating("2027-01-04", DueRepeat::Weekly {});
    item.plans = vec![Plan {
        id: Uuid::from_u128(20),
        day: day("2027-01-04"),
        start: Some(540),
        minutes: 30,
        repeat: Some("weekly".into()),
        ..Plan::default()
    }];
    let mut p = Plans::with("2027-01-05T12:00:00Z", item);
    p.edit("complete_task", json!({"completed_on":"2027-01-04"}));
    let missed = json!({"missed":true});
    assert_eq!(p.count("list_tasks", missed.clone()), 0);
    p.ctx.now = "2027-01-11T12:00:00Z".parse().unwrap();
    assert_eq!(p.count("list_tasks", missed.clone()), 1);
    let rows = p.read("list_sessions", missed.clone());
    assert_eq!(rows["rows"][0]["schedule"]["day"], "2027-01-11");
    assert_eq!(
        p.count(
            "search",
            json!({"missed":true,"text":"filter","kinds":["task","session"]})
        ),
        2
    );
    p.edit("complete_task", json!({}));
    assert_eq!(p.count("list_tasks", missed.clone()), 0);
    // A session later today has not been missed yet.
    p.ctx.now = "2027-01-18T08:00:00Z".parse().unwrap();
    assert_eq!(p.count("list_tasks", missed.clone()), 0);

    // Years of settled dates are skipped together.
    let item = &mut p.data.items[0];
    item.plans[0].day = day("1900-01-01");
    item.plans[0].repeat = Some("daily".into());
    assert_eq!(
        p.read("list_sessions", missed)["rows"][0]["schedule"]["day"],
        "2027-01-12"
    );
}

#[test]
fn a_late_completion_leaves_the_remaining_deadlines_open() {
    let mut item = repeating("2027-01-10", DueRepeat::Daily {});
    item.plans = vec![Plan {
        id: Uuid::from_u128(20),
        day: day("2027-01-13"),
        ..Plan::default()
    }];
    let mut p = Plans::with("2027-01-13T12:00:00Z", item);
    for d in ["2027-01-10", "2027-01-11", "2027-01-12"] {
        p.edit("complete_task", json!({"occurrence":d}));
        assert!(time::settled(p.item(), day(d)));
        assert!(!time::settled(p.item(), day("2027-01-13")), "{d}");
    }
    p.edit("complete_task", json!({"occurrence":"2027-01-13"}));
    assert!(time::settled(p.item(), day("2027-01-13")));
    assert_eq!(p.count("list_tasks", json!({"overdue":true})), 0);
}

#[test]
fn recurring_sessions_stay_separate_from_the_deadline() {
    let mut item = repeating("2027-01-15", DueRepeat::Monthly { day: 15 });
    item.plans = vec![Plan {
        id: Uuid::from_u128(20),
        day: day("2027-01-11"),
        start: Some(540),
        minutes: 30,
        repeat: Some("weekly".into()),
        ..Plan::default()
    }];
    let plans = item.plans.clone();
    let mut p = Plans::with("2027-01-13T12:00:00Z", item);
    p.edit("complete_task", json!({}));
    p.edit("delete_recurrence", json!({}));
    assert_eq!(p.item().plans, plans);
    assert!(p.item().recurring());
}

#[tokio::test]
async fn upgrade_converts_monthly_deadlines_and_pending_undo() {
    use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("before.sqlite");
    let options = SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true);
    let mut old = SqliteConnection::connect_with(&options).await.unwrap();
    let mut migrations = sqlx::migrate!("./migrations");
    migrations.migrations.to_mut().retain(|m| m.version < 7);
    migrations.run(&mut old).await.unwrap();
    sqlx::query("INSERT INTO meta VALUES(1,?,7)")
        .bind(Uuid::new_v4().to_string())
        .execute(&mut old)
        .await
        .unwrap();
    sqlx::query("INSERT INTO lists(id,body) VALUES(?,?)")
        .bind(LIST.to_string())
        .bind(json!({"id":LIST,"revision":1,"name":"Home","order":1024}).to_string())
        .execute(&mut old)
        .await
        .unwrap();
    let body = |n: u128, due: Value, monthly: bool, anchor: Value| {
        json!({"id":Uuid::from_u128(n),"revision":4,"title":format!("Task {n}"),"list":LIST,
            "order":n,"tags":[],"plans":[],"event":false,"done":n==15,"focus":false,"due":due,
            "due_alert":"","monthly":monthly,"month_anchor":anchor,"notes":"","url":"","timing":""})
    };
    let monthly = |day: u32| Some(DueRepeat::Monthly { day });
    let cases = [
        (body(10, json!("2027-02-28"), true, json!(31)), monthly(31)),
        (
            body(11, json!("2027-02-28"), true, json!(null)),
            monthly(28),
        ),
        (body(12, json!("2027-04-12"), true, json!(31)), monthly(12)),
        (body(13, json!("2027-04-12"), false, json!(null)), None),
        (body(14, json!(null), false, json!(null)), None),
        (body(15, json!("9999-12-31"), true, json!(31)), monthly(31)),
        (body(16, json!("2028-02-29"), true, json!(30)), monthly(30)),
    ];
    for (body, _) in &cases {
        sqlx::query("INSERT INTO items(id,body) VALUES(?,?)")
            .bind(body["id"].as_str())
            .bind(body.to_string())
            .execute(&mut old)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO devices(id,name,kind,registered,token_hash,grants) VALUES('a','Browser','device','2027-01-13',x'00','[]')")
        .execute(&mut old).await.unwrap();
    let mut edits: Vec<_> = cases
        .iter()
        .map(|(body, _)| json!({"kind":"items","id":body["id"],"revision":5,"value":body}))
        .collect();
    // A plan inside an undone item keeps its own monthly anchor.
    edits[3]["value"]["plans"] = json!([{"id":Uuid::from_u128(20),"revision":4,"day":"2027-01-31",
        "start":540,"minutes":30,"order":0,"finished":false,"alert":"","carry":null,
        "repeat":"monthly","month_anchor":31,"until":null,"skip":[]}]);
    edits.push(json!({"kind":"items","id":Uuid::from_u128(30),"revision":5,"value":null}));
    edits.push(json!({"kind":"lists","id":LIST,"revision":5,"value":null}));
    let undo = json!([edits, {"keep":"intact"}]);
    sqlx::query("INSERT INTO receipts VALUES('a','op',x'00',x'00','{}',?,7)")
        .bind(undo.to_string())
        .execute(&mut old)
        .await
        .unwrap();
    old.close().await.unwrap();

    let db = Database::open(&path, chrono_tz::UTC).await.unwrap();
    let mut tx = db.write().await.unwrap();
    let snapshot = db.snapshot(&mut tx).await.unwrap();
    changes::validate(&snapshot.data).unwrap();
    let stored: String = sqlx::query_scalar("SELECT undo FROM receipts")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let stored: Value = serde_json::from_str(&stored).unwrap();
    for (n, (before, rule)) in cases.iter().enumerate() {
        let item = snapshot
            .data
            .items
            .iter()
            .find(|i| json!(i.id) == before["id"])
            .unwrap();
        assert_eq!(item.due_repeat, *rule, "{before}");
        assert_eq!(json!(item.due), before["due"]);
        assert_eq!(item.done, before["done"].as_bool().unwrap());
        assert_eq!(item.revision, 4);
        assert!(item.completions.is_empty());
        let mut restored = item.clone();
        if n == 3 {
            restored.plans = serde_json::from_value(undo[0][3]["value"]["plans"].clone()).unwrap();
        }
        let inverse = &stored[0][n]["value"];
        assert!(inverse.get("monthly").is_none() && inverse.get("month_anchor").is_none());
        let inverse: Item = serde_json::from_value(inverse.clone()).unwrap();
        assert_eq!(inverse, restored);
        assert_eq!(stored[0][n]["revision"], 5);
    }
    let rest = cases.len();
    assert_eq!(stored[0][rest], undo[0][rest]);
    assert_eq!(stored[0][rest + 1], undo[0][rest + 1]);
    assert_eq!(stored[1], undo[1]);
}

#[test]
fn a_yearly_anchor_can_only_hide_february_29() {
    let mut p = Plans::with(
        "2027-01-01T10:00:00Z",
        repeating("2027-01-31", DueRepeat::Yearly { day: 31 }),
    );
    for (due, anchor) in [("2027-04-30", 31), ("2027-02-28", 30), ("2028-02-29", 31)] {
        assert_eq!(
            p.refuse(
                "set_due_date",
                json!({"due":due,"due_repeat":{"every":"yearly","day":anchor}})
            ),
            "invalid_input"
        );
    }
    p.edit("set_due_date", json!({"due":"2027-04-30"}));
    assert_eq!(p.item().due_repeat, Some(DueRepeat::Yearly { day: 30 }));
    p.edit("set_due_date", json!({"due":"2027-02-28"}));
    assert_eq!(p.item().due_repeat, Some(DueRepeat::Yearly { day: 28 }));
    p.edit(
        "set_due_date",
        json!({"due":"2027-02-28","due_repeat":{"every":"yearly","day":29}}),
    );
    assert_eq!(
        time::next_due(p.item(), day("2028-01-01")),
        Some(day("2028-02-29"))
    );
}

#[test]
fn reopening_an_open_repeating_task_always_requires_delete_completion() {
    let mut p = Plans::with(
        "2027-01-01T23:30:00Z",
        repeating("2027-01-01", DueRepeat::Daily {}),
    );
    p.allow(&["reopen_task", "complete_task"]);
    assert_eq!(p.refuse("reopen_task", json!({})), "forbidden");
    assert_eq!(
        p.refuse("complete_task", json!({"completed_on":"2027-01-02"})),
        "invalid_input"
    );
    p.edit("complete_task", json!({}));
    assert_eq!(p.refuse("reopen_task", json!({})), "forbidden");
}

#[test]
fn a_changed_rule_does_not_recount_a_manually_replaced_deadline() {
    let mut p = Plans::with(
        "2027-01-01T23:30:00Z",
        repeating("2027-01-01", DueRepeat::Daily {}),
    );
    p.edit("complete_task", json!({}));
    p.allow(&["set_due_date", "set_recurrence", "update_completion"]);
    let id = p.item().completions[0].id;
    p.edit(
        "set_due_date",
        json!({"due":"2027-01-08","due_repeat":{"every":"after_completion","days":7}}),
    );
    assert_eq!(
        p.refuse(
            "update_completion",
            json!({"completed_on":"2027-01-02","completion_id":id})
        ),
        "invalid_input"
    );
    for date in ["2027-01-01", "2026-12-31"] {
        p.edit(
            "update_completion",
            json!({"completed_on":date,"completion_id":id}),
        );
        assert_eq!(p.item().due, Some(day("2027-01-08")));
        assert_eq!(p.item().completions[0].next_due, day("2027-01-02"));
    }
}

#[tokio::test]
async fn stored_yearly_month_ends_survive_restore_and_unrelated_writes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("stored.sqlite");
    let backup = dir.path().join("backup.sqlite");
    let target = dir.path().join("restored.sqlite");
    let db = Database::open(&path, chrono_tz::UTC).await.unwrap();
    let inbox: String = sqlx::query_scalar("SELECT id FROM lists")
        .fetch_one(&db.pool)
        .await
        .unwrap();
    let cases = [
        ("2027-02-28", 31, 29, "2028-02-29"),
        ("2028-02-29", 30, 29, "2029-02-28"),
        ("2027-04-30", 31, 30, "2028-04-30"),
        ("2027-02-28", 28, 28, "2028-02-28"),
    ];
    for (index, (due, anchor, _, _)) in cases.iter().enumerate() {
        let id = Uuid::from_u128(100 + index as u128);
        let row = json!({"id":id,"title":"Old deadline","revision":1,"list":inbox,"due":due,
            "due_repeat":{"every":"yearly","day":anchor}});
        sqlx::query("INSERT INTO items(id,body) VALUES(?,?)")
            .bind(id.to_string())
            .bind(row.to_string())
            .execute(&db.pool)
            .await
            .unwrap();
    }
    db.backup(&backup).await.unwrap();
    Database::restore(&backup, &target).await.unwrap();
    let restored = Database::open(&target, chrono_tz::UTC).await.unwrap();
    for db in [db, restored] {
        let mut tx = db.write().await.unwrap();
        let snap = db.snapshot(&mut tx).await.unwrap();
        let mut p = Plans::new("2027-01-01T00:00:00Z");
        p.data = (*snap.data).clone();
        p.call(
            "create_task",
            json!({"list_id":inbox,"title":"Unrelated task"}),
        );
        for (item, (due, _, canonical, next)) in p.data.items.iter().zip(cases) {
            assert_eq!(item.due, Some(day(due)));
            assert_eq!(item.due_repeat, Some(DueRepeat::Yearly { day: canonical }));
            assert_eq!(
                time::next_due(item, day(due).succ_opt().unwrap()),
                Some(day(next))
            );
        }
    }
}

#[test]
fn yearly_month_end_normalization_rejects_a_bad_day_or_date() {
    for (due, anchor) in [
        ("2027-02-28", 32),
        ("2028-02-28", 31),
        ("2027-04-29", 31),
        ("2027-02-28", 27),
        ("2027-01-31", 0),
    ] {
        let stored = repeating(due, DueRepeat::Yearly { day: anchor });
        let decoded: Item = serde_json::from_value(json!(stored)).unwrap();
        assert_eq!(decoded, stored);
        assert!(time::validate_item(&decoded).is_err());
    }
}

#[test]
fn a_recorded_owner_batch_uses_the_same_yearly_month_end_as_saved_items() {
    for (due, anchor, expected) in [
        ("2027-02-28", 31, Some(29)),
        ("2027-04-30", 31, Some(30)),
        ("2027-02-28", 32, None),
        ("2028-02-28", 31, None),
    ] {
        let mut p = Plans::with(
            "2027-01-01T00:00:00Z",
            repeating("2027-01-31", DueRepeat::Yearly { day: 31 }),
        );
        let args = json!({"id":TASK,"expected_revision":5,"due":due,"due_repeat":{"every":"yearly","day":anchor}});
        let batch = json!({"steps":[{"name":"set_due_date","arguments":args}]});
        let result = planner::batch::run(&mut p.data, &p.ctx, batch);
        if let Some(day) = expected {
            result.unwrap();
            assert_eq!(p.item().due_repeat, Some(DueRepeat::Yearly { day }));
        } else {
            assert_eq!(result.unwrap_err().code, "invalid_input");
        }
    }
}

#[test]
fn a_delayed_phone_move_keeps_its_calendar_even_if_the_server_updated_first() {
    for (anchor, expected) in [(None, 29), (Some(28), 28), (Some(29), 29)] {
        let mut p = Plans::with(
            "2027-01-01T00:00:00Z",
            repeating("2027-01-31", DueRepeat::Yearly { day: 31 }),
        );
        let mut args = json!({"id":TASK,"expected_revision":5,"due":"2027-02-28"});
        if let Some(day) = anchor {
            args["due_repeat"] = json!({"every":"yearly","day":day});
        }
        let batch = json!({"steps":[{"name":"set_due_date","arguments":args}]});
        planner::batch::run(&mut p.data, &p.ctx, batch).unwrap();
        assert_eq!(
            p.item().due_repeat,
            Some(DueRepeat::Yearly { day: expected })
        );
        assert_eq!(
            time::next_due(p.item(), day("2028-01-01")),
            Some(day(&format!("2028-02-{expected}")))
        );
    }
}
