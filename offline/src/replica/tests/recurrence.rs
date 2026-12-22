//! Completions recorded offline, then delivered late or alongside others.
use super::*;

pub(super) fn repeating(due: &str, rule: Value, revision: i64) -> Value {
    let mut item = item("Filter", "", revision);
    item["due"] = json!(due);
    item["due_repeat"] = rule;
    item
}

pub(super) fn monthly(due: &str, revision: i64) -> Value {
    repeating(due, json!({"every":"monthly","day":31}), revision)
}

pub(super) fn completed(due: &str, on: &str, next: &str) -> Value {
    json!({"id":OTHER,"due":due,"completed_on":on,"next_due":next})
}

pub(super) fn complete(s: &mut Value, extra: Value) -> Value {
    let mut args = json!({"id":TASK,"expected_revision":s["working"]["items"][0]["revision"]});
    args.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    edit(s, "complete_task", args)
}

fn pull(s: &mut Value, seq: i64, items: Value) {
    let after = s["after"].as_i64();
    call(s, "pull", feed(after, seq, items)).unwrap();
}

fn live(s: &mut Value) -> Value {
    get(s, "snapshot")["items"][0].clone()
}

fn keep(s: &mut Value, choice: &str) {
    let status = get(s, "status");
    let id = &status["conflicts"][0]["id"];
    let arg = json!({"id":id,"review_seq":status["generation"],"choice":choice});
    call(s, "resolve", arg).unwrap();
    assert_eq!(get(s, "status")["conflicts"], json!([]));
}

fn sent(s: &mut Value) -> Vec<Value> {
    attempt(s)["body"]["steps"].as_array().unwrap().clone()
}

#[test]
fn an_offline_completion_keeps_its_day_through_a_later_delivery() {
    let mut start = monthly("2026-12-31", 40);
    let mut s = paired(json!([start]));
    complete(&mut s, json!({}));
    let row = live(&mut s);
    assert_eq!(row["due"], "2027-01-31");
    assert_eq!(row["done"], false);
    assert_eq!(row["completions"][0]["completed_on"], "2027-01-01");
    // The outbox is rebuilt from the same action a month later.
    start["revision"] = json!(41);
    start["notes"] = json!("From desktop");
    let next = feed(Some(40), 41, json!([start]));
    let later = NOW + 30 * 86_400_000;
    let response = run(json!({"state":s,"op":"pull","arg":next,"now":later})).unwrap();
    s = response["state"].clone();
    let response = run(json!({"state":s,"op":"attempt","arg":{},"now":later})).unwrap();
    let message: Value = serde_json::from_str(response["result"].as_str().unwrap()).unwrap();
    assert_eq!(
        message["body"]["steps"],
        json!([step(
            "complete_task",
            json!({"id":TASK,"expected_revision":41,"occurrence":"2026-12-31",
                "completed_on":"2027-01-01","completion_id":row["completions"][0]["id"]})
        )])
    );
}

#[test]
fn the_phone_uses_the_planner_zone_for_today() {
    let mut start = feed(None, 40, json!([monthly("2026-12-31", 40)]));
    start["settings"]["zone"] = json!("America/New_York");
    let mut s = Value::Null;
    call(&mut s, "pull", start).unwrap();
    complete(&mut s, json!({}));
    assert_eq!(live(&mut s)["completions"][0]["completed_on"], "2026-12-31");
}

#[test]
fn earlier_steps_in_one_save_decide_the_captured_occurrence() {
    let mut s = paired(json!([item("Filter", "", 40)]));
    let edit = |name: &str, extra: Value| {
        let mut args = json!({"id":TASK,"expected_revision":40});
        args.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        step(name, args)
    };
    let save = batch(json!([
        edit(
            "set_due_date",
            json!({"due":"2026-12-30","due_repeat":{"every":"daily"}})
        ),
        edit("complete_task", json!({})),
        edit("complete_task", json!({"completed_on":"2026-12-31"})),
    ]));
    call(&mut s, "edit", save).unwrap();
    let steps = sent(&mut s);
    assert_eq!(steps[1]["arguments"]["occurrence"], "2026-12-30");
    assert_eq!(steps[1]["arguments"]["completed_on"], "2027-01-01");
    assert_eq!(steps[2]["arguments"]["occurrence"], "2026-12-31");
    assert_eq!(steps[2]["arguments"]["completed_on"], "2026-12-31");
    // An ordinary completion has no occurrence to record.
    let mut s = paired(json!([item("Once", "", 40)]));
    complete(&mut s, json!({}));
    assert_eq!(
        sent(&mut s)[0]["arguments"],
        json!({"id":TASK,"expected_revision":40})
    );
}

