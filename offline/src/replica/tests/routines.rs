use super::*;

const FIRST: &str = "2027-01-01";
const SECOND: &str = "2027-01-02";
const THIRD: &str = "2027-01-03";

fn routine() -> Value {
    let mut t = item("Replace cat water", "", 40);
    t["plans"] = json!([{"id":PLAN,"revision":40,"day":FIRST,"minutes":60,
                         "repeat":"daily","alert":"08:00","order":1024}]);
    t
}

fn on(s: &Value, day: &str) -> Value {
    let item = s["working"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == TASK)
        .unwrap();
    let task: Item = parse(item.clone()).unwrap();
    let rows = task
        .plans
        .iter()
        .filter(|p| p.on_day_list(day.parse().unwrap()))
        .collect::<Vec<_>>();
    assert_eq!(rows.len(), 1, "{day}");
    json!(rows[0])
}

fn check(s: &mut Value, day: &str) {
    let plan = on(s, day);
    assert_eq!(plan["id"], PLAN);
    edit(
        s,
        "finish_day_entry",
        json!({"id":PLAN,"expected_revision":plan["revision"],"occurrence":day}),
    );
}

fn pull(s: &mut Value, other: Value) {
    call(s, "pull", feed(Some(40), 41, json!([other]))).unwrap();
}

fn accept(s: &mut Value, name: &str) -> Value {
    let msg = attempt(s);
    assert_eq!(msg["protocol"], SYNC_PROTOCOL);
    let step = &msg["body"]["steps"][0];
    assert_eq!(step["name"], name);
    let next = s["after"].as_i64().unwrap() + 1;
    let data = rules::apply(
        &parse(s["base"].clone()).unwrap(),
        DEVICE.parse().unwrap(),
        next,
        DateTime::from_timestamp_millis(NOW).unwrap(),
        "batch",
        msg["body"].clone(),
    )
    .unwrap();
    ack(s, &msg, next, true);
    let items = data
        .items
        .into_iter()
        .filter(|i| i.revision == next)
        .collect::<Vec<_>>();
    call(s, "pull", feed(Some(next - 1), next, json!(items))).unwrap();
    assert_eq!(get(s, "status")["conflicts"], json!([]));
    step["arguments"].clone()
}

#[test]
fn splitting_a_new_series_in_the_same_save_keeps_the_exception_id() {
    let mut s = paired(json!([item("Replace cat water", "", 40)]));
    call(
        &mut s,
        "edit",
        batch(json!([
            step(
                "add_to_day_list",
                json!({"task_id":TASK,"id":PLAN,"day":FIRST,"repeat":"daily"})
            ),
            step(
                "finish_day_entry",
                json!({"id":PLAN,"expected_revision":0,"occurrence":FIRST})
            ),
        ])),
    )
    .unwrap();
    let checked = on(&s, FIRST);
    edit(
        &mut s,
        "reopen_day_entry",
        json!({"id":checked["id"],"expected_revision":checked["revision"]}),
    );
    pull(&mut s, item("Replace cat water", "from desktop", 41));
    assert_eq!(on(&s, FIRST)["id"], checked["id"]);
    let msg = attempt(&mut s);
    assert_eq!(
        msg["body"]["steps"][1]["arguments"]["exception_id"],
        checked["id"]
    );
    accept(&mut s, "add_to_day_list");
    assert_eq!(accept(&mut s, "reopen_day_entry")["id"], checked["id"]);
    assert_eq!(on(&s, FIRST)["finished"], false);
    assert_eq!(on(&s, SECOND)["id"], PLAN);
}

