use super::*;

const SOURCE: &str = "2027-04-10";
const DESTINATION: &str = "2027-04-11";
const NEIGHBOR: &str = "00000000-0000-4000-8000-000000000007";

fn on_source(id: &str, plan: &str, order: i64, revision: i64) -> Value {
    let mut row = item(if id == TASK { "A" } else { "Z" }, "", revision);
    row["id"] = json!(id);
    row["plans"] = json!([{"id":plan,"day":SOURCE,"revision":revision,"order":order,"minutes":60}]);
    row
}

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
    let b = on_source(OTHER, NEIGHBOR, 1024, 41);
    call(s, "pull", feed(Some(40), 41, json!([b]))).unwrap();
    assert_eq!(get(s, "status")["conflicts"], json!([]));
}

fn with_addition() -> Value {
    let mut s = paired(json!([
        item("A", "", 40),
        on_source(OTHER, NEIGHBOR, 1024, 40)
    ]));
    edit(
        &mut s,
        "add_to_day_list",
        json!({"task_id":TASK,"id":PLAN,"day":SOURCE}),
    );
    s
}

fn another_entry(order: i64) -> Value {
    on_source(
        &Uuid::new_v4().to_string(),
        &Uuid::new_v4().to_string(),
        order,
        41,
    )
}

fn reorder_a_after_z() -> Value {
    let mut s = paired(json!([
        on_source(TASK, PLAN, 1024, 40),
        on_source(OTHER, NEIGHBOR, 2048, 40)
    ]));
    edit(
        &mut s,
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":40,"after":NEIGHBOR}),
    );
    s
}

#[test]
fn dragging_a_renumbered_neighbor_follows_the_replay_unless_it_also_moved_elsewhere() {
    for repeating in [true, false] {
        let x = Uuid::new_v4();
        let last = Uuid::new_v4();
        let mut y = on_source(TASK, PLAN, 3500, 40);
        if repeating {
            y["plans"][0]["repeat"] = json!("daily");
        }
        let other =
            |id: Uuid, order| on_source(&Uuid::new_v4().to_string(), &id.to_string(), order, 40);
        let mut s = paired(json!([
            on_source(OTHER, NEIGHBOR, 1024, 40),
            other(Uuid::new_v4(), 1025),
            y,
            other(last, 5120),
            other(x, 6144)
        ]));
        // Fitting X into a one-unit gap gives Y a new number too.
        edit(
            &mut s,
            "reorder_day_entry",
            json!({"id":x,"expected_revision":40,"after":NEIGHBOR}),
        );
        let moved = edit(
            &mut s,
            "reorder_day_entry",
            json!({"id":PLAN,"expected_revision":41,"occurrence":repeating.then_some(SOURCE),"after":last}),
        );

        // A new first row shifts all the renumbered positions on replay.
        let top = another_entry(0);
        let mut competing = s.clone();
        call(&mut s, "pull", feed(Some(40), 41, json!([top]))).unwrap();
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        let first = accept_rows(&mut s, 42, "reorder_day_entry");
        call(&mut s, "pull", feed(Some(41), 42, json!(first.items))).unwrap();
        let plan = &accept(&mut s, 43, "reorder_day_entry")["plans"][0];
        if repeating {
            assert_eq!(plan["order"], 3500);
            assert_eq!(plan["day_orders"], json!({(SOURCE):7168}));
        } else {
            assert_eq!(plan["order"], 7168);
        }

        // Moving Y to the front on desktop leaves the same narrow gap.
        y["revision"] = json!(41);
        y["plans"][0]["revision"] = json!(41);
        if repeating {
            y["plans"][0]["day_orders"] = json!({(SOURCE):512});
        } else {
            y["plans"][0]["order"] = json!(512);
        }
        call(&mut competing, "pull", feed(Some(40), 41, json!([top, y]))).unwrap();
        assert_eq!(get(&mut competing, "status")["conflicts"][0]["id"], moved);
    }
}

