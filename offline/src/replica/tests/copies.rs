//! A phone saves the copy it showed. Later sync, edits and review work on that
//! record, whatever happened to its source in the meantime.
use super::*;

const COPY: &str = "00000000-0000-4000-8000-000000000007";
const TAG: &str = "00000000-0000-4000-8000-000000000008";

fn source() -> Value {
    let mut task = item("Pack", "Passport", 40);
    task["due"] = json!("2027-01-20");
    task["estimate_minutes"] = json!(20);
    task["done"] = json!(true);
    task["plans"] = json!([
        {"id":PLAN,"day":"2027-01-14","start":null,"minutes":60,"alert":"08:00","revision":40},
        {"id":OTHER,"day":"2026-12-28","start":600,"minutes":30,"revision":40}
    ]);
    task
}

fn duplicate(s: &mut Value, extra: Value) -> Result<Value> {
    let mut args = json!({"id":TASK,"expected_revision":40,"new_id":COPY,"include_schedule":true});
    args.as_object_mut()
        .unwrap()
        .append(&mut extra.as_object().unwrap().clone());
    let args_revision = args["expected_revision"].clone();
    // The source is guarded like any other edit made from an open task.
    let mut action = batch(json!([step("duplicate_task", args)]));
    action["body"]["guard"] = json!([{"id":TASK,"revision":args_revision}]);
    call(s, "edit", action.clone())?;
    Ok(action["operation_id"].clone())
}

fn copy(s: &mut Value) -> Value {
    get(s, "snapshot")["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == COPY)
        .cloned()
        .unwrap_or_default()
}

#[test]
fn the_shown_copy_is_delivered_after_its_source_changed_or_disappeared() {
    for deleted in [false, true] {
        // Another task holds the first place, so the copy's position is stable.
        let neighbor = json!({"id":TAG,"revision":40,"title":"First","list":LIST,"plans":[
            {"id":EPOCH,"day":"2027-01-14","start":null,"minutes":60,"order":-4096,"revision":40}
        ]});
        let mut s = paired(json!([source(), neighbor]));
        duplicate(&mut s, json!({"title":"Pack again","at_top":true})).unwrap();
        let shown = copy(&mut s);
        assert_eq!(shown["title"], "Pack again");
        assert_eq!(shown["done"], false);
        assert_eq!(shown["plans"].as_array().unwrap().len(), 1);
        let entry = shown["plans"][0]["id"].clone();
        assert_ne!(entry, PLAN);
        // A later edit refers to the plan the phone already displayed.
        edit(
            &mut s,
            "move_day_entry",
            json!({"id":entry,"expected_revision":shown["plans"][0]["revision"],"day":"2027-01-15"}),
        );
        let mut incoming = feed(Some(40), 41, json!([]));
        if deleted {
            incoming["removed"]["items"] = json!([TASK]);
        } else {
            let mut changed = source();
            changed["revision"] = json!(41);
            changed["notes"] = json!("Desktop");
            changed["estimate_minutes"] = json!(45);
            changed["due"] = json!("2027-01-02");
            incoming["items"] = json!([changed]);
        }
        call(&mut s, "pull", incoming).unwrap();
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        assert_eq!(copy(&mut s)["notes"], "Passport");
        assert_eq!(copy(&mut s)["plans"][0]["day"], "2027-01-15");

        let sent = attempt(&mut s);
        assert_eq!(sent["body"]["guard"], json!([]), "the copy stands alone");
        let steps = sent["body"]["steps"].as_array().unwrap();
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0]["name"], "insert_copy");
        let args = &steps[0]["arguments"];
        assert_eq!(args["id"], COPY);
        assert_eq!(args["list_id"], LIST);
        assert_eq!(args["due"], "2027-01-20");
        assert_eq!(args["estimate_minutes"], 20);
        assert_eq!(args["plans"][0]["id"], entry);
        ack(&mut s, &sent, 42, true);
        let mut accepted = shown.clone();
        accepted["revision"] = json!(42);
        accepted["plans"][0]["revision"] = json!(42);
        call(&mut s, "pull", feed(Some(41), 42, json!([accepted]))).unwrap();
        let next = &attempt(&mut s)["body"]["steps"][0];
        assert_eq!(next["name"], "move_day_entry");
        assert_eq!(next["arguments"]["id"], entry);
        assert_eq!(next["arguments"]["expected_revision"], 42);
    }
}

#[test]
fn copying_past_the_deadline_asks_first_and_undo_removes_only_the_copy() {
    let mut task = source();
    task["due"] = json!("2027-01-10");
    let mut s = paired(json!([task]));
    let error = duplicate(&mut s, json!({})).unwrap_err();
    assert_eq!(error.code, "deadline_warning");
    let details = error.details.unwrap();
    assert_eq!(details["step"], 0);
    assert_eq!(details["confirm_past_due"].as_array().unwrap().len(), 1);
    assert!(copy(&mut s).is_null());
    let confirmed = json!({"confirm_past_due":details["confirm_past_due"]});
    let id = duplicate(&mut s, confirmed).unwrap();
    assert_eq!(copy(&mut s)["due"], "2027-01-10");
    undo(&mut s, id).unwrap();
    assert!(copy(&mut s).is_null());
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(
        get(&mut s, "snapshot")["items"].as_array().unwrap().len(),
        1
    );
}

