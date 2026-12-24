//! Atomic moves from a Day selection, including one date of a routine.
use super::*;

const MOVE: &str = "move_day_entries";
const FROM: &str = "2027-01-13";
const TO: &str = "2027-01-14";

fn task(title: &str, plans: Vec<Plan>) -> Item {
    Item {
        title: title.into(),
        plans,
        ..Default::default()
    }
}

fn entry(i: &Item, date: &str) -> Value {
    let p = i.plans.iter().find(|p| p.on_day_list(day(date))).unwrap();
    json!({
        "id":p.id,"expected_revision":p.revision,"expected_task_revision":i.revision,
        "occurrence":p.repeat.as_ref().map(|_| date)
    })
}

#[tokio::test]
async fn moves_only_the_requested_date_in_order_and_keeps_clock_reminders() {
    let mut h = Harness::new().await;
    let mut daily = plan(FROM, None);
    daily.repeat = Some("daily".into());
    daily.day_orders.insert(day(TO), 40_000);
    let first = h.seed(task("First", vec![daily])).await;
    let one = h.seed(task("One", vec![plan(FROM, None)])).await;
    let mut weekly = plan("2027-01-06", None);
    weekly.repeat = Some("weekly".into());
    weekly.day_orders.insert(day(FROM), 10_000);
    weekly.alert = "08:30".into();
    let series = h
        .seed(task("Weekly", vec![weekly, plan(TO, Some(540))]))
        .await;
    let before = h.item(series).clone();
    let old = before.plans.iter().find(|p| p.repeat.is_some()).unwrap();
    let args = json!({"day":TO,"entries":[entry(&before,FROM),entry(h.item(one),FROM)]});
    h.allow(&[MOVE, "move_day_entry"]);
    let (receipt, grants) = h.used(MOVE, args.clone()).await;
    assert_eq!(
        grants,
        BTreeSet::from([MOVE.into(), "move_day_entry".into()])
    );
    let changes = receipt["entries"].as_array().unwrap();
    assert_eq!(changes.len(), 2);
    let mut previous = h.item(first).plans[0].order_on(day(TO));
    for (row, task) in changes.iter().zip([series, one]) {
        let i = h.item(task);
        assert!(!i.plans.iter().any(|p| p.on_day_list(day(FROM))));
        let p = i.plans.iter().find(|p| p.on_day_list(day(TO))).unwrap();
        assert!(p.order > previous);
        previous = p.order;
        assert_eq!(row["day"], TO);
        assert_eq!(id(row), p.id);
        assert_eq!(row["revision"], p.revision);
        assert_eq!(row["item_id"], json!(i.id));
        assert_eq!(row["item_revision"], i.revision);
    }
    let plans = &h.item(series).plans;
    let moved = plans.iter().find(|p| p.id == id(&changes[0])).unwrap();
    assert!(moved.routine && moved.repeat.is_none() && moved.day_orders.is_empty());
    assert_eq!(moved.alert, "08:30");
    let root = plans.iter().find(|p| p.id == old.id).unwrap();
    assert_eq!(changes[0]["series_id"], json!(old.id));
    assert_eq!(changes[0]["series_revision"], root.revision);
    assert!(root.day_orders.is_empty() && root.on_day_list(day("2027-01-20")));
    assert_eq!(root.skip, [day(FROM)]);
    assert_eq!(root.alert, "08:30");
    assert!(plans.contains(before.plans.iter().find(|p| p.start.is_some()).unwrap()));
    assert_eq!(changes[1]["id"], args["entries"][1]["id"]);
    h.reject(MOVE, args, "conflict");
}

#[tokio::test]
async fn every_stale_or_missing_plan_is_reported_in_one_conflict() {
    let mut h = Harness::new().await;
    let a = h.seed(task("A", vec![plan(FROM, None)])).await;
    let b = h.seed(task("B", vec![plan(FROM, None)])).await;
    let c = h.seed(task("C", vec![plan(FROM, None)])).await;
    let timed = h.seed(task("Session", vec![plan(FROM, Some(540))])).await;
    let renamed = entry(h.item(a), FROM);
    let mut changed = entry(h.item(b), FROM);
    changed["expected_revision"] = json!(0);
    let mut gone = entry(h.item(c), FROM);
    gone["id"] = json!(Uuid::new_v4());
    let mut session = gone.clone();
    session["id"] = json!(h.item(timed).plans[0].id);
    h.call(
        "update_task",
        json!({"id":a,"expected_revision":h.item(a).revision,"title":"New"}),
    )
    .await;
    let args = json!({"day":TO,"entries":[entry(h.item(c),FROM),renamed,changed,gone,session]});
    for allowed in [MOVE, "move_day_entry"] {
        h.allow(&[allowed]);
        h.reject(MOVE, args.clone(), "forbidden");
    }
    h.allow(&[MOVE, "move_day_entry"]);
    let error = h.reject(MOVE, args, "conflict");
    assert_eq!(
        error.details,
        Some(json!({
            "changed":[renamed["id"],changed["id"]],
            "missing":[gone["id"],session["id"]]
        }))
    );
}

