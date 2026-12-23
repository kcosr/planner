//! A notification acts on what it showed, or changes nothing.
use super::*;

const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;

fn at(state: &mut Value, now: i64, op: &str, arg: Value) -> Result<Value> {
    let response = run(json!({"state":state,"op":op,"arg":arg,"now":now}))?;
    if let Some(next) = response.get("state") {
        *state = serde_json::from_str(&next.to_string()).unwrap();
    }
    Ok(response["result"].clone())
}

fn plan(fields: Value) -> Value {
    let mut p =
        json!({"id":PLAN,"revision":40,"day":"2027-01-01","start":540,"minutes":30,"alert":"0"});
    p.as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    p
}

fn task(plans: Value) -> Value {
    let mut i = item("Write", "", 40);
    i["plans"] = plans;
    i
}

/// Rows as the phone's delivery window receives them.
fn rows(s: &mut Value, now: i64) -> Vec<Value> {
    at(s, now, "alarms", json!({})).unwrap()["alarms"]
        .as_array()
        .unwrap()
        .clone()
}

fn tap(row: &Value, action: &str) -> Value {
    json!({"operation_id":Uuid::new_v4(),"id":row["id"],"at":row["at"],"basis":row["basis"],"action":action})
}

fn snooze(row: &Value, until: i64) -> Value {
    let mut v = tap(row, "snooze");
    v["until"] = json!(until);
    v
}

#[test]
fn a_second_tap_or_restart_saves_once() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    assert_eq!(row["primary"], "finish");
    let mut save = tap(&row, "snooze");
    save["minutes"] = json!(10);
    let now = row["at"].as_i64().unwrap() + 20_000;
    let first = at(&mut s, now, "alert_action", save.clone()).unwrap();
    assert_eq!(first["until"], now + 10 * MINUTE);
    // Android can deliver the same tap again after the process is replaced.
    let again = at(&mut s, now + 5_000, "alert_action", save.clone()).unwrap();
    assert_eq!(again, first);
    assert_eq!(get(&mut s, "status")["pending"], 1);
    assert_eq!(rows(&mut s, now)[0]["at"], first["until"]);
    // Another button of that notification no longer describes this alert.
    for action in ["dismiss", "finish", "complete"] {
        let e = at(&mut s, now, "alert_action", tap(&row, action)).unwrap_err();
        assert_eq!(e.code, "stale_alert", "{action}");
    }
    save["minutes"] = json!(30);
    let e = at(&mut s, now, "alert_action", save).unwrap_err();
    assert_eq!(e.code, "operation_mismatch");
    assert_eq!(get(&mut s, "status")["pending"], 1);
}

#[test]
fn a_moved_finished_or_dismissed_session_leaves_the_old_notification_inert() {
    let original = plan(json!({}));
    let remote = [
        json!([plan(json!({"revision":41,"start":600}))]),
        json!([plan(json!({"revision":41,"finished":true}))]),
        json!([]),
    ];
    for plans in remote {
        let mut s = paired(json!([task(json!([original]))]));
        let row = rows(&mut s, NOW)[0].clone();
        let mut next = task(plans);
        next["revision"] = json!(41);
        call(&mut s, "pull", feed(Some(40), 41, json!([next]))).unwrap();
        for action in ["dismiss", "finish", "complete"] {
            let e = call(&mut s, "alert_action", tap(&row, action)).unwrap_err();
            assert_eq!(e.code, "stale_alert");
        }
        let shown = json!({"id":row["id"],"at":row["at"]});
        assert_eq!(
            call(&mut s, "alert", shown).unwrap_err().code,
            "stale_alert"
        );
        assert_eq!(get(&mut s, "status")["pending"], 0);
    }
}

#[test]
fn finishing_one_occurrence_keeps_the_series_and_its_deadline() {
    let mut base = task(json!([plan(json!({"repeat":"daily"}))]));
    base["due"] = json!("2027-01-20");
    let mut s = paired(json!([base]));
    let before = rows(&mut s, NOW);
    let done = call(&mut s, "alert_action", tap(&before[1], "finish")).unwrap();
    assert_eq!(done["undoable"], true);
    assert_eq!(done["until"], Value::Null);
    let days = |rows: Vec<Value>| rows.iter().map(|r| r["day"].clone()).collect::<Vec<_>>();
    let mut expected = days(before);
    let finished = expected.remove(1);
    assert_eq!(days(rows(&mut s, NOW)), expected);
    let task = &get(&mut s, "snapshot")["items"][0];
    assert_eq!(task["due"], "2027-01-20");
    assert!(!task["done"].as_bool().unwrap_or(false));
    let msg = attempt(&mut s);
    let sent = &msg["body"]["steps"][0];
    assert_eq!(sent["name"], "finish_session");
    assert_eq!(sent["arguments"]["occurrence"], finished);
    // The exception keeps one identity through a retry.
    assert!(sent["arguments"]["exception_id"].is_string());
}

#[test]
fn pending_snoozes_and_dismissals_follow_a_routine_reorder_and_its_undo() {
    let original = task(json!([plan(
        json!({"start":null,"repeat":"daily","alert":"08:30"})
    )]));
    let moved = task(json!([
        plan(json!({"start":null,"repeat":"daily","alert":"08:30","skip":["2027-01-01"]})),
        plan(json!({"id":OTHER,"start":null,"routine":true,"alert":"08:30","order":2000}))
    ]));
    let mut ordered = original.clone();
    ordered["plans"][0]["day_orders"] = json!({"2027-01-01":2000});
    for (start, end, target) in [
        (&original, &ordered, PLAN),
        (&ordered, &original, PLAN),
        // A pre-upgrade drag can still arrive with a detached ID.
        (&original, &moved, OTHER),
        (&moved, &original, PLAN),
    ] {
        for dismiss in [false, true] {
            let mut s = paired(json!([start]));
            let row = rows(&mut s, NOW)[0].clone();
            let until = row["at"].as_i64().unwrap() + 30 * MINUTE;
            call(&mut s, "alert_action", snooze(&row, until)).unwrap();
            let choice = rows(&mut s, NOW)[0].clone();
            if dismiss {
                call(&mut s, "alert_action", tap(&choice, "dismiss")).unwrap();
            } else {
                call(&mut s, "alert_action", snooze(&choice, until + 30 * MINUTE)).unwrap();
            }
            let mut remote = end.clone();
            remote["revision"] = json!(42);
            for p in remote["plans"].as_array_mut().unwrap() {
                p["revision"] = json!(42);
            }
            call(&mut s, "pull", feed(Some(40), 42, json!([remote]))).unwrap();
            assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
            let saved = rows(&mut s, NOW);
            if dismiss {
                assert_eq!(saved[0]["day"], "2027-01-02");
            } else {
                assert_eq!(saved[0]["plan_id"], target);
                assert_eq!(saved[0]["at"], until + 30 * MINUTE);
            }
            let expected = row["id"]
                .as_str()
                .unwrap()
                .replace(row["plan_id"].as_str().unwrap(), target);
            let msg = attempt(&mut s);
            assert_eq!(msg["body"]["id"], expected);
            assert_eq!(msg["body"]["until"], until);
            let mut pull = feed(Some(42), 43, json!([]));
            pull["settings"][OVERRIDES] = json!({expected.clone():{"at":until,"revision":43}});
            ack(&mut s, &msg, 43, false);
            call(&mut s, "pull", pull).unwrap();
            let second = attempt(&mut s);
            assert_eq!(second["body"]["id"], expected);
            assert_eq!(
                second["action"],
                if dismiss {
                    "dismiss_reminder"
                } else {
                    "snooze_reminder"
                }
            );
        }
    }
    // A new clock on that date is a new trigger. It must not inherit a
    // dismissal that the user made against the previous clock.
    let mut s = paired(json!([original]));
    let row = rows(&mut s, NOW)[0].clone();
    call(&mut s, "alert_action", tap(&row, "dismiss")).unwrap();
    let mut changed = moved;
    changed["revision"] = json!(41);
    changed["plans"][1]["alert"] = json!("09:10");
    call(&mut s, "pull", feed(Some(40), 41, json!([changed]))).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(rows(&mut s, NOW)[0]["at"], NOW + 550 * MINUTE);
}

