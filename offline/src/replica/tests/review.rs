use super::*;

#[test]
fn rollback_differences_are_offered_as_opt_in_copies() {
    for (epoch, seq) in [(Uuid::new_v4().to_string(), 50), (EPOCH.to_owned(), 38)] {
        let mut s = paired(json!([item("Same task", "Newer phone note", 40)]));
        get(&mut s, "detach");
        let mut remote = feed(None, seq, json!([item("Same task", "Restored note", 37)]));
        remote["epoch"] = json!(epoch);
        remote["lists"][0]["name"] = json!("Old list name");
        let mut args = json!({"remote":remote});
        let preview = call(&mut s, "preview", args.clone()).unwrap();
        assert_eq!(preview["differing"].as_array().unwrap().len(), 2);
        args["stamp"] = preview["stamp"].clone();
        args["ignore"] = json!([LIST]);
        call(&mut s, "import", args).unwrap();
        let outgoing = attempt(&mut s);
        let added = &outgoing["body"]["items"][0];
        assert_ne!(added["id"], TASK);
        assert_eq!(added["notes"], "Newer phone note");
        assert_eq!(added["list"], LIST);
    }
}

#[test]
fn grouped_capture_survives_losing_its_home_and_tag_on_the_server() {
    for detach in [false, true] {
        let mut s = Value::Null;
        let mut initial = feed(None, 40, json!([]));
        let tag = Uuid::new_v4();
        initial["tags"] = json!([{"id":tag,"name":"Blue","revision":1}]);
        call(&mut s, "pull", initial).unwrap();
        let add = batch(json!([
            step(
                "create_task",
                json!({"id":TASK,"list_id":LIST,"title":"A","tags":[tag]})
            ),
            step(
                "create_task",
                json!({"id":PLAN,"list_id":LIST,"title":"B","tags":[tag]})
            )
        ]));
        call(&mut s, "edit", add.clone()).unwrap();
        let mut delta = feed(Some(40), 41, json!([]));
        delta["lists"] = json!([{"id":OTHER,"name":"Elsewhere","revision":41,"order":0}]);
        delta["removed"]["lists"] = json!([LIST]);
        delta["removed"]["tags"] = json!([tag]);
        call(&mut s, "pull", delta).unwrap();
        if detach {
            get(&mut s, "detach");
        }
        let group = get(&mut s, "status")["conflicts"][0]["waiting_list"].clone();
        assert!(group.is_string());
        let lists = s["working"]["lists"].as_array_mut().unwrap();
        lists.iter_mut().find(|l| l["id"] == group).unwrap()["order"] = json!(i64::MAX);
        let seq = s["generation"].clone();
        assert!(
            call(
                &mut s,
                "resolve",
                json!({"choice":"copy","id":add["operation_id"],"review_seq":seq,"list_id":group})
            )
            .is_err()
        );
        let new_list = Uuid::new_v4();
        edit(
            &mut s,
            "create_list",
            json!({"id":new_list,"name":"New home"}),
        );
        let seq = s["working"]["lists"]
            .as_array()
            .unwrap()
            .iter()
            .find(|l| l["id"] == json!(OTHER))
            .unwrap()["revision"]
            .clone();
        let shuffle = batch(json!([step(
            "reorder_list",
            json!({"id":OTHER,"expected_revision":seq,"after":group})
        )]));
        assert_eq!(call(&mut s, "edit", shuffle).unwrap_err().code, "conflict");
        let status = get(&mut s, "status");
        call(&mut s,"resolve",json!({"choice":"copy","id":add["operation_id"],"review_seq":status["generation"],"list_id":new_list})).unwrap();
        let snap = get(&mut s, "snapshot");
        assert_eq!(snap["lists"].as_array().unwrap().len(), 2);
        let rows = snap["items"].as_array().unwrap();
        assert_eq!(rows.len(), 2);
        for i in rows {
            assert_eq!(i["list"], json!(new_list));
            assert_eq!(i["tags"], json!([]));
        }
    }
}

#[test]
fn applying_a_group_skips_only_already_deleted_tag_removals() {
    let mut s = Value::Null;
    let mut task = item("A", "", 40);
    task["tags"] = json!([PLAN]);
    let mut initial = feed(None, 40, json!([task.clone()]));
    initial["tags"] =
        json!([{"id":PLAN,"name":"Blue","revision":1},{"id":OTHER,"name":"Red","revision":1}]);
    call(&mut s, "pull", initial).unwrap();
    let edit = batch(json!([
        step(
            "detach_tag",
            json!({"id":TASK,"expected_revision":40,"tag_id":PLAN})
        ),
        step(
            "attach_tag",
            json!({"id":TASK,"expected_revision":40,"tag_id":OTHER})
        )
    ]));
    call(&mut s, "edit", edit).unwrap();
    task["tags"] = json!([]);
    task["revision"] = json!(41);
    let mut delta = feed(Some(40), 41, json!([task]));
    delta["removed"]["tags"] = json!([PLAN]);
    call(&mut s, "pull", delta).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let outgoing = attempt(&mut s);
    assert_eq!(outgoing["body"]["steps"].as_array().unwrap().len(), 1);
    assert_eq!(outgoing["body"]["steps"][0]["name"], "attach_tag");
}

