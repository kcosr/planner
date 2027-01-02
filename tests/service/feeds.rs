//! HTTP checks for the shared desktop/phone feed.
use super::*;

fn since(cursor: &Value) -> String {
    format!(
        "sync/pull?epoch={}&format={}&after={}",
        cursor["epoch"].as_str().unwrap(),
        cursor["format"],
        cursor["seq"]
    )
}

async fn phone(s: &Service, owner: &Device) -> Value {
    let issued = ok(s.write(owner, "codes", &json!({}))).await;
    ok(s.pair_request(issued["code"].as_str().unwrap(), "Phone", true)).await
}

#[tokio::test]
async fn binding_format_and_unchanged_cookie_renewal() {
    let (s, desk, _) = Service::owners().await;
    let snapshot = ok(s.read(&desk, "sync/pull")).await;
    let info = ok(s.read(&desk, "sync/info")).await;
    assert_eq!(info["device_id"], desk.id);
    assert_eq!(info["protocol"], 10);
    assert_eq!(info["alarm_seq"], info["seq"]);
    for path in [
        "sync/pull".into(),
        format!(
            "sync/pull?after={}&epoch={}&format=1",
            info["seq"],
            info["epoch"].as_str().unwrap()
        ),
    ] {
        let res = response(s.read(&desk, &path), 200).await;
        assert!(cookie(&res) == desk.cookie);
        let pull: Value = res.json().await.unwrap();
        assert!(pull["after"].is_null());
        assert_eq!(pull["complete"], true);
        for (key, value) in snapshot
            .as_object()
            .unwrap()
            .iter()
            .chain(info.as_object().unwrap())
        {
            assert_eq!(&pull[key], value, "{key}");
        }
    }
    let res = response(s.read(&desk, &since(&info)), 200).await;
    assert!(cookie(&res) == desk.cookie);
    let unchanged: Value = res.json().await.unwrap();
    assert_eq!(unchanged["after"], info["seq"]);
    assert_eq!(unchanged["seq"], info["seq"]);
    assert_eq!(unchanged["settings"], json!({}));
    for kind in ["items", "lists", "tags", "views"] {
        assert_eq!(unchanged[kind], json!([]));
        assert_eq!(unchanged["removed"][kind], json!([]));
    }
    let mut cursor = info.clone();
    cursor["seq"] = json!(9999);
    error(s.read(&desk, &since(&cursor)), 409, "rollback").await;
    cursor["epoch"] = json!(Uuid::new_v4());
    error(s.read(&desk, &since(&cursor)), 409, "wrong_epoch").await;
    s.stop().await;
}

#[tokio::test]
async fn private_preference_deltas_and_removals_advance_every_cursor() {
    let (s, desk, other) = Service::owners().await;
    let initial = ok(s.read(&desk, "sync/info")).await;
    let preference = |previous: Value, value: Value| {
        s.write(
            &desk,
            "preference",
            &op(json!({"key":"addToTop","previous":previous,"value":value})),
        )
    };
    let edit = ok(preference(Value::Null, json!(true))).await;
    let update = ok(s.read(&desk, &since(&initial))).await;
    assert_eq!(update["settings"], json!({"addToTop":true}));
    assert_eq!(update["alarm_seq"], initial["alarm_seq"]);
    let hidden = ok(s.read(&other, &since(&initial))).await;
    assert_eq!(hidden["settings"], json!({}));
    assert_eq!(hidden["seq"], edit["seq"]);
    ok(preference(json!(true), Value::Null)).await;
    let removed = ok(s.read(&desk, &since(&update))).await;
    assert_eq!(removed["settings"], json!({}));
    assert_eq!(removed["removed"]["settings"], json!(["addToTop"]));
    let hidden = ok(s.read(&other, &since(&update))).await;
    assert_eq!(hidden["seq"], removed["seq"]);
    assert_eq!(hidden["removed"]["settings"], json!([]));
    s.stop().await;
}