#[test]
fn routine_complete_checks_just_the_alert_date_even_alongside_an_earlier_deadline() {
    let mut base = task(json!([plan(
        json!({"start":null,"repeat":"daily","alert":"08:30"})
    )]));
    base["due"] = json!("2026-12-29");
    base["due_repeat"] = json!({"every":"daily"});
    let mut s = paired(json!([base]));
    let before = rows(&mut s, NOW);
    let row = &before[1];
    assert_eq!(row["primary"], "complete");
    assert_eq!(row["basis"]["routine"], true);
    let action = tap(row, "complete");
    let shown = call(&mut s, "alert", action.clone()).unwrap();
    assert_eq!(shown["next_due"], Value::Null);
    let receipt = call(&mut s, "alert_action", action.clone()).unwrap();
    assert_eq!(receipt["next_due"], Value::Null);
    assert_eq!(call(&mut s, "alert_action", action).unwrap(), receipt);
    assert_eq!(
        call(&mut s, "alert_action", tap(row, "complete"))
            .unwrap_err()
            .code,
        "stale_alert"
    );
    let after = rows(&mut s, NOW);
    assert_eq!(after.len(), before.len() - 1);
    assert_eq!(after[0]["id"], before[0]["id"]);
    assert_eq!(after[1]["id"], before[2]["id"]);
    let sent = attempt(&mut s);
    let command = &sent["body"]["steps"][0];
    assert_eq!(command["name"], "finish_day_entry");
    assert_eq!(command["arguments"]["occurrence"], row["day"]);
    let id = &command["arguments"]["exception_id"];
    assert!(id.is_string());
    let item = &get(&mut s, "snapshot")["items"][0];
    assert_eq!(item["done"], false);
    assert_eq!(item["due"], "2026-12-29");
    assert_eq!(item["completions"], json!([]));
    let checked = item["plans"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == *id)
        .unwrap();
    assert_eq!(checked["routine"], true);
    assert_eq!(checked["day"], row["day"]);
    assert_eq!(checked["finished"], true);
}

#[test]
fn a_delivered_routine_notification_can_still_complete_or_snooze_after_a_drag() {
    let base = task(json!([plan(
        json!({"start":null,"repeat":"daily","alert":"08:30","order":1024})
    )]));
    let neighbor = Uuid::new_v4();
    let mut other = item("Stretch", "", 40);
    other["id"] = json!(OTHER);
    other["plans"] =
        json!([{"id":neighbor,"day":"2027-01-01","minutes":60,"order":2048,"revision":40}]);
    let mut s = paired(json!([base, other]));
    let row = rows(&mut s, NOW)[0].clone();
    let now = row["at"].as_i64().unwrap();
    let clock = get(&mut s, "status")["alarm_seq"].clone();
    at(
        &mut s,
        now,
        "edit",
        batch(json!([step(
            "reorder_day_entry",
            json!({"id":PLAN,"occurrence":row["day"],"expected_revision":40,"after":neighbor})
        )])),
    )
    .unwrap();
    assert_eq!(get(&mut s, "status")["alarm_seq"], clock);
    let mut later = s.clone();
    at(
        &mut later,
        now,
        "alert_action",
        snooze(&row, now + 10 * MINUTE),
    )
    .unwrap();
    let snoozed = &rows(&mut later, now)[0];
    assert_eq!(snoozed["id"], row["id"]);
    assert_eq!(snoozed["at"], now + 10 * MINUTE);
    at(&mut s, now, "alert_action", tap(&row, "complete")).unwrap();
    let items = &s["working"]["items"];
    let item = items
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == TASK)
        .unwrap();
    assert_eq!(item["done"], false);
    assert!(
        item["plans"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["finished"] == true && p["day"] == row["day"] && p["order"] == 3072)
    );
}

#[test]
fn a_day_alert_cannot_change_from_task_to_occurrence_or_back_during_unlock() {
    let day = |repeat: bool, revision| {
        let mut item = task(json!([plan(
            json!({"start":null,"repeat":repeat.then_some("daily"),"revision":revision,"alert":"08:00"})
        )]));
        item["revision"] = json!(revision);
        item
    };
    for initial in [false, true] {
        let mut s = paired(json!([day(initial, 40)]));
        let before = rows(&mut s, NOW)[0].clone();
        call(
            &mut s,
            "pull",
            feed(Some(40), 41, json!([day(!initial, 41)])),
        )
        .unwrap();
        let after = &rows(&mut s, NOW)[0];
        assert_eq!(before["id"], after["id"]);
        assert_eq!(before["at"], after["at"]);
        assert_eq!(
            call(&mut s, "alert_action", tap(&before, "complete"))
                .unwrap_err()
                .code,
            "stale_alert"
        );
        assert_eq!(get(&mut s, "status")["pending"], 0);
        call(&mut s, "alert_action", tap(after, "complete")).unwrap();
        assert_eq!(get(&mut s, "snapshot")["items"][0]["done"], initial);
    }
}

#[test]
fn a_new_day_retires_yesterdays_routine_alert_but_keeps_an_explicit_snooze() {
    let mut s = paired(json!([task(json!([plan(
        json!({"start":null,"repeat":"daily","alert":"23:59"})
    )]))]));
    let yesterday = rows(&mut s, NOW)[0].clone();
    let next_day = NOW + DAY;
    assert_eq!(yesterday["expires_at"], next_day);
    let mut snoozed = s.clone();
    let request = |shown: &Value| json!({"from":next_day - 30 * MINUTE, "active":[{"id":shown["id"],"at":shown["at"]}]});
    let response = at(&mut s, next_day, "alarms", request(&yesterday)).unwrap();
    assert_eq!(response["alarms"][0]["day"], "2027-01-02");
    assert_eq!(
        at(
            &mut s,
            next_day,
            "alert_action",
            tap(&yesterday, "complete")
        )
        .unwrap_err()
        .code,
        "stale_alert"
    );
    let until = next_day + 10 * MINUTE;
    let stale = json!({"operation_id":Uuid::new_v4(),"action":"snooze_reminder",
        "body":{"id":yesterday["id"],"expected_revision":yesterday["revision"],"until":until}});
    assert_eq!(
        at(&mut s, next_day, "edit", stale).unwrap_err().code,
        "stale_alert"
    );
    call(&mut snoozed, "alert_action", snooze(&yesterday, until)).unwrap();
    let response = at(&mut snoozed, next_day, "alarms", request(&yesterday)).unwrap();
    let moved = &response["alarms"][0];
    assert_eq!(moved["id"], yesterday["id"]);
    assert_eq!(moved["at"], until);
    assert_eq!(moved["expires_at"], next_day + DAY);
    at(&mut snoozed, until, "alert_action", tap(moved, "complete")).unwrap();
    assert_eq!(rows(&mut snoozed, until)[0]["day"], "2027-01-02");
    assert_eq!(get(&mut snoozed, "snapshot")["items"][0]["done"], false);
}

#[test]
fn routine_expiry_uses_the_calendar_zone_across_short_and_long_days() {
    for (date, utc_start, hours) in [
        ("2027-03-14", "2027-03-14T05:00:00Z", 23),
        ("2027-11-07", "2027-11-07T04:00:00Z", 25),
    ] {
        let start = utc_start
            .parse::<DateTime<Utc>>()
            .unwrap()
            .timestamp_millis();
        let entry = plan(json!({"day":date,"start":null,"routine":true,"alert":"00:00"}));
        let mut initial = feed(None, 40, json!([task(json!([entry]))]));
        initial["settings"]["zone"] = json!("America/New_York");
        let mut s = Value::Null;
        at(&mut s, start - MINUTE, "pull", initial).unwrap();
        let row = &rows(&mut s, start - MINUTE)[0];
        assert_eq!(row["at"], start);
        let end = start + hours * 60 * MINUTE;
        assert_eq!(row["expires_at"], end);
        let request = json!({"active":[{"id":row["id"],"at":row["at"]}]});
        assert_eq!(
            at(&mut s, end - 1, "alarms", request.clone()).unwrap()["alarms"][0]["id"],
            row["id"]
        );
        assert_eq!(
            at(&mut s, end, "alarms", request).unwrap()["alarms"],
            json!([])
        );
    }
}

#[test]
fn monthly_completion_advances_only_the_deadline_that_was_shown() {
    let mut base = item("Rent", "", 40);
    base["due"] = json!("2027-01-31");
    base["due_alert"] = json!("on");
    base["due_repeat"] = json!({"every":"monthly","day":31});
    let mut s = paired(json!([base]));
    let now = NOW + 30 * DAY;
    let list = rows(&mut s, now);
    let row = list[0].clone();
    assert_eq!(row["primary"], "complete");
    let shown = json!({"id":row["id"],"at":row["at"]});
    let details = at(&mut s, now, "alert", shown).unwrap();
    assert_eq!(details["next_due"], "2027-02-28");
    let save = tap(&row, "complete");
    let first = at(&mut s, now, "alert_action", save.clone()).unwrap();
    assert_eq!(first["next_due"], "2027-02-28");
    assert_eq!(at(&mut s, now, "alert_action", save).unwrap(), first);
    let e = at(&mut s, now, "alert_action", tap(&row, "complete")).unwrap_err();
    assert_eq!(e.code, "stale_alert");
    assert_eq!(get(&mut s, "snapshot")["items"][0]["due"], "2027-02-28");
    assert_eq!(get(&mut s, "status")["pending"], 1);
}

#[test]
fn a_day_reminder_cannot_complete_a_newer_monthly_deadline() {
    let mut base = task(json!([
        {"id":PLAN,"revision":40,"day":"2027-01-01","minutes":30,"alert":"09:00"}
    ]));
    base["due"] = json!("2027-01-05");
    base["due_repeat"] = json!({"every":"monthly","day":5});
    let mut s = paired(json!([base]));
    let row = rows(&mut s, NOW)[0].clone();
    assert_eq!(row["kind"], "day");
    assert!(row.get("expires_at").is_none());
    let mut next = base.clone();
    next["revision"] = json!(41);
    next["due"] = json!("2027-02-05");
    call(&mut s, "pull", feed(Some(40), 41, json!([next]))).unwrap();
    let e = call(&mut s, "alert_action", tap(&row, "complete")).unwrap_err();
    assert_eq!(e.code, "stale_alert");
    // The reminder itself did not change, so it can still be snoozed.
    call(&mut s, "alert_action", snooze(&row, NOW + DAY)).unwrap();
    assert_eq!(get(&mut s, "snapshot")["items"][0]["due"], "2027-02-05");
}

