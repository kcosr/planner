use super::*;

#[test]
fn estimate_edits_preserve_other_fields_and_only_compete_with_estimates() {
    let mut base = item("Read", "Old", 40);
    base["estimate_minutes"] = json!(25);
    let mut desktop = item("Read", "Updated", 41);
    desktop["estimate_minutes"] = json!(30);
    // Unchanged fields in a phone form must not overwrite another device's edit.
    let mut s = paired(json!([base]));
    edit(
        &mut s,
        "update_task",
        json!({
            "id":TASK,"expected_revision":40,"title":"Study","estimate_minutes":25
        }),
    );
    call(&mut s, "pull", feed(Some(40), 41, json!([desktop]))).unwrap();
    assert_eq!(get(&mut s, "snapshot")["items"][0]["estimate_minutes"], 30);
    assert_eq!(
        attempt(&mut s)["body"]["steps"][0]["arguments"],
        json!({
            "id":TASK,"expected_revision":41,"title":"Study"
        })
    );

    // Clearing competes with a changed estimate. Keeping the phone choice
    // must preserve the newer server notes and send an explicit null.
    let mut s = paired(json!([base]));
    let save = edit(
        &mut s,
        "update_task",
        json!({
            "id":TASK,"expected_revision":40,"estimate_minutes":null
        }),
    );
    call(&mut s, "pull", feed(Some(40), 41, json!([desktop]))).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"][0]["id"], save);
    call(
        &mut s,
        "resolve",
        json!({"id":save,"review_seq":status["generation"],"choice":"phone"}),
    )
    .unwrap();
    let row = &get(&mut s, "snapshot")["items"][0];
    assert_eq!(row["notes"], "Updated");
    assert!(row.get("estimate_minutes").is_none());
    assert_eq!(
        attempt(&mut s)["body"]["steps"][0]["arguments"],
        json!({
            "id":TASK,"expected_revision":41,"estimate_minutes":null
        })
    );

    // A queued edit against an item without an estimate keeps a new server estimate.
    let mut s = paired(json!([item("Read", "Old", 40)]));
    update(&mut s, "Study", "Old");
    call(&mut s, "pull", feed(Some(40), 41, json!([desktop]))).unwrap();
    let row = &get(&mut s, "snapshot")["items"][0];
    assert_eq!(row["title"], "Study");
    assert_eq!(row["estimate_minutes"], 30);
}

#[test]
fn phone_scheduling_freezes_the_chosen_duration_before_an_estimate_changes() {
    for converting in [true, false] {
        let mut base = item("Read", "", 40);
        base["estimate_minutes"] = json!(45);
        let mut args = json!({"day":"2027-01-14","start":"10:00"});
        let name = if converting {
            base["plans"] = json!([{"id":PLAN,"revision":40,"day":"2027-01-14","minutes":60}]);
            args["id"] = json!(PLAN);
            args["expected_revision"] = json!(40);
            "schedule_day_entry"
        } else {
            args["task_id"] = json!(TASK);
            "schedule_session"
        };
        let mut s = paired(json!([base]));
        edit(&mut s, name, args);
        base["revision"] = json!(41);
        base["estimate_minutes"] = json!(90);
        call(&mut s, "pull", feed(Some(40), 41, json!([base]))).unwrap();
        let row = &get(&mut s, "snapshot")["items"][0];
        assert_eq!(row["estimate_minutes"], 90);
        assert_eq!(row["plans"][0]["minutes"], 45);
        assert_eq!(
            attempt(&mut s)["body"]["steps"][0]["arguments"]["minutes"],
            45
        );
    }
}