#[tokio::test]
async fn full_parent_on_plan_edit_alarm_guard_pruning_and_undo() {
    let (s, desk, _) = Service::owners().await;
    let p = phone(&s, &desk).await;
    let native = |path: &str| {
        s.get(&format!("api/{path}"))
            .bearer_auth(p["token"].as_str().unwrap())
    };
    let init = ok(s.read(&desk, "sync/pull")).await;
    let list = &init["lists"][0]["id"];
    ok(s.write(&desk, "ops/create_task", &task(list, "Unchanged"))).await;
    let tomorrow = chrono::Utc::now().date_naive().succ_opt().unwrap();
    let create = op(json!({
        "list_id":list,"title":"Schedule",
        "session":{"day":tomorrow,"start":"09:00"}
    }));
    let created = ok(s.write(&desk, "ops/create_task", &create)).await;
    let first = ok(s.read(&desk, "sync/info")).await;
    let second = op(json!({"task_id":created["id"],"day":tomorrow,"start":"14:00"}));
    ok(s.write(&desk, "ops/schedule_session", &second)).await;
    let response = response(s.read(&desk, &since(&first)), 200).await;
    assert!(response.content_length().is_some_and(|n| n < 16 * 1024));
    let plan_edit: Value = response.json().await.unwrap();
    assert_eq!(plan_edit["items"].as_array().unwrap().len(), 1);
    assert_eq!(plan_edit["items"][0]["plans"].as_array().unwrap().len(), 2);
    assert_eq!(
        &plan_edit["items"][0],
        item(&s.state(&desk).await, &created)
    );
    let alarms = ok(s.read(&desk, "alarms")).await;
    assert_eq!(alarms["alarm_seq"], plan_edit["seq"]);
    let alarm = &alarms["alarms"][0];
    let star = op(json!({"id":created["id"],"expected_revision":alarm["revision"],"starred":true}));
    let starred = ok(s.write(&desk, "ops/set_starred", &star)).await;
    let edit =
        op(json!({"id":created["id"],"expected_revision":starred["revision"],"notes":"Reviewed"}));
    ok(s.write(&desk, "ops/update_task", &edit)).await;
    let delta = ok(s.read(&desk, &since(&plan_edit))).await;
    assert_eq!(delta["items"].as_array().unwrap().len(), 1);
    assert_eq!(delta["items"][0]["focus"], true);
    assert_eq!(delta["alarm_seq"], alarms["alarm_seq"]);
    let revision = &delta["items"][0]["revision"];
    // No schedule refresh after the star and notes edit. The task delta
    // carries the new guard needed to act on the cached alert.
    let dismiss = op(json!({"id":alarm["id"],"expected_revision":revision}));
    ok(s.write(&desk, "ops/dismiss_reminder", &dismiss)).await;
    let dismissed = ok(native(&since(&delta))).await;
    assert_eq!(dismissed["alarm_seq"], dismissed["seq"]);
    assert!(dismissed["settings"]["reminder_overrides"][alarm["id"].as_str().unwrap()].is_object());
    assert_eq!(
        ok(s.read(&desk, &since(&delta))).await["settings"],
        json!({})
    );
    let remove = batch(vec![step(
        "delete_task",
        json!({"id":created["id"],"expected_revision":revision}),
    )]);
    ok(s.write(&desk, "batch", &remove)).await;
    let deleted = ok(native(&since(&dismissed))).await;
    assert_eq!(deleted["removed"]["items"], json!([created["id"]]));
    assert_eq!(
        deleted["removed"]["settings"],
        json!(["reminder_overrides"])
    );
    assert_eq!(deleted["alarm_seq"], deleted["seq"]);
    assert_eq!(
        ok(s.read(&desk, &since(&dismissed))).await["removed"]["settings"],
        json!([])
    );
    ok(s.write(&desk, "undo", &undo(&remove))).await;
    let restored = ok(native(&since(&dismissed))).await;
    assert_eq!(restored["alarm_seq"], restored["seq"]);
    assert_eq!(restored["settings"], dismissed["settings"]);
    assert_eq!(restored["removed"]["items"], json!([]));
    assert_eq!(&restored["items"][0], item(&s.state(&desk).await, &created));
    s.stop().await;
}

