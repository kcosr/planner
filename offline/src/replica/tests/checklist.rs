//! Two devices edit one checklist. Each step merges by its own identity.
use super::*;

const PACK: &str = "00000000-0000-4000-8000-00000000000a";
const BOOK: &str = "00000000-0000-4000-8000-00000000000b";
const LEAVE: &str = "00000000-0000-4000-8000-00000000000c";
const NEW: &str = "00000000-0000-4000-8000-00000000000d";

fn row(id: &str, title: &str, done: bool, order: i64, revision: i64) -> Value {
    json!({"id":id,"title":title,"done":done,"order":order,"revision":revision})
}

fn trip(revision: i64, steps: Value) -> Value {
    let mut trip = item("Trip", "", revision);
    trip["checklist"] = steps;
    trip
}

fn original() -> Value {
    trip(
        40,
        json!([
            row(PACK, "Pack", false, 1024, 40),
            row(BOOK, "Book", false, 2048, 40),
            row(LEAVE, "Leave", false, 3072, 40)
        ]),
    )
}

fn without(id: &str, revision: i64) -> Value {
    let mut trip = original();
    trip["revision"] = json!(revision);
    trip["checklist"]
        .as_array_mut()
        .unwrap()
        .retain(|s| s["id"] != id);
    trip
}

fn pull(s: &mut Value, seq: i64, item: Value) {
    let after = s["after"].as_i64();
    call(s, "pull", feed(after, seq, json!([item]))).unwrap();
}

fn revision(s: &Value, id: &str) -> Value {
    s["working"]["items"][0]["checklist"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == id)
        .unwrap()["revision"]
        .clone()
}

/// Edit one existing step the way the browser does, from the working view.
fn change(s: &mut Value, name: &str, id: &str, extra: Value) -> Value {
    let mut args = json!({"id":id,"expected_revision":revision(s, id)});
    args.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    edit(s, name, args)
}

fn shown(s: &mut Value) -> Vec<(String, bool)> {
    get(s, "snapshot")["items"][0]["checklist"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["title"].as_str().unwrap().to_owned(),
                s["done"].as_bool().unwrap(),
            )
        })
        .collect()
}

fn titles(s: &mut Value) -> String {
    shown(s)
        .into_iter()
        .map(|(title, done)| if done { format!("{title}*") } else { title })
        .collect::<Vec<_>>()
        .join(" ")
}

fn sent(s: &mut Value) -> Vec<(String, Value)> {
    attempt(s)["body"]["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| {
            (
                s["name"].as_str().unwrap().to_owned(),
                s["arguments"].clone(),
            )
        })
        .collect()
}

fn conflicts(s: &mut Value) -> usize {
    get(s, "status")["conflicts"].as_array().unwrap().len()
}

fn resolve(s: &mut Value, choice: &str) {
    let status = get(s, "status");
    call(
        s,
        "resolve",
        json!({"id":status["conflicts"][0]["id"],"review_seq":status["generation"],
            "choice":choice,"list_id":LIST}),
    )
    .unwrap();
}

#[test]
fn different_steps_and_different_fields_of_one_step_merge() {
    let mut s = paired(json!([original()]));
    change(&mut s, "complete_step", PACK, json!({}));
    change(&mut s, "rename_step", BOOK, json!({"title":"Book train"}));
    let mut desktop = trip(
        42,
        json!([
            row(PACK, "Pack bags", false, 1024, 41),
            row(BOOK, "Book", true, 2048, 42),
            row(LEAVE, "Leave", false, 3072, 40)
        ]),
    );
    desktop["notes"] = json!("From desktop");
    desktop["done"] = json!(true);
    pull(&mut s, 42, desktop);
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(titles(&mut s), "Pack bags* Book train* Leave");
    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["items"][0]["notes"], "From desktop");
    assert_eq!(snapshot["items"][0]["done"], true);
    assert_eq!(
        sent(&mut s),
        [(
            "complete_step".into(),
            json!({"id":PACK,"expected_revision":41})
        )]
    );
}

#[test]
fn the_same_change_on_both_devices_needs_no_second_write() {
    let mut s = paired(json!([original()]));
    change(&mut s, "complete_step", PACK, json!({}));
    change(&mut s, "delete_step", BOOK, json!({}));
    let mut desktop = without(BOOK, 41);
    desktop["checklist"][0] = row(PACK, "Pack", true, 1024, 41);
    pull(&mut s, 41, desktop);
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(titles(&mut s), "Pack* Leave");
}

