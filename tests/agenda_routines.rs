//! Dated Day lists, agent queries and live alarms for an untimed repeat.
use chrono::{DateTime, Duration, NaiveDate, Utc};
use planner::{
    batch, changes, commands,
    model::{Data, Item, List, Plan},
    queries,
    registry::{Context, tool},
    time,
};
use serde_json::{Value, json};
use uuid::Uuid;

fn id(n: u128) -> Uuid {
    Uuid::from_u128(n)
}
fn date(n: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2027, 3, n).unwrap()
}
fn utc(s: &str) -> DateTime<Utc> {
    s.parse().unwrap()
}
fn task(n: u128, title: &str, plan: Plan) -> Item {
    Item {
        id: id(n),
        list: id(1),
        title: title.into(),
        revision: 1,
        plans: vec![Plan {
            id: id(n + 100),
            revision: 1,
            order: n as i64,
            minutes: 60,
            ..plan
        }],
        ..Item::default()
    }
}
fn fixture() -> (Data, Context) {
    let data = Data {
        lists: vec![List {
            id: id(1),
            name: "Home".into(),
            revision: 1,
            ..List::default()
        }],
        items: vec![task(
            2,
            "Replace cat water",
            Plan {
                day: date(12),
                repeat: Some("daily".into()),
                alert: "08:00".into(),
                ..Plan::default()
            },
        )],
        settings: [("zone".to_owned(), json!("America/New_York"))].into(),
        ..Data::default()
    };
    changes::validate(&data).unwrap();
    let ctx = Context {
        now: utc("2027-03-14T11:00:00Z"),
        seq: 1,
        epoch: id(500),
        grants: None,
    };
    (data, ctx)
}

fn read(d: &Data, c: &Context, name: &str, args: Value) -> Value {
    let schema = tool(name).unwrap();
    schema.validate_input(&args).unwrap();
    let result = queries::run(name, args, d, c).unwrap();
    schema.validate_output(&result).unwrap();
    result
}

#[test]
fn day_reads_and_agenda_use_the_occurrence_order_without_a_new_plan() {
    let (mut data, c) = fixture();
    data.items.push(task(
        3,
        "Dishes",
        Plan {
            day: date(13),
            repeat: Some("daily".into()),
            ..Plan::default()
        },
    ));
    commands::run(
        "reorder_day_entry",
        json!({"id":id(103),"expected_revision":1,"occurrence":date(14),"before":id(102)}),
        &mut data,
        &c,
    )
    .unwrap();
    changes::validate(&data).unwrap();
    let occ = format!("{}@{}", id(103), date(14));
    let changed = read(&data, &c, "get_day_entry", json!({"id":occ}));
    let schedule = &changed["schedule"];
    assert_eq!(schedule["plan_id"], json!(id(103)));
    assert_eq!(schedule["repeat"], "daily");
    assert_eq!(schedule["skip"], json!([]));
    assert!(schedule["order"].as_i64().unwrap() < 2);
    for (name, mut args) in [
        ("get_day_list", json!({})),
        ("get_day_list", json!({"sort":"manual"})),
        ("get_calendar", json!({})),
        ("query_view", json!({"layout":"agenda"})),
    ] {
        args["from"] = json!(date(13));
        args["to"] = json!(date(15));
        let result = read(&data, &c, name, args);
        let rows = result["rows"].as_array().unwrap();
        let ids: Vec<_> = rows.iter().map(|r| &r["item_id"]).collect();
        assert_eq!(
            json!(ids),
            json!([id(2), id(3), id(3), id(2), id(2), id(3)]),
            "{name}"
        );
        assert_eq!(rows[2]["schedule"], *schedule);
        assert_eq!(rows[1]["schedule"]["order"], 3);
        assert_eq!(rows[5]["schedule"]["order"], 3);
    }
}

