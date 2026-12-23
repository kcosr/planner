//! A saved link, a checklist, a repeating deadline and a keep choice on the same
//! task, edited on both sides, removed elsewhere, imported and upgraded together.
use super::{
    recurrence::{complete, completed, previous},
    *,
};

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
    let mut base = repeating_link();
    base["completions"] = json!([completed("2026-11-30", "2026-11-29", "2026-12-31")]);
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
    assert_eq!(copy["due_repeat"], base["due_repeat"]);
    let history = copy["completions"].as_array().unwrap();
    assert_eq!(history.len(), 1);
    assert_ne!(history[0]["id"], base["completions"][0]["id"]);
    for key in ["due", "completed_on", "next_due"] {
        assert_eq!(history[0][key], base["completions"][0][key]);
    }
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
        json!({"id":TASK,"title":"Read","list_id":inbox,"created_at":CAPTURED,"estimate_minutes":25,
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
    assert_eq!(row["estimate_minutes"], 25);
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
                "due_repeat",
                "completions",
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
    assert_eq!(s["version"], VERSION);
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

fn repeating_link() -> Value {
    let mut item = saved();
    item["due"] = json!("2026-12-31");
    item["due_repeat"] = json!({"every":"monthly","day":31});
    item["created_at"] = json!(CAPTURED);
    item
}

#[test]
fn an_occurrence_and_a_step_finished_offline_merge_with_changes_to_the_other() {
    let mut s = paired(json!([repeating_link()]));
    complete(&mut s, json!({}));
    let first = revisions(&s).1;
    edit(
        &mut s,
        "complete_step",
        json!({"id":SKIM,"expected_revision":first}),
    );
    let mut desktop = repeating_link();
    desktop["revision"] = json!(41);
    desktop["keep_on_list"] = json!(true);
    desktop["checklist"][1]["done"] = json!(true);
    desktop["checklist"][1]["revision"] = json!(41);
    delta(&mut s, 41, json!([desktop]));
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["due"], "2027-01-31");
    assert_eq!(row["completions"][0]["completed_on"], "2027-01-01");
    assert_eq!(
        (&row["done"], &row["keep_on_list"]),
        (&json!(false), &json!(true))
    );
    let done = |row: &Value| {
        [
            row["checklist"][0]["done"].clone(),
            row["checklist"][1]["done"].clone(),
        ]
    };
    assert_eq!(done(&row), [true, true], "a new occurrence clears nothing");

    // Reopening takes back the occurrence and leaves both steps checked.
    edit(
        &mut s,
        "reopen_task",
        json!({"id":TASK,"expected_revision":row["revision"]}),
    );
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["due"], "2026-12-31");
    assert_eq!(row["completions"], json!([]));
    assert_eq!(done(&row), [true, true]);
}

/// The desktop completed the same occurrence under its own history ID.
fn completed_elsewhere() -> Value {
    let mut desktop = repeating_link();
    desktop["revision"] = json!(41);
    desktop["due"] = json!("2027-01-31");
    desktop["completions"] = json!([completed("2026-12-31", "2027-01-01", "2027-01-31")]);
    desktop
}

#[test]
fn one_save_drops_the_parts_another_device_already_finished() {
    for name in ["complete_step", "delete_step"] {
        let mut s = paired(json!([repeating_link()]));
        let (task, first) = revisions(&s);
        let save = batch(json!([
            step(name, json!({"id":SKIM,"expected_revision":first})),
            step("complete_task", json!({"id":TASK,"expected_revision":task})),
        ]));
        call(&mut s, "edit", save).unwrap();
        let mut desktop = completed_elsewhere();
        if name == "delete_step" {
            desktop["checklist"].as_array_mut().unwrap().remove(0);
        } else {
            desktop["checklist"][0]["done"] = json!(true);
            desktop["checklist"][0]["revision"] = json!(41);
        }
        delta(&mut s, 41, json!([desktop]));
        let status = get(&mut s, "status");
        assert_eq!(status["conflicts"], json!([]), "{name}");
        assert_eq!(status["pending"], 0, "{name}");
        let row = get(&mut s, "snapshot")["items"][0].clone();
        assert_eq!(row["due"], "2027-01-31");
        assert_eq!(row["completions"], desktop["completions"]);
        assert_eq!(row["checklist"], desktop["checklist"]);
    }
}

