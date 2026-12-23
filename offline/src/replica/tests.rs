use super::*;

mod alerts;
mod checklist;
mod combined;
mod copies;
mod day_order;
mod day_order_upgrade;
mod estimates;
mod recurrence;
mod routines;

pub(super) const NOW: i64 = 1_798_761_600_000;
pub(super) const LIST: &str = "00000000-0000-4000-8000-000000000001";
pub(super) const DEVICE: &str = "00000000-0000-4000-8000-000000000002";
pub(super) const EPOCH: &str = "00000000-0000-4000-8000-000000000003";
pub(super) const TASK: &str = "00000000-0000-4000-8000-000000000004";
pub(super) const PLAN: &str = "00000000-0000-4000-8000-000000000005";
pub(super) const OTHER: &str = "00000000-0000-4000-8000-000000000006";

pub(super) fn feed(after: Option<i64>, seq: i64, items: Value) -> Value {
    let mut v = json!({
        "device_id":DEVICE,"epoch":EPOCH,"seq":seq,"alarm_seq":seq,"format":9,"protocol":SYNC_PROTOCOL,"complete":true,
        "after":after,"items":items,"lists":[],"views":[],"tags":[],"settings":{},
        "removed":{"items":[],"lists":[],"views":[],"tags":[],"settings":[]}
    });
    if after.is_none() {
        v["lists"] = json!([{"id":LIST,"name":"Inbox","revision":1,"order":0}]);
        v["settings"]["zone"] = json!("UTC");
    }
    v
}

pub(super) fn item(name: &str, notes: &str, revision: i64) -> Value {
    json!({"id":TASK,"revision":revision,"title":name,"notes":notes,"list":LIST})
}

pub(super) fn call(state: &mut Value, op: &str, arg: Value) -> Result<Value> {
    // Every call crosses the persistence boundary like a process restart.
    let response = run(json!({"state":state,"op":op,"arg":arg,"now":NOW}))?;
    if let Some(next) = response.get("state") {
        assert!(response["status"]["generation"].is_number());
        *state = serde_json::from_str(&next.to_string()).unwrap();
    }
    Ok(response["result"].clone())
}

pub(super) fn get(s: &mut Value, op: &str) -> Value {
    call(s, op, json!({})).unwrap()
}

pub(super) fn paired(items: Value) -> Value {
    let mut s = Value::Null;
    call(&mut s, "pull", feed(None, 40, items)).unwrap();
    s
}

pub(super) fn step(name: &str, args: Value) -> Value {
    json!({"name":name,"arguments":args})
}

pub(super) fn batch(steps: Value) -> Value {
    json!({"operation_id":Uuid::new_v4(),"action":"batch","body":{"guard":[],"steps":steps}})
}

pub(super) fn edit(s: &mut Value, name: &str, args: Value) -> Value {
    let action = batch(json!([step(name, args)]));
    call(s, "edit", action.clone()).unwrap();
    action["operation_id"].clone()
}

pub(super) fn update(s: &mut Value, title: &str, notes: &str) -> Value {
    edit(
        s,
        "update_task",
        json!({"id":TASK,"expected_revision":s["working"]["items"][0]["revision"],"title":title,"notes":notes,"url":""}),
    )
}

pub(super) fn attempt(s: &mut Value) -> Value {
    serde_json::from_str(get(s, "attempt").as_str().unwrap()).unwrap()
}

pub(super) fn ack(s: &mut Value, msg: &Value, seq: i64, undoable: bool) {
    call(
        s,
        "receipt",
        json!({"operation_id":msg["operation_id"],"receipt":{"seq":seq,"undoable":undoable}}),
    )
    .unwrap();
}

pub(super) fn undo(s: &mut Value, id: Value) -> Result<Value> {
    call(
        s,
        "edit",
        json!({"operation_id":Uuid::new_v4(),"action":"undo","body":{"undo_id":id}}),
    )
}

#[test]
fn a_filtered_group_is_checked_at_local_capture_only() {
    let mut s = paired(json!([item("Pack", "", 40)]));
    let mut action = batch(json!([step(
        "complete_task",
        json!({"id":TASK,"expected_revision":40})
    )]));
    action["body"]["guard"] = json!([{"id":TASK,"revision":40}]);
    action["body"]["group"] = json!({"labels":[{"id":LIST,"revision":1}]});

    // After a local save, a later list rename must not invalidate the task.
    let mut rename = feed(Some(40), 41, json!([]));
    rename["lists"] = json!([{"id":LIST,"name":"Home","revision":41,"order":0}]);
    let mut late = s.clone();
    call(&mut s, "edit", action.clone()).unwrap();
    call(&mut s, "pull", rename.clone()).unwrap();
    assert_eq!(get(&mut s, "snapshot")["items"][0]["done"], true);
    let sent = attempt(&mut s);
    assert!(sent["body"].get("group").is_none());
    assert_eq!(sent["body"]["steps"][0]["name"], "complete_task");

    // A rename that arrived first must prevent capture of the stale group.
    call(&mut late, "pull", rename).unwrap();
    assert_eq!(
        call(&mut late, "edit", action).unwrap_err().code,
        "conflict"
    );
    assert_eq!(get(&mut late, "snapshot")["items"][0]["done"], false);
    assert_eq!(get(&mut late, "status")["pending"], 0);
}

#[test]
fn private_first_launch_atomic_batches_and_duplicate_submissions() {
    let mut s = Value::Null;
    call(&mut s, "init", json!({"zone":"America/New_York"})).unwrap();
    let list = s["working"]["lists"][0]["id"].clone();
    let create = json!([
        step(
            "create_task",
            json!({"id":TASK,"title":"Test","list_id":list})
        ),
        step(
            "add_to_day_list",
            json!({"task_id":TASK,"day":"2027-01-14","id":PLAN})
        )
    ]);
    let mut save = batch(create);
    let result = call(&mut s, "edit", save.clone()).unwrap();
    assert_eq!(call(&mut s, "edit", save.clone()).unwrap(), result);
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(get(&mut s, "snapshot")["items"][0]["plans"][0]["id"], PLAN);
    save["body"]["steps"][0]["arguments"]["title"] = json!("Changed");
    assert_eq!(
        call(&mut s, "edit", save.clone()).unwrap_err().code,
        "operation_mismatch"
    );
    undo(&mut s, save["operation_id"].clone()).unwrap();
    assert_eq!(get(&mut s, "snapshot")["items"], json!([]));
    save["operation_id"] = json!(Uuid::new_v4());
    save["body"]["steps"][1]["arguments"]["task_id"] = json!(OTHER);
    assert!(call(&mut s, "edit", save).is_err());
    assert_eq!(get(&mut s, "snapshot")["items"], json!([]));
}

