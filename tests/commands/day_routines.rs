//! A repeating Day entry is a series of independent checks on one task.
use super::*;

impl Harness {
    async fn day_plan(&mut self, task: Uuid, day: &str, repeat: Option<&str>) -> Uuid {
        id(&self
            .call(
                "add_to_day_list",
                json!({
                    "task_id":task, "day":day, "repeat":repeat
                }),
            )
            .await)
    }

    fn day_order(&self, day: &str) -> Vec<Uuid> {
        let day = date(day);
        let mut entries: Vec<_> = self
            .data
            .items
            .iter()
            .flat_map(|i| {
                i.plans
                    .iter()
                    .filter(|p| p.on_day_list(day))
                    .map(|p| (p.order_on(day), p.id, i.id))
            })
            .collect();
        entries.sort();
        entries.into_iter().map(|(_, _, id)| id).collect()
    }

    fn reference(&self, plan: Uuid, mut args: Value) -> Value {
        args["id"] = json!(plan);
        args["expected_revision"] = json!(self.plan(plan).revision);
        args
    }
}

#[tokio::test]
async fn checking_one_day_keeps_the_task_tomorrow_and_the_deadline_independent() {
    let mut h = Harness::new().await;
    let task = h.task("Replace cat water").await;
    let root = h.day_plan(task, "2027-01-12", Some("daily")).await;
    h.call(
        "set_due_date",
        json!({
            "id":task,"expected_revision":h.item(task).revision,
            "due":"2027-01-13","due_repeat":{"every":"monthly","day":13}
        }),
    )
    .await;
    h.call(
        "set_reminder",
        h.reference(
            root,
            json!({
                "source":"plan","occurrence":"2027-01-13","scope":"all","clock":"08:00"
            }),
        ),
    )
    .await;
    assert!(!time::missed(
        &h.data,
        h.item(task),
        h.plan(root),
        date("2027-01-12"),
        h.ctx.now
    ));
    let one = Uuid::new_v4();
    let check = h.reference(root, json!({"occurrence":"2027-01-13","exception_id":one}));
    h.allow(&["complete_task", "finish_session"]);
    h.reject("finish_day_entry", check.clone(), "forbidden");
    h.allow(&["finish_day_entry"]);
    h.reject(
        "finish_day_entry",
        h.reference(root, json!({})),
        "invalid_input",
    );
    let receipt = h.call("finish_day_entry", check.clone()).await;
    assert_eq!(id(&receipt), one);
    assert_eq!(receipt["series_id"], json!(root));
    h.reject("finish_day_entry", check, "conflict");
    assert!(h.plan(one).routine && h.plan(one).finished);
    assert!(h.plan(root).routine() && !h.plan(root).finished);
    assert_eq!(h.plan(one).alert, "08:00");
    assert_eq!(h.plan(root).skip, [date("2027-01-13")]);
    assert_eq!(h.day_order("2027-01-13"), [task]);
    assert_eq!(h.day_order("2027-01-14"), [task]);
    assert!(!h.item(task).done);
    assert_eq!(h.item(task).due, Some(date("2027-01-13")));
    assert!(h.item(task).completions.is_empty());
    h.allow(&["reopen_day_entry"]);
    h.call("reopen_day_entry", h.reference(one, json!({})))
        .await;
    assert!(!h.plan(one).finished);
    assert!(h.plan(one).routine());
    assert_eq!(h.day_order("2027-01-14"), [task]);
    h.ctx.grants = None;
    let standalone = h.day_plan(task, "2027-01-11", None).await;
    h.reject(
        "finish_day_entry",
        h.reference(standalone, json!({})),
        "invalid_input",
    );
    // Editing the first occurrence after a check still addresses the series.
    h.call(
        "finish_day_entry",
        h.reference(root, json!({"occurrence":"2027-01-12"})),
    )
    .await;
    assert_eq!(h.day_order("2027-01-12"), [task]);
    assert_eq!(h.day_order("2027-01-14"), [task]);
}