#[test]
fn one_occurrence_completed_on_two_devices_counts_once() {
    for (next, due) in [
        // The server only has this occurrence, or has already moved past it.
        (vec![], "2027-01-31"),
        (
            vec![
                json!({"id":PLAN,"due":"2027-01-31","completed_on":"2027-01-01","next_due":"2027-02-28"}),
            ],
            "2027-02-28",
        ),
    ] {
        let mut base = monthly("2026-12-31", 40);
        let mut s = paired(json!([base]));
        let args = json!({"id":TASK,"expected_revision":40});
        let mut title = args.clone();
        title["title"] = json!("Filter now");
        let save = batch(json!([
            step("update_task", title),
            step("complete_task", args)
        ]));
        call(&mut s, "edit", save).unwrap();
        let own = live(&mut s)["completions"][0]["id"].clone();
        // A later correction refers to the phone's own entry.
        let rev = live(&mut s)["revision"].clone();
        edit(
            &mut s,
            "update_completion",
            json!({"id":TASK,"expected_revision":rev,"completion_id":own,"completed_on":"2026-12-29"}),
        );
        base["revision"] = json!(41);
        base["due"] = json!(due);
        let mut history = vec![completed("2026-12-31", "2027-01-01", "2027-01-31")];
        history.extend(next.clone());
        base["completions"] = json!(history);
        pull(&mut s, 41, json!([base]));
        let row = live(&mut s);
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        assert_eq!(row["due"], due);
        assert_eq!(row["title"], "Filter now");
        assert_eq!(row["completions"].as_array().unwrap().len(), 1 + next.len());
        assert_eq!(row["completions"][0]["id"], OTHER);
        assert_eq!(row["completions"][0]["completed_on"], "2026-12-29");
        let message = attempt(&mut s);
        assert_eq!(message["body"]["steps"].as_array().unwrap().len(), 1);
        assert_eq!(message["body"]["steps"][0]["name"], "update_task");
        ack(&mut s, &message, 42, true);
        base["revision"] = json!(42);
        base["title"] = json!("Filter now");
        pull(&mut s, 42, json!([base]));
        assert_eq!(sent(&mut s)[0]["arguments"]["completion_id"], OTHER);
    }
}

#[test]
fn an_early_completion_onto_the_same_date_converges() {
    let rule = json!({"every":"after_completion","days":7});
    let mut base = repeating("2027-01-08", rule, 40);
    let mut s = paired(json!([base]));
    complete(&mut s, json!({}));
    assert_eq!(live(&mut s)["due"], "2027-01-08");
    // A second tap or a notification for the same occurrence adds nothing.
    complete(&mut s, json!({"occurrence":"2027-01-08"}));
    assert_eq!(get(&mut s, "status")["pending"], 1);
    base["revision"] = json!(41);
    base["completions"] = json!([completed("2027-01-08", "2027-01-01", "2027-01-08")]);
    pull(&mut s, 41, json!([base]));
    assert_eq!(live(&mut s)["completions"].as_array().unwrap().len(), 1);
    assert_eq!(get(&mut s, "status")["pending"], 0);
}

#[test]
fn different_dates_for_one_occurrence_need_a_decision() {
    for choice in ["phone", "server"] {
        for after in [false, true] {
            let (rule, server_due, phone_due) = if after {
                (
                    json!({"every":"after_completion","days":10}),
                    "2027-01-08",
                    "2027-01-11",
                )
            } else {
                (
                    json!({"every":"monthly","day":31}),
                    "2027-01-31",
                    "2027-01-31",
                )
            };
            let mut base = repeating("2026-12-31", rule, 40);
            let mut s = paired(json!([base]));
            complete(&mut s, json!({}));
            base["revision"] = json!(41);
            base["due"] = json!(server_due);
            base["completions"] = json!([completed("2026-12-31", "2026-12-29", server_due)]);
            pull(&mut s, 41, json!([base]));
            let status = get(&mut s, "status");
            assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
            assert!(
                status["conflicts"][0]["fields"]
                    .as_array()
                    .unwrap()
                    .contains(&json!(format!("{TASK}/completion/2026-12-31/0")))
            );
            assert_eq!(live(&mut s)["completions"].as_array().unwrap().len(), 1);
            assert!(get(&mut s, "attempt").is_null());
            keep(&mut s, choice);
            let row = live(&mut s);
            assert_eq!(row["completions"].as_array().unwrap().len(), 1);
            if choice == "server" {
                assert_eq!(row["due"], server_due);
                assert_eq!(get(&mut s, "status")["pending"], 0);
            } else {
                assert_eq!(row["due"], phone_due);
                assert_eq!(row["completions"][0]["completed_on"], "2027-01-01");
                assert_eq!(
                    sent(&mut s),
                    [step(
                        "update_completion",
                        json!({"id":TASK,"expected_revision":41,"completion_id":OTHER,"completed_on":"2027-01-01"})
                    )]
                );
            }
        }
    }
}