#[test]
fn one_check_marks_one_untimed_row_without_closing_the_task() {
    let (mut data, c) = fixture();
    data.items.push(task(
        3,
        "Other",
        Plan {
            day: date(14),
            ..Plan::default()
        },
    ));
    let occ = format!("{}@{}", id(102), date(14));
    let original = read(&data, &c, "get_day_entry", json!({"id":occ}));
    assert_eq!(original["schedule"]["routine"], true);
    assert_eq!(original["schedule"]["occurrence_id"], occ);
    assert_eq!(original["schedule"]["day"], json!(date(14)));
    assert_eq!(original["schedule"]["series_start"], json!(date(12)));
    let alert = read(&data, &c, "list_reminders", json!({"date":"today"}))["rows"][0]["id"].clone();
    commands::run(
        "finish_day_entry",
        json!({
            "id":id(102),"expected_revision":1,"occurrence":date(14),"exception_id":id(104)
        }),
        &mut data,
        &c,
    )
    .unwrap();
    changes::validate(&data).unwrap();
    let day = read(&data, &c, "get_day_list", json!({}));
    assert_eq!(day["rows"][0]["item_id"], json!(id(2)));
    assert_eq!(day["rows"][0]["done"], true);
    assert_eq!(day["rows"][0]["schedule"]["routine"], true);
    assert_eq!(day["rows"][0]["schedule"]["finished"], true);
    assert_eq!(day["rows"][0]["schedule"]["repeat"], Value::Null);
    assert_eq!(
        read(&data, &c, "get_task", json!({"id":id(2)}))["done"],
        false
    );
    assert_eq!(
        queries::run("get_day_entry", json!({"id":occ}), &data, &c)
            .unwrap_err()
            .code,
        "not_found"
    );
    assert_eq!(
        queries::run("get_reminder", json!({"id":alert}), &data, &c)
            .unwrap_err()
            .code,
        "not_found"
    );
    let agenda = read(&data, &c, "query_view", json!({"layout":"agenda"}));
    assert_eq!(agenda["rows"][0]["item_id"], json!(id(3)));
    assert_eq!(agenda["rows"][1]["done"], true);
    assert_eq!(
        read(&data, &c, "get_day_list", json!({"date":"tomorrow"}))["rows"][0]["done"],
        false
    );
    let history = read(
        &data,
        &c,
        "get_day_list",
        json!({
            "from":date(12),"to":date(15),"status":"completed","recurring":true
        }),
    );
    assert_eq!(history["rows"].as_array().unwrap().len(), 1);
    assert_eq!(history["rows"][0]["id"], json!(id(104)));
    assert_eq!(
        read(&data, &c, "list_tasks", json!({"status":"completed"}))["rows"],
        json!([])
    );
    let search = read(
        &data,
        &c,
        "search",
        json!({"date":"today","kinds":["day_entry"],"text":"routine completed"}),
    );
    assert_eq!(search["rows"], history["rows"]);
    let limited = Context {
        grants: Some(["get_day_list".to_owned()].into()),
        ..c
    };
    let restricted = read(&data, &limited, "get_day_list", json!({}));
    assert_eq!(restricted["rows"][0]["schedule"]["finished"], true);
    assert!(restricted["rows"][0].get("done").is_none());
    assert!(restricted["rows"][0]["schedule"].get("missed").is_none());
}

