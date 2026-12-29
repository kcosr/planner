//! Keep choices, capture times and view conditions through the outbox.
use super::tests::*;
use super::*;

fn capture(s: &mut Value) -> Value {
    edit(
        s,
        "create_task",
        json!({"id":TASK,"title":"Buy paint","list_id":LIST}),
    )
}

#[test]
fn dragging_a_new_task_keeps_its_neighbor_after_a_concurrent_addition() {
    for coincides in [false, true] {
        let mut z = item("Z", "", 40);
        z["id"] = json!(OTHER);
        z["order"] = json!(1024);
        let mut s = paired(json!([z]));
        capture(&mut s);
        edit(
            &mut s,
            "reorder_task",
            json!({"id":TASK,"expected_revision":41,"before":OTHER}),
        );

        // The replayed capture lands after B. It can even get the key
        // originally chosen for the position above Z on the phone.
        let mut b = item("B", "", 41);
        b["id"] = json!(Uuid::new_v4());
        b["order"] = json!(if coincides { -1024 } else { 2048 });
        let rows = if coincides {
            z["order"] = json!(-2048);
            z["revision"] = json!(41);
            json!([z, b])
        } else {
            json!([b])
        };
        call(&mut s, "pull", feed(Some(40), 41, rows)).unwrap();
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        let add = attempt(&mut s);
        assert_eq!(add["body"]["steps"][0]["name"], "create_task");
        ack(&mut s, &add, 42, true);
        let mut saved = item("Buy paint", "", 42);
        saved["order"] = json!(if coincides { 0 } else { 3072 });
        saved["created_at"] = add["body"]["steps"][0]["arguments"]["created_at"].clone();

        // A real server move, or a missing neighbor even with the same
        // numeric position, must still stop the pending drag.
        for missing in [false, true] {
            let mut conflict = s.clone();
            let mut changed = saved.clone();
            changed["revision"] = json!(43);
            changed["order"] = json!(if missing {
                0
            } else if coincides {
                -1536
            } else {
                1536
            });
            let mut delta = feed(Some(41), 43, json!([changed]));
            if missing {
                delta["removed"]["items"] = json!([OTHER]);
            }
            call(&mut conflict, "pull", delta).unwrap();
            assert!(get(&mut conflict, "attempt").is_null());
            assert_eq!(
                get(&mut conflict, "status")["conflicts"]
                    .as_array()
                    .unwrap()
                    .len(),
                1
            );
        }
        call(&mut s, "pull", feed(Some(41), 42, json!([saved]))).unwrap();
        let moved = attempt(&mut s);
        assert_eq!(
            moved["body"]["steps"],
            json!([step(
                "reorder_task",
                json!({"id":TASK,"expected_revision":42,"before":OTHER})
            )])
        );
        let snapshot = get(&mut s, "snapshot");
        assert_eq!(snapshot["items"][0]["id"], TASK);
        assert_eq!(snapshot["items"][1]["id"], OTHER);
        ack(&mut s, &moved, 43, true);
        saved["order"] = snapshot["items"][0]["order"].clone();
        saved["revision"] = json!(43);
        call(&mut s, "pull", feed(Some(42), 43, json!([saved]))).unwrap();
        assert_eq!(get(&mut s, "status")["pending"], 0);
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    }
}

#[test]
fn a_capture_keeps_its_phone_time_through_restart_sync_and_undo() {
    let mut s = paired(json!([]));
    let id = capture(&mut s);
    let time = "2027-01-01T00:00:00Z";
    assert_eq!(s["working"]["items"][0]["created_at"], time);
    let sent = attempt(&mut s);
    assert_eq!(
        sent["body"]["steps"][0]["arguments"]["created_at"], time,
        "the server must learn when it was typed, not when it synced"
    );
    ack(&mut s, &sent, 41, true);
    // This server clock is behind the phone, so it clamped the capture time.
    let mut saved = item("Buy paint", "", 41);
    saved["order"] = json!(1024);
    saved["created_at"] = json!("2026-12-31T23:58:00Z");
    call(&mut s, "pull", feed(Some(40), 41, json!([saved]))).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["created_at"],
        "2026-12-31T23:58:00Z"
    );
    undo(&mut s, id).unwrap();
    assert_eq!(get(&mut s, "snapshot")["items"], json!([]));
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
}

