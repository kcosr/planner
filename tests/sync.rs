//! Native attempts against a real SQLite store. Each test starts a fresh plan.
use axum::http::{HeaderMap, header};
use chrono::{DateTime, SubsecRound, Utc};
use planner::{
    auth::{self, Key},
    db::{Database, Snapshot},
    model::{Data, Result},
    operations::{self, sync},
};
use serde_json::{Value, json};
use tempfile::TempDir;
use uuid::Uuid;

#[path = "sync/combined.rs"]
mod combined;

const PROTOCOL: i64 = 10;

struct Plan {
    db: Database,
    phone: Key,
    device: Uuid,
    epoch: Uuid,
    inbox: Uuid,
    format: i64,
    _temp: TempDir,
}

fn bearer(raw: &Value) -> Key {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        format!("Bearer {}", raw["token"].as_str().unwrap())
            .parse()
            .unwrap(),
    );
    Key::parse(&headers).unwrap()
}

async fn pair(db: &Database, native: bool) -> (Key, Uuid) {
    let mut tx = db.write().await.unwrap();
    let code = auth::issue(&mut tx).await.unwrap().code;
    tx.commit().await.unwrap();
    let (response, cookie) = auth::pair(
        db,
        auth::Pair {
            code,
            name: "Test".into(),
            native,
        },
    )
    .await
    .unwrap();
    let id = serde_json::from_value(response["id"].clone()).unwrap();
    if native {
        (bearer(&response), id)
    } else {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("{}={}", auth::COOKIE, cookie.unwrap())
                .parse()
                .unwrap(),
        );
        (Key::parse(&headers).unwrap(), id)
    }
}