#[test]
fn a_second_rebalance_follows_the_first_across_an_acknowledgement() {
    let mut routine = on_source(TASK, PLAN, 3500, 40);
    routine["plans"][0]["repeat"] = json!("daily");
    let mut rows = vec![on_source(OTHER, NEIGHBOR, 1024, 40), routine];
    let mut extra = |order| {
        let id = Uuid::new_v4();
        rows.push(on_source(
            &Uuid::new_v4().to_string(),
            &id.to_string(),
            order,
            40,
        ));
        id
    };
    extra(1025);
    extra(3900);
    let last = extra(4292);
    let pair = [extra(6144), extra(7168)];
    let mut s = paired(json!(rows));
    let mut drag = |id: Uuid, after: Uuid| {
        let plan = s["working"]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| &i["plans"][0])
            .find(|p| p["id"] == json!(id))
            .unwrap();
        let args = json!({"id":id,"expected_revision":plan["revision"],
            "after":after,"occurrence":plan["repeat"].is_string().then_some(SOURCE)});
        edit(&mut s, "reorder_day_entry", args)
    };
    // Repeatedly halve the gap after the first entry. Moves 1 and 12
    // renumber the routine without explicitly moving it.
    for id in pair.into_iter().cycle().take(12) {
        drag(id, NEIGHBOR.parse().unwrap());
    }
    let moved = drag(PLAN.parse().unwrap(), last);

    // A desktop drag between 3900 and 4292 gives the routine the same
    // number as the first phone rebalance, but a different neighbor.
    let mut collision = s.clone();
    let mut remote = on_source(TASK, PLAN, 3500, 41);
    remote["plans"][0]["repeat"] = json!("daily");
    remote["plans"][0]["day_orders"] = json!({(SOURCE):4096});
    call(
        &mut collision,
        "pull",
        feed(Some(40), 41, json!([another_entry(0), remote])),
    )
    .unwrap();
    assert_eq!(get(&mut collision, "status")["conflicts"][0]["id"], moved);

    // An extra first row arrives before replay, another with the first receipt.
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([another_entry(0)])),
    )
    .unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let first = accept_rows(&mut s, 42, "reorder_day_entry");
    let mut changed = json!(first.items);
    let mut new = another_entry(0);
    new["revision"] = json!(43);
    new["plans"][0]["revision"] = json!(43);
    changed.as_array_mut().unwrap().push(new);
    let mut competing = s.clone();
    call(&mut s, "pull", feed(Some(41), 43, changed.clone())).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(get(&mut s, "status")["pending"], 12);

    // The same receipt must not mask a desktop move of the routine.
    let y = changed
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|i| i["id"] == TASK)
        .unwrap();
    y["revision"] = json!(43);
    y["plans"][0]["revision"] = json!(43);
    y["plans"][0]["day_orders"] = json!({(SOURCE):512});
    call(&mut competing, "pull", feed(Some(41), 43, changed)).unwrap();
    assert_eq!(get(&mut competing, "status")["conflicts"][0]["id"], moved);
}

#[test]
fn a_day_change_checks_the_source_and_establishes_the_new_position() {
    let x = Uuid::new_v4();
    let other =
        |id: Uuid, order| on_source(&Uuid::new_v4().to_string(), &id.to_string(), order, 40);
    let base = paired(json!([
        on_source(OTHER, NEIGHBOR, 1024, 40),
        other(Uuid::new_v4(), 1025),
        other(Uuid::new_v4(), 2900),
        on_source(TASK, PLAN, 3500, 40),
        other(x, 6144)
    ]));
    let drag = |s: &mut Value| {
        edit(
            s,
            "reorder_day_entry",
            json!({"id":x,"expected_revision":40,"after":NEIGHBOR}),
        )
    };
    let mut s = base.clone();
    drag(&mut s);
    let moved = edit(&mut s, "move_day_entry", moving()["arguments"].clone());
    let top = another_entry(0);
    // The server moved the task before 2900. Replaying X with a new first
    // entry assigns the task 5120 again despite its different location.
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([top, on_source(TASK, PLAN, 1962, 41)])),
    )
    .unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"][0]["id"], moved);

    // Moving to tomorrow and back on the phone also changes the number.
    // Neither transfer is a competing desktop move.
    let mut s = base;
    for (day, revision) in [(DESTINATION, 40), (SOURCE, 41)] {
        edit(
            &mut s,
            "move_day_entry",
            json!({"id":PLAN,"expected_revision":revision,"day":day}),
        );
    }
    drag(&mut s);
    edit(
        &mut s,
        "reorder_day_entry",
        json!({"id":PLAN,"expected_revision":43,"before":NEIGHBOR}),
    );
    call(&mut s, "pull", feed(Some(40), 41, json!([top]))).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
}

