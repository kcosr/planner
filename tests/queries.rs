//! Read every planning feature through the same contract checked by HTTP and MCP.
use chrono::{Duration, NaiveDate};
use planner::{
    model::{Data, DueRepeat, FocusOnOpen, Item, List, Plan, Result, Tag, View},
    queries,
    registry::{Context, tool},
    time,
};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashSet};
use uuid::Uuid;
fn id(n: u128) -> Uuid {
    Uuid::from_u128(n)
}
fn day(s: &str) -> NaiveDate {
    s.parse().unwrap()
}
fn plan(n: u128, d: &str, m: Option<i32>) -> Plan {
    Plan {
        id: id(n),
        revision: 4,
        day: day(d),
        start: m,
        minutes: 60,
        order: n as i64,
        ..Default::default()
    }
}
fn task(n: u128, title: &str, list: u128, plans: Vec<Plan>) -> Item {
    Item {
        id: id(n),
        revision: 5,
        title: title.to_owned(),
        list: id(list),
        plans,
        order: n as i64,
        ..Default::default()
    }
}
fn fixture() -> (Data, Context) {
    let mut data = Data {
        lists: ["Atlas", "Operations", "Home"]
            .into_iter()
            .enumerate()
            .map(|(j, s)| List {
                id: id(j as u128 + 1),
                revision: 1,
                name: s.into(),
                order: j as i64,
                ..Default::default()
            })
            .collect(),
        tags: ["design", "launch", "alt"]
            .into_iter()
            .enumerate()
            .map(|(j, s)| Tag {
                id: id(j as u128 + 5),
                revision: 1,
                name: s.into(),
            })
            .collect(),
        views: vec![
            View {
                id: id(8),
                revision: 1,
                name: "Work".into(),
                lists: vec![id(1), id(2)],
                ..Default::default()
            },
            View {
                id: id(9),
                revision: 2,
                name: "Design".into(),
                lists: vec![],
                tags_all: vec![id(5)],
                ..Default::default()
            },
        ],
        settings: [
            ("zone".into(), json!("America/New_York")),
            ("defaults".into(), json!("15,0")),
        ]
        .into_iter()
        .collect(),
        ..Default::default()
    };
    let mut brief = task(
        11,
        "Launch brief",
        1,
        vec![
            Plan {
                finished: true,
                ..plan(31, "2027-01-11", Some(765))
            },
            Plan {
                minutes: 90,
                ..plan(32, "2027-01-13", Some(690))
            },
            Plan {
                minutes: 90,
                ..plan(33, "2027-01-14", Some(840))
            },
        ],
    );
    brief.due = Some(day("2027-01-15"));
    brief.due_alert = "on".into();
    brief.tags = vec![id(5), id(6)];
    brief.focus = true;
    let mut day_task = task(12, "Send mockups", 1, vec![plan(34, "2027-01-13", None)]);
    day_task.plans[0].alert = "14:00".into();
    let mut meeting = task(
        13,
        "Launch review",
        1,
        vec![plan(35, "2027-01-13", Some(540))],
    );
    meeting.event = true;
    meeting.notes = "sensitive appointment".into();
    let mut dentist = task(14, "Dentist", 3, vec![plan(36, "2027-01-13", Some(780))]);
    dentist.event = true;
    let mut retained = task(15, "Draft FAQ", 1, vec![]);
    retained.due = Some(day("2027-01-17"));
    retained.tags = vec![id(5)];
    let mut other = task(16, "Review onboarding checklist", 2, vec![]);
    other.tags = vec![id(5), id(7)];
    let mut home = task(17, "Home project", 3, vec![]);
    home.tags = vec![id(5)];
    data.items = vec![brief, day_task, meeting, dentist, other, home, retained];
    let ctx = Context {
        now: "2027-01-13T16:15:00Z".parse().unwrap(),
        seq: 5,
        epoch: id(1000),
        grants: None,
    };
    (data, ctx)
}
fn run(data: &Data, ctx: &Context, name: &str, args: Value) -> Result<Value> {
    let schema = tool(name).unwrap();
    schema.validate_input(&args)?;
    let result = queries::run(name, args, data, ctx);
    let value = match &result {
        Ok(value) => value.clone(),
        Err(err) => json!({"error":err}),
    };
    schema
        .validate_output(&value)
        .unwrap_or_else(|e| panic!("{e:?} for {name}: {value}"));
    result
}
fn read(data: &Data, c: &Context, name: &str, args: Value) -> Value {
    run(data, c, name, args).unwrap_or_else(|e| panic!("{name} {e:?}"))
}
fn titles(v: &Value) -> Vec<&str> {
    v["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["title"].as_str().unwrap())
        .collect()
}
fn restricted(c: &Context, names: &[&str]) -> Context {
    Context {
        grants: Some(names.iter().copied().map(String::from).collect()),
        ..c.clone()
    }
}

#[test]
fn agenda_hides_only_same_task_and_date_entries_with_visible_sessions_before_paging() {
    let (mut data, c) = fixture();
    let task = data.items.iter_mut().find(|i| i.id == id(12)).unwrap();
    task.plans.extend([
        plan(50, "2027-01-14", None),
        plan(51, "2027-01-15", None),
        Plan {
            repeat: Some("daily".into()),
            skip: vec![day("2027-01-14")],
            ..plan(52, "2027-01-13", Some(540))
        },
        plan(53, "2027-01-13", Some(660)),
    ]);
    let agenda = read(
        &data,
        &c,
        "query_view",
        json!({"item_id":id(12), "from":"today","to":"2027-01-15"}),
    );
    let ids = |page: &Value| {
        page["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["schedule"]["plan_id"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&agenda), [52, 53, 50, 52].map(|n| json!(id(n))));
    // A Day-only query must still check for a real session. An explicit
    // Day plan ID cannot override a session on the same date.
    let filtered = |args| ids(&read(&data, &c, "query_view", args));
    assert_eq!(
        filtered(
            json!({"item_id":id(12), "from":"today","to":"2027-01-15", "has_time_slot":false})
        ),
        [json!(id(50))]
    );
    assert_eq!(
        filtered(json!({"item_id":id(12), "has_time_slot":true})),
        [json!(id(52)), json!(id(53))]
    );
    assert!(
        filtered(json!({"plan_id":id(34),"kinds":["day_entry"],"has_time_slot":false})).is_empty()
    );
    let page = read(
        &data,
        &c,
        "query_view",
        json!({"item_id":id(12),"layout":"agenda","limit":1}),
    );
    assert_eq!(ids(&page), [json!(id(52))]);
    let next = read(
        &data,
        &c,
        "query_view",
        json!({"item_id":id(12),"layout":"agenda","limit":1,"cursor":page["next_cursor"]}),
    );
    assert_eq!(ids(&next), [json!(id(53))]);
    assert!(next["next_cursor"].is_null());
    let day_only = restricted(&c, &["query_view", "get_day_list"]);
    let filtered = read(
        &data,
        &day_only,
        "query_view",
        json!({"kinds":["day_entry"],"layout":"agenda"}),
    );
    assert_eq!(ids(&filtered), [json!(id(34))]);
    assert_eq!(
        ids(&read(&data, &c, "get_day_list", json!({}))),
        [json!(id(34))]
    );
    assert_eq!(
        ids(&read(&data, &c, "get_calendar", json!({"item_id": id(12)}))),
        [json!(id(34)), json!(id(52)), json!(id(53))]
    );
}

#[test]
fn saved_slot_rules_use_unfinished_work_in_lists_and_the_original_date_on_the_calendar() {
    let (mut data, c) = fixture();
    let (yesterday, today, tomorrow) = ("2027-01-12", "2027-01-13", "2027-01-14");
    data.views[0].has_time_slot = Some(true);
    data.views[1].has_time_slot = Some(false);
    data.views[1].tags_all.clear();
    data.views[1].lists = data.views[0].lists.clone();
    data.items = vec![
        task(11, "Missed call", 1, vec![plan(31, yesterday, Some(900))]),
        task(
            12,
            "Later",
            1,
            vec![plan(32, today, None), plan(33, tomorrow, Some(600))],
        ),
        task(
            13,
            "Done slot",
            1,
            vec![Plan {
                finished: true,
                ..plan(34, yesterday, Some(750))
            }],
        ),
        task(
            14,
            "Both",
            1,
            vec![plan(35, today, None), plan(36, today, Some(800))],
        ),
        task(15, "Missed errand", 1, vec![plan(37, yesterday, None)]),
    ];
    let query = |args| read(&data, &c, "query_view", args);
    assert_eq!(
        titles(&query(json!({"view":"Work"}))),
        ["Missed call", "Later", "Both"]
    );
    assert_eq!(
        titles(&query(json!({"view":"Design"}))),
        ["Done slot", "Missed errand"]
    );
    assert_eq!(
        titles(&query(json!({"view":"Work","layout":"missed"}))),
        ["Missed call"]
    );
    assert_eq!(
        titles(&query(json!({"view":"Design","layout":"missed"}))),
        ["Missed errand"]
    );
    assert_eq!(
        titles(&query(
            json!({"view":"Work","layout":"agenda","date":yesterday})
        )),
        ["Done slot", "Missed call"]
    );
    assert_eq!(
        titles(&query(
            json!({"view":"Design","layout":"agenda","date":today})
        )),
        ["Later"]
    );
    assert_eq!(
        titles(&query(
            json!({"view":"Work","layout":"calendar","from":today,"to":tomorrow})
        )),
        ["Both", "Later"]
    );
    assert_eq!(
        titles(&read(
            &data,
            &c,
            "get_calendar",
            json!({"view":"Design","from":today,"to":tomorrow})
        )),
        ["Later"]
    );
    assert_eq!(
        titles(&read(&data, &c, "get_day_list", json!({"view":"Work"}))),
        ["Both"]
    );
    assert_eq!(
        titles(&read(
            &data,
            &c,
            "list_tasks",
            json!({"view":"Work","placement":"no_upcoming"})
        )),
        ["Missed call"]
    );
    assert!(
        run(
            &data,
            &c,
            "query_view",
            json!({"view":"Work","has_time_slot":false})
        )
        .is_err()
    );
    let no_sessions = restricted(
        &c,
        &["query_view", "list_lists", "list_tasks", "list_views"],
    );
    assert_eq!(
        run(&data, &no_sessions, "query_view", json!({"view":"Design"}))
            .unwrap_err()
            .code,
        "forbidden"
    );
}

#[test]
fn time_slot_filters_require_only_the_sources_they_read() {
    let (mut data, c) = fixture();
    // The Day task has a reminder today, but its only session is tomorrow.
    data.items[1].plans.push(plan(48, "2027-01-14", Some(600)));
    let query = |ctx: &Context, args| run(&data, ctx, "query_view", args);
    let day = restricted(&c, &["query_view", "get_day_list"]);
    let no_time = json!({"has_time_slot":false});
    assert_eq!(query(&day, no_time.clone()).unwrap_err().code, "forbidden");
    let tasks = restricted(&c, &["query_view", "get_day_list", "list_sessions"]);
    assert_eq!(titles(&query(&tasks, no_time).unwrap()), ["Send mockups"]);
    let timed = json!({"layout":"agenda","has_time_slot":true});
    assert_eq!(query(&tasks, timed.clone()).unwrap_err().code, "forbidden");
    let calendar = restricted(&c, &["query_view", "list_events", "list_sessions"]);
    assert_eq!(
        titles(&query(&calendar, timed).unwrap()),
        ["Launch review", "Launch brief", "Dentist"]
    );
    let sessions = restricted(&c, &["query_view", "list_sessions"]);
    assert_eq!(
        titles(&query(&sessions, json!({"has_time_slot":true,"kinds":["session"]})).unwrap()),
        ["Launch brief"]
    );
    assert_eq!(
        titles(
            &query(
                &c,
                json!({"has_time_slot":true,"view":"Work","no_estimate":true})
            )
            .unwrap()
        ),
        ["Launch brief"]
    );
    for invalid in [
        json!({"layout":"tasks","has_time_slot":false}),
        json!({"layout":"calendar","has_time_slot":true}),
        json!({"has_time_slot":true,"kinds":["day_entry"]}),
        json!({"has_time_slot":false,"kinds":["session"]}),
    ] {
        assert_eq!(query(&c, invalid).unwrap_err().code, "invalid_input");
    }
    assert!(run(&data, &c, "list_tasks", json!({"has_time_slot":false})).is_err());
}

#[test]
fn three_reference_queries_match_the_owners_lists_agenda_and_search() {
    let (d, c) = fixture();
    let before = d.clone();
    let q = read(
        &d,
        &c,
        "list_tasks",
        json!({"view":"Work","tags_all":["design"],"status":"open","placement":"none"}),
    );
    assert_eq!(titles(&q), ["Draft FAQ", "Review onboarding checklist"]);
    assert_eq!(
        q["rows"][0]["due"], "2027-01-17",
        "a deadline is not a placement"
    );
    let a = read(
        &d,
        &c,
        "query_view",
        json!({"view":"Work","date":"2027-01-13","layout":"agenda"}),
    );
    assert_eq!(
        titles(&a),
        ["Send mockups", "Launch review", "Launch brief"]
    );
    let s = read(
        &d,
        &c,
        "search",
        json!({"text":"Launch brief","kinds":["task","session"]}),
    );
    assert_eq!(titles(&s), vec!["Launch brief"; 4]);
    assert_eq!(s["rows"][0]["kind"], "task");
    let mut found = HashSet::new();
    for row in s["rows"].as_array().unwrap() {
        assert_eq!(row["item_id"], json!(id(11)));
        assert!(found.insert(row["id"].clone()));
    }
    assert_eq!(d, before);
}

#[test]
fn agent_queries_only_narrow_to_stars_for_an_on_default() {
    let (mut data, ctx) = fixture();
    let query = |data: &Data| read(data, &ctx, "query_view", json!({"view":"Work"}));
    let all = query(&data);
    assert!(titles(&all).len() > 1);
    data.views[0].focus_on_open = FocusOnOpen::On;
    assert_eq!(titles(&query(&data)), ["Launch brief"]);
    data.views[0].focus_on_open = FocusOnOpen::Off;
    assert_eq!(titles(&query(&data)), titles(&all));
    let err = run(&data, &ctx, "query_view", json!({"view":"Focus"})).unwrap_err();
    assert!(err.message.contains("starred: true"));
}

#[test]
fn saved_view_intersection_and_independent_tag_filters() {
    let (d, c) = fixture();
    let v = read(&d, &c, "get_view", json!({"id":"work"}));
    assert_eq!(v["view"]["source"], "saved");
    assert_eq!(v["view"]["lists"][0]["name"], "Atlas");
    assert_eq!(v["view"]["lists"][1]["name"], "Operations");
    let a = read(
        &d,
        &c,
        "list_tasks",
        json!({"view":v["id"],"tags_all":["#Design"],"tags_any":["launch","alt"],"tags_none":[id(7)]}),
    );
    assert_eq!(titles(&a), ["Launch brief"]);
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "query_view",
            json!({"view":"Everything","starred":true})
        )),
        ["Launch brief"]
    );
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "query_view",
            json!({"view":"Design","list":id(2)})
        )),
        ["Review onboarding checklist"]
    );
    assert_eq!(
        titles(&read(&d, &c, "list_tasks", json!({"untagged":true}))),
        ["Send mockups"]
    );
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "query_view",
            json!({"list":"Atlas","has_due":false})
        )),
        ["Send mockups"]
    );
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "query_view",
            json!({"view":"Unscheduled","has_due":true})
        )),
        ["Draft FAQ"]
    );
    assert_eq!(
        read(&d, &c, "get_tag", json!({"id":"#design"}))["id"],
        json!(id(5))
    );
    assert_eq!(
        read(&d, &c, "get_list", json!({"id":"Atlas"}))["id"],
        json!(id(1))
    );
    for list in [json!("Atlas"), json!(id(1))] {
        assert_eq!(
            run(&d, &c, "get_view", json!({"id":list}))
                .unwrap_err()
                .code,
            "not_found"
        );
        assert_eq!(
            run(&d, &c, "query_view", json!({"view":list}))
                .unwrap_err()
                .code,
            "not_found"
        );
    }
    assert_eq!(
        titles(&read(&d, &c, "list_views", json!({"text":"Atlas"}))),
        Vec::<&str>::new()
    );
}