#[test]
fn an_appointment_offers_no_completion() {
    let mut base = task(json!([plan(json!({}))]));
    base["event"] = json!(true);
    let mut s = paired(json!([base]));
    let row = rows(&mut s, NOW)[0].clone();
    assert_eq!(row["primary"], Value::Null);
    let shown = json!({"id":row["id"],"at":row["at"]});
    let details = call(&mut s, "alert", shown).unwrap();
    assert_eq!(
        (&details["event"], &details["finish"]),
        (&json!(true), &json!(false))
    );
    for action in ["complete", "finish"] {
        let e = call(&mut s, "alert_action", tap(&row, action)).unwrap_err();
        assert_eq!(e.code, "invalid_input");
    }
    call(&mut s, "alert_action", tap(&row, "dismiss")).unwrap();
    assert!(rows(&mut s, NOW).is_empty());
}

#[test]
fn snoozing_twice_offline_sends_the_last_time_without_a_conflict() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let first = start + 10 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, first)).unwrap();
    let row = rows(&mut s, first)[0].clone();
    assert_eq!(row["at"], first);
    let last = first + 60 * MINUTE;
    at(&mut s, first, "alert_action", snooze(&row, last)).unwrap();

    // Reconnect after the first snooze already rang, with or without a pull.
    for pull in [true, false] {
        let mut s = s.clone();
        if pull {
            at(
                &mut s,
                first + MINUTE,
                "pull",
                feed(Some(40), 41, json!([])),
            )
            .unwrap();
        }
        let sent = at(&mut s, first + MINUTE, "attempt", json!({})).unwrap();
        let msg: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
        assert_eq!(msg["action"], "snooze_reminder");
        assert_eq!(msg["body"]["until"], last);
        let status = at(&mut s, first + MINUTE, "status", json!({})).unwrap();
        assert_eq!(
            (&status["conflicts"], &status["pending"]),
            (&json!([]), &json!(1))
        );
    }

    // Another device's different choice still needs a decision.
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] =
        json!({row["id"].as_str().unwrap():{"at":last + DAY,"revision":41}});
    at(&mut s, first + MINUTE, "pull", remote).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(
        status["conflicts"][0]["phone"]["settings"][OVERRIDES][row["id"].as_str().unwrap()]["at"],
        last
    );
    assert_eq!(status["pending"], 1);
}

#[test]
fn a_snooze_that_expired_in_transit_needs_no_review() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let until = start + 10 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, until)).unwrap();
    let sent = at(&mut s, start, "attempt", json!({})).unwrap();
    let msg: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
    let reply = json!({
        "operation_id":msg["operation_id"],
        "error":{"code":"invalid_input","message":"Choose a future snooze time.","retryable":false},
    });
    at(&mut s, until + 1, "receipt", reply).unwrap();
    let status = at(&mut s, until + 1, "status", json!({})).unwrap();
    assert_eq!(
        (&status["pending"], &status["conflicts"]),
        (&json!(0), &json!([]))
    );
}

#[test]
fn a_local_clock_is_queued_as_one_instant() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"]["zone"] = json!("America/New_York");
    call(&mut s, "pull", remote).unwrap();
    let row = rows(&mut s, NOW)[0].clone();
    let save = json!({"operation_id":Uuid::new_v4(),"action":"snooze_reminder",
        "body":{"id":row["id"],"expected_revision":row["revision"],"day":"2027-03-14","clock":"02:30"}});
    call(&mut s, "edit", save).unwrap();
    let body = attempt(&mut s)["body"].clone();
    // 2:30 is skipped that night and becomes 3:30 EDT.
    let expected = DateTime::parse_from_rfc3339("2027-03-14T07:30:00Z").unwrap();
    assert_eq!(body["until"], expected.timestamp_millis());
    assert!(body.get("day").is_none() && body.get("clock").is_none());
    let both = json!({"operation_id":Uuid::new_v4(),"action":"snooze_reminder",
        "body":{"id":row["id"],"expected_revision":row["revision"],"until":NOW + DAY,"day":"2027-03-14","clock":"02:30"}});
    assert_eq!(
        call(&mut s, "edit", both).unwrap_err().code,
        "invalid_input"
    );
}

#[test]
fn choices_match_the_shared_rules() {
    let mut s = paired(json!([task(json!([plan(json!({"alert":"30"}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let now = row["at"].as_i64().unwrap();
    let shown = json!({"id":row["id"],"at":row["at"]});
    let details = at(&mut s, now, "alert", shown).unwrap();
    let names: Vec<_> = details["snooze"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["choice"].as_str().unwrap())
        .collect();
    assert_eq!(names[0], "10m");
    assert!(names.contains(&"tomorrow"));
    assert_eq!(details["zone"], "UTC");
    assert_eq!(details["alarm"]["id"], row["id"]);
    for bad in [
        json!({}),
        json!({"minutes":10,"until":now + DAY}),
        json!({"minutes":0}),
        json!({"until":now}),
    ] {
        let mut save = tap(&row, "snooze");
        save.as_object_mut()
            .unwrap()
            .extend(bad.as_object().unwrap().clone());
        assert_eq!(
            at(&mut s, now, "alert_action", save).unwrap_err().code,
            "invalid_input"
        );
    }
}

#[test]
fn finish_applies_only_to_the_session_time_that_was_shown() {
    // A Day list clock kept on a session does not move with it.
    let mut s = paired(json!([task(json!([plan(
        json!({"start":600,"alert":"off","carry":"09:00"})
    )]))]));
    let row = rows(&mut s, NOW)[0].clone();
    assert_eq!(row["primary"], "finish");
    let mut next = task(json!([plan(
        json!({"revision":41,"start":660,"alert":"off","carry":"09:00"})
    )]));
    next["revision"] = json!(41);
    call(&mut s, "pull", feed(Some(40), 41, json!([next]))).unwrap();
    let current = rows(&mut s, NOW)[0].clone();
    assert_eq!((&current["id"], &current["at"]), (&row["id"], &row["at"]));
    let e = call(&mut s, "alert_action", tap(&row, "finish")).unwrap_err();
    assert_eq!(e.code, "stale_alert");
    assert_eq!(get(&mut s, "status")["pending"], 0);
    // The reminder is the same one, and its refreshed notification works.
    call(&mut s.clone(), "alert_action", tap(&row, "dismiss")).unwrap();
    call(&mut s, "alert_action", tap(&current, "finish")).unwrap();
    assert_eq!(
        get(&mut s, "snapshot")["items"][0]["plans"][0]["finished"],
        true
    );
}

#[test]
fn complete_applies_only_to_the_deadline_rule_that_was_shown() {
    let mut base = item("Rent", "", 40);
    base["due"] = json!("2027-01-05");
    base["due_alert"] = json!("on");
    base["due_repeat"] = json!({"every":"monthly","day":5});
    let mut s = paired(json!([base]));
    let row = rows(&mut s, NOW)[0].clone();
    // The same date no longer repeats. Complete would close the task.
    let mut next = base.clone();
    next["revision"] = json!(41);
    next["due_repeat"] = Value::Null;
    call(&mut s, "pull", feed(Some(40), 41, json!([next]))).unwrap();
    let e = call(&mut s, "alert_action", tap(&row, "complete")).unwrap_err();
    assert_eq!(e.code, "stale_alert");
    let current = rows(&mut s, NOW)[0].clone();
    assert_eq!((&current["id"], &current["at"]), (&row["id"], &row["at"]));
    let done = call(&mut s, "alert_action", tap(&current, "complete")).unwrap();
    assert!(done["next_due"].is_null());
    assert_eq!(get(&mut s, "snapshot")["items"][0]["done"], true);
}

#[test]
fn a_conflicting_snooze_stops_asking_once_its_time_passes() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let mine = start + 10 * MINUTE;
    let theirs = start + 60 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, mine)).unwrap();
    let id = row["id"].as_str().unwrap();
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] = json!({id:{"at":theirs,"revision":41}});
    at(&mut s, start + 5 * MINUTE, "pull", remote).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);

    assert_eq!(status["conflicts"][0]["later_snooze"], theirs);
    // Before then the owner still has to choose.
    let current = rows(&mut s, start + 5 * MINUTE)[0].clone();
    assert_eq!(current["at"], theirs);
    let blocked = snooze(&current, theirs + MINUTE);
    let e = at(&mut s, start + 5 * MINUTE, "alert_action", blocked.clone()).unwrap_err();
    assert_eq!(e.code, "conflict");

    let clear = |s: &mut Value, pending: i64| {
        let status = get(s, "status");
        assert_eq!(
            (&status["conflicts"], &status["pending"]),
            (&json!([]), &json!(pending))
        );
    };
    // Any later sync step clears it.
    let mut pulled = s.clone();
    at(&mut pulled, mine, "pull", feed(Some(41), 41, json!([]))).unwrap();
    clear(&mut pulled, 0);
    let mut sent = s.clone();
    assert!(at(&mut sent, mine, "attempt", json!({})).unwrap().is_null());
    clear(&mut sent, 0);
    // So does the next choice on this phone, still offline.
    at(&mut s, mine, "alert_action", blocked).unwrap();
    clear(&mut s, 1);
    assert_eq!(rows(&mut s, mine)[0]["at"], theirs + MINUTE);
    assert_eq!(attempt(&mut s)["body"]["until"], theirs + MINUTE);
}

#[test]
fn review_keeps_the_last_snooze_across_the_intermediate_times_expiry() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let first = start + 10 * MINUTE;
    let last = start + 90 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, first)).unwrap();
    let rung = rows(&mut s, start)[0].clone();
    at(&mut s, start + MINUTE, "alert_action", snooze(&rung, last)).unwrap();
    // The server snooze is still ahead when the first choice expires.
    let mut remote = feed(Some(40), 41, json!([]));
    let id = row["id"].as_str().unwrap();
    remote["settings"][OVERRIDES] = json!({id:{"at":start + 15 * MINUTE,"revision":41}});
    at(&mut s, start + 6 * MINUTE, "pull", remote).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(
        (
            status["conflicts"].as_array().unwrap().len(),
            &status["blocked"]
        ),
        (1, &json!(0))
    );
    assert_eq!(
        status["conflicts"][0]["phone"]["settings"][OVERRIDES][id]["at"],
        last
    );
    assert_eq!(rows(&mut s, start + 6 * MINUTE)[0]["at"], last);
    // The first choice expires while the final choice remains up for review.
    at(&mut s, first, "pull", feed(Some(41), 41, json!([]))).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(
        (&status["pending"], &status["blocked"]),
        (&json!(1), &json!(0))
    );
    assert_eq!(
        status["conflicts"][0]["phone"]["settings"][OVERRIDES][id]["at"],
        last
    );
}