#[test]
fn keeping_a_completion_restores_the_deadline_it_settled() {
    let changes = [
        json!({"due":"2027-01-15","due_repeat":{"every":"monthly","day":15}}),
        json!({"due":"2027-01-15","due_repeat":null}),
        json!({"due":null,"due_repeat":null}),
        json!({"due":null,"due_repeat":null,"done":true}),
        json!({"due_repeat":{"every":"after_completion","days":3}}),
    ];
    for change in changes {
        let mut base = monthly("2026-12-31", 40);
        let mut s = paired(json!([base]));
        complete(&mut s, json!({}));
        let phone = live(&mut s);
        base["revision"] = json!(41);
        base.as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        pull(&mut s, 41, json!([base]));
        keep(&mut s, "phone");
        let row = live(&mut s);
        for key in ["due", "due_repeat", "completions", "done"] {
            assert_eq!(row[key], phone[key], "{change} {key}");
        }
    }
    // An ordinary completion wins over a repeat added elsewhere.
    let mut base = item("Once", "", 40);
    base["due"] = json!("2026-12-31");
    let mut s = paired(json!([base]));
    complete(&mut s, json!({}));
    pull(&mut s, 41, json!([monthly("2026-12-31", 41)]));
    keep(&mut s, "phone");
    let row = live(&mut s);
    assert_eq!(
        (&row["done"], &row["due_repeat"]),
        (&json!(true), &Value::Null)
    );
    assert_eq!(row["completions"], json!([]));
}

#[test]
fn a_reverted_completion_meets_a_newer_one() {
    let mut base = monthly("2027-01-31", 40);
    base["completions"] = json!([completed("2026-12-31", "2026-12-31", "2027-01-31")]);
    let mut s = paired(json!([base]));
    edit(
        &mut s,
        "reopen_task",
        json!({"id":TASK,"expected_revision":40}),
    );
    let phone = live(&mut s);
    assert_eq!(
        (&phone["due"], &phone["completions"]),
        (&json!("2026-12-31"), &json!([]))
    );
    base["revision"] = json!(41);
    base["due"] = json!("2027-02-28");
    base["completions"].as_array_mut().unwrap().push(
        json!({"id":PLAN,"due":"2027-01-31","completed_on":"2027-01-01","next_due":"2027-02-28"}),
    );
    pull(&mut s, 41, json!([base]));
    assert_eq!(live(&mut s)["due"], "2027-02-28");
    keep(&mut s, "phone");
    let row = live(&mut s);
    assert_eq!(row["due"], "2026-12-31");
    // Only the entry the phone reopened goes. The other device's stays.
    assert_eq!(row["completions"].as_array().unwrap().len(), 1);
    assert_eq!(row["completions"][0]["id"], PLAN);
}

fn entry(id: &str, due: &str, on: &str, next: &str) -> Value {
    json!({"id":id,"due":due,"completed_on":on,"next_due":next})
}

/// January and February are settled. The second completion can be reversed.
fn twice() -> Value {
    let mut base = monthly("2027-02-28", 40);
    base["done"] = json!(false);
    base["completions"] = json!([
        entry(OTHER, "2026-12-31", "2026-12-30", "2027-01-31"),
        entry(PLAN, "2027-01-31", "2027-01-01", "2027-02-28"),
    ]);
    base
}

fn save(s: &mut Value, title: Option<&str>, names: &[&str]) {
    let args = json!({"id":TASK,"expected_revision":s["working"]["items"][0]["revision"]});
    let mut steps: Vec<_> = names.iter().map(|name| step(name, args.clone())).collect();
    if let Some(title) = title {
        let mut args = args;
        args["title"] = json!(title);
        steps.insert(0, step("update_task", args));
    }
    call(s, "edit", batch(json!(steps))).unwrap();
}

#[test]
fn reopening_never_reaches_a_different_completion() {
    // The desktop has already removed the entry the phone reopened.
    for reviewed in [false, true] {
        let mut base = twice();
        let mut s = paired(json!([base]));
        save(&mut s, reviewed.then_some("From phone"), &["reopen_task"]);
        base["revision"] = json!(41);
        base["completions"].as_array_mut().unwrap().pop();
        if reviewed {
            base["title"] = json!("From desktop");
        }
        pull(&mut s, 41, json!([base]));
        if reviewed {
            keep(&mut s, "phone");
        }
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        let row = live(&mut s);
        assert_eq!(row["due"], "2027-01-31");
        assert_eq!(row["due_repeat"], json!({"every":"monthly","day":31}));
        assert_eq!(row["completions"], base["completions"]);
        assert_eq!(
            sent(&mut s).last().unwrap(),
            &step(
                "set_due_date",
                json!({"id":TASK,"expected_revision":41,"due":"2027-01-31",
                    "due_repeat":{"every":"monthly","day":31}})
            )
        );
    }

    // Both reversals in one save still reach their own entries.
    let mut base = twice();
    let mut s = paired(json!([base]));
    save(&mut s, None, &["reopen_task", "reopen_task"]);
    base["revision"] = json!(41);
    base["completions"].as_array_mut().unwrap().pop();
    pull(&mut s, 41, json!([base]));
    let row = live(&mut s);
    assert_eq!(
        (&row["due"], &row["completions"]),
        (&json!("2026-12-31"), &json!([]))
    );
}