#[test]
fn agenda_checks_each_session_independently_of_the_day_routine() {
    let (mut data, ctx) = fixture();
    data.items[0].plans.push(Plan {
        id: id(103),
        day: date(13),
        repeat: Some("daily".into()),
        revision: 1,
        minutes: 60,
        start: Some(600),
        ..Plan::default()
    });
    commands::run(
        "finish_day_entry",
        json!({
            "id":id(102),"expected_revision":1,"occurrence":date(14),"exception_id":id(104)
        }),
        &mut data,
        &ctx,
    )
    .unwrap();
    changes::validate(&data).unwrap();
    let agenda = |c: &Context, args| read(&data, c, "query_view", args)["rows"].clone();
    let today = agenda(&ctx, json!({"layout":"agenda"}));
    assert_eq!(today.as_array().unwrap().len(), 1);
    assert_eq!(today[0]["kind"], "session");
    assert_eq!(today[0]["done"], false);
    assert_eq!(today[0]["schedule"]["finished"], false);
    assert_eq!(
        agenda(&ctx, json!({"layout":"agenda","status":"open"})),
        today
    );
    assert_eq!(
        agenda(&ctx, json!({"layout":"agenda","status":"completed"})),
        json!([])
    );
    assert_eq!(
        read(&data, &ctx, "get_day_list", json!({}))["rows"][0]["done"],
        true
    );

    commands::run(
        "finish_session",
        json!({"id":id(103),"expected_revision":1,"occurrence":date(14),"exception_id":id(105)}),
        &mut data,
        &ctx,
    )
    .unwrap();
    changes::validate(&data).unwrap();
    let agenda = |c: &Context, args| read(&data, c, "query_view", args)["rows"].clone();
    let today = agenda(&ctx, json!({"layout":"agenda"}));
    assert_eq!(today[0]["done"], true);
    assert_eq!(today[0]["schedule"]["finished"], true);
    assert_eq!(
        agenda(
            &ctx,
            json!({"from":date(13),"to":date(15),"status":"completed","text":"done"})
        ),
        today
    );
    assert_eq!(
        agenda(&ctx, json!({"layout":"agenda","status":"open"})),
        json!([])
    );
    assert_eq!(agenda(&ctx, json!({"date":"tomorrow"}))[0]["done"], false);
    let sessions = json!({"date":"today","kinds":["session"]});
    let calendar = read(&data, &ctx, "get_calendar", sessions.clone());
    assert_eq!(calendar["rows"][0]["done"], false);
    assert_eq!(calendar["rows"][0]["schedule"]["finished"], true);
    assert_eq!(
        read(&data, &ctx, "list_sessions", sessions.clone())["rows"],
        calendar["rows"]
    );
    let mut limited = Context {
        grants: Some(
            ["list_tasks", "list_sessions", "query_view"]
                .map(str::to_owned)
                .into(),
        ),
        ..ctx
    };
    assert_eq!(agenda(&limited, sessions.clone())[0]["done"], true);
    limited.grants.as_mut().unwrap().remove("list_tasks");
    assert!(agenda(&limited, sessions)[0].get("done").is_none());
}

#[test]
fn a_finished_session_does_not_reveal_the_same_dates_unchecked_day_entry_in_open() {
    let (mut data, ctx) = fixture();
    data.items[0].plans.push(Plan {
        id: id(103),
        day: date(14),
        revision: 1,
        start: Some(600),
        minutes: 60,
        finished: true,
        ..Plan::default()
    });
    let agenda = |args| read(&data, &ctx, "query_view", args)["rows"].clone();
    assert_eq!(
        agenda(json!({"layout":"agenda","status":"open"})),
        json!([])
    );
    assert_eq!(
        agenda(json!({"layout":"agenda","status":"completed"}))[0]["kind"],
        "session"
    );
    assert_eq!(
        agenda(json!({"layout":"agenda","kinds":["day_entry"],"status":"open"}))[0]["kind"],
        "day_entry"
    );
}

#[test]
fn unchecked_routines_even_after_clock_edits_are_history_not_backlog() {
    let (mut data, c) = fixture();
    let root = &mut data.items[0].plans[0];
    root.day = "1900-01-01".parse().unwrap();
    root.until = Some(date(13));
    data.items.push(task(
        3,
        "One-off",
        Plan {
            day: date(13),
            ..Plan::default()
        },
    ));
    commands::run(
        "set_reminder",
        json!({
            "source":"plan","id":id(102),"expected_revision":1,"clock":"07:30",
            "occurrence":date(12),"scope":"once","exception_id":id(104)
        }),
        &mut data,
        &c,
    )
    .unwrap();
    changes::validate(&data).unwrap();
    let past = read(
        &data,
        &c,
        "get_day_list",
        json!({"from":date(12),"to":date(13),"item_id":id(2)}),
    );
    for row in past["rows"].as_array().unwrap() {
        assert_eq!(row["schedule"]["routine"], true);
        assert_eq!(row["schedule"]["missed"], false);
        assert_eq!(row["done"], false);
    }
    assert_eq!(past["rows"][0]["schedule"]["timing"]["configured"], "07:30");
    assert_eq!(past["rows"][1]["schedule"]["timing"]["configured"], "08:00");
    assert!(data.items[0].plans.iter().all(|p| !time::missed(
        &data,
        &data.items[0],
        p,
        p.day,
        c.now
    )));
    let missed = read(&data, &c, "query_view", json!({"layout":"missed"}));
    assert_eq!(missed["from"], json!(date(13)));
    assert_eq!(missed["rows"].as_array().unwrap().len(), 1);
    assert_eq!(missed["rows"][0]["id"], json!(id(103)));
    assert_eq!(
        read(
            &data,
            &c,
            "list_tasks",
            json!({"missed":true,"item_id":id(2)})
        )["rows"],
        json!([])
    );
    let search = read(
        &data,
        &c,
        "search",
        json!({"missed":false,"status":"open","kinds":["day_entry"],"item_id":id(2)}),
    );
    assert_eq!(search["rows"].as_array().unwrap().len(), 2);
    assert_eq!(
        read(&data, &c, "list_tasks", json!({"placement":"upcoming"}))["rows"],
        json!([])
    );
}