#[test]
fn a_snooze_that_rang_offline_keeps_its_notification_through_sync() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let rang = start + 10 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, rang)).unwrap();
    let delivered = rows(&mut s, rang)[0].clone();
    assert_eq!(delivered["at"], rang);
    let now = rang + MINUTE;
    at(&mut s, now, "pull", feed(Some(40), 41, json!([]))).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 0);
    let active = json!({"from":now - 30 * MINUTE,"active":[{"id":delivered["id"],"at":rang}]});
    let open = at(&mut s, now, "alarms", active).unwrap()["alarms"].clone();
    // One row, at the time it rang. Never offer the original for delivery again.
    assert_eq!(open.as_array().unwrap().len(), 1);
    assert_eq!(
        (&open[0]["id"], &open[0]["at"]),
        (&delivered["id"], &json!(rang))
    );
    at(&mut s, now, "alert_action", tap(&delivered, "finish")).unwrap();
    assert_eq!(
        attempt(&mut s)["body"]["steps"][0]["name"],
        "finish_session"
    );
}

#[test]
fn an_expired_snooze_in_flight_waits_for_its_receipt() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let until = start + 10 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, until)).unwrap();
    let sent = at(&mut s, start, "attempt", json!({})).unwrap();
    let msg: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
    let title = update(&mut s, "Renamed", "");
    // Undo replays the queue while the reply is still outstanding.
    let back = json!({"operation_id":Uuid::new_v4(),"action":"undo","body":{"undo_id":title}});
    at(&mut s, until + 1, "edit", back).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 1);
    ack(&mut s, &msg, 41, false);
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] = json!({row["id"].as_str().unwrap():{"at":until,"revision":41}});
    at(&mut s, until + 2, "pull", remote).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(
        (&status["pending"], &status["conflicts"]),
        (&json!(0), &json!([]))
    );
}

#[test]
fn a_detached_plan_drops_an_expired_snooze_and_keeps_saving() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let mine = start + 10 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, mine)).unwrap();
    update(&mut s, "Phone title", "");
    let mut remote = feed(Some(40), 41, json!([item("Desktop title", "", 41)]));
    remote["items"][0]["plans"] = json!([plan(json!({}))]);
    let id = row["id"].as_str().unwrap();
    remote["settings"][OVERRIDES] = json!({id:{"at":start + 60 * MINUTE,"revision":41}});
    at(&mut s, start + MINUTE, "pull", remote).unwrap();
    at(&mut s, start + MINUTE, "detach", json!({})).unwrap();
    let status = get(&mut s, "status");
    assert_eq!(status["mode"], "local");
    assert_eq!(status["conflicts"].as_array().unwrap().len(), 2);
    let before = get(&mut s, "snapshot");

    let create = batch(json!([step(
        "create_task",
        json!({"id":OTHER,"title":"Later","list_id":LIST})
    )]));
    at(&mut s, mine, "edit", create).unwrap();
    let after = get(&mut s, "snapshot");
    assert_eq!(after["items"][0], before["items"][0]);
    assert_eq!(after["items"][1]["title"], "Later");
    // Only the snooze had an end. The title still needs a decision.
    let status = get(&mut s, "status");
    assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
    assert_eq!(
        status["conflicts"][0]["phone"]["items"][0]["title"],
        "Phone title"
    );
    // The reminder on this copy can be used again.
    let current = rows(&mut s, mine)[0].clone();
    assert_eq!(current["at"], start + 60 * MINUTE);
    at(&mut s, mine, "alert_action", tap(&current, "dismiss")).unwrap();
}

#[test]
fn a_restored_snooze_replaces_another_alert_of_the_same_occurrence() {
    const APPOINTMENT: &str = "00000000-0000-4000-8000-000000000007";
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let rang = row["at"].as_i64().unwrap() + 30 * MINUTE;
    at(
        &mut s,
        rang - 30 * MINUTE,
        "alert_action",
        snooze(&row, rang),
    )
    .unwrap();
    // The desktop keeps a 9:30 clock on that session. A separate appointment
    // starts at 9:30 too.
    let mut next = task(json!([plan(json!({"revision":41,"carry":"09:30"}))]));
    next["revision"] = json!(41);
    let mut event = item("Review", "", 41);
    event["id"] = json!(OTHER);
    event["event"] = json!(true);
    event["plans"] = json!([plan(json!({"id":APPOINTMENT,"revision":41,"start":570}))]);
    let now = rang + MINUTE;
    at(
        &mut s,
        now,
        "pull",
        feed(Some(40), 41, json!([next, event])),
    )
    .unwrap();
    let from = now - 30 * MINUTE;
    let open = |s: &mut Value, active: Value| {
        let arg = json!({"from":from,"active":active});
        let list = at(s, now, "alarms", arg).unwrap()["alarms"].clone();
        let list = list.as_array().unwrap().iter();
        list.filter(|a| a["at"] == rang)
            .map(|a| a["id"].clone())
            .collect::<Vec<_>>()
    };
    let fresh = open(&mut s, json!([]));
    assert_eq!(fresh.len(), 2);
    assert!(!fresh.contains(&row["id"]));
    let shown = open(&mut s, json!([{"id":row["id"],"at":rang}]));
    assert_eq!(shown.len(), 2);
    assert_eq!(shown[0], row["id"]);
    assert!(shown[1].as_str().unwrap().starts_with(OTHER));
}

/// A repeating task with a reminder on its deadline.
fn repeating(due: &str, alert: &str, rule: Value) -> Value {
    let mut base = item("Filter", "", 40);
    base["due"] = json!(due);
    base["due_alert"] = json!(alert);
    base["due_repeat"] = rule;
    base
}

fn day_entry(day: &str) -> Value {
    json!([{"id":PLAN,"revision":40,"day":day,"minutes":30,"alert":"09:00"}])
}

fn details(s: &mut Value, now: i64, row: &Value) -> Value {
    let shown = json!({"id":row["id"],"at":row["at"]});
    at(s, now, "alert", shown).unwrap()
}

#[test]
fn a_late_tap_counts_from_that_day_and_keeps_it_until_delivery() {
    let rule = json!({"every":"after_completion","days":90});
    let mut s = paired(json!([repeating("2027-01-05", "on", rule)]));
    let row = rows(&mut s, NOW)[0].clone();
    let tapped = NOW + 6 * DAY;
    assert_eq!(details(&mut s, tapped, &row)["next_due"], "2027-04-07");
    let done = at(&mut s, tapped, "alert_action", tap(&row, "complete")).unwrap();
    assert_eq!(done["next_due"], "2027-04-07");
    let sent = at(&mut s, tapped + 13 * DAY, "attempt", json!({})).unwrap();
    let sent: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
    let args = &sent["body"]["steps"][0]["arguments"];
    assert_eq!(
        (&args["occurrence"], &args["completed_on"]),
        (&json!("2027-01-05"), &json!("2027-01-07"))
    );
    assert!(args["completion_id"].is_string());
}