#[test]
fn restoring_a_removed_step_does_not_complete_the_occurrence_again() {
    let mut s = paired(json!([repeating_link()]));
    let (task, first) = revisions(&s);
    let save = batch(json!([
        step(
            "complete_step",
            json!({"id":SKIM,"expected_revision":first})
        ),
        step("complete_task", json!({"id":TASK,"expected_revision":task})),
    ]));
    call(&mut s, "edit", save).unwrap();
    let mut desktop = completed_elsewhere();
    desktop["checklist"].as_array_mut().unwrap().remove(0);
    delta(&mut s, 41, json!([desktop]));
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
    call(
        &mut s,
        "resolve",
        json!({"id":status["conflicts"][0]["id"],"review_seq":status["generation"],"choice":"phone"}),
    )
    .unwrap();
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["due"], "2027-01-31");
    assert_eq!(row["completions"], desktop["completions"]);
    assert_eq!(row["checklist"][0]["title"], "Skim");
    assert_eq!(row["checklist"][0]["done"], true);
    let sent = attempt(&mut s);
    let names: Vec<_> = sent["body"]["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].clone())
        .collect();
    assert_eq!(names, ["create_step", "complete_step"]);
}

#[test]
fn an_occurrence_syncs_while_a_move_waits_for_a_removed_step() {
    let mut s = paired(json!([repeating_link()]));
    for (name, id, n, extra) in [
        ("rename_step", SKIM, 0, json!({"title":"Skim twice"})),
        ("reorder_step", SUMMARIZE, 1, json!({"before":SKIM})),
    ] {
        let mut args = extra;
        args["id"] = json!(id);
        args["expected_revision"] = s["working"]["items"][0]["checklist"][n]["revision"].clone();
        edit(&mut s, name, args);
    }
    complete(&mut s, json!({}));
    let mut desktop = repeating_link();
    desktop["revision"] = json!(41);
    desktop["checklist"].as_array_mut().unwrap().remove(0);
    delta(&mut s, 41, json!([desktop]));
    let counts = |s: &mut Value| {
        let status = get(s, "status");
        let conflicts = status["conflicts"].as_array().unwrap().len();
        json!([conflicts, status["blocked"], status["pending"]])
    };
    assert_eq!(counts(&mut s), json!([1, 1, 3]));
    let titles = |s: &mut Value| {
        let row = find(s, TASK);
        let steps = row["checklist"].as_array().unwrap().iter();
        steps.map(|s| s["title"].clone()).collect::<Vec<_>>()
    };
    assert_eq!(titles(&mut s), ["Summarize"], "hidden until it is reviewed");

    // Completing the task never depended on the step.
    let done = attempt(&mut s);
    let args = &done["body"]["steps"][0]["arguments"];
    assert_eq!(done["body"]["steps"][0]["name"], "complete_task");
    assert_eq!(args["occurrence"], "2026-12-31");
    let mut entry = completed("2026-12-31", "2027-01-01", "2027-01-31");
    entry["id"] = args["completion_id"].clone();
    ack(&mut s, &done, 42, true);
    desktop["revision"] = json!(42);
    desktop["due"] = json!("2027-01-31");
    desktop["completions"] = json!([entry]);
    delta(&mut s, 42, json!([desktop]));
    assert_eq!(counts(&mut s), json!([1, 1, 2]));

    // Keeping the step brings it back below the one moved above it.
    let status = get(&mut s, "status");
    let choice = json!({"id":status["conflicts"][0]["id"],"review_seq":status["generation"],"choice":"phone"});
    call(&mut s, "resolve", choice).unwrap();
    assert_eq!(counts(&mut s)[0], 0);
    assert_eq!(titles(&mut s), ["Summarize", "Skim twice"]);
    let row = find(&mut s, TASK);
    assert_eq!(row["due"], "2027-01-31");
    assert_eq!(row["completions"], desktop["completions"]);
    let restored = attempt(&mut s);
    assert_eq!(restored["body"]["steps"][0]["name"], "create_step");
}