#[test]
fn reopening_meets_a_stopped_or_moved_repeat() {
    for (change, choice) in [
        (json!({"due_repeat":null}), "phone"),
        (json!({"due_repeat":null}), "server"),
        (json!({"due_repeat":null,"done":true}), "phone"),
        (
            json!({"due":"2027-03-05","due_repeat":{"every":"weekly"}}),
            "phone",
        ),
    ] {
        let mut base = twice();
        let mut s = paired(json!([base]));
        save(&mut s, None, &["reopen_task"]);
        let phone = live(&mut s);
        base["revision"] = json!(41);
        base.as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        pull(&mut s, 41, json!([base]));
        keep(&mut s, choice);
        let row = live(&mut s);
        let wanted = if choice == "phone" { &phone } else { &base };
        for key in ["done", "due", "due_repeat", "completions"] {
            assert_eq!(row[key], wanted[key], "{change} {choice} {key}");
        }
    }

    // An early completion left the deadline alone, so reversing it keeps the
    // date the desktop has chosen since.
    let mut base = repeating(
        "2027-01-08",
        json!({"every":"after_completion","days":7}),
        40,
    );
    base["completions"] = json!([entry(OTHER, "2027-01-08", "2027-01-01", "2027-01-08")]);
    let mut s = paired(json!([base]));
    save(&mut s, None, &["reopen_task"]);
    base["revision"] = json!(41);
    base["due"] = json!("2027-01-20");
    pull(&mut s, 41, json!([base]));
    let row = live(&mut s);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(
        (&row["due"], &row["completions"]),
        (&json!("2027-01-20"), &json!([]))
    );
    assert_eq!(sent(&mut s)[0]["name"], "delete_completion");
}

#[test]
fn a_matching_completion_leaves_the_next_one_alone() {
    // One day early, the next deadline can land on the date just settled.
    let mut base = repeating(
        "2027-01-08",
        json!({"every":"after_completion","days":7}),
        40,
    );
    let mut s = paired(json!([base]));
    save(&mut s, Some("Filter now"), &["complete_task"]);
    base["revision"] = json!(41);
    base["due"] = json!("2027-01-09");
    base["completions"] = json!([
        entry(OTHER, "2027-01-08", "2027-01-01", "2027-01-08"),
        entry(PLAN, "2027-01-08", "2027-01-02", "2027-01-09"),
    ]);
    pull(&mut s, 41, json!([base]));
    let row = live(&mut s);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(row["title"], "Filter now");
    assert_eq!(row["due"], "2027-01-09");
    assert_eq!(row["completions"], base["completions"]);
    let steps = sent(&mut s);
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0]["name"], "update_task");
}

/// Both devices start repeating the same task and complete its first deadline.
/// `days` is how far the desktop has moved on since.
fn started(days: usize, rule: Value) -> Value {
    let dates = ["2027-01-01", "2027-01-02", "2027-01-03"];
    let mut desktop = repeating(dates[days], rule, 41);
    desktop["completions"] = json!(
        [OTHER, PLAN][..days]
            .iter()
            .enumerate()
            .map(|(n, id)| entry(id, dates[n], "2027-01-01", dates[n + 1]))
            .collect::<Vec<_>>()
    );
    desktop
}

fn start_and_complete(s: &mut Value, title: Option<&str>, rule: Value, together: bool) {
    let revision = s["working"]["items"][0]["revision"].clone();
    let args = json!({"id":TASK,"expected_revision":revision});
    let mut steps = Vec::new();
    if let Some(title) = title {
        let mut args = args.clone();
        args["title"] = json!(title);
        steps.push(step("update_task", args));
    }
    let mut due = args.clone();
    due["due"] = json!("2027-01-01");
    due["due_repeat"] = rule;
    steps.push(step("set_due_date", due));
    if together {
        steps.push(step("complete_task", args));
    }
    call(s, "edit", batch(json!(steps))).unwrap();
    if !together {
        complete(s, json!({}));
    }
}