#[test]
fn same_name_discovery_and_filters_use_the_requested_kind() {
    let (mut d, c) = fixture();
    d.views[1].name = "Atlas".into();
    for (get, list, expected) in [("get_list", "list_lists", 1), ("get_view", "list_views", 9)] {
        assert_eq!(
            read(&d, &c, get, json!({"id":"ATLAS"}))["id"],
            json!(id(expected))
        );
        let page = read(&d, &c, list, json!({"text":"Atlas"}));
        assert_eq!(titles(&page), ["Atlas"]);
        assert_eq!(page["rows"][0]["id"], json!(id(expected)));
    }
    let found = read(
        &d,
        &c,
        "search",
        json!({"text":"Atlas","kinds":["list","view"]}),
    );
    // Work also matches because its visible sources include the Atlas list.
    assert_eq!(titles(&found), ["Atlas", "Atlas", "Work"]);
    for (kind, expected) in [("list", 1), ("view", 9)] {
        assert!(
            found["rows"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["kind"] == kind && r["id"] == json!(id(expected)))
        );
    }
    let views_only = restricted(&c, &["search", "list_views"]);
    let found = read(&d, &views_only, "search", json!({"text":"Atlas"}));
    assert_eq!(titles(&found), ["Atlas"]);
    assert_eq!(found["rows"][0]["id"], json!(id(9)));
    assert_eq!(
        titles(&read(&d, &c, "list_tasks", json!({"list":"Atlas"}))),
        ["Launch brief", "Send mockups", "Draft FAQ"]
    );
    assert_eq!(
        titles(&read(&d, &c, "query_view", json!({"view":"Atlas"}))),
        [
            "Launch brief",
            "Draft FAQ",
            "Review onboarding checklist",
            "Home project"
        ]
    );
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "list_tasks",
            json!({"view":"Atlas","list":"Atlas"})
        )),
        ["Launch brief", "Draft FAQ"]
    );
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "get_calendar",
            json!({"date":"today","view":"Atlas","list":"Atlas"})
        )),
        ["Launch brief"]
    );
}