#[test]
fn lost_reply_and_later_remote_change_do_not_overwrite_an_unrelated_field() {
    let mut s = paired(json!([]));
    let save = batch(json!([
        step(
            "create_task",
            json!({"id":TASK,"title":"First","list_id":LIST})
        ),
        step(
            "add_to_day_list",
            json!({"task_id":TASK,"day":"2027-01-14","id":PLAN})
        )
    ]));
    call(&mut s, "edit", save).unwrap();
    let first = get(&mut s, "attempt");
    let msg: Value = serde_json::from_str(first.as_str().unwrap()).unwrap();
    update(&mut s, "First", "Typed on phone");
    assert_eq!(get(&mut s, "attempt"), first);
    assert!(call(&mut s, "pull", feed(Some(40), 41, json!([]))).is_err());
    ack(&mut s, &msg, 41, true);
    assert!(get(&mut s, "attempt").is_null());
    assert_eq!(get(&mut s, "status")["after"], 40);
    let mut accepted = s["queue"][0]["proposed"]["items"][0].clone();
    accepted["title"] = json!("From desktop");
    accepted["revision"] = json!(42);
    call(&mut s, "pull", feed(Some(40), 42, json!([accepted]))).unwrap();
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["items"][0]["title"], "From desktop");
    assert_eq!(snapshot["items"][0]["notes"], "Typed on phone");
    let msg = attempt(&mut s);
    assert_eq!(msg["after"], 42);
    assert_eq!(
        msg["body"]["steps"][0]["arguments"],
        json!({"id":TASK,"expected_revision":42,"notes":"Typed on phone"})
    );
}

#[test]
fn conflicting_note_blocks_dependent_edit_but_allows_a_star() {
    let mut s = paired(json!([item("A", "Original", 40)]));
    let id = update(&mut s, "A", "Phone");
    update(&mut s, "A", "Phone version two");
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([item("A", "Desktop", 41)])),
    )
    .unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["blocked"], 1);
    assert_eq!(status["conflicts"][0]["id"], id);
    assert_eq!(
        status["conflicts"][0]["phone"]["items"][0]["notes"],
        "Phone"
    );
    assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Desktop");
    let rev = s["working"]["items"][0]["revision"].clone();
    edit(
        &mut s,
        "set_starred",
        json!({"id":TASK,"expected_revision":rev,"starred":true}),
    );
    let stale = json!({"id":id,"review_seq":status["generation"],"choice":"phone"});
    assert_eq!(call(&mut s, "resolve", stale).unwrap_err().code, "conflict");
    let msg = attempt(&mut s);
    assert_eq!(msg["body"]["steps"][0]["name"], "set_starred");
    ack(&mut s, &msg, 42, true);
    let mut server = item("A", "Desktop", 42);
    server["focus"] = json!(true);
    call(&mut s, "pull", feed(Some(41), 42, json!([server]))).unwrap();
    let seq = get(&mut s, "status")["generation"].clone();
    assert!(get(&mut s, "status")["undo_id"].is_string());
    call(
        &mut s,
        "resolve",
        json!({"id":id,"review_seq":seq,"choice":"phone"}),
    )
    .unwrap();
    let snapshot = get(&mut s, "snapshot");
    assert!(get(&mut s, "status")["undo_id"].is_null());
    assert_eq!(snapshot["items"][0]["notes"], "Phone version two");
    assert_eq!(snapshot["items"][0]["focus"], true);
    assert_eq!(
        attempt(&mut s)["body"]["steps"][0]["arguments"]["notes"],
        "Phone"
    );
}

#[test]
fn appended_note_joins_a_desktop_edit_without_review_and_sends_only_the_addition() {
    let mut s = paired(json!([item("A", "Original", 40)]));
    edit(&mut s, "append_note", json!({"id":TASK,"text":"First"}));
    let id = edit(&mut s, "append_note", json!({"id":TASK,"text":"Second"}));
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["notes"],
        "Original\n\nFirst\n\nSecond"
    );
    // A desktop client renamed and completed the task and rewrote its notes.
    let mut remote = item("Renamed", "Desktop", 41);
    remote["done"] = json!(true);
    call(&mut s, "pull", feed(Some(40), 41, json!([remote]))).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"], json!([]));
    assert_eq!(status["pending"], 2);
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["notes"], "Desktop\n\nFirst\n\nSecond");
    assert_eq!(row["title"], "Renamed");
    assert_eq!(row["done"], true);
    let msg = attempt(&mut s);
    assert_eq!(
        msg["body"]["steps"],
        json!([step("append_note", json!({"id":TASK,"text":"First"}))])
    );
    // A lost reply keeps the identical attempt. The confirmed text is then
    // part of the server copy and must not be added again.
    assert_eq!(attempt(&mut s), msg);
    ack(&mut s, &msg, 42, true);
    let mut remote = item("Renamed", "Desktop\n\nFirst", 42);
    remote["done"] = json!(true);
    call(&mut s, "pull", feed(Some(41), 42, json!([remote.clone()]))).unwrap();
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["notes"],
        "Desktop\n\nFirst\n\nSecond"
    );
    undo(&mut s, id).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["notes"],
        "Desktop\n\nFirst"
    );
}

#[test]
fn appended_note_waits_for_review_if_the_task_was_deleted_or_also_rewritten() {
    let mut s = paired(json!([item("A", "Original", 40)]));
    edit(&mut s, "append_note", json!({"id":TASK,"text":"Phone"}));
    let mut removed = feed(Some(40), 41, json!([]));
    removed["removed"]["items"] = json!([TASK]);
    call(&mut s, "pull", removed).unwrap();
    let status = get(&mut s, "status");
    let conflict = &status["conflicts"][0];
    assert_eq!(conflict["phone"]["items"][0]["notes"], "Original\n\nPhone");
    call(
        &mut s,
        "resolve",
        json!({"id":conflict["id"],"review_seq":status["generation"],"choice":"copy"}),
    )
    .unwrap();
    let copy = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(copy["notes"], "Original\n\nPhone");
    assert_ne!(copy["id"], TASK);

    // Replacing the text is still a decision for the owner.
    let mut s = paired(json!([item("A", "Original", 40)]));
    let rev = s["working"]["items"][0]["revision"].clone();
    call(
        &mut s,
        "edit",
        batch(json!([
            step(
                "update_task",
                json!({"id":TASK,"expected_revision":rev,"notes":"Rewritten"})
            ),
            step("append_note", json!({"id":TASK,"text":"Phone"}))
        ])),
    )
    .unwrap();
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([item("A", "Desktop", 41)])),
    )
    .unwrap();
    assert_eq!(
        get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
        1
    );
    assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Desktop");
}

const LINK: &str = "https://example.test/read?a=1#top";

fn linked(url: &str, notes: &str, revision: i64) -> Value {
    let mut row = item("A", notes, revision);
    row["url"] = json!(url);
    row
}

/// Add a note chosen by its link, then receive the desktop copy of the task.
fn append_by_link(remote: Value) -> Value {
    let mut s = paired(json!([linked(LINK, "Original", 40)]));
    edit(
        &mut s,
        "append_note",
        json!({"id":TASK,"text":"Phone","expected_url":LINK}),
    );
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["notes"],
        "Original\n\nPhone"
    );
    call(&mut s, "pull", feed(Some(40), 41, json!([remote]))).unwrap();
    s
}

fn resolve(s: &mut Value, mut choice: Value) -> Result<Value> {
    let status = get(s, "status");
    choice["id"] = status["conflicts"][0]["id"].clone();
    choice["review_seq"] = status["generation"].clone();
    call(s, "resolve", choice)
}

#[test]
fn note_chosen_by_link_joins_desktop_notes_while_the_address_is_the_same() {
    let mut s = append_by_link(linked("https://EXAMPLE.test/read?a=1#top", "Desktop", 41));
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["notes"],
        "Desktop\n\nPhone"
    );
    assert_eq!(
        attempt(&mut s)["body"]["steps"][0]["arguments"],
        json!({"id":TASK,"text":"Phone","expected_url":LINK})
    );
}