#[test]
fn starting_and_completing_a_repeat_on_two_devices_keeps_the_later_deadline() {
    let daily = json!({"every":"daily"});
    for together in [true, false] {
        for days in [1, 2] {
            for reviewed in [false, true] {
                let mut s = paired(json!([item("Filter", "", 40)]));
                start_and_complete(&mut s, Some("From phone"), daily.clone(), together);
                let mut desktop = started(days, daily.clone());
                if reviewed {
                    desktop["title"] = json!("From desktop");
                }
                pull(&mut s, 41, json!([desktop]));
                if reviewed {
                    keep(&mut s, "phone");
                }
                let case = format!("together {together}, days {days}, reviewed {reviewed}");
                assert_eq!(get(&mut s, "status")["conflicts"], json!([]), "{case}");
                let row = live(&mut s);
                assert_eq!(row["title"], "From phone", "{case}");
                for key in ["due", "due_repeat", "completions"] {
                    assert_eq!(row[key], desktop[key], "{case} {key}");
                }
                let steps = sent(&mut s);
                assert_eq!(steps.len(), 1, "{case}");
                assert_eq!(steps[0]["name"], "update_task", "{case}");
            }
        }
    }
}

#[test]
fn different_new_rules_need_a_decision_and_keep_one_completion() {
    for together in [true, false] {
        for choice in ["phone", "server"] {
            let mut s = paired(json!([item("Filter", "", 40)]));
            start_and_complete(&mut s, None, json!({"every":"weekly"}), together);
            let phone = live(&mut s);
            let desktop = started(1, json!({"every":"daily"}));
            pull(&mut s, 41, json!([desktop]));
            assert_eq!(live(&mut s)["due"], desktop["due"]);
            keep(&mut s, choice);
            let row = live(&mut s);
            let wanted = if choice == "phone" { &phone } else { &desktop };
            assert_eq!(row["due"], wanted["due"], "{together} {choice}");
            assert_eq!(row["due_repeat"], wanted["due_repeat"]);
            assert_eq!(row["completions"].as_array().unwrap().len(), 1);
            assert_eq!(row["completions"][0]["id"], OTHER);
        }
    }
}

#[test]
fn an_ambiguous_occurrence_adds_an_entry_after_review() {
    let mut base = repeating(
        "2027-01-08",
        json!({"every":"after_completion","days":7}),
        40,
    );
    let mut s = paired(json!([base]));
    save(&mut s, None, &["complete_task"]);
    let own = live(&mut s)["completions"][0].clone();
    base["revision"] = json!(41);
    base["due"] = json!("2027-01-10");
    base["completions"] = json!([
        entry(OTHER, "2027-01-08", "2027-01-02", "2027-01-09"),
        entry(PLAN, "2027-01-08", "2027-01-03", "2027-01-10"),
    ]);
    pull(&mut s, 41, json!([base]));
    assert_eq!(live(&mut s)["completions"], base["completions"]);
    assert!(get(&mut s, "attempt").is_null());
    keep(&mut s, "phone");
    let row = live(&mut s);
    base["completions"].as_array_mut().unwrap().push(own);
    assert_eq!(row["completions"], base["completions"]);
    assert_eq!(row["due"], "2027-01-08");
}

#[test]
fn removals_name_the_entry_when_deadlines_repeat() {
    let mut base = repeating(
        "2027-01-09",
        json!({"every":"after_completion","days":7}),
        40,
    );
    base["completions"] = json!([
        entry(OTHER, "2027-01-08", "2027-01-01", "2027-01-08"),
        entry(PLAN, "2027-01-08", "2027-01-02", "2027-01-09"),
    ]);
    let forget = |id: &str| json!({"id":TASK,"expected_revision":40,"completion_id":id});
    // Each device removes a different entry.
    let mut s = paired(json!([base]));
    edit(&mut s, "delete_completion", forget(PLAN));
    let mut desktop = base.clone();
    desktop["revision"] = json!(41);
    desktop["completions"].as_array_mut().unwrap().remove(0);
    pull(&mut s, 41, json!([desktop]));
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(live(&mut s)["completions"], json!([]));
    assert_eq!(sent(&mut s)[0]["arguments"]["completion_id"], PLAN);

    // Removing the same entry twice leaves only the phone's other edit.
    let mut s = paired(json!([base]));
    let both = batch(json!([
        step(
            "update_task",
            json!({"id":TASK,"expected_revision":40,"title":"Filter now"})
        ),
        step("delete_completion", forget(OTHER)),
    ]));
    call(&mut s, "edit", both).unwrap();
    pull(&mut s, 41, json!([desktop]));
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(live(&mut s)["completions"], desktop["completions"]);
    assert_eq!(sent(&mut s).len(), 1);

    // Correcting one entry while the desktop removes the other.
    let mut s = paired(json!([base]));
    let mut fix = forget(PLAN);
    fix["completed_on"] = json!("2026-12-31");
    edit(&mut s, "update_completion", fix);
    let mut moved = desktop.clone();
    moved["notes"] = json!("From desktop");
    pull(&mut s, 41, json!([moved]));
    let row = live(&mut s);
    assert_eq!(row["completions"].as_array().unwrap().len(), 1);
    assert_eq!(row["completions"][0]["completed_on"], "2026-12-31");
}

