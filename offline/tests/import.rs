use chrono::{TimeZone, Utc};
use planner_offline::{
    import::{build, merge, preview},
    model::{Completion, Data, FocusOnOpen, Item, List, Plan, Tag, View},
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
fn importing_a_day_routine_preserves_checked_dates_and_future_reminders() {
    let mut phone = plan("UTC", "House");
    phone.lists[0].name = "Home".into();
    let mut i = task(&phone);
    i.plans[0].start = None;
    i.plans[0].alert = "08:00".into();
    i.plans.push(Plan {
        id: Uuid::new_v4(),
        revision: 3,
        day: "2027-02-28".parse().unwrap(),
        minutes: 45,
        alert: "08:00".into(),
        routine: true,
        finished: true,
        ..Plan::default()
    });
    phone.items.push(i);
    let remote = plan("UTC", "Errand");
    let mut args = json!({"remote":{"seq":6},"local_seq":8});
    args["stamp"] = preview(&phone, &remote, &args, None).unwrap()["stamp"].clone();
    let additions = build(&phone, &remote, &args, None).unwrap();
    let merged = merge(&remote, &additions, Uuid::new_v4(), 9).unwrap();
    let row = &merged.items[0];
    assert!(!row.done);
    assert!(row.plans[0].routine());
    assert!(row.plans[1].routine && row.plans[1].finished);
    let days = time::alarms(
        &merged,
        Utc.with_ymd_and_hms(2027, 1, 1, 0, 0, 0).unwrap(),
        Utc.with_ymd_and_hms(2027, 4, 1, 0, 0, 0).unwrap(),
    )
    .into_iter()
    .map(|a| a.day.to_string())
    .collect::<Vec<_>>();
    assert_eq!(days, ["2027-01-31", "2027-03-31"]);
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
    remote.views.push(View {
        id: Uuid::new_v4(),
        name: "DAY TRIPS".into(),
        ..View::default()
    });
    phone.settings.insert("addToTop".into(), json!(true));
    phone.settings.insert("defaults".into(), json!("0"));
    phone.items.push(task(&phone));
    remote.items.push(task(&remote));
    let mut args = json!({"remote":{"seq":6},"local_seq":8});
    let summary = preview(&phone, &remote, &args, None).unwrap();
    assert_eq!(summary["matched_tags"], json!(["STRASSE"]));
    assert_eq!(summary["collisions"][0]["target"], json!(dest));
    assert!(summary["collisions"][1].get("target").is_none());
    assert_eq!(summary["duplicates"], 1);
    args["stamp"] = summary["stamp"].clone();
    assert!(build(&phone, &remote, &args, None).is_err());
    args["choices"] =
        json!({home.to_string():{"target":dest},view.to_string():{"rename":"Our day trips"}});
    let additions = build(&phone, &remote, &args, None).unwrap();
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
    assert_eq!(
        build(&phone, &remote, &args, None).unwrap_err().code,
        "conflict"
    );
    args["local_seq"] = json!(8);
    args["remote"]["seq"] = json!(7);
    assert_eq!(
        build(&phone, &remote, &args, None).unwrap_err().code,
        "conflict"
    );
}

#[test]
fn recovered_completions_get_independent_ids_without_redirecting_tags() {
    let mut remote = plan("UTC", "Errand");
    let tag = remote.tags[0].id;
    let history = Completion {
        id: tag,
        due: "2026-12-01".parse().unwrap(),
        completed_on: "2026-12-01".parse().unwrap(),
        next_due: "2026-12-02".parse().unwrap(),
    };
    for _ in 0..2 {
        let mut item = task(&remote);
        item.completions.push(history.clone());
        remote.items.push(item);
    }
    let mut phone = remote.clone();
    for item in &mut phone.items {
        item.title = "Edited offline".into();
    }
    let summary = preview(&phone, &remote, &json!({}), Some(&remote)).unwrap();
    let copy = build(&phone, &remote, &summary, Some(&remote)).unwrap();
    assert_eq!(copy.items.len(), 2);
    let mut ids = std::collections::HashSet::from([tag]);
    for item in &copy.items {
        assert_eq!(item.tags, vec![tag]);
        let mut entry = item.completions[0].clone();
        assert!(ids.insert(entry.id));
        entry.id = tag;
        assert_eq!(entry, history);
    }
    merge(&remote, &copy, Uuid::new_v4(), 11).unwrap();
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

    let summary = preview(&phone, &remote, &json!({}), None).unwrap();
    assert_eq!(summary["unchanged"], 1);
    assert_eq!(summary["untransferred"], 0);
    let id = phone.items[0].id;
    assert_eq!(summary["differing"][0]["id"], json!(id));
    let mut args = json!({"stamp":summary["stamp"],"ignore":[id]});
    assert!(
        build(&phone, &remote, &args, None)
            .unwrap()
            .items
            .is_empty()
    );

    args["ignore"] = json!([]);
    let additions = build(&phone, &remote, &args, None).unwrap();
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
        preview(&phone, &remote, &json!({}), None).unwrap()["untransferred"],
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
    let summary = preview(&phone, &remote, &args, None).unwrap();
    let example = summary["examples"][0].as_str().unwrap();
    assert!(example.contains("01:45 America/New_York"));
    assert!(example.contains("06:45 UTC"));
    let trigger = time::alarms(&phone, from, from + chrono::Duration::days(30)).remove(0);
    time::set_override(&mut phone, &trigger.id, None, 5).unwrap();
    let summary = preview(&phone, &remote, &args, None).unwrap();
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
    let summary = preview(&phone, &remote, &json!({}), None).unwrap();
    assert_eq!(summary["untransferred"], 0);
    assert_eq!(summary["unchanged"], 1);
    let additions = build(&phone, &remote, &summary, None).unwrap();
    assert!(additions.items.is_empty());
    assert!(additions.settings.is_empty());
}

fn with_catalog() -> Data {
    let mut data = plan("UTC", "Trips");
    data.views.push(View {
        id: Uuid::new_v4(),
        name: "Trip planning".into(),
        lists: vec![data.lists[0].id],
        tags_all: vec![data.tags[0].id],
        ..View::default()
    });
    data.items.push(task(&data));
    data
}

#[test]
fn matching_a_different_kind_does_not_rename_or_redirect_imported_rows() {
    let mut phone = with_catalog();
    phone.lists[0].name = "Straße".into();
    phone.views[0].name = "Day trips".into();
    let mut remote = with_catalog();
    remote.lists[0].name = "DAY TRIPS".into();
    remote.views[0].name = "STRASSE".into();

    let summary = preview(&phone, &remote, &json!({}), None).unwrap();
    assert_eq!(summary["collisions"], json!([]));
    let added = build(&phone, &remote, &summary, None).unwrap();
    assert_eq!(added.lists, phone.lists);
    assert_eq!(added.views[0].name, "Day trips");
    assert_eq!(added.views[0].lists, vec![phone.lists[0].id]);
    assert_eq!(added.items[0].list, phone.lists[0].id);
    let merged = merge(&remote, &added, Uuid::new_v4(), 10).unwrap();
    assert!(merged.views.contains(&remote.views[0]));
    assert!(merged.items.contains(&remote.items[0]));
}

#[test]
fn same_kind_collisions_suggest_independent_names_and_only_map_lists_to_lists() {
    let mut phone = with_catalog();
    phone.lists[0].name = "Straße".into();
    phone.views[0].name = "Straße".into();
    let list = phone.lists[0].id;
    let view = phone.views[0].id;
    let mut remote = with_catalog();
    remote.lists[0].name = "STRASSE".into();
    remote.views[0].name = "STRASSE".into();
    remote.views.push(View {
        id: Uuid::new_v4(),
        name: "STRASSE (PHONE)".into(),
        ..View::default()
    });
    let dest = remote.lists[0].id;
    let mut args = preview(&phone, &remote, &json!({}), None).unwrap();
    assert_eq!(
        args["collisions"],
        json!([
            {"id":list, "kind":"list", "name":"Straße", "rename":"Straße (phone)", "target":dest},
            {"id":view, "kind":"view", "name":"Straße", "rename":"Straße (phone 2)"}
        ])
    );
    args["choices"] = json!({
        list.to_string():{"target":remote.views[0].id},
        view.to_string():{"rename":"Straße (phone 2)"}
    });
    assert!(build(&phone, &remote, &args, None).is_err());
    args["choices"][list.to_string()] = json!({"target":dest});
    let mapped = build(&phone, &remote, &args, None).unwrap();
    assert!(mapped.lists.is_empty());
    assert_eq!(mapped.items[0].list, dest);
    assert_eq!(mapped.views[0].lists, vec![dest]);
    merge(&remote, &mapped, Uuid::new_v4(), 10).unwrap();

    args["choices"][list.to_string()] = json!({"rename":"Straße (phone)"});
    let renamed = build(&phone, &remote, &args, None).unwrap();
    assert_eq!(renamed.views[0].lists, vec![list]);
    merge(&remote, &renamed, Uuid::new_v4(), 10).unwrap();

    for id in [list, view] {
        let mut reserved = args.clone();
        reserved["choices"][id.to_string()] = json!({"rename":"FoCuS"});
        let added = build(&phone, &remote, &reserved, None).unwrap();
        assert_eq!(
            merge(&remote, &added, Uuid::new_v4(), 10).unwrap_err().code,
            "conflict"
        );
    }
}

#[test]
fn reviewed_phone_renames_can_use_the_other_kinds_server_name() {
    let confirmed = with_catalog();
    let mut phone = confirmed.clone();
    phone.lists[0].name.clone_from(&confirmed.views[0].name);
    phone.views[0].name.clone_from(&confirmed.lists[0].name);
    let mut args = preview(&phone, &confirmed, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(args["collisions"], json!([]));
    assert_eq!(args["differing"][0]["title"], "Trip planning");
    assert_eq!(args["differing"][1]["title"], "Inbox");
    assert_eq!(
        build(&phone, &confirmed, &args, Some(&confirmed)).unwrap(),
        Data::default()
    );

    args["ignore"] = json!([]);
    let copies = build(&phone, &confirmed, &args, Some(&confirmed)).unwrap();
    assert_eq!(copies.lists[0].name, "Trip planning");
    assert_eq!(copies.views[0].name, "Inbox");
    assert_ne!(copies.lists[0].id, confirmed.lists[0].id);
    assert_ne!(copies.views[0].id, confirmed.views[0].id);
    assert_eq!(copies.views[0].lists, vec![copies.lists[0].id]);
    let merged = merge(&confirmed, &copies, Uuid::new_v4(), 10).unwrap();
    assert!(merged.views.contains(&confirmed.views[0]));
    assert!(merged.lists.contains(&confirmed.lists[0]));
}

#[test]
fn re_pair_ignores_server_only_changes_and_preserves_live_catalog_identity() {
    let confirmed = with_catalog();
    let mut phone = confirmed.clone();
    phone.items[0].revision += 2;
    phone.items[0].plans[0].revision += 1;
    let mut remote = confirmed.clone();
    remote.items[0].notes = "Changed while phone was away".into();
    remote.lists[0].name = "Travel".into();
    remote.lists[0].color = "#158067".into();
    remote.lists[0].order = 600;
    remote.tags[0].name = "Holiday".into();
    remote.views[0].name = "My vacations".into();
    let summary = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(summary["unchanged"], 1);
    assert_eq!(summary["differing"], json!([]));
    assert_eq!(summary["missing"], json!([]));
    assert_eq!(summary["collisions"], json!([]));
    let empty = build(&phone, &remote, &summary, Some(&confirmed)).unwrap();
    assert_eq!(empty, Data::default());
    assert_eq!(
        build(&phone, &remote, &summary, None).unwrap_err().code,
        "conflict"
    );

    phone.items[0].notes = "Offline edit".into();
    let mut summary = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(summary["differing"][0]["id"], json!(phone.items[0].id));
    summary["ignore"] = json!([phone.items[0].id]);
    assert_eq!(
        build(&phone, &remote, &summary, Some(&confirmed)).unwrap(),
        Data::default()
    );
    summary["ignore"] = json!([]);
    let addition = build(&phone, &remote, &summary, Some(&confirmed)).unwrap();
    assert!(addition.lists.is_empty() && addition.tags.is_empty() && addition.views.is_empty());
    assert_eq!(addition.items[0].list, remote.lists[0].id);
    assert_eq!(addition.items[0].tags, vec![remote.tags[0].id]);
    assert_ne!(addition.items[0].id, phone.items[0].id);
    assert_ne!(addition.items[0].plans[0].id, phone.items[0].plans[0].id);
    assert_eq!(
        merge(&remote, &addition, Uuid::new_v4(), 42)
            .unwrap()
            .items
            .len(),
        2
    );
}

#[test]
fn re_pair_restores_only_selected_missing_rows_and_their_dependencies_under_fresh_ids() {
    let mut phone = with_catalog();
    let from = Utc.with_ymd_and_hms(2027, 1, 1, 0, 0, 0).unwrap();
    let at = from + chrono::Duration::days(32);
    let before = time::alarms(&phone, from, at).pop().unwrap();
    time::set_override(&mut phone, &before.id, None, 8).unwrap();
    let mut remote = plan("UTC", "Archive");
    remote.lists[0].name = "Archive".into();
    let mut summary = preview(&phone, &remote, &json!({}), Some(&phone)).unwrap();
    for (kind, id) in [
        ("list", phone.lists[0].id),
        ("task", phone.items[0].id),
        ("tag", phone.tags[0].id),
        ("view", phone.views[0].id),
    ] {
        assert!(
            summary["missing"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["kind"] == kind && v["id"] == json!(id))
        );
    }
    assert_eq!(
        build(&phone, &remote, &summary, Some(&phone)).unwrap(),
        Data::default()
    );
    summary["restore"] = json!([Uuid::new_v4()]);
    assert!(build(&phone, &remote, &summary, Some(&phone)).is_err());
    summary["restore"] = json!([phone.items[0].id]);
    let addition = build(&phone, &remote, &summary, Some(&phone)).unwrap();
    let item = &addition.items[0];
    assert!(addition.views.is_empty());
    assert_ne!(addition.lists[0].id, phone.lists[0].id);
    assert_ne!(addition.tags[0].id, phone.tags[0].id);
    assert_ne!(item.id, phone.items[0].id);
    assert_ne!(item.plans[0].id, phone.items[0].plans[0].id);
    assert_eq!(item.list, addition.lists[0].id);
    assert_eq!(item.tags, vec![addition.tags[0].id]);
    assert_eq!(item.plans[0].skip, phone.items[0].plans[0].skip);
    let merged = merge(&remote, &addition, Uuid::new_v4(), 11).unwrap();
    assert!(time::alarms(&merged, from, at).is_empty());
    let key = merged.settings["reminder_overrides"]
        .as_object()
        .unwrap()
        .keys()
        .next()
        .unwrap();
    assert!(key.starts_with(&format!("{}:{}:", item.id, item.plans[0].id)));

    summary["restore"] = json!([phone.views[0].id]);
    let addition = build(&phone, &remote, &summary, Some(&phone)).unwrap();
    assert!(addition.items.is_empty());
    assert_ne!(addition.views[0].id, phone.views[0].id);
    assert_eq!(addition.views[0].lists, vec![addition.lists[0].id]);
    assert_eq!(addition.views[0].tags_all, vec![addition.tags[0].id]);
    merge(&remote, &addition, Uuid::new_v4(), 12).unwrap();
}

#[test]
fn restored_inbox_can_map_to_a_new_server_inbox_or_be_skipped() {
    let confirmed = with_catalog();
    let remote = plan("UTC", "Trips");
    let mut phone = confirmed.clone();
    let old = phone.lists[0].id;
    let dest = remote.lists[0].id;
    let mut args = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(args["collisions"][0]["target"], json!(dest));
    args["choices"] = json!({old.to_string():{"target":dest}});
    assert_eq!(
        build(&phone, &remote, &args, Some(&confirmed)).unwrap(),
        Data::default()
    );
    args["restore"] = json!([phone.items[0].id]);
    let addition = build(&phone, &remote, &args, Some(&confirmed)).unwrap();
    assert!(addition.lists.is_empty() && addition.tags.is_empty());
    assert_eq!(addition.items[0].list, dest);
    assert_eq!(addition.items[0].tags, vec![remote.tags[0].id]);

    let mut fresh = task(&phone);
    fresh.title = "New after detach".into();
    phone.items.push(fresh);
    args["stamp"] =
        preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap()["stamp"].clone();
    args["restore"] = json!([]);
    args["choices"] = json!({old.to_string():{"rename":"Restored Inbox"}});
    let addition = build(&phone, &remote, &args, Some(&confirmed)).unwrap();
    assert_eq!(addition.items.len(), 1);
    assert_eq!(addition.items[0].title, "New after detach");
    assert_ne!(addition.items[0].id, phone.items[1].id);
    assert_ne!(addition.items[0].plans[0].id, phone.items[1].plans[0].id);
    assert_eq!(addition.lists[0].name, "Restored Inbox");
    assert_eq!(addition.items[0].list, addition.lists[0].id);
    assert!(addition.views.is_empty());
    merge(&remote, &addition, Uuid::new_v4(), 34).unwrap();
}

#[test]
fn recovery_coalesces_membership_when_a_server_rename_matches_a_new_phone_tag() {
    let confirmed = plan("UTC", "Holidays");
    let mut remote = confirmed.clone();
    remote.tags[0].name = "Trips".into();
    let mut phone = confirmed.clone();
    let tag = Uuid::new_v4();
    phone.tags.push(Tag {
        id: tag,
        name: "trips".into(),
        revision: 2,
    });
    let mut item = task(&phone);
    item.tags.push(tag);
    phone.views.push(View {
        id: Uuid::new_v4(),
        name: "Combined".into(),
        tags_all: item.tags.clone(),
        ..View::default()
    });
    phone.items.push(item);
    let summary = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    let addition = build(&phone, &remote, &summary, Some(&confirmed)).unwrap();
    assert!(addition.tags.is_empty());
    assert_eq!(addition.items[0].tags, vec![remote.tags[0].id]);
    assert_eq!(addition.views[0].tags_all, vec![remote.tags[0].id]);
    merge(&remote, &addition, Uuid::new_v4(), 3).unwrap();
}

#[test]
fn catalog_recovery_only_copies_reviewed_edits_and_relinks_new_phone_rows() {
    let confirmed = with_catalog();
    let list = confirmed.lists[0].id;
    let tag = confirmed.tags[0].id;
    let view = confirmed.views[0].id;
    let mut phone = confirmed.clone();
    phone.lists[0].color = "#203040".into();
    phone.tags[0].name = "Hotels".into();
    phone.views[0].focus_on_open = FocusOnOpen::Off;
    let mut fresh = task(&phone);
    fresh.title = "Book a hotel".into();
    phone.items.push(fresh);

    let mut remote = confirmed.clone();
    remote.tags.push(Tag {
        id: Uuid::new_v4(),
        name: "HOTELS".into(),
        revision: 6,
    });
    remote.lists.push(List {
        id: Uuid::new_v4(),
        name: "Inbox (phone)".into(),
        ..List::default()
    });
    let summary = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(summary["collisions"], json!([]));
    assert_eq!(
        summary["differing"],
        json!([
            {"id":list,"kind":"list","title":"Inbox (phone 2)","server_title":"Inbox","changes":["color"]},
            {"id":tag,"kind":"tag","title":"Hotels (phone)","server_title":"Trips","changes":["name"]},
            {"id":view,"kind":"view","title":"Trip planning (phone)","server_title":"Trip planning","changes":["filters"]}
        ])
    );
    let mut args = json!({"stamp":summary["stamp"]});
    let declined = build(&phone, &remote, &args, Some(&confirmed)).unwrap();
    assert!(declined.lists.is_empty() && declined.views.is_empty() && declined.tags.is_empty());
    assert_eq!(declined.items[0].list, list);
    assert_eq!(declined.items[0].tags, vec![tag]);
    args["ignore"] = json!([list, tag]);
    let only_view = build(&phone, &remote, &args, Some(&confirmed)).unwrap();
    assert_eq!(only_view.views[0].lists, vec![list]);
    assert_eq!(only_view.views[0].tags_all, vec![tag]);
    assert_eq!(only_view.views[0].focus_on_open, FocusOnOpen::Off);

    args["ignore"] = json!([]);
    let copies = build(&phone, &remote, &args, Some(&confirmed)).unwrap();
    let (new_list, new_tag) = (copies.lists[0].id, copies.tags[0].id);
    assert_ne!(list, new_list);
    assert_ne!(tag, new_tag);
    assert_ne!(view, copies.views[0].id);
    assert_eq!(copies.lists[0].name, "Inbox (phone 2)");
    assert_eq!(copies.lists[0].color, "#203040");
    assert_eq!(copies.tags[0].name, "Hotels (phone)");
    assert_eq!(copies.views[0].lists, vec![new_list]);
    assert_eq!(copies.views[0].tags_all, vec![new_tag]);
    assert_eq!(copies.items[0].list, new_list);
    assert_eq!(copies.items[0].tags, vec![new_tag]);
    let joined = merge(&remote, &copies, Uuid::new_v4(), 10).unwrap();
    assert!(joined.lists.contains(&remote.lists[0]));
    assert!(joined.tags.contains(&remote.tags[0]));
    assert!(joined.views.contains(&remote.views[0]));
    assert!(joined.items.contains(&remote.items[0]));
}

#[test]
fn catalog_review_ignores_revisions_reordering_and_already_synced_edits() {
    let mut confirmed = with_catalog();
    let extra = Uuid::new_v4();
    confirmed.tags.push(Tag {
        id: extra,
        name: "Rail".into(),
        revision: 3,
    });
    confirmed.views[0].tags_all.push(extra);
    let mut phone = confirmed.clone();
    phone.lists[0].order = 8192;
    phone.lists[0].revision += 1;
    phone.views[0].tags_all.reverse();
    assert_eq!(
        preview(&phone, &confirmed, &json!({}), Some(&confirmed)).unwrap()["differing"],
        json!([])
    );
    phone.lists[0].name = "Offline inbox".into();
    phone.views[0].name = "Offline trips".into();
    phone.views[0].tags_all.clear();
    let summary = preview(&phone, &confirmed, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(summary["differing"][0]["changes"], json!(["name"]));
    assert_eq!(
        summary["differing"][1]["changes"],
        json!(["name", "filters"])
    );
    assert_eq!(
        preview(&phone, &confirmed, &json!({}), None).unwrap()["differing"],
        json!([])
    );
    assert_eq!(
        preview(&phone, &phone, &json!({}), Some(&confirmed)).unwrap()["differing"],
        json!([])
    );
}

#[test]
fn import_carries_list_choices_capture_times_and_view_conditions() {
    let captured = Utc.with_ymd_and_hms(2026, 11, 2, 9, 0, 0).unwrap();
    let mut phone = plan("UTC", "Trips");
    phone.lists[0].keep_on_list = true;
    phone.lists[0].exclude_from_search = true;
    phone.items.push(Item {
        created_at: Some(captured),
        ..task(&phone)
    });
    phone.views.push(View {
        id: Uuid::new_v4(),
        name: "This week".into(),
        due_within_days: Some(7),
        overdue: true,
        ..View::default()
    });
    let remote = plan("UTC", "Work");
    let mut args = preview(&phone, &remote, &json!({}), None).unwrap();
    let choose = |choice: Value| json!({phone.lists[0].id.to_string():choice});

    // A renamed copy keeps the list setting and leaves the task alone.
    args["choices"] = choose(json!({"rename":"Phone inbox"}));
    let copy = build(&phone, &remote, &args, None).unwrap();
    assert!(copy.lists[0].keep_on_list && !copy.items[0].keep_on_list);
    assert!(copy.lists[0].exclude_from_search);
    assert_eq!(copy.items[0].created_at, Some(captured));
    assert_eq!(copy.views[0].due_within_days, Some(7));
    assert!(copy.views[0].overdue);
    merge(&remote, &copy, Uuid::new_v4(), 9).unwrap();

    // The existing server list keeps its own setting. The task keeps its place.
    args["choices"] = choose(json!({"target":remote.lists[0].id}));
    let joined = build(&phone, &remote, &args, None).unwrap();
    assert!(joined.lists.is_empty());
    assert!(joined.items[0].keep_on_list);
}

#[test]
fn recovery_reviews_keep_and_condition_edits_but_not_a_learned_capture_time() {
    let confirmed = with_catalog();
    let mut remote = confirmed.clone();
    remote.items[0].created_at = Some(Utc.with_ymd_and_hms(2026, 11, 2, 9, 0, 0).unwrap());
    let mut phone = confirmed.clone();
    let same = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(same["differing"], json!([]));
    phone.lists[0].keep_on_list = true;
    phone.lists[0].exclude_from_search = true;
    phone.views[0].estimate.missing = true;
    let estimated = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(estimated["differing"][1]["changes"], json!(["filters"]));
    phone.views[0].estimate.missing = false;
    phone.views[0].no_upcoming = true;
    let summary = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(
        summary["differing"][0]["changes"],
        json!(["keep_on_list", "exclude_from_search"])
    );
    assert_eq!(summary["differing"][1]["changes"], json!(["filters"]));
}

#[test]
fn joining_the_same_list_after_detach_keeps_the_tasks_effective_setting() {
    let confirmed = plan("UTC", "Trips");
    let mut phone = confirmed.clone();
    phone.lists[0].keep_on_list = true;
    phone.items.push(task(&phone));
    let mut args = preview(&phone, &confirmed, &json!({}), Some(&confirmed)).unwrap();
    args["ignore"] = json!([phone.lists[0].id]);
    let added = build(&phone, &confirmed, &args, Some(&confirmed)).unwrap();
    assert!(added.lists.is_empty());
    assert_eq!(added.items[0].list, confirmed.lists[0].id);
    assert!(added.items[0].keep_on_list);
}

#[test]
fn a_renamed_server_tag_cannot_merge_opposing_view_groups() {
    let confirmed = plan("UTC", "Travel");
    let mut remote = confirmed.clone();
    remote.tags[0].name = "Trips".into();
    let mut phone = confirmed.clone();
    let id = Uuid::new_v4();
    phone.tags.push(Tag {
        id,
        name: "Trips".into(),
        revision: 2,
    });
    phone.views.push(View {
        id: Uuid::new_v4(),
        name: "Keep separate".into(),
        tags_all: vec![phone.tags[0].id],
        tags_none: vec![id],
        ..Default::default()
    });
    phone.items.push(task(&phone));
    let mut args = preview(&phone, &remote, &json!({}), Some(&confirmed)).unwrap();
    assert_eq!(args["collisions"][0]["id"], json!(id));
    args["choices"] = json!({id.to_string():{"rename":"New trips"}});
    let added = build(&phone, &remote, &args, Some(&confirmed)).unwrap();
    assert_ne!(added.views[0].tags_all, added.views[0].tags_none);
    assert_eq!(added.tags[0].name, "New trips");
    merge(&remote, &added, Uuid::new_v4(), 4).unwrap();
}

#[test]
fn importing_a_dismissed_long_snooze_retains_its_effective_time() {
    let mut phone = plan("UTC", "Work");
    let remote = phone.clone();
    let jan = Utc.with_ymd_and_hms(2027, 1, 1, 0, 0, 0).unwrap();
    let snooze = Utc.with_ymd_and_hms(2027, 2, 5, 9, 0, 0).unwrap();
    let mut item = task(&phone);
    item.plans[0] = Plan {
        id: Uuid::new_v4(),
        day: jan.date_naive(),
        start: Some(540),
        minutes: 30,
        alert: "0".into(),
        revision: 3,
        ..Plan::default()
    };
    phone.items.push(item);
    let original = time::alarms(&phone, jan, jan + chrono::Duration::days(1))
        .pop()
        .unwrap();
    time::set_override(&mut phone, &original.id, Some(snooze), 5).unwrap();
    time::set_override(&mut phone, &original.id, None, 6).unwrap();

    let summary = preview(&phone, &remote, &json!({}), None).unwrap();
    assert_eq!(summary["untransferred"], 0);
    let additions = build(&phone, &remote, &json!({"stamp":summary["stamp"]}), None).unwrap();
    // Import must not bypass the normal check for a later snooze or
    // apply a dismissal marker to an alert that is still scheduled.
    for (at, prior) in [
        (Value::Null, original.at),
        (json!(snooze.timestamp_millis()), snooze.timestamp_millis()),
    ] {
        let mut bad = additions.clone();
        let record = &mut bad.settings.get_mut("reminder_overrides").unwrap()[&original.id];
        record["at"] = at;
        record["dismissed_snooze"] = json!(prior);
        assert!(merge(&remote, &bad, Uuid::new_v4(), 7).is_err());
    }
    let mut merged = merge(&remote, &additions, Uuid::new_v4(), 7).unwrap();
    time::prune_overrides(&mut merged, snooze + chrono::Duration::days(1));
    assert_eq!(
        merged
            .settings
            .get("reminder_overrides")
            .and_then(|v| v.get(&original.id)),
        Some(&json!({"at":null, "revision":7, "dismissed_snooze":snooze.timestamp_millis()}))
    );
    time::prune_overrides(&mut merged, snooze + chrono::Duration::days(31));
    assert!(
        merged
            .settings
            .get("reminder_overrides")
            .is_none_or(|v| v.get(&original.id).is_none())
    );
}