#[tokio::test]
async fn a_collision_or_invalid_occurrence_rejects_every_move() {
    let mut h = Harness::new().await;
    let a = h.seed(task("A", vec![plan(FROM, None)])).await;
    let b = h
        .seed(task("Two dates", vec![plan(FROM, None), plan(TO, None)]))
        .await;
    let mut routine = plan(FROM, None);
    routine.repeat = Some("daily".into());
    let c = h.seed(task("Every day", vec![routine])).await;
    let checked = Plan {
        routine: true,
        finished: true,
        ..plan(FROM, None)
    };
    let d = h.seed(task("Finished", vec![checked])).await;
    let first = entry(h.item(a), FROM);
    let second = entry(h.item(b), FROM);
    let repeating = entry(h.item(c), FROM);
    let mut no_date = repeating.clone();
    no_date.as_object_mut().unwrap().remove("occurrence");
    let mut wrong_date = repeating.clone();
    wrong_date["occurrence"] = json!("2027-01-12");
    let mut entire = repeating.clone();
    entire["scope"] = json!("all");
    for (entries, code) in [
        (json!([]), "invalid_input"),
        (json!([first, first]), "invalid_input"),
        (json!([second, entry(h.item(b), TO)]), "invalid_input"),
        (json!([first, second]), "day_entry_exists"),
        (json!([first, repeating]), "day_entry_exists"),
        (json!([first, entry(h.item(d), FROM)]), "invalid_input"),
        (json!([first, entry(h.item(b), TO)]), "invalid_input"),
        (json!([first, no_date]), "invalid_input"),
        (json!([first, wrong_date]), "conflict"),
        (json!([first, entire]), "invalid_input"),
    ] {
        h.reject(MOVE, json!({"entries":entries,"day":TO}), code);
    }
}

#[tokio::test]
async fn each_late_move_requires_its_own_decision_and_task_read_permission() {
    let mut h = Harness::new().await;
    let mut entries = Vec::new();
    for title in ["One", "Two"] {
        let mut t = task(title, vec![plan(FROM, None)]);
        t.due = Some(day(FROM));
        let id = h.seed(t).await;
        entries.push(entry(h.item(id), FROM));
    }
    let mut args = json!({"entries":entries,"day":TO});
    h.allow(&[MOVE, "move_day_entry"]);
    h.reject(MOVE, args.clone(), "forbidden");
    h.allow(&[MOVE, "move_day_entry", "list_tasks"]);
    let error = h.reject(MOVE, args.clone(), "deadline_warning");
    let decisions = error.details.unwrap()["confirm_past_due"].clone();
    assert_eq!(decisions.as_array().unwrap().len(), 2);
    assert_eq!(decisions[0]["source_plan_id"], entries[0]["id"]);
    assert!(decisions[0].get("source_occurrence").is_none());
    args["confirm_past_due"] = json!([decisions[0]]);
    let error = h.reject(MOVE, args.clone(), "deadline_warning");
    assert_eq!(
        error.details.unwrap()["confirm_past_due"],
        json!([decisions[1]])
    );
    args["confirm_past_due"] = decisions;
    let mut changed = args.clone();
    changed["day"] = json!("2027-01-16");
    h.reject(MOVE, changed, "deadline_warning");
    let (_, used) = h.used(MOVE, args).await;
    assert!(used.contains("list_tasks"));
    assert!(h.data.items.iter().all(|i| i.due == Some(day(FROM))));
    assert_eq!(h.on_day(TO), ["One", "Two"]);
}

#[tokio::test]
async fn a_late_move_decision_cannot_move_another_date_of_the_same_routine() {
    let mut h = Harness::new().await;
    let mut weekly = plan("2027-01-06", None);
    weekly.repeat = Some("weekly".into());
    let mut item = task("Water plants", vec![weekly]);
    item.due = Some(day("2027-01-08"));
    let id = h.seed(item).await;
    let mut args = json!({"day":TO,"entries":[entry(h.item(id),FROM)]});
    let first = h.reject(MOVE, args.clone(), "deadline_warning");
    args["confirm_past_due"] = first.details.unwrap()["confirm_past_due"].clone();
    let mut other = args.clone();
    other["entries"][0]["occurrence"] = json!("2027-01-20");
    let warning = h.reject(MOVE, other, "deadline_warning");
    assert_eq!(
        warning.details.unwrap()["confirm_past_due"][0]["source_occurrence"],
        "2027-01-20"
    );
    assert_eq!(args["confirm_past_due"][0]["source_occurrence"], FROM);
    h.call(MOVE, args).await;
    let plans = &h.item(id).plans;
    assert!(!plans.iter().any(|p| p.on_day_list(day(FROM))));
    assert!(plans.iter().any(|p| p.on_day_list(day(TO))));
    assert!(plans.iter().any(|p| p.on_day_list(day("2027-01-20"))));
}

#[tokio::test]
async fn a_closed_task_or_a_settled_destination_stops_the_entire_move() {
    let mut h = Harness::new().await;
    let a = h.seed(task("Open", vec![plan(FROM, None)])).await;
    let b = h
        .seed(Item {
            done: true,
            ..task("Done", vec![plan(FROM, None)])
        })
        .await;
    let c = h
        .seed(Item {
            plans: vec![plan(FROM, None)],
            ..weekly("Already paid")
        })
        .await;
    for (date, id) in [(TO, b), ("2027-01-16", c)] {
        let entries = [entry(h.item(a), FROM), entry(h.item(id), FROM)];
        h.reject(MOVE, json!({"entries":entries,"day":date}), "invalid_input");
    }
}
