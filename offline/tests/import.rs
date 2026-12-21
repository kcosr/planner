use chrono::{TimeZone, Utc};
use planner_offline::{
    import::{build, merge, preview},
    model::{Data, Item, List, Plan, Tag, View},
    time,
};
use serde_json::{Value, json};
use uuid::Uuid;

fn plan(zone: &str, tag_name: &str) -> Data {
    Data {
        lists: vec![List {
            id: Uuid::new_v4(),
            name: "Inbox".into(),
            revision: 1,
            ..List::default()
        }],
        tags: vec![Tag {
            id: Uuid::new_v4(),
            name: tag_name.into(),
            revision: 1,
        }],
        settings: [("zone".into(), json!(zone))].into(),
        ..Data::default()
    }
}
fn task(data: &Data) -> Item {
    Item {
        id: Uuid::new_v4(),
        title: "Book next trip".into(),
        list: data.lists[0].id,
        tags: vec![data.tags[0].id],
        plans: vec![Plan {
            id: Uuid::new_v4(),
            day: "2027-01-31".parse().unwrap(),
            start: Some(540),
            minutes: 45,
            month_anchor: Some(31),
            repeat: Some("monthly".into()),
            skip: vec!["2027-02-28".parse().unwrap()],
            revision: 3,
            ..Plan::default()
        }],
        order: -1024,
        revision: 4,
        ..Item::default()
    }
}

#[test]
fn collision_review_guards_the_preview_and_preserves_phone_controls() {
    let mut phone = plan("UTC", "Straße");
    let mut remote = plan("America/New_York", "STRASSE");
    let home = phone.lists[0].id;
    let dest = remote.lists[0].id;
    let tag = remote.tags[0].id;
    let view = Uuid::new_v4();
    phone.views.push(View {
        id: view,
        name: "Day trips".into(),
        lists: vec![home],
        tags_all: vec![phone.tags[0].id],
        ..View::default()
    });
    remote.lists.push(List {
        id: Uuid::new_v4(),
        name: "DAY TRIPS".into(),
        ..List::default()
    });
    phone.settings.insert("addToTop".into(), json!(true));
    phone.settings.insert("defaults".into(), json!("0"));
    phone.items.push(task(&phone));
    remote.items.push(task(&remote));
    let mut args = json!({"remote":{"seq":6},"local_seq":8});
    let summary = preview(&phone, &remote, &args).unwrap();
    assert_eq!(summary["matched_tags"], json!(["STRASSE"]));
    assert_eq!(summary["collisions"][0]["target"], json!(dest));
    assert!(summary["collisions"][1].get("target").is_none());
    assert_eq!(summary["duplicates"], 1);
    args["stamp"] = summary["stamp"].clone();
    assert!(build(&phone, &remote, &args).is_err());
    args["choices"] =
        json!({home.to_string():{"target":dest},view.to_string():{"rename":"Our day trips"}});
    let additions = build(&phone, &remote, &args).unwrap();
    assert!(additions.lists.is_empty() && additions.tags.is_empty());
    assert_eq!(additions.views[0].lists, vec![dest]);
    assert_eq!(additions.views[0].tags_all, vec![tag]);
    assert_eq!(additions.items[0].tags, vec![tag]);
    assert_eq!(additions.items[0].list, dest);
    assert_eq!(additions.items[0].order, -1024);
    assert_eq!(additions.items[0].plans, phone.items[0].plans);
    assert_eq!(additions.settings.len(), 1);
    assert_eq!(additions.settings["addToTop"], true);
    let merged = merge(&remote, &additions, Uuid::new_v4(), 9).unwrap();
    assert_eq!(merged.items.len(), 2);
    assert_eq!(merged.settings["zone"], "America/New_York");
    assert_eq!(merged.settings["addToTop"], true);
    args["local_seq"] = json!(9);
    assert_eq!(build(&phone, &remote, &args).unwrap_err().code, "conflict");
    args["local_seq"] = json!(8);
    args["remote"]["seq"] = json!(7);
    assert_eq!(build(&phone, &remote, &args).unwrap_err().code, "conflict");
}

