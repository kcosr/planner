use super::*;

// Serialized by the protocol 5 phone replica after dragging Dishes below Breakfast on Jan 2.
// Both repeat daily. The phone has sent the drag but has no reply yet.
fn previous() -> Value {
    let state: Value = serde_json::from_str(include_str!("state-day-order-v2.json")).unwrap();
    assert_eq!(state["version"], 2);
    state
}

fn refuse(s: &mut Value) {
    let id = s["flight"]["operation_id"].clone();
    call(
        s,
        "receipt",
        json!({"operation_id":id,"error":Error::new("wrong_format","Update")}),
    )
    .unwrap();
}

fn pull(s: &mut Value, next: Value) {
    let mut changes = feed(Some(40), 41, next);
    changes["format"] = json!(12);
    call(s, "pull", changes).unwrap();
    assert_eq!(get(s, "status")["conflicts"], json!([]));
}

#[test]
fn a_check_follows_the_legacy_drag_whether_the_server_committed_it_or_not() {
    for committed in [false, true] {
        let mut s = previous();
        let saved = s.clone();
        let dragged = s["working"]["items"].clone();
        let child = dragged[0]["plans"][1]["id"].clone();
        let bytes = s["flight"]["bytes"].clone();
        let sent = attempt(&mut s);
        assert_eq!(sent["protocol"], 5);
        assert_eq!(s, saved, "a read leaves the stored bytes alone");

        // An offline check can already refer to the new plan ID.
        edit(
            &mut s,
            "finish_day_entry",
            json!({"id":child,"expected_revision":41}),
        );
        assert_eq!(s["version"], VERSION);
        assert_eq!(s["flight"], saved["flight"]);
        assert_eq!(get(&mut s, "attempt"), bytes);
        if committed {
            ack(&mut s, &sent, 41, true);
        } else {
            refuse(&mut s);
            let retry = attempt(&mut s);
            assert_eq!(retry["protocol"], SYNC_PROTOCOL);
            assert_ne!(retry["operation_id"], sent["operation_id"]);
            assert_eq!(
                retry["body"]["steps"],
                json!([
                    step(
                        "reopen_day_entry",
                        json!({"id":PLAN, "expected_revision":40,
                    "occurrence":"2027-01-02","exception_id":child})
                    ),
                    step(
                        "reorder_day_entry",
                        json!({"id":child, "expected_revision":0,
                    "after":sent["body"]["steps"][0]["arguments"]["after"]})
                    ),
                ])
            );
            let applied = rules::apply(
                &parse(s["base"].clone()).unwrap(),
                DEVICE.parse().unwrap(),
                41,
                DateTime::from_timestamp_millis(NOW).unwrap(),
                "batch",
                retry["body"].clone(),
            )
            .unwrap();
            assert_eq!(json!(applied.items), dragged);
            ack(&mut s, &retry, 41, true);
        }
        pull(&mut s, dragged);
        let next = attempt(&mut s);
        assert_eq!(next["body"]["steps"][0]["name"], "finish_day_entry");
        assert_eq!(next["body"]["steps"][0]["arguments"]["id"], child);
        assert_eq!(s["working"]["items"][0]["plans"][1]["finished"], true);
    }
}

