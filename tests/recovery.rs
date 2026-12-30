use axum::http::{HeaderMap, header};
use planner::{
    auth::{self, Key},
    db::Database,
    operations,
};
use serde_json::json;
use sqlx::{Connection, SqliteConnection, sqlite::SqliteConnectOptions};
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

async fn old_database(path: &Path, version: i64) -> SqliteConnection {
    let mut old = SqliteConnection::connect_with(
        &SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true),
    )
    .await
    .unwrap();
    let mut migrations = sqlx::migrate!("./migrations");
    migrations
        .migrations
        .to_mut()
        .retain(|m| m.version <= version);
    migrations.run(&mut old).await.unwrap();
    old
}

#[tokio::test]
async fn upgrade_renames_only_explicit_display_grants_and_preserves_revocations() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("before.sqlite");
    let mut old = old_database(&path, 11).await;
    let custom = |tools: &[&str]| json!({"preset":"custom", "tools":tools});
    for (name, grants) in [
        ("guide", custom(&["show_view"])),
        ("mixed", custom(&["get_task", "show_view", "update_task"])),
        ("other", custom(&["list_views"])),
        ("read", json!({"preset":"read"})),
        ("write", json!({"preset":"write"})),
        ("revoked", custom(&["show_view"])),
    ] {
        sqlx::query(
            "INSERT INTO devices(id,name,kind,registered,token_hash,grants,revoked)
             VALUES(?,?,'agent','2026-01-01',?,?,?)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(name)
        .bind(auth::hash(&format!("agent_{name}")))
        .bind(grants.to_string())
        .bind((name == "revoked").then_some("2026-02-01"))
        .execute(&mut old)
        .await
        .unwrap();
    }
    old.close().await.unwrap();

    let db = Database::open(&path, chrono_tz::UTC).await.unwrap();
    let mut tx = db.pool.begin().await.unwrap();
    let key = |name: &str| {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::AUTHORIZATION,
            format!("Bearer agent_{name}").parse().unwrap(),
        );
        Key::parse(&headers).unwrap()
    };
    for (name, expected) in [
        ("guide", json!(["show_on_device"])),
        (
            "mixed",
            json!(["get_task", "show_on_device", "update_task"]),
        ),
        ("other", json!(["list_views"])),
    ] {
        let actor = key(name).verify(&mut tx).await.unwrap();
        assert_eq!(json!(actor.grants.unwrap()), expected);
    }
    for name in ["read", "write"] {
        let grants = key(name).verify(&mut tx).await.unwrap().grants.unwrap();
        assert!(!grants.contains("show_on_device"));
        assert!(grants.contains("get_task"));
        assert_eq!(grants.contains("update_task"), name == "write");
    }
    assert_eq!(
        key("revoked").verify(&mut tx).await.unwrap_err().code,
        "unauthorized"
    );
}