#[test]
fn an_early_completion_onto_the_same_date_is_not_repeated_by_its_alert() {
    let rule = json!({"every":"after_completion","days":1});
    let mut s = paired(json!([repeating("2027-01-02", "before", rule)]));
    let row = rows(&mut s, NOW)[0].clone();
    let now = row["at"].as_i64().unwrap();
    at(&mut s, now, "alert_action", tap(&row, "complete")).unwrap();
    // The deadline, its rule and the alert are all the same as before.
    let current = rows(&mut s, now)[0].clone();
    assert_eq!((&current["id"], &current["at"]), (&row["id"], &row["at"]));
    let e = at(&mut s, now, "alert_action", tap(&row, "complete")).unwrap_err();
    assert_eq!(e.code, "stale_alert");
    // Today's work is recorded, so the refreshed alert cannot add it again.
    assert_eq!(details(&mut s, now, &current)["next_due"], "2027-01-02");
    let again = at(&mut s, now, "alert_action", tap(&current, "complete")).unwrap();
    assert_eq!(
        (&again["next_due"], &again["undoable"]),
        (&json!("2027-01-02"), &json!(false))
    );
    let task = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(task["completions"].as_array().unwrap().len(), 1);
    assert_eq!(get(&mut s, "status")["pending"], 1);
}

#[test]
fn a_later_occurrence_shows_the_open_deadline_before_completing_it() {
    let rule = json!({"every":"weekly"});
    let mut s = paired(json!([repeating("2027-01-05", "on", rule)]));
    let list = rows(&mut s, NOW);
    assert_eq!(list[1]["day"], "2027-01-12");
    assert_eq!(
        (&list[0]["primary"], &list[1]["primary"]),
        (&json!("complete"), &Value::Null)
    );
    let now = list[1]["at"].as_i64().unwrap();
    let shown = details(&mut s, now, &list[1]);
    assert_eq!(
        (&shown["due"], &shown["next_due"]),
        (&json!("2027-01-05"), &json!("2027-01-12"))
    );
    at(&mut s, now, "alert_action", tap(&list[1], "complete")).unwrap();
    let args = attempt(&mut s)["body"]["steps"][0]["arguments"].clone();
    assert_eq!(
        args["occurrence"], "2027-01-05",
        "never the alert's own day"
    );
}

#[test]
fn a_day_reminder_completes_in_one_tap_only_if_that_settles_its_day() {
    for (due, rule, one_tap, next) in [
        (
            "2026-12-30",
            json!({"every":"monthly","day":30}),
            true,
            "2027-01-30",
        ),
        (
            "2027-01-20",
            json!({"every":"monthly","day":20}),
            true,
            "2027-02-20",
        ),
        (
            "2026-12-30",
            json!({"every":"after_completion","days":90}),
            true,
            "2027-04-03",
        ),
        // Two more days would still be open.
        ("2027-01-01", json!({"every":"daily"}), false, "2027-01-02"),
    ] {
        let mut base = repeating(due, "", rule);
        base["plans"] = day_entry("2027-01-03");
        let mut s = paired(json!([base]));
        let row = rows(&mut s, NOW)[0].clone();
        assert_eq!(row["kind"], "day");
        assert_eq!(row["primary"] == "complete", one_tap, "{due}");
        let now = row["at"].as_i64().unwrap();
        let shown = details(&mut s, now, &row);
        assert_eq!(
            (&shown["due"], &shown["next_due"]),
            (&json!(due), &json!(next))
        );
        at(&mut s, now, "alert_action", tap(&row, "complete")).unwrap();
        assert_eq!(rows(&mut s, now).is_empty(), one_tap, "{due}");
        let args = attempt(&mut s)["body"]["steps"][0]["arguments"].clone();
        assert_eq!(args["occurrence"], due);
    }
}

#[test]
fn an_appointment_can_snooze_to_its_start_until_something_else_rings_then() {
    let mut event = task(json!([plan(json!({"alert":"15"}))]));
    event["event"] = json!(true);
    let mut s = paired(json!([event.clone()]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap() + 15 * MINUTE;
    assert_eq!(row["at_start"], start);
    let now = start - 10 * MINUTE;
    at(&mut s, now, "alert_action", snooze(&row, start)).unwrap();
    let moved = rows(&mut s, now)[0].clone();
    assert_eq!(
        (&moved["at"], &moved["at_start"]),
        (&json!(start), &Value::Null)
    );

    event["plans"] = json!([plan(json!({"alert":"15,0"}))]);
    let mut s = paired(json!([event]));
    for row in rows(&mut s, NOW) {
        assert_eq!(row["at_start"], Value::Null);
    }
    // A work session uses that place for Finish.
    let mut s = paired(json!([task(json!([plan(json!({"alert":"15"}))]))]));
    assert!(rows(&mut s, NOW)[0].get("at_start").is_none());
}

#[test]
fn a_native_picker_shows_the_calendar_zone_across_a_clock_change() {
    let mut s = paired(json!([task(json!([
        plan(json!({"day":"2027-03-13","start":1200,"alert":"0","repeat":"daily"})),
        plan(json!({"id":"00000000-0000-4000-8000-000000000008","day":"2027-03-20"}))
    ]))]));
    let zone = json!({"key":"zone","previous":"UTC","value":"America/New_York"});
    let edit = json!({"operation_id":Uuid::new_v4(),"action":"preference","body":zone});
    call(&mut s, "edit", edit).unwrap();
    // 8 PM on the evening before clocks move forward.
    let now = DateTime::parse_from_rfc3339("2027-03-14T01:00:00Z")
        .unwrap()
        .timestamp_millis();
    let row = rows(&mut s, now)[0].clone();
    assert_eq!(row["at"], now);
    let shown = json!({"id":row["id"],"at":row["at"]});
    let details = at(&mut s, now, "alert", shown).unwrap();
    assert_eq!(details["zone"], "America/New_York");
    assert_eq!(details["today"], "2027-03-13");
    assert_eq!(
        (&details["repeat"], &details["others"]),
        (&json!(true), &json!(true))
    );
    let choices = details["snooze"].as_array().unwrap();
    let morning = choices.iter().find(|c| c["choice"] == "tomorrow").unwrap();
    assert_eq!(morning["local"], "2027-03-14T09:00");
    // Thirteen hours on the clock, of which twelve elapse.
    let until = morning["at"].as_i64().unwrap();
    assert_eq!(until - now, 12 * 60 * MINUTE);
    let saved = at(&mut s, now, "alert_action", snooze(&row, until)).unwrap();
    assert_eq!(saved["until_local"], "2027-03-14T09:00");
    assert_eq!(saved["today"], "2027-03-13");
}

/// What Android asks for after a wake-up or a sync.
fn window(s: &mut Value, now: i64, active: &[&Value]) -> Vec<Value> {
    let active: Vec<_> = active
        .iter()
        .map(|r| json!({"id":r["id"],"at":r["at"]}))
        .collect();
    let arg = json!({"from":now - 30 * MINUTE,"active":active});
    at(s, now, "alarms", arg).unwrap()["alarms"]
        .as_array()
        .unwrap()
        .clone()
}

#[test]
fn a_snooze_that_came_due_offline_can_still_ring_after_a_sync() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let until = start + 60 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, until)).unwrap();
    // The phone saved this in its delivery queue, then slept through the time.
    let due = window(&mut s, start + MINUTE, &[])[0].clone();
    assert_eq!(due["at"], until);
    let now = until + 2 * MINUTE;

    // The sync runs first and drops the unsent snooze.
    let mut synced = s.clone();
    at(&mut synced, now, "pull", feed(Some(40), 41, json!([]))).unwrap();
    assert!(window(&mut synced, now, &[]).is_empty());
    let rows = window(&mut synced, now, &[&due]);
    assert_eq!(
        (rows.len(), &rows[0]["id"], &rows[0]["at"]),
        (1, &due["id"], &due["at"])
    );
    assert_eq!(rows[0]["basis"], due["basis"]);
    // Its buttons work like those of any other late notification.
    at(&mut synced, now, "alert_action", tap(&rows[0], "finish")).unwrap();

    // Delivery ran first. The sync then leaves its notification in place.
    assert_eq!(window(&mut s, now, &[])[0]["at"], due["at"]);
    at(&mut s, now, "pull", feed(Some(40), 41, json!([]))).unwrap();
    assert_eq!(window(&mut s, now, &[&due])[0]["at"], due["at"]);
}

#[test]
fn only_a_dismissal_or_later_time_elsewhere_replaces_a_snooze_that_came_due_offline() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let id = row["id"].as_str().unwrap();
    let start = row["at"].as_i64().unwrap();
    let until = start + 60 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, until)).unwrap();
    let due = window(&mut s, start + MINUTE, &[])[0].clone();
    let now = until + 2 * MINUTE;
    let (earlier, later) = (until - 15 * MINUTE, until + DAY);
    for (theirs, expected) in [
        (Value::Null, vec![]),
        (json!(later), vec![json!(later)]),
        // This phone still rings at the later time its owner chose here, once.
        (json!(earlier), vec![json!(until)]),
    ] {
        let mut s = s.clone();
        let mut remote = feed(Some(40), 41, json!([]));
        remote["settings"][OVERRIDES] = json!({id:{"at":theirs,"revision":41}});
        at(&mut s, now, "pull", remote).unwrap();
        let times: Vec<_> = window(&mut s, now, &[&due])
            .iter()
            .map(|r| r["at"].clone())
            .collect();
        assert_eq!(times, expected);
    }
}