#[test]
fn a_correction_waits_for_the_completion_it_belongs_to() {
    let mut base = monthly("2026-12-31", 40);
    let mut s = paired(json!([base]));
    complete(&mut s, json!({}));
    let row = live(&mut s);
    edit(
        &mut s,
        "update_completion",
        json!({"id":TASK,"expected_revision":row["revision"],
            "completion_id":row["completions"][0]["id"],"completed_on":"2026-12-30"}),
    );
    base["revision"] = json!(41);
    base["due"] = json!("2027-01-31");
    base["completions"] = json!([completed("2026-12-31", "2026-12-29", "2027-01-31")]);
    pull(&mut s, 41, json!([base]));
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
    assert_eq!(status["blocked"], 1);
    keep(&mut s, "phone");
    let row = live(&mut s);
    assert_eq!(row["completions"].as_array().unwrap().len(), 1);
    assert_eq!(row["completions"][0]["id"], OTHER);
    assert_eq!(row["completions"][0]["completed_on"], "2026-12-30");
}

#[test]
fn a_correction_of_a_removed_completion_keeps_a_way_out() {
    for choice in ["server", "copy"] {
        let base = twice();
        let mut s = paired(json!([base]));
        let args = json!({"id":TASK,"expected_revision":s["working"]["items"][0]["revision"]});
        let (mut title, mut fix) = (args.clone(), args);
        title["title"] = json!("Phone title");
        fix["completion_id"] = json!(PLAN);
        fix["completed_on"] = json!("2026-12-28");
        let steps = json!([step("update_task", title), step("update_completion", fix)]);
        call(&mut s, "edit", batch(steps)).unwrap();
        let mut desktop = base.clone();
        desktop["revision"] = json!(41);
        desktop["completions"] = json!([base["completions"][0]]);
        pull(&mut s, 41, json!([desktop]));
        let status = get(&mut s, "status");
        let conflict = &status["conflicts"][0];
        assert!(
            conflict["fields"]
                .as_array()
                .unwrap()
                .contains(&json!(format!("{TASK}/completion/{PLAN}")))
        );
        // Applying it has nothing to correct. A refusal keeps the review.
        for refused in ["phone", "edit"] {
            let before = s.clone();
            let arg = json!({"id":conflict["id"],"review_seq":status["generation"],
                "choice":refused,"title":"Combined"});
            assert_eq!(call(&mut s, "resolve", arg).unwrap_err().code, "not_found");
            assert_eq!(s, before);
        }
        keep(&mut s, choice);
        let rows = get(&mut s, "snapshot")["items"].clone();
        let original = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["id"] == TASK)
            .unwrap();
        assert_eq!(original["completions"], desktop["completions"]);
        assert_eq!(original["due"], "2027-02-28");
        let copies: Vec<_> = rows
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["id"] != TASK)
            .collect();
        if choice == "server" {
            assert!(copies.is_empty());
            assert_eq!(get(&mut s, "status")["pending"], 0);
        } else {
            assert_eq!(copies.len(), 1);
            assert_eq!(copies[0]["title"], "Phone title");
            assert_eq!(copies[0]["completions"][1]["completed_on"], "2026-12-28");
            assert_eq!(copies[0]["due_repeat"], base["due_repeat"]);
        }
    }
}

#[test]
fn undo_restores_the_deadline_before_and_after_delivery() {
    for delivered in [false, true] {
        let mut base = monthly("2026-12-31", 40);
        let mut s = paired(json!([base]));
        let id = complete(&mut s, json!({}));
        if delivered {
            let message = attempt(&mut s);
            ack(&mut s, &message, 41, true);
            base = live(&mut s);
            base["revision"] = json!(41);
            pull(&mut s, 41, json!([base]));
        }
        undo(&mut s, id).unwrap();
        let row = live(&mut s);
        assert_eq!(
            (&row["due"], &row["completions"]),
            (&json!("2026-12-31"), &json!([]))
        );
        assert_eq!(get(&mut s, "status")["pending"], i64::from(delivered));
    }
}

