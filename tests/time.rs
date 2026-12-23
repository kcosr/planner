use chrono::{DateTime, Duration, NaiveDate, Utc};
use chrono_tz::America::New_York;
use planner::{
    model::{Data, DueRepeat, Item, Plan},
    time::{
        self, Scope, alarm, alarms, bounds, due_dates, missed, next_occurrence, occurrences,
        occurs, overlaps, prune_overrides, reminder_times, resolve, restore_overrides,
        set_override, split_series, validate_item, validate_plan, validate_settings,
    },
};
use serde_json::json;
use uuid::Uuid;

fn day(s: &str) -> NaiveDate {
    s.parse().unwrap()
}
fn utc(s: &str) -> DateTime<Utc> {
    s.parse().unwrap()
}
fn slot(d: &str, start: i32) -> Plan {
    Plan {
        id: Uuid::new_v4(),
        day: day(d),
        start: Some(start),
        minutes: 60,
        ..Plan::default()
    }
}
fn item(plans: Vec<Plan>) -> Item {
    Item {
        id: Uuid::new_v4(),
        title: "Launch brief".into(),
        revision: 42,
        plans,
        ..Item::default()
    }
}
fn data(plans: Vec<Plan>) -> Data {
    Data {
        items: vec![item(plans)],
        ..Data::default()
    }
}
fn series(d: &str, rule: &str) -> Plan {
    Plan {
        repeat: Some(rule.into()),
        ..slot(d, 8 * 60)
    }
}

#[test]
fn monthly_preserves_end_of_month_in_leap_and_regular_years() {
    let first = day("2024-01-31");
    let second = day("2024-02-29");
    let p = series("2024-01-31", "monthly");
    assert_eq!(
        occurrences(&p, first, day("2024-04-30")),
        vec![first, second, day("2024-03-31"), day("2024-04-30")]
    );
    assert_eq!(
        next_occurrence(&p, day("2024-03-01")),
        Some(day("2024-03-31"))
    );
    let bill = Item {
        due: Some(second),
        due_repeat: Some(DueRepeat::Monthly { day: 31 }),
        ..Item::default()
    };
    assert_eq!(
        due_dates(&bill, first, day("2024-04-30")),
        vec![second, day("2024-03-31"), day("2024-04-30")]
    );
}

#[test]
fn occurrence_queries_agree_on_skips_and_inclusive_cutoffs() {
    for rule in ["daily", "weekly", "monthly"] {
        let mut p = series("2023-01-31", rule);
        p.until = Some(day("2024-04-30"));
        p.skip = vec![day("2023-02-28"), day("2024-02-29")];
        let dates = occurrences(&p, day("2023-01-01"), day("2024-05-01"));
        for d in day("2023-01-01").iter_days().take(500) {
            assert_eq!(occurs(&p, d), dates.contains(&d), "{d} {rule}");
            assert_eq!(
                next_occurrence(&p, d),
                dates.iter().copied().find(|n| *n >= d)
            );
        }
        assert!(occurrences(&p, p.day, p.day.pred_opt().unwrap()).is_empty());
        assert!(next_occurrence(&p, day("2024-05-01")).is_none());
    }
    let single = slot("2027-04-30", 540);
    assert_eq!(
        occurrences(&single, single.day, single.day),
        vec![single.day]
    );
    assert_eq!(next_occurrence(&single, day("2027-05-01")), None);
}

#[test]
fn far_future_lookups_jump_to_requested_month() {
    let p = series("0001-01-31", "monthly");
    assert_eq!(
        next_occurrence(&p, day("9999-02-01")),
        Some(day("9999-02-28"))
    );
    assert_eq!(
        occurrences(&p, day("4000-02-01"), day("4000-02-29")),
        vec![day("4000-02-29")]
    );
}

