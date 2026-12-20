use axum::http::{HeaderMap, header};
use planner::{
    auth::{self, Key},
    db::Database,
    operations,
};
use serde_json::json;
use std::{path::Path, process::Command};
use uuid::Uuid;

fn cli(database: &Path, action: &str, path: &Path, expect_success: bool) {
    let result = Command::new(env!("CARGO_BIN_EXE_planner"))
        .arg("--database")
        .arg(database)
        .arg(action)
        .arg(path)
        .output()
        .unwrap();
    assert_eq!(
        result.status.success(),
        expect_success,
        "{action}: {}",
        String::from_utf8_lossy(&result.stderr)
    );
}

#[tokio::test]
async fn backup_preserves_plans_while_live_and_restore_starts_a_new_pairing_epoch() {
    let dir = tempfile::tempdir().unwrap();
    let live = dir.path().join("live.db");
    let copy = dir.path().join("backup/sunday.sqlite");
    let destination = dir.path().join("restored/live.sqlite");
    let db = Database::open(&live, chrono_tz::America::New_York)
        .await
        .unwrap();
    let mut tx = db.write().await.unwrap();
    let code = auth::issue(&mut tx).await.unwrap().code;
    tx.commit().await.unwrap();
    let (_, token) = auth::pair(
        &db,
        auth::Pair {
            code,
            name: "Tablet".into(),
            native: false,
        },
    )
    .await
    .unwrap();
    let mut headers = HeaderMap::new();
    headers.insert(
        header::COOKIE,
        format!("{}={}", auth::COOKIE, token.unwrap())
            .parse()
            .unwrap(),
    );
    let browser = Key::parse(&headers).unwrap();
    let minted = auth::administer(&db, &browser, "agents", json!({"name":"Assistant"}))
        .await
        .unwrap();
    headers.clear();
    headers.insert(
        header::AUTHORIZATION,
        format!("Bearer {}", minted["token"].as_str().unwrap())
            .parse()
            .unwrap(),
    );
    let agent = Key::parse(&headers).unwrap();
    auth::administer(&db, &browser, "codes", json!({}))
        .await
        .unwrap();

    let mut tx = db.pool.begin().await.unwrap();
    let snapshot = db.snapshot(&mut tx).await.unwrap();
    tx.commit().await.unwrap();
    let task = operations::run(
        &db,
        &browser,
        "create_task",
        json!({
            "operation_id":Uuid::new_v4(),"list_id":snapshot.data.lists[0].id,
            "title":"Prepare meeting","notes":"Check the release notes",
            "session":{"day":"2027-01-07","start":"13:45","minutes":45}
        }),
    )
    .await
    .unwrap();
    operations::run(
        &db,
        &browser,
        "add_to_day_list",
        json!({"operation_id":Uuid::new_v4(),"task_id":task["id"],"day":"2027-01-05"}),
    )
    .await
    .unwrap();
    let mut tx = db.pool.begin().await.unwrap();
    let before = db.snapshot(&mut tx).await.unwrap();
    tx.commit().await.unwrap();

    cli(&live, "backup", &copy, true);
    let bytes = std::fs::read(&copy).unwrap();
    cli(&live, "backup", &copy, false);
    assert_eq!(std::fs::read(&copy).unwrap(), bytes);
    operations::run(
        &db,
        &browser,
        "create_list",
        json!({"operation_id":Uuid::new_v4(),"name":"Added later"}),
    )
    .await
    .unwrap();
    cli(&destination, "restore", &copy, true);
    cli(&destination, "restore", &copy, false);
    assert_eq!(std::fs::read(&copy).unwrap(), bytes);

    let restored = Database::open(&destination, chrono_tz::UTC).await.unwrap();
    let mut tx = restored.pool.begin().await.unwrap();
    let after = restored.snapshot(&mut tx).await.unwrap();
    assert_ne!(before.epoch, after.epoch);
    assert_eq!(after.seq, before.seq);
    assert_eq!(after.data, before.data);
    assert_eq!(after.data.items[0].plans.len(), 2);
    assert_eq!(after.data.settings["zone"], "America/New_York");
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM codes")
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        0
    );
    for key in [&browser, &agent] {
        assert_eq!(key.verify(&mut tx).await.unwrap_err().code, "unauthorized");
        key.verify(&mut db.pool.acquire().await.unwrap())
            .await
            .unwrap();
    }
    tx.commit().await.unwrap();
    let notice = restored.changed.subscribe();
    restored.restored().await.unwrap();
    assert!(notice.has_changed().unwrap());
    restored.pool.close().await;
    db.pool.close().await;
}

#[tokio::test]
async fn wrong_or_incomplete_backup_never_publishes_a_database() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("copy");
    let target = dir.path().join("output");
    for content in [b"".as_slice(), b"plain text"] {
        std::fs::write(&source, content).unwrap();
        cli(&target, "restore", &source, false);
        assert!(!target.exists());
    }
    let incomplete = dir.path().join("incomplete");
    let db = Database::open(&incomplete, chrono_tz::UTC).await.unwrap();
    sqlx::query("DELETE FROM meta")
        .execute(&db.pool)
        .await
        .unwrap();
    db.pool.close().await;
    cli(&target, "restore", &incomplete, false);
    assert!(!target.exists());
}