#[test]
fn both_versions_of_one_steps_text_are_reviewed() {
    for (choice, expected) in [("phone", "Pack light"), ("server", "Pack all")] {
        let mut s = paired(json!([original()]));
        change(&mut s, "rename_step", PACK, json!({"title":"Pack light"}));
        change(&mut s, "complete_step", BOOK, json!({}));
        let mut desktop = original();
        desktop["revision"] = json!(41);
        desktop["checklist"][0] = row(PACK, "Pack all", false, 1024, 41);
        pull(&mut s, 41, desktop);
        let status = get(&mut s, "status");
        assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
        assert_eq!(status["blocked"], 0, "another step can sync meanwhile");
        assert_eq!(
            status["conflicts"][0]["fields"],
            json!([format!("{TASK}/step/{PACK}/title")])
        );
        assert_eq!(titles(&mut s), "Pack all Book* Leave");
        resolve(&mut s, choice);
        assert_eq!(titles(&mut s), format!("{expected} Book* Leave"));
        assert_eq!(conflicts(&mut s), 0);
    }
}

#[test]
fn new_steps_from_both_devices_are_kept_beside_a_surviving_neighbor() {
    let mut s = paired(json!([original()]));
    let save = batch(json!([
        step(
            "create_step",
            json!({"task_id":TASK,"id":NEW,"title":"Tickets","after":BOOK})
        ),
        step(
            "create_step",
            json!({"task_id":TASK,"id":OTHER,"title":"Print","after":NEW})
        )
    ]));
    call(&mut s, "edit", save).unwrap();
    change(&mut s, "reorder_step", LEAVE, json!({"before":BOOK}));
    assert_eq!(titles(&mut s), "Pack Leave Book Tickets Print");

    let mut desktop = without(BOOK, 42);
    desktop["checklist"].as_array_mut().unwrap().push(row(
        "00000000-0000-4000-8000-00000000000e",
        "Water plants",
        false,
        4096,
        42,
    ));
    pull(&mut s, 42, desktop);
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(titles(&mut s), "Pack Leave Tickets Print Water plants");
    let steps = sent(&mut s);
    assert_eq!(steps[0].1["after"], PACK);
    assert_eq!(steps[1].1["after"], NEW);
}

#[test]
fn a_move_that_respaces_its_siblings_still_reaches_the_server() {
    let mut s = paired(json!([trip(
        40,
        json!([
            row(PACK, "Pack", false, 2048, 40),
            row(BOOK, "Book", false, 4096, 40),
            row(LEAVE, "Leave", false, 4097, 40)
        ])
    )]));
    change(&mut s, "reorder_step", PACK, json!({"after":BOOK}));
    assert_eq!(titles(&mut s), "Book Pack Leave");
    let mut desktop = s["base"]["items"][0].clone();
    desktop["revision"] = json!(41);
    desktop["notes"] = json!("From desktop");
    pull(&mut s, 41, desktop);
    assert_eq!(titles(&mut s), "Book Pack Leave");
    assert_eq!(
        sent(&mut s),
        [(
            "reorder_step".into(),
            json!({"id":PACK,"expected_revision":40,"after":BOOK})
        )]
    );
}

#[test]
fn a_batch_skips_a_step_another_device_already_removed() {
    let mut s = paired(json!([original()]));
    let save = batch(json!([
        step("delete_step", json!({"id":PACK,"expected_revision":40})),
        step("complete_step", json!({"id":BOOK,"expected_revision":40}))
    ]));
    call(&mut s, "edit", save).unwrap();
    pull(&mut s, 41, without(PACK, 41));
    assert_eq!(
        sent(&mut s),
        [(
            "complete_step".into(),
            json!({"id":BOOK,"expected_revision":40})
        )]
    );
    assert_eq!(titles(&mut s), "Book* Leave");
}

#[test]
fn keeping_the_phone_version_restores_a_step_removed_elsewhere() {
    for (choice, expected) in [
        ("phone", "Pack Book flights Leave"),
        ("server", "Pack Leave"),
    ] {
        let mut s = paired(json!([original()]));
        let save = batch(json!([
            step(
                "rename_step",
                json!({"id":BOOK,"expected_revision":40,"title":"Book flights"})
            ),
            step("complete_step", json!({"id":BOOK,"expected_revision":40}))
        ]));
        call(&mut s, "edit", save).unwrap();
        // A later edit to the same step waits behind the first.
        change(&mut s, "reopen_step", BOOK, json!({}));
        pull(&mut s, 41, without(BOOK, 41));
        assert_eq!(conflicts(&mut s), 1);
        assert_eq!(get(&mut s, "status")["blocked"], 1);
        assert_eq!(titles(&mut s), "Pack Leave");
        resolve(&mut s, choice);
        assert_eq!(titles(&mut s), expected);
        if choice == "phone" {
            let steps = sent(&mut s);
            let id = steps[0].1["id"].clone();
            assert_ne!(id, BOOK, "the server retires the removed identity");
            assert_eq!(
                steps,
                [
                    (
                        "create_step".into(),
                        json!({"id":id,"task_id":TASK,"title":"Book flights","after":PACK})
                    ),
                    (
                        "complete_step".into(),
                        json!({"id":id,"expected_revision":0})
                    )
                ]
            );
            assert_eq!(
                s["queue"][1]["body"]["steps"][0]["arguments"]["id"], id,
                "the later edit follows the restored step"
            );
        } else {
            // The waiting edit then needs its own decision.
            assert_eq!(conflicts(&mut s), 1);
            resolve(&mut s, "server");
            assert_eq!(get(&mut s, "status")["pending"], 0);
        }
    }
}