#[test]
fn moving_and_finishing_single_occurrences_retains_the_series() {
    let p = series("2027-01-11", "weekly");
    let monday = day("2027-01-18");
    let mut change = p.clone();
    change.day = monday.succ_opt().unwrap();
    let moved = split_series(&p, monday, Some(change), Scope::Once).unwrap();
    assert_eq!(moved.len(), 2);
    assert_eq!(moved[0].id, p.id);
    assert_ne!(moved[1].id, p.id);
    assert!(!occurs(&moved[0], monday));
    assert!(occurs(&moved[0], day("2027-01-25")));
    assert_eq!(moved[1].day, day("2027-01-19"));
    assert_eq!(moved[1].repeat, None);
    assert!(split_series(&moved[0], monday, None, Scope::All).is_err());
    assert!(split_series(&p, day("2027-01-12"), None, Scope::Once).is_err());
    let finished = split_series(
        &p,
        monday,
        Some(Plan {
            day: monday,
            finished: true,
            ..p.clone()
        }),
        Scope::Once,
    )
    .unwrap();
    assert!(finished[1].finished);
    assert!(finished[1].repeat.is_none());
    assert!(!finished[0].finished);
    assert!(occurs(&finished[0], p.day));
    let one = split_series(
        &finished[1],
        monday,
        Some(Plan {
            finished: false,
            ..finished[1].clone()
        }),
        Scope::Once,
    )
    .unwrap();
    assert_eq!(one[0].id, finished[1].id);
    assert!(
        split_series(&finished[1], monday, None, Scope::Once)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn future_edits_respect_previous_history_and_month_anchor() {
    let mut p = series("2027-01-31", "monthly");
    p.until = Some(day("2027-05-31"));
    p.skip = vec![day("2027-04-30")];
    let feb = day("2027-02-28");
    let moved = split_series(
        &p,
        feb,
        Some(Plan {
            day: feb,
            start: Some(500),
            ..p.clone()
        }),
        Scope::Future,
    )
    .unwrap();
    assert_eq!(moved.len(), 2);
    assert_eq!(occurrences(&moved[0], p.day, p.until.unwrap()), vec![p.day]);
    assert_eq!(moved[0].id, p.id);
    assert_ne!(moved[1].id, p.id);
    assert_eq!(moved[1].month_anchor, Some(31));
    assert_eq!(
        occurrences(&moved[1], p.day, p.until.unwrap()),
        vec![feb, day("2027-03-31"), day("2027-05-31")]
    );
    let deleted = split_series(&p, feb, None, Scope::Future).unwrap();
    assert_eq!(deleted, vec![moved[0].clone()]);
    assert!(
        split_series(&p, p.day, None, Scope::Future)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn all_edits_shift_cutoff_and_mapped_exceptions() {
    let mut p = series("2027-01-11", "weekly");
    p.until = Some(day("2027-02-01"));
    p.skip = vec![day("2027-01-25")];
    let moved = split_series(
        &p,
        day("2027-01-18"),
        Some(Plan {
            day: day("2027-01-19"),
            ..p.clone()
        }),
        Scope::All,
    )
    .unwrap();
    assert_eq!(moved.len(), 1);
    assert_eq!(moved[0].id, p.id);
    assert_eq!(moved[0].until, Some(day("2027-02-02")));
    assert_eq!(
        occurrences(&moved[0], p.day, day("2027-02-28")),
        vec![day("2027-01-12"), day("2027-01-19"), day("2027-02-02")]
    );
    let daily = split_series(
        &p,
        p.day,
        Some(Plan {
            repeat: Some("daily".into()),
            until: Some(day("2027-01-12")),
            ..p.clone()
        }),
        Scope::All,
    )
    .unwrap();
    assert_eq!(daily[0].skip, vec![]);
    assert_eq!(
        occurrences(&daily[0], p.day, day("2027-01-20")),
        vec![p.day, day("2027-01-12")]
    );
    assert!(
        split_series(&p, p.day, None, Scope::All)
            .unwrap()
            .is_empty()
    );
    p.until = Some(p.day);
    assert!(
        split_series(&p, p.day, None, Scope::Once)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn gap_and_fold_resolve_once_and_keep_elapsed_leads() {
    let spring = day("2024-03-10");
    let fall = day("2024-11-03");
    assert_eq!(resolve(New_York, spring, 150), utc("2024-03-10T07:30:00Z"));
    assert_eq!(resolve(New_York, fall, 90), utc("2024-11-03T05:30:00Z"));
    assert_eq!(resolve(New_York, spring, 1440), utc("2024-03-11T04:00:00Z"));
    assert_eq!(
        bounds(New_York, spring, 105, 60),
        (utc("2024-03-10T06:45:00Z"), utc("2024-03-10T07:45:00Z"))
    );
    assert_eq!(
        bounds(New_York, fall, 90, 60),
        (utc("2024-11-03T05:30:00Z"), utc("2024-11-03T06:30:00Z"))
    );
    let mut d = data(vec![slot("2024-03-10", 195), slot("2024-11-03", 90)]);
    d.settings.insert("zone".into(), json!("America/New_York"));
    d.settings.insert("defaults".into(), json!("45,0"));
    let a = alarms(&d, utc("2024-01-01T00:00:00Z"), utc("2025-01-01T00:00:00Z"));
    assert_eq!(
        a.iter().map(|x| x.at).collect::<Vec<_>>(),
        [
            "2024-03-10T06:30:00Z",
            "2024-03-10T07:15:00Z",
            "2024-11-03T04:45:00Z",
            "2024-11-03T05:30:00Z"
        ]
        .map(|s| utc(s).timestamp_millis())
    );
}

#[test]
fn missed_is_separate_from_overdue_and_tracks_real_midnight() {
    let mut d = data(vec![slot("2024-03-10", 105)]);
    d.settings.insert("zone".into(), json!("America/New_York"));
    let item = &d.items[0];
    let mut p = item.plans[0].clone();
    let end = utc("2024-03-10T07:45:00Z");
    assert!(!missed(&d, item, &p, p.day, end - Duration::seconds(1)));
    assert!(missed(&d, item, &p, p.day, end));
    p.start = None;
    let midnight = utc("2024-03-11T04:00:00Z");
    assert!(!missed(
        &d,
        item,
        &p,
        p.day,
        midnight - Duration::seconds(1)
    ));
    assert!(missed(&d, item, &p, p.day, midnight));
    assert!(!missed(
        &d,
        &Item {
            event: true,
            ..item.clone()
        },
        &p,
        p.day,
        midnight
    ));
    assert!(!missed(
        &d,
        &Item {
            done: true,
            ..item.clone()
        },
        &p,
        p.day,
        midnight
    ));
    p.finished = true;
    assert!(!missed(&d, item, &p, p.day, midnight));
}

#[test]
fn all_commitments_count_but_adjacent_and_untimed_items_leave_free_time() {
    let p = series("2027-01-11", "weekly");
    let d = Data {
        items: vec![
            item(vec![
                p.clone(),
                Plan {
                    start: None,
                    ..slot("2027-01-18", 0)
                },
            ]),
            Item {
                event: true,
                ..item(vec![slot("2027-01-18", 480)])
            },
        ],
        ..Data::default()
    };
    let date = day("2027-01-18");
    assert!(overlaps(&d, date, 420, 60, None).is_empty());
    assert!(overlaps(&d, date, 540, 60, None).is_empty());
    assert_eq!(overlaps(&d, date, 479, 2, None).len(), 2);
    assert_eq!(overlaps(&d, date, 480, 60, Some((p.id, date))).len(), 1);
    assert_eq!(overlaps(&d, date, 480, 60, Some((p.id, p.day))).len(), 2);
}

#[test]
fn inheritance_deduplication_and_global_mute_are_independent() {
    let p = slot("2027-01-11", 540);
    let mut d = data(vec![p.clone()]);
    let event = Item {
        event: true,
        timing: "5,0".into(),
        ..item(vec![slot("2027-01-11", 540)])
    };
    d.items.push(event);
    let start = utc("2027-01-11T09:00:00Z");
    let from = start - Duration::minutes(30);
    let base = alarms(&d, from, start);
    assert_eq!(base.len(), 3);
    assert_eq!(base[0].kind, "event");
    assert_eq!(base[0].lead, Some(5));
    assert_eq!(base[0].at, utc("2027-01-11T08:55:00Z").timestamp_millis());
    assert_ne!(base[1].id, base[2].id);
    for a in &base {
        assert_eq!(alarm(&d, &a.id).as_ref(), Some(a));
    }
    d.settings.insert("enabled".into(), json!(false));
    assert!(!d.enabled());
    assert_eq!(alarms(&d, from, start), base);
    d.settings.insert("enabled".into(), json!(true));
    assert_eq!(alarms(&d, start, start).len(), 2);
    d.settings.insert("defaults".into(), json!("20,0,0"));
    assert_eq!(alarms(&d, from, start).len(), 4);
    d.items[0].plans[0].carry = Some("08:40".into());
    assert_eq!(alarms(&d, from, start).len(), 4);
    d.items[1].plans[0].alert = "off".into();
    assert_eq!(alarms(&d, from, start).len(), 2);
    d.items[0].done = true;
    assert!(alarms(&d, from, start).is_empty());
}

#[test]
fn reminder_projection_includes_occurrences_after_end_with_earlier_leads() {
    let mut plan = series("2027-01-11", "daily");
    plan.start = Some(5);
    plan.alert = "15,0".into();
    plan.skip = vec![day("2027-01-12")];
    plan.until = Some(day("2027-01-13"));
    assert_eq!(reminder_times(&plan, &Item::default(), "off"), vec![-10, 5]);
    let mut d = data(vec![plan]);
    let from = utc("2027-01-10T23:50:00Z");
    let to = utc("2027-01-12T23:50:00Z");
    let a = alarms(&d, from, to);
    assert_eq!(a.len(), 3);
    assert_eq!(a[0].at, from.timestamp_millis());
    assert_eq!(a[1].day, day("2027-01-11"));
    assert_eq!(a[2].at, to.timestamp_millis());
    assert_eq!(a[2].day, day("2027-01-13"));
    assert!(alarms(&d, to, from).is_empty());
    d.items[0].plans[0].start = Some(45);
    assert!(alarm(&d, &a[0].id).is_none());
    assert!(
        alarms(&d, from, to)
            .iter()
            .all(|x| !a.iter().any(|old| old.id == x.id))
    );
}

#[test]
fn repeating_bills_and_clock_alerts_stay_independent_of_time_blocks() {
    let mut d = data(vec![
        Plan {
            start: None,
            alert: "13:20".into(),
            ..slot("2027-02-27", 0)
        },
        Plan {
            finished: true,
            ..slot("2027-02-27", 540)
        },
    ]);
    d.items[0].due = Some(day("2027-01-31"));
    d.items[0].due_repeat = Some(DueRepeat::Monthly { day: 31 });
    d.items[0].due_alert = "before".into();
    d.settings.insert("defaults".into(), json!("off"));
    d.settings.insert("due_time".into(), json!("09:35"));
    d.settings.insert("zone".into(), json!("America/New_York"));
    let start = utc("2027-02-01T00:00:00Z");
    let through = utc("2027-04-01T00:00:00Z");
    let a = alarms(&d, start, through);
    assert_eq!(a.len(), 3);
    assert_eq!(a[0].day, day("2027-02-28"));
    assert_eq!(a[0].kind, "due");
    assert_eq!(a[0].at, utc("2027-02-27T14:35:00Z").timestamp_millis());
    assert_eq!(a[1].kind, "day");
    assert_eq!(a[1].at, utc("2027-02-27T18:20:00Z").timestamp_millis());
    assert_eq!(a[2].day, day("2027-03-31"));
    assert_eq!(a[2].at, utc("2027-03-30T13:35:00Z").timestamp_millis());
    for alert in &a {
        assert_eq!(alarm(&d, &alert.id).as_ref(), Some(alert));
    }
}

#[test]
fn visible_cards_outlive_the_delivery_window_without_replaying_past_alerts() {
    let mut d = data(vec![slot("2027-02-01", 540)]);
    d.settings.insert("defaults".into(), json!("5,0"));
    let start = utc("2027-02-01T08:00:00Z");
    let through = utc("2027-02-01T10:00:00Z");
    let card = alarms(&d, start, through).remove(0);
    let active = vec![card.id.clone(), "bad-id".into(), card.id.clone()];
    let later = utc("2027-02-02T11:40:00Z");
    let refresh = |data: &Data| time::alarms_with_active(data, through, later, &active, through);
    assert_eq!(refresh(&d), vec![card.clone()]);
    set_override(&mut d, &card.id, Some(later), 43).unwrap();
    let changed = refresh(&d);
    assert_eq!(changed.len(), 1);
    assert_eq!(changed[0].at, later.timestamp_millis());
    set_override(&mut d, &card.id, None, 44).unwrap();
    assert!(refresh(&d).is_empty());
}

#[test]
fn snoozes_and_dismissals_are_per_trigger_and_cannot_revive_a_removed_slot() {
    let mut d = data(vec![slot("2027-02-01", 540)]);
    d.settings.insert("defaults".into(), json!("5,0"));
    let start = utc("2027-02-01T08:00:00Z");
    let through = utc("2027-02-01T10:00:00Z");
    let original = alarms(&d, start, through);
    let a = &original[0];
    let b = &original[1];
    let later = utc("2027-02-02T11:40:00Z");
    assert!(set_override(&mut d, &a.id, Some(start), 43).is_err());
    set_override(&mut d, &a.id, Some(later), 43).unwrap();
    validate_settings(&d).unwrap();
    assert_eq!(alarm(&d, &a.id).unwrap().revision, 43);
    assert_eq!(alarm(&d, &b.id).unwrap().revision, 42);
    assert_eq!(d.items[0].revision, 42);
    assert_eq!(alarms(&d, start, through), vec![b.clone()]);
    assert_eq!(alarms(&d, later, later)[0].id, a.id);
    assert_eq!(alarm(&d, &a.id).unwrap().at, later.timestamp_millis());
    set_override(&mut d, &b.id, None, 44).unwrap();
    assert!(alarms(&d, start, through).is_empty());
    assert!(alarm(&d, &b.id).is_none());
    assert!(set_override(&mut d, &b.id, None, 44).is_err());
    d.items[0].plans.clear();
    assert!(alarms(&d, start, later).is_empty());
    assert!(alarm(&d, &a.id).is_none());
    assert!(alarm(&d, "bad-id").is_none());
}

#[test]
fn retention_uses_effective_trigger_time_and_preserves_future_reminders_while_paused() {
    let mut d = data(vec![
        slot("2027-01-01", 540),
        slot("2027-01-01", 600),
        slot("2027-04-01", 540),
    ]);
    let start = utc("2027-01-01T09:00:00Z");
    let later = utc("2027-02-20T09:00:00Z");
    let future = utc("2027-04-01T09:00:00Z");
    let original = alarms(&d, start, future);
    let [first, second, third] = original.as_slice() else {
        panic!("missing triggers")
    };
    set_override(&mut d, &first.id, None, 43).unwrap();
    set_override(&mut d, &second.id, Some(later), 44).unwrap();
    set_override(&mut d, &third.id, None, 45).unwrap();
    d.settings.insert("enabled".into(), json!(false));

    let cleanup = |d: &mut Data, at| {
        // Expiry is routine maintenance, independent of an edit's Undo.
        assert!(prune_overrides(d, at).is_empty());
    };
    let keep = Duration::days(30);
    let tick = Duration::milliseconds(1);
    cleanup(&mut d, start + keep);
    assert!(alarm(&d, &first.id).is_none());
    cleanup(&mut d, start + keep + tick);
    assert!(d.settings["reminder_overrides"].get(&first.id).is_none());
    assert_eq!(alarms(&d, later, future)[0].id, second.id);
    assert!(alarm(&d, &third.id).is_none());
    cleanup(&mut d, later + keep);
    assert_eq!(alarm(&d, &second.id).unwrap().at, later.timestamp_millis());
    cleanup(&mut d, later + keep + tick);
    assert!(d.settings["reminder_overrides"].get(&second.id).is_none());
    assert!(alarms(&d, later + keep + tick, future).is_empty());
    cleanup(&mut d, future + keep + tick);
    assert!(!d.settings.contains_key("reminder_overrides"));
}

#[test]
fn orphan_cleanup_tracks_occurrence_skips_deadlines_defaults_and_clock_changes() {
    let now = utc("2027-01-01T00:00:00Z");
    let mut d = data(vec![series("2027-01-02", "daily")]);
    d.items[0].due = Some(day("2027-01-04"));
    d.items[0].due_alert = "on".into();
    let alerts = alarms(&d, now, utc("2027-01-04T09:00:00Z"));
    assert_eq!(alerts.len(), 4);
    for (n, a) in alerts.iter().enumerate() {
        set_override(&mut d, &a.id, None, 43 + n as i64).unwrap();
    }

    let check = |stale: &[time::Alarm], change: fn(&mut Data)| {
        let mut changed = d.clone();
        change(&mut changed);
        let removed = prune_overrides(&mut changed, now);
        assert_eq!(removed.len(), stale.len());
        for a in stale {
            assert!(removed.contains_key(&a.id));
        }
        assert!(prune_overrides(&mut changed, now).is_empty());
        // Restoring just the old overrides cannot revive an orphan.
        let kept = changed.clone();
        restore_overrides(&mut changed, removed.clone());
        assert_eq!(prune_overrides(&mut changed, now), removed);
        assert_eq!(changed, kept);
        // Restoring the edit as well revives only the intended overrides.
        changed.items = d.items.clone();
        changed.settings.retain(|k, _| k == "reminder_overrides");
        restore_overrides(&mut changed, removed);
        assert!(prune_overrides(&mut changed, now).is_empty());
        assert_eq!(d, changed);
    };
    check(&alerts[1..2], |d| {
        d.items[0].plans[0].skip.push(day("2027-01-03"))
    });
    check(&alerts[..3], |d| d.items[0].plans[0].start = Some(600));
    check(&alerts[..3], |d| d.items[0].plans[0].finished = true);
    check(&alerts[..3], |d| {
        d.settings.insert("defaults".into(), json!("15"));
    });
    check(&alerts[3..], |d| {
        d.settings.insert("due_time".into(), json!("10:00"));
    });
    check(&alerts, |d| {
        d.settings.insert("zone".into(), json!("America/New_York"));
    });
    check(&alerts, |d| d.items[0].done = true);
    check(&alerts, |d| d.items.clear());
}

#[test]
fn restoring_override_never_clobbers_a_newer_action_on_the_same_trigger() {
    let now = utc("2027-01-01T09:00:00Z");
    let mut d = data(vec![slot("2027-01-01", 540)]);
    let original = alarms(&d, now, now).pop().unwrap();
    set_override(&mut d, &original.id, None, 43).unwrap();
    d.items[0].done = true;
    let dismissed = prune_overrides(&mut d, now);
    d.items[0].done = false;
    let later = now + Duration::minutes(10);
    set_override(&mut d, &original.id, Some(later), 44).unwrap();
    restore_overrides(&mut d, dismissed);
    assert!(prune_overrides(&mut d, now).is_empty());
    let after = alarm(&d, &original.id).unwrap();
    assert_eq!(after.revision, 44);
    assert_eq!(after.at, later.timestamp_millis());
}

#[tokio::test]
async fn browser_delete_and_undo_preserve_snooze_across_sqlite_reopen_and_request_replay() {
    use axum::http::{HeaderMap, header};
    use planner::{
        auth::{self, Key, Pair},
        db::{Database, Snapshot},
        operations,
    };

    async fn snapshot(db: &Database) -> Snapshot {
        let mut c = db.pool.acquire().await.unwrap();
        db.snapshot(&mut c).await.unwrap()
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("planner.sqlite");
    let db = Database::open(&path, chrono_tz::UTC).await.unwrap();
    let inbox = snapshot(&db).await.data.lists[0].id;
    let code = auth::issue(&mut db.pool.acquire().await.unwrap())
        .await
        .unwrap()
        .code;
    let (_, web) = auth::pair(
        &db,
        Pair {
            code,
            name: "Test".into(),
            native: false,
        },
    )
    .await
    .unwrap();
    let mut headers = HeaderMap::new();
    headers.insert(
        header::COOKIE,
        format!("{}={}", auth::COOKIE, web.unwrap())
            .parse()
            .unwrap(),
    );
    let key = Key::parse(&headers).unwrap();

    let now = Utc::now();
    let day = (now + Duration::days(3)).date_naive();
    operations::run(
        &db,
        &key,
        "create_task",
        json!({
            "operation_id":Uuid::new_v4(), "title":"Brief", "list_id":inbox,
            "session":{"day":day, "start":"08:00"}
        }),
    )
    .await
    .unwrap();
    let source = snapshot(&db).await;
    let original = alarms(&source.data, now, now + Duration::days(4))
        .pop()
        .unwrap();
    let snooze = json!({
        "operation_id":Uuid::new_v4(), "id":original.id,
        "expected_revision":original.revision, "until":original.at + 300_000
    });
    let snoozed = operations::run(&db, &key, "snooze_reminder", snooze.clone())
        .await
        .unwrap();
    let delete = json!({
        "operation_id":Uuid::new_v4(),
        "steps":[{"name":"delete_task", "arguments":{
            "id":original.item_id, "expected_revision":original.revision
        }}]
    });
    let deleted = operations::edit(&db, &key, "batch", delete.clone())
        .await
        .unwrap();
    assert_eq!(deleted["undoable"], true);
    db.pool.close().await;

    let db = Database::open(&path, chrono_tz::UTC).await.unwrap();
    assert_eq!(
        operations::run(&db, &key, "snooze_reminder", snooze)
            .await
            .unwrap(),
        snoozed
    );
    let gone = snapshot(&db).await;
    assert_eq!(deleted["seq"], gone.seq);
    assert!(!gone.data.settings.contains_key("reminder_overrides"));
    assert!(gone.data.items.is_empty());
    let undo = json!({"operation_id":Uuid::new_v4(), "undo_id":delete["operation_id"]});
    let restored = operations::edit(&db, &key, "undo", undo.clone())
        .await
        .unwrap();
    assert_eq!(
        operations::edit(&db, &key, "batch", delete).await.unwrap(),
        deleted
    );
    assert_eq!(
        operations::edit(&db, &key, "undo", undo).await.unwrap(),
        restored
    );
    db.pool.close().await;

    let db = Database::open(&path, chrono_tz::UTC).await.unwrap();
    let current = snapshot(&db).await;
    assert_eq!(restored["seq"], current.seq);
    let alert = alarm(&current.data, &original.id).unwrap();
    assert_eq!(alert.at, original.at + 300_000);
    assert_eq!(alert.revision, current.seq);
    db.pool.close().await;
}

#[test]
fn validate_user_supplied_time_and_preferences() {
    for good in ["00:00", "23:59", "05:09"] {
        assert!(time::clock(good).is_some());
    }
    for bad in [
        "-1:00", "1:05", "24:00", "14:60", "aa:bb", "7pm", " 01:15", "00:00:00",
    ] {
        assert_eq!(time::clock(bad), None);
    }
    for (key, value) in [
        ("zone", json!("Boston")),
        ("enabled", json!("true")),
        ("defaults", json!("1,foo")),
        ("defaults", json!("0,")),
        ("defaults", json!("+1")),
        ("due_time", json!("24:00")),
        ("reminder_overrides", json!({"x":true})),
    ] {
        let mut d = Data::default();
        d.settings.insert(key.into(), value);
        assert!(validate_settings(&d).is_err(), "{key}");
    }
    let p = slot("2027-12-31", 1380);
    validate_plan(&p).unwrap();
    for bad in [
        Plan {
            minutes: 61,
            ..p.clone()
        },
        Plan {
            minutes: 0,
            ..p.clone()
        },
        Plan {
            start: Some(-1),
            ..p.clone()
        },
        Plan {
            start: Some(i32::MAX),
            ..p.clone()
        },
        Plan {
            repeat: Some("year".into()),
            ..p.clone()
        },
        Plan {
            until: Some(p.day),
            ..p.clone()
        },
        Plan {
            carry: Some("25:00".into()),
            ..p.clone()
        },
        Plan {
            start: None,
            alert: "5".into(),
            ..p.clone()
        },
        Plan {
            alert: "-1".into(),
            ..p.clone()
        },
        Plan {
            month_anchor: Some(32),
            ..p.clone()
        },
        Plan {
            skip: vec![p.day, p.day],
            ..series("2027-12-31", "weekly")
        },
        Plan {
            skip: vec![day("2028-01-01")],
            ..series("2027-12-31", "weekly")
        },
        Plan {
            until: Some(p.day),
            skip: vec![p.day],
            ..series("2027-12-31", "weekly")
        },
    ] {
        assert!(validate_plan(&bad).is_err(), "{bad:?}");
    }
    let untimed = Plan {
        start: None,
        ..p.clone()
    };
    let duplicate = item(vec![untimed.clone(), untimed.clone()]);
    assert_eq!(
        validate_item(&duplicate).unwrap_err().code,
        "day_entry_exists"
    );
    let appointment = Item {
        event: true,
        ..item(vec![untimed.clone()])
    };
    assert!(validate_item(&appointment).is_err());
    let no_due = Item {
        due_alert: "on".into(),
        ..Item::default()
    };
    assert!(validate_item(&no_due).is_err());
    validate_item(&item(vec![p, untimed])).unwrap();
}

#[test]
fn slots_that_cross_a_clock_change_use_real_durations_for_overlap() {
    let p = slot("2024-03-10", 105);
    let mut d = data(vec![p.clone()]);
    d.settings.insert("zone".into(), json!("America/New_York"));
    // 1:45 AM EST plus 60 minutes ends at 3:45 AM EDT.
    assert_eq!(overlaps(&d, p.day, 210, 15, None).len(), 1);
    assert!(overlaps(&d, p.day, 225, 15, None).is_empty());
}

#[test]
fn moving_an_alert_replaces_its_id_and_keeps_the_other_triggers() {
    let p = slot("2027-04-01", 540);
    let mut d = data(vec![p, slot("2027-04-02", 540)]);
    d.items[0].due = Some(day("2027-04-03"));
    d.items[0].due_alert = "on".into();
    let from = utc("2027-04-01T00:00:00Z");
    let to = utc("2027-04-04T00:00:00Z");
    let old = alarms(&d, from, to);
    assert_eq!(old.len(), 3);
    set_override(&mut d, &old[0].id, Some(utc("2027-04-01T09:40:00Z")), 43).unwrap();
    d.items[0].plans[0].start = Some(600);
    d.items[0].title = "Ready for launch".into();
    d.items[0].revision = 44;
    let changed = alarms(&d, from, to);
    assert_eq!(changed.len(), 3);
    assert_ne!(changed[0].id, old[0].id);
    assert_eq!(
        changed[0].at,
        utc("2027-04-01T10:00:00Z").timestamp_millis()
    );
    assert!(alarm(&d, &old[0].id).is_none());
    for n in [1, 2] {
        assert_eq!(changed[n].id, old[n].id);
        assert_eq!(changed[n].revision, 44);
        assert_eq!(changed[n].title, "Ready for launch");
    }
    assert_eq!(alarms(&d, from, to), changed);
}

#[test]
fn default_leads_only_change_schedules_that_inherit_them() {
    let mut d = data(vec![
        Plan {
            alert: "off".into(),
            ..slot("2027-04-01", 540)
        },
        slot("2027-04-02", 540),
    ]);
    d.items[0].timing = "15,0".into();
    let from = utc("2027-04-01T00:00:00Z");
    let to = utc("2027-04-04T00:00:00Z");
    let original = alarms(&d, from, to);
    assert_eq!(original.len(), 2);
    d.settings.insert("defaults".into(), json!("30,10,0"));
    assert_eq!(alarms(&d, from, to), original);
    d.items[0].timing.clear();
    let revised = alarms(&d, from, to);
    assert_eq!(
        revised.iter().map(|a| a.lead).collect::<Vec<_>>(),
        vec![Some(30), Some(10), Some(0)]
    );
    assert!(revised.iter().all(|a| a.day == day("2027-04-02")));
}

#[test]
fn new_frequency_preserves_existing_exceptions_without_duplicating_detached_work() {
    let mut p = series("2027-01-11", "weekly");
    p.until = Some(day("2027-02-01"));
    p.skip = vec![day("2027-01-18"), day("2027-02-01")];
    let at = day("2027-01-25");
    let change = Plan {
        repeat: Some("daily".into()),
        day: at,
        ..p.clone()
    };
    for scope in [Scope::Future, Scope::All] {
        let result = split_series(&p, at, Some(change.clone()), scope).unwrap();
        for skipped in &p.skip {
            assert!(!result.iter().any(|plan| occurs(plan, *skipped)));
        }
        assert!(occurs(result.last().unwrap(), at.succ_opt().unwrap()));
        for split in result {
            validate_plan(&split).unwrap();
        }
    }
}

#[test]
fn distant_appointment_enters_the_phone_window_one_alert_at_a_time() {
    let mut data = data(vec![slot("2028-06-14", 540)]);
    data.items[0].event = true;
    data.items[0].timing = "5,0".into();
    let meeting = utc("2028-06-14T09:00:00Z");
    let window = Duration::days(30);
    let next = |at| alarms(&data, at, at + window);
    assert!(next(utc("2027-06-14T09:00:00Z")).is_empty());
    let early = meeting - Duration::minutes(5);
    assert!(next(early - window - Duration::milliseconds(1)).is_empty());
    let first = next(early - window);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0].at, early.timestamp_millis());
    let both = next(meeting - window);
    assert_eq!(both.len(), 2);
    assert_eq!(first[0], both[0]);
    assert_eq!(both[1].at, meeting.timestamp_millis());
    assert_eq!(next(early + Duration::seconds(1)), both[1..]);
    assert!(next(meeting + Duration::seconds(1)).is_empty());
}

#[test]
fn moving_a_clipped_monthly_occurrence_anchors_the_whole_series() {
    let mut root = series("2027-01-31", "monthly");
    root.until = Some(day("2027-04-30"));
    root.skip = vec![day("2027-03-31")];
    let revised = split_series(
        &root,
        day("2027-02-28"),
        Some(Plan {
            day: day("2027-02-27"),
            ..root.clone()
        }),
        Scope::All,
    )
    .unwrap();
    assert_eq!(revised[0].skip, vec![day("2027-03-27")]);
    assert_eq!(
        occurrences(&revised[0], day("2027-01-01"), day("2027-05-01")),
        vec![day("2027-01-27"), day("2027-02-27"), day("2027-04-27")]
    );
    let original = series("2027-02-27", "monthly");
    let shifted = split_series(
        &original,
        day("2027-03-27"),
        Some(Plan {
            day: day("2027-03-31"),
            ..original.clone()
        }),
        Scope::All,
    )
    .unwrap();
    assert_eq!(shifted[0].day, day("2027-02-28"));
    assert!(occurs(&shifted[0], day("2027-03-31")));
}
