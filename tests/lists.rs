//! Keep on list, capture times, list sorting and the view conditions that
//! follow today's date. Each case goes through the published tool schemas.
use chrono::{DateTime, Days, NaiveDate, Utc};
use planner::{
    changes, commands,
    db::Database,
    model::{Data, DueRepeat, Item, List, Plan, Result, Tag, View},
    queries,
    registry::{Context, tool},
    time::Completion,
};
use serde_json::{Value, json};
use uuid::Uuid;

fn id(n: u128) -> Uuid {
    Uuid::from_u128(n)
}
fn day(s: &str) -> NaiveDate {
    s.parse().unwrap()
}
fn at(s: &str) -> DateTime<Utc> {
    s.parse().unwrap()
}
fn plan(n: u128, d: &str, start: Option<i32>) -> Plan {
    Plan {
        id: id(n),
        revision: 1,
        day: day(d),
        start,
        minutes: 60,
        ..Default::default()
    }
}
fn task(n: u128, title: &str) -> Item {
    Item {
        id: id(n),
        revision: 1,
        title: title.into(),
        list: id(1),
        order: n as i64,
        ..Default::default()
    }
}

/// 11:15 on Wednesday 13 January in New York.
fn fixture(items: Vec<Item>) -> (Data, Context) {
    let lists = ["Inbox", "Someday"].into_iter().zip(1..);
    let data = Data {
        lists: lists
            .map(|(name, n)| List {
                id: id(n),
                revision: 1,
                name: name.into(),
                order: n as i64,
                ..Default::default()
            })
            .collect(),
        tags: vec![Tag {
            id: id(5),
            revision: 1,
            name: "design".into(),
        }],
        items,
        settings: [("zone".into(), json!("America/New_York"))].into(),
        ..Default::default()
    };
    let ctx = Context {
        now: at("2027-01-13T16:15:00Z"),
        seq: 1,
        epoch: id(1000),
        grants: None,
    };
    changes::validate(&data).unwrap();
    (data, ctx)
}
fn allow(ctx: &Context, grants: &[&str]) -> Context {
    Context {
        grants: Some(grants.iter().map(|s| s.to_string()).collect()),
        ..ctx.clone()
    }
}
fn read(data: &Data, ctx: &Context, name: &str, args: Value) -> Result<Value> {
    let schema = tool(name).unwrap();
    schema.validate_input(&args)?;
    let result = queries::run(name, args, data, ctx);
    if let Ok(value) = &result {
        schema.validate_output(value).unwrap();
    }
    result
}
fn write(data: &mut Data, ctx: &Context, name: &str, args: Value) -> Result<Value> {
    let schema = tool(name).unwrap();
    let mut wire = args.clone();
    wire["operation_id"] = json!(Uuid::new_v4());
    schema.validate_input(&wire)?;
    let value = commands::run(name, args, data, ctx)?;
    schema.validate_output(&value).unwrap();
    changes::validate(data).unwrap();
    Ok(value)
}
fn titles(page: Value) -> Vec<String> {
    page["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["title"].as_str().unwrap().into())
        .collect()
}
fn tasks(data: &Data, ctx: &Context, args: Value) -> Vec<String> {
    titles(read(data, ctx, "list_tasks", args).unwrap())
}

#[test]
fn estimates_copy_and_filter_with_task_read_access() {
    let (mut data, ctx) = fixture(vec![]);
    let create = |minutes: i32| {
        json!({"list_id":id(1),"tasks":[
            {"id":id(10),"title":"Brief","estimate_minutes":1},
            {"title":"Unknown"},
            {"title":"Long","estimate_minutes":minutes}
        ]})
    };
    assert_eq!(
        commands::run("create_tasks", create(1441), &mut data, &ctx)
            .unwrap_err()
            .code,
        "invalid_input"
    );
    assert!(data.items.is_empty());
    write(&mut data, &ctx, "create_tasks", create(1440)).unwrap();
    let brief = &mut data.items[0];
    brief.plans.push(plan(11, "2027-01-13", Some(720)));
    let rev = brief.revision;
    write(
        &mut data,
        &ctx,
        "duplicate_task",
        json!({"id":id(10),"expected_revision":rev,"title":"Copy"}),
    )
    .unwrap();
    let limits = json!({"min_estimate_minutes":1,"max_estimate_minutes":1});
    assert_eq!(tasks(&data, &ctx, limits.clone()), ["Brief", "Copy"]);
    assert_eq!(
        tasks(&data, &ctx, json!({"min_estimate_minutes":1440})),
        ["Long"]
    );
    assert_eq!(
        tasks(&data, &ctx, json!({"max_estimate_minutes":1440})),
        ["Brief", "Long", "Copy"]
    );
    assert_eq!(
        read(
            &data,
            &ctx,
            "list_tasks",
            json!({"min_estimate_minutes":3,"max_estimate_minutes":2})
        )
        .unwrap_err()
        .code,
        "invalid_input"
    );
    let reader = allow(&ctx, &["get_task"]);
    assert_eq!(
        read(&data, &reader, "get_task", json!({"id":"Copy"})).unwrap()["estimate_minutes"],
        1
    );
    assert!(
        read(&data, &reader, "get_task", json!({"id":"Unknown"}))
            .unwrap()
            .get("estimate_minutes")
            .is_none()
    );
    let sessions = allow(&ctx, &["list_sessions"]);
    let limited = read(&data, &sessions, "list_sessions", json!({})).unwrap();
    assert_eq!(limited["rows"][0]["title"], "Brief");
    assert!(limited["rows"][0].get("estimate_minutes").is_none());
    assert_eq!(
        read(&data, &sessions, "list_sessions", limits.clone())
            .unwrap_err()
            .code,
        "forbidden"
    );
    let slot = &read(&data, &ctx, "list_sessions", limits.clone()).unwrap()["rows"][0];
    assert_eq!(slot["schedule"]["minutes"], 60);
    assert_eq!(slot["estimate_minutes"], 1);
    let results = read(&data, &ctx, "search", limits).unwrap();
    let rows = results["rows"].as_array().unwrap();
    assert_eq!(
        rows.iter()
            .map(|r| r["kind"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["task", "task", "session", "reminder"]
    );
    assert!(rows.iter().all(|r| r["estimate_minutes"] == 1));
}

#[test]
fn estimate_conditions_match_the_parent_task_in_queries_and_saved_views() {
    let mut meeting = task(10, "Meeting");
    meeting.event = true;
    meeting.plans.push(plan(20, "2027-01-13", Some(540)));
    let mut empty = task(11, "Blank");
    empty.plans.push(plan(21, "2027-01-13", Some(600)));
    let mut short = task(12, "Short");
    short.estimate_minutes = Some(10);
    short.plans.push(plan(22, "2027-01-13", Some(720)));
    let mut long = task(13, "Long");
    long.estimate_minutes = Some(30);
    let (mut data, ctx) = fixture(vec![meeting, empty, short, long]);
    let missing = json!({"no_estimate":true});
    assert_eq!(tasks(&data, &ctx, missing.clone()), ["Blank"]);
    let calendar = |data: &Data, filter: Value| {
        let mut args = json!({"layout":"calendar", "date":"today"});
        args.as_object_mut()
            .unwrap()
            .extend(filter.as_object().unwrap().clone());
        titles(read(data, &ctx, "query_view", args).unwrap())
    };
    assert_eq!(calendar(&data, missing.clone()), ["Blank"]);
    assert_eq!(
        calendar(&data, json!({"max_estimate_minutes":10})),
        ["Short"]
    );
    assert_eq!(
        read(
            &data,
            &allow(&ctx, &["list_sessions"]),
            "list_sessions",
            missing
        )
        .unwrap_err()
        .code,
        "forbidden"
    );
    for bad in [
        json!({"max_estimate_minutes":30,"no_estimate":true}),
        json!({"no_estimate":true,"min_estimate_minutes":1}),
    ] {
        assert_eq!(
            read(&data, &ctx, "list_tasks", bad).unwrap_err().code,
            "invalid_input"
        );
    }

    write(
        &mut data,
        &ctx,
        "create_view",
        json!({
            "id":id(40), "name":"Work", "all_lists":true,
            "min_estimate_minutes":10, "max_estimate_minutes":30
        }),
    )
    .unwrap();
    let saved = json!({"view":"Work"});
    assert_eq!(tasks(&data, &ctx, saved.clone()), ["Short", "Long"]);
    assert_eq!(calendar(&data, saved.clone()), ["Short"]);
    let info = read(&data, &ctx, "get_view", json!({"id":"Work"})).unwrap();
    assert_eq!(info["view"]["min_estimate_minutes"], 10);
    assert_eq!(info["view"]["max_estimate_minutes"], 30);
    let revision = data.views[0].revision;
    write(
        &mut data,
        &ctx,
        "update_view",
        json!({
            "id":id(40),"expected_revision":revision,"focus_on_open":"keep","all_lists":true,"no_estimate":true
        }),
    )
    .unwrap();
    assert_eq!(calendar(&data, saved.clone()), ["Blank"]);
    assert_eq!(
        titles(
            read(
                &data,
                &ctx,
                "search",
                json!({"kinds":["view"],"text":"no estimate"})
            )
            .unwrap()
        ),
        ["Work"]
    );
    let revision = data.items[2].revision;
    write(
        &mut data,
        &ctx,
        "update_task",
        json!({"id":id(12),"expected_revision":revision,"estimate_minutes":null}),
    )
    .unwrap();
    assert_eq!(tasks(&data, &ctx, saved), ["Blank", "Short"]);
}

#[test]
fn list_search_exclusion_has_its_own_grant_and_leaves_agent_reads_intact() {
    let (mut data, ctx) = fixture(vec![task(11, "Toothbrush")]);
    let list = json!({"id":id(1)});
    let command = "set_list_exclude_from_search";
    let edit = json!({"id":id(1),"expected_revision":1,"exclude_from_search":true});
    let denied = allow(&ctx, &["set_list_keep_on_list"]);
    assert_eq!(
        write(&mut data, &denied, command, edit.clone())
            .unwrap_err()
            .code,
        "forbidden"
    );
    assert_eq!(
        read(&data, &ctx, "get_list", list.clone()).unwrap()["exclude_from_search"],
        false
    );
    let receipt = write(&mut data, &allow(&ctx, &[command]), command, edit).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(
        read(&data, &ctx, "get_list", list).unwrap()["exclude_from_search"],
        true
    );
    assert_eq!(tasks(&data, &ctx, json!({"list":id(1)})), ["Toothbrush"]);
    let hits = read(
        &data,
        &ctx,
        "search",
        json!({"text":"tooth","kinds":["task"]}),
    )
    .unwrap();
    assert_eq!(titles(hits), ["Toothbrush"]);
}

#[test]
fn keeping_a_task_or_list_only_changes_the_calendar_backlog_query() {
    let mut other = task(12, "Someday idea");
    other.list = id(2);
    let mut meeting = task(13, "Meeting");
    meeting.event = true;
    meeting.plans = vec![plan(30, "2027-01-14", Some(540))];
    let (mut data, ctx) = fixture(vec![task(11, "Buy paint"), other, meeting]);
    let backlog = json!({"status":"open","placement":"none","keep_on_list":false});
    assert_eq!(
        tasks(&data, &ctx, backlog.clone()),
        ["Buy paint", "Someday idea"]
    );

    let keep = |keep: bool| json!({"id":id(11),"expected_revision":1,"keep_on_list":keep});
    let denied = allow(&ctx, &["set_starred", "set_list_keep_on_list"]);
    let refused = write(&mut data, &denied, "set_keep_on_list", keep(true)).unwrap_err();
    assert_eq!(refused.code, "forbidden");
    let one = allow(&ctx, &["set_keep_on_list"]);
    let receipt = write(&mut data, &one, "set_keep_on_list", keep(true)).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(tasks(&data, &ctx, backlog.clone()), ["Someday idea"]);
    // Setting the same choice again is a no-op with the same revision.
    let again = write(&mut data, &one, "set_keep_on_list", keep(true)).unwrap();
    assert_eq!(again["revision"], 1);

    let whole = json!({"id":id(2),"expected_revision":1,"keep_on_list":true});
    let refused = write(&mut data, &one, "set_list_keep_on_list", whole.clone()).unwrap_err();
    assert_eq!(refused.code, "forbidden");
    write(&mut data, &ctx, "set_list_keep_on_list", whole).unwrap();
    assert!(tasks(&data, &ctx, backlog).is_empty());

    // Everything else still finds both tasks, including the literal view.
    for args in [
        json!({}),
        json!({"placement":"none"}),
        json!({"view":"Unscheduled"}),
        json!({"keep_on_list":true}),
        json!({"text":"unscheduled"}),
    ] {
        assert_eq!(tasks(&data, &ctx, args), ["Buy paint", "Someday idea"]);
    }
    let row = read(&data, &ctx, "get_task", json!({"id":"Someday idea"})).unwrap();
    assert_eq!(row["keep_on_list"], false, "only its list is kept");
    let list = read(&data, &ctx, "get_list", json!({"id":"Someday"})).unwrap();
    assert_eq!(list["keep_on_list"], true);

    // A kept task can still be planned, and planning keeps the choice.
    write(
        &mut data,
        &ctx,
        "schedule_session",
        json!({"task_id":id(11),"day":"2027-01-14","start":"10:00","minutes":30}),
    )
    .unwrap();
    assert!(data.items[0].keep_on_list);
    let day = read(&data, &ctx, "get_calendar", json!({"date":"2027-01-14"})).unwrap();
    assert_eq!(titles(day), ["Meeting", "Buy paint"]);

    // Appointments are never in the backlog, so there is nothing to keep.
    let event = json!({"id":id(13),"expected_revision":1,"keep_on_list":true});
    assert_eq!(
        write(&mut data, &ctx, "set_keep_on_list", event)
            .unwrap_err()
            .code,
        "not_found"
    );
    let blind = allow(&ctx, &["list_tasks", "get_day_list", "list_sessions"]);
    assert_eq!(
        read(&data, &blind, "list_tasks", json!({"keep_on_list":true}))
            .unwrap_err()
            .code,
        "forbidden",
        "the filter would reveal a list setting"
    );
}

#[test]
fn a_session_stays_upcoming_for_its_elapsed_minutes_across_dst() {
    let with = |n, title: &str, p: Plan| Item {
        plans: vec![p],
        ..task(n, title)
    };
    let (mut data, mut ctx) = fixture(vec![
        with(11, "Spring", plan(31, "2027-03-14", Some(105))),
        with(
            12,
            "All day",
            Plan {
                minutes: 1440,
                ..plan(32, "2027-03-14", Some(0))
            },
        ),
        with(13, "Fall", plan(33, "2027-11-07", Some(90))),
    ]);
    data.views = vec![view(40, "To plan", |v| v.no_upcoming = true)];
    for (now, expected) in [
        // 01:45 plus an hour ends at 03:45, because 02:00 to 03:00 is skipped.
        ("2027-03-14T07:10:00Z", vec![]),
        ("2027-03-14T07:44:59Z", vec![]),
        ("2027-03-14T07:45:00Z", vec!["Spring"]),
        // The 23-hour day leaves the last hour of a full-day session to run
        // after midnight.
        ("2027-03-15T04:59:00Z", vec!["Spring"]),
        ("2027-03-15T05:00:00Z", vec!["Spring", "All day"]),
        // The first 01:30 plus an hour is the second 01:30.
        ("2027-11-07T06:29:00Z", vec!["Spring", "All day"]),
        ("2027-11-07T06:30:00Z", vec!["Spring", "All day", "Fall"]),
    ] {
        ctx.now = at(now);
        for args in [
            json!({"view":"To plan"}),
            json!({"placement":"no_upcoming"}),
        ] {
            assert_eq!(tasks(&data, &ctx, args), expected, "{now}");
        }
        let upcoming = tasks(&data, &ctx, json!({"placement":"upcoming"}));
        assert_eq!(upcoming.len(), 3 - expected.len(), "{now}");
    }
}

#[test]
fn a_session_running_past_midnight_is_upcoming_until_a_completion_settles_it() {
    let mut rows = vec![task(11, "Running"), task(12, "Settled")];
    for (row, n) in rows.iter_mut().zip(31..) {
        row.plans = vec![Plan {
            minutes: 1440,
            ..plan(n, "2027-03-14", Some(0))
        }];
        row.due = Some(day("2027-03-21"));
        row.due_repeat = Some(DueRepeat::Weekly {});
    }
    rows[1].completions = vec![Completion {
        id: id(33),
        due: day("2027-03-14"),
        completed_on: day("2027-03-14"),
        next_due: day("2027-03-21"),
    }];
    let (data, mut ctx) = fixture(rows);
    // 00:30 the next day. web/test/list-rules.test.ts checks the same instant.
    ctx.now = at("2027-03-15T04:30:00Z");
    for (placement, expected) in [("upcoming", "Running"), ("no_upcoming", "Settled")] {
        assert_eq!(
            tasks(&data, &ctx, json!({"placement":placement})),
            [expected]
        );
    }
}

#[test]
fn title_order_folds_letters_and_keeps_leading_spaces() {
    let titles = ["Apple", "\u{1f600}", "\u{ff21}", "σασα", "ΣΑΣ", " Zebra"];
    let rows = titles.iter().zip(11..).map(|(t, n)| task(n, t)).collect();
    let (data, ctx) = fixture(rows);
    assert_eq!(
        tasks(&data, &ctx, json!({"sort":"title"})),
        [" Zebra", "Apple", "ΣΑΣ", "σασα", "\u{ff21}", "\u{1f600}"]
    );
}

#[test]
fn sorting_keeps_manual_order_for_ties_and_puts_missing_values_last() {
    let mut rows = vec![
        task(11, "banana"),
        task(12, "Apple"),
        task(13, "cherry"),
        task(14, "Date"),
    ];
    rows[0].due = Some(day("2027-02-01"));
    rows[2].due = Some(day("2027-01-20"));
    rows[3].due = Some(day("2027-02-01"));
    rows[1].focus = true;
    rows[3].focus = true;
    rows[0].created_at = Some(at("2027-01-03T10:00:00Z"));
    rows[1].created_at = Some(at("2027-01-01T10:00:00Z"));
    rows[3].created_at = Some(at("2027-01-02T10:00:00.250Z"));
    let (data, ctx) = fixture(rows);
    let before = data.clone();
    for (sort, descending, expected) in [
        ("manual", false, ["banana", "Apple", "cherry", "Date"]),
        ("title", false, ["Apple", "banana", "cherry", "Date"]),
        ("due", false, ["cherry", "banana", "Date", "Apple"]),
        ("due", true, ["banana", "Date", "cherry", "Apple"]),
        ("starred", false, ["Apple", "Date", "banana", "cherry"]),
        ("starred", true, ["banana", "cherry", "Apple", "Date"]),
        ("created", false, ["Apple", "Date", "banana", "cherry"]),
        ("created", true, ["banana", "Date", "Apple", "cherry"]),
    ] {
        let args = json!({"sort":sort,"descending":descending});
        assert_eq!(
            tasks(&data, &ctx, args.clone()),
            expected,
            "{sort} {descending}"
        );
        // Paging through a snapshot keeps the same total order.
        let mut paged = Vec::new();
        let mut next = args;
        next["limit"] = json!(1);
        loop {
            let page = read(&data, &ctx, "list_tasks", next.clone()).unwrap();
            next["cursor"] = page["next_cursor"].clone();
            paged.extend(titles(page));
            if next["cursor"].is_null() {
                break;
            }
        }
        assert_eq!(paged, expected);
    }
    assert_eq!(data, before);
    let known = read(&data, &ctx, "get_task", json!({"id":id(14)})).unwrap();
    assert_eq!(known["created_at"], "2027-01-02T10:00:00.250Z");
    let unknown = read(&data, &ctx, "get_task", json!({"id":id(13)})).unwrap();
    assert!(unknown.get("created_at").is_none());
}

#[test]
fn capture_time_defaults_to_now_and_never_exceeds_it() {
    let (mut data, mut ctx) = fixture(vec![]);
    ctx.now = at("2027-01-13T16:15:00.123456789Z");
    for (n, claimed, expected) in [
        (20, None, "2027-01-13T16:15:00.123Z"),
        (21, Some("2027-01-12T08:00:00Z"), "2027-01-12T08:00:00Z"),
        (22, Some("2030-01-01T00:00:00Z"), "2027-01-13T16:15:00.123Z"),
    ] {
        let mut args = json!({"id":id(n),"list_id":id(1),"title":"Captured"});
        if let Some(claimed) = claimed {
            args["created_at"] = json!(claimed);
        }
        write(&mut data, &ctx, "create_task", args).unwrap();
        assert_eq!(data.items.last().unwrap().created_at, Some(at(expected)));
    }
    write(
        &mut data,
        &ctx,
        "create_event",
        json!({"list_id":id(1),"title":"Meet","day":"2027-01-14","start":"09:00"}),
    )
    .unwrap();
    assert!(data.items.last().unwrap().created_at.is_some());

    // An explicit null is an answer, not an omission.
    for (name, extra) in [
        ("create_task", json!({})),
        ("create_event", json!({"day":"2027-01-14","start":"11:00"})),
    ] {
        let mut args = json!({"list_id":id(1),"title":"Undated","created_at":null});
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        write(&mut data, &ctx, name, args).unwrap();
        assert_eq!(data.items.last().unwrap().created_at, None, "{name}");
    }
}

fn view(n: u128, name: &str, set: impl FnOnce(&mut View)) -> View {
    let mut view = View {
        id: id(n),
        revision: 1,
        name: name.into(),
        ..Default::default()
    };
    set(&mut view);
    view
}

#[test]
fn view_conditions_follow_the_owner_date_and_combine_with_fixed_filters() {
    let due = |n, title: &str, date: &str| Item {
        due: Some(day(date)),
        ..task(n, title)
    };
    let mut done = due(16, "Paid", "2027-01-12");
    done.done = true;
    let mut rent = due(17, "Rent", "2026-12-20");
    rent.due_repeat = Some(DueRepeat::Monthly { day: 20 });
    let mut tagged = due(18, "Poster", "2027-01-15");
    tagged.tags = vec![id(5)];
    let (mut data, ctx) = fixture(vec![
        due(11, "Yesterday", "2027-01-12"),
        due(12, "Today", "2027-01-13"),
        due(13, "Seventh day", "2027-01-20"),
        due(14, "Eighth day", "2027-01-21"),
        task(15, "No deadline"),
        done,
        rent,
        tagged,
    ]);
    data.views = vec![
        view(40, "Week", |v| v.due_within_days = Some(7)),
        view(41, "Late", |v| v.overdue = true),
        view(42, "Late or today", |v| {
            v.overdue = true;
            v.due_within_days = Some(0);
        }),
        view(43, "Loose week", |v| {
            v.due_within_days = Some(7);
            v.untagged = true;
        }),
        view(44, "Design week", |v| {
            v.due_within_days = Some(7);
            v.tags_all = vec![id(5)];
        }),
        view(45, "Repeats", |v| v.recurring = true),
    ];
    let names = |ctx: &Context, view: &str| tasks(&data, ctx, json!({"view":view}));
    // Rent was last due in December and repeats on the 20th of January.
    assert_eq!(
        names(&ctx, "Week"),
        ["Today", "Seventh day", "Rent", "Poster"]
    );
    assert_eq!(names(&ctx, "Late"), ["Yesterday", "Rent"]);
    assert_eq!(names(&ctx, "Late or today"), ["Yesterday", "Today", "Rent"]);
    assert_eq!(names(&ctx, "Loose week"), ["Today", "Seventh day", "Rent"]);
    assert_eq!(names(&ctx, "Design week"), ["Poster"]);
    assert_eq!(names(&ctx, "Repeats"), ["Rent"]);
    // The same tasks as the direct date filter.
    assert_eq!(
        names(&ctx, "Week"),
        tasks(
            &data,
            &ctx,
            json!({"due_from":"today","due_to":"2027-01-20"})
        )
    );

    // One minute to midnight in New York is already the 14th in UTC.
    let mut clock = ctx.clone();
    clock.now = at("2027-01-14T04:59:00Z");
    assert_eq!(names(&clock, "Late"), ["Yesterday", "Rent"]);
    clock.now = at("2027-01-14T05:00:00Z");
    assert_eq!(names(&clock, "Late"), ["Yesterday", "Today", "Rent"]);
    assert_eq!(
        names(&clock, "Week"),
        ["Seventh day", "Eighth day", "Rent", "Poster"]
    );
}

#[test]
fn deadline_conditions_follow_every_repeat_rule_as_it_advances() {
    let every = |n, title: &str, date: &str, rule| Item {
        due: Some(day(date)),
        due_repeat: Some(rule),
        ..task(n, title)
    };
    // A finished repeat that stopped is history, not a repeating task.
    let mut stopped = every(16, "Stopped", "2027-01-12", DueRepeat::Daily {});
    stopped.due_repeat = None;
    let (mut data, ctx) = fixture(vec![
        every(11, "Daily", "2027-01-12", DueRepeat::Daily {}),
        every(12, "Weekly", "2027-01-08", DueRepeat::Weekly {}),
        every(13, "Monthly", "2026-12-31", DueRepeat::Monthly { day: 31 }),
        every(14, "Yearly", "2027-01-14", DueRepeat::Yearly { day: 14 }),
        every(
            15,
            "After",
            "2027-01-12",
            DueRepeat::AfterCompletion { days: 7 },
        ),
        stopped,
    ]);
    data.views = vec![
        view(40, "Repeats", |v| v.recurring = true),
        view(41, "Late", |v| v.overdue = true),
        view(42, "Soon", |v| v.due_within_days = Some(6)),
        view(43, "Late or soon", |v| {
            v.overdue = true;
            v.due_within_days = Some(6);
        }),
    ];
    let names = |data: &Data, view: &str| tasks(data, &ctx, json!({"view":view}));
    let repeats = ["Daily", "Weekly", "Monthly", "Yearly", "After"];
    let late = ["Daily", "Weekly", "Monthly", "After", "Stopped"];
    assert_eq!(names(&data, "Repeats"), repeats);
    assert_eq!(names(&data, "Late"), late);
    // The next date counted from a completion is unknown until it happens.
    assert_eq!(names(&data, "Soon"), ["Daily", "Weekly", "Yearly"]);
    assert_eq!(
        names(&data, "Late or soon"),
        ["Daily", "Weekly", "Monthly", "Yearly", "After", "Stopped"]
    );

    for n in 11..=16 {
        let args = json!({"id":id(n),"expected_revision":1});
        write(&mut data, &ctx, "complete_task", args).unwrap();
    }
    let due: Vec<_> = data.items.iter().map(|i| json!(i.due)).collect();
    assert_eq!(
        due,
        [
            "2027-01-13",
            "2027-01-15",
            "2027-01-31",
            "2028-01-14",
            "2027-01-20",
            "2027-01-12"
        ]
    );
    assert_eq!(names(&data, "Repeats"), repeats);
    assert!(names(&data, "Late").is_empty());
    assert_eq!(names(&data, "Soon"), ["Daily", "Weekly"]);
}

#[test]
fn no_upcoming_plan_tracks_the_clock_and_agrees_with_the_placement_filter() {
    let with = |n, title: &str, plans: Vec<Plan>| Item {
        plans,
        ..task(n, title)
    };
    let weekly = |n, d: &str| Plan {
        repeat: Some("weekly".into()),
        ..plan(n, d, Some(540))
    };
    let mut meeting = with(19, "Meeting", vec![plan(39, "2027-01-04", Some(540))]);
    meeting.event = true;
    let (mut data, ctx) = fixture(vec![
        with(11, "Nothing", vec![]),
        with(12, "Missed", vec![plan(31, "2027-01-12", Some(540))]),
        with(13, "Today list", vec![plan(32, "2027-01-13", None)]),
        with(14, "Running", vec![plan(33, "2027-01-13", Some(660))]),
        with(
            15,
            "Finished",
            vec![Plan {
                finished: true,
                ..plan(34, "2027-01-15", Some(540))
            }],
        ),
        with(16, "Weekly", vec![weekly(35, "2027-01-06")]),
        with(
            17,
            "Weekly ended",
            vec![Plan {
                until: Some(day("2027-01-13")),
                ..weekly(36, "2027-01-06")
            }],
        ),
        meeting,
    ]);
    data.views = vec![
        view(40, "To plan", |v| v.no_upcoming = true),
        view(41, "Repeats", |v| v.recurring = true),
    ];
    let expected = ["Nothing", "Missed", "Finished", "Weekly ended"];
    assert_eq!(tasks(&data, &ctx, json!({"view":"To plan"})), expected);
    assert_eq!(
        tasks(&data, &ctx, json!({"placement":"no_upcoming"})),
        expected
    );
    // Completing a task retires its plans. A view still asks for open work,
    // while the plain filter leaves the task's status to the caller.
    let mut done = data.clone();
    for item in done.items.iter_mut().filter(|i| !i.event) {
        item.done = true;
    }
    assert!(tasks(&done, &ctx, json!({"view":"To plan"})).is_empty());
    assert_eq!(
        tasks(&done, &ctx, json!({"placement":"no_upcoming"})).len(),
        7
    );
    let open = json!({"placement":"no_upcoming","status":"open"});
    assert!(tasks(&done, &ctx, open).is_empty());

    // The running session ends at noon.
    let mut noon = ctx.clone();
    noon.now = at("2027-01-13T17:00:00Z");
    assert!(tasks(&data, &noon, json!({"view":"To plan"})).contains(&"Running".into()));

    // Past appointments have nothing left to plan, so the view leaves them out.
    let agenda = |view: &str, from: &str, to: &str| {
        titles(
            read(
                &data,
                &ctx,
                "query_view",
                json!({"view":view,"layout":"calendar","from":from,"to":to}),
            )
            .unwrap(),
        )
    };
    assert_eq!(
        agenda("To plan", "2027-01-04", "2027-01-15"),
        ["Weekly ended", "Missed", "Weekly ended", "Finished"]
    );
    assert_eq!(
        agenda("Repeats", "2027-01-13", "2027-01-20"),
        ["Weekly", "Weekly ended", "Weekly"]
    );
}

#[test]
fn a_calendar_reader_cannot_learn_that_a_task_is_complete() {
    let mut item = task(11, "Write");
    item.plans = vec![plan(31, "2027-01-14", Some(540))];
    let (mut data, ctx) = fixture(vec![item]);
    data.views = vec![
        view(40, "To plan", |v| v.no_upcoming = true),
        view(41, "Everything here", |_| {}),
    ];
    let mut done = data.clone();
    done.items[0].done = true;
    let calendar = allow(
        &ctx,
        &[
            "query_view",
            "list_views",
            "get_day_list",
            "list_sessions",
            "list_events",
        ],
    );
    let ask = |data: &Data, filter: Value| {
        let mut args = json!({"layout":"calendar","date":"2027-01-14"});
        args.as_object_mut()
            .unwrap()
            .extend(filter.as_object().unwrap().clone());
        read(data, &calendar, "query_view", args)
    };
    for filter in [
        json!({"view":"To plan"}),
        json!({"placement":"upcoming"}),
        json!({"placement":"no_upcoming"}),
    ] {
        for data in [&data, &done] {
            let error = ask(data, filter.clone()).unwrap_err();
            assert_eq!(error.code, "forbidden", "{filter}");
        }
    }
    // Anything the reader may ask looks the same before and after completion.
    let plain = |data: &Data| ask(data, json!({"view":"Everything here"})).unwrap()["rows"].clone();
    assert_eq!(plain(&data), plain(&done));
    assert_eq!(plain(&data)[0]["title"], "Write");
    // Appointments have no completion state to protect.
    let events = json!({"placement":"upcoming","kinds":["event"]});
    assert!(ask(&data, events).is_ok());
}

#[test]
fn a_due_condition_leaves_out_completed_tasks() {
    let mut rows = vec![task(11, "Open"), task(12, "Closed"), task(13, "Late")];
    rows[0].due = Some(day("2027-01-13"));
    rows[1].due = Some(day("2027-01-13"));
    rows[1].done = true;
    rows[2].due = Some(day("2027-01-12"));
    let (mut data, ctx) = fixture(rows);
    data.views = vec![view(40, "Soon", |v| {
        v.due_within_days = Some(7);
        v.overdue = true;
    })];
    assert_eq!(tasks(&data, &ctx, json!({"view":"Soon"})), ["Open", "Late"]);
}

#[test]
fn reminders_sort_by_the_item_they_belong_to() {
    let mut rows = vec![
        task(11, "First alert"),
        task(12, "Second alert"),
        task(13, "Third alert"),
    ];
    for (n, row) in rows.iter_mut().enumerate() {
        let hour = 600 + 60 * n as i32;
        row.plans = vec![plan(31 + n as u128, "2027-01-14", Some(hour))];
    }
    rows[0].created_at = Some(at("2027-01-03T10:00:00Z"));
    rows[1].created_at = Some(at("2027-01-01T10:00:00Z"));
    rows[1].focus = true;
    rows[0].due = Some(day("2027-01-20"));
    rows[2].due = Some(day("2027-01-18"));
    // Manual order differs from both the alert times and the IDs.
    rows[2].order = 1;
    let (data, ctx) = fixture(rows);
    let sorted = |sort: Value| {
        let mut args = json!({"date":"2027-01-14"});
        args.as_object_mut()
            .unwrap()
            .extend(sort.as_object().unwrap().clone());
        titles(read(&data, &ctx, "list_reminders", args).unwrap())
    };
    let (first, second, third) = ("First alert", "Second alert", "Third alert");
    for (sort, expected) in [
        (json!({}), [first, second, third]),
        (
            json!({"sort":"time","descending":true}),
            [third, second, first],
        ),
        (json!({"sort":"created"}), [second, first, third]),
        (
            json!({"sort":"created","descending":true}),
            [first, second, third],
        ),
        (json!({"sort":"starred"}), [second, third, first]),
        (
            json!({"sort":"starred","descending":true}),
            [third, first, second],
        ),
        (json!({"sort":"due"}), [third, first, second]),
        (json!({"sort":"manual"}), [third, first, second]),
    ] {
        assert_eq!(sorted(sort.clone()), expected, "{sort}");
    }
    let alerts = allow(&ctx, &["list_reminders", "list_sessions"]);
    let created = json!({"date":"2027-01-14","sort":"created"});
    assert_eq!(
        read(&data, &alerts, "list_reminders", created)
            .unwrap_err()
            .code,
        "forbidden",
        "creation times belong to the task"
    );
}

#[test]
fn a_reminder_reader_cannot_learn_the_order_of_tasks() {
    // The later alert has the lower plan ID, so neither ID nor manual order can
    // pass for the alert time.
    let mut rows = vec![task(11, "Later"), task(12, "Earlier")];
    rows[0].plans = vec![plan(31, "2027-01-14", Some(660))];
    rows[1].plans = vec![plan(32, "2027-01-14", Some(600))];
    (rows[0].order, rows[1].order) = (1, 2);
    let (data, ctx) = fixture(rows);
    let mut swapped = data.clone();
    (swapped.items[0].order, swapped.items[1].order) = (2, 1);
    let alerts = allow(&ctx, &["list_reminders", "list_sessions", "list_lists"]);
    for sort in ["manual", "starred"] {
        for descending in [false, true] {
            let args = json!({"date":"2027-01-14","sort":sort,"descending":descending});
            let order = |data: &Data, ctx: &Context| {
                titles(read(data, ctx, "list_reminders", args.clone()).unwrap())
            };
            let restricted = order(&data, &alerts);
            assert_eq!(restricted, order(&swapped, &alerts), "{args}");
            let expected = if sort == "manual" && descending {
                ["Later", "Earlier"]
            } else {
                ["Earlier", "Later"]
            };
            assert_eq!(restricted, expected, "{args}");
            // A reader of tasks still gets their manual order.
            assert_ne!(order(&data, &ctx), order(&swapped, &ctx), "{args}");
        }
    }
}

#[test]
fn a_history_reader_cannot_learn_the_order_of_tasks() {
    let entry = |n: u128, completed: &str| Completion {
        id: id(n),
        due: day("2027-01-08"),
        completed_on: day(completed),
        next_due: day("2027-01-15"),
    };
    let mut rows = vec![task(11, "Later"), task(12, "Earlier")];
    for row in &mut rows {
        row.due = Some(day("2027-01-15"));
        row.due_repeat = Some(DueRepeat::Weekly {});
    }
    rows[0].completions = vec![entry(31, "2027-01-10")];
    rows[1].completions = vec![entry(32, "2027-01-09")];
    (rows[0].order, rows[1].order) = (1, 2);
    let (data, ctx) = fixture(rows);
    let mut swapped = data.clone();
    (swapped.items[0].order, swapped.items[1].order) = (2, 1);
    let history = allow(&ctx, &["list_completions", "list_lists"]);
    for sort in ["manual", "starred"] {
        let args = json!({"sort":sort});
        let order = |data: &Data, ctx: &Context| {
            titles(read(data, ctx, "list_completions", args.clone()).unwrap())
        };
        let restricted = order(&data, &history);
        assert_eq!(restricted, order(&swapped, &history), "{args}");
        assert_eq!(restricted, ["Earlier", "Later"], "{args}");
        // A reader of tasks still gets their manual order.
        assert_ne!(order(&data, &ctx), order(&swapped, &ctx), "{args}");
    }
}

#[test]
fn the_overdue_layout_publishes_the_order_it_uses() {
    let mut rows = vec![task(11, "Later in list"), task(12, "Earlier in list")];
    for row in &mut rows {
        row.due = Some(day("2027-01-10"));
    }
    rows[1].order = 1;
    let mut other = task(10, "Other list");
    (other.list, other.due) = (id(2), rows[0].due);
    rows.push(other);
    let (data, ctx) = fixture(rows);
    let page = read(&data, &ctx, "query_view", json!({"layout":"overdue"})).unwrap();
    assert_eq!(
        titles(page),
        ["Earlier in list", "Later in list", "Other list"]
    );
    let view = read(&data, &ctx, "get_view", json!({"id":"Everything"})).unwrap();
    let layouts = view["view"]["layouts"].as_array().unwrap();
    let overdue = layouts.iter().find(|l| l["layout"] == "overdue").unwrap();
    assert_eq!(
        overdue["order"],
        json!(["due", "list_order", "task_order", "id"])
    );
}

#[test]
fn agents_save_replace_and_read_conditions_with_matching_grants() {
    let (mut data, ctx) = fixture(vec![task(11, "Write")]);
    for (bad, code) in [
        (json!({"untagged":true,"tags_any":[id(5)]}), "invalid_input"),
        (json!({"due_within_days":367}), "invalid_input"),
        (
            json!({"no_estimate":true,"min_estimate_minutes":1}),
            "invalid_input",
        ),
        (
            json!({"min_estimate_minutes":30,"max_estimate_minutes":10}),
            "invalid_input",
        ),
        (json!({"max_estimate_minutes":0}), "invalid_input"),
        (json!({"due_within_days":-1}), "invalid_input"),
        (json!({"due_within_days":"seven"}), "invalid_input"),
        (json!({"stale":true}), "invalid_input"),
    ] {
        let mut args = json!({"name":"Bad","all_lists":true});
        args.as_object_mut()
            .unwrap()
            .extend(bad.as_object().unwrap().clone());
        let error = write(&mut data, &ctx, "create_view", args).unwrap_err();
        assert_eq!(error.code, code, "{bad}");
    }
    let mut args = json!({"id":id(40),"name":"Plan me","all_lists":true,"exclude_lists":[id(2)],
        "due_within_days":7,"overdue":true,"no_upcoming":true,"untagged":true,"recurring":true,
        "tags_none":[id(5)]});
    write(&mut data, &ctx, "create_view", args.clone()).unwrap();
    let info = read(&data, &ctx, "get_view", json!({"id":"Plan me"})).unwrap();
    for (key, value) in [
        ("due_within_days", json!(7)),
        ("overdue", json!(true)),
        ("no_upcoming", json!(true)),
        ("untagged", json!(true)),
        ("recurring", json!(true)),
    ] {
        assert_eq!(info["view"][key], value, "{key}");
    }
    let found = read(
        &data,
        &ctx,
        "search",
        json!({"kinds":["view"],"text":"due within 7 days recurring"}),
    )
    .unwrap();
    assert_eq!(titles(found), ["Plan me"]);

    // Replacing the filter clears omitted conditions, like the other filters.
    args = json!({"id":id(40),"expected_revision":data.views[0].revision,"focus_on_open":"keep","all_lists":true,"recurring":true});
    write(&mut data, &ctx, "update_view", args).unwrap();
    let saved = &data.views[0];
    assert!(saved.recurring && !saved.untagged && !saved.overdue && !saved.no_upcoming);
    assert_eq!(saved.due_within_days, None);

    // Sessions are readable on their own, so asking for them shows which
    // grant the condition itself needs.
    let base = ["query_view", "list_views", "list_events"];
    for (set, missing) in [
        (json!({"untagged":true}), vec!["list_tags"]),
        (
            json!({"no_upcoming":true}),
            vec!["list_tasks", "get_day_list", "list_sessions"],
        ),
        (
            json!({"recurring":true}),
            vec!["list_tasks", "get_day_list", "list_sessions"],
        ),
        (json!({"no_estimate":true}), vec!["list_tasks"]),
        (json!({"max_estimate_minutes":15}), vec!["list_tasks"]),
        (json!({"overdue":true}), vec!["list_tasks"]),
    ] {
        let mut args = json!({"id":id(40),"expected_revision":data.views[0].revision,"focus_on_open":"keep","all_lists":true});
        args.as_object_mut()
            .unwrap()
            .extend(set.as_object().unwrap().clone());
        write(&mut data, &ctx, "update_view", args).unwrap();
        let mut kinds = vec!["event"];
        if missing.contains(&"list_sessions") {
            kinds.push("session");
        }
        let query = json!({"view":"Plan me","kinds":kinds,"date":"today"});
        for hole in &missing {
            let grants: Vec<_> = base
                .iter()
                .chain(missing.iter().filter(|g| *g != hole))
                .copied()
                .collect();
            let error = read(&data, &allow(&ctx, &grants), "query_view", query.clone());
            assert_eq!(error.unwrap_err().code, "forbidden", "{set} without {hole}");
        }
        let all: Vec<_> = base.iter().chain(&missing).copied().collect();
        read(&data, &allow(&ctx, &all), "query_view", query).unwrap();
    }
    let events = allow(&ctx, &["query_view", "list_views", "list_events"]);
    let query = json!({"view":"Plan me","kinds":["event"],"date":"today"});
    assert_eq!(
        read(&data, &events, "query_view", query).unwrap_err().code,
        "forbidden",
        "an overdue condition is about tasks"
    );
}

#[tokio::test]
async fn upgrade_dates_logged_items_and_leaves_phone_imports_unknown() {
    use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("before.sqlite");
    let mut old = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true),
    )
    .await
    .unwrap();
    let mut migrations = sqlx::migrate!("./migrations");
    migrations.migrations.to_mut().retain(|m| m.version < 8);
    migrations.run(&mut old).await.unwrap();
    let body = |n: u128, title: &str| json!({"id":id(n),"revision":3,"title":title,"list":id(1),"plans":[],"due":null,"due_repeat":null,"completions":[]});
    let inbox = json!({"id":id(1),"revision":1,"name":"Inbox"});
    let insert_item = "INSERT INTO items(id,body) VALUES(?,?)";
    for (insert, record) in [
        ("INSERT INTO lists(id,body) VALUES(?,?)", inbox),
        (insert_item, body(11, "Typed")),
        (insert_item, body(12, "Imported")),
    ] {
        sqlx::query(insert)
            .bind(record["id"].as_str())
            .bind(record.to_string())
            .execute(&mut old)
            .await
            .unwrap();
    }
    let undo = json!([[
        {"kind":"items","id":id(11),"revision":3,"value":body(11, "Before")},
        {"kind":"items","id":id(12),"revision":3,"value":null},
        {"kind":"items","id":id(13),"revision":0,"value":body(13, "Deleted")},
        {"kind":"lists","id":id(1),"revision":3,"value":{"id":id(1),"name":"Old","revision":1}}
    ],{"keep":"intact"}]);
    for sql in [
        "INSERT INTO meta VALUES(1,'00000000-0000-4000-8000-000000000003',5)",
        "INSERT INTO settings VALUES('zone','\"UTC\"')",
        "INSERT INTO devices(id,name,kind,registered,token_hash,grants) VALUES('a','Browser','device','2027-01-13',x'00','[]')",
        "INSERT INTO changes VALUES(2,'a','o2','create_task','2027-01-02T10:11:12.345678901+00:00'),(3,'a','o3','update_task','2027-01-03T00:00:00+00:00'),(4,'a','o4','import','2027-01-04T00:00:00+00:00'),(5,'a','o5','batch','2027-01-05T00:00:00+00:00')",
    ] {
        sqlx::query(sql).execute(&mut old).await.unwrap();
    }
    for (seq, n, removed) in [
        (2, 11, 0),
        (3, 11, 0),
        (4, 12, 0),
        (5, 12, 0),
        (3, 13, 0),
        (5, 13, 1),
    ] {
        sqlx::query("INSERT INTO change_records VALUES(?,'items',?,?)")
            .bind(seq)
            .bind(id(n).to_string())
            .bind(removed)
            .execute(&mut old)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO receipts VALUES('a','op',x'00',x'00','{}',?,5)")
        .bind(undo.to_string())
        .execute(&mut old)
        .await
        .unwrap();
    old.close().await.unwrap();

    let db = Database::open(&path, chrono_tz::UTC).await.unwrap();
    let mut tx = db.write().await.unwrap();
    let data = db.snapshot(&mut tx).await.unwrap().data;
    changes::validate(&data).unwrap();
    let created = |n| {
        data.items
            .iter()
            .find(|i| i.id == id(n))
            .unwrap()
            .created_at
    };
    assert_eq!(created(11), Some(at("2027-01-02T10:11:12.346Z")));
    assert_eq!(created(12), None, "an import only tells when it arrived");
    assert!(data.items.iter().all(|i| i.revision == 3));
    let stored: String = sqlx::query_scalar("SELECT undo FROM receipts")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let stored: Value = serde_json::from_str(&stored).unwrap();
    let mut expected = undo;
    expected[0][0]["value"]["created_at"] = json!("2027-01-02T10:11:12.346Z");
    expected[0][2]["value"]["created_at"] = json!("2027-01-03T00:00:00.000Z");
    assert_eq!(stored, expected);
}

#[test]
fn a_year_ahead_is_the_furthest_deadline_condition() {
    let (mut data, ctx) = fixture(vec![]);
    let mut far = task(11, "Renew");
    far.due = day("2027-01-13").checked_add_days(Days::new(366));
    data.items.push(far);
    data.views = vec![view(40, "Year", |v| v.due_within_days = Some(366))];
    assert_eq!(tasks(&data, &ctx, json!({"view":"Year"})), ["Renew"]);
}

#[test]
fn placements_do_not_reveal_completion_by_missed_flags_search_or_agenda_order() {
    let mut first = task(11, "First");
    let mut second = task(12, "Second");
    first.plans = vec![
        plan(30, "2027-01-12", Some(540)),
        plan(31, "2027-01-13", None),
    ];
    first.plans[1].order = 1;
    first.list = id(2);
    second.plans = vec![plan(32, "2027-01-13", None)];
    second.plans[0].order = 2;
    let (mut data, ctx) = fixture(vec![first, second]);
    let calendar = allow(
        &ctx,
        &[
            "query_view",
            "get_view",
            "get_day_list",
            "get_day_entry",
            "list_sessions",
            "search",
        ],
    );
    let args = json!({"layout":"agenda","kinds":["day_entry"]});
    let agenda =
        |data: &Data, ctx: &Context| titles(read(data, ctx, "query_view", args.clone()).unwrap());
    for sort in ["manual", "starred", "created", "due"] {
        assert_eq!(
            titles(read(&data, &ctx, "get_day_list", json!({"sort":sort})).unwrap()),
            ["First", "Second"]
        );
    }
    let layouts = read(&data, &calendar, "get_view", json!({"id":"Everything"})).unwrap();
    let rule = layouts["view"]["layouts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["layout"] == "agenda")
        .unwrap();
    assert!(
        !rule["order"]
            .as_array()
            .unwrap()
            .contains(&json!("open_day_entries_first"))
    );
    for args in [
        json!({"layout":"missed"}),
        json!({"layout":"agenda","kinds":["day_entry"],"missed":false}),
    ] {
        assert_eq!(
            read(&data, &calendar, "query_view", args).unwrap_err().code,
            "forbidden"
        );
    }
    let sessions = |data: &Data| read(data, &calendar, "list_sessions", json!({})).unwrap();
    let before = sessions(&data);
    assert!(before["rows"][0]["schedule"].get("missed").is_none());
    for complete in [false, true] {
        let first = &mut data.items[0];
        first.done = complete;
        if !complete {
            first.due = Some(day("2027-01-20"));
            first.due_repeat = Some(DueRepeat::Weekly {});
            first.completions.push(Completion {
                id: id(71),
                due: day("2027-01-13"),
                completed_on: day("2027-01-13"),
                next_due: day("2027-01-20"),
            });
        } else {
            first.completions.clear();
            first.due_repeat = None;
        }
        assert_eq!(agenda(&data, &ctx), ["Second", "First"]);
        assert_eq!(agenda(&data, &calendar), ["First", "Second"]);
        assert_eq!(sessions(&data), before);
        assert!(
            titles(read(&data, &calendar, "search", json!({"text":"missed"})).unwrap()).is_empty()
        );
    }
    data.items[0].done = false;
    assert!(titles(read(&data, &calendar, "search", json!({"text":"missed"})).unwrap()).is_empty());
    assert_eq!(
        titles(
            read(
                &data,
                &ctx,
                "search",
                json!({"text":"missed","kinds":["session"]})
            )
            .unwrap()
        ),
        ["First"]
    );
}

#[test]
fn dated_events_keep_capture_times_and_search_distinguishes_scheduled_from_unscheduled() {
    let mut event = task(11, "Meet");
    event.event = true;
    event.plans = vec![plan(31, "2027-01-13", Some(720))];
    event.created_at = Some(at("2027-01-10T08:00:00Z"));
    let mut scheduled = task(12, "Call Mom");
    scheduled.plans = vec![plan(32, "2027-01-13", None)];
    let (data, ctx) = fixture(vec![event, scheduled, task(13, "Call Dad")]);
    let created =
        read(&data, &ctx, "get_event", json!({"id":id(11)})).unwrap()["created_at"].clone();
    assert!(created.is_string());
    for name in ["list_events", "get_calendar", "query_view", "search"] {
        let rows = read(
            &data,
            &ctx,
            name,
            json!({"date":"today","kinds":["event"],"sort":"created"}),
        )
        .unwrap();
        assert_eq!(rows["rows"][0]["created_at"], created, "{name}");
    }
    for name in ["list_tasks", "search"] {
        for (text, expected) in [
            ("CALL scheduled", "Call Mom"),
            ("call UNSCHEDULED", "Call Dad"),
        ] {
            let hits = read(&data, &ctx, name, json!({"kinds":["task"],"text":text})).unwrap();
            assert_eq!(titles(hits), [expected]);
        }
    }
}

#[test]
fn completion_sort_uses_settled_due_and_recurring_checks_the_current_parent() {
    let mut item = task(11, "Read");
    item.due = Some(day("2027-01-20"));
    item.completions = vec![
        Completion {
            id: id(32),
            due: day("2027-01-06"),
            completed_on: day("2027-01-06"),
            next_due: day("2027-01-13"),
        },
        Completion {
            id: id(31),
            due: day("2027-01-13"),
            completed_on: day("2027-01-13"),
            next_due: day("2027-01-20"),
        },
    ];
    let (mut data, ctx) = fixture(vec![item]);
    let history = allow(&ctx, &["list_completions", "search"]);
    for name in ["list_completions", "search"] {
        for (desc, expected) in [(false, "2027-01-06"), (true, "2027-01-13")] {
            let result = read(
                &data,
                &history,
                name,
                json!({"kinds":["completion"],"sort":"due","descending":desc}),
            )
            .unwrap();
            assert_eq!(result["rows"][0]["completion"]["due"], expected);
        }
        for want in [true, false] {
            let args = json!({"kinds":["completion"],"recurring":want});
            assert_eq!(
                read(&data, &history, name, args.clone()).unwrap_err().code,
                "forbidden"
            );
            let count = |d: &Data| titles(read(d, &ctx, name, args.clone()).unwrap()).len();
            assert_eq!(count(&data), if want { 0 } else { 2 });
            data.items[0].due_repeat = Some(DueRepeat::Weekly {});
            assert_eq!(count(&data), if want { 2 } else { 0 });
            data.items[0].due_repeat = None;
        }
    }
}

#[test]
fn completed_dates_match_non_missed_sessions_and_the_same_reminders_in_mixed_searches() {
    let mut row = task(11, "Review");
    row.due = Some(day("2027-01-20"));
    row.due_repeat = Some(DueRepeat::Weekly {});
    row.completions.push(Completion {
        id: id(42),
        due: day("2027-01-13"),
        completed_on: day("2027-01-13"),
        next_due: day("2027-01-20"),
    });
    row.plans = vec![plan(31, "2027-01-13", Some(780))];
    row.plans[0].alert = "0".into();
    let (mut data, ctx) = fixture(vec![row]);
    for recurring in [false, true] {
        if recurring {
            data.items[0].plans[0].repeat = Some("weekly".into());
            data.items[0].plans[0].until = Some(day("2027-01-13"));
        }
        let filter = json!({"missed":false,"status":"completed"});
        let hit = read(&data, &ctx, "list_sessions", filter.clone()).unwrap();
        assert_eq!(hit["rows"][0]["done"], true);
        assert_eq!(hit["rows"][0]["schedule"]["missed"], false);
        assert_eq!(tasks(&data, &ctx, filter), ["Review"]);
        assert!(tasks(&data, &ctx, json!({"placement":"upcoming"})).is_empty());
    }
    data.items[0].plans[0].until = None;
    let mut reminder = Value::Null;
    for kinds in [json!(["reminder"]), json!(["reminder", "task"])] {
        for status in ["open", "completed"] {
            let rows = read(
                &data,
                &ctx,
                "search",
                json!({"kinds":kinds,"status":status,"text":status}),
            )
            .unwrap();
            let matching: Vec<_> = rows["rows"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|r| r["kind"] == "reminder" && r["reminder"]["day"] == "2027-01-13")
                .collect();
            if status == "open" {
                assert!(matching.is_empty());
            } else {
                assert_eq!(matching.len(), 1);
                assert_eq!(matching[0]["done"], true);
                if reminder.is_null() {
                    reminder = matching[0].clone();
                }
                assert_eq!(matching[0], &reminder);
            }
        }
    }
    let trigger = read(&data, &ctx, "get_reminder", json!({"id":reminder["id"]})).unwrap();
    assert_eq!(trigger["done"], true);
}

#[test]
fn missed_query_skips_a_long_run_of_catch_up_completions() {
    let mut row = task(11, "Review");
    let today = day("2027-01-13");
    row.due = Some(today - Days::new(1));
    row.due_repeat = Some(DueRepeat::Daily {});
    let mut session = plan(31, "2027-01-13", Some(780));
    session.day = today - Days::new(5001);
    session.repeat = Some("daily".into());
    for k in 0..5000 {
        let due = session.day + Days::new(k);
        row.completions.push(Completion {
            id: id(100 + k as u128),
            due,
            completed_on: today,
            next_due: due + Days::new(1),
        });
    }
    row.plans.push(session);
    let (data, ctx) = fixture(vec![row]);
    let result = read(
        &data,
        &ctx,
        "query_view",
        json!({"layout":"missed","limit":1}),
    )
    .unwrap();
    assert_eq!(result["rows"][0]["schedule"]["day"], "2027-01-12");
    assert!(result["next_cursor"].is_null());
}