#[test]
fn a_rebalance_cannot_hide_a_server_move_of_another_entry() {
    let b = Uuid::new_v4();
    let mut s = paired(json!([
        on_source(TASK, PLAN, 1024, 40),
        on_source(&Uuid::new_v4().to_string(), &b.to_string(), 2048, 40),
        on_source(OTHER, NEIGHBOR, 3072, 40),
        on_source(
            &Uuid::new_v4().to_string(),
            &Uuid::new_v4().to_string(),
            3073,
            40
        ),
        on_source(
            &Uuid::new_v4().to_string(),
            &Uuid::new_v4().to_string(),
            4096,
            40
        ),
    ]));
    // B must fit in a one-unit gap, so its reorder renumbers the date.
    edit(
        &mut s,
        "reorder_day_entry",
        json!({"id":b,"expected_revision":40,"after":NEIGHBOR}),
    );
    let moved = edit(
        &mut s,
        "move_day_entry",
        json!({"id":PLAN,"expected_revision":40,"day":DESTINATION}),
    );
    let mut appended = s.clone();
    call(
        &mut appended,
        "pull",
        feed(Some(40), 41, json!([another_entry(5120)])),
    )
    .unwrap();
    assert_eq!(get(&mut appended, "status")["conflicts"], json!([]));
    let placed = accept_rows(&mut appended, 42, "reorder_day_entry");
    call(
        &mut appended,
        "pull",
        feed(Some(41), 42, json!(placed.items)),
    )
    .unwrap();
    let delivered = accept(&mut appended, 43, "move_day_entry");
    assert_eq!(delivered["plans"][0]["day"], DESTINATION);

    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([on_source(TASK, PLAN, 5120, 41)])),
    )
    .unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"][0]["id"], moved);
    assert_eq!(
        attempt(&mut s)["body"]["steps"][0]["arguments"]["id"],
        json!(b)
    );
    let placed = accept_rows(&mut s, 42, "reorder_day_entry");
    call(&mut s, "pull", feed(Some(41), 42, json!(placed.items))).unwrap();
    assert!(get(&mut s, "attempt").is_null());
    assert_eq!(get(&mut s, "status")["conflicts"][0]["id"], moved);
}

#[test]
fn equal_numeric_positions_must_still_match_the_requested_neighbor() {
    for neighbor in ["gone", "separated", "matching"] {
        let mut s = reorder_a_after_z();
        let mut rows = vec![on_source(TASK, PLAN, 3072, 42)];
        if neighbor != "matching" {
            rows.push(another_entry(2560));
        }
        let mut delta = feed(Some(40), 42, json!(rows));
        if neighbor == "gone" {
            delta["removed"]["items"] = json!([OTHER]);
        }
        call(&mut s, "pull", delta).unwrap();
        assert!(get(&mut s, "attempt").is_null());
        let count = get(&mut s, "status")["conflicts"].as_array().unwrap().len();
        assert_eq!(count, usize::from(neighbor != "matching"), "{neighbor}");
    }
}

#[test]
fn a_satisfied_reorder_passes_its_unchanged_position_to_the_next_move() {
    let mut s = reorder_a_after_z();
    call(&mut s, "edit", batch(json!([moving()]))).unwrap();
    // Moving Z before A satisfies the phone's order without moving A itself.
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([on_source(OTHER, NEIGHBOR, 0, 41)])),
    )
    .unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let sent = attempt(&mut s);
    if sent["body"]["steps"][0]["name"] == "reorder_day_entry" {
        ack(&mut s, &sent, 41, false);
        call(&mut s, "pull", feed(Some(41), 41, json!([]))).unwrap();
    }
    let moved = accept(&mut s, 42, "move_day_entry");
    assert_eq!(moved["plans"][0]["day"], DESTINATION);
}

#[test]
fn a_reminder_on_a_phone_added_entry_survives_a_concurrent_addition() {
    let mut s = with_addition();
    edit(
        &mut s,
        "set_reminder",
        json!({"source":"plan","id":PLAN,"expected_revision":41,"clock":"09:00"}),
    );
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([another_entry(2048)])),
    )
    .unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let added = accept(&mut s, 42, "add_to_day_list");
    call(&mut s, "pull", feed(Some(41), 42, json!([added]))).unwrap();
    let saved = accept(&mut s, 43, "set_reminder");
    assert_eq!(saved["plans"][0]["alert"], "09:00");
    assert_eq!(saved["plans"][0]["order"], 3072);
}

