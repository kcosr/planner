//! An independent server or CLI command may open the database during export.
use planner::db::Database;
use std::fs;

#[tokio::test]
async fn cleanup_preserves_live_exports_and_removes_only_abandoned_snapshots() {
    let root = tempfile::tempdir().unwrap();
    let database = root.path().join("planner.sqlite");
    let stage = tempfile::Builder::new()
        .prefix(".planner-stage-")
        .rand_bytes(16)
        .tempdir_in(root.path())
        .unwrap();
    let active = fs::File::create_new(stage.path().join("active.lock")).unwrap();
    active.lock().unwrap();
    let copy = stage.path().join("snapshot.sqlite");
    let journal = stage.path().join("snapshot.sqlite-journal");
    fs::write(&copy, b"partial").unwrap();
    fs::write(&journal, b"journal").unwrap();

    let other = root.path().join(".planner-stage-unrelated");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("snapshot.sqlite"), b"keep").unwrap();
    fs::write(other.join("active.lock"), b"keep").unwrap();

    let db = Database::open(&database, chrono_tz::UTC).await.unwrap();
    assert_eq!(fs::read(&copy).unwrap(), b"partial");
    assert_eq!(fs::read(&journal).unwrap(), b"journal");
    let published = root.path().join("finished.sqlite");
    db.backup(&published).await.unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&published).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }
    db.pool.close().await;

    // A crash releases the OS lock but leaves the directory on disk.
    drop(active);
    let reopened = Database::open(&database, chrono_tz::UTC).await.unwrap();
    assert!(!stage.path().exists());
    assert_eq!(fs::read(other.join("snapshot.sqlite")).unwrap(), b"keep");
    assert!(published.is_file());
    reopened.pool.close().await;
}