#[test]
fn deleting_a_task_waits_for_review_after_a_step_changed() {
    let mut s = paired(json!([original()]));
    edit(
        &mut s,
        "delete_task",
        json!({"id":TASK,"expected_revision":40}),
    );
    let mut desktop = original();
    desktop["revision"] = json!(41);
    desktop["checklist"][2]["order"] = json!(512);
    desktop["checklist"][0] = row(PACK, "Pack", true, 1024, 41);
    pull(&mut s, 41, desktop);
    assert_eq!(conflicts(&mut s), 1);
    resolve(&mut s, "phone");
    assert_eq!(get(&mut s, "snapshot")["items"], json!([]));
    assert_eq!(sent(&mut s)[0].0, "delete_task");
}

#[test]
fn step_edits_follow_a_task_created_on_the_phone() {
    let mut s = paired(json!([]));
    edit(
        &mut s,
        "create_task",
        json!({"id":TASK,"title":"Trip","list_id":LIST,"checklist":[{"title":"Pack"},{"id":BOOK,"title":"Book"}]}),
    );
    let pack = s["working"]["items"][0]["checklist"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    change(&mut s, "complete_step", &pack, json!({}));
    let created = attempt(&mut s);
    assert_eq!(
        created["body"]["steps"][0]["arguments"]["checklist"][0]["id"], pack,
        "a generated identity stays the same on every retry"
    );
    ack(&mut s, &created, 41, true);
    let mut accepted = s["queue"][0]["proposed"]["items"][0].clone();
    accepted["revision"] = json!(41);
    for step in accepted["checklist"].as_array_mut().unwrap() {
        step["revision"] = json!(41);
    }
    pull(&mut s, 41, accepted);
    assert_eq!(titles(&mut s), "Pack* Book");
    assert_eq!(
        sent(&mut s),
        [(
            "complete_step".into(),
            json!({"id":pack,"expected_revision":41})
        )]
    );
}

#[test]
fn undo_reverses_only_an_unsent_step_edit_and_checks_a_sent_one() {
    let mut s = paired(json!([original()]));
    let id = change(&mut s, "delete_step", BOOK, json!({}));
    let mut desktop = original();
    desktop["revision"] = json!(41);
    desktop["checklist"][0] = row(PACK, "Pack", true, 1024, 41);
    pull(&mut s, 41, desktop.clone());
    assert_eq!(titles(&mut s), "Pack* Leave");
    undo(&mut s, id).unwrap();
    assert_eq!(titles(&mut s), "Pack* Book Leave");
    assert_eq!(get(&mut s, "status")["pending"], 0);

    let id = change(&mut s, "rename_step", LEAVE, json!({"title":"Go"}));
    let msg = attempt(&mut s);
    ack(&mut s, &msg, 42, true);
    desktop["revision"] = json!(42);
    desktop["checklist"][2] = row(LEAVE, "Go", false, 3072, 42);
    pull(&mut s, 42, desktop.clone());
    desktop["revision"] = json!(43);
    desktop["checklist"][1] = row(BOOK, "Book", true, 2048, 43);
    pull(&mut s, 43, desktop);
    assert_eq!(undo(&mut s, id).unwrap_err().code, "conflict");
    assert_eq!(titles(&mut s), "Pack* Book* Go");
}

#[test]
fn a_copy_and_an_import_give_every_step_a_new_identity() {
    let mut s = paired(json!([original()]));
    change(&mut s, "rename_step", PACK, json!({"title":"Pack light"}));
    let mut desktop = original();
    desktop["revision"] = json!(41);
    desktop["checklist"][0] = row(PACK, "Pack all", false, 1024, 41);
    pull(&mut s, 41, desktop);
    resolve(&mut s, "copy");
    let msg = attempt(&mut s);
    assert_eq!(msg["action"], "import");
    let copied = msg["body"]["items"][0]["checklist"].as_array().unwrap();
    assert_eq!(copied.len(), 3);
    assert_eq!(copied[0]["title"], "Pack light");
    for step in copied {
        assert!(![PACK, BOOK, LEAVE].iter().any(|id| step["id"] == *id));
    }

    // An untouched plan is recognized whatever its local revisions are. A
    // changed one is offered as a separate copy with identities of its own.
    let mut s = paired(json!([original()]));
    call(&mut s, "detach", json!({})).unwrap();
    let mut remote = feed(None, 50, json!([original()]));
    let step = &mut remote["items"][0]["checklist"][1];
    step["revision"] = json!(49);
    let preview = call(&mut s, "preview", json!({"remote":remote})).unwrap();
    assert_eq!(preview["unchanged"], 1);
    change(&mut s, "complete_step", LEAVE, json!({}));
    let preview = call(&mut s, "preview", json!({"remote":remote})).unwrap();
    assert_eq!(preview["differing"][0]["id"], TASK);
    call(
        &mut s,
        "import",
        json!({"remote":remote,"stamp":preview["stamp"],"choices":{},"ignore":[],"restore":[]}),
    )
    .unwrap();
    let snapshot = get(&mut s, "snapshot");
    let items = snapshot["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    let ids: BTreeSet<_> = items
        .iter()
        .flat_map(|i| i["checklist"].as_array().unwrap())
        .map(|s| s["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids.len(), 6);
}

#[test]
fn an_unrelated_step_does_not_reopen_a_deadline_decision() {
    let mut base = original();
    base["due"] = json!("2027-01-02");
    let mut s = paired(json!([base]));
    let confirm = json!({"task_id":TASK,"revision":40,"due":"2027-01-02","day":"2027-01-14"});
    edit(
        &mut s,
        "add_to_day_list",
        json!({"task_id":TASK,"id":PLAN,"day":"2027-01-14","confirm_past_due":confirm}),
    );
    base["revision"] = json!(41);
    base["checklist"][0] = row(PACK, "Pack", true, 1024, 41);
    pull(&mut s, 41, base);
    assert_eq!(conflicts(&mut s), 0);
    assert_eq!(sent(&mut s)[0].1["confirm_past_due"]["revision"], 41);
}

#[test]
fn an_earlier_saved_plan_gains_the_field_without_changing_a_sent_attempt() {
    let old = json!({"order":["list","deadline","notes","tags","schedule","timing","url","addToTop"],
        "pinned":["notes"],"schedulePins":[]});
    let mut upgraded = old.clone();
    upgraded["order"]
        .as_array_mut()
        .unwrap()
        .push(json!("checklist"));
    let mut s = Value::Null;
    let mut full = feed(None, 40, json!([item("A", "", 40)]));
    for key in ["shared", "phone"] {
        full["settings"][key] = upgraded.clone();
    }
    call(&mut s, "pull", full.clone()).unwrap();
    let mut pinned = upgraded.clone();
    pinned["pinned"] = json!([]);
    call(
        &mut s,
        "edit",
        json!({"operation_id":Uuid::new_v4(),"action":"preference",
            "body":{"key":"phone","previous":upgraded,"value":pinned}}),
    )
    .unwrap();
    let bytes = get(&mut s, "attempt");

    // Rewrite the saved copy the way the previous app stored it.
    let sent = bytes.as_str().unwrap().replace(",\\\"checklist\\\"", "");
    let mut text = s.to_string().replace(",\"checklist\"]", "]");
    assert!(!text.contains("\"checklist\"]"));
    let mut before: Value = serde_json::from_str(&text).unwrap();
    before["version"] = json!(1);
    before["flight"]["bytes"] = json!(sent);
    text = before.to_string();
    let mut s: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(
        get(&mut s, "snapshot")["settings"]["shared"]["order"],
        upgraded["order"]
    );
    assert_eq!(get(&mut s, "attempt"), json!(sent));
    let msg: Value = serde_json::from_str(&sent).unwrap();
    call(
        &mut s,
        "receipt",
        json!({"operation_id":msg["operation_id"],"error":Error::new("wrong_format","Update")}),
    )
    .unwrap();
    assert_eq!(s["version"], 2);
    full["format"] = json!(9);
    call(&mut s, "pull", full).unwrap();
    assert_eq!(conflicts(&mut s), 0);
    let retry = attempt(&mut s);
    assert_eq!(retry["body"]["value"], pinned);
    assert_eq!(retry["body"]["previous"], upgraded);

    s["version"] = json!(3);
    assert_eq!(
        call(&mut s, "status", json!({})).unwrap_err().code,
        "wrong_format"
    );
}