#[tokio::test]
async fn one_occurrence_can_move_change_reminder_become_timed_or_be_removed() {
    let mut h = Harness::new().await;
    let task = h.task("Water plants").await;
    let root = h.day_plan(task, "2027-01-13", Some("weekly")).await;
    let moved = id(&h
        .call(
            "move_day_entry",
            h.reference(
                root,
                json!({
                    "occurrence":"2027-01-20","scope":"once","day":"2027-01-21"
                }),
            ),
        )
        .await);
    assert!(h.plan(moved).routine);
    assert!(h.day_order("2027-01-20").is_empty());
    assert_eq!(h.day_order("2027-01-21"), [task]);
    let alerted = id(&h
        .call(
            "set_reminder",
            h.reference(
                root,
                json!({
                    "source":"plan","occurrence":"2027-01-27","scope":"once","clock":"09:30"
                }),
            ),
        )
        .await);
    assert!(h.plan(alerted).routine);
    assert_eq!(h.plan(alerted).alert, "09:30");
    assert_eq!(h.plan(root).alert, "");
    let block = id(&h
        .call(
            "schedule_day_entry",
            h.reference(
                root,
                json!({
                    "occurrence":"2027-02-03","scope":"once","start":"09:30"
                }),
            ),
        )
        .await);
    assert!(!h.plan(block).routine);
    assert_eq!(h.plan(block).start, Some(570));
    assert!(h.plan(block).repeat.is_none());
    assert!(h.day_order("2027-02-03").is_empty());
    h.reject(
        "remove_from_day_list",
        h.reference(root, json!({})),
        "invalid_input",
    );
    h.call(
        "remove_from_day_list",
        h.reference(
            root,
            json!({
                "occurrence":"2027-02-10","scope":"once"
            }),
        ),
    )
    .await;
    assert!(h.day_order("2027-02-10").is_empty());
    assert_eq!(h.day_order("2027-02-17"), [task]);
    h.call(
        "remove_from_day_list",
        h.reference(
            root,
            json!({
                "occurrence":"2027-02-24","scope":"future"
            }),
        ),
    )
    .await;
    assert_eq!(h.day_order("2027-02-17"), [task]);
    assert!(h.day_order("2027-02-24").is_empty());
}

#[tokio::test]
async fn converting_a_later_day_occurrence_never_turns_history_into_missed_sessions() {
    let mut h = Harness::new().await;
    let task = h.task("Water plants").await;
    let root = h.day_plan(task, "2020-01-01", Some("daily")).await;
    let args = h.reference(
        root,
        json!({
            "occurrence":"2027-01-13","scope":"all","start":"12:00"
        }),
    );
    h.reject("schedule_day_entry", args.clone(), "invalid_input");
    let mut weekly = args.clone();
    weekly["rule"] = json!({"action":"set","repeat":"weekly"});
    h.reject("schedule_day_entry", weekly, "invalid_input");
    let mut future = args;
    future["scope"] = json!("future");
    let timed = id(&h.call("schedule_day_entry", future).await);
    assert_eq!(h.plan(timed).day, date("2027-01-13"));
    assert_eq!(h.plan(timed).start, Some(720));
    assert_eq!(h.plan(timed).repeat.as_deref(), Some("daily"));
    assert!(h.plan(root).routine());
    assert_eq!(h.plan(root).until, Some(date("2027-01-12")));
    assert_eq!(h.day_order("2027-01-12"), [task]);
    assert!(!time::missed(
        &h.data,
        h.item(task),
        h.plan(root),
        date("2027-01-12"),
        h.ctx.now
    ));
    // Starting from the series' original date can still convert every date.
    let next = h.day_plan(task, "2027-01-14", Some("weekly")).await;
    h.call(
        "schedule_day_entry",
        h.reference(
            next,
            json!({
                "occurrence":"2027-01-14","scope":"all","start":"15:00"
            }),
        ),
    )
    .await;
    assert_eq!(h.plan(next).start, Some(900));
    assert_eq!(h.plan(next).repeat.as_deref(), Some("weekly"));
}