#[test]
fn unrelated_changes_merge_around_a_completion() {
    let mut base = monthly("2026-12-31", 40);
    base["completions"] =
        json!([{"id":PLAN,"due":"2026-11-30","completed_on":"2026-11-30","next_due":"2026-12-31"}]);
    let mut s = paired(json!([base]));
    complete(&mut s, json!({}));
    base["revision"] = json!(41);
    base["notes"] = json!("Order two");
    base["completions"][0]["completed_on"] = json!("2026-11-28");
    pull(&mut s, 41, json!([base]));
    let row = live(&mut s);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(row["notes"], "Order two");
    assert_eq!(row["completions"][0]["completed_on"], "2026-11-28");
    assert_eq!(row["due"], "2027-01-31");
}

#[test]
fn history_survives_a_first_import_and_a_saved_copy() {
    let mut s = Value::Null;
    call(&mut s, "init", json!({"zone":"UTC"})).unwrap();
    let list = s["working"]["lists"][0]["id"].clone();
    edit(
        &mut s,
        "create_task",
        json!({"id":TASK,"list_id":list,"title":"Filter","due":"2026-12-31",
            "due_repeat":{"every":"after_completion","days":90}}),
    );
    complete(&mut s, json!({}));
    let phone = live(&mut s);
    assert_eq!(phone["due"], "2027-04-01");
    let mut arg = json!({"remote":feed(None, 40, json!([])),"choices":{list.as_str().unwrap():{"target":LIST}}});
    arg["stamp"] = call(&mut s, "preview", arg.clone()).unwrap()["stamp"].clone();
    call(&mut s, "import", arg).unwrap();
    let body = attempt(&mut s)["body"]["items"][0].clone();
    assert_eq!(body["completions"], phone["completions"]);
    assert_eq!(body["due_repeat"], phone["due_repeat"]);

    let mut s = paired(json!([monthly("2026-12-31", 40)]));
    complete(&mut s, json!({}));
    let mut gone = feed(Some(40), 41, json!([]));
    gone["removed"]["items"] = json!([TASK]);
    call(&mut s, "pull", gone).unwrap();
    keep(&mut s, "copy");
    assert_eq!(live(&mut s)["completions"].as_array().unwrap().len(), 1);
}

/// A saved plan exactly as the previous version wrote it.
pub(super) fn previous() -> Value {
    let old = |due: &str, monthly: bool, anchor: Value, revision: i64| {
        json!({"id":TASK,"revision":revision,"title":"Rent","list":LIST,"order":0,"tags":[],
            "plans":[{"id":PLAN,"revision":revision,"day":"2027-01-31","start":540,"minutes":30,
                "order":0,"finished":false,"alert":"","carry":null,"repeat":"monthly",
                "month_anchor":31,"until":null,"skip":[]}],
            "event":false,"done":false,"focus":false,"due":due,"due_alert":"","monthly":monthly,
            "month_anchor":anchor,"notes":"","url":"","timing":""})
    };
    let data = |items: Value| {
        json!({"lists":[{"id":LIST,"revision":1,"name":"Inbox","order":0,"color":""}],
            "tags":[],"views":[],"items":items,"settings":{"zone":"UTC"}})
    };
    let part = |item: Value| json!({"lists":[],"tags":[],"views":[],"items":[item],"settings":{"zone":"UTC"}});
    let before = old("2027-01-31", false, Value::Null, 40);
    let repeat = old("2027-01-31", true, json!(31), 41);
    let done = old("2027-02-28", true, json!(31), 42);
    let action = |id: u128, step: Value, before: &Value, after: &Value| {
        json!({"id":Uuid::from_u128(id),"action":"batch","body":{"guard":[],"steps":[step]},
            "before":part(before.clone()),"proposed":part(after.clone()),
            "conflict":null,"blocked_by":null})
    };
    let first = action(
        100,
        step(
            "set_due_date",
            json!({"id":TASK,"expected_revision":40,"due":"2027-01-31","monthly":true}),
        ),
        &before,
        &repeat,
    );
    let second = action(
        101,
        step("complete_task", json!({"id":TASK,"expected_revision":41})),
        &repeat,
        &done,
    );
    json!({"version":1,"device_id":DEVICE,"epoch":EPOCH,"format":6,"after":40,"generation":42,
        "base":data(json!([before])),"recovery":null,"working":data(json!([done])),
        "queue":[first,second],
        "flight":{"action_id":Uuid::from_u128(100),"operation_id":OTHER,
            "bytes":"{\"protocol\":2,\"exact\":true}","accepted":null},
        "undo":{"action":second,"operation_id":null},
        "receipts":{(Uuid::from_u128(101).to_string()):{"input":"x","result":{"seq":42,"undoable":true}}}})
}