impl Plan {
    async fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let db = Database::open(&temp.path().join("local.sqlite"), chrono_tz::UTC)
            .await
            .unwrap();
        let (phone, device) = pair(&db, true).await;
        let mut tx = db.pool.begin().await.unwrap();
        let s = db.snapshot(&mut tx).await.unwrap();
        let format = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        Self {
            db,
            phone,
            device,
            epoch: s.epoch,
            inbox: s.data.lists[0].id,
            format,
            _temp: temp,
        }
    }
    fn attempt(&self, after: i64, action: &str, body: Value) -> Value {
        json!({"epoch":self.epoch,"protocol":PROTOCOL,"format":self.format,"operation_id":Uuid::new_v4(),
            "after":after,"action":action,"body":body})
    }
    fn batch(&self, after: i64, name: &str, arguments: Value) -> Value {
        self.attempt(
            after,
            "batch",
            json!({"steps":[{"name":name,"arguments":arguments}]}),
        )
    }
    fn task(&self, after: i64, id: Uuid) -> Value {
        self.batch(
            after,
            "create_task",
            json!({"id":id, "list_id":self.inbox, "title":"From phone"}),
        )
    }
    async fn push(&self, req: &Value) -> Result<Value> {
        sync(&self.db, &self.phone, req.clone(), false).await
    }
    async fn settle(&self, req: &Value) -> Result<Value> {
        sync(&self.db, &self.phone, req.clone(), true).await
    }
    async fn snapshot(&self) -> Snapshot {
        self.db
            .snapshot(&mut self.db.pool.acquire().await.unwrap())
            .await
            .unwrap()
    }
    async fn alarm_seq(&self) -> i64 {
        sqlx::query_scalar("SELECT seq FROM alarm_clock")
            .fetch_one(&self.db.pool)
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn lost_reply_replays_the_original_receipt_before_checking_the_head() {
    let p = Plan::new().await;
    let (desktop, _) = pair(&p.db, false).await;
    let task = Uuid::new_v4();
    let mut request = p.task(1, task);
    let ack = p.push(&request).await.unwrap();
    assert_eq!(ack, json!({"seq":2,"undoable":true}));
    operations::edit(&p.db, &desktop, "batch", json!({"operation_id":Uuid::new_v4(),"steps":[
        {"name":"update_task","arguments":{"id":task,"expected_revision":2,"title":"Updated on desktop"}}
    ]})).await.unwrap();
    assert_eq!(p.push(&request).await.unwrap(), ack);
    assert_eq!(p.settle(&request).await.unwrap(), ack);
    request["after"] = json!(3);
    assert_eq!(
        p.push(&request).await.unwrap_err().code,
        "operation_mismatch"
    );
    assert_eq!(
        p.settle(&request).await.unwrap_err().code,
        "operation_mismatch"
    );
    let stale = p.task(2, Uuid::new_v4());
    assert_eq!(p.push(&stale).await.unwrap_err().code, "stale_head");
    assert_eq!(p.settle(&stale).await.unwrap_err().code, "stale_head");
    let undo = p.attempt(3, "undo", json!({"undo_id":request["operation_id"]}));
    assert_eq!(p.push(&undo).await.unwrap_err().code, "conflict");
    let s = p.snapshot().await;
    assert_eq!(s.seq, 3);
    assert_eq!(s.data.items.len(), 1);
    assert_eq!(s.data.items[0].title, "Updated on desktop");
}

#[tokio::test]
async fn settle_fences_delayed_attempts_and_serializes_with_a_concurrent_push() {
    let p = Plan::new().await;
    let mut old = p.task(1, Uuid::new_v4());
    old["protocol"] = json!(0);
    old["legacy_field"] = json!(true);
    assert_eq!(p.settle(&old).await.unwrap_err().code, "cancelled");
    assert_eq!(p.push(&old).await.unwrap_err().code, "cancelled");
    let request = p.task(1, Uuid::new_v4());
    assert_eq!(p.settle(&request).await.unwrap_err().code, "cancelled");
    assert_eq!(p.push(&request).await.unwrap_err().code, "cancelled");
    assert_eq!(p.snapshot().await.seq, 1);
    let race = p.task(1, Uuid::new_v4());
    let (push, settle) = tokio::join!(p.push(&race), p.settle(&race));
    assert_eq!(push, settle);
    assert_eq!(push, p.push(&race).await);
    let s = p.snapshot().await;
    match push {
        Ok(ack) => {
            assert_eq!(ack["seq"], 2);
            assert_eq!(s.data.items.len(), 1);
        }
        Err(e) => {
            assert_eq!(e.code, "cancelled");
            assert!(s.data.items.is_empty());
        }
    }
}

#[tokio::test]
async fn authentication_and_binding_are_checked_even_after_a_success() {
    let p = Plan::new().await;
    let (desktop, _) = pair(&p.db, false).await;
    let minted = auth::administer(&p.db, &p.phone, "agents", json!({"name":"Test agent"}))
        .await
        .unwrap();
    let agent = bearer(&minted);
    auth::administer(
        &p.db,
        &p.phone,
        "grants",
        json!({"id":minted["id"],"preset":"write"}),
    )
    .await
    .unwrap();
    assert_eq!(
        auth::administer(&p.db, &agent, "codes", json!({}))
            .await
            .unwrap_err()
            .code,
        "forbidden"
    );
    let req = p.task(1, Uuid::new_v4());
    for key in [&desktop, &agent] {
        for settle in [false, true] {
            assert_eq!(
                sync(&p.db, key, req.clone(), settle)
                    .await
                    .unwrap_err()
                    .code,
                "forbidden"
            );
        }
    }
    for (field, value, code) in [
        ("format", p.format + 1, "wrong_format"),
        ("protocol", PROTOCOL - 1, "wrong_format"),
        ("protocol", PROTOCOL + 1, "wrong_format"),
        ("after", 2, "rollback"),
    ] {
        let mut bad = p.task(1, Uuid::new_v4());
        bad[field] = json!(value);
        assert_eq!(p.push(&bad).await.unwrap_err().code, code);
        let rejection = p.settle(&bad).await.unwrap_err();
        assert_eq!(rejection.code, code);
        if field == "protocol" {
            assert!(
                rejection
                    .message
                    .contains(if value < PROTOCOL { "phone" } else { "server" })
            );
        }
        if code == "wrong_format" {
            assert_eq!(rejection.details, Some(json!({"settled": true})));
        }
    }
    p.push(&req).await.unwrap();
    let mut wrong = req.clone();
    wrong["epoch"] = json!(Uuid::new_v4());
    assert_eq!(p.settle(&wrong).await.unwrap_err().code, "wrong_epoch");
    auth::administer(&p.db, &p.phone, "revoke", json!({"id":minted["id"]}))
        .await
        .unwrap();
    auth::administer(&p.db, &desktop, "revoke", json!({"id":p.device}))
        .await
        .unwrap();
    assert_eq!(p.push(&req).await.unwrap_err().code, "unauthorized");
    assert_eq!(p.settle(&req).await.unwrap_err().code, "unauthorized");
}

#[tokio::test]
async fn preferences_guard_their_own_value_and_do_not_block_unrelated_planning() {
    let p = Plan::new().await;
    let (desktop, _) = pair(&p.db, false).await;
    operations::edit(
        &p.db,
        &desktop,
        "preference",
        json!({"operation_id":Uuid::new_v4(),"key":"themes","previous":null,"value":[]}),
    )
    .await
    .unwrap();
    let review = p.attempt(
        1,
        "import",
        json!({"lists":[],"tags":[],"views":[],"items":[],"settings":{"themes":[]}}),
    );
    assert_eq!(p.push(&review).await.unwrap_err().code, "stale_head");
    let req = p.task(1, Uuid::new_v4());
    assert_eq!(p.push(&req).await.unwrap()["seq"], 3);
    let pref = |before: Value, after: Value| {
        p.attempt(
            1,
            "preference",
            json!({"key":"compact","previous":before,"value":after}),
        )
    };
    let cancelled = pref(json!(false), json!(true));
    assert_eq!(p.push(&cancelled).await.unwrap_err().code, "conflict");
    let ok = pref(Value::Null, json!(false));
    assert_eq!(p.push(&ok).await.unwrap()["seq"], 4);
    // It would succeed against the new value without a durable rejection.
    assert_eq!(p.push(&cancelled).await.unwrap_err().code, "conflict");
    let noop = pref(json!(false), json!(false));
    assert_eq!(
        p.push(&noop).await.unwrap(),
        json!({"seq":4,"undoable":false})
    );
    assert_eq!(
        p.push(&pref(json!(false), json!(true))).await.unwrap()["seq"],
        5
    );
    assert_eq!(p.settle(&noop).await.unwrap()["seq"], 4);
    assert_eq!(p.alarm_seq().await, 1);
}

#[tokio::test]
async fn warnings_replay_and_a_storage_failure_rolls_back_the_entire_attempt() {
    let p = Plan::new().await;
    let mut req = p.task(1, Uuid::new_v4());
    let args = &mut req["body"]["steps"][0]["arguments"];
    args["due"] = json!("2099-03-01");
    args["session"] = json!({"day":"2099-03-02","start":"10:00"});
    let warning = p.push(&req).await.unwrap_err();
    assert_eq!(warning.code, "deadline_warning");
    assert_eq!(p.settle(&req).await.unwrap_err(), warning);
    let details = warning.details.unwrap();
    assert_eq!(details["step"], 0);
    req["operation_id"] = json!(Uuid::new_v4());
    req["body"]["steps"][0]["arguments"]["confirm_past_due"] = details["confirm_past_due"].clone();
    sqlx::query("CREATE TRIGGER fail_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'simulated I/O error'); END")
        .execute(&p.db.pool).await.unwrap();
    let failure = p.push(&req).await.unwrap_err();
    assert!(failure.retryable);
    assert_eq!(p.snapshot().await.seq, 1);
    assert_eq!(p.alarm_seq().await, 1);
    sqlx::query("DROP TRIGGER fail_receipt")
        .execute(&p.db.pool)
        .await
        .unwrap();
    assert_eq!(p.push(&req).await.unwrap()["seq"], 2);
    assert_eq!(p.snapshot().await.data.items.len(), 1);
}

#[tokio::test]
async fn import_preserves_series_exceptions_order_and_alerts_but_restamps_revisions() {
    let p = Plan::new().await;
    let list = Uuid::new_v4();
    let tag = Uuid::new_v4();
    let task = Uuid::new_v4();
    let series = Uuid::new_v4();
    let at = "2099-01-31T09:00:00Z"
        .parse::<chrono::DateTime<chrono::Utc>>()
        .unwrap()
        .timestamp_millis();
    let reminder = format!("{task}:{series}:2099-01-31:{at}");
    let additions = json!({
        "lists":[{"id":list,"name":"Personal","revision":500,"order":-8192}],
        "tags":[{"id":tag,"name":"Bills","revision":600}],
        "views":[{"id":Uuid::new_v4(),"revision":44,"name":"Payments","lists":[list],"exclude_lists":[],
            "tags_all":[tag],"tags_any":[],"tags_none":[],"focus_on_open":"keep"}],
        "items":[{"id":task,"list":list,"title":"Monthly review","revision":99,"order":-4096,"tags":[tag],
            "plans":[
                {"id":series,"day":"2099-01-31","start":540,"minutes":25,"repeat":"monthly",
                    "month_anchor":31,"skip":["2099-02-28"],"revision":111},
                {"id":Uuid::new_v4(),"day":"2099-02-27","start":690,"minutes":35,"finished":true},
                {"id":Uuid::new_v4(),"day":"2099-02-28","start":null,"minutes":0,"order":-1024}
            ],"checklist":[
                {"id":Uuid::new_v4(),"title":"Send","revision":70,"order":2048},
                {"id":Uuid::new_v4(),"title":"Collect","revision":71,"order":1024,"done":true}
            ]}],
        "settings":{"addToTop":true,"reminder_overrides":{(reminder.clone()):{"at":at+60000,"revision":234}}}
    });
    let mut bad = additions.clone();
    bad["items"][0]["plans"][0]["skip"] = json!(["2099-02-01"]);
    assert_eq!(
        p.push(&p.attempt(1, "import", bad)).await.unwrap_err().code,
        "invalid_input"
    );
    let mut private = additions.clone();
    private["settings"][format!("device/{}/compact", Uuid::new_v4())] = json!(true);
    assert_eq!(
        p.push(&p.attempt(1, "import", private))
            .await
            .unwrap_err()
            .code,
        "invalid_input"
    );
    let mut orphan = additions.clone();
    orphan["settings"]["reminder_overrides"] =
        json!({(format!("{reminder}-expired")):{"at":null,"revision":4}});
    assert!(p.push(&p.attempt(1, "import", orphan)).await.is_err());
    let mut repeated = additions.clone();
    repeated["items"][0]["checklist"][1]["id"] = repeated["items"][0]["checklist"][0]["id"].clone();
    assert!(p.push(&p.attempt(1, "import", repeated)).await.is_err());
    assert_eq!(p.snapshot().await.seq, 1);
    let req = p.attempt(1, "import", additions.clone());
    let ack = p.push(&req).await.unwrap();
    assert_eq!(ack, json!({"seq":2,"undoable":false}));
    assert_eq!(p.settle(&req).await.unwrap(), ack);
    let s = p.snapshot().await;
    assert_eq!(s.data.lists[0].id, list);
    assert_eq!(s.data.lists[0].revision, 2);
    assert_eq!(s.data.tags[0].revision, 2);
    assert_eq!(s.data.views[0].revision, 2);
    let item = &s.data.items[0];
    assert_eq!(item.revision, 2);
    assert_eq!(item.order, -4096);
    assert!(item.plans.iter().all(|plan| plan.revision == 2));
    assert_eq!(item.plans[0].month_anchor, Some(31));
    assert!(!planner::time::occurs(
        &item.plans[0],
        "2099-02-28".parse().unwrap()
    ));
    assert!(planner::time::occurs(
        &item.plans[0],
        "2099-03-31".parse().unwrap()
    ));
    assert!(item.plans[1].finished);
    assert_eq!(item.plans[2].order, -1024);
    let steps: Vec<_> = item
        .checklist
        .iter()
        .map(|s| (s.title.as_str(), s.done, s.revision))
        .collect();
    assert_eq!(steps, [("Collect", true, 2), ("Send", false, 2)]);
    assert_eq!(
        s.data.settings[&format!("device/{}/addToTop", p.device)],
        true
    );
    let alert = planner::time::alarm(&s.data, &reminder).unwrap();
    assert_eq!(alert.at, at + 60000);
    assert_eq!(alert.revision, 2);
    let collision = p.attempt(2, "import", additions);
    assert!(p.push(&collision).await.is_err());
    let overwrite = p.attempt(
        2,
        "import",
        json!({"lists":[],"items":[],"tags":[],"views":[],
        "settings":{"reminder_overrides":{(reminder.clone()):{"at":null,"revision":1}}}}),
    );
    assert_eq!(p.push(&overwrite).await.unwrap_err().code, "invalid_input");
    assert_eq!(p.snapshot().await.seq, 2);
}

#[tokio::test]
async fn an_import_from_a_phone_running_ahead_is_captured_no_later_than_now() {
    let mut p = Plan::new().await;
    // A restored plan can already hold a later time. An import leaves it alone.
    p.push(&p.task(1, Uuid::new_v4())).await.unwrap();
    sqlx::query("UPDATE items SET body=json_set(body,'$.created_at','2098-03-01T08:00:00Z')")
        .execute(&p.db.pool)
        .await
        .unwrap();
    p.db = Database::open(&p._temp.path().join("local.sqlite"), chrono_tz::UTC)
        .await
        .unwrap();
    let existing = p.snapshot().await.data.items[0].clone();
    let time = |s: &str| s.parse::<DateTime<Utc>>().unwrap();
    assert_eq!(existing.created_at, Some(time("2098-03-01T08:00:00Z")));

    let past = "2020-01-12T01:01:00.123456789Z";
    let future = "2099-05-01T23:09:44Z";
    let item = |title: &str| json!({"id":Uuid::new_v4(),"list":p.inbox,"title":title});
    let mut items = json!([
        item("Past"),
        item("Future"),
        item("Unknown"),
        item("Left out")
    ]);
    items[0]["created_at"] = json!(past);
    items[1]["created_at"] = json!(future);
    items[2]["created_at"] = Value::Null;
    let additions = json!({"lists":[],"tags":[],"views":[],"settings":{},"items":items});
    let captured = |s: &Data| -> Vec<_> {
        let rows = items.as_array().unwrap().iter();
        rows.map(|row| {
            let found = s.items.iter().find(|i| json!(i.id) == row["id"]);
            found.unwrap().created_at
        })
        .collect()
    };

    let req = p.attempt(2, "import", additions);
    let sent = Utc::now().trunc_subsecs(3);
    let ack = p.push(&req).await.unwrap();
    let received = Utc::now();
    assert_eq!(ack, json!({"seq":3,"undoable":false}));
    let saved = p.snapshot().await.data;
    let times = captured(&saved);
    let capped = times[1].unwrap();
    assert!(sent <= capped && capped <= received, "{capped}");
    assert_eq!(times, [Some(time(past)), Some(capped), None, None]);
    let kept = saved.items.iter().find(|i| i.id == existing.id);
    assert_eq!(kept, Some(&existing));

    // A retry repeats the request as it was sent and changes nothing.
    assert_eq!(p.push(&req).await.unwrap(), ack);
    assert_eq!(p.settle(&req).await.unwrap(), ack);
    let retried = p.snapshot().await;
    assert_eq!(retried.seq, 3);
    assert_eq!(retried.data, saved);
}

#[tokio::test]
async fn deleted_id_rejection_rolls_back_records_written_earlier_in_the_import() {
    let p = Plan::new().await;
    let task = Uuid::new_v4();
    p.push(&p.task(1, task)).await.unwrap();
    let delete = p.batch(2, "delete_task", json!({"id":task,"expected_revision":2}));
    p.push(&delete).await.unwrap();
    let list = Uuid::new_v4();
    let req = p.attempt(3,"import",json!({"lists":[{"id":list,"name":"New list"}],
        "items":[{"id":task,"list":list,"title":"Resurrected"}],"tags":[],"views":[],"settings":{}}));
    assert_eq!(p.push(&req).await.unwrap_err().code, "conflict");
    assert_eq!(p.settle(&req).await.unwrap_err().code, "conflict");
    let rows: (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT meta.seq, (SELECT count(*) FROM lists), (SELECT count(*) FROM changes),
        (SELECT count(*) FROM change_records WHERE seq>3) FROM meta",
    )
    .fetch_one(&p.db.pool)
    .await
    .unwrap();
    assert_eq!(rows, (3, 1, 2, 0));
    let undo = p.attempt(3, "undo", json!({"undo_id":delete["operation_id"]}));
    assert_eq!(p.push(&undo).await.unwrap()["seq"], 4);
    assert_eq!(p.snapshot().await.data.items[0].id, task);
}

#[tokio::test]
async fn stale_undo_after_validation_failure_does_not_consume_the_receipt() {
    let p = Plan::new().await;
    let (desktop, _) = pair(&p.db, false).await;
    let list = Uuid::new_v4();
    let task = Uuid::new_v4();
    let create = p.batch(1, "create_list", json!({"id":list,"name":"Work"}));
    p.push(&create).await.unwrap();
    operations::edit(
        &p.db,
        &desktop,
        "batch",
        json!({"operation_id":Uuid::new_v4(),
        "steps":[{"name":"create_task","arguments":{"id":task,"list_id":list,"title":"Meeting"}}]}),
    )
    .await
    .unwrap();
    // The list itself is unchanged. The dangling reference is detected after
    // applying the inverse and marking the receipt used inside the savepoint.
    let undo = |after| p.attempt(after, "undo", json!({"undo_id":create["operation_id"]}));
    let first = undo(3);
    assert_eq!(p.push(&first).await.unwrap_err().code, "conflict");
    operations::edit(
        &p.db,
        &desktop,
        "batch",
        json!({"operation_id":Uuid::new_v4(),
        "steps":[{"name":"delete_task","arguments":{"id":task,"expected_revision":3}}]}),
    )
    .await
    .unwrap();
    assert_eq!(p.push(&first).await.unwrap_err().code, "conflict");
    assert_eq!(p.push(&undo(4)).await.unwrap()["seq"], 5);
    assert_eq!(p.snapshot().await.data.lists.len(), 1);
}

#[tokio::test]
async fn an_expired_routine_rejects_a_new_snooze_but_keeps_an_offline_choice() {
    let p = Plan::new().await;
    let (desktop, _) = pair(&p.db, false).await;
    let task = Uuid::new_v4();
    let plan = Uuid::new_v4();
    let yesterday = Utc::now().date_naive().pred_opt().unwrap();
    p.push(&p.task(1, task)).await.unwrap();
    p.push(&p.batch(
        2,
        "add_to_day_list",
        json!({
            "id":plan,"task_id":task,"day":yesterday,"repeat":"daily"
        }),
    ))
    .await
    .unwrap();
    p.push(&p.batch(3,"set_reminder",json!({
        "id":plan,"expected_revision":3,"source":"plan","occurrence":yesterday,"scope":"all","clock":"08:00"
    }))).await.unwrap();
    let at = yesterday.and_hms_opt(8, 0, 0).unwrap().and_utc();
    let alert = planner::time::alarms(&p.snapshot().await.data, at, at).remove(0);
    let until = (Utc::now() + chrono::Duration::hours(2)).timestamp_millis();
    let mut args = json!({"id":alert.id,"expected_revision":alert.revision,"until":until});
    let waiting = p.attempt(4, "snooze_reminder", args.clone());
    args["operation_id"] = json!(Uuid::new_v4());
    let error = operations::run(&p.db, &desktop, "snooze_reminder", args)
        .await
        .unwrap_err();
    assert_eq!(error.code, "stale_alert");
    p.push(&waiting).await.unwrap();
    let carried = planner::time::alarm(&p.snapshot().await.data, &alert.id).unwrap();
    assert_eq!(carried.at, until);
    operations::run(&p.db,&desktop,"snooze_reminder",json!({
        "operation_id":Uuid::new_v4(),"id":alert.id,"expected_revision":carried.revision,"until": until+60000
    })).await.unwrap();
}

#[tokio::test]
async fn a_date_only_reorder_and_undo_leave_the_alarm_cache_and_snooze_intact() {
    let p = Plan::new().await;
    let (first, second, plan, neighbor) = (
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
    );
    let start = "2099-01-30";
    let date = "2099-01-31";
    p.push(&p.task(1, first)).await.unwrap();
    p.push(&p.task(2, second)).await.unwrap();
    for (seq, task_id, id) in [(3, first, plan), (4, second, neighbor)] {
        p.push(&p.batch(
            seq,
            "add_to_day_list",
            json!({
                "task_id":task_id,"id":id,"day":start,"repeat":"daily"
            }),
        ))
        .await
        .unwrap();
    }
    p.push(&p.batch(5, "set_reminder", json!({
        "source":"plan","id":plan,"expected_revision":4,"scope":"all","occurrence":date,"clock":"09:00"
    }))).await.unwrap();
    let from = "2099-01-31T09:00:00Z".parse().unwrap();
    let a = planner::time::alarms(&p.snapshot().await.data, from, from).remove(0);
    p.push(&p.attempt(
        6,
        "snooze_reminder",
        json!({
            "id":a.id,"expected_revision":6,"until":a.at+60000
        }),
    ))
    .await
    .unwrap();
    let drag = p.batch(
        7,
        "reorder_day_entry",
        json!({
            "id":plan,"expected_revision":6,"occurrence":date,"after":neighbor
        }),
    );
    let undo = p.attempt(8, "undo", json!({"undo_id":drag["operation_id"]}));
    let snoozed = p.snapshot().await.data.settings["reminder_overrides"].clone();
    for (step, moved) in [(&drag, true), (&undo, false)] {
        p.push(step).await.unwrap();
        let s = p.snapshot().await;
        assert_eq!(p.alarm_seq().await, 7);
        assert_eq!(s.data.settings["reminder_overrides"], snoozed);
        let row = s
            .data
            .items
            .iter()
            .flat_map(|i| &i.plans)
            .find(|x| x.id == plan)
            .unwrap();
        assert_eq!(row.day_orders.contains_key(&date.parse().unwrap()), moved);
    }
}

#[tokio::test]
async fn cached_alarms_survive_presentation_edits_and_track_pruning_and_undo() {
    let p = Plan::new().await;
    let id = Uuid::new_v4();
    let mut create = p.task(1, id);
    create["body"]["steps"][0]["arguments"]["session"] =
        json!({"day":"2099-01-31","start":"09:00"});
    p.push(&create).await.unwrap();
    let s = p.snapshot().await;
    let from = "2099-01-31T09:00:00Z".parse().unwrap();
    let alert = planner::time::alarms(&s.data, from, from).remove(0);
    assert_eq!(p.alarm_seq().await, 2);
    p.push(&p.batch(
        2,
        "set_starred",
        json!({"id":id,"expected_revision":2,"starred":true}),
    ))
    .await
    .unwrap();
    p.push(&p.batch(
        3,
        "update_task",
        json!({"id":id,"expected_revision":3,"notes":"Bring tea"}),
    ))
    .await
    .unwrap();
    assert_eq!(p.alarm_seq().await, 2);
    let snooze = p.attempt(
        4,
        "snooze_reminder",
        json!({"id":alert.id,"expected_revision":4,"until":alert.at+60000}),
    );
    assert_eq!(
        p.push(&snooze).await.unwrap(),
        json!({"seq":5,"undoable":false})
    );
    assert_eq!(p.alarm_seq().await, 5);
    let dismiss = p.attempt(
        5,
        "dismiss_reminder",
        json!({"id":alert.id,"expected_revision":5}),
    );
    assert_eq!(p.push(&dismiss).await.unwrap()["seq"], 6);
    assert_eq!(p.alarm_seq().await, 6);
    let delete = p.batch(6, "delete_task", json!({"id":id,"expected_revision":4}));
    p.push(&delete).await.unwrap();
    assert_eq!(p.alarm_seq().await, 7);
    assert!(
        !p.snapshot()
            .await
            .data
            .settings
            .contains_key("reminder_overrides")
    );
    let undo = p.attempt(7, "undo", json!({"undo_id":delete["operation_id"]}));
    p.push(&undo).await.unwrap();
    assert_eq!(p.alarm_seq().await, 8);
    let restored = p.snapshot().await;
    assert_eq!(
        restored.data.settings["reminder_overrides"][&alert.id],
        json!({"revision":6,"at":null,"dismissed_snooze":alert.at+60000})
    );
    assert!(planner::time::alarms(&restored.data, from, from).is_empty());
}

#[tokio::test]
async fn planning_cursor_ignores_other_devices_but_catches_a_changed_and_reset_zone() {
    let p = Plan::new().await;
    let (desktop, desktop_id) = pair(&p.db, false).await;
    let import = p.attempt(
        1,
        "import",
        json!({"lists":[],"tags":[],"views":[],"items":[],
        "settings":{"addToTop":true}}),
    );
    operations::edit(
        &p.db,
        &desktop,
        "preference",
        json!({"operation_id":Uuid::new_v4(),
        "key":"addToTop","previous":null,"value":false}),
    )
    .await
    .unwrap();
    assert_eq!(p.push(&import).await.unwrap()["seq"], 3);
    let s = p.snapshot().await;
    assert_eq!(
        s.data.settings[&format!("device/{desktop_id}/addToTop")],
        false
    );
    assert_eq!(
        s.data.settings[&format!("device/{}/addToTop", p.device)],
        true
    );
    let task = p.task(1, Uuid::new_v4());
    assert_eq!(p.push(&task).await.unwrap()["seq"], 4);
    let id = Uuid::new_v4();
    let delayed = p.task(4, id);
    for (old, new) in [("UTC", "America/New_York"), ("America/New_York", "UTC")] {
        operations::edit(
            &p.db,
            &desktop,
            "preference",
            json!({"operation_id":Uuid::new_v4(),
            "key":"zone","previous":old,"value":new}),
        )
        .await
        .unwrap();
    }
    assert_eq!(p.alarm_seq().await, 6);
    assert_eq!(p.push(&delayed).await.unwrap_err().code, "stale_head");
    let fresh = p.task(6, id);
    assert_eq!(p.push(&fresh).await.unwrap()["seq"], 7);
    assert_eq!(p.push(&delayed).await.unwrap_err().code, "stale_head");
    assert_eq!(p.snapshot().await.data.items.len(), 2);
}

#[tokio::test]
async fn a_rollback_attempt_stays_fenced_after_catch_up_and_restore_revokes_even_replays() {
    let p = Plan::new().await;
    let delayed = p.task(2, Uuid::new_v4());
    assert_eq!(p.push(&delayed).await.unwrap_err().code, "rollback");
    let req = p.task(1, Uuid::new_v4());
    p.push(&req).await.unwrap();
    assert_eq!(p.push(&delayed).await.unwrap_err().code, "rollback");
    p.db.restored().await.unwrap();
    let (new_phone, _) = pair(&p.db, true).await;
    for settle in [false, true] {
        assert_eq!(
            sync(&p.db, &p.phone, req.clone(), settle)
                .await
                .unwrap_err()
                .code,
            "unauthorized"
        );
        assert_eq!(
            sync(&p.db, &new_phone, req.clone(), settle)
                .await
                .unwrap_err()
                .code,
            "wrong_epoch"
        );
    }
    let s = p.snapshot().await;
    assert_ne!(s.epoch, p.epoch);
    assert_eq!(s.seq, 2);
    assert_eq!(s.data.items.len(), 1);
}

#[tokio::test]
async fn creating_and_removing_plain_tasks_keeps_the_alarm_clock_until_a_reminder_changes() {
    let p = Plan::new().await;
    let id = Uuid::new_v4();
    p.push(&p.task(1, id)).await.unwrap();
    assert_eq!(p.alarm_seq().await, 1);
    let delete = p.batch(2, "delete_task", json!({"id":id,"expected_revision":2}));
    p.push(&delete).await.unwrap();
    assert_eq!(p.alarm_seq().await, 1);
    let undo = p.attempt(3, "undo", json!({"undo_id":delete["operation_id"]}));
    p.push(&undo).await.unwrap();
    assert_eq!(p.alarm_seq().await, 1);

    // Swapping a task for one with only a due reminder changes the schedule
    // without changing either the number of items or the number of plans.
    let replacement = Uuid::new_v4();
    let swap = p.attempt(4,"batch",json!({"steps":[
        {"name":"delete_task","arguments":{"id":id,"expected_revision":4}},
        {"name":"create_task","arguments":{"id":replacement,"list_id":p.inbox,"title":"Due","due":"2099-03-04"}},
        {"name":"set_reminder","arguments":{"id":replacement,"expected_revision":0,"source":"deadline","when_due":"on_date"}}
    ]}));
    p.push(&swap).await.unwrap();
    assert_eq!(p.alarm_seq().await, 5);
    p.push(&p.attempt(5, "undo", json!({"undo_id":swap["operation_id"]})))
        .await
        .unwrap();
    assert_eq!(p.alarm_seq().await, 6);
}

#[tokio::test]
async fn checklist_attempts_replay_undo_and_leave_the_alarm_clock_alone() {
    let p = Plan::new().await;
    let (desktop, _) = pair(&p.db, false).await;
    let (task, first, second) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let mut create = p.task(1, task);
    create["body"]["steps"][0]["arguments"]["checklist"] =
        json!([{"id":first,"title":"Pack"},{"id":second,"title":"Leave"}]);
    // A row made earlier in the same attempt has revision zero until commit.
    create["body"]["steps"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"complete_step","arguments":{"id":first,"expected_revision":0}}));
    let ack = p.push(&create).await.unwrap();
    assert_eq!(p.push(&create).await.unwrap(), ack);
    let steps = async || {
        p.snapshot().await.data.items[0]
            .checklist
            .iter()
            .map(|s| (s.id, s.title.clone(), s.done, s.revision))
            .collect::<Vec<_>>()
    };
    let original = [
        (first, "Pack".to_owned(), true, 2),
        (second, "Leave".to_owned(), false, 2),
    ];
    assert_eq!(steps().await, original);

    let edit = p.attempt(
        2,
        "batch",
        json!({"steps":[
            {"name":"delete_step","arguments":{"id":first,"expected_revision":2}},
            {"name":"rename_step","arguments":{"id":second,"expected_revision":2,"title":"Go"}}
        ]}),
    );
    p.push(&edit).await.unwrap();
    assert_eq!(steps().await, [(second, "Go".to_owned(), false, 3)]);
    p.push(&p.attempt(3, "undo", json!({"undo_id":edit["operation_id"]})))
        .await
        .unwrap();
    assert_eq!(
        steps().await,
        [
            (first, "Pack".to_owned(), true, 4),
            (second, "Leave".to_owned(), false, 4)
        ]
    );
    assert_eq!(p.alarm_seq().await, 1);

    // Undo belongs to the whole task, so a later step edit elsewhere blocks it.
    let check = p.batch(
        4,
        "complete_step",
        json!({"id":second,"expected_revision":4}),
    );
    p.push(&check).await.unwrap();
    operations::edit(
        &p.db,
        &desktop,
        "batch",
        json!({"operation_id":Uuid::new_v4(),
        "steps":[{"name":"reopen_step","arguments":{"id":first,"expected_revision":4}}]}),
    )
    .await
    .unwrap();
    let undo = p.attempt(6, "undo", json!({"undo_id":check["operation_id"]}));
    assert_eq!(p.push(&undo).await.unwrap_err().code, "conflict");
    assert!(steps().await[1].2);
}