#[test]
fn a_copy_follows_a_matching_tag_and_can_choose_another_list_in_review() {
    let mut s = paired(json!([source()]));
    let create = batch(json!([
        step("create_tag", json!({"id":TAG,"name":"Travel"})),
        step(
            "attach_tag",
            json!({"id":TASK,"expected_revision":40,"tag_id":TAG})
        ),
    ]));
    call(&mut s, "edit", create).unwrap();
    let revision = s["working"]["items"][0]["revision"].clone();
    duplicate(&mut s, json!({"expected_revision":revision})).unwrap();
    assert_eq!(copy(&mut s)["tags"], json!([TAG]));
    let mut incoming = feed(Some(40), 41, json!([]));
    let desktop = "00000000-0000-4000-8000-000000000009";
    incoming["tags"] = json!([{"id":desktop,"name":"travel","revision":41}]);
    call(&mut s, "pull", incoming).unwrap();
    assert_eq!(copy(&mut s)["tags"], json!([desktop]));
    let queued = s["queue"].as_array().unwrap().last().unwrap().clone();
    let args = &queued["body"]["steps"][0]["arguments"];
    assert_eq!(args["tags"], json!([desktop]));

    // The server refused the destination. Review can redirect the same copy.
    let first = attempt(&mut s);
    ack(&mut s, &first, 42, true);
    let mut task = source();
    task["revision"] = json!(42);
    task["tags"] = json!([desktop]);
    call(&mut s, "pull", feed(Some(41), 42, json!([task]))).unwrap();
    let sent = attempt(&mut s);
    assert_eq!(sent["body"]["steps"][0]["name"], "insert_copy");
    call(
        &mut s,
        "receipt",
        json!({"operation_id":sent["operation_id"],"error":conflict("Rejected")}),
    )
    .unwrap();
    let status = get(&mut s, "status");
    let review = json!({
        "id":status["conflicts"][0]["id"],"review_seq":status["generation"],
        "choice":"edit","list_id":LIST,"title":"Reviewed"
    });
    call(&mut s, "resolve", review).unwrap();
    let again = attempt(&mut s);
    let args = &again["body"]["steps"][0]["arguments"];
    assert_eq!(
        (&args["title"], &args["list_id"]),
        (&json!("Reviewed"), &json!(LIST))
    );
    assert_eq!(copy(&mut s)["title"], "Reviewed");
}

#[test]
fn a_batch_lists_tasks_one_by_one_and_copies_one_at_a_time() {
    let mut s = paired(json!([source()]));
    let copy = step("duplicate_task", json!({"id":TASK,"expected_revision":40}));
    let star = step(
        "set_starred",
        json!({"id":TASK,"expected_revision":40,"starred":true}),
    );
    let group = json!({"tasks":[{"id":TASK,"expected_revision":40}],"starred":true});
    for steps in [
        json!([star, copy]),
        json!([step("update_tasks", group)]),
        json!([step(
            "create_tasks",
            json!({"list_id":LIST,"tasks":[{"title":"A"}]})
        )]),
        json!([step(
            "move_day_entries",
            json!({"entries":[{"id":PLAN,"expected_revision":40,"expected_task_revision":40}],"day":"2027-01-15"})
        )]),
    ] {
        let error = call(&mut s, "edit", batch(steps)).unwrap_err();
        assert_eq!(error.code, "invalid_input");
    }
    assert_eq!(get(&mut s, "status")["pending"], 0);
}

#[test]
fn a_stale_guard_or_revision_is_refused_before_a_copy_is_taken() {
    let copy = json!({"id":TASK,"expected_revision":40});
    let stale = json!({"id":TASK,"expected_revision":39});
    for (args, guard) in [(copy, 39), (stale, 40)] {
        let mut s = paired(json!([source()]));
        let mut action = batch(json!([step("duplicate_task", args)]));
        action["body"]["guard"] = json!([{"id":TASK,"revision":guard}]);
        assert_eq!(call(&mut s, "edit", action).unwrap_err().code, "conflict");
        assert_eq!(get(&mut s, "status")["pending"], 0);
    }
}

#[test]
fn a_reviewed_copy_checks_the_day_only_at_capture() {
    let mut s = paired(json!([source()]));
    let stale = duplicate(&mut s, json!({"expected_day":"2026-12-31"})).unwrap_err();
    assert_eq!(stale.code, "conflict");
    assert!(copy(&mut s).is_null());
    duplicate(&mut s, json!({"expected_day":"2027-01-01"})).unwrap();
    let captured = attempt(&mut s);
    let step = &captured["body"]["steps"][0];
    assert_eq!(step["name"], "insert_copy");
    assert!(step["arguments"].get("expected_day").is_none());
    assert_eq!(step["arguments"]["plans"][0]["day"], "2027-01-14");
}
