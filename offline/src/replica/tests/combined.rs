//! A saved link, a checklist and a keep choice on the same task, edited on
//! both sides, removed elsewhere, imported and upgraded together.
use super::*;

const SKIM: &str = "00000000-0000-4000-8000-00000000001a";
const SUMMARIZE: &str = "00000000-0000-4000-8000-00000000001b";
const CAPTURED: &str = "2026-11-02T09:00:00Z";

fn saved() -> Value {
    let mut saved = item("Read", "Original", 40);
    saved["url"] = json!("https://example.test/read");
    saved["checklist"] = json!([
        {"id":SKIM,"title":"Skim","done":false,"order":1024,"revision":40},
        {"id":SUMMARIZE,"title":"Summarize","done":false,"order":2048,"revision":40}
    ]);
    saved
}

fn revisions(s: &Value) -> (Value, Value) {
    let task = &s["working"]["items"][0];
    (
        task["revision"].clone(),
        task["checklist"][0]["revision"].clone(),
    )
}

/// The three edits an owner can make from one shared link.
fn choices(s: &Value) -> [Value; 3] {
    let (task, first) = revisions(s);
    [
        step("append_note", json!({"id":TASK,"text":"Shared again"})),
        step(
            "set_keep_on_list",
            json!({"id":TASK,"expected_revision":task,"keep_on_list":true}),
        ),
        step(
            "complete_step",
            json!({"id":SKIM,"expected_revision":first}),
        ),
    ]
}

fn delta(s: &mut Value, seq: i64, items: Value) {
    let after = s["after"].as_i64();
    call(s, "pull", feed(after, seq, items)).unwrap();
}

#[test]
fn separate_edits_to_one_task_merge_and_each_sends_only_its_own_change() {
    let mut s = paired(json!([saved()]));
    let mut last = Value::Null;
    for n in 0..3 {
        let edit = batch(json!([choices(&s)[n]]));
        last = edit["operation_id"].clone();
        call(&mut s, "edit", edit).unwrap();
    }
    // The desktop changed the title, notes and the other step meanwhile.
    let mut desktop = saved();
    desktop["revision"] = json!(41);
    desktop["title"] = json!("Read soon");
    desktop["notes"] = json!("Desktop");
    desktop["created_at"] = json!(CAPTURED);
    desktop["checklist"][1]["title"] = json!("Write it up");
    desktop["checklist"][1]["revision"] = json!(41);
    delta(&mut s, 41, json!([desktop]));
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"], json!([]));
    assert_eq!(status["pending"], 3);
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["title"], "Read soon");
    assert_eq!(row["notes"], "Desktop\n\nShared again");
    assert_eq!(row["url"], "https://example.test/read");
    assert_eq!(row["keep_on_list"], true);
    assert_eq!(row["created_at"], CAPTURED);
    assert_eq!(row["checklist"][0]["done"], true);
    assert_eq!(row["checklist"][1]["title"], "Write it up");

    let first = attempt(&mut s);
    assert_eq!(
        attempt(&mut s),
        first,
        "a lost reply repeats the same bytes"
    );
    assert_eq!(first["body"]["steps"], json!([choices(&s)[0]]));
    ack(&mut s, &first, 42, true);
    desktop["revision"] = json!(42);
    desktop["notes"] = json!("Desktop\n\nShared again");
    delta(&mut s, 42, json!([desktop]));

    // Undo drops the unsent check and nothing else.
    undo(&mut s, last).unwrap();
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["notes"], "Desktop\n\nShared again");
    assert_eq!(row["checklist"][0]["done"], false);
    assert_eq!(row["keep_on_list"], true);
    assert_eq!(get(&mut s, "status")["pending"], 1);
    assert_eq!(
        attempt(&mut s)["body"]["steps"],
        json!([step(
            "set_keep_on_list",
            json!({"id":TASK,"expected_revision":42,"keep_on_list":true})
        )])
    );
}

