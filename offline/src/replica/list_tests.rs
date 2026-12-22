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
    full["format"] = json!(8);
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
            "tags_all":[],"tags_any":[],"tags_none":[],"focus":false,
            "due_within_days":days,"recurring":recurring})
    };
    let mut start = feed(None, 40, json!([]));
    start["views"] = json!([view(40, json!(7), false)]);
    let mut s = Value::Null;
    call(&mut s, "pull", start).unwrap();
    edit(
        &mut s,
        "update_view",
        json!({"id":OTHER,"expected_revision":40,"all_lists":true,"due_within_days":14}),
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