#[test]
fn a_reorder_after_adding_keeps_the_neighbor_even_when_positions_coincide() {
    for coincides in [false, true] {
        let mut s = with_addition();
        edit(
            &mut s,
            "reorder_day_entry",
            json!({"id":PLAN,"expected_revision":41,"before":NEIGHBOR}),
        );
        // A was 2048 then 0. If the server now ends at -1024, replaying
        // the addition puts A at 0 too, but still on the wrong side of Z.
        let rows = if coincides {
            json!([on_source(OTHER, NEIGHBOR, -2048, 41), another_entry(-1024)])
        } else {
            json!([another_entry(2048)])
        };
        call(&mut s, "pull", feed(Some(40), 41, rows)).unwrap();
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        assert_eq!(get(&mut s, "status")["pending"], 2);
        let added = accept(&mut s, 42, "add_to_day_list");
        assert_eq!(added["plans"][0]["order"], if coincides { 0 } else { 3072 });
        // Even when the order keys coincide the explicit neighbor must exist.
        let mut missing = s.clone();
        let mut pull = feed(Some(41), 43, json!([added]));
        pull["removed"]["items"] = json!([OTHER]);
        call(&mut missing, "pull", pull).unwrap();
        assert!(get(&mut missing, "attempt").is_null());
        assert_eq!(
            get(&mut missing, "status")["conflicts"][0]["code"],
            "not_found"
        );
        call(&mut s, "pull", feed(Some(41), 42, json!([added]))).unwrap();
        let moved = accept(&mut s, 43, "reorder_day_entry");
        assert_eq!(
            moved["plans"][0]["order"],
            if coincides { -3072 } else { 0 }
        );
    }
}

#[test]
fn moving_an_existing_entry_follows_its_earlier_replayed_reorder() {
    let mut s = reorder_a_after_z();
    call(&mut s, "edit", batch(json!([moving()]))).unwrap();
    // If the server moved A itself, the first decision still holds the move.
    let mut competing = s.clone();
    let rows = json!([another_entry(3072), on_source(TASK, PLAN, 4096, 42)]);
    call(&mut competing, "pull", feed(Some(40), 42, rows)).unwrap();
    let status = get(&mut competing, "status");
    assert_eq!(status["conflicts"][0]["code"], "conflict");
    assert_eq!(status["blocked"], 1);
    assert!(get(&mut competing, "attempt").is_null());
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([another_entry(3072)])),
    )
    .unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let placed = accept(&mut s, 42, "reorder_day_entry");
    assert_eq!(placed["plans"][0]["order"], 2560);
    call(&mut s, "pull", feed(Some(41), 42, json!([placed]))).unwrap();
    let moved = accept(&mut s, 43, "move_day_entry");
    assert_eq!(moved["plans"][0]["day"], DESTINATION);
}

#[test]
fn confirming_a_timed_session_past_its_deadline_ignores_old_day_positions() {
    let mut task = item("A", "", 40);
    task["due"] = json!(SOURCE);
    let mut s = paired(json!([task]));
    edit(
        &mut s,
        "add_to_day_list",
        json!({"task_id":TASK,"id":PLAN,"day":SOURCE}),
    );
    edit(
        &mut s,
        "schedule_day_entry",
        json!({"id":PLAN,"expected_revision":41,"day":SOURCE,"start":"11:00","minutes":45}),
    );
    let mut save = batch(json!([step(
        "reschedule_session",
        json!({"id":PLAN,"expected_revision":42,"day":DESTINATION,"start":"12:00","minutes":45})
    )]));
    let warning = call(&mut s, "edit", save.clone()).unwrap_err();
    assert_eq!(warning.code, "deadline_warning");
    save["body"]["steps"][0]["arguments"]["confirm_past_due"] =
        warning.details.unwrap()["confirm_past_due"].clone();
    call(&mut s, "edit", save).unwrap();
    pull_other(&mut s);
    let added = accept(&mut s, 42, "add_to_day_list");
    call(&mut s, "pull", feed(Some(41), 42, json!([added]))).unwrap();
    let scheduled = accept(&mut s, 43, "schedule_day_entry");
    // A changed deadline still needs the owner's confirmation.
    let mut changed = s.clone();
    let mut earlier = scheduled.clone();
    earlier["revision"] = json!(44);
    earlier["due"] = json!("2027-04-09");
    call(&mut changed, "pull", feed(Some(42), 44, json!([earlier]))).unwrap();
    assert!(get(&mut changed, "attempt").is_null());
    assert_eq!(
        get(&mut changed, "status")["conflicts"][0]["code"],
        "deadline_warning"
    );
    call(&mut s, "pull", feed(Some(42), 43, json!([scheduled]))).unwrap();
    let moved = accept(&mut s, 44, "reschedule_session");
    assert_eq!(moved["plans"][0]["day"], DESTINATION);
    assert_eq!(moved["due"], SOURCE);
}