#[tokio::test]
async fn a_narrower_repeat_explains_when_all_its_dates_were_already_skipped() {
    let mut h = Harness::new().await;
    let task = h.task("Replace cat water").await;
    let root = id(&h
        .call(
            "add_to_day_list",
            json!({
                "task_id":task,"day":"2026-12-14","repeat":"daily","until":"2026-12-20"
            }),
        )
        .await);
    let checked = id(&h
        .call(
            "finish_day_entry",
            h.reference(root, json!({"occurrence":"2026-12-14"})),
        )
        .await);
    let mut rule = h.reference(
        root,
        json!({
            "occurrence":"2026-12-15","scope":"all","repeat":"weekly","until":"2026-12-20"
        }),
    );
    let movement = h.reference(
        root,
        json!({
            "occurrence":"2026-12-15","scope":"all","day":"2026-12-15",
            "rule":{"action":"set","repeat":"weekly","until":"2026-12-20"}
        }),
    );
    for (command, args) in [
        ("set_recurrence", rule.clone()),
        ("move_day_entry", movement),
    ] {
        let problem = h.reject(command, args, "invalid_input");
        assert!(
            problem.message.contains("No dates remain"),
            "{}",
            problem.message
        );
    }
    // Starting on the selected date instead leaves the earlier check intact.
    rule["scope"] = json!("future");
    let weekly = id(&h.call("set_recurrence", rule).await);
    assert!(h.plan(checked).finished);
    assert!(h.plan(weekly).on_day_list(date("2026-12-15")));
    assert!(h.day_order("2026-12-16").is_empty());
}

#[tokio::test]
async fn adjusting_a_day_clock_after_the_deadline_never_requires_a_schedule_decision() {
    let mut h = Harness::new().await;
    let task = h.task("Water plants").await;
    let root = h.day_plan(task, "2027-01-12", Some("daily")).await;
    h.call(
        "set_due_date",
        json!({
            "id":task,"expected_revision":h.item(task).revision,"due":"2027-01-12"
        }),
    )
    .await;
    for (scope, day) in [
        ("all", "2027-01-13"),
        ("once", "2027-01-14"),
        ("future", "2027-01-15"),
    ] {
        let clock = if scope == "all" { "08:00" } else { "09:00" };
        let id = id(&h
            .call(
                "set_reminder",
                h.reference(
                    root,
                    json!({
                        "source":"plan","clock":clock,"occurrence":day,"scope":scope
                    }),
                ),
            )
            .await);
        assert_eq!(h.plan(id).alert, clock);
        assert!(h.plan(id).on_day_list(date(day)));
    }
    assert_eq!(h.item(task).due, Some(date("2027-01-12")));
}

#[tokio::test]
async fn series_grants_deadline_decisions_and_atomic_date_and_rule_changes() {
    let mut h = Harness::new().await;
    let task = h.task("Pay a bill").await;
    h.call(
        "set_due_date",
        json!({"id":task,"expected_revision":h.item(task).revision,"due":"2027-01-15"}),
    )
    .await;
    let mut add = json!({"task_id":task,"day":"2027-01-13","repeat":"daily","until":"2027-01-16"});
    h.allow(&["add_to_day_list", "list_tasks"]);
    h.reject("add_to_day_list", add.clone(), "forbidden");
    h.allow(&["add_to_day_list", "set_recurrence", "list_tasks"]);
    let err = h.reject("add_to_day_list", add.clone(), "deadline_warning");
    let decision = &err.details.unwrap()["confirm_past_due"];
    assert_eq!(decision["repeat"], "daily");
    assert_eq!(decision["until"], "2027-01-16");
    add["confirm_past_due"] = decision.clone();
    let root = id(&h.call("add_to_day_list", add).await);
    assert_eq!(h.day_order("2027-01-16"), [task]);
    assert!(h.day_order("2027-01-17").is_empty());
    let mut args = h.reference(
        root,
        json!({
            "occurrence":"2027-01-14","scope":"future","day":"2027-01-15",
            "rule":{"action":"set","repeat":"weekly","until":"2027-01-15"}
        }),
    );
    h.allow(&["move_day_entry"]);
    h.reject("move_day_entry", args.clone(), "forbidden");
    h.allow(&["move_day_entry", "set_recurrence"]);
    let split = id(&h.call("move_day_entry", args.clone()).await);
    assert_eq!(h.plan(split).repeat.as_deref(), Some("weekly"));
    assert_eq!(h.day_order("2027-01-13"), [task]);
    assert!(h.day_order("2027-01-14").is_empty());
    args=h.reference(split,json!({"occurrence":"2027-01-15","scope":"all","day":"2027-01-14","rule":{"action":"remove"}}));
    h.reject("move_day_entry", args.clone(), "forbidden");
    h.allow(&["move_day_entry", "delete_recurrence"]);
    h.call("move_day_entry", args).await;
    assert!(h.plan(split).repeat.is_none());
    assert!(!h.plan(split).routine());
    assert_eq!(h.item(task).due, Some(date("2027-01-15")));
}

