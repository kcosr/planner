use super::*;

const SOURCE: &str = "2027-04-10";
const DESTINATION: &str = "2027-04-11";

fn moving() -> Value {
    step(
        "move_day_entry",
        json!({"id":PLAN,"expected_revision":41,"day":DESTINATION}),
    )
}

fn offline(at_top: bool, steps: Value) -> Value {
    let mut s = paired(json!([item("A", "", 40)]));
    edit(
        &mut s,
        "add_to_day_list",
        json!({"task_id":TASK,"id":PLAN,"day":SOURCE,"at_top":at_top}),
    );
    let mut save = batch(steps);
    save["body"]["guard"] = json!([{"id":TASK,"revision":41}]);
    call(&mut s, "edit", save).unwrap();
    s
}

fn pull_other(s: &mut Value) {
    // B reaches the server first. Placing A at either edge now assigns a
    // different order than it had on the phone's empty Day list.
    let mut b = item("B", "", 41);
    b["id"] = json!(OTHER);
    b["plans"] =
        json!([{"id":Uuid::new_v4(),"day":SOURCE,"revision":41,"order":1024,"minutes":60}]);
    call(s, "pull", feed(Some(40), 41, json!([b]))).unwrap();
    assert_eq!(get(s, "status")["conflicts"], json!([]));
}

fn queued(at_top: bool, steps: Value) -> Value {
    let mut s = offline(at_top, steps);
    pull_other(&mut s);
    s
}

fn accept(s: &mut Value, seq: i64, command: &str) -> Value {
    let msg = attempt(s);
    assert_eq!(msg["after"], seq - 1);
    assert_eq!(msg["body"]["steps"][0]["name"], command);
    let data = rules::apply(
        &parse(s["base"].clone()).unwrap(),
        DEVICE.parse().unwrap(),
        seq,
        DateTime::from_timestamp_millis(NOW).unwrap(),
        "batch",
        msg["body"].clone(),
    )
    .unwrap();
    ack(s, &msg, seq, true);
    let task = Uuid::parse_str(TASK).unwrap();
    json!(data.items.iter().find(|i| i.id == task).unwrap())
}

#[test]
fn a_move_follows_the_order_assigned_when_replaying_its_addition() {
    for at_top in [false, true] {
        let mut s = queued(at_top, json!([moving()]));
        let added = accept(&mut s, 42, "add_to_day_list");
        assert_eq!(added["plans"][0]["order"], if at_top { 0 } else { 2048 });
        call(&mut s, "pull", feed(Some(41), 42, json!([added]))).unwrap();
        let moved = accept(&mut s, 43, "move_day_entry");
        assert_eq!(moved["plans"][0]["id"], PLAN);
        assert_eq!(moved["plans"][0]["day"], DESTINATION);
        assert_eq!(moved["plans"][0]["order"], 1024);
        call(&mut s, "pull", feed(Some(42), 43, json!([moved]))).unwrap();
        let status = get(&mut s, "status");
        assert_eq!(status["pending"], 0);
        assert_eq!(status["conflicts"], json!([]));
        assert!(get(&mut s, "attempt").is_null());
        let snapshot = get(&mut s, "snapshot");
        let b = snapshot["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == OTHER)
            .unwrap();
        assert_eq!(b["plans"][0]["day"], SOURCE);
    }
}

#[test]
fn an_editor_move_still_places_the_entry_at_the_end_on_the_new_date() {
    // The editor emits the reorder even when the new date is empty.
    let reorder = step(
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":41}),
    );
    let mut s = queued(false, json!([moving(), reorder]));
    let added = accept(&mut s, 42, "add_to_day_list");
    call(&mut s, "pull", feed(Some(41), 42, json!([added]))).unwrap();
    let sent = attempt(&mut s);
    assert_eq!(
        sent["body"]["steps"][1],
        step(
            "reorder_day_entry",
            json!({"id":PLAN,"expected_revision":42})
        )
    );
    let moved = accept(&mut s, 43, "move_day_entry");
    assert_eq!(moved["plans"][0]["day"], DESTINATION);
    call(&mut s, "pull", feed(Some(42), 43, json!([moved]))).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 0);
}