#[test]
fn note_chosen_by_link_waits_for_review_when_the_address_changes() {
    let other = "https://example.test/other";
    for (url, notes) in [(other, "Original"), (other, "Desktop"), ("", "Original")] {
        let mut s = append_by_link(linked(url, notes, 41));
        let status = get(&mut s, "status");
        let conflict = &status["conflicts"][0];
        assert!(conflict["reason"].as_str().unwrap().contains("link"));
        assert_eq!(conflict["fields"], json!([format!("{TASK}/notes")]));
        assert_eq!(conflict["phone"]["items"][0]["notes"], "Original\n\nPhone");
        let row = get(&mut s, "snapshot")["items"][0].clone();
        assert_eq!((&row["url"], &row["notes"]), (&json!(url), &json!(notes)));
        assert_eq!(get(&mut s, "attempt"), Value::Null);

        // Applying it anyway accepts the reviewed link, and only that one.
        resolve(&mut s, json!({"choice":"phone"})).unwrap();
        assert_eq!(
            get(&mut s, "snapshot")["items"][0]["notes"],
            format!("{notes}\n\nPhone")
        );
        assert_eq!(
            attempt(&mut s)["body"]["steps"][0]["arguments"],
            json!({"id":TASK,"text":"Phone","expected_url":url})
        );
    }

    let mut s = append_by_link(linked(other, "Desktop", 41));
    resolve(&mut s, json!({"choice":"edit","notes":"Combined"})).unwrap();
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["notes"], "Combined");
    assert_eq!(row["url"], other);

    let mut s = append_by_link(linked(other, "Desktop", 41));
    resolve(&mut s, json!({"choice":"server"})).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Desktop");
}

#[test]
fn a_reviewed_link_or_missing_link_still_guards_the_note_until_it_is_sent() {
    let other = "https://example.test/other";
    for (reviewed, next) in [
        ("", other),
        ("", LINK),
        (other, "https://example.test/third"),
        (other, ""),
    ] {
        for sent in [false, true] {
            let mut s = append_by_link(linked(reviewed, "Desktop", 41));
            resolve(&mut s, json!({"choice":"phone"})).unwrap();
            if sent {
                // The next change reached the server before this attempt did.
                let msg = attempt(&mut s);
                call(
                    &mut s,
                    "receipt",
                    json!({"operation_id":msg["operation_id"],"error":Error::new("stale_head","Retry")}),
                )
                .unwrap();
            }
            let remote = linked(next, "Another page", 42);
            call(&mut s, "pull", feed(Some(41), 42, json!([remote]))).unwrap();
            let context = format!("{reviewed:?} to {next:?}, sent: {sent}");
            let status = get(&mut s, "status");
            assert_eq!(
                status["conflicts"].as_array().unwrap().len(),
                1,
                "{context}"
            );
            assert_eq!(status["conflicts"][0]["server"]["items"][0]["url"], next);
            assert_eq!(
                get(&mut s, "snapshot")["items"][0]["notes"],
                "Another page",
                "{context}"
            );
            assert_eq!(get(&mut s, "attempt"), Value::Null, "{context}");
            // A second review accepts the new state in the same way.
            resolve(&mut s, json!({"choice":"phone"})).unwrap();
            assert_eq!(
                attempt(&mut s)["body"]["steps"][0]["arguments"],
                json!({"id":TASK,"text":"Phone","expected_url":next}),
                "{context}"
            );
        }

        // Notes edited after the review still merge while the link holds.
        let mut s = append_by_link(linked(reviewed, "Desktop", 41));
        resolve(&mut s, json!({"choice":"phone"})).unwrap();
        let remote = linked(reviewed, "Desktop again", 42);
        call(&mut s, "pull", feed(Some(41), 42, json!([remote]))).unwrap();
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        assert_eq!(
            get(&mut s, "snapshot")["items"][0]["notes"],
            "Desktop again\n\nPhone"
        );
    }
}

#[test]
fn plain_append_ignores_a_link_change_and_a_later_phone_link_edit_keeps_the_note() {
    let mut s = paired(json!([linked(LINK, "Original", 40)]));
    edit(&mut s, "append_note", json!({"id":TASK,"text":"Phone"}));
    let other = linked("https://example.test/other", "Desktop", 41);
    call(&mut s, "pull", feed(Some(40), 41, json!([other]))).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["notes"],
        "Desktop\n\nPhone"
    );

    // Changing the link on this phone after adding the note is not a conflict.
    let mut s = paired(json!([linked(LINK, "Original", 40)]));
    let append = json!({"id":TASK,"text":"Phone","expected_url":LINK});
    edit(&mut s, "append_note", append);
    let rev = s["working"]["items"][0]["revision"].clone();
    edit(
        &mut s,
        "update_task",
        json!({"id":TASK,"expected_revision":rev,"url":"https://example.test/new"}),
    );
    let remote = linked(LINK, "Desktop", 41);
    call(&mut s, "pull", feed(Some(40), 41, json!([remote]))).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["notes"], "Desktop\n\nPhone");
    assert_eq!(row["url"], "https://example.test/new");
    assert_eq!(attempt(&mut s)["body"]["steps"][0]["name"], "append_note");
}

#[test]
fn later_rewrite_of_an_appended_note_is_reviewed_after_a_desktop_edit() {
    let mut s = paired(json!([item("A", "Original", 40)]));
    edit(&mut s, "append_note", json!({"id":TASK,"text":"Phone"}));
    update(&mut s, "A", "Original\n\nPhone, corrected");
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([item("A", "Desktop", 41)])),
    )
    .unwrap();
    let status = get(&mut s, "status");
    assert_eq!(
        status["conflicts"][0]["phone"]["items"][0]["notes"],
        "Original\n\nPhone, corrected"
    );
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["notes"],
        "Desktop\n\nPhone"
    );
    assert_eq!(attempt(&mut s)["body"]["steps"][0]["name"], "append_note");
}

#[test]
fn undo_unsent_preserves_desktop_notes() {
    let mut s = paired(json!([item("A", "", 40)]));
    let id = update(&mut s, "Phone", "");
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([item("A", "Desktop", 41)])),
    )
    .unwrap();
    undo(&mut s, id).unwrap();
    let row = &get(&mut s, "snapshot")["items"][0];
    assert_eq!(row["notes"], "Desktop");
    assert_eq!(row["title"], "A");
    assert_eq!(get(&mut s, "status")["pending"], 0);
}

#[test]
fn undo_while_in_flight_handles_acceptance_and_rejection() {
    for accepted in [false, true] {
        let mut s = paired(json!([item("A", "", 40)]));
        let id = update(&mut s, "Phone", "");
        let msg = attempt(&mut s);
        undo(&mut s, id).unwrap();
        assert_eq!(get(&mut s, "snapshot")["items"][0]["title"], "A");
        if accepted {
            ack(&mut s, &msg, 41, true);
            call(
                &mut s,
                "pull",
                feed(Some(40), 41, json!([item("Phone", "", 41)])),
            )
            .unwrap();
            assert_eq!(get(&mut s, "snapshot")["items"][0]["title"], "A");
            let undo = attempt(&mut s);
            assert_eq!(undo["action"], "undo");
            assert_eq!(undo["body"]["undo_id"], msg["operation_id"]);
        } else {
            call(
                &mut s,
                "receipt",
                json!({"operation_id":msg["operation_id"],"error":conflict("Rejected")}),
            )
            .unwrap();
            assert_eq!(get(&mut s, "status")["pending"], 0);
            assert!(get(&mut s, "attempt").is_null());
        }
    }
}