#[test]
fn receiving_only_a_created_timestamp_keeps_the_local_editor_revision() {
    let mut s = paired(json!([item("A", "", 40)]));
    let mut learned = item("A", "", 41);
    learned["created_at"] = json!("2026-12-01T00:00:00Z");
    call(&mut s, "pull", feed(Some(40), 41, json!([learned]))).unwrap();
    let row = &get(&mut s, "snapshot")["items"][0];
    assert_eq!(row["revision"], 40);
    assert!(row["created_at"].is_string());
}

#[test]
fn confirming_a_prefix_keeps_newer_edits_and_replays_on_any_divergence() {
    for outside in [false, true] {
        let mut s = paired(json!([item("A", "", 40)]));
        update(&mut s, "B", "");
        update(&mut s, "C", "");
        let last = update(&mut s, "D", "");
        let sent = attempt(&mut s);
        ack(&mut s, &sent, 41, true);
        let notes = if outside { "from server" } else { "" };
        call(
            &mut s,
            "pull",
            feed(Some(40), 41, json!([item("B", notes, 41)])),
        )
        .unwrap();
        assert_eq!(s["queue"].as_array().unwrap().len(), 2);
        assert_eq!(s["working"]["items"][0]["title"], "D");
        assert_eq!(s["working"]["items"][0]["notes"], notes);
        undo(&mut s, last).unwrap();
        assert_eq!(s["working"]["items"][0]["title"], "C");
        assert_eq!(s["working"]["items"][0]["notes"], notes);
        let sent = attempt(&mut s);
        let args = &sent["body"]["steps"][0]["arguments"];
        assert_eq!(args["expected_revision"], 41);
        assert_eq!(args["title"], "C");
        assert!(args.get("notes").is_none());
    }
}

#[test]
fn old_receipts_are_pruned_only_when_no_longer_needed_for_delivery_or_undo() {
    let mut s = paired(json!([item("A", "", 40)]));
    let first = update(&mut s, "B", "");
    let sent = attempt(&mut s);
    let last = update(&mut s, "C", "");
    let mut state: State = serde_json::from_value(s).unwrap();
    for seq in 100..420 {
        state.receipts.insert(
            Uuid::from_u128(seq),
            LocalReceipt {
                input: "test".to_string(),
                result: json!({"seq":seq as u64}),
            },
        );
    }
    state.generation = 420;
    state.trim_receipts();
    assert_eq!(state.receipts.len(), 258);
    let mut s = serde_json::to_value(state).unwrap();
    ack(&mut s, &sent, 41, true);
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([item("B", "", 41)])),
    )
    .unwrap();
    assert!(s["receipts"][first.as_str().unwrap()].is_null());
    let sent = attempt(&mut s);
    ack(&mut s, &sent, 42, true);
    call(
        &mut s,
        "pull",
        feed(Some(41), 42, json!([item("C", "", 42)])),
    )
    .unwrap();
    assert!(s["receipts"][last.as_str().unwrap()].is_object());
    get(&mut s, "detach");
    assert_eq!(s["receipts"].as_object().unwrap().len(), 256);
    assert!(s["receipts"][last.as_str().unwrap()].is_null());
}

#[test]
fn protocol_three_requires_every_catalog_migration() {
    for format in [7, 8] {
        let mut s = Value::Null;
        let mut full = feed(None, 40, json!([]));
        full["format"] = json!(format);
        assert_eq!(call(&mut s, "pull", full).unwrap_err().code, "wrong_format");
        assert!(s.is_null());
    }
}

#[test]
fn an_existing_last_position_does_not_prevent_creating_a_rescue_list() {
    let mut initial = feed(None, 40, json!([]));
    initial["lists"][0]["order"] = json!(i64::MAX);
    let mut s = Value::Null;
    call(&mut s, "pull", initial).unwrap();
    edit(&mut s, "create_list", json!({"id":OTHER,"name":"Rescued"}));
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["lists"][0]["id"], LIST);
    assert_eq!(snapshot["lists"][1]["id"], OTHER);
}