#[test]
fn note_search_keeps_every_character_and_duplicate_titles_require_an_id() {
    let (mut d, c) = fixture();
    let notes = format!("## Intro\n\n{}\nStraße École\n", "áβ😀\n".repeat(70_000));
    let i = d.items.iter_mut().find(|i| i.id == id(15)).unwrap();
    i.notes = notes.clone();
    d.items.push(task(19, "draft faq", 3, vec![]));
    let found = read(
        &d,
        &c,
        "search",
        json!({"text":"STRASSE E\u{301}COLE","kinds":["task"]}),
    );
    assert_eq!(titles(&found), ["Draft FAQ"]);
    let err = run(&d, &c, "get_task", json!({"id":"Draft FAQ"})).unwrap_err();
    assert_eq!(err.code, "ambiguous_name");
    assert_eq!(err.details.unwrap()["candidates"], json!([id(15), id(19)]));
    assert_eq!(
        read(&d, &c, "get_task", json!({"id":found["rows"][0]["id"]}))["notes"],
        notes
    );
    assert_eq!(
        run(&d, &c, "get_task", json!({"id":"Dentist"}))
            .unwrap_err()
            .code,
        "not_found"
    );
}

#[test]
fn joint_session_filters_must_match_the_same_occurrence() {
    let (d, c) = fixture();
    let no = read(
        &d,
        &c,
        "list_tasks",
        json!({"session_status":"finished","date":"today"}),
    );
    assert!(titles(&no).is_empty());
    let yes = read(
        &d,
        &c,
        "list_tasks",
        json!({"session_status":"finished","date":"2027-01-11","status":"open"}),
    );
    assert_eq!(titles(&yes), ["Launch brief"]);
    let window = read(
        &d,
        &c,
        "get_calendar",
        json!({"date":"today","start":"12:59","end":"13:00"}),
    );
    assert_eq!(titles(&window), ["Launch brief"]);
    let both = read(
        &d,
        &c,
        "get_calendar",
        json!({"date":"today","start":"12:59","end":"13:01"}),
    );
    assert_eq!(titles(&both), ["Launch brief", "Dentist"]);
    let monday = read(&d, &c, "get_session", json!({"id":id(31)}));
    assert_eq!(monday["revision"], 4);
    assert_eq!(monday["item_revision"], 5);
    assert_eq!(monday["schedule"]["finished"], true);
    assert_eq!(monday["done"], false);
    let today = read(&d, &c, "get_day_entry", json!({"id":id(34)}));
    assert_eq!(today["schedule"]["timing"]["minutes"], json!([840]));
    assert_eq!(today["schedule"]["start"], Value::Null);
    let event = read(&d, &c, "get_event", json!({"id":id(13)}));
    assert_eq!(event["schedules"][0]["plan_id"], json!(id(35)));
    assert!(event.get("done").is_none());
}

#[test]
fn overdue_missed_and_upcoming_are_different_sets() {
    let (mut d, c) = fixture();
    let mut delayed = task(18, "Delayed", 1, vec![plan(40, "2027-01-13", Some(480))]);
    delayed.due = Some(day("2027-01-12"));
    d.items.push(delayed);
    d.items.push(task(
        19,
        "Unfinished",
        1,
        vec![plan(41, "2027-01-11", None)],
    ));
    assert_eq!(
        titles(&read(&d, &c, "query_view", json!({"layout":"overdue"}))),
        ["Delayed"]
    );
    assert_eq!(
        titles(&read(&d, &c, "query_view", json!({"layout":"missed"}))),
        ["Unfinished", "Delayed"]
    );
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "list_tasks",
            json!({"overdue":true,"missed":true})
        )),
        ["Delayed"]
    );
    assert_eq!(
        titles(&read(&d, &c, "list_tasks", json!({"placement":"upcoming"}))),
        ["Launch brief", "Send mockups"]
    );
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "list_tasks",
            json!({"placement":"no_upcoming","list":"Atlas"})
        )),
        ["Draft FAQ", "Delayed", "Unfinished"]
    );
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "list_tasks",
            json!({"placement":"none","list":"Atlas"})
        )),
        ["Draft FAQ"]
    );
}