#[test]
fn learning_an_older_capture_time_is_not_a_conflict() {
    let mut s = paired(json!([item("Paint", "", 40)]));
    assert!(s["working"]["items"][0]["created_at"].is_null());
    update(&mut s, "Paint", "Blue");
    let mut dated = item("Paint", "", 40);
    dated["created_at"] = json!("2026-11-02T09:00:00Z");
    let mut full = feed(None, 41, json!([dated]));
    full["format"] = json!(9);
    call(&mut s, "pull", full).unwrap();
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["items"][0]["notes"], "Blue");
    assert_eq!(snapshot["items"][0]["created_at"], "2026-11-02T09:00:00Z");
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
}

#[test]
fn keep_choices_merge_with_other_edits_and_conflict_only_with_themselves() {
    let keep = |s: &mut Value, on: bool| {
        let revision = s["working"]["items"][0]["revision"].clone();
        edit(
            s,
            "set_keep_on_list",
            json!({"id":TASK,"expected_revision":revision,"keep_on_list":on}),
        )
    };
    let mut s = paired(json!([item("Paint", "", 40)]));
    keep(&mut s, true);
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([item("Paint walls", "Blue", 41)])),
    )
    .unwrap();
    let merged = get(&mut s, "snapshot");
    assert_eq!(merged["items"][0]["title"], "Paint walls");
    assert_eq!(merged["items"][0]["keep_on_list"], true);
    let first = get(&mut s, "attempt");
    assert_eq!(
        get(&mut s, "attempt"),
        first,
        "a retry sends the same bytes"
    );
    let sent = attempt(&mut s);
    assert_eq!(
        sent["body"]["steps"][0]["arguments"],
        json!({"id":TASK,"expected_revision":41,"keep_on_list":true})
    );

    // The same choice on the server settles the phone edit without a prompt.
    let mut s = paired(json!([item("Paint", "", 40)]));
    keep(&mut s, true);
    let mut same = item("Paint", "", 41);
    same["keep_on_list"] = json!(true);
    call(&mut s, "pull", feed(Some(40), 41, json!([same]))).unwrap();
    assert!(get(&mut s, "attempt").is_null());
    assert_eq!(get(&mut s, "status")["pending"], 0);

    // A whole-list choice is independent of its name and color.
    let mut s = paired(json!([]));
    let list = |revision: i64, keep: bool, color: &str| json!({"id":LIST,"name":"Inbox","revision":revision,"order":0,"color":color,"keep_on_list":keep});
    edit(
        &mut s,
        "set_list_keep_on_list",
        json!({"id":LIST,"expected_revision":1,"keep_on_list":true}),
    );
    let mut delta = feed(Some(40), 41, json!([]));
    delta["lists"] = json!([list(41, false, "#267b92")]);
    call(&mut s, "pull", delta).unwrap();
    let row = get(&mut s, "snapshot")["lists"][0].clone();
    assert_eq!(row["color"], "#267b92");
    assert_eq!(row["keep_on_list"], true);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
}

#[test]
fn view_conditions_conflict_as_one_filter_and_stay_reviewable() {
    let view = |revision: i64, days: Value, recurring: bool| {
        json!({"id":OTHER,"revision":revision,"name":"Soon","lists":[],"exclude_lists":[],
            "tags_all":[],"tags_any":[],"tags_none":[],"focus_on_open":"keep",
            "due_within_days":days,"recurring":recurring})
    };
    let mut start = feed(None, 40, json!([]));
    start["views"] = json!([view(40, json!(7), false)]);
    let mut s = Value::Null;
    call(&mut s, "pull", start).unwrap();
    edit(
        &mut s,
        "update_view",
        json!({"id":OTHER,"expected_revision":40,"all_lists":true,"focus_on_open":"keep","due_within_days":14}),
    );
    let mut delta = feed(Some(40), 41, json!([]));
    delta["views"] = json!([view(41, json!(7), true)]);
    call(&mut s, "pull", delta).unwrap();
    let status = get(&mut s, "status");
    let conflict = &status["conflicts"][0];
    assert_eq!(conflict["fields"], json!([format!("{OTHER}/filter")]));
    assert_eq!(conflict["phone"]["views"][0]["due_within_days"], 14);
    assert_eq!(conflict["server"]["views"][0]["recurring"], true);
    call(
        &mut s,
        "resolve",
        json!({"id":conflict["id"],"review_seq":status["generation"],"choice":"phone"}),
    )
    .unwrap();
    let sent = attempt(&mut s);
    let args = &sent["body"]["steps"][0]["arguments"];
    assert_eq!(args["due_within_days"], 14);
    assert_eq!(args["expected_revision"], 41);
}