#[test]
fn two_placements_merge_but_two_moves_of_same_session_require_review() {
    for same in [false, true] {
        let mut base = item("A", "", 40);
        base["plans"] = json!([
            {"id":PLAN,"day":"2027-01-01","start":600,"minutes":30,"revision":40},
            {"id":OTHER,"day":"2027-01-02","start":600,"minutes":30,"revision":40}
        ]);
        let mut s = paired(json!([base]));
        edit(
            &mut s,
            "reschedule_session",
            json!({"id":PLAN,"expected_revision":40,"day":"2027-01-01","start":"11:00"}),
        );
        let index = if same { 0 } else { 1 };
        base["revision"] = json!(41);
        base["plans"][index]["revision"] = json!(41);
        base["plans"][index]["start"] = json!(720);
        call(&mut s, "pull", feed(Some(40), 41, json!([base]))).unwrap();
        if same {
            assert_eq!(
                get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
                1
            );
            assert!(get(&mut s, "attempt").is_null());
        } else {
            assert_eq!(
                get(&mut s, "snapshot")["items"][0]["plans"][0]["start"],
                660
            );
            assert_eq!(
                attempt(&mut s)["body"]["steps"][0]["arguments"]["expected_revision"],
                40
            );
        }
    }
}

#[test]
fn matching_new_tags_rebind_by_normalized_name_without_touching_user_text() {
    let mut s = paired(json!([]));
    let save = batch(json!([
        step("create_tag", json!({"id":PLAN,"name":"Straße"})),
        step(
            "create_task",
            json!({"id":TASK,"list_id":LIST,"title":"A","tags":[PLAN],"notes":PLAN})
        ),
    ]));
    call(&mut s, "edit", save).unwrap();
    let mut incoming = feed(Some(40), 41, json!([]));
    incoming["tags"] = json!([{"id":OTHER,"name":"STRASSE","revision":41}]);
    call(&mut s, "pull", incoming).unwrap();
    let sent = attempt(&mut s);
    assert_eq!(sent["body"]["steps"].as_array().unwrap().len(), 1);
    assert_eq!(
        sent["body"]["steps"][0]["arguments"]["tags"],
        json!([OTHER])
    );
    assert_eq!(sent["body"]["steps"][0]["arguments"]["notes"], PLAN);
}

#[test]
fn simultaneous_day_capture_relinks_later_schedule_to_the_existing_id() {
    let mut base = item("A", "", 40);
    let mut s = paired(json!([base]));
    edit(
        &mut s,
        "add_to_day_list",
        json!({"task_id":TASK,"id":PLAN,"day":"2027-01-14"}),
    );
    edit(
        &mut s,
        "schedule_day_entry",
        json!({"id":PLAN,"expected_revision":41,"day":"2027-01-14","start":"11:00","minutes":45}),
    );
    // A is last as requested, but another task reached the date first.
    let mut first = item("First", "", 41);
    first["id"] = json!(Uuid::new_v4());
    first["plans"] =
        json!([{"id":Uuid::new_v4(),"revision":41,"day":"2027-01-14","order":1024,"minutes":60}]);
    base["revision"] = json!(42);
    base["plans"] = json!([{"id":OTHER,"revision":42,"day":"2027-01-14","start":null,"order":2048,"minutes":60}]);
    call(&mut s, "pull", feed(Some(40), 42, json!([first, base]))).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(get(&mut s, "status")["pending"], 1);
    let mut reordered = s.clone();
    base["revision"] = json!(43);
    base["plans"][0]["revision"] = json!(43);
    base["plans"][0]["order"] = json!(0);
    call(&mut reordered, "pull", feed(Some(42), 43, json!([base]))).unwrap();
    assert!(get(&mut reordered, "attempt").is_null());
    assert_eq!(
        get(&mut reordered, "status")["conflicts"][0]["code"],
        "conflict"
    );
    let action = attempt(&mut s);
    assert_eq!(action["body"]["steps"][0]["arguments"]["id"], OTHER);
    assert_eq!(
        action["body"]["steps"][0]["arguments"]["expected_revision"],
        42
    );
    assert_eq!(action["body"]["steps"][0]["name"], "schedule_day_entry");
}

#[test]
fn remote_removal_never_resurrects_a_task_copy_uses_new_ids() {
    let mut s = paired(json!([item("A", "", 40)]));
    let id = update(&mut s, "Phone", "");
    let mut incoming = feed(Some(40), 41, json!([]));
    incoming["removed"]["items"] = json!([TASK]);
    call(&mut s, "pull", incoming).unwrap();
    assert_eq!(get(&mut s, "snapshot")["items"], json!([]));
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"][0]["id"], id);
    call(
        &mut s,
        "resolve",
        json!({"choice":"copy","id":id,"review_seq":status["generation"],"list_id":LIST}),
    )
    .unwrap();
    let msg = attempt(&mut s);
    assert_eq!(msg["action"], "import");
    assert_eq!(msg["body"]["items"][0]["title"], "Phone");
    assert_ne!(msg["body"]["items"][0]["id"], TASK);
}

#[test]
fn missing_list_keeps_new_phone_item_visible_until_destination_confirmed() {
    let mut s = paired(json!([]));
    let id = edit(
        &mut s,
        "create_task",
        json!({"id":TASK,"list_id":LIST,"title":"Lost list"}),
    );
    let mut incoming = feed(Some(40), 41, json!([]));
    incoming["removed"]["lists"] = json!([LIST]);
    incoming["lists"] = json!([{"id":OTHER,"name":"Replacement","revision":41,"order":0}]);
    incoming["views"] = json!([server_view("Waiting for review")]);
    call(&mut s, "pull", incoming).unwrap();
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["items"][0]["id"], TASK);
    assert_eq!(snapshot["lists"][1]["name"], "Waiting for review");
    let change = json!({"choice":"edit","review_seq":snapshot["seq"],"id":id,"list_id":OTHER});
    call(&mut s, "resolve", change).unwrap();
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["lists"].as_array().unwrap().len(), 1);
    assert_eq!(
        attempt(&mut s)["body"]["steps"][0]["arguments"]["list_id"],
        OTHER
    );
}

#[test]
fn import_requires_exact_preview_and_retains_edits_through_restart() {
    let mut s = Value::Null;
    call(&mut s, "init", json!({"zone":"UTC"})).unwrap();
    let list = s["working"]["lists"][0]["id"].clone();
    let remote = feed(None, 40, json!([]));
    let mut arg = json!({"remote":remote});
    let first = call(&mut s, "preview", arg.clone()).unwrap();
    edit(
        &mut s,
        "create_task",
        json!({"id":TASK,"list_id":list,"title":"From phone"}),
    );
    arg["stamp"] = first["stamp"].clone();
    arg["choices"] = json!({list.as_str().unwrap():{"target":LIST}});
    assert_eq!(
        call(&mut s, "import", arg.clone()).unwrap_err().code,
        "conflict"
    );
    arg["stamp"] = call(&mut s, "preview", arg.clone()).unwrap()["stamp"].clone();
    call(&mut s, "import", arg).unwrap();
    let msg = attempt(&mut s);
    assert_eq!(msg["action"], "import");
    assert_eq!(msg["body"]["items"][0]["list"], LIST);
    update(&mut s, "After join", "");
    ack(&mut s, &msg, 41, false);
    let mut imported = msg["body"]["items"][0].clone();
    imported["revision"] = json!(41);
    call(&mut s, "pull", feed(Some(40), 41, json!([imported]))).unwrap();
    let edit = attempt(&mut s);
    assert_eq!(
        edit["body"]["steps"][0]["arguments"]["expected_revision"],
        41
    );
    assert_eq!(edit["body"]["steps"][0]["arguments"]["title"], "After join");
}