#[test]
fn a_previous_plan_converts_its_repeat_and_layout_in_one_upgrade() {
    let fields = |new: bool, pinned: Value| {
        let mut order = json!([
            "list", "deadline", "notes", "tags", "schedule", "timing", "url", "addToTop"
        ]);
        if new {
            order.as_array_mut().unwrap().push(json!("checklist"));
        }
        json!({"order":order,"pinned":pinned})
    };
    let mut s = previous();
    s["flight"] = Value::Null;
    let (was, now) = (fields(false, json!([])), fields(false, json!(["url"])));
    s["base"]["settings"]["phone"] = was.clone();
    s["working"]["settings"]["phone"] = now.clone();
    let side = |value: &Value| json!({"lists":[],"tags":[],"views":[],"items":[],"settings":{"phone":value}});
    let pin = json!({"id":Uuid::from_u128(103),"action":"preference",
        "body":{"key":"phone","previous":was,"value":now},"before":side(&was),"proposed":side(&now),
        "conflict":null,"blocked_by":null});
    s["queue"].as_array_mut().unwrap().push(pin);

    let snapshot = get(&mut s, "snapshot");
    assert_eq!(snapshot["settings"]["phone"], fields(true, json!(["url"])));
    let mut server = item("Rent", "", 40);
    server["due"] = json!("2027-01-31");
    server["plans"] = s["base"]["items"][0]["plans"].clone();
    server["created_at"] = json!(CAPTURED);
    let mut full = feed(None, 43, json!([server]));
    full["format"] = json!(9);
    full["settings"]["phone"] = fields(true, json!([]));
    call(&mut s, "pull", full).unwrap();
    assert_eq!(s["version"], VERSION);
    let status = get(&mut s, "status");
    assert_eq!(
        (&status["conflicts"], &status["pending"]),
        (&json!([]), &json!(3))
    );
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["due"], "2027-02-28");
    assert_eq!(row["due_repeat"], json!({"every":"monthly","day":31}));
    assert_eq!(row["created_at"], CAPTURED);
    let queued = s["queue"].as_array().unwrap();
    let pin = queued.iter().find(|a| a["action"] == "preference").unwrap();
    assert_eq!(pin["body"]["previous"], fields(true, json!([])));
    assert_eq!(pin["body"]["value"], fields(true, json!(["url"])));
    assert!(!s.to_string().contains("\"monthly\":"));
}