fn from_card(shown: &Value, name: &str, args: Value) -> Value {
    let mut save = batch(json!([step(name, args)]));
    save["body"]["alert"] = json!({"id":shown["id"],"at":shown["at"]});
    save
}

#[test]
fn a_card_finishes_work_only_while_its_alert_stands() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let finish = json!({"id":PLAN,"expected_revision":40});
    let save = from_card(&row, "finish_session", finish.clone());
    // Neither choice changes the task or its session.
    for action in ["dismiss", "snooze"] {
        let mut s = s.clone();
        let mut other = tap(&row, action);
        if action == "snooze" {
            other["minutes"] = json!(10);
        }
        at(&mut s, start, "alert_action", other).unwrap();
        let before = s.clone();
        let e = at(&mut s, start, "edit", save.clone()).unwrap_err();
        assert_eq!(e.code, "stale_alert");
        assert_eq!(s, before);
    }

    let first = at(&mut s, start, "edit", save.clone()).unwrap();
    assert_eq!(first["undoable"], true);
    assert_eq!(at(&mut s, start, "edit", save).unwrap(), first);
    // The desktop dismisses it before this phone reconnects. The session was
    // finished all the same.
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] = json!({row["id"].as_str().unwrap():{"at":null,"revision":41}});
    at(&mut s, start + MINUTE, "pull", remote).unwrap();
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
    let sent = attempt(&mut s);
    assert_eq!(sent["body"]["steps"][0]["name"], "finish_session");
    assert!(sent["body"].get("alert").is_none());
}

#[test]
fn a_repeating_deadline_rings_late_with_the_rule_and_history_it_now_has() {
    let rule = json!({"every":"after_completion","days":1});
    let base = repeating("2027-01-02", "before", rule.clone());
    let mut s = paired(json!([base]));
    let row = rows(&mut s, NOW)[0].clone();
    let rang = row["at"].as_i64().unwrap();
    let until = rang + 60 * MINUTE;
    at(&mut s, rang, "alert_action", snooze(&row, until)).unwrap();
    let due = window(&mut s, rang + MINUTE, &[])[0].clone();
    let now = until + 2 * MINUTE;
    let entry = |due: &str, on: &str, next: &str| {
        json!({"id":Uuid::from_u128(9),
            "due":due,"completed_on":on,"next_due":next})
    };
    // Nothing changed elsewhere, or the desktop recorded work done early that
    // leaves the same deadline, or it settled the deadline.
    for (history, next, rings) in [
        (json!([]), "2027-01-02", true),
        (
            json!([entry("2027-01-02", "2027-01-01", "2027-01-02")]),
            "2027-01-02",
            true,
        ),
        (
            json!([entry("2027-01-02", "2027-01-02", "2027-01-03")]),
            "2027-01-03",
            false,
        ),
    ] {
        let mut s = s.clone();
        let mut desktop = base.clone();
        desktop["revision"] = json!(41);
        desktop["due"] = json!(next);
        desktop["completions"] = history.clone();
        at(&mut s, now, "pull", feed(Some(40), 41, json!([desktop]))).unwrap();
        let late: Vec<_> = window(&mut s, now, &[&due])
            .into_iter()
            .filter(|r| r["at"] == due["at"])
            .collect();
        assert_eq!(late.len(), usize::from(rings), "{history}");
        let Some(late) = late.first() else { continue };
        // A button from before the desktop's entry must not add another.
        let old = at(&mut s, now, "alert_action", tap(&due, "complete"));
        if history != json!([]) {
            assert_eq!(old.unwrap_err().code, "stale_alert");
            at(&mut s, now, "alert_action", tap(late, "complete")).unwrap();
        } else {
            old.unwrap();
        }
        let task = get(&mut s, "snapshot")["items"][0].clone();
        let done = task["completions"].as_array().unwrap();
        assert_eq!(done.len(), 1, "one entry for the work done today");
        assert_eq!(done[0]["due"], "2027-01-02");
        assert_eq!(task["due_repeat"], rule);
    }
}

#[test]
fn a_card_completes_a_repeating_deadline_only_while_its_alert_stands() {
    let mut base = repeating("2027-01-05", "on", json!({"every":"weekly"}));
    base["completions"] = json!([{"id":Uuid::from_u128(9),"due":"2026-12-29",
        "completed_on":"2026-12-30","next_due":"2027-01-05"}]);
    let mut s = paired(json!([base]));
    let row = rows(&mut s, NOW)[0].clone();
    let ring = row["at"].as_i64().unwrap();
    let id = Uuid::from_u128(10);
    let args = json!({"id":TASK,"expected_revision":40,"occurrence":"2027-01-05",
        "completed_on":"2027-01-05","completion_id":id});
    let save = from_card(&row, "complete_task", args);
    let mut dismissed = s.clone();
    at(&mut dismissed, ring, "alert_action", tap(&row, "dismiss")).unwrap();
    let before = dismissed.clone();
    let e = at(&mut dismissed, ring, "edit", save.clone()).unwrap_err();
    assert_eq!(e.code, "stale_alert");
    assert_eq!(dismissed, before);

    let first = at(&mut s, ring, "edit", save.clone()).unwrap();
    assert_eq!(at(&mut s, ring + MINUTE, "edit", save).unwrap(), first);
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] = json!({row["id"].as_str().unwrap():{"at":null,"revision":41}});
    at(&mut s, ring + 2 * MINUTE, "pull", remote).unwrap();
    let task = get(&mut s, "snapshot")["items"][0].clone();
    assert_eq!(task["due"], "2027-01-12");
    assert_eq!(task["due_repeat"], base["due_repeat"]);
    assert_eq!(task["completions"][0], base["completions"][0]);
    assert_eq!(task["completions"][1]["id"], json!(id));
    let sent = attempt(&mut s);
    assert_eq!(
        sent["body"]["steps"][0]["arguments"]["occurrence"],
        "2027-01-05"
    );
    assert!(sent["body"].get("alert").is_none());
}

#[test]
fn earlier_server_snooze_before_disconnect_keeps_only_the_later_phone_wake() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let mine = start + 60 * MINUTE;
    let theirs = start + 12 * MINUTE;
    let id = row["id"].as_str().unwrap();
    at(&mut s, start, "alert_action", snooze(&row, mine)).unwrap();
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] = json!({id:{"at":theirs,"revision":41}});
    let sync = start + 5 * MINUTE;
    at(&mut s, sync, "pull", remote).unwrap();
    assert_eq!(
        get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
        1
    );

    // An explicit decision before either time still arms the chosen one.
    let conflict = get(&mut s, "status")["conflicts"][0].clone();
    for (choice, expected) in [("server", theirs), ("phone", mine)] {
        let mut decided = s.clone();
        let review =
            json!({"choice":choice,"id":conflict["id"],"review_seq":conflict["review_seq"]});
        at(&mut decided, sync + MINUTE, "resolve", review).unwrap();
        assert_eq!(window(&mut decided, sync + MINUTE, &[])[0]["at"], expected);
    }

    // The retained phone time is already present in a recovered private copy.
    let mut detached = s.clone();
    at(&mut detached, sync, "detach", json!({})).unwrap();
    assert_eq!(window(&mut detached, sync, &[])[0]["at"], mine);
    assert_eq!(get(&mut detached, "status")["conflicts"], json!([]));

    // No upload, edit or UI interaction. The queue must arm 10:00 on
    // this phone while the conflicting 09:12 snooze is still in the future.
    for now in [sync, theirs, mine + 2 * MINUTE] {
        let alarms = window(&mut s, now, &[]);
        assert_eq!(alarms.len(), 1);
        assert_eq!(alarms[0]["at"], mine);
    }
    assert!(window(&mut s, mine + 31 * MINUTE, &[]).is_empty());

    // A newer decision on the server can still replace the phone time.
    for (other, expected) in [
        (Value::Null, vec![]),
        (json!(mine + DAY), vec![json!(mine + DAY)]),
    ] {
        let mut s = s.clone();
        let mut remote = feed(Some(41), 42, json!([]));
        remote["settings"][OVERRIDES] = json!({id:{"at":other,"revision":42}});
        at(&mut s, sync + MINUTE, "pull", remote).unwrap();
        let times: Vec<_> = window(&mut s, mine, &[])
            .iter()
            .map(|a| a["at"].clone())
            .collect();
        assert_eq!(times, expected);
    }
}