#[test]
fn invalid_feeds_and_late_receipts_cannot_replace_the_last_complete_generation() {
    let mut s = paired(json!([item("A", "", 40)]));
    for (key, value) in [
        ("device_id", json!(OTHER)),
        ("epoch", json!(OTHER)),
        ("after", json!(39)),
        ("complete", json!(false)),
        ("format", json!(8)),
        ("seq", json!(39)),
    ] {
        let mut feed = feed(Some(40), 41, json!([]));
        feed[key] = value;
        assert!(call(&mut s, "pull", feed).is_err());
        assert_eq!(get(&mut s, "status")["after"], 40);
    }
    update(&mut s, "Test", "");
    let old = attempt(&mut s);
    call(
        &mut s,
        "receipt",
        json!({"operation_id":old["operation_id"],"error":Error::new("stale_head","Retry")}),
    )
    .unwrap();
    call(&mut s, "pull", feed(Some(40), 41, json!([]))).unwrap();
    let new = attempt(&mut s);
    assert_ne!(old["operation_id"], new["operation_id"]);
    assert!(
        call(
            &mut s,
            "receipt",
            json!({"operation_id":old["operation_id"],"receipt":{"seq":41,"undoable":true}})
        )
        .is_err()
    );
    assert_eq!(attempt(&mut s), new);
    get(&mut s, "detach");
    let status = get(&mut s, "status");
    assert_eq!(status["mode"], "local");
    assert_eq!(status["in_flight"], false);
    assert!(get(&mut s, "attempt").is_null());
    assert_eq!(get(&mut s, "snapshot")["items"][0]["title"], "Test");
    assert_eq!(s["recovery"]["items"][0]["title"], "A");
}

#[test]
fn address_check_includes_receipts_without_advancing_the_pull_cursor() {
    let mut state = paired(json!([item("A", "", 40)]));
    update(&mut state, "B", "");
    let message = attempt(&mut state);
    assert_eq!(get(&mut state, "status")["confirmed"], 40);
    ack(&mut state, &message, 41, true);
    let status = get(&mut state, "status");
    assert_eq!(status["after"], 40);
    assert_eq!(status["confirmed"], 41);
    assert_eq!(status["awaiting_pull"], true);
}

#[test]
fn changed_deadline_needs_a_fresh_decision_before_sync() {
    let mut base = item("A", "", 40);
    let mut s = paired(json!([base]));
    let id = edit(
        &mut s,
        "schedule_session",
        json!({"task_id":TASK,"id":PLAN,"day":"2027-02-10","start":"10:00"}),
    );
    base["due"] = json!("2027-02-09");
    base["revision"] = json!(41);
    call(&mut s, "pull", feed(Some(40), 41, json!([base]))).unwrap();
    let status = get(&mut s, "status");
    let mut request = json!({"choice":"phone","review_seq":status["generation"],"id":id});
    let warning = call(&mut s, "resolve", request.clone()).unwrap_err();
    assert_eq!(warning.code, "deadline_warning");
    request["confirm_past_due"] = json!([warning.details.unwrap()["confirm_past_due"]]);
    call(&mut s, "resolve", request).unwrap();
    let msg = attempt(&mut s);
    assert_eq!(
        msg["body"]["steps"][0]["arguments"]["confirm_past_due"]["revision"],
        41
    );
}

#[test]
fn only_alarm_actions_see_overrides_and_a_dismissal_supersedes_a_snooze() {
    let mut base = item("A", "", 40);
    let instant = DateTime::from_timestamp_millis(NOW).unwrap() + Duration::days(1);
    base["due"] = json!(instant.date_naive());
    base["due_alert"] = json!("on");
    let mut s = paired(json!([base]));
    let alarm = &get(&mut s, "alarms")["alarms"][0];
    let when = alarm["at"].as_i64().unwrap() + 600000;
    call(
        &mut s,
        "edit",
        json!({"operation_id":Uuid::new_v4(),"action":"snooze_reminder",
        "body":{"id":alarm["id"],"expected_revision":40,"until":when}}),
    )
    .unwrap();
    assert_eq!(get(&mut s, "alarms")["alarms"][0]["at"], when);
    assert!(get(&mut s, "snapshot")["settings"].get(OVERRIDES).is_none());
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] =
        json!({alarm["id"].as_str().unwrap():{"at":null,"revision":41}});
    call(&mut s, "pull", remote).unwrap();
    assert_eq!(get(&mut s, "alarms")["alarms"], json!([]));
    assert_eq!(get(&mut s, "status")["pending"], 0);
}