/// 0.2.6 saved an old layout, a monthly deadline and new items that were still
/// waiting to be sent, one of them behind an attempt already on its way.
#[test]
fn a_previous_phone_keeps_its_layout_repeat_and_undated_captures_together() {
    const EVENT: &str = "00000000-0000-4000-8000-00000000001d";
    const BYTES: &str = "{\"protocol\":2,\"exact\":true}";
    let old_layout = |pinned: Value| {
        json!({"order":["list","deadline","notes","tags","schedule","timing","url","addToTop"],
            "pinned":pinned})
    };
    let new_layout = |pinned: Value| {
        let mut value = old_layout(pinned);
        let order = value["order"].as_array_mut().unwrap();
        order.push(json!("checklist"));
        value
    };
    let mut s = previous();
    for side in ["base", "working"] {
        s[side]["settings"]["phone"] = old_layout(json!(["url"]));
    }
    let part = |items: Value| json!({"lists":[],"tags":[],"views":[],"items":items,"settings":{"zone":"UTC"}});
    let bare = |id: &str, title: &str, event: bool| {
        json!({"id":id,"revision":43,"title":title,"list":LIST,"order":1024,"tags":[],
            "plans":[],"event":event,"done":false,"focus":false,"due":null,"due_alert":"",
            "monthly":false,"month_anchor":null,"notes":"","url":"","timing":""})
    };
    let mut meeting = bare(EVENT, "Meeting", true);
    meeting["plans"] = json!([{"id":SUMMARIZE,"revision":43,"day":"2027-01-05","start":600,
        "minutes":30,"order":1024,"finished":false,"alert":"","carry":null,"repeat":null,
        "month_anchor":null,"until":null,"skip":[]}]);
    let captured = [
        (
            110,
            "create_task",
            json!({"id":SKIM,"title":"Captured","list_id":LIST}),
            bare(SKIM, "Captured", false),
        ),
        (
            111,
            "create_event",
            json!({"id":EVENT,"title":"Meeting","list_id":LIST,"plan_id":SUMMARIZE,
                "day":"2027-01-05","start":"10:00","minutes":30}),
            meeting,
        ),
    ];
    for (id, name, args, row) in captured {
        s["queue"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":Uuid::from_u128(id),"action":"batch",
            "body":{"guard":[],"steps":[step(name, args)]},"before":part(json!([])),
            "proposed":part(json!([row.clone()])),"conflict":null,"blocked_by":null}));
        s["working"]["items"].as_array_mut().unwrap().push(row);
    }
    let old = s.clone();
    let check = |s: &mut Value| {
        let snapshot = get(s, "snapshot");
        assert_eq!(snapshot["settings"]["phone"], new_layout(json!(["url"])));
        let rent = find(s, TASK);
        assert_eq!(rent["due"], "2027-02-28");
        assert_eq!(rent["due_repeat"], json!({"every":"monthly","day":31}));
        assert_eq!(rent["completions"], json!([]));
        for (id, title) in [(SKIM, "Captured"), (EVENT, "Meeting")] {
            let row = find(s, id);
            assert_eq!(row["title"], title);
            assert_eq!(row["created_at"], Value::Null, "{title}");
        }
        assert_eq!(find(s, EVENT)["plans"][0]["start"], 600);
        let status = get(s, "status");
        assert_eq!(status["conflicts"], json!([]));
        status["pending"].clone()
    };

    // Reading converts in memory. The saved plan and the attempt stay as sent.
    assert_eq!(check(&mut s), 4);
    assert_eq!(s, old);
    assert_eq!(get(&mut s, "attempt"), json!(BYTES));
    // A new edit saves the converted plan without touching the attempt.
    let later = batch(json!([step(
        "create_task",
        json!({"id":COPY,"title":"After","list_id":LIST})
    )]));
    call(&mut s, "edit", later).unwrap();
    assert_eq!(s["version"], VERSION);
    assert_eq!(s["flight"]["bytes"], BYTES);
    assert_eq!(
        s["receipts"][Uuid::from_u128(101).to_string()],
        old["receipts"][Uuid::from_u128(101).to_string()]
    );
    assert_eq!(check(&mut s), 5);
    assert_eq!(find(&mut s, COPY)["created_at"], "2027-01-01T00:00:00Z");

    // The upgraded server settles the attempt as an old format, then sends all
    // of its records in the new one.
    let refused = json!({"operation_id":OTHER,"error":Error::new("wrong_format","Update")});
    call(&mut s, "receipt", refused).unwrap();
    let mut rent = item("Rent", "", 40);
    rent["due"] = json!("2027-01-31");
    rent["plans"] = old["base"]["items"][0]["plans"].clone();
    let download = |s: &mut Value, after: Option<i64>, seq: i64, items: Value| {
        let mut full = feed(after, seq, items);
        full["format"] = json!(9);
        full["settings"]["phone"] = new_layout(json!(["url"]));
        call(s, "pull", full).unwrap();
    };
    download(&mut s, None, 43, json!([rent]));
    assert_eq!(check(&mut s), 5);

    // Everything still goes out, in order and with the unknown times stated.
    let mut sent = vec![];
    for seq in 44..49 {
        let message = attempt(&mut s);
        assert_eq!(
            (&message["protocol"], &message["format"]),
            (&json!(SYNC_PROTOCOL), &json!(9))
        );
        let step = message["body"]["steps"][0].clone();
        ack(&mut s, &message, seq, true);
        if step["arguments"]["id"] == TASK {
            rent["revision"] = json!(seq);
            rent["due"] = step["arguments"]["due"].clone();
            rent["due_repeat"] = json!({"every":"monthly","day":31});
            download(&mut s, Some(seq - 1), seq, json!([rent]));
        } else {
            let row = find(&mut s, step["arguments"]["id"].as_str().unwrap());
            download(&mut s, Some(seq - 1), seq, json!([row]));
        }
        sent.push(step);
        assert_eq!(check(&mut s), 48 - seq);
    }
    let names: Vec<_> = sent.iter().map(|s| s["name"].as_str().unwrap()).collect();
    assert_eq!(
        names,
        [
            "set_due_date",
            "set_due_date",
            "create_task",
            "create_event",
            "create_task"
        ]
    );
    for step in &sent[2..4] {
        let args = step["arguments"].as_object().unwrap();
        assert_eq!(args.get("created_at"), Some(&Value::Null), "{step}");
    }
    assert_eq!(sent[4]["arguments"]["created_at"], "2027-01-01T00:00:00Z");
    assert!(!s.to_string().contains("\"monthly\":"));
}