#[test]
fn a_time_slot_rule_is_part_of_the_whole_filter_during_offline_merge() {
    let mut start = feed(None, 40, json!([]));
    start["views"] = json!([{"id":OTHER,"revision":40,"name":"Work","lists":[],"exclude_lists":[],
        "tags_all":[],"tags_any":[],"tags_none":[],"focus_on_open":"keep"}]);
    let mut s = Value::Null;
    call(&mut s, "pull", start.clone()).unwrap();
    edit(
        &mut s,
        "update_view",
        json!({"id":OTHER,"expected_revision":40,"all_lists":true,"focus_on_open":"keep","has_time_slot":false}),
    );
    let mut delta = feed(Some(40), 41, json!([]));
    delta["views"] = start["views"].clone();
    delta["views"][0]["revision"] = json!(41);
    delta["views"][0]["has_time_slot"] = json!(true);
    call(&mut s, "pull", delta).unwrap();
    let status = get(&mut s, "status");
    let conflict = &status["conflicts"][0];
    assert_eq!(conflict["fields"], json!([format!("{OTHER}/filter")]));
    assert_eq!(conflict["phone"]["views"][0]["has_time_slot"], false);
    assert_eq!(conflict["server"]["views"][0]["has_time_slot"], true);
}

#[test]
fn changing_only_an_estimate_condition_is_a_filter_edit() {
    let view = json!({"id":OTHER,"revision":40,"name":"Quick","lists":[],"exclude_lists":[],
        "tags_all":[],"tags_any":[],"tags_none":[],"focus_on_open":"keep"});
    let mut start = feed(None, 40, json!([]));
    start["views"] = json!([view]);
    let mut s = Value::Null;
    call(&mut s, "pull", start).unwrap();
    edit(
        &mut s,
        "update_view",
        json!({"id":OTHER,"expected_revision":40,"all_lists":true,"focus_on_open":"keep","no_estimate":true}),
    );
    let mut delta = feed(Some(40), 41, json!([]));
    delta["views"] = json!([view]);
    delta["views"][0]["revision"] = json!(41);
    delta["views"][0]["max_estimate_minutes"] = json!(10);
    call(&mut s, "pull", delta).unwrap();
    let status = get(&mut s, "status");
    let conflict = &status["conflicts"][0];
    assert_eq!(conflict["fields"], json!([format!("{OTHER}/filter")]));
    assert_eq!(conflict["phone"]["views"][0]["no_estimate"], true);
    assert_eq!(conflict["server"]["views"][0]["max_estimate_minutes"], 10);
}

#[test]
fn saved_focus_rules_upgrade_in_the_plan_queue_and_undo_together() {
    let mut s: Value =
        serde_json::from_str(include_str!("tests/state-view-protocol6.json")).unwrap();
    s["recovery"] = s["base"].clone();
    let bytes = s["flight"]["bytes"].clone();
    let req = request(
        &serde_json::to_vec(&json!({"state":s, "op":"status", "arg":null, "now":0})).unwrap(),
    )
    .unwrap();
    let state = serde_json::to_value(req.state.unwrap()).unwrap();
    assert_eq!(state["flight"]["bytes"], bytes);
    for copy in ["base", "recovery"] {
        assert_eq!(state[copy]["views"][0]["focus_on_open"], "keep");
    }
    assert_eq!(state["working"]["views"][0]["focus_on_open"], "on");
    for action in [&state["queue"][0], &state["undo"]["action"]] {
        assert_eq!(action["before"]["views"][0]["focus_on_open"], "keep");
        assert_eq!(action["proposed"]["views"][0]["focus_on_open"], "on");
        assert_eq!(
            action["body"]["steps"][0]["arguments"]["focus_on_open"],
            "on"
        );
    }
}