#[test]
fn recovery_skips_identical_rows_and_translates_alarm_and_plan_ids() {
    let mut phone = plan("UTC", "Errand");
    let from = Utc.with_ymd_and_hms(2027, 1, 1, 0, 0, 0).unwrap();
    let through = Utc.with_ymd_and_hms(2027, 2, 1, 0, 0, 0).unwrap();
    let mut unchanged = task(&phone);
    unchanged.plans.clear();
    phone.items = vec![task(&phone), unchanged];
    let mut remote = phone.clone();
    remote.items[0].title = "Desktop edit".into();
    remote.items[1].revision = 99;
    remote
        .settings
        .insert("zone".into(), json!("America/New_York"));
    let before = time::alarms(&phone, from, through).pop().unwrap();
    time::set_override(&mut phone, &before.id, None, 5).unwrap();

    let summary = preview(&phone, &remote, &json!({})).unwrap();
    assert_eq!(summary["unchanged"], 1);
    assert_eq!(summary["untransferred"], 0);
    let id = phone.items[0].id;
    assert_eq!(summary["differing"][0]["id"], json!(id));
    let mut args = json!({"stamp":summary["stamp"],"ignore":[id]});
    assert!(build(&phone, &remote, &args).unwrap().items.is_empty());

    args["ignore"] = json!([]);
    let additions = build(&phone, &remote, &args).unwrap();
    assert_ne!(additions.items[0].id, id);
    assert_ne!(additions.items[0].plans[0].id, before.plan_id.unwrap());
    let merged = merge(&remote, &additions, Uuid::new_v4(), 100).unwrap();
    assert_eq!(merged.items.len(), 3);
    let exceptions = merged.settings["reminder_overrides"].as_object().unwrap();
    let key = exceptions.keys().next().unwrap();
    assert!(key.starts_with(&additions.items[0].id.to_string()));
    assert!(key.ends_with(&(before.at + 5 * 3_600_000).to_string()));
    assert_eq!(exceptions[key]["at"], Value::Null);
    assert_eq!(exceptions[key]["revision"], 100);
    let alarms = time::alarms(&merged, from, through);
    assert_eq!(alarms.len(), 1);
    assert_eq!(alarms[0].title, "Desktop edit");
    remote.settings.insert("defaults".into(), json!("off"));
    assert_eq!(
        preview(&phone, &remote, &json!({})).unwrap()["untransferred"],
        1
    );
}

#[test]
fn preview_uses_elapsed_leads_across_dst_and_omits_dismissals() {
    let mut phone = plan("UTC", "Trips");
    let remote = plan("America/New_York", "Trips");
    let mut item = task(&phone);
    let day = "2027-03-14".parse().unwrap();
    item.plans[0] = Plan {
        id: Uuid::new_v4(),
        day,
        start: Some(195),
        minutes: 45,
        alert: "30".into(),
        ..Plan::default()
    };
    phone.items.push(item);
    let from = Utc.with_ymd_and_hms(2027, 3, 1, 0, 0, 0).unwrap();
    let args = json!({"now":from.timestamp_millis()});
    let summary = preview(&phone, &remote, &args).unwrap();
    let example = summary["examples"][0].as_str().unwrap();
    assert!(example.contains("01:45 America/New_York"));
    assert!(example.contains("06:45 UTC"));
    let trigger = time::alarms(&phone, from, from + chrono::Duration::days(30)).remove(0);
    time::set_override(&mut phone, &trigger.id, None, 5).unwrap();
    let summary = preview(&phone, &remote, &args).unwrap();
    assert_eq!(summary["examples"], json!([]));
    assert_eq!(summary["untransferred"], 0);
}

#[test]
fn matching_dismissal_needs_no_new_import_or_loss_warning() {
    let mut phone = plan("UTC", "Errands");
    phone.items.push(task(&phone));
    let from = Utc.with_ymd_and_hms(2027, 1, 1, 0, 0, 0).unwrap();
    let alarm = time::alarms(&phone, from, from + chrono::Duration::days(32)).remove(0);
    let mut remote = phone.clone();
    time::set_override(&mut phone, &alarm.id, None, 5).unwrap();
    time::set_override(&mut remote, &alarm.id, None, 55).unwrap();
    let summary = preview(&phone, &remote, &json!({})).unwrap();
    assert_eq!(summary["untransferred"], 0);
    assert_eq!(summary["unchanged"], 1);
    let additions = build(&phone, &remote, &summary).unwrap();
    assert!(additions.items.is_empty());
    assert!(additions.settings.is_empty());
}