#[test]
fn earlier_server_snooze_that_rang_does_not_cancel_the_later_phone_snooze() {
    for review_before_ring in [false, true] {
        let mut s = paired(json!([task(json!([plan(json!({}))]))]));
        let row = rows(&mut s, NOW)[0].clone();
        let start = row["at"].as_i64().unwrap();
        let mine = start + 60 * MINUTE;
        let theirs = start + 12 * MINUTE;
        at(&mut s, start, "alert_action", snooze(&row, mine)).unwrap();
        let id = row["id"].as_str().unwrap();
        let mut remote = feed(Some(40), 41, json!([]));
        remote["settings"][OVERRIDES] = json!({id:{"at":theirs,"revision":41}});
        let sync = if review_before_ring {
            start + MINUTE
        } else {
            theirs + MINUTE
        };
        at(&mut s, sync, "pull", remote).unwrap();
        if review_before_ring {
            let status = get(&mut s, "status");
            assert_eq!(status["conflicts"].as_array().unwrap().len(), 1);
            assert!(status["conflicts"][0]["later_snooze"].is_null());
        }
        let now = theirs + 2 * MINUTE;
        let sent = at(&mut s, now, "attempt", json!({})).unwrap();
        let sent: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
        assert_eq!(sent["body"]["until"], mine);
        assert_eq!(sent["body"]["expected_revision"], 41);
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        assert_eq!(rows(&mut s, now)[0]["at"], mine);
    }
}

#[test]
fn a_day_completion_cannot_close_a_task_after_conversion_to_a_session() {
    let mut s = paired(json!([task(json!([plan(
        json!({"start":null, "alert":"09:00"})
    )]))]));
    let before = rows(&mut s, NOW)[0].clone();
    assert_eq!(before["primary"], "complete");
    let mut next = task(json!([plan(
        json!({"revision":41,"start":660,"alert":"off","carry":"09:00"})
    )]));
    next["revision"] = json!(41);
    call(&mut s, "pull", feed(Some(40), 41, json!([next]))).unwrap();
    let after = rows(&mut s, NOW)[0].clone();
    assert_eq!((&before["id"], &before["at"]), (&after["id"], &after["at"]));
    assert_eq!(after["primary"], "finish");
    let error = call(&mut s, "alert_action", tap(&before, "complete")).unwrap_err();
    assert_eq!(error.code, "stale_alert");
    assert_eq!(get(&mut s, "status")["pending"], 0);
    call(&mut s, "alert_action", tap(&after, "complete")).unwrap();
}

#[test]
fn only_schedule_changes_advance_the_local_alarm_clock() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    s.as_object_mut().unwrap().remove("alarm_generation");
    let version = |s: &mut Value| {
        let v = get(s, "snapshot")["alarm_seq"].clone();
        assert_eq!(get(s, "status")["alarm_seq"], v);
        assert_eq!(get(s, "alarms")["alarm_seq"], v);
        v.as_i64().unwrap()
    };
    assert_eq!(version(&mut s), 40);
    let star = edit(
        &mut s,
        "set_starred",
        json!({"id":TASK,"expected_revision":40,"starred":true}),
    );
    assert_eq!(version(&mut s), 40);
    call(
        &mut s,
        "edit",
        json!({"action":"undo","operation_id":Uuid::new_v4(),"body":{"undo_id":star}}),
    )
    .unwrap();
    assert_eq!(version(&mut s), 40);
    let revision = get(&mut s, "snapshot")["items"][0]["revision"].clone();
    let rename = edit(
        &mut s,
        "update_task",
        json!({"id":TASK,"expected_revision":revision,"title":"Edited"}),
    );
    let renamed = version(&mut s);
    assert!(renamed > 40);
    call(
        &mut s,
        "edit",
        json!({"action":"undo","operation_id":Uuid::new_v4(),"body":{"undo_id":rename}}),
    )
    .unwrap();
    let undone = version(&mut s);
    assert!(undone > renamed);
    let mut changed = task(json!([plan(json!({}))]));
    changed["revision"] = json!(41);
    changed["notes"] = json!("No schedule change");
    call(&mut s, "pull", feed(Some(40), 41, json!([changed]))).unwrap();
    assert_eq!(version(&mut s), undone);
    let alarm = rows(&mut s, NOW)[0].clone();
    call(&mut s, "alert_action", tap(&alarm, "dismiss")).unwrap();
    assert!(version(&mut s) > undone);
}

#[test]
fn completing_or_finishing_renamed_work_requires_its_current_notification() {
    for (start, action) in [(Value::Null, "complete"), (json!(600), "finish")] {
        let mut base = task(json!([plan(
            json!({"start":start,"alert":if action=="complete" {"09:00"} else {"0"}})
        )]));
        let mut s = paired(json!([base]));
        let row = rows(&mut s, NOW)[0].clone();
        let held = tap(&row, action);
        base["title"] = json!("Send tax return");
        base["revision"] = json!(41);
        at(&mut s, NOW, "pull", feed(Some(40), 41, json!([base]))).unwrap();
        let latest = rows(&mut s, NOW)[0].clone();
        assert_eq!(latest["id"], row["id"]);
        assert_eq!(latest["at"], row["at"]);
        assert_eq!(
            at(&mut s, NOW, "alert_action", held).unwrap_err().code,
            "stale_alert"
        );
        assert_eq!(get(&mut s, "status")["pending"], 0);
        at(&mut s, NOW, "alert_action", tap(&latest, action)).unwrap();
    }
}

#[test]
fn a_snooze_review_ends_if_another_device_matches_or_dismisses_it() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let id = row["id"].as_str().unwrap();
    let start = row["at"].as_i64().unwrap();
    let mine = start + 120 * MINUTE;
    at(&mut s, start, "alert_action", snooze(&row, mine)).unwrap();
    let mut other = feed(Some(40), 41, json!([]));
    other["settings"][OVERRIDES] = json!({id:{"at":start+60*MINUTE,"revision":41}});
    at(&mut s, start + MINUTE, "pull", other).unwrap();
    assert_eq!(
        get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
        1
    );

    for target in [json!(mine), Value::Null] {
        let mut s = s.clone();
        let now = start + 2 * MINUTE;
        let mut next = feed(Some(41), 42, json!([]));
        next["settings"][OVERRIDES] = json!({id:{"at":target,"revision":42}});
        at(&mut s, now, "pull", next).unwrap();
        assert_eq!(get(&mut s, "status")["pending"], 0);
        assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
        assert!(at(&mut s, now, "attempt", json!({})).unwrap().is_null());
        let current = rows(&mut s, now);
        assert_eq!(current.len(), usize::from(!target.is_null()));
        if !target.is_null() {
            assert_eq!(current[0]["at"], mine);
        }
    }
}

#[test]
fn an_old_dismissal_retires_without_upload_or_review_but_keeps_a_pending_receipt() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    let late = start + 31 * DAY;
    at(&mut s, start, "alert_action", tap(&row, "dismiss")).unwrap();
    for pull in [false, true] {
        let mut s = s.clone();
        if pull {
            at(&mut s, late, "pull", feed(Some(40), 41, json!([]))).unwrap();
        }
        assert!(at(&mut s, late, "attempt", json!({})).unwrap().is_null());
        let status = get(&mut s, "status");
        assert_eq!(status["pending"], 0);
        assert_eq!(status["conflicts"], json!([]));
    }

    let sent = at(&mut s, start + 30 * DAY, "attempt", json!({})).unwrap();
    let msg: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
    let title = update(&mut s, "Renamed", "");
    let undo = json!({"operation_id":Uuid::new_v4(),"action":"undo","body":{"undo_id":title}});
    at(&mut s, late, "edit", undo).unwrap();
    assert_eq!(at(&mut s, late, "attempt", json!({})).unwrap(), sent);
    assert_eq!(get(&mut s, "status")["pending"], 1);
    let rejected = json!({"operation_id":msg["operation_id"],
        "error":{"code":"stale_alert","message":"This reminder changed.","retryable":false}});
    at(&mut s, late, "receipt", rejected).unwrap();
    assert_eq!(get(&mut s, "status")["pending"], 0);
    assert_eq!(get(&mut s, "status")["conflicts"], json!([]));
}

#[test]
fn dismissal_expiry_uses_the_effective_server_time() {
    let mut s = paired(json!([task(json!([plan(json!({}))]))]));
    let row = rows(&mut s, NOW)[0].clone();
    let start = row["at"].as_i64().unwrap();
    at(&mut s, start, "alert_action", tap(&row, "dismiss")).unwrap();
    let id = row["id"].as_str().unwrap();
    let now = start + 31 * DAY;
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] = json!({id:{"at":now+DAY,"revision":41}});
    at(&mut s, now, "pull", remote).unwrap();
    assert!(rows(&mut s, now).is_empty());
    let sent = at(&mut s, now, "attempt", json!({})).unwrap();
    let msg: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
    assert_eq!(msg["action"], "dismiss_reminder");
    assert_eq!(msg["body"]["expected_revision"], 41);
}