#[test]
fn a_plan_from_the_previous_version_keeps_unsent_work() {
    let old = previous();
    let mut s = old.clone();
    // Reading converts in memory and leaves the stored bytes alone.
    let row = live(&mut s);
    assert_eq!(s, old);
    assert_eq!(row["due"], "2027-02-28");
    assert_eq!(row["due_repeat"], json!({"every":"monthly","day":31}));
    assert_eq!(row["completions"], json!([]));
    assert_eq!(row["plans"][0]["month_anchor"], 31);
    let status = get(&mut s, "status");
    assert_eq!(
        (&status["pending"], &status["in_flight"]),
        (&json!(2), &json!(true))
    );
    // An outstanding delivery is retried with the bytes it was sent with.
    assert_eq!(
        get(&mut s, "attempt"),
        json!("{\"protocol\":2,\"exact\":true}")
    );
    let refused = json!({"operation_id":OTHER,"error":Error::new("wrong_format","Update")});
    call(&mut s, "receipt", refused).unwrap();
    assert_eq!(s["version"], 2);
    assert_eq!(s["receipts"], old["receipts"]);

    let mut server = item("Rent", "", 40);
    server["due"] = json!("2027-01-31");
    server["plans"] = old["base"]["items"][0]["plans"].clone();
    let mut full = feed(None, 43, json!([server]));
    full["alarm_seq"] = json!(43);
    call(&mut s, "pull", full).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(live(&mut s)["due"], "2027-02-28");
    let message = attempt(&mut s);
    assert_eq!(message["protocol"], SYNC_PROTOCOL);
    assert_eq!(
        message["body"]["steps"],
        json!([step(
            "set_due_date",
            json!({"id":TASK,"expected_revision":40,"due":"2027-01-31","due_repeat":{"every":"monthly"}})
        )])
    );
    ack(&mut s, &message, 44, true);
    server["revision"] = json!(44);
    server["due_repeat"] = json!({"every":"monthly","day":31});
    pull(&mut s, 44, json!([server]));
    // Its completion advances the deadline without a made-up history entry.
    assert_eq!(sent(&mut s)[0]["name"], "set_due_date");
    let row = live(&mut s);
    assert_eq!(row["due"], "2027-02-28");
    assert_eq!(row["due_repeat"], json!({"every":"monthly","day":31}));
    assert_eq!(row["completions"], json!([]));
}

#[test]
fn previous_undo_conflicts_and_detached_copies_still_work() {
    let mut s = previous();
    s["flight"] = Value::Null;
    let undone = undo(&mut s, json!(Uuid::from_u128(101)));
    undone.unwrap();
    assert_eq!(live(&mut s)["due"], "2027-01-31");

    let mut s = previous();
    s["flight"] = Value::Null;
    s["queue"][0]["conflict"] = json!(conflict("Changed"));
    s["queue"][1]["blocked_by"] = json!(Uuid::from_u128(100));
    get(&mut s, "detach");
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"].as_array().unwrap().len(), 2);
    assert_eq!(
        status["conflicts"][1]["phone"]["items"][0]["due_repeat"],
        json!({"every":"monthly","day":31})
    );
    assert!(s["recovery"]["items"][0].get("monthly").is_none());

    // An unsent first import carries whole tasks in its body.
    let mut s = previous();
    let items = s["working"]["items"].clone();
    s["queue"] = json!([{"id":Uuid::from_u128(102),"action":"import",
        "body":{"lists":[],"tags":[],"views":[],"items":items,"settings":{}},
        "before":{"lists":s["base"]["lists"],"tags":[],"views":[],"items":[],"settings":{"zone":"UTC"}},
        "proposed":{"lists":s["base"]["lists"],"tags":[],"views":[],"items":items,"settings":{"zone":"UTC"}},
        "conflict":null,"blocked_by":null}]);
    s["base"]["items"] = json!([]);
    s["flight"] = Value::Null;
    s["undo"] = Value::Null;
    let body = attempt(&mut s)["body"]["items"][0].clone();
    assert_eq!(body["due_repeat"], json!({"every":"monthly","day":31}));
    assert!(body.get("monthly").is_none());

    // Only the known previous version converts.
    for version in [0, 3] {
        let mut s = previous();
        s["version"] = json!(version);
        assert_eq!(
            call(&mut s, "status", json!({})).unwrap_err().code,
            "invalid_record"
        );
    }
}

#[test]
fn an_older_server_is_named_before_its_records_are_read() {
    let mut s = paired(json!([]));
    let mut old = feed(
        Some(40),
        41,
        json!([{"id":TASK,"revision":41,"title":"A","list":LIST,"monthly":true}]),
    );
    old["protocol"] = json!(2);
    let error = call(&mut s, "pull", old).unwrap_err();
    assert_eq!(error.code, "wrong_format");
    assert!(error.message.contains("server"));
}