#[test]
fn local_day_reminders_survive_dst_and_changes_only_touch_one_date() {
    let (mut data, c) = fixture();
    let from = utc("2027-03-13T00:00:00Z");
    let through = utc("2027-03-15T23:00:00Z");
    let before = time::alarms(&data, from, through);
    assert_eq!(before.len(), 3);
    assert_eq!(before[0].at, utc("2027-03-13T13:00:00Z").timestamp_millis());
    assert_eq!(before[1].at, utc("2027-03-14T12:00:00Z").timestamp_millis());
    commands::run(
        "delete_reminder",
        json!({
            "source":"plan","id":id(102),"expected_revision":1,"occurrence":date(14),"scope":"once",
            "exception_id":id(104)
        }),
        &mut data,
        &c,
    )
    .unwrap();
    changes::validate(&data).unwrap();
    let after = time::alarms(&data, from, through);
    assert_eq!(after, [before[0].clone(), before[2].clone()]);
}

#[test]
fn yesterday_does_not_ring_after_midnight_except_for_an_explicit_snooze() {
    let (mut data, mut c) = fixture();
    c.now = utc("2027-03-14T05:03:00Z");
    data.items[0].plans[0].alert = "23:55".into();
    let from = c.now - Duration::minutes(15);
    let through = c.now + Duration::days(1);
    let schedule = time::alarms(&data, from, through);
    assert_eq!(schedule.len(), 2);
    let prior = &schedule[0];
    let active = vec![prior.id.clone()];
    let refresh = |d: &Data, from| time::alarms_with_active(d, from, through, &active, c.now);
    assert_eq!(refresh(&data, from), [schedule[1].clone()]);
    assert_eq!(refresh(&data, c.now), [schedule[1].clone()]);
    let check = |at| {
        json!({
            "alert":{"id":prior.id,"at":at},
            "steps":[{"name":"finish_day_entry","arguments":{
                "id":id(102),"occurrence":date(13),"expected_revision":1,"exception_id":id(104)
            }}]
        })
    };
    assert_eq!(
        batch::run(&mut data, &c, check(prior.at)).unwrap_err().code,
        "stale_alert"
    );
    let later = c.now - Duration::minutes(1);
    time::set_override(&mut data, &prior.id, Some(later), 5).unwrap();
    let current = refresh(&data, c.now);
    assert_eq!(current.len(), 2);
    assert_eq!(current[0].id, prior.id);
    assert_eq!(current[0].at, later.timestamp_millis());
    batch::run(&mut data, &c, check(later.timestamp_millis())).unwrap();
    assert_eq!(refresh(&data, c.now), [schedule[1].clone()]);
}

#[test]
fn session_only_query_cannot_infer_a_private_routine_check_from_the_history_start() {
    let (mut data, c) = fixture();
    data.items[0].plans.push(Plan {
        id: id(103),
        day: date(2),
        revision: 1,
        minutes: 60,
        start: Some(600),
        ..Plan::default()
    });
    let ctx = Context {
        grants: Some(
            [
                "list_tasks".to_owned(),
                "list_sessions".to_owned(),
                "query_view".to_owned(),
            ]
            .into(),
        ),
        ..c.clone()
    };
    let missed = |d: &Data| {
        read(
            d,
            &ctx,
            "query_view",
            json!({"layout":"missed","status":"completed","kinds":["session"]}),
        )
    };
    let before = missed(&data);
    commands::run(
        "finish_day_entry",
        json!({
            "id":id(102),"expected_revision":1,"occurrence":date(14),"exception_id":id(104)
        }),
        &mut data,
        &c,
    )
    .unwrap();
    changes::validate(&data).unwrap();
    assert_eq!(missed(&data), before);
}