#[test]
fn a_protocol_six_view_edit_cannot_clear_a_newer_estimate_rule() {
    // Saved by a protocol 6 phone after adding the Focus condition to Quick.
    for sent in [false, true] {
        let mut s: Value =
            serde_json::from_str(include_str!("tests/state-view-protocol6.json")).unwrap();
        if sent {
            let bytes = s["flight"]["bytes"].clone();
            assert_eq!(get(&mut s, "attempt"), bytes);
            let old = attempt(&mut s);
            assert_eq!(old["protocol"], 6);
            call(
                &mut s,
                "receipt",
                json!({"operation_id":old["operation_id"],"error":Error::new("wrong_format","Update")}),
            )
            .unwrap();
            let retry = attempt(&mut s.clone());
            assert_ne!(retry["operation_id"], old["operation_id"]);
            assert_eq!(retry["protocol"], SYNC_PROTOCOL);
            assert_eq!(
                retry["body"]["steps"][0]["arguments"]["focus_on_open"],
                "on"
            );
        } else {
            // The same persisted edit before the first send.
            s["flight"] = Value::Null;
            s["undo"]["operation_id"] = Value::Null;
        }
        let mut delta = feed(Some(40), 41, json!([]));
        delta["views"] = s["base"]["views"].clone();
        delta["views"][0].as_object_mut().unwrap().remove("focus");
        delta["views"][0]["focus_on_open"] = json!("keep");
        delta["views"][0]["revision"] = json!(41);
        delta["views"][0]["max_estimate_minutes"] = json!(10);
        call(&mut s, "pull", delta).unwrap();
        let status = get(&mut s, "status");
        let conflict = &status["conflicts"][0];
        assert_eq!(conflict["fields"], json!([format!("{OTHER}/filter")]));
        assert_eq!(conflict["phone"]["views"][0]["focus_on_open"], "on");
        assert_eq!(conflict["server"]["views"][0]["max_estimate_minutes"], 10);
        assert!(get(&mut s, "attempt").is_null());
        call(
            &mut s,
            "resolve",
            json!({"id":conflict["id"],"review_seq":status["generation"],"choice":"server"}),
        )
        .unwrap();
        assert_eq!(
            get(&mut s, "snapshot")["views"][0]["max_estimate_minutes"],
            10
        );
        assert_eq!(get(&mut s, "status")["pending"], 0);
    }
}

/// A saved plan as the previous version wrote it, before creation times.
fn previous(s: &mut Value) {
    s["version"] = json!(1);
    strip(s, "created_at");
}
fn strip(v: &mut Value, key: &str) {
    match v {
        Value::Object(fields) => {
            fields.remove(key);
            fields.values_mut().for_each(|v| strip(v, key));
        }
        Value::Array(rows) => rows.iter_mut().for_each(|v| strip(v, key)),
        _ => {}
    }
}
fn upgraded_feed(seq: i64, items: Value) -> Value {
    let mut full = feed(None, seq, items);
    full["format"] = json!(9);
    full
}