#[tokio::test]
async fn overlaps_include_clipped_months_but_ignore_unrelated_weekdays_and_skips() {
    let mut h = Harness::new().await;
    let task = h.task("Check finances").await;
    let root = h.day_plan(task, "2027-01-31", Some("monthly")).await;
    let add = json!({"task_id":task,"day":"2027-01-30","repeat":"monthly"});
    h.reject("add_to_day_list", add, "day_entry_exists");
    let existing = h
        .call(
            "add_to_day_list",
            json!({"task_id":task,"day":"2027-02-28"}),
        )
        .await;
    assert_eq!(id(&existing), root);
    assert_eq!(existing["day"], "2027-02-28");
    h.call(
        "remove_from_day_list",
        h.reference(root, json!({"scope":"once","occurrence":"2027-02-28"})),
    )
    .await;
    h.day_plan(task, "2027-02-28", None).await;
    assert_eq!(h.day_order("2027-02-28"), [task]);
    assert_eq!(h.day_order("2027-03-31"), [task]);
    let other = h.task("Review").await;
    let first = h.day_plan(other, "2027-01-13", Some("weekly")).await;
    h.day_plan(other, "2027-01-14", Some("weekly")).await;
    h.reject(
        "move_day_entry",
        h.reference(
            first,
            json!({
                "occurrence":"2027-01-20","scope":"once","day":"2027-01-21"
            }),
        ),
        "day_entry_exists",
    );
    h.reject(
        "set_recurrence",
        h.reference(
            first,
            json!({
                "occurrence":"2027-01-20","scope":"future","repeat":"daily"
            }),
        ),
        "day_entry_exists",
    );
    h.reject(
        "add_to_day_list",
        json!({"task_id":other,"day":"2027-01-30","repeat":"monthly"}),
        "day_entry_exists",
    );
}

#[tokio::test]
async fn reordering_checks_both_projections_and_leaves_the_other_dates_alone() {
    let mut h = Harness::new().await;
    let a = h.task("A").await;
    let b = h.task("B").await;
    let left = h.day_plan(a, "2027-01-13", Some("daily")).await;
    let right = h.day_plan(b, "2027-01-13", Some("daily")).await;
    let choice = h.reference(right, json!({"before":left,"occurrence":"2027-01-14"}));
    let mut old_command = choice.clone();
    old_command["exception_id"] = json!(Uuid::new_v4());
    h.reject("reorder_day_entry", old_command, "invalid_input");
    h.reject(
        "reorder_day_entry",
        h.reference(right, json!({"before":left})),
        "invalid_input",
    );
    h.reject(
        "reorder_day_entry",
        h.reference(right, json!({"before":left,"occurrence":"2027-01-12"})),
        "not_found",
    );
    let plan = h.plan(right).clone();
    let home_order = h.item(b).order;
    h.allow(&["reorder_day_entry"]);
    let receipt = h.call("reorder_day_entry", choice.clone()).await;
    h.reject("reorder_day_entry", choice, "conflict");
    h.ctx.grants = None;
    assert_eq!(id(&receipt), right);
    assert_eq!(receipt["day"], "2027-01-14");
    assert_eq!(receipt["series_id"], json!(right));
    assert_eq!(receipt["series_revision"], receipt["revision"]);
    assert_eq!(h.item(b).order, home_order);
    assert_eq!(h.item(b).plans.len(), 1);
    assert!(h.plan(right).skip.is_empty());
    assert_eq!(h.plan(right).repeat, plan.repeat);
    assert_eq!(h.plan(right).order, plan.order);
    assert_eq!(h.plan(right).day_orders.len(), 1);
    assert_eq!(h.day_order("2027-01-13"), [a, b]);
    assert_eq!(h.day_order("2027-01-14"), [b, a]);
    assert_eq!(h.day_order("2027-01-15"), [a, b]);

    // A satisfied move, even on a date with an override, changes nothing.
    let unchanged = h.data.clone();
    for args in [
        json!({"before":left,"occurrence":"2027-01-14"}),
        json!({"after":left,"occurrence":"2027-01-15"}),
    ] {
        h.call("reorder_day_entry", h.reference(right, args)).await;
        assert_eq!(h.data, unchanged);
    }
    let other = h.task("C").await;
    let single = h.day_plan(other, "2027-01-14", None).await;
    assert_eq!(h.day_order("2027-01-14"), [b, a, other]);
    h.reject(
        "reorder_day_entry",
        h.reference(right, json!({"before":single,"occurrence":"2027-01-15"})),
        "not_found",
    );
    h.call(
        "reorder_day_entry",
        h.reference(single, json!({"before":left})),
    )
    .await;
    assert_eq!(h.day_order("2027-01-14"), [b, other, a]);
    let before = h.data.clone();
    let bulk = commands::run(
        "update_tasks",
        json!({
            "tasks":[{"id":a,"expected_revision":h.item(a).revision}],
            "day":"2027-01-14"
        }),
        &mut h.data,
        &h.ctx,
    )
    .unwrap();
    assert_eq!(h.data, before);
    assert_eq!(bulk["tasks"][0]["day_entry_id"], json!(left));
    assert_eq!(bulk["tasks"][0]["changed"], false);

    // A follow-up check can use the receipt directly. It detaches only
    // the checked date and transfers its position to that one entry.
    let checked = id(&h.call("finish_day_entry", json!({
        "id":receipt["id"],"expected_revision":receipt["revision"],"occurrence":receipt["day"]
    })).await);
    assert!(h.plan(checked).finished);
    assert_eq!(h.day_order("2027-01-14"), [b, other, a]);
    assert!(h.plan(right).day_orders.is_empty());
    assert_eq!(h.day_order("2027-01-15"), [a, b]);
}