#[test]
fn merge_applies_notes_and_destination_when_editing_a_move() {
    let mut full = feed(None, 40, json!([item("A", "", 40)]));
    for (id, name) in [(PLAN, "Work"), (OTHER, "Chores")] {
        full["lists"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":id,"name":name,"revision":1}));
    }
    let mut s = Value::Null;
    call(&mut s, "pull", full).unwrap();
    let id = edit(
        &mut s,
        "move_task_to_list",
        json!({"id":TASK,"expected_revision":40,"list_id":PLAN}),
    );
    let mut remote = item("A", "Desktop", 41);
    remote["list"] = json!(OTHER);
    call(&mut s, "pull", feed(Some(40), 41, json!([remote]))).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"][0]["action"], "batch");
    call(
        &mut s,
        "resolve",
        json!({"id":id,"choice":"edit","review_seq":status["generation"],
        "list_id":LIST,"notes":"Combined"}),
    )
    .unwrap();
    let msg = attempt(&mut s);
    assert_eq!(msg["body"]["steps"][0]["arguments"]["list_id"], LIST);
    assert_eq!(msg["body"]["steps"][1]["arguments"]["notes"], "Combined");
    assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Combined");
}

#[test]
fn deadline_confirmation_on_combined_edit_finds_warning_after_a_non_warning_conflict() {
    let mut s = paired(json!([item("A", "", 40)]));
    let save = batch(json!([
        step(
            "set_starred",
            json!({"id":TASK,"expected_revision":40,"starred":true})
        ),
        step(
            "schedule_session",
            json!({"task_id":TASK,"id":PLAN,"day":"2027-02-10","start":"10:00"})
        )
    ]));
    call(&mut s, "edit", save.clone()).unwrap();
    let mut remote = item("A", "Desktop", 41);
    remote["due"] = json!("2027-02-09");
    let mut delta = feed(Some(40), 41, json!([remote]));
    delta["settings"]["zone"] = json!("America/New_York");
    call(&mut s, "pull", delta).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"][0]["code"], "conflict");
    let mut request = json!({"id":save["operation_id"],"choice":"edit","review_seq":status["generation"],"notes":"Combined"});
    let warning = call(&mut s, "resolve", request.clone()).unwrap_err();
    assert_eq!(warning.code, "deadline_warning");
    request["confirm_past_due"] = json!([warning.details.unwrap()["confirm_past_due"]]);
    call(&mut s, "resolve", request).unwrap();
    let msg = attempt(&mut s);
    let steps = &msg["body"]["steps"];
    assert!(steps[0]["arguments"].get("confirm_past_due").is_none());
    assert_eq!(steps[1]["arguments"]["confirm_past_due"]["revision"], 41);
    assert_eq!(steps[2]["arguments"]["notes"], "Combined");
    assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Combined");
}

fn staged_import() -> Value {
    let mut s = Value::Null;
    call(&mut s, "init", json!({"zone":"UTC"})).unwrap();
    let list = s["working"]["lists"][0]["id"].clone();
    edit(
        &mut s,
        "create_task",
        json!({"id":TASK,"list_id":list,"title":"Phone"}),
    );
    let mut arg = json!({"remote":feed(None,40,json!([]))});
    arg["stamp"] = call(&mut s, "preview", arg.clone()).unwrap()["stamp"].clone();
    arg["choices"] = json!({list.as_str().unwrap():{"target":LIST}});
    call(&mut s, "import", arg).unwrap();
    s
}

#[test]
fn stale_import_rechecks_mapped_destinations_and_timing_before_upload() {
    for change in ["list", "zone", "defaults", "unrelated"] {
        let mut s = staged_import();
        let first = attempt(&mut s);
        call(
            &mut s,
            "receipt",
            json!({"operation_id":first["operation_id"],"error":Error::new("stale_head","Retry")}),
        )
        .unwrap();
        let mut delta = feed(Some(40), 41, json!([]));
        match change {
            "list" => delta["lists"] = json!([{"id":LIST,"name":"Renamed","revision":41}]),
            "zone" => delta["settings"]["zone"] = json!("America/New_York"),
            "defaults" => delta["settings"]["defaults"] = json!("15,0"),
            _ => delta["tags"] = json!([{"id":OTHER,"name":"Unrelated","revision":41}]),
        }
        call(&mut s, "pull", delta).unwrap();
        if change != "unrelated" {
            assert!(get(&mut s, "attempt").is_null());
            let status = get(&mut s, "status");
            let problem = &status["conflicts"][0];
            assert_eq!(problem["action"], "import");
            assert_eq!(problem["original"]["lists"][0]["name"], "Inbox");
            if change == "list" {
                assert_eq!(problem["server"]["lists"][0]["name"], "Renamed");
            }
            call(
                &mut s,
                "resolve",
                json!({"id":problem["id"],"choice":"phone","review_seq":problem["review_seq"]}),
            )
            .unwrap();
        }
        let sent = attempt(&mut s);
        assert_eq!(sent["after"], 41);
        assert_eq!(sent["action"], "import");
        assert_eq!(sent["body"]["lists"], json!([]));
        assert_eq!(sent["body"]["items"][0]["list"], LIST);
    }
}

#[test]
fn detach_keeps_conflicts_and_blocked_edits_without_transmission() {
    let mut s = paired(json!([item("A", "", 40)]));
    update(&mut s, "A", "Phone");
    update(&mut s, "A", "Later");
    call(
        &mut s,
        "pull",
        feed(Some(40), 41, json!([item("A", "Desktop", 41)])),
    )
    .unwrap();
    get(&mut s, "detach");
    let status = get(&mut s, "status");
    assert_eq!(status["mode"], "local");
    assert_eq!(
        status["conflicts"][0]["phone"]["items"][0]["notes"],
        "Phone"
    );
    assert_eq!(
        status["conflicts"][1]["phone"]["items"][0]["notes"],
        "Later"
    );
    assert_eq!(s["recovery"]["items"][0]["notes"], "Desktop");
    assert!(get(&mut s, "attempt").is_null());
}

#[test]
fn explicit_phone_choice_for_a_duplicate_day_applies_order_and_clock_to_server_entry() {
    let mut base = item("A", "", 40);
    let mut s = paired(json!([base]));
    let save = batch(json!([
        step(
            "add_to_day_list",
            json!({"task_id":TASK,"id":PLAN,"day":"2027-01-14","at_top":true})
        ),
        step(
            "set_reminder",
            json!({"id":PLAN,"expected_revision":0,"source":"plan","clock":"09:00"})
        )
    ]));
    call(&mut s, "edit", save.clone()).unwrap();
    base["revision"] = json!(41);
    base["plans"] = json!([{"id":OTHER,"revision":41,"day":"2027-01-14","order":2048,"minutes":60,"alert":"11:00"}]);
    let mut first = item("Other", "", 41);
    first["id"] = json!(Uuid::new_v4());
    let neighbor = Uuid::new_v4();
    first["plans"] =
        json!([{"id":neighbor,"revision":41,"day":"2027-01-14","order":1024,"minutes":60}]);
    call(&mut s, "pull", feed(Some(40), 41, json!([first, base]))).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"][0]["id"], save["operation_id"]);
    call(
        &mut s,
        "resolve",
        json!({"id":save["operation_id"],"review_seq":status["generation"],"choice":"phone"}),
    )
    .unwrap();
    let msg = attempt(&mut s);
    let steps = &msg["body"]["steps"];
    assert_eq!(steps[0]["name"], "set_reminder");
    assert_eq!(steps[0]["arguments"]["id"], OTHER);
    assert_eq!(steps[0]["arguments"]["clock"], "09:00");
    assert_eq!(steps[1]["name"], "reorder_day_entry");
    assert_eq!(steps[1]["arguments"]["before"], json!(neighbor));
}

#[test]
fn copy_import_recreates_a_removed_mapping_and_rebinds_its_dependents() {
    let mut s = staged_import();
    update(&mut s, "After import", "");
    let mut delta = feed(Some(40), 41, json!([]));
    delta["removed"]["lists"] = json!([LIST]);
    delta["lists"] = json!([{"id":OTHER,"name":"Inbox","revision":41}]);
    call(&mut s, "pull", delta).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["blocked"], 1);
    let group = get(&mut s, "snapshot")["lists"][1]["id"].clone();
    let invalid = batch(json!([step(
        "create_task",
        json!({"id":PLAN,"list_id":group,"title":"X"})
    )]));
    assert!(call(&mut s, "edit", invalid).is_err());
    let conflict = &status["conflicts"][0];
    call(
        &mut s,
        "resolve",
        json!({"id":conflict["id"],"review_seq":status["generation"],"choice":"copy"}),
    )
    .unwrap();
    let sent = attempt(&mut s);
    let copied = &sent["body"]["lists"][0];
    assert_eq!(copied["name"], "Inbox (phone)");
    assert_ne!(copied["id"], LIST);
    assert_eq!(sent["body"]["items"][0]["list"], copied["id"]);
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["items"][0]["title"], "After import");
    assert_eq!(snapshot["items"][0]["id"], sent["body"]["items"][0]["id"]);
}