fn find(s: &mut Value, id: &str) -> Value {
    get(s, "snapshot")["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == id)
        .cloned()
        .unwrap_or_default()
}

const COPY: &str = "00000000-0000-4000-8000-00000000001c";

#[test]
fn a_duplicate_made_offline_repeats_without_history_and_later_edits_follow_it() {
    let mut base = repeating_link();
    base["due"] = json!("2027-01-31");
    base["completions"] = json!([completed("2026-12-31", "2027-01-01", "2027-01-31")]);
    base["keep_on_list"] = json!(true);
    base["checklist"][0]["done"] = json!(true);
    let mut s = paired(json!([base]));
    edit(
        &mut s,
        "duplicate_task",
        json!({"id":TASK,"expected_revision":40,"new_id":COPY,"include_schedule":true}),
    );
    let shown = find(&mut s, COPY);
    assert_eq!(shown["due"], "2027-01-31");
    assert_eq!(shown["due_repeat"], base["due_repeat"]);
    assert_eq!(shown["completions"], json!([]));
    assert_eq!(shown["keep_on_list"], true);
    assert_eq!(shown["url"], base["url"]);
    assert_eq!(shown["created_at"], "2027-01-01T00:00:00Z");
    let steps = shown["checklist"].as_array().unwrap().clone();
    assert_eq!(
        steps.iter().map(|s| &s["title"]).collect::<Vec<_>>(),
        ["Skim", "Summarize"]
    );
    assert!(steps.iter().all(|s| s["done"] == false));
    assert!(
        steps
            .iter()
            .all(|s| s["id"] != SKIM && s["id"] != SUMMARIZE)
    );

    edit(
        &mut s,
        "complete_step",
        json!({"id":steps[0]["id"],"expected_revision":steps[0]["revision"]}),
    );
    let revision = find(&mut s, COPY)["revision"].clone();
    edit(
        &mut s,
        "complete_task",
        json!({"id":COPY,"expected_revision":revision}),
    );
    // The source disappears before any of this is delivered.
    let mut removed = feed(Some(40), 41, json!([]));
    removed["removed"]["items"] = json!([TASK]);
    call(&mut s, "pull", removed).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(
        (&status["conflicts"], &status["pending"]),
        (&json!([]), &json!(3))
    );
    let row = find(&mut s, COPY);
    assert_eq!(row["due"], "2027-02-28");
    assert_eq!(row["checklist"][0]["done"], true);

    let sent = attempt(&mut s);
    let args = &sent["body"]["steps"][0]["arguments"];
    assert_eq!(sent["body"]["steps"][0]["name"], "insert_copy");
    assert_eq!(args["completions"], json!([]));
    assert_eq!(args["due_repeat"], base["due_repeat"]);
    assert_eq!(args["created_at"], shown["created_at"]);
    assert_eq!(args["checklist"][0]["id"], steps[0]["id"]);
    ack(&mut s, &sent, 42, true);
    let mut accepted = shown;
    accepted["revision"] = json!(42);
    for step in accepted["checklist"].as_array_mut().unwrap() {
        step["revision"] = json!(42);
    }
    delta(&mut s, 42, json!([accepted]));
    let check = attempt(&mut s);
    assert_eq!(
        check["body"]["steps"],
        json!([step(
            "complete_step",
            json!({"id":steps[0]["id"],"expected_revision":42})
        )])
    );
    ack(&mut s, &check, 43, true);
    accepted["revision"] = json!(43);
    accepted["checklist"][0]["revision"] = json!(43);
    accepted["checklist"][0]["done"] = json!(true);
    delta(&mut s, 43, json!([accepted]));
    let done = attempt(&mut s)["body"]["steps"][0].clone();
    assert_eq!(done["name"], "complete_task");
    let args = &done["arguments"];
    assert_eq!(
        (&args["id"], &args["occurrence"], &args["completed_on"]),
        (&json!(COPY), &json!("2027-01-31"), &json!("2027-01-01"))
    );
}

/// A selection holds a repeating task and a plain one, completed together.
fn finish_both() -> (Value, Value) {
    let mut plain = item("Return parcel", "", 40);
    plain["id"] = json!(OTHER);
    let mut s = paired(json!([repeating_link(), plain]));
    let save = batch(json!([
        step("complete_task", json!({"id":TASK,"expected_revision":40})),
        step("complete_task", json!({"id":OTHER,"expected_revision":40})),
    ]));
    call(&mut s, "edit", save.clone()).unwrap();
    assert_eq!(find(&mut s, TASK)["due"], "2027-01-31");
    assert_eq!(find(&mut s, OTHER)["done"], true);
    (s, save["operation_id"].clone())
}

#[test]
fn one_undo_restores_every_task_of_a_completed_selection() {
    let (mut s, save) = finish_both();
    undo(&mut s, save).unwrap();
    let row = find(&mut s, TASK);
    assert_eq!(
        (&row["due"], &row["completions"]),
        (&json!("2026-12-31"), &json!([]))
    );
    assert_eq!(find(&mut s, OTHER)["done"], false);
    assert_eq!(get(&mut s, "status")["pending"], 0);
}

#[test]
fn a_selection_completed_offline_settles_each_occurrence_once() {
    let (mut s, _) = finish_both();
    // The desktop completed only the repeating task meanwhile.
    let mut plain = item("Return parcel", "", 40);
    plain["id"] = json!(OTHER);
    delta(&mut s, 41, json!([completed_elsewhere(), plain]));
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let row = find(&mut s, TASK);
    assert_eq!(row["due"], "2027-01-31");
    assert_eq!(row["completions"], completed_elsewhere()["completions"]);
    let sent = attempt(&mut s);
    assert_eq!(
        sent["body"]["steps"],
        json!([step(
            "complete_task",
            json!({"id":OTHER,"expected_revision":40})
        )])
    );
}

/// The rows Android schedules, including an alert that rang yesterday.
fn alerts(s: &mut Value) -> Vec<Value> {
    let from = NOW - 24 * 3_600_000;
    call(s, "alarms", json!({"from":from})).unwrap()["alarms"]
        .as_array()
        .unwrap()
        .clone()
}

fn act(row: &Value, action: &str) -> Value {
    json!({"operation_id":Uuid::new_v4(),"id":row["id"],"at":row["at"],"basis":row["basis"],"action":action})
}

fn reminded() -> Value {
    let mut base = repeating_link();
    base["due_alert"] = json!("on");
    base["keep_on_list"] = json!(true);
    base["checklist"][0]["done"] = json!(true);
    base
}

#[test]
fn a_notification_completes_only_an_occurrence_nobody_finished() {
    let elsewhere = || {
        let mut desktop = reminded();
        for key in ["revision", "due", "completions"] {
            desktop[key] = completed_elsewhere()[key].clone();
        }
        desktop
    };
    // Finished on the desktop, or in a selection on this phone, first.
    let mut pulled = paired(json!([reminded()]));
    let row = alerts(&mut pulled)[0].clone();
    assert_eq!(
        (&row["day"], &row["primary"]),
        (&json!("2026-12-31"), &json!("complete"))
    );
    let mut chosen = pulled.clone();
    delta(&mut pulled, 41, json!([elsewhere()]));
    edit(
        &mut chosen,
        "complete_task",
        json!({"id":TASK,"expected_revision":40}),
    );
    for (mut s, pending) in [(pulled, 0), (chosen, 1)] {
        for action in ["complete", "dismiss"] {
            let e = call(&mut s, "alert_action", act(&row, action)).unwrap_err();
            assert_eq!(e.code, "stale_alert");
        }
        let task = find(&mut s, TASK);
        assert_eq!(task["due"], "2027-01-31");
        assert_eq!(task["completions"].as_array().unwrap().len(), 1);
        assert_eq!(get(&mut s, "status")["pending"], pending);
    }

    // Finished on the desktop while this tap waited for a connection.
    let mut s = paired(json!([reminded()]));
    call(&mut s, "alert_action", act(&row, "complete")).unwrap();
    let task = find(&mut s, TASK);
    assert_eq!(task["due"], "2027-01-31");
    assert_eq!(task["checklist"][0]["done"], true);
    delta(&mut s, 41, json!([elsewhere()]));
    let status = get(&mut s, "status");
    assert_eq!(
        (&status["conflicts"], &status["pending"]),
        (&json!([]), &json!(0))
    );
    let task = find(&mut s, TASK);
    assert_eq!(task["due"], "2027-01-31");
    assert_eq!(task["completions"], elsewhere()["completions"]);
}

#[test]
fn a_duplicate_keeps_the_reminder_and_leaves_the_snooze_and_its_source_alone() {
    let mut base = reminded();
    base["due"] = json!("2027-01-30");
    base["due_repeat"] = json!({"every":"monthly","day":30});
    let mut s = paired(json!([base]));
    let mut snooze = act(&alerts(&mut s)[0], "snooze");
    let later = snooze["at"].as_i64().unwrap() + 3_600_000;
    snooze["until"] = json!(later);
    call(&mut s, "alert_action", snooze.clone()).unwrap();
    let revision = find(&mut s, TASK)["revision"].clone();
    edit(
        &mut s,
        "duplicate_task",
        json!({"id":TASK,"expected_revision":revision,"new_id":COPY,"include_schedule":true}),
    );
    let of = |list: &[Value], id: &str| list.iter().find(|a| a["item_id"] == id).unwrap().clone();
    let list = alerts(&mut s);
    assert_eq!(of(&list, TASK)["at"], later);
    let copied = of(&list, COPY);
    assert_eq!(copied["at"], snooze["at"]);
    call(&mut s, "alert_action", act(&copied, "complete")).unwrap();
    assert_eq!(find(&mut s, COPY)["due"], "2027-02-28");
    assert_eq!(find(&mut s, TASK)["due"], "2027-01-30");
    assert_eq!(of(&alerts(&mut s), TASK)["at"], later);
}

#[test]
fn a_shared_note_waits_for_the_url_it_matched() {
    let mut s = paired(json!([item("A", "Old", 40)]));
    edit(
        &mut s,
        "update_task",
        json!({"id":TASK,"expected_revision":40,"title":"Phone","url":LINK}),
    );
    edit(
        &mut s,
        "append_note",
        json!({"id":TASK,"text":"Private","expected_url":LINK}),
    );
    delta(&mut s, 41, json!([item("Desktop", "Old", 41)]));
    let status = get(&mut s, "status");
    assert_eq!(status["blocked"], 1);
    assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
    resolve(&mut s, json!({"choice":"phone"})).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["notes"],
        "Old\n\nPrivate"
    );
}

