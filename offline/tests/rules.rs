use chrono::{TimeZone, Utc};
use planner_offline::{
    model::{Data, List},
    rules::apply,
    time,
};
use serde_json::json;
use uuid::Uuid;

fn plan() -> Data {
    Data {
        lists: vec![List {
            id: Uuid::new_v4(),
            name: "Inbox".into(),
            revision: 1,
            ..List::default()
        }],
        ..Data::default()
    }
}

#[test]
fn only_changed_records_and_parents_get_new_revisions() {
    let device = Uuid::new_v4();
    let now = Utc.with_ymd_and_hms(2027, 1, 1, 0, 0, 0).unwrap();
    let start = plan();
    let list = start.lists[0].id;
    let task = Uuid::new_v4();
    let create = json!({"steps":[
        {"name":"create_task","arguments":{"id":task,"list_id":list,"title":"Draft","due":"2027-01-13"}},
        {"name":"create_task","arguments":{"list_id":list,"title":"Unrelated"}}
    ]});
    let original = apply(&start, device, 2, now, "batch", create).unwrap();
    assert_eq!(original.items[0].revision, 2);
    assert!(start.items.is_empty());

    let mut schedule = json!({"guard":[{"id":task,"revision":2}],"steps":[
        {"name":"set_starred","arguments":{"id":task,"starred":true,"expected_revision":2}},
        {"name":"schedule_session","arguments":{"task_id":task,"day":"2027-01-14","start":"09:00"}}
    ]});
    let warning = apply(&original, device, 3, now, "batch", schedule.clone()).unwrap_err();
    assert_eq!(warning.code, "deadline_warning");
    let details = warning.details.unwrap();
    assert_eq!(details["step"], 1);
    assert!(!original.items[0].focus);
    schedule["steps"][1]["arguments"]["confirm_past_due"] = details["confirm_past_due"].clone();
    let edited = apply(&original, device, 3, now, "batch", schedule.clone()).unwrap();
    assert_eq!(
        apply(&edited, device, 4, now, "batch", schedule)
            .unwrap_err()
            .code,
        "conflict"
    );
    assert_eq!(edited.items[0].revision, 3);
    assert_eq!(edited.items[0].plans[0].revision, 3);
    assert_eq!(edited.items[1].revision, 2);
    assert_eq!(edited.lists[0].revision, 1);

    let rename = json!({"steps":[{"name":"update_task","arguments":{"id":task,"expected_revision":3,"title":"Revised"}}]});
    let renamed = apply(&edited, device, 4, now, "batch", rename).unwrap();
    assert_eq!(renamed.items[0].revision, 4);
    assert_eq!(renamed.items[0].plans[0].revision, 3);
    let through = now + chrono::Duration::days(30);
    let alarm = time::alarms(&renamed, now, through).pop().unwrap();
    assert_eq!(alarm.revision, 4);
    let dismissed = apply(
        &renamed,
        device,
        5,
        now,
        "dismiss_reminder",
        json!({"id":alarm.id,"expected_revision":4}),
    )
    .unwrap();
    assert!(time::alarms(&dismissed, now, through).is_empty());
    assert_eq!(dismissed.items[0].revision, 4);
    assert_eq!(
        dismissed.settings["reminder_overrides"][&alarm.id]["revision"],
        5
    );
}

#[test]
fn flat_preferences_retain_validation_and_guard_previous_values() {
    let device = Uuid::new_v4();
    let now = Utc::now();
    let base = plan();
    let enabled = json!({"key":"addToTop","previous":null,"value":true});
    let changed = apply(&base, device, 2, now, "preference", enabled.clone()).unwrap();
    assert_eq!(changed.settings["addToTop"], true);
    assert_eq!(changed.settings.len(), 1);
    assert_eq!(
        apply(&changed, device, 3, now, "preference", enabled)
            .unwrap_err()
            .code,
        "conflict"
    );
    for bad in [
        json!({"key":"addToTop","previous":true,"value":1}),
        json!({"key":format!("device/{device}/addToTop"),"previous":true,"value":false}),
        json!({"key":"zone","previous":null,"value":"Invalid/City"}),
    ] {
        assert_eq!(
            apply(&changed, device, 3, now, "preference", bad)
                .unwrap_err()
                .code,
            "invalid_input"
        );
    }
    let reset = apply(
        &changed,
        device,
        3,
        now,
        "preference",
        json!({"key":"addToTop","previous":true,"value":null}),
    )
    .unwrap();
    assert_eq!(reset, base);
}