#[tokio::test]
async fn satisfied_reorder_and_real_detachments_keep_a_tied_entry_in_place() {
    for forward in [true, false] {
        let mut h = Harness::new().await;
        let a = h.task("A").await;
        let b = h.task("B").await;
        let neighbor = Uuid::from_u128(5);
        let root = Uuid::from_u128(if forward { 1 } else { 9 });
        for (task, id, day) in [(b, neighbor, "2027-01-14"), (a, root, "2027-01-13")] {
            h.call(
                "add_to_day_list",
                json!({"id":id,"task_id":task,"day":day,"repeat":"daily"}),
            )
            .await;
        }
        assert_eq!(h.plan(root).order, h.plan(neighbor).order);
        let initial = h.day_order("2027-01-14");
        let mut movement = json!({});
        movement[if forward { "before" } else { "after" }] = json!(neighbor);
        movement["occurrence"] = json!("2027-01-14");
        let before = h.data.clone();
        h.call("reorder_day_entry", h.reference(root, movement))
            .await;
        assert_eq!(h.data, before);
        for (offset, (date, name, mut args)) in [
            ("2027-01-14", "reopen_day_entry", json!({})),
            ("2027-01-15", "finish_day_entry", json!({})),
            (
                "2027-01-16",
                "set_reminder",
                json!({"source":"plan","scope":"once","clock":"09:00"}),
            ),
        ]
        .into_iter()
        .enumerate()
        {
            let exception = Uuid::from_u128((if forward { 6 } else { 2 }) + offset as u128);
            args["occurrence"] = json!(date);
            args["exception_id"] = json!(exception);
            let result = h.call(name, h.reference(root, args)).await;
            assert_eq!(id(&result), exception);
            assert_eq!(h.day_order(date), initial, "{name}");
            assert_eq!(h.day_order("2027-01-17"), initial);
        }
    }
}

