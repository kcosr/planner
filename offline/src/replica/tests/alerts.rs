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
    json!({"operation_id":Uuid::new_v4(),"id":row["id"],"at":row["at"],"due":row["due"],"action":action})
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
    assert_eq!(again["seq"], first["seq"]);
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
fn monthly_completion_advances_only_the_deadline_that_was_shown() {
    let mut base = item("Rent", "", 40);
    base["due"] = json!("2027-01-31");
    base["due_alert"] = json!("on");
    base["monthly"] = json!(true);
    base["month_anchor"] = json!(31);
    let mut s = paired(json!([base]));
    let now = NOW + 30 * DAY;
    let list = rows(&mut s, now);
    let row = list[0].clone();
    assert_eq!(
        (&row["primary"], &row["due"]),
        (&json!("complete"), &json!("2027-01-31"))
    );
    let shown = json!({"id":row["id"],"at":row["at"]});
    let details = at(&mut s, now, "alert", shown).unwrap();
    assert_eq!(details["next_due"], "2027-02-28");
    let first = at(&mut s, now, "alert_action", tap(&row, "complete")).unwrap();
    assert_eq!(first["next_due"], "2027-02-28");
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
    base["monthly"] = json!(true);
    base["month_anchor"] = json!(5);
    let mut s = paired(json!([base]));
    let row = rows(&mut s, NOW)[0].clone();
    assert_eq!(row["kind"], "day");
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