#[test]
fn changing_a_rule_and_checking_a_day_uses_the_new_series() {
    let mut original = routine();
    original["plans"][0]["repeat"] = Value::Null;
    let mut s = paired(json!([original]));
    call(
        &mut s,
        "edit",
        batch(json!([
            step(
                "move_day_entry",
                json!({"id":PLAN,"expected_revision":40,"day":FIRST,
            "rule":{"action":"set","repeat":"daily"}})
            ),
            step(
                "finish_day_entry",
                json!({"id":PLAN,"expected_revision":40,"occurrence":SECOND})
            )
        ])),
    )
    .unwrap();
    let done = on(&s, SECOND);
    assert_eq!(
        attempt(&mut s)["body"]["steps"][1]["arguments"]["exception_id"],
        done["id"]
    );
    accept(&mut s, "move_day_entry");
    assert_eq!(on(&s, SECOND)["id"], done["id"]);
    assert_eq!(on(&s, SECOND)["finished"], true);
    assert_eq!(on(&s, THIRD)["finished"], false);
}

#[test]
fn future_clock_change_and_one_time_conversion_keep_their_dates_after_sync() {
    let mut s = paired(json!([routine()]));
    edit(
        &mut s,
        "set_reminder",
        json!({"id":PLAN, "source":"plan","clock":"09:30",
        "expected_revision":40,"occurrence":SECOND, "scope":"future"}),
    );
    let future = on(&s, SECOND);
    edit(
        &mut s,
        "schedule_day_entry",
        json!({"id":future["id"], "start":"10:00",
        "expected_revision":future["revision"],"occurrence":THIRD,"scope":"once"}),
    );
    let mut live = routine();
    live["revision"] = json!(41);
    live["notes"] = json!("Added elsewhere");
    pull(&mut s, live);
    assert_eq!(accept(&mut s, "set_reminder")["exception_id"], future["id"]);
    let scheduled = accept(&mut s, "schedule_day_entry");
    assert_eq!(scheduled["id"], future["id"]);
    assert_eq!(on(&s, FIRST)["alert"], "08:00");
    assert_eq!(on(&s, SECOND)["alert"], "09:30");
    assert_eq!(on(&s, SECOND)["skip"], json!([THIRD]));
    let task: Item = parse(s["working"]["items"][0].clone()).unwrap();
    let session = task
        .plans
        .iter()
        .find(|p| json!(p.id) == scheduled["exception_id"])
        .unwrap();
    assert_eq!(session.day.to_string(), THIRD);
    assert_eq!(session.start, Some(600));
    assert_eq!(session.carry.as_deref(), Some("09:30"));
    assert!(!session.routine() && !session.routine);
}

#[test]
fn offline_edits_target_the_same_day_after_replay_and_delivery() {
    let mut s = paired(json!([routine()]));
    check(&mut s, SECOND);
    let day = on(&s, SECOND);
    assert_eq!(day["finished"], true);
    edit(
        &mut s,
        "reopen_day_entry",
        json!({"id":day["id"],"expected_revision":day["revision"]}),
    );
    let rev = on(&s, FIRST)["revision"].clone();
    edit(
        &mut s,
        "remove_from_day_list",
        json!({"id":PLAN,"expected_revision":rev,"occurrence":FIRST,"scope":"once"}),
    );
    let mut live = routine();
    live["revision"] = json!(41);
    live["notes"] = json!("Added elsewhere");
    pull(&mut s, live);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(
        accept(&mut s, "finish_day_entry")["exception_id"],
        day["id"]
    );
    assert_eq!(accept(&mut s, "reopen_day_entry")["id"], day["id"]);
    let removed = accept(&mut s, "remove_from_day_list");
    assert_eq!(removed["occurrence"], FIRST);
    assert!(removed.get("exception_id").is_none());
    assert_eq!(on(&s, SECOND)["finished"], false);
    assert_eq!(on(&s, SECOND)["routine"], true);
    assert_eq!(on(&s, THIRD)["skip"], json!([FIRST, SECOND]));
    assert_eq!(s["working"]["items"][0]["notes"], "Added elsewhere");
    assert_eq!(get(&mut s, "status")["pending"], 0);
}

const NEIGHBOR: &str = "00000000-0000-4000-8000-000000000007";
const LAST: &str = "00000000-0000-4000-8000-000000000008";