#[test]
fn repeats_return_stable_occurrences_and_full_series_definitions() {
    let (mut d, c) = fixture();
    let mut p = plan(41, "2027-01-06", Some(895));
    p.repeat = Some("weekly".into());
    p.skip = vec![day("2027-01-13")];
    p.until = Some(day("2027-02-28"));
    d.items.push(task(18, "Recurring", 2, vec![p]));
    let q = json!({"from":"2027-01-01","to":"2027-02-28","recurring":true});
    let blocks = read(&d, &c, "list_sessions", q);
    assert_eq!(titles(&blocks), vec!["Recurring"; 7]);
    let item = read(&d, &c, "get_task", json!({"id":id(18)}));
    assert_eq!(item["schedules"].as_array().unwrap().len(), 1);
    assert_eq!(item["schedules"][0]["skip"], json!(["2027-01-13"]));
    let j = &blocks["rows"][1];
    assert_eq!(j["schedule"]["day"], "2027-01-20");
    assert_eq!(j["schedule"]["starts_at"], "2027-01-20T19:55:00Z");
    let occurrence = j["schedule"]["occurrence_id"].as_str().unwrap();
    assert_eq!(read(&d, &c, "get_session", json!({"id":occurrence})), *j);
    assert_eq!(
        run(
            &d,
            &c,
            "get_session",
            json!({"id":format!("{}@2027-01-13",id(41))})
        )
        .unwrap_err()
        .code,
        "not_found"
    );
    let mut bill = task(20, "Bill", 2, vec![]);
    bill.due_repeat = Some(DueRepeat::Monthly { day: 31 });
    bill.due = Some(day("2027-01-31"));
    d.items.push(bill);
    for target in ["2027-02-28", "2027-03-31"] {
        assert_eq!(
            titles(&read(
                &d,
                &c,
                "list_tasks",
                json!({"due_from":target,"due_to":target,"recurring":true})
            )),
            ["Bill"]
        );
    }
}

#[test]
fn cursors_pin_request_clock_permissions_epoch_and_change_sequence() {
    let (mut d, c) = fixture();
    let mut args = json!({"date":"today","limit":1});
    let first = read(&d, &c, "get_calendar", args.clone());
    args["cursor"] = first["next_cursor"].clone();
    let mut later = c.clone();
    later.now += Duration::days(2);
    let second = read(&d, &later, "get_calendar", args.clone());
    assert_eq!(second["as_of"], first["as_of"]);
    assert_eq!(second["from"], "2027-01-13");
    assert_eq!(titles(&second), ["Launch review"]);
    for change in 0..3 {
        let mut moved = c.clone();
        match change {
            0 => moved.seq += 1,
            1 => moved.epoch = id(2),
            _ => moved.grants = Some(BTreeSet::from(["get_calendar".into()])),
        };
        assert_eq!(
            run(&d, &moved, "get_calendar", args.clone())
                .unwrap_err()
                .code,
            "stale_cursor"
        );
    }
    args["date"] = json!("tomorrow");
    assert_eq!(
        run(&d, &c, "get_calendar", args).unwrap_err().code,
        "stale_cursor"
    );
    for n in 200..800 {
        d.items.push(task(n, "Same title", 1, vec![]));
    }
    let mut args = json!({"sort":"title","limit":7,"text":"same title"});
    let mut ids = HashSet::new();
    loop {
        let page = read(&d, &c, "list_tasks", args.clone());
        for r in page["rows"].as_array().unwrap() {
            assert!(ids.insert(r["id"].clone()))
        }
        let Some(cursor) = page["next_cursor"].as_str() else {
            break;
        };
        args["cursor"] = json!(cursor);
        args["limit"] = json!(19);
    }
    assert_eq!(ids.len(), 600);
}

#[test]
fn url_search_respects_parent_task_permissions() {
    let (mut data, ctx) = fixture();
    let url = "https://docs.example.org/brief";
    data.items
        .iter_mut()
        .find(|i| i.title == "Launch brief")
        .unwrap()
        .url = url.into();
    let query = json!({"text":"docs.example.org","kinds":["session"]});
    assert!(!titles(&read(&data, &ctx, "search", query.clone())).is_empty());
    let sessions = restricted(&ctx, &["search", "list_sessions"]);
    assert!(titles(&read(&data, &sessions, "search", query)).is_empty());
    assert!(
        !read(&data, &sessions, "list_sessions", json!({}))
            .to_string()
            .contains(url)
    );
}