#[tokio::test]
async fn upgrade_preserves_fixed_sources_required_tags_and_pending_view_undo() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("before.sqlite");
    let mut old = old_database(&path, 1).await;
    let (home, tag, view, plain) = (
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
        Uuid::new_v4(),
    );
    sqlx::query("INSERT INTO meta VALUES(1,?,7)")
        .bind(Uuid::new_v4().to_string())
        .execute(&mut old)
        .await
        .unwrap();
    sqlx::query("INSERT INTO lists VALUES(?,?)")
        .bind(home.to_string())
        .bind(json!({"id":home,"revision":1,"name":"Inbox","order":1024}).to_string())
        .execute(&mut old)
        .await
        .unwrap();
    sqlx::query("INSERT INTO tags VALUES(?,?)")
        .bind(tag.to_string())
        .bind(json!({"id":tag,"revision":2,"name":"daily"}).to_string())
        .execute(&mut old)
        .await
        .unwrap();
    let tagged =
        json!({"id":view,"name":"Routine","lists":[home],"revision":7,"tag":tag,"focus":true});
    let all =
        json!({"id":plain,"name":"Backlog","lists":[home],"revision":6,"tag":null,"focus":false});
    for body in [&tagged, &all] {
        sqlx::query("INSERT INTO views(id,body) VALUES(?,?)")
            .bind(body["id"].as_str())
            .bind(body.to_string())
            .execute(&mut old)
            .await
            .unwrap();
        sqlx::query("INSERT INTO view_lists VALUES(?,?)")
            .bind(body["id"].as_str())
            .bind(home.to_string())
            .execute(&mut old)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO devices(id,name,kind,registered,token_hash,grants) VALUES('a','Browser','device','2027-01-13',x'00','[]')").execute(&mut old).await.unwrap();
    let undo = json!([[
        {"kind":"views","id":view,"revision":7,"value":tagged},
        {"kind":"views","id":plain,"revision":6,"value":all},
        {"kind":"items","id":Uuid::new_v4(),"revision":7,"value":null},
        {"kind":"views","id":Uuid::new_v4(),"revision":7,"value":null},
        {"kind":"items","id":Uuid::new_v4(),"revision":7,
         "value":{"due":"2026-02-28","monthly":true,"month_anchor":31}}
    ],{"keep":"intact"}]);
    sqlx::query("INSERT INTO receipts VALUES('a','op',x'00',x'00','{}',?,7)")
        .bind(undo.to_string())
        .execute(&mut old)
        .await
        .unwrap();
    sqlx::query("INSERT INTO settings VALUES ('device/a/folded','true'),('device/b/folded','false'),('device/a/compact','true')")
        .execute(&mut old)
        .await
        .unwrap();
    let layout =
        json!({"order":["notes","deadline","list","tags","timing","schedule"],"pinned":["notes"]});
    for key in ["shared", "device/a/desktop", "device/b/phone"] {
        sqlx::query("INSERT INTO settings VALUES (?,?)")
            .bind(key)
            .bind(layout.to_string())
            .execute(&mut old)
            .await
            .unwrap();
    }
    old.close().await.unwrap();

    let db = Database::open(&path, chrono_tz::UTC).await.unwrap();
    let mut tx = db.write().await.unwrap();
    let snapshot = db.snapshot(&mut tx).await.unwrap();
    planner::changes::validate(&snapshot.data).unwrap();
    let settings = &snapshot.data.settings;
    for key in ["shared", "device/a/desktop", "device/b/phone"] {
        assert_eq!(settings[key]["pinned"], layout["pinned"]);
        assert_eq!(
            settings[key]["order"],
            json!([
                "notes",
                "deadline",
                "list",
                "tags",
                "timing",
                "schedule",
                "url",
                "addToTop",
                "checklist"
            ])
        );
    }
    assert_eq!(settings["device/a/calendarPane"], "Schedule");
    assert_eq!(settings["device/b/calendarPane"], "Both");
    assert_eq!(settings["device/a/compact"], true);
    assert!(!settings.keys().any(|key| key.ends_with("/folded")));
    let v = snapshot.data.views.iter().find(|v| v.id == view).unwrap();
    assert_eq!(v.lists, [home]);
    assert_eq!(v.tags_all, [tag]);
    assert!(
        v.focus_on_open == planner::model::FocusOnOpen::On
            && v.tags_any.is_empty()
            && v.tags_none.is_empty()
            && v.exclude_lists.is_empty()
    );
    assert_eq!(v.revision, 7);
    let p = snapshot.data.views.iter().find(|v| v.id == plain).unwrap();
    assert!(p.tag_ids().next().is_none());
    assert_eq!(p.focus_on_open, planner::model::FocusOnOpen::Keep);
    let prior: String = sqlx::query_scalar("SELECT undo FROM receipts")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let migrated: serde_json::Value = serde_json::from_str(&prior).unwrap();
    // Undo decodes the stored record, so compare what it would restore.
    for (n, expected) in [v, p].into_iter().enumerate() {
        let restored: planner::model::View =
            serde_json::from_value(migrated[0][n]["value"].clone()).unwrap();
        assert_eq!(restored, *expected);
    }
    assert_eq!(migrated[0][2], undo[0][2]);
    assert_eq!(migrated[0][3], undo[0][3]);
    // The view and deadline upgrades must both see the same array of edits.
    assert_eq!(
        migrated[0][4]["value"]["due_repeat"],
        json!({"every":"monthly","day":31})
    );
    assert_eq!(migrated[1], undo[1]);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM view_tags WHERE view=? AND tag=?")
            .bind(view.to_string())
            .bind(tag.to_string())
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM view_lists")
            .fetch_one(&mut *tx)
            .await
            .unwrap(),
        2
    );
}

#[tokio::test]
async fn cancelled_writer_does_not_block_an_independent_pairing_connection() {
    use sqlx::{Connection, SqliteConnection};

    let dir = tempfile::tempdir().unwrap();
    let live = dir.path().join("live.db");
    let db = Database::open(&live, chrono_tz::UTC).await.unwrap();
    let mut other = SqliteConnection::connect_with(
        &sqlx::sqlite::SqliteConnectOptions::new()
            .filename(&live)
            .busy_timeout(std::time::Duration::ZERO),
    )
    .await
    .unwrap();

    // Model cancellation after SQLite accepts BEGIN IMMEDIATE but before
    // SQLx hands the caller a Transaction whose Drop would roll it back.
    let mut writer = db.pool.acquire().await.unwrap();
    let transaction = writer.begin_with("BEGIN IMMEDIATE").await.unwrap();
    std::mem::forget(transaction);
    assert!(writer.is_in_transaction());
    writer.return_to_pool().await;

    let mut tx = other.begin_with("BEGIN IMMEDIATE").await.unwrap();
    auth::issue(&mut tx).await.unwrap();
    tx.commit().await.unwrap();
    db.pool.close().await;
}

#[tokio::test]
async fn maintenance_commands_never_migrate_the_running_server_or_its_backup() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("old.sqlite");
    let copy = root.path().join("backup.sqlite");
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(&path)
        .create_if_missing(true);
    let pool = sqlx::SqlitePool::connect_with(options.clone())
        .await
        .unwrap();
    let mut old = sqlx::migrate!("./migrations");
    old.migrations.to_mut().retain(|m| m.version < 7);
    old.run(&pool).await.unwrap();
    sqlx::query("INSERT INTO meta VALUES(1,?,1)")
        .bind(Uuid::new_v4().to_string())
        .execute(&pool)
        .await
        .unwrap();
    cli(&path, "backup", &copy, true);
    let pair = Command::new(env!("CARGO_BIN_EXE_planner"))
        .arg("--database")
        .arg(&path)
        .arg("pair")
        .output()
        .unwrap();
    assert!(!pair.status.success());
    assert!(String::from_utf8_lossy(&pair.stderr).contains("running Planner version"));
    let backup = sqlx::SqlitePool::connect_with(options.filename(&copy))
        .await
        .unwrap();
    for db in [&pool, &backup] {
        let version: i64 = sqlx::query_scalar("SELECT MAX(version) FROM _sqlx_migrations")
            .fetch_one(db)
            .await
            .unwrap();
        assert_eq!(version, 6);
    }
}