#[test]
fn matching_note_text_still_checks_the_link_and_review_can_remove_the_append() {
    let other = "https://example.test/other";
    for url in [LINK, other] {
        let mut s = append_by_link(linked(url, "Original\n\nPhone", 41));
        let status = get(&mut s, "status");
        assert_eq!(
            status["conflicts"].as_array().unwrap().len(),
            usize::from(url != LINK)
        );
        assert!(get(&mut s, "attempt").is_null());
    }
    let mut s = append_by_link(linked(other, "Original", 41));
    resolve(
        &mut s,
        json!({"choice":"edit","notes":"Original","title":"Combined"}),
    )
    .unwrap();
    let row = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(row["title"], "Combined");
    assert_eq!(row["notes"], "Original");
    // Restoring the current notes leaves an ordinary title-only change.
    let mut later = s.clone();
    delta(&mut later, 42, json!([linked(LINK, "New", 42)]));
    assert_eq!(get(&mut later, "status")["conflicts"], json!([]));
    assert_eq!(find(&mut later, TASK)["notes"], "New");
    assert_eq!(find(&mut later, TASK)["title"], "Combined");
    assert_eq!(
        attempt(&mut s)["body"]["steps"],
        json!([step(
            "update_task",
            json!({"id":TASK,"expected_revision":41,"title":"Combined"})
        )])
    );
}