fn queued(at_top: bool, steps: Value) -> Value {
    let mut s = offline(at_top, steps);
    pull_other(&mut s);
    s
}

fn accept_rows(s: &mut Value, seq: i64, command: &str) -> Data {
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
    data
}

fn accept(s: &mut Value, seq: i64, command: &str) -> Value {
    let data = accept_rows(s, seq, command);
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

fn two_day_captures(top: bool, server: &[&str]) -> Value {
    let a = item("A", "", 40);
    let mut b = item("B", "", 40);
    b["id"] = json!(OTHER);
    let mut s = paired(json!([a, b]));
    let mut commands = Vec::new();
    for task in [TASK, OTHER] {
        let add = step(
            "add_to_day_list",
            json!({"id":Uuid::new_v4(),"task_id":task,"day":SOURCE,"at_top":top}),
        );
        if top {
            commands.insert(0, add);
        } else {
            commands.push(add);
        }
    }
    call(&mut s, "edit", batch(json!(commands))).unwrap();
    let rows = server
        .iter()
        .enumerate()
        .map(|(n, id)| {
            on_source(
                id,
                if *id == TASK { PLAN } else { NEIGHBOR },
                (n as i64 + 1) * 1024,
                41,
            )
        })
        .collect::<Vec<_>>();
    call(&mut s, "pull", feed(Some(40), 41, json!(rows))).unwrap();
    s
}

fn order_on_source(d: &Data) -> Vec<Uuid> {
    let mut rows = d
        .items
        .iter()
        .flat_map(|i| i.plans.iter().map(move |p| (p.order, i.id)))
        .collect::<Vec<_>>();
    rows.sort_unstable();
    rows.into_iter().map(|(_, id)| id).collect()
}

#[test]
fn a_day_group_matches_existing_members_as_a_group_at_either_edge() {
    let expected = [TASK, OTHER].map(|id| Uuid::parse_str(id).unwrap());
    for top in [false, true] {
        for server in [
            vec![TASK],
            vec![OTHER],
            vec![TASK, OTHER],
            vec![OTHER, TASK],
        ] {
            let mut s = two_day_captures(top, &server);
            let divergent = server == [OTHER, TASK];
            let label = format!("top={top}, server={server:?}");
            let status = get(&mut s, "status");
            assert_eq!(
                status["conflicts"].as_array().unwrap().len(),
                usize::from(divergent),
                "{label}"
            );
            if divergent {
                resolve(&mut s, json!({"choice":"phone"})).unwrap();
            }
            let working: Data = parse(s["working"].clone()).unwrap();
            assert_eq!(order_on_source(&working), expected, "{label}");
            if server == [TASK, OTHER] {
                assert_eq!(get(&mut s, "status")["pending"], 0);
            } else {
                let data = accept_rows(
                    &mut s,
                    42,
                    if divergent {
                        "reorder_day_entry"
                    } else {
                        "add_to_day_list"
                    },
                );
                assert_eq!(order_on_source(&data), expected, "{label}");
            }
        }
    }
}

#[test]
fn a_matched_day_entry_also_keeps_its_place_among_moved_entries() {
    let mut a = on_source(TASK, PLAN, 1024, 40);
    a["plans"][0]["day"] = json!(DESTINATION);
    let mut b = item("Z", "", 40);
    b["id"] = json!(OTHER);
    let mut s = paired(json!([a, b]));
    let save = batch(json!([
        step(
            "move_day_entry",
            json!({"id":PLAN,"expected_revision":40,"day":SOURCE})
        ),
        step(
            "add_to_day_list",
            json!({"task_id":OTHER,"id":Uuid::new_v4(),"day":SOURCE})
        )
    ]));
    call(&mut s, "edit", save).unwrap();
    pull_other(&mut s);
    let server = accept_rows(&mut s, 42, "move_day_entry");
    assert_eq!(
        order_on_source(&server),
        [TASK, OTHER].map(|id| Uuid::parse_str(id).unwrap())
    );
}