#[test]
fn dismissing_a_pending_snooze_from_the_schedule_keeps_it_silent_after_a_conflicting_pull() {
    let mut phone = paired(json!([task(json!([plan(json!({}))]))]));
    let original = rows(&mut phone, NOW)[0].clone();
    let id = original["id"].as_str().unwrap();
    let start = original["at"].as_i64().unwrap();
    let sync = start + 5 * MINUTE;
    let desktop = start + 60 * MINUTE;
    let mine = start + 120 * MINUTE;
    at(&mut phone, start, "alert_action", snooze(&original, mine)).unwrap();
    for chained in [false, true] {
        let mut s = phone.clone();
        let mut shown = rows(&mut s, start)[0].clone();
        if chained {
            at(
                &mut s,
                start + MINUTE,
                "alert_action",
                snooze(&shown, mine + DAY),
            )
            .unwrap();
            shown = rows(&mut s, start + MINUTE)[0].clone();
        }
        let dismiss = json!({"operation_id":Uuid::new_v4(),"action":"dismiss_reminder",
            "body":{"id":id,"expected_revision":shown["revision"]}});
        at(&mut s, start + 2 * MINUTE, "edit", dismiss).unwrap();
        assert!(rows(&mut s, sync).is_empty());

        let mut remote = feed(Some(40), 41, json!([]));
        remote["settings"][OVERRIDES] = json!({id:{"at":desktop,"revision":41}});
        at(&mut s, sync, "pull", remote).unwrap();
        // Disconnect here. The alarm queue must not re-arm either device's time.
        for now in [sync, desktop, mine, mine + DAY] {
            assert!(window(&mut s, now, &[&shown]).is_empty());
        }
        let status = get(&mut s, "status");
        assert_eq!(status["conflicts"], json!([]));
        assert_eq!(status["blocked"], 0);
        assert_eq!(status["pending"], 1);
        let sent = at(&mut s, sync, "attempt", json!({})).unwrap();
        let msg: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
        assert_eq!(msg["action"], "dismiss_reminder");
        assert_eq!(msg["body"]["id"], id);
        assert_eq!(msg["body"]["expected_revision"], 41);

        // A new server edit changes the source while that exact dismissal
        // is in flight. Never retarget it to the new trigger.
        let retry = at(&mut s, sync + MINUTE, "attempt", json!({})).unwrap();
        assert_eq!(retry, sent);
        let reply = json!({"operation_id":msg["operation_id"],
            "error":{"code":"stale_head","message":"Pull again.","retryable":false}});
        at(&mut s, sync + MINUTE, "receipt", reply).unwrap();
        let mut moved = task(json!([plan(json!({"start":720,"revision":42}))]));
        moved["revision"] = json!(42);
        let mut next = feed(Some(41), 42, json!([moved]));
        next["settings"][OVERRIDES] = json!({});
        at(&mut s, sync + MINUTE, "pull", next).unwrap();
        let current = rows(&mut s, sync + MINUTE);
        assert_eq!(current.len(), 1);
        assert_ne!(current[0]["id"], original["id"]);
        assert_eq!(current[0]["at"], start + 180 * MINUTE);
        assert_eq!(get(&mut s, "status")["pending"], 0);
    }
}

#[test]
fn dismissing_a_different_lead_keeps_the_genuine_snooze_review() {
    let mut s = paired(json!([task(json!([plan(json!({"alert":"15,0"}))]))]));
    let alarms = rows(&mut s, NOW);
    let (first, other) = (&alarms[0], &alarms[1]);
    let id = first["id"].as_str().unwrap();
    let start = first["at"].as_i64().unwrap();
    let mine = start + 120 * MINUTE;
    at(&mut s, start, "alert_action", snooze(first, mine)).unwrap();
    at(
        &mut s,
        start + MINUTE,
        "alert_action",
        tap(other, "dismiss"),
    )
    .unwrap();
    let mut remote = feed(Some(40), 41, json!([]));
    remote["settings"][OVERRIDES] = json!({id:{"at":start+60*MINUTE,"revision":41}});
    let now = start + 5 * MINUTE;
    at(&mut s, now, "pull", remote).unwrap();
    let active = rows(&mut s, now);
    assert_eq!(active.len(), 1);
    assert_eq!(active[0]["at"], mine);
    assert_eq!(active[0]["id"], first["id"]);
    assert_eq!(
        get(&mut s, "status")["conflicts"].as_array().unwrap().len(),
        1
    );
}

#[test]
fn review_and_resolution_use_the_last_snooze_before_disconnect() {
    let mut phone = paired(json!([task(json!([plan(json!({}))]))]));
    let original = rows(&mut phone, NOW)[0].clone();
    let id = original["id"].as_str().unwrap();
    let start = original["at"].as_i64().unwrap();
    let sync = start + 5 * MINUTE;
    let mine = start + 120 * MINUTE;
    for (step, minutes) in [60, 120].into_iter().enumerate() {
        let alarm = rows(&mut phone, start)[0].clone();
        at(
            &mut phone,
            start + step as i64 * MINUTE,
            "alert_action",
            snooze(&alarm, start + minutes * MINUTE),
        )
        .unwrap();
    }
    for delta in [30, 90, 180] {
        let mut s = phone.clone();
        let theirs = start + delta * MINUTE;
        let mut remote = feed(Some(40), 41, json!([]));
        remote["settings"][OVERRIDES] = json!({id:{"at":theirs,"revision":41}});
        at(&mut s, sync, "pull", remote).unwrap();
        for now in [sync, start + 60 * MINUTE, mine] {
            let mut offline = s.clone();
            let schedule = window(&mut offline, now, &[]);
            assert_eq!(schedule.len(), 1);
            assert_eq!(schedule[0]["at"], mine.max(theirs));
        }
        let status = get(&mut s, "status");
        assert_eq!(status["blocked"], 0);
        assert_eq!(status["pending"], 1);
        let review = &status["conflicts"][0];
        assert_eq!(review["phone"]["settings"][OVERRIDES][id]["at"], mine);
        assert_eq!(
            review["later_snooze"],
            json!((theirs > mine).then_some(theirs))
        );
        for (choice, expected) in [("server", theirs), ("phone", mine)] {
            let mut decision = s.clone();
            let args = json!({"choice":choice,"id":review["id"],"review_seq":review["review_seq"]});
            let saved = at(&mut decision, sync, "resolve", args);
            if choice == "phone" && theirs > mine {
                assert!(saved.is_err());
                assert_eq!(s, decision);
                continue;
            }
            saved.unwrap();
            assert_eq!(window(&mut decision, sync, &[])[0]["at"], expected);
            assert_eq!(get(&mut decision, "status")["conflicts"], json!([]));
            let sent = at(&mut decision, sync, "attempt", json!({})).unwrap();
            if choice == "server" {
                assert!(sent.is_null());
            } else {
                let msg: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
                assert_eq!(msg["body"]["until"], mine);
                assert_eq!(msg["body"]["expected_revision"], 41);
            }
        }
    }
}

#[test]
fn a_second_snooze_keeps_the_first_receipt_until_the_server_answers() {
    let mut phone = paired(json!([task(json!([plan(json!({}))]))]));
    let original = rows(&mut phone, NOW)[0].clone();
    let id = original["id"].as_str().unwrap();
    let start = original["at"].as_i64().unwrap();
    let first = start + 60 * MINUTE;
    let last = start + 120 * MINUTE;
    let sync = start + 5 * MINUTE;
    at(&mut phone, start, "alert_action", snooze(&original, first)).unwrap();
    let sent = at(&mut phone, start, "attempt", json!({})).unwrap();
    let first_msg: Value = serde_json::from_str(sent.as_str().unwrap()).unwrap();
    let current = rows(&mut phone, start)[0].clone();
    at(
        &mut phone,
        start + MINUTE,
        "alert_action",
        snooze(&current, last),
    )
    .unwrap();
    assert_eq!(at(&mut phone, sync, "attempt", json!({})).unwrap(), sent);
    assert_eq!(window(&mut phone, sync, &[])[0]["at"], last);

    for accepted in [true, false] {
        let mut s = phone.clone();
        let mut remote = feed(Some(40), 41, json!([]));
        let mut reply = json!({"operation_id":first_msg["operation_id"]});
        let theirs = if accepted {
            reply["receipt"] = json!({"seq":41,"undoable":false});
            first
        } else {
            reply["error"] = json!({"code":"stale_head","message":"Pull again.","retryable":false});
            start + 30 * MINUTE
        };
        at(&mut s, sync, "receipt", reply).unwrap();
        remote["settings"][OVERRIDES] = json!({id:{"at":theirs,"revision":41}});
        at(&mut s, sync, "pull", remote).unwrap();
        assert_eq!(window(&mut s, sync, &[])[0]["at"], last);
        let status = get(&mut s, "status");
        assert_eq!(status["pending"], 1);
        assert_eq!(status["blocked"], 0);
        if accepted {
            assert_eq!(status["conflicts"], json!([]));
            let next = at(&mut s, sync, "attempt", json!({})).unwrap();
            let next_msg: Value = serde_json::from_str(next.as_str().unwrap()).unwrap();
            assert_ne!(next_msg["operation_id"], first_msg["operation_id"]);
            assert_eq!(next_msg["body"]["until"], last);
            assert_eq!(next_msg["body"]["expected_revision"], 41);
        } else {
            assert_eq!(
                status["conflicts"][0]["phone"]["settings"][OVERRIDES][id]["at"],
                last
            );
            assert!(at(&mut s, sync, "attempt", json!({})).unwrap().is_null());
        }
    }
}