#[test]
fn exact_url_filter_finds_every_saved_copy_without_partial_matches_or_leaks() {
    let (mut data, ctx) = fixture();
    let url = "https://docs.example.org/brief?v=2#notes";
    let mut set = |title: &str, value: &str| {
        let item = data.items.iter_mut().find(|i| i.title == title).unwrap();
        item.url = value.into();
        item.id
    };
    let brief = set("Launch brief", url);
    let done = set(
        "Send mockups",
        "HTTPS://DOCS.example.org:443/brief?v=2#notes",
    );
    set("Draft FAQ", "https://docs.example.org/brief?v=2");
    let event = data
        .items
        .iter_mut()
        .find(|i| i.event)
        .map(|i| {
            i.url = url.into();
            i.title.clone()
        })
        .unwrap();
    data.items.iter_mut().find(|i| i.id == done).unwrap().done = true;

    let query = json!({"url":format!(" {url} ")});
    let tasks = read(&data, &ctx, "list_tasks", query.clone());
    assert_eq!(titles(&tasks), ["Launch brief", "Send mockups"]);
    assert_eq!(tasks["rows"][0]["url"], url);
    let mut open = query.clone();
    open["status"] = json!("open");
    assert_eq!(
        titles(&read(&data, &ctx, "list_tasks", open)),
        ["Launch brief"]
    );
    assert_eq!(
        titles(&read(&data, &ctx, "list_events", query.clone())),
        [event.as_str()]
    );
    // Search finds the source and its placements, never lists, tags or views.
    let found = read(&data, &ctx, "search", query.clone());
    let kinds: BTreeSet<_> = found["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["kind"].as_str().unwrap())
        .collect();
    assert!(kinds.is_superset(&BTreeSet::from(["task", "session", "event"])));
    assert!(!["list", "tag", "view"].iter().any(|k| kinds.contains(k)));
    assert_eq!(
        titles(&read(
            &data,
            &ctx,
            "list_tasks",
            json!({"url":"https://docs.example.org/"})
        )),
        Vec::<&str>::new()
    );
    for invalid in ["", "docs.example.org/brief", "javascript:alert(1)"] {
        let error = run(&data, &ctx, "list_tasks", json!({"url":invalid})).unwrap_err();
        assert_eq!(error.code, "invalid_input", "{invalid}");
    }

    // A placement grant alone cannot test which address its parent has.
    for (tool, grant) in [
        ("list_sessions", "list_sessions"),
        ("get_day_list", "get_day_list"),
    ] {
        let agent = restricted(&ctx, &[grant]);
        let error = run(&data, &agent, tool, query.clone()).unwrap_err();
        assert_eq!(error.code, "forbidden", "{tool}");
    }
    let events = restricted(&ctx, &["search", "list_events", "list_sessions"]);
    assert_eq!(
        titles(&read(&data, &events, "search", query.clone())),
        [event.as_str()]
    );
    let tasks = restricted(&ctx, &["search", "list_tasks", "list_reminders"]);
    let found = read(&data, &tasks, "search", query);
    assert!(titles(&found).iter().all(|t| *t != event));
    assert!(found.to_string().contains(&brief.to_string()));
}

#[test]
fn grants_apply_before_filters_name_lookups_details_search_and_availability() {
    let (d, c) = fixture();
    let custom = restricted(
        &c,
        &[
            "search",
            "list_tasks",
            "get_task",
            "find_free_time",
            "list_sessions",
            "list_reminders",
            "get_calendar",
            "get_day_list",
        ],
    );
    let answer = read(&d, &custom, "search", json!({}));
    for hidden in [
        "Dentist",
        "sensitive appointment",
        "Atlas",
        "#design",
        "Launch review",
    ] {
        assert!(!answer.to_string().contains(hidden), "{hidden}");
    }
    for query in [
        json!({"list":"Atlas"}),
        json!({"list":"no such list"}),
        json!({"tags_all":["design"]}),
        json!({"view":"Work"}),
        json!({"kinds":["event"]}),
    ] {
        assert_eq!(
            run(&d, &custom, "search", query).unwrap_err().code,
            "forbidden"
        );
    }
    assert_eq!(
        run(&d, &custom, "find_free_time", json!({"minutes":30}))
            .unwrap_err()
            .code,
        "forbidden"
    );
    assert_eq!(
        run(&d, &custom, "get_calendar", json!({}))
            .unwrap_err()
            .code,
        "forbidden"
    );
    let allowed = read(
        &d,
        &custom,
        "get_calendar",
        json!({"kinds":["day_entry","session"]}),
    );
    assert_eq!(titles(&allowed), ["Send mockups", "Launch brief"]);
    let restricted_only = restricted(&c, &["list_tasks", "get_task", "search"]);
    let task = read(
        &d,
        &restricted_only,
        "get_task",
        json!({"id":"Launch brief"}),
    );
    assert!(task.get("tags").is_none() && task.get("timing").is_none());
    assert_eq!(task["schedules"], json!([]));
    assert_eq!(
        run(
            &d,
            &restricted_only,
            "list_tasks",
            json!({"placement":"none"})
        )
        .unwrap_err()
        .code,
        "forbidden"
    );
    assert!(
        titles(&read(
            &d,
            &restricted_only,
            "search",
            json!({"text":"unscheduled"})
        ))
        .is_empty()
    );
}

#[test]
fn simulated_clock_drives_trigger_queries_independent_of_global_pause_and_source_dates() {
    let (mut d, c) = fixture();
    d.settings.insert("enabled".into(), json!(false));
    d.items
        .push(task(20, "Early", 1, vec![plan(50, "2027-01-14", Some(5))]));
    let q = read(
        &d,
        &c,
        "list_reminders",
        json!({"date":"today","start":"23:45","end":"24:00"}),
    );
    assert_eq!(titles(&q), ["Early"]);
    let row = &q["rows"][0];
    assert_eq!(row["reminder"]["day"], "2027-01-14");
    assert_eq!(row["reminder"]["at"], "2027-01-14T04:50:00Z");
    assert_eq!(row["reminder"]["delivery_enabled"], false);
    assert_eq!(read(&d, &c, "get_reminder", json!({"id":row["id"]})), *row);
    let settings = read(&d, &c, "get_task", json!({"id":"Early"}));
    assert_eq!(
        settings["schedules"][0]["timing"]["minutes"],
        json!([-10, 5])
    );
    assert_eq!(settings["schedules"][0]["timing"]["source"], "default");
    time::set_override(&mut d, row["id"].as_str().unwrap(), None, 6).unwrap();
    assert_eq!(
        run(&d, &c, "get_reminder", json!({"id":row["id"]}))
            .unwrap_err()
            .code,
        "not_found"
    );
}

#[test]
fn free_time_checks_overlaps_in_all_lists_and_ignores_untimed_entries() {
    let (mut d, c) = fixture();
    let mut p = plan(50, "2027-01-13", Some(825));
    p.repeat = Some("daily".into());
    d.items.push(task(20, "Competing", 1, vec![p]));
    let free = read(&d, &c, "find_free_time", json!({"minutes":30}));
    assert_eq!(free["rows"].as_array().unwrap().len(), 1);
    assert_eq!(free["rows"][0]["start"], "14:45");
    let tomorrow = read(
        &d,
        &c,
        "find_free_time",
        json!({"minutes":30,"date":"tomorrow"}),
    );
    assert_eq!(tomorrow["rows"][0]["start"], "09:00");
    assert_eq!(tomorrow["rows"][1]["start"], "15:30");
}

#[test]
fn schema_and_date_errors_are_actionable() {
    let (d, c) = fixture();
    for (name, args) in [
        ("list_lists", json!({"limit":0})),
        ("query_view", json!({"typo":true})),
        ("list_tasks", json!({"from":"2027-01-01"})),
        ("get_day_list", json!({"date":"2027-02-29"})),
        (
            "get_calendar",
            json!({"from":"2027-01-01","to":"2029-01-01"}),
        ),
        ("search", json!({"from":"2027-01-01","to":"2026-01-01"})),
        ("find_free_time", json!({"minutes":0})),
        ("list_tasks", json!({"limit":501})),
        ("list_tasks", json!({"sort":"nonsense"})),
        ("list_sessions", json!({"start":"24:00"})),
        ("list_events", json!({"start":"9:00"})),
        ("list_tags", json!({"kinds":["tag"]})),
        ("list_views", json!({"cursor":"not-a-cursor"})),
    ] {
        let code = run(&d, &c, name, args).unwrap_err().code;
        assert!(
            matches!(code.as_str(), "invalid_input" | "stale_cursor"),
            "{code}"
        );
    }
    for name in ["list_views", "list_tags", "list_lists", "list_events"] {
        assert!(!titles(&read(&d, &c, name, json!({}))).is_empty())
    }
}

#[test]
fn calendar_anchoring_respects_zone_midnight_skips_and_repeated_hours() {
    let (mut d, mut c) = fixture();
    c.now = "2027-01-14T01:15:00.123456789Z".parse().unwrap();
    let wed = read(&d, &c, "get_calendar", json!({"date":"today","limit":1}));
    assert_eq!(wed["from"], "2027-01-13");
    c.now += Duration::hours(8);
    let next = read(
        &d,
        &c,
        "get_calendar",
        json!({"date":"today","cursor":wed["next_cursor"]}),
    );
    assert_eq!(wed["as_of"], next["as_of"]);
    assert_eq!(next["from"], "2027-01-13");
    let week = read(&d, &c, "get_calendar", json!({"date":"next_week"}));
    assert_eq!(week["from"], "2027-01-18");
    assert_eq!(week["to"], "2027-01-24");
    // In New York 2027-03-14 has no 02:xx times. On 2027-11-07 the
    // elapsed duration of a midnight–02:00 event can be three hours.
    let gap = read(
        &d,
        &c,
        "find_free_time",
        json!({"date":"2027-03-14","start":"02:00","end":"04:00","minutes":30}),
    );
    assert_eq!(gap["rows"][0]["start"], "03:00");
    let mut event = task(
        20,
        "Clock change",
        1,
        vec![Plan {
            minutes: 180,
            ..plan(51, "2027-11-07", Some(0))
        }],
    );
    event.event = true;
    d.items.push(event);
    let fall = read(
        &d,
        &c,
        "find_free_time",
        json!({"date":"2027-11-07","start":"00:00","end":"03:00","minutes":60}),
    );
    assert_eq!(fall["rows"][0]["start"], "02:00");
    assert_eq!(fall["rows"][0]["ends_at"], "2027-11-07T08:00:00Z");
}

#[test]
fn both_placements_within_range_and_recurring_upcoming_projection() {
    let (mut d, c) = fixture();
    d.items[0].plans.push(plan(60, "2027-01-14", None));
    let x = read(
        &d,
        &c,
        "list_tasks",
        json!({"date":"today","placement":"both"}),
    );
    assert!(titles(&x).is_empty());
    let y = read(
        &d,
        &c,
        "list_tasks",
        json!({"date":"tomorrow","placement":"both"}),
    );
    assert_eq!(titles(&y), ["Launch brief"]);
    let event = read(&d, &c, "list_events", json!({"placement":"upcoming"}));
    assert_eq!(titles(&event), ["Dentist"]);
    let mut p = plan(61, "2027-01-11", Some(540));
    p.repeat = Some("weekly".into());
    p.skip = vec![day("2027-01-18")];
    d.items.push(task(25, "Research", 1, vec![p]));
    let session = read(
        &d,
        &c,
        "list_sessions",
        json!({"item_id":id(25),"placement":"upcoming"}),
    );
    assert_eq!(session["rows"][0]["schedule"]["day"], "2027-01-25");
    assert_eq!(session["rows"][0]["schedule"]["series_start"], "2027-01-11");
    let subset = restricted(&c, &["list_tasks", "list_sessions"]);
    let sessions = read(
        &d,
        &subset,
        "list_tasks",
        json!({"date":"tomorrow","placement":"session"}),
    );
    assert_eq!(titles(&sessions), ["Launch brief"]);
    assert_eq!(
        sessions["rows"][0]["schedules"].as_array().unwrap().len(),
        3
    );
}
#[test]
fn missed_layout_includes_unfinished_work_before_the_current_month() {
    let (mut d, c) = fixture();
    d.items.push(task(
        24,
        "Old day task",
        1,
        vec![plan(81, "2024-11-01", None)],
    ));
    d.items.push(task(
        26,
        "Old session",
        1,
        vec![plan(82, "2024-12-15", Some(460))],
    ));
    let result = read(&d, &c, "query_view", json!({"layout":"missed"}));
    assert_eq!(titles(&result), ["Old day task", "Old session"]);
    let calendar = restricted(&c, &["query_view", "list_sessions"]);
    assert_eq!(
        run(
            &d,
            &calendar,
            "query_view",
            json!({"layout":"missed","kinds":["session"]})
        )
        .unwrap_err()
        .code,
        "forbidden"
    );
    let restricted = restricted(&c, &["query_view", "list_sessions", "list_tasks"]);
    let visible = read(
        &d,
        &restricted,
        "query_view",
        json!({"layout":"missed","kinds":["session"]}),
    );
    assert_eq!(titles(&visible), ["Old session"]);
    assert_eq!(visible["from"], "2024-12-15");
}
#[test]
fn local_schedule_end_reflects_elapsed_minutes_across_dst() {
    let (mut d, c) = fixture();
    d.items.push(task(
        20,
        "Spring forward",
        1,
        vec![plan(79, "2027-03-14", Some(105))],
    ));
    let row = read(&d, &c, "get_session", json!({"id":id(79)}));
    assert_eq!(row["schedule"]["start"], "01:45");
    assert_eq!(row["schedule"]["end"], "03:45");
    assert_eq!(row["schedule"]["end_day"], "2027-03-14");
}

#[test]
fn get_view_describes_actual_sources_grouping_order_and_date_defaults() {
    let (mut d, c) = fixture();
    d.views[0].lists.reverse();
    let v = read(&d, &c, "get_view", json!({"id":"Work"}));
    assert_eq!(v["view"]["all_lists"], false);
    assert_eq!(v["view"]["lists"][0]["name"], "Atlas");
    assert_eq!(v["view"]["today"], "2027-01-13");
    assert_eq!(v["zone"], "America/New_York");
    assert_eq!(v["view"]["default_layout"], "tasks");
    assert_eq!(v["view"]["default_dated_layout"], "agenda");
    let layouts = v["view"]["layouts"].as_array().unwrap();
    let tasks = layouts.iter().find(|l| l["layout"] == "tasks").unwrap();
    assert_eq!(tasks["grouping"], json!(["home_list"]));
    assert_eq!(tasks["order"], json!(["list_order", "task_order", "id"]));
    d.views.push(View {
        id: id(10),
        name: "Solo".into(),
        lists: vec![id(1)],
        ..Default::default()
    });
    let list = read(&d, &c, "get_view", json!({"id":"Solo"}));
    assert_eq!(list["view"]["layouts"][0]["grouping"], json!([]));
    assert_eq!(
        list["view"]["layouts"][0]["order"],
        json!(["task_order", "id"])
    );
    let design = read(&d, &c, "get_view", json!({"id":"Design"}));
    assert_eq!(design["view"]["all_lists"], true);
    assert_eq!(design["view"]["tags_all"][0]["name"], "design");
    let mut finished = task(99, "Finished", 1, vec![plan(30, "2027-01-13", None)]);
    finished.done = true;
    d.items.push(finished);
    for layout in layouts {
        let args = json!({"view":"Work","layout":layout["layout"]});
        let page = read(&d, &c, "query_view", args.clone());
        let mut explicit = args;
        explicit["sort"] = layout["sort"].clone();
        assert_eq!(page, read(&d, &c, "query_view", explicit));
        if layout["layout"] == "agenda" {
            assert_eq!(layout["date_rule"], "today");
            assert_eq!(layout["grouping"], json!(["day", "untimed_or_timed"]));
            assert_eq!(layout["order"][2], "open_day_entries_first");
            assert_eq!(page["from"], "2027-01-13");
            assert_eq!(
                titles(&page),
                ["Send mockups", "Finished", "Launch review", "Launch brief"]
            );
        }
        if layout["layout"] == "calendar" {
            assert_eq!(
                titles(&page),
                ["Finished", "Send mockups", "Launch review", "Launch brief"]
            );
        }
    }
    let first = read(
        &d,
        &c,
        "query_view",
        json!({"view":"Work","date":"today","limit":1}),
    );
    let args = json!({"date":"today","view":"Work","cursor":first["next_cursor"],"limit":1});
    let one = read(&d, &c, "query_view", args.clone());
    let mut later = c.clone();
    later.now += Duration::days(5);
    assert_eq!(one, read(&d, &later, "query_view", args));
    assert!(one["next_cursor"].is_string());
}

#[test]
fn checklists_are_complete_filterable_and_follow_the_task_grant() {
    use planner::model::Step;
    let (mut data, c) = fixture();
    let steps = |first: u128, done: [bool; 2]| {
        vec![
            Step {
                id: id(first),
                revision: 6,
                title: "Export artboards".into(),
                done: done[0],
                order: 1024,
            },
            Step {
                id: id(first + 1),
                revision: 7,
                title: "Email Priya".into(),
                done: done[1],
                order: 2048,
            },
        ]
    };
    let mut set = |task: u128, steps| {
        data.items
            .iter_mut()
            .find(|i| i.id == id(task))
            .unwrap()
            .checklist = steps
    };
    set(12, steps(60, [true, false]));
    set(15, steps(62, [true, true]));
    let detail = read(&data, &c, "get_task", json!({"id":id(12)}));
    assert_eq!(
        detail["checklist"],
        json!([
            {"id":id(60),"revision":6,"title":"Export artboards","done":true},
            {"id":id(61),"revision":7,"title":"Email Priya","done":false}
        ])
    );
    assert_eq!(
        detail["checklist_progress"],
        json!({"completed":1,"total":2})
    );
    let plain = read(&data, &c, "get_task", json!({"id":id(17)}));
    assert_eq!(plain["checklist"], json!([]));
    assert!(plain.get("checklist_progress").is_none());
    let event = read(&data, &c, "get_event", json!({"id":id(13)}));
    assert!(event.get("checklist").is_none());

    let list = |state: &str| {
        let page = read(
            &data,
            &c,
            "list_tasks",
            json!({"checklist":state,"sort":"title"}),
        );
        titles(&page).join(", ")
    };
    assert_eq!(list("incomplete"), "Send mockups");
    assert_eq!(list("complete"), "Draft FAQ");
    assert_eq!(list("any"), "Draft FAQ, Send mockups");
    assert_eq!(
        list("none"),
        "Home project, Launch brief, Review onboarding checklist"
    );
    let entry = read(&data, &c, "get_day_list", json!({"checklist":"incomplete"}));
    assert_eq!(titles(&entry), ["Send mockups"]);
    assert_eq!(
        entry["rows"][0]["checklist_progress"],
        json!({"completed":1,"total":2})
    );
    let found = |c: &Context, kinds: Value| {
        let page = read(
            &data,
            c,
            "search",
            json!({"text":"priya artboards","kinds":kinds}),
        );
        page["rows"].as_array().unwrap().len()
    };
    assert_eq!(found(&c, json!(["task"])), 2);
    assert_eq!(found(&c, json!(["day_entry"])), 1);

    // A placement grant alone reveals neither step text nor progress.
    let day_only = restricted(&c, &["search", "get_day_list"]);
    assert_eq!(found(&day_only, json!(["day_entry"])), 0);
    let entry = read(&data, &day_only, "get_day_list", json!({}));
    assert!(entry["rows"][0].get("checklist_progress").is_none());
    let denied = run(
        &data,
        &day_only,
        "get_day_list",
        json!({"checklist":"incomplete"}),
    );
    assert_eq!(denied.unwrap_err().code, "forbidden");
}

mod stored_reads {
    use axum::http::{HeaderMap, header};
    use planner::{
        auth::{self, Key},
        changes,
        db::Database,
        operations,
    };
    use serde_json::{Value, json};
    use uuid::Uuid;

    async fn paired() -> (tempfile::TempDir, Database, Key) {
        let temp = tempfile::tempdir().unwrap();
        let db = Database::open(&temp.path().join("planner.db"), chrono_tz::UTC)
            .await
            .unwrap();
        let code = auth::issue(&mut db.pool.acquire().await.unwrap())
            .await
            .unwrap()
            .code;
        let (_, token) = auth::pair(
            &db,
            auth::Pair {
                code,
                name: "Query fixture".into(),
                native: false,
            },
        )
        .await
        .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("{}={}", auth::COOKIE, token.unwrap())
                .parse()
                .unwrap(),
        );
        (temp, db, Key::parse(&headers).unwrap())
    }

    async fn continuation(db: &Database, key: &Key) -> Value {
        let first = operations::run(db, key, "list_views", json!({"limit":1}))
            .await
            .unwrap();
        assert!(first["next_cursor"].is_string());
        json!({"limit":1,"cursor":first["next_cursor"]})
    }

    async fn stale(db: &Database, key: &Key, args: Value) {
        assert_eq!(
            operations::run(db, key, "list_views", args)
                .await
                .unwrap_err()
                .code,
            "stale_cursor"
        );
    }

    #[tokio::test]
    async fn display_changes_refresh_snapshot_but_preserve_continuation_across_connections() {
        let (temp, db, owner) = paired().await;
        let second = Database::open(&temp.path().join("planner.db"), chrono_tz::UTC)
            .await
            .unwrap();
        let args = continuation(&second, &owner).await;
        let expected = operations::run(&second, &owner, "list_views", args.clone())
            .await
            .unwrap();
        let layout = json!({
            "order":["list","deadline","notes","checklist","tags","schedule","timing","url","addToTop"],
            "pinned":["tags"],
            "schedulePins":["placement","reminder","repeat"]
        });
        let mut seq = 1_i64;
        for (key, invalid) in [
            (
                "shared",
                json!({"order":layout["order"],"pinned":[],"schedulePins":["unknown"]}),
            ),
            (
                "phone",
                json!({"order":layout["order"],"pinned":[],"schedulePins":["defer","defer"]}),
            ),
            (
                "desktop",
                json!({"order":layout["order"],"pinned":[],"schedulePins":false}),
            ),
            ("calendarPane", json!(true)),
            ("calendarPane", json!("Neither")),
            ("confirmDayRemoval", json!("false")),
            ("confirmUnschedule", json!(1)),
            ("addToTop", json!("true")),
            ("showListNames", json!(0)),
            ("showTags", json!("false")),
            ("showEstimates", json!(1)),
            ("keepSidebarOpen", json!("true")),
        ] {
            let patch =
                json!({"operation_id":Uuid::new_v4(),"key":key,"previous":null,"value":invalid});
            let error = operations::edit(&db, &owner, "preference", patch)
                .await
                .unwrap_err();
            assert_eq!(error.code, "invalid_input");
        }
        for (name, value) in [
            ("appearance", json!("dark")),
            ("themes", json!([])),
            ("shared", layout.clone()),
            ("desktop", layout.clone()),
            ("phone", layout),
            ("singleKeys", json!(false)),
            ("confirmDayRemoval", json!(true)),
            ("confirmUnschedule", json!(false)),
            ("addToTop", json!(true)),
            ("showListNames", json!(false)),
            ("showTags", json!(false)),
            ("showEstimates", json!(true)),
            ("keepSidebarOpen", json!(true)),
            ("calendarPane", json!("Day list")),
            ("compact", json!(true)),
        ] {
            let patch =
                json!({"operation_id":Uuid::new_v4(),"key":name,"previous":null,"value":value});
            let edit = operations::edit(&db, &owner, "preference", patch)
                .await
                .unwrap();
            seq += 1;
            assert_eq!(edit["seq"], seq);
            let mut tx = second.pool.begin().await.unwrap();
            let actor = owner.verify(&mut tx).await.unwrap();
            let snapshot = second.snapshot(&mut tx).await.unwrap();
            tx.commit().await.unwrap();
            assert_eq!(snapshot.seq, seq);
            assert_eq!(
                changes::settings_for(&snapshot.data, actor.id)[name],
                &value
            );
            if matches!(
                name,
                "confirmDayRemoval"
                    | "confirmUnschedule"
                    | "addToTop"
                    | "showListNames"
                    | "showTags"
                    | "showEstimates"
                    | "keepSidebarOpen"
            ) {
                assert!(!changes::settings_for(&snapshot.data, Uuid::new_v4()).contains_key(name));
            }
            let page = operations::run(&second, &owner, "list_views", args.clone())
                .await
                .unwrap();
            assert_eq!(page, expected, "{name}");
        }
        let list = operations::run(
            &db,
            &owner,
            "create_list",
            json!({"operation_id":Uuid::new_v4(),"name":"Project"}),
        )
        .await
        .unwrap();
        assert_eq!(list["revision"], seq + 1);
        stale(&second, &owner, args).await;
        let args = continuation(&second, &owner).await;
        let delete = json!({
            "operation_id":Uuid::new_v4(),
            "id":list["id"],"expected_revision":list["revision"]
        });
        operations::run(&db, &owner, "delete_list", delete)
            .await
            .unwrap();
        stale(&second, &owner, args).await;
        second.pool.close().await;
        db.pool.close().await;
    }

    #[tokio::test]
    async fn scheduling_settings_and_reminder_overrides_invalidate_cursors() {
        let (_temp, db, owner) = paired().await;
        for (key, previous, value) in [
            ("zone", json!("UTC"), json!("America/New_York")),
            ("defaults", Value::Null, json!("15")),
            ("due_time", Value::Null, json!("08:45")),
            ("enabled", Value::Null, json!(false)),
        ] {
            let args = continuation(&db, &owner).await;
            let patch =
                json!({"operation_id":Uuid::new_v4(),"key":key,"previous":previous,"value":value});
            operations::edit(&db, &owner, "preference", patch)
                .await
                .unwrap();
            stale(&db, &owner, args).await;
        }
        let inbox = operations::run(&db, &owner, "get_list", json!({"id":"Inbox"}))
            .await
            .unwrap();
        let day = chrono::Utc::now().date_naive() + chrono::Days::new(7);
        let task = json!({
            "operation_id":Uuid::new_v4(), "list_id":inbox["id"], "title":"Demo",
            "session":{"day":day,"start":"14:00"}
        });
        operations::run(&db, &owner, "create_task", task)
            .await
            .unwrap();
        let reminders = operations::run(&db, &owner, "list_reminders", json!({"date":day}))
            .await
            .unwrap();
        let reminder = &reminders["rows"][0];
        let args = continuation(&db, &owner).await;
        let dismiss = json!({
            "operation_id":Uuid::new_v4(),
            "id":reminder["id"], "expected_revision":reminder["revision"]
        });
        operations::run(&db, &owner, "dismiss_reminder", dismiss)
            .await
            .unwrap();
        stale(&db, &owner, args).await;
        db.pool.close().await;
    }

    #[tokio::test]
    async fn rename_without_read_and_owner_validation_return_the_same_generic_conflict() {
        let (_temp, db, owner) = paired().await;
        let target = operations::run(
            &db,
            &owner,
            "create_list",
            json!({"operation_id":Uuid::new_v4(),"name":"Public"}),
        )
        .await
        .unwrap();
        operations::run(
            &db,
            &owner,
            "create_list",
            json!({"operation_id":Uuid::new_v4(),"name":"Straße"}),
        )
        .await
        .unwrap();
        let minted = auth::administer(
            &db,
            &owner,
            "agents",
            json!({"name":"Rename only","preset":"custom","tools":["rename_list"]}),
        )
        .await
        .unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            format!("Bearer {}", minted["token"].as_str().unwrap())
                .parse()
                .unwrap(),
        );
        let agent = Key::parse(&headers).unwrap();
        assert_eq!(
            operations::run(&db, &agent, "list_lists", json!({}))
                .await
                .unwrap_err()
                .code,
            "forbidden"
        );
        let rename = json!({
            "operation_id":Uuid::new_v4(), "name":"STRASSE",
            "id":target["id"], "expected_revision":target["revision"]
        });
        let denied = operations::run(&db, &agent, "rename_list", rename)
            .await
            .unwrap_err();
        assert_eq!(denied.code, "conflict");
        assert_eq!(denied.message, "Choose a different name.");
        assert!(denied.details.is_none());
        let snapshot = db
            .snapshot(&mut db.pool.acquire().await.unwrap())
            .await
            .unwrap();
        let mut data = (*snapshot.data).clone();
        let attempted = data.lists.iter_mut().find(|l| l.name == "Public").unwrap();
        attempted.name = "STRASSE".into();
        assert_eq!(changes::validate(&data).unwrap_err(), denied);
        db.pool.close().await;
    }
}