fn with_neighbors() -> Value {
    let mut rows = vec![routine()];
    for (plan, rank) in [(NEIGHBOR, 2048), (LAST, 3072)] {
        let mut neighbor = item("Take vitamins", "", 40);
        neighbor["id"] = json!(Uuid::new_v4());
        neighbor["plans"] = json!([{
            "id":plan,"day":FIRST,"minutes":60,"repeat":"daily","order":rank,"revision":40
        }]);
        rows.push(neighbor);
    }
    paired(json!(rows))
}

fn reorder(s: &mut Value, day: &str, after: &str) -> Value {
    let plan = on(s, day);
    edit(
        s,
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":plan["revision"],"occurrence":day,"after":after}),
    )
}

fn task(s: &Value) -> Value {
    s["working"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == TASK)
        .unwrap()
        .clone()
}

#[test]
fn a_day_reorder_preserves_the_series_and_a_later_check_inherits_its_position() {
    let mut s = with_neighbors();
    let alarms = get(&mut s, "status")["alarm_seq"].clone();
    reorder(&mut s, SECOND, NEIGHBOR);
    let moved = on(&s, SECOND);
    assert_eq!(moved["id"], PLAN);
    assert_eq!(moved["order"], 1024);
    assert_eq!(moved["day_orders"], json!({SECOND:2560}));
    assert_eq!(moved["skip"], json!([]));
    assert_eq!(get(&mut s, "status")["alarm_seq"], alarms);
    check(&mut s, SECOND);
    let child = on(&s, SECOND)["id"].clone();
    assert_ne!(child, PLAN);
    let mut live = routine();
    live["revision"] = json!(41);
    live["focus"] = json!(true);
    pull(&mut s, live);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let args = accept(&mut s, "reorder_day_entry");
    assert!(args.get("exception_id").is_none());
    assert_eq!(args["id"], PLAN);
    assert_eq!(args["occurrence"], SECOND);
    assert_eq!(accept(&mut s, "finish_day_entry")["exception_id"], child);
    assert_eq!(on(&s, SECOND)["finished"], true);
    assert_eq!(on(&s, SECOND)["order"], 2560);
    assert_eq!(on(&s, THIRD)["order"], 1024);
    assert_eq!(on(&s, THIRD)["finished"], false);
    assert!(on(&s, THIRD).get("day_orders").is_none());
}

#[test]
fn a_reorder_and_a_check_or_reorder_on_independent_dates_merge_in_either_direction() {
    for (phone_check, desktop_check) in [(false, false), (false, true), (true, false)] {
        let mut s = with_neighbors();
        let mut desktop = s.clone();
        if phone_check {
            check(&mut s, SECOND);
        } else {
            reorder(&mut s, SECOND, LAST);
        }
        if desktop_check {
            check(&mut desktop, THIRD);
        } else {
            reorder(&mut desktop, THIRD, NEIGHBOR);
        }
        pull(&mut s, task(&desktop));
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        accept(
            &mut s,
            if phone_check {
                "finish_day_entry"
            } else {
                "reorder_day_entry"
            },
        );
        assert_eq!(on(&s, SECOND)["finished"], phone_check);
        assert_eq!(on(&s, THIRD)["finished"], desktop_check);
        let root = on(&s, FIRST);
        assert_eq!(
            root["day_orders"][SECOND],
            json!((!phone_check).then_some(4096))
        );
        assert_eq!(
            root["day_orders"][THIRD],
            json!((!desktop_check).then_some(2560))
        );
    }
}

#[test]
fn a_blocked_position_only_holds_the_same_date_and_its_neighbors() {
    let mut s = with_neighbors();
    let mut desktop = s.clone();
    let disputed = reorder(&mut s, SECOND, NEIGHBOR);
    reorder(&mut s, THIRD, NEIGHBOR);
    edit(
        &mut s,
        "reorder_day_entry",
        json!({"id":LAST,"expected_revision":40,"occurrence":SECOND,"before":PLAN}),
    );
    check(&mut s, SECOND);
    reorder(&mut desktop, SECOND, LAST);
    pull(&mut s, task(&desktop));
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"][0]["id"], disputed);
    assert_eq!(status["blocked"], 2);
    let msg = attempt(&mut s);
    assert_eq!(msg["body"]["steps"][0]["arguments"]["occurrence"], THIRD);
}