#[test]
fn prepare_failure_is_durable_and_independent_edits_still_upload() {
    for with_independent in [false, true] {
        let mut s = paired(json!([item("A", "Original", 40)]));
        let id = update(&mut s, "A", "Phone");
        update(&mut s, "A", "Later");
        if with_independent {
            edit(
                &mut s,
                "set_starred",
                json!({"id":TASK,"expected_revision":42,"starred":true}),
            );
        }
        // A stored projection was valid at edit time, but rechecking its
        // command against the confirmed row no longer succeeds.
        s["base"]["items"][0]["notes"] = json!("Desktop");
        let result = get(&mut s, "attempt");
        if with_independent {
            let sent: Value = serde_json::from_str(result.as_str().unwrap()).unwrap();
            assert_eq!(sent["body"]["steps"][0]["name"], "set_starred");
        } else {
            assert!(result.is_null());
        }
        let status = get(&mut s, "status");
        assert_eq!(status["blocked"], 1);
        assert_eq!(status["conflicts"][0]["id"], id);
        assert_eq!(
            status["conflicts"][0]["phone"]["items"][0]["notes"],
            "Phone"
        );
        assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Desktop");
        assert_eq!(get(&mut s, "attempt"), result);
    }
}

#[test]
fn desktop_pause_silences_alerts_without_blocking_a_new_session() {
    let mut s = paired(json!([item("A", "", 40)]));
    edit(
        &mut s,
        "schedule_session",
        json!({"id":PLAN,"task_id":TASK,"day":"2027-01-01","start":"11:00"}),
    );
    let mut change = feed(Some(40), 41, json!([]));
    change["settings"]["enabled"] = json!(false);
    call(&mut s, "pull", change).unwrap();
    assert_eq!(get(&mut s, "alarms")["enabled"], false);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(
        attempt(&mut s)["body"]["steps"][0]["name"],
        "schedule_session"
    );
}

#[test]
fn deleting_a_record_ignores_order_only_rebalances_but_checks_content() {
    for changed in [false, true] {
        let mut base = item("A", "", 40);
        base["plans"] =
            json!([{"id":PLAN,"revision":40,"day":"2027-01-14","order":1,"minutes":60}]);
        let mut s = paired(json!([base]));
        edit(
            &mut s,
            "delete_task",
            json!({"id":TASK,"expected_revision":40}),
        );
        base["order"] = json!(1024);
        base["revision"] = json!(41);
        base["plans"][0]["order"] = json!(1024);
        base["plans"][0]["revision"] = json!(41);
        if changed {
            base["plans"][0]["alert"] = json!("11:00");
        }
        call(&mut s, "pull", feed(Some(40), 41, json!([base]))).unwrap();
        if changed {
            assert!(get(&mut s, "attempt").is_null());
            assert_eq!(get(&mut s, "status")["conflicts"][0]["code"], "conflict");
        } else {
            assert_eq!(get(&mut s, "snapshot")["items"], json!([]));
            assert_eq!(
                attempt(&mut s)["body"]["steps"][0]["arguments"]["expected_revision"],
                41
            );
        }
    }
}

#[test]
fn serialization_error_retains_identical_attempt_across_restart() {
    let mut s = paired(json!([item("A", "", 40)]));
    update(&mut s, "A", "Phone");
    let bytes = get(&mut s, "attempt");
    let msg: Value = serde_json::from_str(bytes.as_str().unwrap()).unwrap();
    let failure = json!({"operation_id":msg["operation_id"],"error":Error::new("serialization_error","No response")});
    assert_eq!(
        call(&mut s, "receipt", failure).unwrap_err().code,
        "serialization_error"
    );
    assert_eq!(get(&mut s, "status")["in_flight"], true);
    assert_eq!(get(&mut s, "attempt"), bytes);
}

#[test]
fn format_upgrade_requires_a_complete_compatible_refresh_and_keeps_pending_work() {
    let mut s = paired(json!([item("A", "", 40)]));
    update(&mut s, "A", "Phone");
    let mut new = feed(None, 41, json!([item("Desktop", "", 41)]));
    new["format"] = json!(10);
    let mut delta = feed(Some(40), 41, json!([]));
    delta["format"] = json!(10);
    assert!(call(&mut s, "pull", delta).is_err());
    for (version, target) in [(1, "server"), (SYNC_PROTOCOL + 1, "phone")] {
        let mut bad = new.clone();
        bad["protocol"] = json!(version);
        let problem = call(&mut s, "pull", bad).unwrap_err();
        assert_eq!(problem.code, "wrong_format");
        assert!(problem.message.contains(target));
        assert_eq!(get(&mut s, "status")["protocol"], SYNC_PROTOCOL);
        assert_eq!(get(&mut s, "status")["pending"], 1);
    }
    for path in ["unknown", "item", "removed", "setting", "layout"] {
        let mut bad = new.clone();
        match path {
            "unknown" => bad["new_index"] = json!([]),
            "item" => bad["items"][0]["new_field"] = json!("unrecognized"),
            "removed" => bad["removed"]["new_index"] = json!([]),
            "setting" => bad["settings"]["new_rule"] = json!(false),
            _ => bad["settings"]["phone"] = json!({"order":["new_field"],"pinned":[]}),
        }
        assert_eq!(
            call(&mut s, "pull", bad).unwrap_err().code,
            "wrong_format",
            "{path}"
        );
        assert_eq!(get(&mut s, "status")["format"], 9);
        assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Phone");
    }
    call(&mut s, "pull", new).unwrap();
    assert_eq!(get(&mut s, "status")["format"], 10);
    let mut delta = feed(Some(41), 42, json!([]));
    delta["format"] = json!(10);
    call(&mut s, "pull", delta).unwrap();
    let sent = attempt(&mut s);
    assert_eq!(sent["format"], 10);
    assert_eq!(sent["after"], 42);
    assert_eq!(sent["body"]["steps"][0]["arguments"]["notes"], "Phone");
    assert_eq!(get(&mut s, "snapshot")["items"][0]["title"], "Desktop");
}

#[test]
fn recovery_preview_distinguishes_server_only_edits_from_missing_records() {
    let mut missing = item("Lost task", "", 40);
    missing["id"] = json!(OTHER);
    missing["plans"] = json!([{"id":PLAN,"revision":40,"day":"2027-01-14","order":1,"minutes":60}]);
    let mut s = paired(json!([item("Unchanged phone", "", 40), missing]));
    get(&mut s, "detach");
    let mut remote = feed(None, 41, json!([item("Server update", "", 41)]));
    remote["device_id"] = json!(Uuid::new_v4());
    // No rollback: the server edit wins over an unchanged phone copy.
    let mut request = json!({"remote":remote});
    let preview = call(&mut s, "preview", request.clone()).unwrap();
    assert_eq!(preview["unchanged"], 1);
    assert_eq!(preview["differing"], json!([]));
    assert_eq!(
        preview["missing"],
        json!([{"id":OTHER,"title":"Lost task","kind":"task"}])
    );
    request["stamp"] = preview["stamp"].clone();
    request["restore"] = json!([OTHER]);
    call(&mut s, "import", request).unwrap();
    let sent = attempt(&mut s);
    assert_eq!(sent["action"], "import");
    let rows = sent["body"]["items"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["title"], "Lost task");
    assert_ne!(rows[0]["id"], OTHER);
    assert_ne!(rows[0]["plans"][0]["id"], PLAN);
}

fn server_view(name: &str) -> View {
    View {
        id: Uuid::new_v4(),
        name: name.into(),
        revision: 41,
        ..View::default()
    }
}