#[test]
fn a_copy_of_a_task_removed_elsewhere_keeps_every_choice_under_new_identities() {
    let mut base = saved();
    base["created_at"] = json!(CAPTURED);
    let mut s = paired(json!([base]));
    let edit = batch(json!(choices(&s)));
    call(&mut s, "edit", edit).unwrap();
    let mut removed = feed(Some(40), 41, json!([]));
    removed["removed"]["items"] = json!([TASK]);
    call(&mut s, "pull", removed).unwrap();
    let status = get(&mut s, "status");
    let conflicts = status["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), 1);
    call(
        &mut s,
        "resolve",
        json!({"id":conflicts[0]["id"],"review_seq":status["generation"],"choice":"copy"}),
    )
    .unwrap();
    let sent = attempt(&mut s);
    assert_eq!(sent["action"], "import");
    let copy = &sent["body"]["items"][0];
    assert_ne!(copy["id"], TASK);
    assert_eq!(copy["notes"], "Original\n\nShared again");
    assert_eq!(copy["url"], "https://example.test/read");
    assert_eq!(copy["keep_on_list"], true);
    assert_eq!(copy["created_at"], CAPTURED);
    let steps = copy["checklist"].as_array().unwrap();
    assert_eq!(steps.len(), 2);
    assert_eq!(
        (&steps[0]["title"], &steps[0]["done"]),
        (&json!("Skim"), &json!(true))
    );
    assert!(
        steps
            .iter()
            .all(|s| s["id"] != SKIM && s["id"] != SUMMARIZE)
    );
}

#[test]
fn a_phone_only_checklist_joins_a_server_list_without_leaving_its_keep_choice() {
    let mut s = Value::Null;
    call(&mut s, "init", json!({"zone":"UTC"})).unwrap();
    let inbox = s["working"]["lists"][0]["id"].clone();
    edit(
        &mut s,
        "set_list_keep_on_list",
        json!({"id":inbox,"expected_revision":1,"keep_on_list":true}),
    );
    edit(
        &mut s,
        "create_task",
        json!({"id":TASK,"title":"Read","list_id":inbox,"created_at":CAPTURED,
            "checklist":[{"title":"Skim"},{"title":"Summarize"}]}),
    );
    let first = s["working"]["items"][0]["checklist"][0].clone();
    edit(
        &mut s,
        "complete_step",
        json!({"id":first["id"],"expected_revision":first["revision"]}),
    );
    let remote = feed(None, 40, json!([]));
    let preview = call(&mut s, "preview", json!({"remote":remote})).unwrap();
    let mut choices = json!({});
    choices[inbox.as_str().unwrap()] = json!({"target":LIST});
    call(
        &mut s,
        "import",
        json!({"remote":remote,"stamp":preview["stamp"],"choices":choices,"ignore":[],"restore":[]}),
    )
    .unwrap();
    let sent = attempt(&mut s);
    let row = &sent["body"]["items"][0];
    assert_eq!(row["list"], LIST);
    assert_eq!(row["keep_on_list"], true, "the server list is not kept");
    assert_eq!(row["created_at"], CAPTURED);
    let done: Vec<_> = row["checklist"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["done"].clone())
        .collect();
    assert_eq!(done, [true, false]);
}

/// Remove every field the previous app never stored.
fn before_upgrade(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            for key in [
                "checklist",
                "keep_on_list",
                "created_at",
                "overdue",
                "due_within_days",
                "no_upcoming",
                "untagged",
                "recurring",
            ] {
                fields.remove(key);
            }
            fields.values_mut().for_each(before_upgrade);
        }
        Value::Array(rows) => rows.iter_mut().for_each(before_upgrade),
        _ => {}
    }
}

#[test]
fn edits_waiting_before_the_upgrade_meet_the_new_fields_without_review() {
    let mut other = item("Old errand", "", 40);
    other["id"] = json!(OTHER);
    let mut s = paired(json!([item("Read", "Original", 40), other]));
    update(&mut s, "Read", "Phone");
    let revision = s["working"]["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == OTHER)
        .unwrap()["revision"]
        .clone();
    edit(
        &mut s,
        "delete_task",
        json!({"id":OTHER,"expected_revision":revision}),
    );
    let added = Uuid::new_v4();
    edit(
        &mut s,
        "create_task",
        json!({"id":added,"title":"Typed offline","list_id":LIST}),
    );
    before_upgrade(&mut s);
    s["version"] = json!(1);
    assert!(!s.to_string().contains("created_at"));

    // The upgraded server dated both tasks. Another client then used the new
    // fields on the one the phone is about to edit.
    let mut dated = saved();
    dated["revision"] = json!(41);
    dated["created_at"] = json!(CAPTURED);
    dated["keep_on_list"] = json!(true);
    let mut other = item("Old errand", "", 40);
    other["id"] = json!(OTHER);
    other["created_at"] = json!(CAPTURED);
    let mut full = feed(None, 41, json!([dated, other]));
    full["format"] = json!(9);
    call(&mut s, "pull", full).unwrap();
    assert_eq!(s["version"], 2);
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"], json!([]));
    assert_eq!(status["pending"], 3);
    let snapshot = get(&mut s, "snapshot");
    let items = snapshot["items"].as_array().unwrap();
    let find = |id: Value| items.iter().find(|i| i["id"] == id);
    assert!(find(json!(OTHER)).is_none(), "the deletion still applies");
    assert_eq!(find(json!(added)).unwrap()["title"], "Typed offline");
    let row = find(json!(TASK)).unwrap();
    assert_eq!(row["notes"], "Phone");
    assert_eq!(row["url"], "https://example.test/read");
    assert_eq!(row["keep_on_list"], true);
    assert_eq!(row["created_at"], CAPTURED);
    assert_eq!(row["checklist"].as_array().unwrap().len(), 2);
    let sent = attempt(&mut s);
    assert_eq!(
        sent["body"]["steps"],
        json!([step(
            "update_task",
            json!({"id":TASK,"expected_revision":41,"notes":"Phone"})
        )])
    );
}