#[tokio::test]
async fn a_step_travels_only_inside_its_task() {
    let (s, desk, _) = Service::owners().await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let created = ok(s.write(&desk, "ops/create_task", &task(list, "Call"))).await;
    let first = ok(s.read(&desk, "sync/info")).await;
    let agenda = op(json!({"task_id":created["id"],"title":"Agenda"}));
    let agenda = ok(s.write(&desk, "ops/create_step", &agenda)).await;
    let added = ok(s.read(&desk, &since(&first))).await;
    assert_eq!(added["items"].as_array().unwrap().len(), 1);
    assert_eq!(added["items"][0]["checklist"][0]["id"], agenda["id"]);
    let remove = op(json!({"id":agenda["id"],"expected_revision":agenda["revision"]}));
    ok(s.write(&desk, "ops/delete_step", &remove)).await;
    let removed = ok(s.read(&desk, &since(&added))).await;
    assert_eq!(removed["items"].as_array().unwrap().len(), 1);
    assert_eq!(removed["items"][0]["checklist"], json!([]));
    for (kind, ids) in removed["removed"].as_object().unwrap() {
        assert_eq!(ids, &json!([]), "{kind}");
    }
    s.stop().await;
}

#[tokio::test]
async fn paired_native_stream_but_no_agent_feed_or_bearer_cookie() {
    let (s, desk, _) = Service::owners().await;
    let p = phone(&s, &desk).await;
    let agent = ok(s.write(&desk, "agents", &json!({"name":"Assistant"}))).await;
    for path in [
        "sync/info",
        "sync/pull",
        "access",
        "activity",
        "sync/events",
    ] {
        let get = |actor: &Value| {
            s.get(&format!("api/{path}"))
                .bearer_auth(actor["token"].as_str().unwrap())
        };
        error(get(&agent), 403, "forbidden").await;
        let res = response(get(&p), 200).await;
        assert!(!res.headers().contains_key(header::SET_COOKIE));
        if path == "sync/events" {
            let mut events = Events {
                res,
                pending: String::new(),
            };
            events.expect("1").await;
            ok(s.write(&desk, "revoke", &json!({"id":p["id"]}))).await;
            events.expect("revoked").await;
            assert!(events.next().await.is_none());
            error(get(&p), 401, "unauthorized").await;
            break;
        }
    }
    s.stop().await;
}

#[tokio::test]
async fn export_is_explicit_browser_only_and_restorable() {
    let (s, desk, _) = Service::owners().await;
    let p = phone(&s, &desk).await;
    error(
        s.post("backup", &json!({}))
            .bearer_auth(p["token"].as_str().unwrap()),
        403,
        "forbidden",
    )
    .await;
    error(
        s.post("backup", &json!({}))
            .header(header::COOKIE, &desk.cookie),
        403,
        "forbidden",
    )
    .await;
    let original = s.state(&desk).await;
    ok(s.write(
        &desk,
        "ops/create_task",
        &task(&original["lists"][0]["id"], "Important"),
    ))
    .await;
    let backup = response(s.write(&desk, "backup", &json!({})), 200).await;
    assert_eq!(
        backup.headers()[header::CONTENT_DISPOSITION],
        "attachment; filename=\"planner.sqlite\""
    );
    assert_eq!(backup.headers()[header::CACHE_CONTROL], "private, no-store");
    let path = s.dir.path().join("backup.sqlite");
    let restored = s.dir.path().join("restored.sqlite");
    tokio::fs::write(&path, backup.bytes().await.unwrap())
        .await
        .unwrap();
    use planner::db::Database;
    Database::restore(&path, &restored).await.unwrap();
    let db = Database::open(&restored, chrono_tz::UTC).await.unwrap();
    let snapshot = db
        .snapshot(&mut db.pool.acquire().await.unwrap())
        .await
        .unwrap();
    assert_ne!(json!(snapshot.epoch), original["epoch"]);
    assert_eq!(snapshot.data.items[0].title, "Important");
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM devices WHERE revoked IS NULL")
            .fetch_one(&db.pool)
            .await
            .unwrap(),
        0
    );
    db.pool.close().await;
    s.stop().await;
}