#[tokio::test]
async fn reordering_an_occurrence_and_undoing_it_keep_its_snooze_or_dismissal() {
    for dismiss in [false, true] {
        let mut h = Harness::new().await;
        let a = h.task("A").await;
        let b = h.task("B").await;
        let root = h.day_plan(a, "2027-01-13", Some("daily")).await;
        let neighbor = h.day_plan(b, "2027-01-14", None).await;
        h.call(
            "set_reminder",
            h.reference(
                root,
                json!({
                    "source":"plan","clock":"12:00","scope":"all","occurrence":"2027-01-13"
                }),
            ),
        )
        .await;
        let end = h.ctx.now + chrono::Duration::days(3);
        let alerts = time::alarms(&h.data, h.ctx.now, end);
        let original = &alerts[1];
        let until = original.at + 600_000;
        let mut args = json!({"id":original.id,"expected_revision":original.revision});
        if dismiss {
            h.call("dismiss_reminder", args).await;
        } else {
            args["until"] = json!(until);
            h.call("snooze_reminder", args).await;
        }
        let before = h.data.clone();
        h.call(
            "reorder_day_entry",
            h.reference(root, json!({"occurrence":"2027-01-14","after":neighbor})),
        )
        .await;
        assert_eq!(h.day_order("2027-01-14"), [b, a]);
        // The server and phone both prune after each whole transaction.
        assert!(time::prune_overrides_after(&before, &mut h.data, h.ctx.now).is_empty());
        assert_eq!(h.data.settings, before.settings);
        assert_eq!(time::rekey_routine(&original.id, &before, &h.data), None);
        let alarm = time::alarm(&h.data, &original.id);
        if dismiss {
            assert!(alarm.is_none());
        } else {
            assert_eq!(alarm.unwrap().at, until);
        }

        let mut restored = before;
        assert!(time::prune_overrides_after(&h.data, &mut restored, h.ctx.now).is_empty());
        assert_eq!(restored.settings, h.data.settings);

        // A real split of this same date does rekey the alert. Preserve
        // the reordered position on the new row and on its undo.
        let ordered = h.data.clone();
        let detached = Uuid::new_v4();
        h.call(
            "reopen_day_entry",
            h.reference(
                root,
                json!({"occurrence":"2027-01-14","exception_id":detached}),
            ),
        )
        .await;
        assert_eq!(h.day_order("2027-01-14"), [b, a]);
        assert!(h.plan(root).day_orders.is_empty());
        assert!(time::prune_overrides_after(&ordered, &mut h.data, h.ctx.now).is_empty());
        let moved = time::rekey_routine(&original.id, &ordered, &h.data).unwrap();
        assert!(time::alarm(&h.data, &original.id).is_none());
        let rows = time::alarms(&h.data, h.ctx.now, end);
        assert_eq!(rows.len(), 3 - usize::from(dismiss));
        assert_eq!(rows[0].id, alerts[0].id);
        assert_eq!(rows.last().unwrap().id, alerts[2].id);
        if !dismiss {
            assert_eq!(rows[1].id, moved);
            assert_eq!(rows[1].at, until);
            assert_eq!(rows[1].plan_id, Some(detached));
            // A newer dismissal also follows the row back on Undo.
            time::set_override(&mut h.data, &moved, None, h.ctx.seq + 1).unwrap();
        }
        let mut undone = h.data.clone();
        undone.items = ordered.items;
        assert!(time::prune_overrides_after(&h.data, &mut undone, h.ctx.now).is_empty());
        assert!(time::alarm(&undone, &original.id).is_none());
        assert_eq!(time::alarms(&undone, h.ctx.now, end).len(), 2);
    }
}

#[tokio::test]
async fn a_duplicate_copies_future_routines_but_never_checked_occurrences() {
    let mut h = Harness::new().await;
    let task = h.task("Water plants").await;
    let root = h.day_plan(task, "2027-01-11", None).await;
    h.call(
        "set_recurrence",
        h.reference(root, json!({"repeat":"daily"})),
    )
    .await;
    h.call(
        "finish_day_entry",
        h.reference(root, json!({"occurrence":"2027-01-13"})),
    )
    .await;
    let args = json!({"id":task,"expected_revision":h.item(task).revision,"include_schedule":true});
    h.allow(&[
        "get_task",
        "create_task",
        "list_tags",
        "list_sessions",
        "get_day_list",
        "list_reminders",
        "list_completions",
        "add_to_day_list",
        "duplicate_task",
    ]);
    h.reject("duplicate_task", args.clone(), "forbidden");
    h.ctx.grants = None;
    let copy = id(&h.call("duplicate_task", args).await);
    assert_eq!(h.item(copy).plans.len(), 1);
    let copied = &h.item(copy).plans[0];
    assert_eq!(copied.day, date("2027-01-14"));
    assert!(copied.routine());
    assert!(copied.order > h.plan(root).order);
    let stop = h.reference(copied.id, json!({}));
    h.call("delete_recurrence", stop).await;
    assert!(!h.item(copy).plans[0].routine());
    assert_eq!(h.day_order("2027-01-15"), [task]);
}