#[test]
fn undo_and_local_receipts_survive_the_upgrade_with_an_uncertain_drag() {
    for committed in [false, true] {
        let mut s = previous();
        let sent = attempt(&mut s);
        let saved = s.clone();
        let id = s["undo"]["action"]["id"].clone();
        let again = json!({"operation_id": id, "action":"batch", "body":sent["body"]});
        let receipt = call(&mut s, "edit", again).unwrap();
        assert_eq!(receipt, saved["receipts"][id.as_str().unwrap()]["result"]);
        assert_eq!(s["receipts"], saved["receipts"]);
        assert_eq!(s["undo"]["action"], s["queue"][0]);
        assert_eq!(
            s["undo"]["action"]["body"]["steps"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        undo(&mut s, id).unwrap();
        assert_eq!(s["flight"], saved["flight"]);
        if committed {
            ack(&mut s, &sent, 41, true);
            pull(&mut s, saved["working"]["items"].clone());
            let next = attempt(&mut s);
            assert_eq!(next["action"], "undo");
            assert_eq!(next["body"]["undo_id"], sent["operation_id"]);
        } else {
            refuse(&mut s);
            assert_eq!(get(&mut s, "status")["pending"], 0);
        }
        let plans = &s["working"]["items"][0]["plans"];
        assert_eq!(plans.as_array().unwrap().len(), 1);
        assert_eq!(plans[0]["skip"], json!([]));
    }
}

#[test]
fn an_unsent_drag_can_be_undone_on_a_private_or_paired_phone() {
    for private in [false, true] {
        let mut s = previous();
        s["flight"] = Value::Null;
        s["undo"]["operation_id"] = Value::Null;
        if private {
            s["base"] = Value::Null;
            s["after"] = Value::Null;
            s["format"] = Value::Null;
            s["queue"] = json!([]);
        }
        let id = s["undo"]["action"]["id"].clone();
        undo(&mut s, id).unwrap();
        assert_eq!(s["version"], VERSION);
        assert_eq!(get(&mut s, "status")["pending"], 0);
        let plans = &s["working"]["items"][0]["plans"];
        assert_eq!(plans.as_array().unwrap().len(), 1);
        assert_eq!(plans[0]["repeat"], "daily");
        assert_eq!(plans[0]["skip"], json!([]));
        assert_eq!(plans[0]["order"], 1024);
    }
}

#[test]
fn a_one_time_reorder_with_an_explicit_null_still_targets_the_same_entry() {
    let mut s = previous();
    let before = s["working"]["items"][1]["plans"][0]["id"].clone();
    let id = s["working"]["items"][0]["plans"][1]["id"].clone();
    let sent = attempt(&mut s);
    let items = s["working"]["items"].clone();
    ack(&mut s, &sent, 41, true);
    pull(&mut s, items);
    let args = json!({"id":id, "expected_revision":41, "before":before});
    edit(&mut s, "reorder_day_entry", args.clone());

    // Version 2 accepted null for the optional exception ID of a single date.
    s["version"] = json!(2);
    s["queue"][0]["body"]["steps"][0]["arguments"]["exception_id"] = Value::Null;
    s["undo"]["action"] = s["queue"][0].clone();
    let sent = attempt(&mut s);
    assert_eq!(
        sent["body"]["steps"],
        json!([step("reorder_day_entry", args)])
    );
}

#[test]
fn an_old_drag_checks_the_desktop_position_of_the_original_occurrence() {
    for (day, order, conflict) in [
        // The phone put Dishes immediately after Breakfast on Jan 2.
        ("2027-01-02", 2560, false), // Desktop agreed, with a different rank.
        ("2027-01-03", 4096, false), // Independent drag.
        ("2027-01-02", 4096, true),  // Desktop put Shower between them.
    ] {
        let mut s = previous();
        let child = s["working"]["items"][0]["plans"][1]["id"].clone();
        refuse(&mut s);
        let mut dishes = s["base"]["items"][0].clone();
        dishes["revision"] = json!(41);
        dishes["plans"][0]["revision"] = json!(41);
        dishes["plans"][0]["day_orders"] = json!({(day):order});
        let mut shower = item("Shower", "", 41);
        shower["id"] = json!(Uuid::new_v4());
        shower["order"] = json!(1024);
        shower["plans"] = json!([{"id":Uuid::new_v4(),"revision":41,
            "day":"2027-01-01","repeat":"daily","minutes":60,"order":3072}]);
        let mut changes = feed(Some(40), 41, json!([dishes, shower]));
        changes["format"] = json!(12);
        call(&mut s, "pull", changes).unwrap();
        let status = get(&mut s, "status");
        if conflict {
            assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
            assert!(get(&mut s, "attempt").is_null());
        } else {
            assert_eq!(status["conflicts"], json!([]));
            // Even a converged position needs the child for later phone edits.
            let retry = attempt(&mut s);
            assert_eq!(
                retry["body"]["steps"][0]["arguments"]["exception_id"],
                child
            );
            let plans = &s["working"]["items"][0]["plans"];
            assert_eq!(plans[1]["id"], child);
            assert!((2049..3072).contains(&plans[1]["order"].as_i64().unwrap()));
            if day == "2027-01-03" {
                assert_eq!(plans[0]["day_orders"][day], order);
            }
        }
    }
}