#[test]
fn sparse_updates_do_not_cancel_a_later_explicit_reset_in_the_same_save() {
    let mut s = paired(json!([item("A", "Old", 40)]));
    call(
        &mut s,
        "edit",
        batch(json!([
            step("append_note", json!({"id":TASK,"text":"Draft"})),
            step(
                "update_task",
                json!({"id":TASK,"title":"Edited","notes":"Old","expected_revision":40})
            )
        ])),
    )
    .unwrap();
    delta(&mut s, 41, json!([item("A", "Old", 41)]));
    assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Old");
}

fn stale_note_delivery(s: &mut Value) {
    let first = attempt(s);
    assert_eq!(first, attempt(s));
    call(
        s,
        "receipt",
        json!({"operation_id":first["operation_id"],
        "error":Error::new("stale_head","Pull the latest changes.")}),
    )
    .unwrap();
}

#[test]
fn a_reviewed_note_guard_follows_the_remapped_item() {
    let mut s = append_by_link(linked("https://example.test/updated", "Desktop", 41));
    resolve(&mut s, json!({"choice":"edit","notes":"Rewritten"})).unwrap();
    let mut action: Action = parse(s["queue"][0].clone()).unwrap();
    let mut data: Data = parse(s["base"].clone()).unwrap();
    let next = Uuid::new_v4();
    let mut aliases = merge::Aliases::default();
    aliases.records.insert(data.items[0].id, next);
    action.remap(&aliases);
    data.items[0].id = next;
    let now = DateTime::from_timestamp_millis(NOW).unwrap();
    let send = action.body_for(&data, now, false).unwrap().unwrap();
    assert_eq!(send["steps"][0]["arguments"]["id"], json!(next));
    data.items[0].url = LINK.into();
    assert_eq!(
        action.body_for(&data, now, false).unwrap_err().code,
        "conflict"
    );
}