#[test]
fn scheduling_then_rescheduling_a_phone_added_day_entry_ignores_its_old_position() {
    let schedule = step(
        "schedule_day_entry",
        json!({"id":PLAN,"expected_revision":41,"day":SOURCE,"start":"11:00","minutes":45}),
    );
    let mut s = offline(false, json!([schedule]));
    edit(
        &mut s,
        "reschedule_session",
        json!({"id":PLAN,"expected_revision":42,"day":SOURCE,"start":"12:00","minutes":45}),
    );
    pull_other(&mut s);
    let added = accept(&mut s, 42, "add_to_day_list");
    call(&mut s, "pull", feed(Some(41), 42, json!([added]))).unwrap();
    let scheduled = accept(&mut s, 43, "schedule_day_entry");
    let p = &scheduled["plans"][0];
    assert_eq!(p["id"], PLAN);
    assert_eq!(p["start"], 660);
    assert_eq!(p["minutes"], 45);
    // A competing time change after the conversion still needs review.
    let mut conflict = s.clone();
    let mut earlier = scheduled.clone();
    earlier["revision"] = json!(44);
    earlier["plans"][0]["revision"] = json!(44);
    earlier["plans"][0]["start"] = json!(600);
    call(&mut conflict, "pull", feed(Some(42), 44, json!([earlier]))).unwrap();
    assert!(get(&mut conflict, "attempt").is_null());
    assert_eq!(
        get(&mut conflict, "status")["conflicts"][0]["code"],
        "conflict"
    );
    call(&mut s, "pull", feed(Some(42), 43, json!([scheduled]))).unwrap();
    let moved = accept(&mut s, 44, "reschedule_session");
    assert_eq!(moved["plans"][0]["id"], PLAN);
    assert_eq!(moved["plans"][0]["start"], 720);
    call(&mut s, "pull", feed(Some(43), 44, json!([moved]))).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
}

#[test]
fn a_move_with_an_explicit_position_still_needs_its_neighbor() {
    let mut a = item("A", "", 40);
    a["plans"] = json!([{"id":PLAN,"day":SOURCE,"revision":40,"order":1024,"minutes":60}]);
    let mut b = item("B", "", 40);
    let neighbor = Uuid::new_v4();
    b["id"] = json!(OTHER);
    b["plans"] = json!([{"id":neighbor,"day":DESTINATION,"revision":40,"order":1024,"minutes":60}]);
    let mut s = paired(json!([a, b]));
    let action = batch(json!([
        step(
            "move_day_entry",
            json!({"id":PLAN,"expected_revision":40,"day":DESTINATION})
        ),
        step(
            "reorder_day_entry",
            json!({"id":PLAN,"expected_revision":40,"before":neighbor})
        ),
    ]));
    call(&mut s, "edit", action.clone()).unwrap();
    b["revision"] = json!(41);
    b["plans"] = json!([]);
    call(&mut s, "pull", feed(Some(40), 41, json!([b]))).unwrap();
    assert!(get(&mut s, "attempt").is_null());
    assert_eq!(
        get(&mut s, "status")["conflicts"][0]["id"],
        action["operation_id"]
    );
}

#[test]
fn a_server_change_after_the_addition_still_conflicts_with_the_move() {
    for change in ["move", "reorder", "reminder", "remove"] {
        let mut s = queued(false, json!([moving()]));
        let mut added = accept(&mut s, 42, "add_to_day_list");
        // The server changed A itself between accepting the add and our pull.
        added["revision"] = json!(43);
        let plan = &mut added["plans"][0];
        plan["revision"] = json!(43);
        match change {
            "move" => plan["day"] = json!("2027-04-12"),
            "reorder" => plan["order"] = json!(0),
            "reminder" => plan["alert"] = json!("09:00"),
            _ => added["plans"] = json!([]),
        }
        call(&mut s, "pull", feed(Some(41), 43, json!([added]))).unwrap();
        assert!(get(&mut s, "attempt").is_null(), "{change}");
        assert_eq!(
            get(&mut s, "status")["conflicts"][0]["code"],
            "conflict",
            "{change}"
        );
    }
}