#[test]
fn pending_list_and_view_rebase_past_equal_names_of_the_other_type() {
    let mut s = paired(json!([]));
    let save = batch(json!([
        step("create_list", json!({"id":PLAN,"name":"Straße"})),
        step(
            "create_view",
            json!({"id":TASK,"name":"Work","lists":[PLAN]})
        )
    ]));
    call(&mut s, "edit", save).unwrap();
    let mut delta = feed(Some(40), 41, json!([]));
    delta["views"] = json!([server_view("STRASSE")]);
    delta["lists"] = json!([{"id":OTHER,"revision":41,"name":"WORK"}]);
    call(&mut s, "pull", delta).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let sent = attempt(&mut s);
    let steps = &sent["body"]["steps"];
    assert_eq!(steps[0]["arguments"]["name"], "Straße");
    assert_eq!(steps[1]["arguments"]["name"], "Work");
    assert_eq!(steps[1]["arguments"]["lists"], json!([PLAN]));
}

#[test]
fn conflict_review_and_copy_only_consider_matches_of_the_same_type() {
    for list_collision in [true, false] {
        let mut s = paired(json!([]));
        let save = batch(json!([
            step("create_list", json!({"id":PLAN,"name":"Straße"})),
            step(
                "create_view",
                json!({"id":TASK,"name":"Straße","lists":[PLAN]})
            )
        ]));
        call(&mut s, "edit", save).unwrap();
        // The other type already occupies the first copy suggestion.
        let (list, view) = if list_collision {
            ("STRASSE", "STRASSE (phone)")
        } else {
            ("STRASSE (phone)", "STRASSE")
        };
        let mut delta = feed(Some(40), 41, json!([]));
        delta["lists"] = json!([{"id":OTHER,"revision":41,"name":list}]);
        delta["views"] = json!([server_view(view)]);
        call(&mut s, "pull", delta).unwrap();
        assert!(get(&mut s, "attempt").is_null());
        let status = get(&mut s, "status");
        let conflict = &status["conflicts"][0];
        let (taken, free) = if list_collision {
            ("lists", "views")
        } else {
            ("views", "lists")
        };
        assert_eq!(conflict["code"], "conflict");
        assert_eq!(conflict["server"][taken][0]["name"], "STRASSE");
        assert_eq!(conflict["server"][free], json!([]));
        let mut request = json!({"id":conflict["id"],"review_seq":status["generation"],"choice":"copy","name":"FoCuS"});
        assert_eq!(
            call(&mut s, "resolve", request.clone()).unwrap_err().code,
            "conflict"
        );
        request.as_object_mut().unwrap().remove("name");
        call(&mut s, "resolve", request).unwrap();
        let sent = attempt(&mut s);
        let copy = &sent["body"];
        assert_eq!(copy[taken][0]["name"], "Straße (phone)");
        assert_eq!(copy[free][0]["name"], "Straße");
        assert_ne!(copy["lists"][0]["id"], PLAN);
        assert_eq!(copy["views"][0]["lists"][0], copy["lists"][0]["id"]);
    }
}

#[test]
fn overdue_batch_rechecks_all_deadline_confirmations_in_order_and_commits_once() {
    let today = "2027-01-01";
    let due = "2026-12-25";
    let mut moved = item("Move", "", 40);
    moved["due"] = json!(due);
    moved["plans"] =
        json!([{"id":PLAN,"revision":39,"day":"2026-12-28","minutes":60,"alert":"09:00"}]);
    let mut added = item("Add", "", 40);
    added["id"] = json!(OTHER);
    added["due"] = json!(due);
    let mut s = paired(json!([moved, added]));
    let approval = |id| json!({"task_id":id,"revision":40,"due":due,"day":today});
    let mut save = batch(json!([
        step(
            "move_day_entry",
            json!({"id":PLAN,"expected_revision":39,"day":today,"confirm_past_due":approval(TASK)})
        ),
        step(
            "add_to_day_list",
            json!({"id":Uuid::new_v4(),"task_id":OTHER,"day":today,"confirm_past_due":approval(OTHER)})
        )
    ]));
    save["body"]["guard"] = json!([{"id":TASK,"revision":40},{"id":OTHER,"revision":40}]);
    let mut original = s["working"].clone();
    let result = call(&mut s, "edit", save.clone()).unwrap();
    assert_eq!(result["undoable"], true);
    let mut undone = s.clone();
    let restored = undo(&mut undone, save["operation_id"].clone()).unwrap();
    // Undo restores the content under a new local revision.
    original["items"][0]["revision"] = restored["seq"].clone();
    original["items"][1]["revision"] = restored["seq"].clone();
    original["items"][0]["plans"][0]["revision"] = restored["seq"].clone();
    assert_eq!(undone["working"], original);
    assert_eq!(undone["queue"], json!([]));

    // A metadata-only edit outside the review does not invalidate either choice.
    let mut rebased = s.clone();
    let mut remote = moved.clone();
    remote["revision"] = json!(41);
    remote["notes"] = json!("Note from desktop");
    call(&mut rebased, "pull", feed(Some(40), 41, json!([remote]))).unwrap();
    let sent = attempt(&mut rebased);
    assert_eq!(
        sent["body"]["steps"][0]["arguments"]["confirm_past_due"]["revision"],
        41
    );
    assert_eq!(rebased["working"]["items"][0]["notes"], "Note from desktop");

    // Both original decisions are stale after a rename and a deadline change.
    moved["revision"] = json!(41);
    moved["title"] = json!("Moved on desktop");
    added["revision"] = json!(41);
    added["due"] = json!("2026-12-30");
    call(&mut s, "pull", feed(Some(40), 41, json!([moved, added]))).unwrap();
    let status = get(&mut s, "status");
    let mut request =
        json!({"choice":"phone","review_seq":status["generation"],"id":save["operation_id"]});
    let before = s.clone();
    let mut warnings = Vec::new();
    for (step, task) in [TASK, OTHER].into_iter().enumerate() {
        let error = call(&mut s, "resolve", request.clone()).unwrap_err();
        assert_eq!(error.code, "deadline_warning");
        let details = error.details.unwrap();
        assert_eq!(details["step"], step);
        assert_eq!(details["confirm_past_due"]["task_id"], task);
        assert_eq!(
            details["confirm_past_due"]["revision"],
            status["generation"]
        );
        warnings.push(details["confirm_past_due"].clone());
        request["confirm_past_due"] = json!(warnings);
        assert_eq!(s, before);
    }
    for bad in [
        warnings[0].clone(),
        json!([approval(TASK)]),
        json!([warnings[1], warnings[0]]),
        json!([warnings[0], warnings[0]]),
        json!([warnings[0], warnings[1], warnings[1]]),
    ] {
        let mut stale = request.clone();
        stale["confirm_past_due"] = bad;
        let error = call(&mut s, "resolve", stale).unwrap_err();
        assert!(matches!(error.code.as_str(), "conflict" | "invalid_input"));
        assert_eq!(s, before);
    }
    call(&mut s, "resolve", request).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 1);
    let rows = &s["working"]["items"];
    assert_eq!(rows[0]["plans"][0]["id"], PLAN);
    assert_eq!(rows[0]["plans"][0]["alert"], "09:00");
    assert_eq!(rows[0]["plans"][0]["day"], today);
    assert_eq!(rows[1]["plans"][0]["day"], today);
    let sent = attempt(&mut s);
    for (step, mut warning) in warnings.into_iter().enumerate() {
        // Only the outgoing command uses the confirmed server revision.
        warning["revision"] = json!(41);
        assert_eq!(
            sent["body"]["steps"][step]["arguments"]["confirm_past_due"],
            warning
        );
    }
}
mod review;