#[test]
fn a_reviewed_note_rewrite_remains_bound_to_the_link_across_retries() {
    let target = "https://example.test/other";
    let third = "https://example.test/third";
    let combined = "Original\n\nWording chosen for the reviewed page";
    for reviewed in [target, ""] {
        for rejected in [false, true] {
            let mut s = append_by_link(linked(reviewed, "Desktop", 41));
            resolve(&mut s, json!({"choice":"edit","notes":combined})).unwrap();
            assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], combined);
            if rejected {
                stale_note_delivery(&mut s);
            }
            delta(&mut s, 42, json!([linked(third, "Desktop", 42)]));
            let status = get(&mut s, "status");
            assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
            assert!(
                status["conflicts"][0]["reason"]
                    .as_str()
                    .unwrap()
                    .contains("link")
            );
            assert_eq!(
                status["conflicts"][0]["phone"]["items"][0]["notes"],
                combined
            );
            assert_eq!(get(&mut s, "snapshot")["items"][0]["notes"], "Desktop");
            assert!(get(&mut s, "attempt").is_null());

            // Even another decision keeps checking the newly accepted link.
            resolve(&mut s, json!({"choice":"phone"})).unwrap();
            let mut again = s.clone();
            delta(&mut again, 43, json!([linked(LINK, "Desktop", 43)]));
            assert_eq!(
                get(&mut again, "status")["conflicts"]
                    .as_array()
                    .unwrap()
                    .len(),
                1
            );
            let mut renamed = linked("https://EXAMPLE.test/third", "Desktop", 43);
            renamed["title"] = json!("Changed elsewhere");
            delta(&mut s, 43, json!([renamed]));
            assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
            let outgoing = attempt(&mut s);
            assert_eq!(
                outgoing["body"]["steps"],
                json!([step(
                    "update_task",
                    json!({"id":TASK,"expected_revision":43,"notes":combined})
                )])
            );
            let data = rules::apply(
                &parse(s["base"].clone()).unwrap(),
                DEVICE.parse().unwrap(),
                44,
                DateTime::from_timestamp_millis(NOW).unwrap(),
                "batch",
                outgoing["body"].clone(),
            )
            .unwrap();
            assert_eq!(data.items[0].notes, combined);
            assert_eq!(data.items[0].title, "Changed elsewhere");
            ack(&mut s, &outgoing, 44, true);
            delta(&mut s, 44, json!(data.items));
            assert_eq!(get(&mut s, "status")["pending"], 0);
        }
    }
}

#[test]
fn accepting_identical_notes_after_a_link_change_does_not_append_again() {
    let other = "https://example.test/other";
    for rejected in [false, true] {
        for extra in [false, true] {
            let mut s = paired(json!([linked(LINK, "Old", 40)]));
            let mut commands = vec![step(
                "append_note",
                json!({"id":TASK,"text":"Read","expected_url":LINK}),
            )];
            if extra {
                commands.push(step(
                    "set_starred",
                    json!({"id":TASK,"starred":true,"expected_revision":40}),
                ));
            }
            call(&mut s, "edit", batch(json!(commands))).unwrap();
            if rejected {
                stale_note_delivery(&mut s);
            }
            let same = "Old\n\nRead";
            delta(&mut s, 41, json!([linked(other, same, 41)]));
            assert_eq!(
                get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
                1
            );
            resolve(&mut s, json!({"choice":"phone"})).unwrap();
            let row = &get(&mut s, "snapshot")["items"][0];
            assert_eq!(row["notes"], same);
            assert_eq!(row["focus"], extra);
            assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
            if extra {
                let sent = attempt(&mut s);
                assert_eq!(
                    sent["body"]["steps"],
                    json!([step(
                        "set_starred",
                        json!({"id":TASK,"starred":true,"expected_revision":41})
                    )])
                );
                let data = rules::apply(
                    &parse(s["base"].clone()).unwrap(),
                    DEVICE.parse().unwrap(),
                    42,
                    DateTime::from_timestamp_millis(NOW).unwrap(),
                    "batch",
                    sent["body"].clone(),
                )
                .unwrap();
                assert_eq!(data.items[0].notes, same);
                assert!(data.items[0].focus);
            } else {
                assert_eq!(get(&mut s, "status")["pending"], 0);
                assert!(get(&mut s, "attempt").is_null());
            }
        }
    }
}