#[tokio::test]
async fn staged_push_and_settle_share_a_receipt_and_never_apply_partial_transfers() {
    use sha2::{Digest, Sha256};
    let (s, desk, _) = Service::owners().await;
    let p = phone(&s, &desk).await;
    let token = p["token"].as_str().unwrap();
    let info = ok(s.get("api/sync/info").bearer_auth(token)).await;
    let request = op(json!({
        "epoch":info["epoch"], "format":info["format"], "protocol":info["protocol"], "after":info["seq"],
        "action":"preference", "body":{"key":"addToTop","value":true,"previous":null}
    }));
    error(s.write(&desk, "sync/push", &request), 403, "forbidden").await;
    let bytes = serde_json::to_vec(&request).unwrap();
    let transmit = |bytes: Vec<u8>, operation: &Value, hash: String| {
        s.http
            .post(format!("{}/api/sync/push", s.url))
            .bearer_auth(token)
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .header("x-planner-operation", operation.as_str().unwrap())
            .header("x-planner-sha256", hash)
            .body(bytes)
    };
    let digest = hex::encode(Sha256::digest(&bytes));
    error(
        transmit(bytes.clone(), &json!(Uuid::new_v4()), digest),
        400,
        "invalid_input",
    )
    .await;
    error(
        transmit(bytes.clone(), &request["operation_id"], "0".repeat(64)),
        503,
        "storage_error",
    )
    .await;
    assert_eq!(ok(s.get("api/sync/info").bearer_auth(token)).await, info);

    // Whitespace exercises the real upload boundary without creating a
    // giant permanent record. A lost reply can be settled with compact JSON.
    let mut padded = bytes;
    padded.resize(16 * 1024 * 1024 + 1, b' ');
    let digest = hex::encode(Sha256::digest(&padded));
    let ack = ok(transmit(padded, &request["operation_id"], digest)).await;
    assert_ne!(ack["seq"], info["seq"]);
    assert_eq!(
        ack,
        ok(s.post("sync/settle", &request).bearer_auth(token)).await
    );
    let applied = ok(s.get(&format!("api/{}", since(&info))).bearer_auth(token)).await;
    assert_eq!(applied["settings"], json!({"addToTop":true}));
    let cancel = op(request);
    for path in ["sync/settle", "sync/push"] {
        error(s.post(path, &cancel).bearer_auth(token), 409, "cancelled").await;
    }
    s.stop().await;
}

#[tokio::test]
async fn an_in_progress_download_keeps_its_head_and_the_next_pull_gets_the_gap() {
    let (s, desk, other) = Service::owners().await;
    let initial = ok(s.read(&desk, "sync/pull")).await;
    let mut create = task(&initial["lists"][0]["id"], "Before");
    create["notes"] = json!("Notes with café and 📅\n".repeat(15000));
    let created = ok(s.write(&desk, "ops/create_task", &create)).await;
    let downloading = response(s.read(&other, "sync/pull"), 200).await;
    let update = op(title_edit(&created, "After"));
    let updated = ok(s.write(&desk, "ops/update_task", &update)).await;
    let full: Value = downloading.json().await.unwrap();
    assert_eq!(full["complete"], true);
    assert_eq!(full["seq"], created["revision"]);
    assert_eq!(full["items"][0]["title"], "Before");
    assert_eq!(full["items"][0]["notes"], create["notes"]);
    let gap = ok(s.read(&other, &since(&full))).await;
    assert_eq!(gap["complete"], true);
    assert_eq!(gap["seq"], updated["revision"]);
    assert_eq!(gap["items"][0]["title"], "After");
    assert_eq!(gap["items"][0]["notes"], create["notes"]);
    s.stop().await;
}
