use super::*;

#[tokio::test]
async fn estimates_default_only_new_session_lengths_and_survive_round_trips() {
    let mut h = Harness::new().await;
    h.allow(&["create_task", "schedule_session"]);
    let made = h
        .call(
            "create_task",
            json!({
                "title":"Read", "list_id":h.inbox, "estimate_minutes":25,
                "session":{"day":"2027-01-14","start":"09:00"}
            }),
        )
        .await;
    let task = id(&made);
    assert_eq!(made["minutes"], 25);
    h.allow(&["update_task"]);
    let rev = h.item(task).revision;
    h.call(
        "update_task",
        json!({"id":task, "expected_revision":rev, "title":"Study"}),
    )
    .await;
    assert_eq!(h.item(task).estimate_minutes, Some(25));
    h.reject(
        "update_task",
        json!({"id":task, "expected_revision":rev, "estimate_minutes":40}),
        "conflict",
    );
    h.call(
        "update_task",
        json!({"id":task, "expected_revision":h.item(task).revision, "estimate_minutes":40}),
    )
    .await;
    assert_eq!(h.item(task).plans[0].minutes, 25);

    let slot = json!({"task_id":task, "day":"2027-01-15", "start":"10:00"});
    h.allow(&["schedule_session", "get_task"]);
    assert_eq!(
        h.call("schedule_session", slot.clone()).await["minutes"],
        40
    );
    let mut late = slot.clone();
    late["start"] = json!("23:45");
    h.reject("schedule_session", late.clone(), "invalid_input");
    late["minutes"] = json!(15);
    assert_eq!(h.call("schedule_session", late).await["minutes"], 15);
    h.allow(&["schedule_session"]);
    assert_eq!(
        h.call("schedule_session", slot.clone()).await["minutes"],
        60,
        "a write-only agent cannot discover the task's estimate via a receipt"
    );

    h.allow(&[
        "add_to_day_list",
        "schedule_day_entry",
        "schedule_session",
        "remove_from_day_list",
        "list_tasks",
    ]);
    let entry = h
        .call(
            "add_to_day_list",
            json!({"task_id":task,"day":"2027-01-16"}),
        )
        .await;
    let converted = h
        .call(
            "schedule_day_entry",
            json!({
                "id":entry["id"], "expected_revision":entry["revision"], "start":"11:00"
            }),
        )
        .await;
    assert_eq!(converted["minutes"], 40);

    h.allow(&["update_task", "schedule_session", "list_tasks"]);
    let plans = h.item(task).plans.clone();
    h.call(
        "update_task",
        json!({"id":task, "expected_revision":h.item(task).revision, "estimate_minutes":null}),
    )
    .await;
    assert!(
        serde_json::to_value(h.item(task))
            .unwrap()
            .get("estimate_minutes")
            .is_none()
    );
    assert_eq!(h.item(task).plans, plans);
    assert_eq!(h.call("schedule_session", slot).await["minutes"], 60);
}

#[tokio::test]
async fn estimates_require_valid_tasks_and_whole_minutes_even_on_restore() {
    let mut h = Harness::new().await;
    let task = h.task("Read").await;
    for bad in [json!(0), json!(-1), json!(1441), json!(10.5), json!("30")] {
        h.reject(
            "create_task",
            json!({"list_id":h.inbox,"title":"Read", "estimate_minutes":bad}),
            "invalid_input",
        );
        h.reject(
            "update_task",
            json!({"id":task,"expected_revision":h.item(task).revision, "estimate_minutes":bad}),
            "invalid_input",
        );
    }
    let mut event = json!({"list_id":h.inbox, "title":"Call", "day":"2027-01-14", "start":"08:00"});
    let appointment = id(&h.call("create_event", event.clone()).await);
    event["estimate_minutes"] = json!(15);
    h.reject("create_event", event, "invalid_input");
    h.reject(
        "update_event",
        json!({
            "id":appointment, "expected_revision":h.item(appointment).revision,
            "estimate_minutes":15
        }),
        "invalid_input",
    );
    for (id, minutes) in [(appointment, 15), (task, 0), (task, 1441)] {
        let mut corrupted = h.data.clone();
        corrupted
            .items
            .iter_mut()
            .find(|i| i.id == id)
            .unwrap()
            .estimate_minutes = Some(minutes);
        assert_eq!(
            changes::validate(&corrupted).unwrap_err().code,
            "invalid_input"
        );
    }
}