#[test]
fn identical_moves_converge_but_a_displaced_neighbor_or_removed_date_needs_review() {
    for change in ["same", "neighbor", "removed", "other_date"] {
        let mut s = with_neighbors();
        let mut desktop = s.clone();
        reorder(&mut s, SECOND, NEIGHBOR);
        if change == "removed" {
            check(&mut desktop, SECOND);
        } else {
            reorder(&mut desktop, SECOND, NEIGHBOR);
            if change == "other_date" {
                reorder(&mut desktop, FIRST, LAST);
            }
        }
        let mut rows = vec![task(&desktop)];
        if change == "neighbor" {
            let mut extra = item("Interrupt", "", 41);
            extra["id"] = json!(Uuid::new_v4());
            extra["plans"] =
                json!([{"id":Uuid::new_v4(),"day":SECOND,"minutes":60,"order":2200,"revision":41}]);
            rows.push(extra);
        }
        call(&mut s, "pull", feed(Some(40), 42, json!(rows))).unwrap();
        let status = get(&mut s, "status");
        assert_eq!(
            status["conflicts"].as_array().unwrap().len(),
            usize::from(matches!(change, "neighbor" | "removed")),
            "{change}"
        );
        assert!(get(&mut s, "attempt").is_null());
    }
}

#[test]
fn a_new_routine_with_a_replayed_default_can_still_move_tomorrow() {
    let mut first = routine();
    first["id"] = json!(OTHER);
    first["plans"][0]["id"] = json!(NEIGHBOR);
    let mut s = paired(json!([first, item("Dishes", "", 40)]));
    edit(
        &mut s,
        "add_to_day_list",
        json!({"id":PLAN,"task_id":TASK,"day":FIRST,"repeat":"daily"}),
    );
    let plan = on(&s, SECOND);
    assert_eq!(plan["order"], 2048);
    edit(
        &mut s,
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":plan["revision"],"occurrence":SECOND,"before":NEIGHBOR}),
    );
    let mut extra = item("One-time errand", "", 41);
    extra["id"] = json!(Uuid::new_v4());
    extra["plans"] = json!([{"id":LAST,"day":FIRST,"minutes":60,"order":2048,"revision":41}]);
    pull(&mut s, extra);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    accept(&mut s, "add_to_day_list");
    accept(&mut s, "reorder_day_entry");
    assert_eq!(on(&s, FIRST)["order"], 3072);
    assert_eq!(on(&s, FIRST)["day_orders"], json!({SECOND:0}));
}