#[tokio::test]
async fn a_removed_step_retires_its_identity_except_for_undo() {
    let p = Plan::new().await;
    let (task, other, step) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let checklist = json!([{"id":step,"title":"Pack"}]);
    let mut create = p.task(1, task);
    create["body"]["steps"][0]["arguments"]["checklist"] = checklist.clone();
    p.push(&create).await.unwrap();
    p.push(&p.task(2, other)).await.unwrap();

    let reuse = async |after: i64| {
        let mut nested = p.task(after, Uuid::new_v4());
        nested["body"]["steps"][0]["arguments"]["checklist"] = checklist.clone();
        let import = json!({"lists":[],"tags":[],"views":[],"settings":{},"items":[
            {"id":Uuid::new_v4(),"list":p.inbox,"title":"Imported","checklist":checklist}
        ]});
        for request in [
            p.batch(
                after,
                "create_step",
                json!({"id":step,"task_id":other,"title":"Again"}),
            ),
            nested,
            p.attempt(after, "import", import),
        ] {
            assert_eq!(p.push(&request).await.unwrap_err().code, "conflict");
        }
        assert_eq!(p.snapshot().await.seq, after);
    };
    let remove = p.batch(3, "delete_step", json!({"id":step,"expected_revision":2}));
    p.push(&remove).await.unwrap();
    reuse(4).await;
    p.push(&p.attempt(4, "undo", json!({"undo_id":remove["operation_id"]})))
        .await
        .unwrap();
    let restored = p.snapshot().await;
    let item = restored.data.items.iter().find(|i| i.id == task).unwrap();
    assert_eq!(
        (item.checklist[0].id, item.checklist[0].revision),
        (step, 5)
    );

    // Removing the task retires its steps too.
    let remove = p.batch(5, "delete_task", json!({"id":task,"expected_revision":5}));
    p.push(&remove).await.unwrap();
    reuse(6).await;
    p.push(&p.attempt(6, "undo", json!({"undo_id":remove["operation_id"]})))
        .await
        .unwrap();

    // Undoing a creation retires the step as well.
    let added = Uuid::new_v4();
    let create = p.batch(
        7,
        "create_step",
        json!({"id":added,"task_id":other,"title":"New"}),
    );
    p.push(&create).await.unwrap();
    p.push(&p.attempt(8, "undo", json!({"undo_id":create["operation_id"]})))
        .await
        .unwrap();
    let again = p.batch(
        9,
        "create_step",
        json!({"id":added,"task_id":other,"title":"New"}),
    );
    assert_eq!(p.push(&again).await.unwrap_err().code, "conflict");
}