#[test]
fn a_capture_from_the_previous_version_stays_undated_through_every_replay() {
    let mut s = paired(json!([]));
    capture(&mut s);
    edit(
        &mut s,
        "create_event",
        json!({"id":OTHER,"title":"Fitting","list_id":LIST,"day":"2027-01-14","start":"09:00"}),
    );
    previous(&mut s);
    let undated = |s: &Value| {
        let items = s["working"]["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|i| i["created_at"].is_null()), "{items:?}");
    };
    for minutes in 1..=3 {
        let arg = upgraded_feed(40 + minutes, json!([]));
        let now = NOW + minutes * 60_000;
        let next = run(json!({"state":s,"op":"pull","arg":arg,"now":now})).unwrap();
        s = next["state"].clone();
        assert_eq!(s["version"], VERSION);
        undated(&s);
    }
    let sent = attempt(&mut s);
    let args = sent["body"]["steps"][0]["arguments"].as_object().unwrap();
    assert_eq!(
        args.get("created_at"),
        Some(&Value::Null),
        "the server must not date it to the moment it arrived"
    );
    // A new capture beside it is dated as usual.
    edit(
        &mut s,
        "create_task",
        json!({"id":PLAN,"title":"New","list_id":LIST}),
    );
    assert_eq!(
        s["working"]["items"][2]["created_at"],
        "2027-01-01T00:00:00Z"
    );
}

#[test]
fn undo_keeps_a_creation_time_learned_after_the_edit() {
    let learned = "2026-11-02T09:00:00Z";
    let dated = |notes: &str, revision| {
        let mut row = item("Paint", notes, revision);
        row["created_at"] = json!(learned);
        row
    };
    let mut s = paired(json!([item("Paint", "", 40)]));
    let id = update(&mut s, "Paint", "Blue");
    let sent = attempt(&mut s);
    ack(&mut s, &sent, 41, true);
    previous(&mut s);
    call(
        &mut s,
        "pull",
        upgraded_feed(41, json!([dated("Blue", 41)])),
    )
    .unwrap();
    undo(&mut s, id).unwrap();
    let check = |s: &mut Value| {
        let snapshot = get(s, "snapshot");
        assert_eq!(snapshot["items"][0]["notes"], "");
        assert_eq!(snapshot["items"][0]["created_at"], learned);
        assert_eq!(get(s, "status")["conflicts"], json!([]));
    };
    check(&mut s);
    // Replaying the queued Undo over another download keeps it too.
    call(
        &mut s,
        "pull",
        upgraded_feed(42, json!([dated("Blue", 41)])),
    )
    .unwrap();
    check(&mut s);
}

#[test]
fn unknown_versions_are_rejected() {
    let mut s = paired(json!([]));
    for version in [0, VERSION + 1] {
        s["version"] = json!(version);
        assert_eq!(
            call(&mut s, "snapshot", json!({})).unwrap_err().code,
            "wrong_format"
        );
    }
}

#[test]
fn moving_a_task_to_a_list_or_dragging_it_twice_rebases_the_second_drag() {
    for moving in [true, false] {
        let mut a = item("A", "", 40);
        let mut w = item("W", "", 40);
        w["id"] = json!(OTHER);
        w["list"] = json!(PLAN);
        w["order"] = json!(1024);
        if !moving {
            a["list"] = json!(PLAN);
        }
        let mut start = feed(None, 40, json!([a, w]));
        start["lists"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":PLAN,"name":"Work","revision":40,"order":1024}));
        let mut s = Value::Null;
        call(&mut s, "pull", start).unwrap();
        if moving {
            edit(
                &mut s,
                "move_task_to_list",
                json!({"id":TASK,"list_id":PLAN,"expected_revision":40}),
            );
        } else {
            edit(
                &mut s,
                "reorder_task",
                json!({"id":TASK,"after":OTHER,"expected_revision":40}),
            );
        }
        edit(
            &mut s,
            "reorder_task",
            json!({"id":TASK,"before":OTHER,"expected_revision":41}),
        );
        let mut b = item("B", "", 41);
        b["id"] = json!(Uuid::new_v4());
        b["list"] = json!(PLAN);
        b["order"] = json!(2048);
        call(&mut s, "pull", feed(Some(40), 41, json!([b]))).unwrap();
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        assert_eq!(get(&mut s, "snapshot")["items"][0]["id"], TASK);
    }
}

#[test]
fn a_new_list_can_be_dragged_after_a_concurrent_addition() {
    let mut s = paired(json!([]));
    edit(&mut s, "create_list", json!({"id":OTHER,"name":"Home"}));
    edit(
        &mut s,
        "reorder_list",
        json!({"id":OTHER,"before":LIST,"expected_revision":41}),
    );
    let mut change = feed(Some(40), 41, json!([]));
    change["lists"] = json!([{"id":TASK,"name":"Work","order":1024,"revision":41}]);
    call(&mut s, "pull", change).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(get(&mut s, "snapshot")["lists"][0]["id"], OTHER);
}

#[test]
fn session_confirmation_survives_replaying_a_capture_with_a_new_list_rank() {
    let mut s = paired(json!([]));
    let save = batch(json!([
        step("create_task", json!({"id":TASK,"title":"A","list_id":LIST})),
        step(
            "set_due_date",
            json!({"id":TASK,"expected_revision":0,"due":"2027-01-01"})
        )
    ]));
    call(&mut s, "edit", save).unwrap();
    let mut schedule = batch(json!([step(
        "schedule_session",
        json!({"id":PLAN,"task_id":TASK,
        "day":"2027-01-02","start":"10:00"})
    )]));
    let warning = call(&mut s, "edit", schedule.clone()).unwrap_err();
    assert_eq!(warning.code, "deadline_warning");
    schedule["body"]["steps"][0]["arguments"]["confirm_past_due"] =
        warning.details.unwrap()["confirm_past_due"].clone();
    call(&mut s, "edit", schedule).unwrap();
    let mut b = item("B", "", 41);
    b["id"] = json!(OTHER);
    b["order"] = json!(1024);
    call(&mut s, "pull", feed(Some(40), 41, json!([b]))).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
}