#[test]
fn removing_a_date_override_is_a_move_but_deleting_the_task_ignores_order() {
    let mut start = with_neighbors();
    let mut saved = routine();
    saved["revision"] = json!(41);
    saved["plans"][0]["revision"] = json!(41);
    saved["plans"][0]["day_orders"] = json!({(SECOND):4096});
    pull(&mut start, saved);
    let mut deleted = start.clone();
    let mut desktop = start.clone();
    edit(
        &mut deleted,
        "delete_task",
        json!({"id":TASK,"expected_revision":41}),
    );
    edit(
        &mut start,
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":41,"occurrence":SECOND,"before":NEIGHBOR}),
    );
    assert!(on(&start, SECOND).get("day_orders").is_none());
    reorder(&mut desktop, SECOND, NEIGHBOR);
    let changes = feed(Some(41), 42, json!([task(&desktop)]));
    call(&mut start, "pull", changes.clone()).unwrap();
    assert_eq!(
        get(&mut start, "status")["conflicts"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(get(&mut start, "attempt").is_null());
    call(&mut deleted, "pull", changes).unwrap();
    assert_eq!(get(&mut deleted, "status")["conflicts"], json!([]));
    let sent = attempt(&mut deleted);
    let step = &sent["body"]["steps"][0];
    assert_eq!(step["name"], "delete_task");
    assert_eq!(
        step["arguments"],
        json!({"id":TASK, "expected_revision":42})
    );
}

#[test]
fn a_second_reorder_back_to_the_default_still_checks_the_neighbor() {
    let mut s = with_neighbors();
    reorder(&mut s, SECOND, NEIGHBOR);
    let p = on(&s, SECOND);
    edit(
        &mut s,
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":p["revision"],"occurrence":SECOND,"before":NEIGHBOR}),
    );
    assert!(on(&s, SECOND).get("day_orders").is_none());
    let mut changed = routine();
    changed["revision"] = json!(41);
    changed["notes"] = json!("From desktop");
    pull(&mut s, changed);
    assert_eq!(accept(&mut s, "reorder_day_entry")["after"], NEIGHBOR);
    assert_eq!(accept(&mut s, "reorder_day_entry")["before"], NEIGHBOR);
    assert!(on(&s, SECOND).get("day_orders").is_none());
    assert_eq!(task(&s)["notes"], "From desktop");
}

#[test]
fn two_devices_can_check_separate_dates_of_one_routine() {
    let mut s = paired(json!([routine()]));
    let mut desktop = s.clone();
    check(&mut s, SECOND);
    check(&mut desktop, FIRST);
    pull(&mut s, desktop["working"]["items"][0].clone());
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(accept(&mut s, "finish_day_entry")["occurrence"], SECOND);
    assert_eq!(on(&s, FIRST)["finished"], true);
    assert_eq!(on(&s, SECOND)["finished"], true);
    assert_eq!(on(&s, THIRD)["finished"], false);
}

#[test]
fn two_devices_checking_the_same_date_agree_and_a_later_reopen_follows_the_server_id() {
    let mut s = paired(json!([routine()]));
    let mut desktop = s.clone();
    check(&mut s, SECOND);
    check(&mut desktop, SECOND);
    let phone = on(&s, SECOND);
    let server = on(&desktop, SECOND);
    assert_ne!(phone["id"], server["id"]);
    edit(
        &mut s,
        "reopen_day_entry",
        json!({"id":phone["id"],"expected_revision":phone["revision"]}),
    );
    pull(&mut s, desktop["working"]["items"][0].clone());
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(get(&mut s, "status")["pending"], 1);
    assert_eq!(accept(&mut s, "reopen_day_entry")["id"], server["id"]);
    assert_eq!(on(&s, SECOND)["finished"], false);
}

#[test]
fn competing_day_and_series_adds_do_not_lose_the_repeat_or_change_all_the_clocks() {
    let mut s = paired(json!([item("Replace cat water", "", 40)]));
    edit(
        &mut s,
        "add_to_day_list",
        json!({"id":OTHER,"task_id":TASK,"day":SECOND}),
    );
    pull(&mut s, routine());
    let status = get(&mut s, "status");
    let conflict = &status["conflicts"][0];
    assert_eq!(conflict["id"], s["queue"][0]["id"]);
    let error = resolve(&mut s, json!({"choice":"phone"})).unwrap_err();
    assert_eq!(error.code, "day_entry_exists");
    assert_eq!(on(&s, SECOND)["repeat"], "daily");
    assert_eq!(on(&s, THIRD)["alert"], "08:00");
    // The other device skips the conflicting date. The phone's choice
    // now fits without replacing that series or changing its reminder.
    let mut open = routine();
    open["revision"] = json!(42);
    open["plans"][0]["revision"] = json!(42);
    open["plans"][0]["skip"] = json!([SECOND]);
    call(&mut s, "pull", feed(Some(41), 42, json!([open]))).unwrap();
    assert_eq!(accept(&mut s, "add_to_day_list")["id"], OTHER);
    assert_eq!(on(&s, SECOND)["id"], OTHER);
    assert_eq!(on(&s, THIRD)["alert"], "08:00");
}

#[test]
fn checking_a_date_removed_or_changed_elsewhere_needs_review() {
    for changed in [false, true] {
        let mut s = paired(json!([routine()]));
        check(&mut s, SECOND);
        let mut live = routine();
        live["revision"] = json!(41);
        live["plans"][0]["revision"] = json!(41);
        if changed {
            live["plans"][0]["alert"] = json!("10:30");
        } else {
            live["plans"][0]["skip"] = json!([SECOND]);
        }
        pull(&mut s, live);
        assert_eq!(
            get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
            1
        );
        assert!(get(&mut s, "attempt").is_null());
        resolve(&mut s, json!({"choice":"server"})).unwrap();
        assert_eq!(
            on(&s, FIRST)["alert"],
            if changed { "10:30" } else { "08:00" }
        );
    }
}

#[test]
fn a_series_change_cannot_strand_a_conflicting_reorder_in_the_old_series() {
    for (scope, start, blocked) in [
        ("all", FIRST, true),
        ("future", FIRST, true),
        ("future", THIRD, false),
    ] {
        let mut s = with_neighbors();
        let mut desktop = s.clone();
        let disputed = reorder(&mut s, SECOND, NEIGHBOR);
        let rev = on(&s, start)["revision"].clone();
        edit(
            &mut s,
            "set_reminder",
            json!({"id":PLAN, "source":"plan","clock":"09:30",
            "expected_revision":rev,"occurrence":start, "scope":scope}),
        );
        reorder(&mut desktop, SECOND, LAST);
        pull(&mut s, task(&desktop));
        let status = get(&mut s, "status");
        assert_eq!(status["conflicts"][0]["id"], disputed);
        assert_eq!(status["blocked"], i64::from(blocked), "{scope}, {start}");
        if blocked {
            assert!(get(&mut s, "attempt").is_null());
            resolve(&mut s, json!({"choice":"phone"})).unwrap();
            assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
            assert_eq!(on(&s, SECOND)["day_orders"][SECOND], 2560);
        } else {
            assert_eq!(
                attempt(&mut s)["body"]["steps"][0]["arguments"]["occurrence"],
                THIRD
            );
        }
    }
}

#[test]
fn a_reorder_cannot_overwrite_a_competing_move_when_the_repeat_ends() {
    let mut s = with_neighbors();
    let mut desktop = s.clone();
    let disputed = reorder(&mut s, FIRST, NEIGHBOR);
    edit(
        &mut desktop,
        "move_day_entry",
        json!({"id":PLAN,"day":FIRST,"expected_revision":40,
        "occurrence":FIRST,"scope":"all","rule":{"action":"remove"}}),
    );
    let rev = on(&desktop, FIRST)["revision"].clone();
    edit(
        &mut desktop,
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":rev,"after":LAST}),
    );
    call(&mut s, "pull", feed(Some(40), 42, json!([task(&desktop)]))).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"][0]["id"], disputed);
    assert!(get(&mut s, "attempt").is_null());
}

#[test]
fn adopting_an_equivalent_series_does_not_adopt_a_later_competing_drag() {
    let mut rows = with_neighbors()["base"]["items"]
        .as_array()
        .unwrap()
        .clone();
    rows.iter_mut().find(|i| i["id"] == TASK).unwrap()["plans"] = json!([]);
    let mut s = paired(json!(rows));
    edit(
        &mut s,
        "add_to_day_list",
        json!({"id":PLAN,"task_id":TASK,"day":FIRST,"repeat":"daily"}),
    );
    let rev = on(&s, SECOND)["revision"].clone();
    let disputed = edit(
        &mut s,
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":rev,"occurrence":SECOND,"before":NEIGHBOR}),
    );
    let mut live = item("Replace cat water", "", 41);
    live["plans"] = json!([{"id":Uuid::new_v4(), "revision":41,"day":FIRST,"minutes":60,
        "repeat":"daily","order":4096,"day_orders":{SECOND:2560}}]);
    pull(&mut s, live);
    assert_eq!(get(&mut s, "status")["conflicts"][0]["id"], disputed);
    assert!(get(&mut s, "attempt").is_null());
}