#[test]
fn saved_groups_filter_tasks_events_and_future_lists_without_broadening_grants() {
    let (mut d, c) = fixture();
    d.tags.push(Tag {
        id: id(10),
        revision: 1,
        name: "waiting".into(),
    });
    let rule = &mut d.views[0];
    rule.lists.clear();
    rule.exclude_lists = vec![id(3)];
    rule.tags_all = vec![id(5)];
    rule.tags_any = vec![id(6), id(7)];
    rule.tags_none = vec![id(10)];
    // One matching task per alternative, one without either, one excluded by
    // list, and one otherwise matching item vetoed by its waiting tag.
    d.items[1].tags = vec![id(5), id(6), id(10)];
    d.items[2].tags = vec![id(5), id(7)];
    d.items[3].tags = vec![id(5), id(6)];
    d.items[5].tags.push(id(6));
    let names = |d: &Data| read(d, &c, "query_view", json!({"view":"Work"}));
    assert_eq!(
        titles(&names(&d)),
        ["Launch brief", "Review onboarding checklist"]
    );
    let day = read(&d, &c, "query_view", json!({"view":"Work","date":"today"}));
    assert_eq!(titles(&day), ["Launch review", "Launch brief"]);
    assert_eq!(
        titles(&read(
            &d,
            &c,
            "list_tasks",
            json!({"view":"Work","tags_any":["alt"]})
        )),
        ["Review onboarding checklist"]
    );
    let detail = read(&d, &c, "get_view", json!({"id":"Work"}));
    let filter = &detail["view"];
    assert_eq!(filter["all_lists"], true);
    assert_eq!(filter["exclude_lists"][0]["id"], id(3).to_string());
    assert_eq!(filter["tags_all"][0]["name"], "design");
    assert_eq!(filter["tags_any"][1]["name"], "alt");
    assert_eq!(filter["tags_none"][0]["name"], "waiting");
    let mut future = task(61, "In a new list", 60, vec![]);
    future.tags = vec![id(5), id(6)];
    d.lists.push(List {
        id: id(60),
        revision: 1,
        name: "Future".into(),
        order: 200,
        ..Default::default()
    });
    d.items.push(future);
    assert_eq!(
        titles(&names(&d)),
        [
            "Launch brief",
            "Review onboarding checklist",
            "In a new list"
        ]
    );
    let private = restricted(&c, &["get_view", "list_views", "search"]);
    for term in ["#waiting", "#alt", "Work Home"] {
        let filter = json!({"text":term,"kinds":["view"]});
        assert_eq!(titles(&read(&d, &c, "search", filter.clone())), ["Work"]);
        assert!(titles(&read(&d, &private, "search", filter)).is_empty());
    }
    let redacted = read(&d, &private, "get_view", json!({"id":"Work"}));
    for key in [
        "lists",
        "all_lists",
        "exclude_lists",
        "tags_any",
        "tags_all",
        "tags_none",
    ] {
        assert!(redacted["view"][key].is_null());
    }
    for grant in ["list_lists", "list_tags"] {
        let partial = restricted(&c, &["query_view", "list_tasks", "list_views", grant]);
        assert_eq!(
            run(&d, &partial, "query_view", json!({"view":"Work"}))
                .unwrap_err()
                .code,
            "forbidden"
        );
    }
}
