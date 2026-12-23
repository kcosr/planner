//! A Day position belongs to one civil date, even when an edit changes the series.
use chrono::NaiveDate;
use planner::{
    commands,
    model::{Data, Item, Plan},
    registry::Context,
    time::{Scope, split_series, validate_plan},
};
use serde_json::json;
use uuid::Uuid;

fn day(n: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2027, 1, n).unwrap()
}

fn routine() -> Plan {
    Plan {
        id: Uuid::from_u128(1),
        day: day(1),
        order: 1024,
        repeat: Some("daily".into()),
        day_orders: [(day(1), 40), (day(2), 50), (day(3), 60), (day(9), 70)].into(),
        minutes: 60,
        ..Plan::default()
    }
}

#[test]
fn checking_removing_and_ending_a_repeat_keep_only_the_relevant_positions() {
    let root = routine();
    let check = Plan {
        day: day(2),
        finished: true,
        ..root.clone()
    };
    let pieces = split_series(&root, day(2), Some(check), Scope::Once).unwrap();
    let remaining = &pieces[0];
    assert_eq!(
        remaining.day_orders,
        [(day(1), 40), (day(3), 60), (day(9), 70)].into()
    );
    assert_eq!(pieces[1].order, 50);
    assert!(pieces[1].day_orders.is_empty());

    let removed = split_series(remaining, day(1), None, Scope::Once).unwrap();
    assert_eq!(removed[0].day_orders, [(day(3), 60), (day(9), 70)].into());
    let stop = Plan {
        day: day(3),
        repeat: None,
        ..removed[0].clone()
    };
    let single = split_series(&removed[0], day(3), Some(stop), Scope::All).unwrap();
    assert_eq!(single[0].order, 60);
    assert!(single[0].day_orders.is_empty());

    let earlier = split_series(&root, day(3), None, Scope::Future).unwrap();
    assert_eq!(earlier[0].day_orders, [(day(1), 40), (day(2), 50)].into());
}

#[test]
fn changing_a_series_from_a_reordered_day_keeps_the_default_for_other_days() {
    let root = routine();
    let edit = Plan {
        day: day(2),
        alert: "08:00".into(),
        ..root.clone()
    };
    let all = split_series(&root, day(2), Some(edit.clone()), Scope::All).unwrap();
    assert_eq!(all[0].day_orders, root.day_orders);
    assert_eq!(all[0].order, root.order);

    let weekly = Plan {
        repeat: Some("weekly".into()),
        ..edit.clone()
    };
    let future = split_series(&root, day(2), Some(weekly), Scope::Future).unwrap();
    assert_eq!(future[0].day_orders, [(day(1), 40)].into());
    assert_eq!(future[1].day_orders, [(day(2), 50), (day(9), 70)].into());
    assert_eq!(future[1].order_on(day(16)), root.order);

    let timed = Plan {
        start: Some(500),
        alert: String::new(),
        ..edit
    };
    let future = split_series(&root, day(2), Some(timed), Scope::Future).unwrap();
    assert_eq!(future[0].day_orders, [(day(1), 40)].into());
    assert!(future[1].day_orders.is_empty());
}

#[test]
fn shifting_a_series_keeps_positions_on_the_same_calendar_dates() {
    let root = Plan {
        until: Some(day(9)),
        ..routine()
    };
    let mut moved = Plan {
        day: day(4),
        order: 2048,
        ..root.clone()
    };
    let all = split_series(&root, day(2), Some(moved.clone()), Scope::All).unwrap();
    assert_eq!(all[0].day, day(3));
    assert_eq!(all[0].day_orders, [(day(3), 60), (day(9), 70)].into());
    moved.day = day(10);
    let one = split_series(&root, day(2), Some(moved), Scope::Once).unwrap();
    assert_eq!(one[1].order, 2048);
    assert!(one[1].day_orders.is_empty());
}

#[test]
fn new_series_id_cannot_break_a_position_tie_on_the_edited_date() {
    let root = routine();
    let other = Plan {
        id: Uuid::from_u128(2),
        order: 50,
        day_orders: Default::default(),
        ..root.clone()
    };
    let new_id = Uuid::from_u128(3);
    let mut data = Data {
        items: [root, other]
            .into_iter()
            .map(|plan| Item {
                id: Uuid::new_v4(),
                plans: vec![plan],
                ..Item::default()
            })
            .collect(),
        ..Data::default()
    };
    let ctx = Context {
        now: "2027-01-02T11:00:00Z".parse().unwrap(),
        seq: 0,
        epoch: Uuid::new_v4(),
        grants: None,
    };
    commands::run(
        "set_reminder",
        json!({
            "id": Uuid::from_u128(1), "expected_revision": 0, "exception_id": new_id,
            "source": "plan", "scope": "future", "occurrence": day(2), "clock": "08:00"
        }),
        &mut data,
        &ctx,
    )
    .unwrap();
    let next = &data.items[0].plans[1];
    assert_eq!(next.id, new_id);
    assert!(next.order_on(day(2)) < data.items[1].plans[0].order_on(day(2)));
    assert_eq!(next.order_on(day(3)), 60);
    assert_eq!(next.order_on(day(4)), 1024);
}

#[test]
fn positions_require_real_untimed_occurrences() {
    let root = routine();
    validate_plan(&root).unwrap();
    for bad in [
        Plan {
            start: Some(500),
            ..root.clone()
        },
        Plan {
            repeat: None,
            ..root.clone()
        },
        Plan {
            skip: vec![day(2)],
            ..root.clone()
        },
        Plan {
            day: day(2),
            ..root.clone()
        },
        Plan {
            until: Some(day(3)),
            ..root.clone()
        },
        Plan {
            repeat: Some("weekly".into()),
            ..root
        },
    ] {
        assert_eq!(validate_plan(&bad).unwrap_err().code, "invalid_input");
    }
}
