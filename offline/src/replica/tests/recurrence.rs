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
        assert_eq!(conflict["limit"], "removed");
        for refused in ["phone", "edit"] {
            let before = s.clone();
            let arg = json!({"id":conflict["id"],"review_seq":status["generation"],
                "choice":refused,"title":"Combined"});
            assert_eq!(call(&mut s, "resolve", arg).unwrap_err().code, "conflict");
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

/// Done on January 10 with a deadline that counts seven days from it.
fn counted() -> Value {
    let mut base = repeating(
        "2027-01-17",
        json!({"every":"after_completion","days":7}),
        40,
    );
    base["done"] = json!(false);
    base["completions"] = json!([entry(OTHER, "2027-01-10", "2027-01-10", "2027-01-17")]);
    base
}

/// Move the deadline to January 20 and correct the completion to January 1,
/// in one save or two. Moving it first keeps the date the entry led to.
fn move_and_correct(s: &mut Value, move_first: bool, together: bool) {
    let mut names = ["set_due_date", "update_completion"];
    if !move_first {
        names.reverse();
    }
    let mut steps = Vec::new();
    for name in names {
        let revision = s["working"]["items"][0]["revision"].clone();
        let mut args = json!({"id":TASK,"expected_revision":revision});
        if name == "set_due_date" {
            args["due"] = json!("2027-01-20");
        } else {
            args["completion_id"] = json!(OTHER);
            args["completed_on"] = json!("2027-01-01");
        }
        steps.push(step(name, args));
        if !together {
            call(s, "edit", batch(json!(steps))).unwrap();
            steps.clear();
        }
    }
    if together {
        call(s, "edit", batch(json!(steps))).unwrap();
    }
}

#[test]
fn equal_dates_that_led_to_different_deadlines_need_a_decision() {
    for move_first in [true, false] {
        for together in [true, false] {
            for choice in ["phone", "server", "copy"] {
                let label = format!("{move_first} {together} {choice}");
                let (mine, theirs) = if move_first {
                    ("2027-01-17", "2027-01-08")
                } else {
                    ("2027-01-08", "2027-01-17")
                };
                let mut s = paired(json!([counted()]));
                move_and_correct(&mut s, move_first, together);
                let phone = live(&mut s);
                assert_eq!(phone["due"], "2027-01-20");
                assert_eq!(phone["completions"][0]["next_due"], mine, "{label}");
                let mut desktop = counted();
                desktop["revision"] = json!(41);
                desktop["due"] = json!("2027-01-20");
                desktop["completions"] = json!([entry(OTHER, "2027-01-10", "2027-01-01", theirs)]);
                pull(&mut s, 41, json!([desktop]));
                let status = get(&mut s, "status");
                assert_eq!(status["conflicts"].as_array().unwrap().len(), 1, "{label}");
                assert!(
                    status["conflicts"][0]["fields"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(format!("{TASK}/completion/{OTHER}")))
                );
                // Each save that disagrees is a decision of its own.
                while !get(&mut s, "status")["conflicts"]
                    .as_array()
                    .unwrap()
                    .is_empty()
                {
                    let status = get(&mut s, "status");
                    let arg = json!({"id":status["conflicts"][0]["id"],
                        "review_seq":status["generation"],"choice":choice});
                    call(&mut s, "resolve", arg).unwrap();
                }
                let rows = get(&mut s, "snapshot")["items"].clone();
                let find = |same: bool| {
                    let rows = rows.as_array().unwrap();
                    rows.iter().find(|i| (i["id"] == TASK) == same).cloned()
                };
                let original = find(true).unwrap();
                assert_eq!(original["due"], "2027-01-20", "{label}");
                assert_eq!(original["due_repeat"], desktop["due_repeat"]);
                assert_eq!(original["completions"][0]["completed_on"], "2027-01-01");
                let kept = if choice == "phone" { mine } else { theirs };
                assert_eq!(original["completions"][0]["next_due"], kept, "{label}");
                if choice == "server" {
                    assert_eq!(get(&mut s, "status")["pending"], 0);
                }
                if choice == "copy" {
                    let copy = find(false).unwrap();
                    assert_eq!(copy["completions"][0]["completed_on"], "2027-01-01");
                    assert_eq!(copy["completions"][0]["next_due"], mine, "{label}");
                }
            }
        }
    }
}

#[test]
fn an_identical_correction_and_move_still_converge() {
    for move_first in [true, false] {
        let mut s = paired(json!([counted()]));
        move_and_correct(&mut s, move_first, true);
        let mut desktop = live(&mut s);
        desktop["revision"] = json!(41);
        pull(&mut s, 41, json!([desktop]));
        let status = get(&mut s, "status");
        assert_eq!(status["conflicts"], json!([]));
        assert_eq!(status["pending"], 0);
    }
}

#[test]
fn a_correction_never_counts_from_a_deadline_the_phone_did_not_show() {
    // The deadline was moved before both devices went their own way, so a
    // correction left it alone. The desktop then moved it back.
    let mut base = counted();
    base["due"] = json!("2027-01-20");
    let mut s = paired(json!([base]));
    let revision = s["working"]["items"][0]["revision"].clone();
    edit(
        &mut s,
        "update_completion",
        json!({"id":TASK,"expected_revision":revision,"completion_id":OTHER,"completed_on":"2027-01-01"}),
    );
    let mut desktop = counted();
    desktop["revision"] = json!(41);
    pull(&mut s, 41, json!([desktop]));
    assert_eq!(
        get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
        1
    );
    keep(&mut s, "phone");
    let row = live(&mut s);
    assert_eq!(row["completions"][0]["completed_on"], "2027-01-01");
    assert_eq!(row["completions"][0]["next_due"], "2027-01-17");
    // Only the desktop chose a deadline.
    assert_eq!(row["due"], "2027-01-17");
}

#[test]
fn a_later_completion_on_the_server_limits_what_can_be_kept() {
    let later = entry(PLAN, "2027-01-20", "2027-01-20", "2027-01-27");
    // The phone corrects January 10 to January 1 and moves the deadline to
    // January 20. The desktop has completed January 20 since. Once a later
    // completion decides the deadline, the date an entry led to is fixed.
    for (move_first, on, next, limited) in [
        (true, "2027-01-01", "2027-01-08", true),
        (false, "2027-01-01", "2027-01-17", true),
        (false, "2027-01-10", "2027-01-17", true),
        (true, "2027-01-10", "2027-01-17", false),
    ] {
        let label = format!("{move_first} {on} {next}");
        let mut desktop = counted();
        desktop["revision"] = json!(41);
        desktop["due"] = json!("2027-01-27");
        desktop["completions"] = json!([entry(OTHER, "2027-01-10", on, next), later]);
        for choice in ["phone", "edit", "server", "copy"] {
            let mut s = paired(json!([counted()]));
            move_and_correct(&mut s, move_first, true);
            let phone = live(&mut s);
            pull(&mut s, 41, json!([desktop]));
            let status = get(&mut s, "status");
            let conflict = &status["conflicts"][0];
            let limit = if limited {
                json!("superseded")
            } else {
                Value::Null
            };
            assert_eq!(conflict["limit"], limit, "{label}");
            let mut arg =
                json!({"id":conflict["id"],"review_seq":status["generation"],"choice":choice});
            if choice == "edit" {
                arg["title"] = json!("Combined");
            }
            let applies = matches!(choice, "phone" | "edit");
            if limited && applies {
                let before = s.clone();
                assert_eq!(call(&mut s, "resolve", arg).unwrap_err().code, "conflict");
                assert_eq!(s, before);
                continue;
            }
            call(&mut s, "resolve", arg).unwrap();
            let rows = get(&mut s, "snapshot")["items"].clone();
            let find = |same: bool| {
                let rows = rows.as_array().unwrap();
                rows.iter().find(|i| (i["id"] == TASK) == same).cloned()
            };
            let original = find(true).unwrap();
            // Never back to January 20, which the desktop has completed.
            assert_eq!(original["due"], "2027-01-27", "{label} {choice}");
            assert_eq!(original["due_repeat"], desktop["due_repeat"]);
            let first = if applies { &phone } else { &desktop };
            assert_eq!(
                original["completions"],
                json!([first["completions"][0], later]),
                "{label} {choice}"
            );
            let copy = find(false);
            assert_eq!(copy.is_some(), choice == "copy");
            if let Some(copy) = copy {
                assert_eq!(copy["due"], "2027-01-20");
                let mut history = copy["completions"].clone();
                let id = history[0]["id"].take();
                assert!(id.is_string() && id != OTHER, "a copy has its own entries");
                history[0]["id"] = json!(OTHER);
                assert_eq!(history, phone["completions"], "{label}");
            }
        }
    }
}

#[test]
fn a_rule_chosen_on_the_phone_never_reopens_a_completed_date() {
    let after = |days: i64| json!({"every":"after_completion","days":days});
    let weekly = json!({"every":"weekly"});
    let monthly = json!({"every":"monthly","day":20});
    let twentieth = |on: &str, next: &str| entry(PLAN, "2027-01-20", on, next);
    let once = json!([twentieth("2027-01-20", "2027-01-27")]);
    // The phone chooses a date and rule and corrects January 10 to January 1.
    // The desktop has completed that date since.
    for (label, date, rule, desktop, later, want) in [
        (
            "the same rule",
            "2027-01-20",
            &weekly,
            ("2027-01-27", weekly.clone()),
            once.clone(),
            ("2027-01-27", &weekly),
        ),
        (
            "the same rule completed twice",
            "2027-01-20",
            &weekly,
            ("2027-02-03", weekly.clone()),
            json!([
                once[0],
                entry(LIST, "2027-01-27", "2027-01-27", "2027-02-03")
            ]),
            ("2027-02-03", &weekly),
        ),
        (
            "the same rule, then another date",
            "2027-01-20",
            &weekly,
            ("2027-02-10", weekly.clone()),
            once.clone(),
            ("2027-02-10", &weekly),
        ),
        (
            "a rule only the desktop chose",
            "2027-01-20",
            &after(7),
            ("2027-01-27", weekly.clone()),
            once.clone(),
            ("2027-01-27", &weekly),
        ),
        (
            "a rule only the phone chose",
            "2027-01-20",
            &weekly,
            ("2027-01-29", after(7)),
            json!([twentieth("2027-01-22", "2027-01-29")]),
            ("2027-01-27", &weekly),
        ),
        (
            "a different rule on each",
            "2027-01-20",
            &monthly,
            ("2027-01-21", json!({"every":"daily"})),
            json!([twentieth("2027-01-20", "2027-01-21")]),
            ("2027-02-20", &monthly),
        ),
        (
            "a rule the desktop stopped before finishing the task",
            "2027-01-20",
            &weekly,
            ("2027-01-27", Value::Null),
            once.clone(),
            ("2027-01-27", &weekly),
        ),
        (
            "a rule on the date both started from",
            "2027-01-17",
            &weekly,
            ("2027-01-25", after(7)),
            json!([entry(PLAN, "2027-01-17", "2027-01-18", "2027-01-25")]),
            ("2027-01-24", &weekly),
        ),
    ] {
        // The form stops a rule first when the correction must not count from it.
        for stop in [false, true] {
            for choice in ["phone", "edit"] {
                let label = format!("{label} {stop} {choice}");
                let mut s = paired(json!([counted()]));
                let args =
                    json!({"id":TASK,"expected_revision":s["working"]["items"][0]["revision"]});
                let (mut fix, mut set) = (args.clone(), args.clone());
                fix["completion_id"] = json!(OTHER);
                fix["completed_on"] = json!("2027-01-01");
                set["due"] = json!(date);
                set["due_repeat"] = rule.clone();
                let (fix, set) = (step("update_completion", fix), step("set_due_date", set));
                let steps = if stop {
                    json!([step("delete_recurrence", args), fix, set])
                } else {
                    // Moving the deadline first also keeps the correction apart.
                    let mut away = args;
                    away["due"] = json!("2027-01-19");
                    json!([step("set_due_date", away), fix, set])
                };
                call(&mut s, "edit", batch(steps)).unwrap();
                let phone = live(&mut s);
                assert_eq!(phone["completions"][0]["next_due"], "2027-01-17", "{label}");
                assert_eq!(phone["due"], date);
                let mut row = counted();
                row["revision"] = json!(41);
                (row["due"], row["due_repeat"]) = (json!(desktop.0), desktop.1.clone());
                row["done"] = json!(desktop.1.is_null());
                let entries = row["completions"].as_array_mut().unwrap();
                entries.extend(later.as_array().unwrap().iter().cloned());
                pull(&mut s, 41, json!([row]));
                let status = get(&mut s, "status");
                let conflict = &status["conflicts"][0];
                assert_eq!(conflict["limit"], Value::Null, "{label}");
                let mut arg =
                    json!({"id":conflict["id"],"review_seq":status["generation"],"choice":choice});
                if choice == "edit" {
                    arg["title"] = json!("Combined");
                }
                call(&mut s, "resolve", arg).unwrap();
                let result = live(&mut s);
                assert_eq!(result["due"], want.0, "{label}");
                assert_eq!(&result["due_repeat"], want.1, "{label}");
                assert_eq!(result["done"], false, "{label}");
                let mut history = phone["completions"].as_array().unwrap().clone();
                history.extend(later.as_array().unwrap().iter().cloned());
                assert_eq!(result["completions"], json!(history), "{label}");
            }
        }
    }
}

#[test]
fn moving_a_deadline_away_and_back_leaves_the_servers_deadline() {
    // The form moves the deadline, corrects the completion without counting
    // from it, then returns to the first date. The desktop completes meanwhile.
    let mut s = paired(json!([counted()]));
    let args = json!({"id":TASK,"expected_revision":s["working"]["items"][0]["revision"]});
    let (mut fix, mut back) = (args.clone(), args.clone());
    fix["completion_id"] = json!(OTHER);
    fix["completed_on"] = json!("2027-01-01");
    back["due"] = json!("2027-01-17");
    back["due_repeat"] = json!({"every":"after_completion","days":7});
    let steps = json!([
        step("delete_recurrence", args),
        step("update_completion", fix),
        step("set_due_date", back)
    ]);
    call(&mut s, "edit", batch(steps)).unwrap();
    let phone = live(&mut s);
    assert_eq!(phone["due"], "2027-01-17");
    let later = entry(PLAN, "2027-01-17", "2027-01-18", "2027-01-25");
    let mut desktop = counted();
    desktop["revision"] = json!(41);
    desktop["due"] = json!("2027-01-25");
    desktop["completions"] = json!([desktop["completions"][0], later]);
    pull(&mut s, 41, json!([desktop]));
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let row = live(&mut s);
    assert_eq!(row["due"], "2027-01-25");
    assert_eq!(row["due_repeat"], desktop["due_repeat"]);
    assert_eq!(row["completions"], json!([phone["completions"][0], later]));
    assert!(!get(&mut s, "attempt").is_null());
}

#[test]
fn an_unchanged_date_in_a_save_never_replaces_the_servers_correction() {
    let rule = json!({"every":"after_completion","days":7});
    let row = |due: &str, on: &str, revision: i64| {
        let mut row = repeating(due, rule.clone(), revision);
        row["done"] = json!(false);
        row["completions"] = json!([entry(OTHER, "2026-12-30", on, due)]);
        row
    };
    let mut s = paired(json!([row("2027-01-06", "2026-12-30", 40)]));
    let args = json!({"id":TASK,"expected_revision":s["working"]["items"][0]["revision"]});
    let (mut same, mut deadline) = (args.clone(), args);
    same["completion_id"] = json!(OTHER);
    same["completed_on"] = json!("2026-12-30");
    deadline["due"] = json!("2027-01-25");
    let steps = json!([
        step("update_completion", same),
        step("set_due_date", deadline)
    ]);
    call(&mut s, "edit", batch(steps)).unwrap();
    let desktop = row("2027-01-04", "2026-12-28", 41);
    pull(&mut s, 41, json!([desktop]));
    keep(&mut s, "phone");
    let row = live(&mut s);
    assert_eq!(row["due"], "2027-01-25");
    assert_eq!(row["completions"], desktop["completions"]);
}

#[test]
fn a_correction_saved_with_the_next_completion_keeps_both() {
    // One save corrects January 10 and completes January 20.
    let mut s = paired(json!([counted()]));
    let args = json!({"id":TASK,"expected_revision":s["working"]["items"][0]["revision"]});
    let (mut deadline, mut fix, mut done) = (args.clone(), args.clone(), args);
    deadline["due"] = json!("2027-01-20");
    fix["completion_id"] = json!(OTHER);
    fix["completed_on"] = json!("2027-01-01");
    done["occurrence"] = json!("2027-01-20");
    done["completed_on"] = json!("2027-01-01");
    done["completion_id"] = json!(PLAN);
    let steps = json!([
        step("set_due_date", deadline),
        step("update_completion", fix),
        step("complete_task", done)
    ]);
    call(&mut s, "edit", batch(steps)).unwrap();
    let phone = live(&mut s);
    let mut desktop = counted();
    desktop["revision"] = json!(41);
    desktop["due"] = json!("2027-01-20");
    desktop["completions"] = json!([entry(OTHER, "2027-01-10", "2027-01-01", "2027-01-08")]);
    pull(&mut s, 41, json!([desktop]));
    assert!(get(&mut s, "status")["conflicts"][0]["limit"].is_null());
    keep(&mut s, "phone");
    let row = live(&mut s);
    assert_eq!(row["completions"], phone["completions"]);
    assert_eq!(row["due"], phone["due"]);
}

#[test]
fn random_edits_on_two_devices_never_lose_a_correction_silently() {
    // A small generator with a fixed seed keeps failures reproducible.
    let mut seed: u64 = 20270113;
    let mut pick = |n: u64| {
        seed = seed * 48271 % 2147483647;
        seed % n
    };
    // One save has up to three steps. A narrow range of dates makes both
    // devices meet often.
    let mut random_save = |s: &mut Value, ids: &mut u128| {
        let revision = s["working"]["items"][0]["revision"].clone();
        let mut scratch = s.clone();
        let mut steps = Vec::new();
        for _ in 0..1 + pick(3) {
            let row = live(&mut scratch);
            let history = row["completions"].as_array().unwrap().clone();
            let start = chrono::NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
            let mut date = |from: u64, n: u64| json!(start + chrono::Days::new(from + pick(n)));
            let (on, due) = (date(0, 30), date(20, 20));
            let any = history
                .get(pick(history.len().max(1) as u64) as usize)
                .map(|c| c["id"].clone());
            let mut args = json!({"id":TASK,"expected_revision":row["revision"]});
            let name = match (pick(6), any) {
                (0, _) => {
                    *ids += 1;
                    args["completion_id"] = json!(Uuid::from_u128(*ids));
                    args["completed_on"] = on;
                    "complete_task"
                }
                (1, Some(_)) => "reopen_task",
                (2, Some(id)) => {
                    args["completion_id"] = id;
                    "delete_completion"
                }
                (3 | 4, Some(id)) => {
                    args["completion_id"] = id;
                    args["completed_on"] = on;
                    "update_completion"
                }
                _ => {
                    args["due"] = due;
                    if pick(2) == 0 {
                        args["due_repeat"] = json!({"every":"weekly"});
                    }
                    "set_due_date"
                }
            };
            if call(
                &mut scratch,
                "edit",
                batch(json!([step(name, args.clone())])),
            )
            .is_ok()
            {
                args["expected_revision"] = revision.clone();
                steps.push(step(name, args));
            }
        }
        if !steps.is_empty() {
            call(s, "edit", batch(json!(steps))).unwrap();
        }
    };
    let rule = json!({"every":"after_completion","days":7});
    let mut base = repeating("2026-12-27", rule, 40);
    base["done"] = json!(false);
    base["completions"] = json!([
        entry(PLAN, "2026-12-13", "2026-12-13", "2026-12-20"),
        entry(OTHER, "2026-12-20", "2026-12-20", "2026-12-27"),
    ]);
    let entry = |row: &Value, id: &Value| {
        let rows = row["completions"].as_array().unwrap();
        rows.iter().find(|c| c["id"] == *id).cloned()
    };
    let mut ids = 1 << 64;
    for round in 0..100 {
        let mut s = paired(json!([base]));
        let mut other = paired(json!([base]));
        for _ in 0..1 + round % 3 {
            random_save(&mut s, &mut ids);
        }
        for _ in 0..1 + round / 3 % 2 {
            random_save(&mut other, &mut ids);
        }
        let phone = live(&mut s);
        let settles = s["queue"].as_array().unwrap().iter().any(|a| {
            let steps = a["body"]["steps"].as_array().unwrap();
            steps
                .iter()
                .any(|s| s["name"] == "complete_task" || s["name"] == "reopen_task")
        });
        let mut desktop = live(&mut other);
        desktop["revision"] = json!(41);
        pull(&mut s, 41, json!([desktop]));
        let mut kept = true;
        for decision in 0.. {
            assert!(decision < 10, "{round}");
            let status = get(&mut s, "status");
            let conflict = &status["conflicts"][0];
            if conflict.is_null() {
                break;
            }
            // Every offered choice works, and the others are refused.
            let mut arg = json!({"id":conflict["id"],"review_seq":status["generation"]});
            arg["choice"] = json!("phone");
            let answer = call(&mut s, "resolve", arg.clone());
            assert_eq!(
                answer.is_ok(),
                conflict["limit"].is_null(),
                "{round} {answer:?}\n{conflict}"
            );
            if answer.is_err() {
                kept = false;
                arg["choice"] = json!("server");
                call(&mut s, "resolve", arg).unwrap();
            }
        }
        let result = live(&mut s);
        // With nothing left to send, the phone shows what the server has.
        if get(&mut s, "attempt").is_null() {
            for key in ["due", "due_repeat", "completions"] {
                assert_eq!(result[key], desktop[key], "{round}");
            }
        }
        // Without a completion or an undo of its own, the phone never takes the
        // deadline back to a date the desktop has completed since.
        if !settles && result["due"] != desktop["due"] {
            let done = desktop["completions"].as_array().unwrap();
            assert!(
                !done
                    .iter()
                    .any(|c| entry(&base, &c["id"]).is_none() && c["due"] == result["due"]),
                "{round}\n{phone}\n{desktop}\n{result}"
            );
        }
        for old in base["completions"].as_array().unwrap() {
            let id = &old["id"];
            let Some((mine, now)) = entry(&phone, id).zip(entry(&result, id)) else {
                continue;
            };
            if !kept || mine == *old {
                continue;
            }
            let label = format!("{round}\n{phone}\n{desktop}\n{result}");
            assert_eq!(now["completed_on"], mine["completed_on"], "{label}");
            assert_eq!(now["next_due"], mine["next_due"], "{label}");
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
    assert_eq!(s["version"], VERSION);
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

    // Only known versions convert.
    for version in [0, VERSION + 1] {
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

#[test]
fn history_ids_do_not_link_other_tasks_or_redirect_a_tag_on_copy() {
    let mut a = twice();
    a["tags"] = json!([PLAN]);
    let mut b = a.clone();
    b["id"] = json!(Uuid::new_v4());
    let mut start = feed(None, 40, json!([a, b]));
    start["tags"] = json!([{"id":PLAN,"name":"Home","revision":40}]);
    let mut s = Value::Null;
    call(&mut s, "pull", start).unwrap();
    for id in [&a["id"], &b["id"]] {
        edit(
            &mut s,
            "update_completion",
            json!({"id":id,"expected_revision":40,
            "completion_id":PLAN,"completed_on":"2026-12-28"}),
        );
    }
    a["revision"] = json!(41);
    a["completions"].as_array_mut().unwrap().pop();
    pull(&mut s, 41, json!([a]));
    assert_eq!(get(&mut s, "status")["blocked"], 0);
    keep(&mut s, "copy");
    let rows = get(&mut s, "snapshot")["items"].as_array().unwrap().clone();
    assert_eq!(rows.len(), 3);
    for i in rows.iter().filter(|i| i["id"] != TASK) {
        assert_eq!(i["tags"], json!([PLAN]));
        let changed = &i["completions"][1];
        assert_eq!(changed["completed_on"], "2026-12-28");
        assert_eq!(changed["id"] == PLAN, i["id"] == b["id"]);
    }
}

#[test]
fn a_new_completion_compares_its_rule_even_when_it_leaves_the_date_unchanged() {
    for same in [true, false] {
        let mut start = repeating(
            "2027-01-08",
            json!({"every":"after_completion","days":7}),
            40,
        );
        let mut s = paired(json!([start]));
        complete(&mut s, json!({}));
        start["revision"] = json!(41);
        if !same {
            start["due_repeat"] = json!({"every":"weekly"});
        }
        pull(&mut s, 41, json!([start]));
        let conflicts = get(&mut s, "status")["conflicts"].as_array().unwrap().len();
        assert_eq!(conflicts, usize::from(!same));
        if !same {
            keep(&mut s, "phone");
        }
        let row = live(&mut s);
        assert_eq!(row["due"], "2027-01-08");
        assert_eq!(row["completions"][0]["next_due"], row["due"]);
        assert_eq!(row["due_repeat"]["days"], 7);
    }
}

#[test]
fn keeping_a_completion_restores_the_reviewed_rule_and_history_together() {
    for closed in [false, true] {
        for date in ["2027-01-01", "2026-12-29"] {
            let mut base = monthly("2026-12-31", 40);
            base["due_alert"] = json!("on");
            let mut s = paired(json!([base]));
            complete(&mut s, json!({}));
            let phone = live(&mut s);
            let mut desktop = repeating("2027-01-07", json!({"every":"weekly"}), 41);
            desktop["due_alert"] = json!("on");
            desktop["completions"] = json!([completed("2026-12-31", date, "2027-01-07")]);
            if closed {
                desktop["done"] = json!(true);
                desktop["due_repeat"] = Value::Null;
            }
            pull(&mut s, 41, json!([desktop]));
            assert_eq!(
                get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
                1
            );
            keep(&mut s, "phone");
            let row = live(&mut s);
            for key in ["due", "due_repeat", "done", "due_alert"] {
                assert_eq!(row[key], phone[key], "{date} {closed} {key}");
            }
            assert_eq!(
                row["completions"],
                json!([completed("2026-12-31", "2027-01-01", "2027-01-31")])
            );
            assert!(!sent(&mut s).is_empty());
        }
    }
}

#[test]
fn keeping_the_phone_deadline_can_clear_or_restore_its_reminder() {
    for clear in [true, false] {
        let mut base = item("Filter", "", 40);
        base["due"] = json!("2027-01-15");
        let mut s = paired(json!([base]));
        if clear {
            edit(
                &mut s,
                "clear_due_date",
                json!({"id":TASK,"expected_revision":40}),
            );
            base["due_alert"] = json!("on");
        } else {
            edit(
                &mut s,
                "set_reminder",
                json!({"id":TASK,"expected_revision":40,
                "source":"deadline","when_due":"on_date"}),
            );
            base["due"] = Value::Null;
        }
        base["revision"] = json!(41);
        let phone = live(&mut s);
        pull(&mut s, 41, json!([base]));
        keep(&mut s, "phone");
        let row = live(&mut s);
        for key in ["due", "due_alert"] {
            assert_eq!(row[key], phone[key]);
        }
        assert!(!sent(&mut s).is_empty());
    }
}

#[test]
fn a_later_server_completion_limits_review_before_history_ids_are_adopted() {
    for first_date in ["2026-12-29", "2027-01-01"] {
        let mut s = paired(json!([monthly("2026-12-31", 40)]));
        complete(&mut s, json!({}));
        let mut desktop = repeating("2027-01-14", json!({"every":"weekly"}), 41);
        desktop["completions"] = json!([
            completed("2026-12-31", first_date, "2027-01-07"),
            entry(PLAN, "2027-01-07", "2027-01-01", "2027-01-14")
        ]);
        pull(&mut s, 41, json!([desktop]));
        let status = get(&mut s, "status");
        assert_eq!(status["conflicts"][0]["limit"], "superseded");
        let original = s.clone();
        for choice in ["phone", "edit"] {
            let arg = json!({"choice":choice,"title":"Keep mine","id":status["conflicts"][0]["id"],
                "review_seq":status["generation"]});
            assert_eq!(call(&mut s, "resolve", arg).unwrap_err().code, "conflict");
            assert_eq!(s, original);
        }
        keep(&mut s, "server");
        assert_eq!(live(&mut s)["completions"], desktop["completions"]);
    }
}

fn correction_on_closed_task(closed: bool, overlap: bool) {
    let corrected = "2026-01-06";
    let rule = json!({"every":"after_completion","days":7});
    let mut source = repeating("2026-01-15", rule, 40);
    source["done"] = json!(closed);
    source["completions"] = json!([completed("2026-01-08", "2026-01-08", "2026-01-15")]);
    if overlap {
        // Two entries for this occurrence are possible when the deadline
        // moved back. A same-day retry must not swallow the latest one.
        source["completions"]
            .as_array_mut()
            .unwrap()
            .insert(0, entry(PLAN, "2026-01-08", corrected, "2026-01-08"));
        source["completions"]
            .as_array_mut()
            .unwrap()
            .insert(1, entry(LIST, "2026-01-01", "2026-01-01", "2026-01-08"));
    }
    let mut s = paired(json!([source]));
    let args = json!({"id":TASK,"expected_revision":40});
    let mut steps = vec![step(
        "update_completion",
        json!({"id":TASK,"expected_revision":40,
        "completion_id":OTHER,"completed_on":corrected}),
    )];
    if !closed {
        steps.push(step("delete_recurrence", args.clone()));
        steps.push(step("complete_task", args.clone()));
    }
    call(&mut s, "edit", batch(json!(steps))).unwrap();
    let phone = live(&mut s);
    assert_eq!(phone["done"], true);
    assert_eq!(
        phone["completions"].as_array().unwrap().last().unwrap()["completed_on"],
        corrected
    );
    let mut desktop = source.clone();
    desktop["done"] = json!(true);
    desktop["due_repeat"] = Value::Null;
    desktop["revision"] = json!(41);
    pull(&mut s, 41, json!([desktop]));
    assert_eq!(
        get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
        1
    );
    keep(&mut s, "phone");
    let actual = live(&mut s);
    assert_eq!(phone["due"], "2026-01-13");
    let last = phone["completions"].as_array().unwrap().last().unwrap();
    assert_eq!(last, &completed("2026-01-08", corrected, "2026-01-13"));
    let check = |row: &Value| {
        for field in ["completions", "done", "due", "due_repeat"] {
            assert_eq!(row[field], phone[field], "{closed}, {overlap}, {field}");
        }
    };
    check(&actual);
    let outgoing = attempt(&mut s);
    assert_eq!(outgoing, attempt(&mut s));
    let commands = outgoing["body"]["steps"].as_array().unwrap();
    assert!(commands.iter().all(|s| s["name"] != "delete_completion"));
    assert!(
        commands.iter().any(
            |s| s["name"] == "update_completion" && s["arguments"]["completed_on"] == corrected
        )
    );
    if closed {
        assert!(
            commands
                .iter()
                .all(|s| s["name"] != "reopen_task" && s["name"] != "complete_task")
        );
    }
    let result = rules::apply(
        &parse(s["base"].clone()).unwrap(),
        DEVICE.parse().unwrap(),
        42,
        DateTime::from_timestamp_millis(NOW).unwrap(),
        "batch",
        outgoing["body"].clone(),
    )
    .unwrap();
    let confirmed = json!(result.items[0]);
    check(&confirmed);
    ack(&mut s, &outgoing, 42, true);
    pull(&mut s, 42, json!([confirmed]));
    check(&live(&mut s));
    assert_eq!(get(&mut s, "status")["pending"], 0);
}

#[test]
fn correcting_then_closing_preserves_history_even_if_the_server_already_closed() {
    correction_on_closed_task(false, false);
}

#[test]
fn correcting_an_already_closed_repeat_preserves_the_entry_and_closed_state() {
    correction_on_closed_task(true, false);
}

#[test]
fn correcting_an_entry_with_a_prior_match_does_not_merge_their_ids() {
    correction_on_closed_task(true, true);
}

#[test]
fn an_impossible_history_recount_keeps_the_original_review_and_both_versions() {
    let mut base = repeating(
        "2026-01-15",
        json!({"every":"after_completion","days":7}),
        40,
    );
    base["done"] = json!(true);
    base["completions"] = json!([completed("2026-01-08", "2026-01-08", "2026-01-15")]);
    let mut s = paired(json!([base]));
    edit(
        &mut s,
        "update_completion",
        json!({"id":TASK,"expected_revision":40,
        "completion_id":OTHER,"completed_on":"2026-01-06"}),
    );
    base["revision"] = json!(41);
    base["due_repeat"] = Value::Null;
    // No valid completion date precedes the day in this history record.
    base["completions"][0]["next_due"] = json!("0001-01-01");
    pull(&mut s, 41, json!([base]));
    let original = s.clone();
    let error = resolve(&mut s, json!({"choice":"phone"})).unwrap_err();
    assert_eq!(error.code, "conflict");
    assert_eq!(s, original);
    keep(&mut s, "copy");
    let rows = get(&mut s, "snapshot")["items"].as_array().unwrap().clone();
    assert_eq!(rows.len(), 2);
    for row in rows {
        let expected = if row["id"] == TASK {
            "0001-01-01"
        } else {
            "2026-01-13"
        };
        assert_eq!(row["completions"][0]["next_due"], expected);
    }
}

#[test]
fn an_open_task_correction_can_match_an_earlier_entry_without_coalescing_it() {
    let mut source = repeating(
        "2026-01-09",
        json!({"every":"after_completion","days":7}),
        40,
    );
    source["completions"] = json!([
        completed("2026-01-08", "2026-01-01", "2026-01-08"),
        entry(PLAN, "2026-01-08", "2026-01-02", "2026-01-09")
    ]);
    let mut s = paired(json!([source]));
    edit(
        &mut s,
        "update_completion",
        json!({"id":TASK,"expected_revision":40,
        "completion_id":PLAN,"completed_on":"2026-01-01"}),
    );
    let phone = live(&mut s);
    assert_eq!(phone["due"], "2026-01-08");
    assert_eq!(
        phone["completions"],
        json!([
            completed("2026-01-08", "2026-01-01", "2026-01-08"),
            entry(PLAN, "2026-01-08", "2026-01-01", "2026-01-08")
        ])
    );
    source["revision"] = json!(41);
    source["due_repeat"] = json!({"every":"weekly"});
    pull(&mut s, 41, json!([source]));
    keep(&mut s, "phone");
    let result = live(&mut s);
    let msg = attempt(&mut s);
    let data = rules::apply(
        &parse(s["base"].clone()).unwrap(),
        DEVICE.parse().unwrap(),
        42,
        DateTime::from_timestamp_millis(NOW).unwrap(),
        "batch",
        msg["body"].clone(),
    )
    .unwrap();
    ack(&mut s, &msg, 42, true);
    pull(&mut s, 42, json!(data.items));
    for row in [result, live(&mut s)] {
        for field in ["done", "due", "due_repeat", "completions"] {
            assert_eq!(row[field], phone[field]);
        }
    }
}

#[test]
fn stored_yearly_anchors_survive_a_phone_restart_without_server_rows() {
    let mut s = paired(json!([repeating(
        "2027-02-28",
        json!({"every":"yearly","day":29}),
        40
    )]));
    for slot in ["base", "working"] {
        s[slot]["items"][0]["due_repeat"]["day"] = json!(31);
    }
    assert_eq!(live(&mut s)["due_repeat"]["day"], 29);
    update(&mut s, "Filter", "Edited offline");
    pull(&mut s, 41, json!([]));
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    assert_eq!(live(&mut s)["notes"], "Edited offline");
    assert_eq!(sent(&mut s)[0]["name"], "update_task");
}

#[test]
fn queued_yearly_moves_keep_their_recorded_day_when_rebuilt() {
    for (explicit, saved, expected) in [
        (true, 31, 29),
        (false, 31, 29),
        (false, 28, 28),
        (true, 28, 28),
    ] {
        let mut s = paired(json!([repeating(
            "2027-01-31",
            json!({"every":"yearly","day":31}),
            40
        )]));
        edit(
            &mut s,
            "set_due_date",
            json!({"id":TASK,"expected_revision":40,"due":"2027-02-28",
            "due_repeat":{"every":"yearly","day":expected}}),
        );
        // Both rules display February 28 now, but only a clipped day 31
        // should advance to the 29th in the next leap year.
        s["working"]["items"][0]["due_repeat"]["day"] = json!(saved);
        let action = &mut s["queue"][0];
        action["proposed"]["items"][0]["due_repeat"]["day"] = json!(saved);
        let args = &mut action["body"]["steps"][0]["arguments"];
        if explicit {
            args["due_repeat"]["day"] = json!(saved);
        } else {
            args.as_object_mut().unwrap().remove("due_repeat");
        }
        pull(&mut s, 41, json!([]));
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        assert_eq!(live(&mut s)["due_repeat"]["day"], expected);
        let msg = sent(&mut s);
        assert_eq!(msg[0]["arguments"]["due_repeat"]["day"], expected);
        assert_eq!(sent(&mut s), msg);
    }
}

#[test]
fn a_queued_yearly_move_and_completion_preserve_the_leap_day_after_upgrade() {
    for in_flight in [false, true] {
        let start = repeating("2026-01-31", json!({"every":"yearly","day":31}), 40);
        let mut s = paired(json!([start]));
        let save = batch(json!([
            step(
                "set_due_date",
                json!({"id":TASK,"expected_revision":40,"due":"2026-02-28"})
            ),
            step(
                "complete_task",
                json!({"id":TASK,"expected_revision":40,"completion_id":OTHER,"completed_on":"2026-02-28"})
            ),
        ]));
        call(&mut s, "edit", save).unwrap();
        // The older editor omitted the rule, clipping January 31 to the last
        // day of February. Both schedules agree in 2027, then diverge in 2028.
        let omit_rule = |batch: &mut Value| {
            batch["steps"][0]["arguments"]
                .as_object_mut()
                .unwrap()
                .remove("due_repeat");
        };
        let old = in_flight.then(|| {
            let mut msg = attempt(&mut s);
            omit_rule(&mut msg["body"]);
            s["flight"]["bytes"] = json!(msg.to_string());
            msg
        });
        omit_rule(&mut s["queue"][0]["body"]);
        omit_rule(&mut s["undo"]["action"]["body"]);
        s["working"]["items"][0]["due_repeat"]["day"] = json!(31);
        s["queue"][0]["proposed"]["items"][0]["due_repeat"]["day"] = json!(31);
        s["undo"]["action"]["proposed"]["items"][0]["due_repeat"]["day"] = json!(31);
        if let Some(msg) = &old {
            assert_eq!(attempt(&mut s), *msg);
            let refused = json!({"operation_id":msg["operation_id"],"error":Error::new("wrong_format","Update")});
            call(&mut s, "receipt", refused).unwrap();
        }
        let mut full = feed(None, 41, json!([start]));
        full["format"] = json!(10);
        call(&mut s, "pull", full).unwrap();
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        let row = live(&mut s);
        assert_eq!(row["due"], "2027-02-28");
        assert_eq!(row["due_repeat"]["day"], 29);
        let msg = attempt(&mut s);
        assert_eq!(
            msg["body"]["steps"][0]["arguments"]["due_repeat"]["day"],
            29
        );
        if let Some(old) = old {
            assert_ne!(old["operation_id"], msg["operation_id"]);
        }
        let data = rules::apply(
            &parse(s["base"].clone()).unwrap(),
            DEVICE.parse().unwrap(),
            42,
            DateTime::from_timestamp_millis(NOW).unwrap(),
            "batch",
            msg["body"].clone(),
        )
        .unwrap();
        let item = &data.items[0];
        assert_eq!(
            json!(item.completions),
            json!([completed("2026-02-28", "2026-02-28", "2027-02-28")])
        );
        assert_eq!(
            json!(time::next_due(item, "2028-01-01".parse().unwrap())),
            "2028-02-29"
        );
    }
}