#[tokio::test]
async fn copies_and_new_entries_use_the_edge_on_the_selected_day() {
    for top in [false, true] {
        let mut h = Harness::new().await;
        let a = h.task("A").await;
        let b = h.task("B").await;
        let left = h.day_plan(a, "2027-01-13", Some("daily")).await;
        let right = h.day_plan(b, "2027-01-13", Some("daily")).await;
        let (source, plan, position) = if top {
            (b, right, json!({"before":left}))
        } else {
            (a, left, json!({"after":right}))
        };
        for day in ["2027-01-13", "2027-01-14", "2027-01-15"] {
            let mut args = h.reference(plan, position.clone());
            args["occurrence"] = json!(day);
            h.call("reorder_day_entry", args).await;
        }
        let original = h.plan(plan).clone();
        let beyond = |order, day| {
            let edge = original.order_on(date(day));
            if top { order < edge } else { order > edge }
        };
        let copy = id(&h
            .call(
                "duplicate_task",
                json!({
                    "id":source,"expected_revision":h.item(source).revision,
                    "include_schedule":true,"at_top":top
                }),
            )
            .await);
        let copied = &h.item(copy).plans[0];
        assert!(copied.day_orders.is_empty());
        assert!(beyond(copied.order, "2027-01-13"));
        assert_eq!(h.plan(plan).day_orders.len(), 3);

        // Leave only the source and its neighbor at the ends of later dates.
        h.call("delete_recurrence", h.reference(copied.id, json!({})))
            .await;
        let one = h.task("Single").await;
        let single = id(&h
            .call(
                "add_to_day_list",
                json!({
                    "task_id":one,"day":"2027-01-14","at_top":top
                }),
            )
            .await);
        assert!(beyond(h.plan(single).order, "2027-01-14"));
        let bulk = commands::run(
            "create_tasks",
            json!({
                "list_id":h.inbox,"tasks":[{"title":"Group"}],
                "day":"2027-01-15","day_at_top":top
            }),
            &mut h.data,
            &h.ctx,
        )
        .unwrap();
        let grouped = serde_json::from_value(bulk["tasks"][0]["day_entry_id"].clone()).unwrap();
        assert!(beyond(h.plan(grouped).order, "2027-01-15"));
    }
}

#[tokio::test]
async fn inserting_between_tied_series_keeps_the_order_on_every_other_day() {
    let mut h = Harness::new().await;
    let a = h.task("A").await;
    let b = h.task("B").await;
    let c = h.task("C").await;
    let root_a = h.day_plan(a, "2027-01-31", Some("monthly")).await;
    let root_b = h.day_plan(b, "2027-02-07", Some("weekly")).await;
    // Different roots, same first key. They share February 28 and October 31.
    assert_eq!(h.plan(root_a).order, h.plan(root_b).order);
    let defaults = [h.plan(root_a).order, h.plan(root_b).order];
    let prior = h.day_order("2027-10-31");
    assert_eq!(prior.len(), 2);
    let untouched = h.day_plan(c, "2027-10-31", None).await;
    let keep = h.plan(untouched).clone();
    let target = h.day_plan(c, "2027-02-28", None).await;
    let neighbor = if prior[1] == a { root_a } else { root_b };
    h.call(
        "reorder_day_entry",
        h.reference(target, json!({"before":neighbor})),
    )
    .await;
    assert_eq!(h.day_order("2027-02-28"), [prior[0], c, prior[1]]);
    assert_eq!(h.day_order("2027-10-31"), [prior[0], prior[1], c]);
    assert_eq!(h.plan(untouched), &keep);
    assert_eq!([h.plan(root_a).order, h.plan(root_b).order], defaults);
    for root in [root_a, root_b] {
        assert!(
            h.plan(root)
                .day_orders
                .keys()
                .all(|d| *d == date("2027-02-28"))
        );
    }
    assert_eq!(h.item(a).plans.len(), 1);
    assert_eq!(h.item(b).plans.len(), 1);
}

#[tokio::test]
async fn shifting_a_day_series_keeps_checked_dates_without_skipping_an_extra_day() {
    let mut h = Harness::new().await;
    let task = h.task("Replace cat water").await;
    let root = h.day_plan(task, "2027-01-11", Some("daily")).await;
    let checked = id(&h
        .call(
            "finish_day_entry",
            h.reference(root, json!({"occurrence":"2027-01-12"})),
        )
        .await);
    h.call(
        "move_day_entry",
        h.reference(
            root,
            json!({
                "occurrence":"2027-01-13","day":"2027-01-14","scope":"all"
            }),
        ),
    )
    .await;
    assert!(h.plan(checked).finished);
    assert_eq!(h.day_order("2027-01-12"), [task]);
    assert_eq!(h.day_order("2027-01-13"), [task]);
    assert_eq!(h.plan(root).skip, [date("2027-01-12")]);
    assert!(h.plan(root).on_day_list(date("2027-01-14")));
}
