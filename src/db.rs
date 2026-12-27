use crate::model::*;
use chrono::Utc;
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use sqlx::{
    Connection, QueryBuilder, Row, Sqlite, SqliteConnection, SqlitePool, Transaction,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
};
use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::sync::{Mutex, watch};
use uuid::Uuid;

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        tracing::error!(%e,"SQLite operation failed");
        let mut err = Self::new(
            "storage_error",
            "SQLite is unavailable. Retry the original operation.",
        );
        err.retryable = true;
        err
    }
}
pub type Tx<'a> = Transaction<'a, Sqlite>;
pub fn encode<T: Serialize>(r: &T) -> Result<String> {
    serde_json::to_string(r)
        .map_err(|_| Error::new("serialization_error", "Could not store a record"))
}
pub fn decode<T: DeserializeOwned>(s: &str) -> Result<T> {
    serde_json::from_str(s).map_err(|e| Error::new("invalid_record", e.to_string()))
}

#[derive(Clone)]
pub struct Database {
    pub pool: SqlitePool,
    pub changed: watch::Sender<i64>,
    pub(crate) displays: crate::display::Displays,
    pub(crate) selections: crate::selection::Selections,
    cache: Arc<Mutex<Option<Snapshot>>>,
}
#[derive(Clone)]
pub struct Snapshot {
    pub seq: i64,
    pub epoch: Uuid,
    pub data: Arc<Data>,
}

async fn records<T: DeserializeOwned>(
    db: &mut SqliteConnection,
    query: &'static str,
) -> Result<Vec<T>> {
    sqlx::query_scalar::<_, String>(query)
        .fetch_all(db)
        .await?
        .iter()
        .map(|s| decode(s))
        .collect()
}
async fn load(db: &mut SqliteConnection) -> Result<Data> {
    let mut items = records::<Item>(db, "SELECT body FROM items ORDER BY id").await?;
    let positions: HashMap<_, _> = items
        .iter()
        .enumerate()
        .map(|(n, i)| (i.id.to_string(), n))
        .collect();
    for (id, body) in
        sqlx::query_as::<_, (String, String)>("SELECT item,body FROM plans ORDER BY id")
            .fetch_all(&mut *db)
            .await?
    {
        let &idx = positions
            .get(&id)
            .ok_or_else(|| Error::new("invalid_record", "Missing plan parent"))?;
        items[idx].plans.push(decode(&body)?);
    }
    let mut settings = std::collections::BTreeMap::new();
    for (k, v) in sqlx::query_as::<_, (String, String)>("SELECT key,value FROM settings")
        .fetch_all(&mut *db)
        .await?
    {
        settings.insert(k, decode(&v)?);
    }
    let mut state = Data {
        lists: records(db, "SELECT body FROM lists ORDER BY id").await?,
        views: records(db, "SELECT body FROM views ORDER BY id").await?,
        tags: records(db, "SELECT body FROM tags ORDER BY id").await?,
        items,
        settings,
    };
    normalize(&mut state);
    Ok(state)
}

async fn migrate(pool: &SqlitePool) -> Result<()> {
    let mut conn = pool.acquire().await?;
    // SQLite 3.54 treats the JSON arrays returned by scalar subqueries in
    // migrations 2, 7 and 8 as strings. Keep the published SQL and checksums
    // intact. Restore the array inside each update, before the next migration
    // reads it. The trigger exists only on this upgrade connection.
    if sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='receipts')",
    )
    .fetch_one(&mut *conn)
    .await?
        && sqlx::query_scalar::<_, bool>(
            "SELECT NOT EXISTS(SELECT 1 FROM _sqlx_migrations WHERE version >= 8)",
        )
        .fetch_one(&mut *conn)
        .await?
    {
        conn.close_on_drop();
        sqlx::query(
            "CREATE TEMP TRIGGER migrate_undo AFTER UPDATE OF undo ON main.receipts
             WHEN json_type(NEW.undo, '$[0]') = 'text'
             BEGIN
                 UPDATE receipts SET undo = json_set(NEW.undo, '$[0]', json(NEW.undo ->> '$[0]'))
                 WHERE actor = NEW.actor AND op = NEW.op;
             END",
        )
        .execute(&mut *conn)
        .await?;
    }
    sqlx::migrate!("./migrations")
        .run(&mut *conn)
        .await
        .map_err(|e| Error::new("migration_error", e.to_string()))
}

pub use crate::model::normalize;
impl Database {
    pub async fn open(path: &Path, zone: chrono_tz::Tz) -> Result<Self> {
        let parent = directory(path).to_owned();
        blocking(move || {
            fs::create_dir_all(&parent)?;
            clean_staging(&parent);
            Ok(())
        })
        .await
        .map_err(|e| Error::new("storage_error", e.to_string()))?;
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true)
            .foreign_keys(true)
            .busy_timeout(Duration::from_secs(8))
            .journal_mode(SqliteJournalMode::Wal)
            .synchronous(SqliteSynchronous::Full);
        let pool = SqlitePoolOptions::new()
            .max_connections(8)
            .after_release(|connection, _| {
                Box::pin(async move {
                    // Cancellation can land between BEGIN IMMEDIATE and SQLx
                    // constructing its rollback guard. Flush any queued rollback,
                    // then discard a connection that still holds a transaction.
                    if connection.is_in_transaction() {
                        connection.ping().await?;
                    }
                    Ok(!connection.is_in_transaction())
                })
            })
            .connect_with(options)
            .await?;
        migrate(&pool).await?;
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
        if sqlx::query("INSERT OR IGNORE INTO meta VALUES(1,?,1)")
            .bind(Uuid::new_v4().to_string())
            .execute(&mut *tx)
            .await?
            .rows_affected()
            == 1
        {
            let inbox = List {
                id: Uuid::new_v4(),
                name: "Inbox".to_string(),
                revision: 1,
                ..Default::default()
            };
            sqlx::query("INSERT INTO lists VALUES(?,?)")
                .bind(inbox.id.to_string())
                .bind(encode(&inbox)?)
                .execute(&mut *tx)
                .await?;
            sqlx::query("INSERT INTO settings VALUES('zone',?)")
                .bind(encode(&zone.to_string())?)
                .execute(&mut *tx)
                .await?;
        }
        let selections = crate::selection::Selections::default();
        selections.configure(crate::auth::selection_enabled(&mut tx).await?, None);
        tx.commit().await?;
        Ok(Self {
            pool,
            changed: watch::channel(0).0,
            displays: Default::default(),
            selections,
            cache: Arc::default(),
        })
    }
    // CLI maintenance can run alongside an older service. It must never
    // initialize or upgrade that service's database under its cached plan.
    pub async fn maintenance(path: &Path, backup: bool) -> Result<Self> {
        let options = SqliteConnectOptions::new()
            .filename(path)
            .read_only(backup)
            .busy_timeout(Duration::from_secs(8));
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(options)
            .await?;
        let applied: Vec<(i64, Vec<u8>)> = sqlx::query_as(
            "SELECT version, checksum FROM _sqlx_migrations WHERE success=1 ORDER BY version",
        )
        .fetch_all(&pool)
        .await?;
        if applied.is_empty()
            || sqlx::query("SELECT epoch,seq FROM meta WHERE singleton=1")
                .fetch_optional(&pool)
                .await?
                .is_none()
        {
            return Err(Error::invalid("Expected a Planner database."));
        }
        if !backup
            && !sqlx::migrate!("./migrations")
                .iter()
                .map(|m| (m.version, m.checksum.as_ref()))
                .eq(applied
                    .iter()
                    .map(|(v, checksum)| (*v, checksum.as_slice())))
        {
            return Err(Error::new(
                "migration_error",
                "Use the pairing command from the running Planner version. Only start a new version after stopping the old service.",
            ));
        }
        Ok(Self {
            pool,
            changed: watch::channel(0).0,
            displays: Default::default(),
            selections: Default::default(),
            cache: Arc::default(),
        })
    }
    pub async fn write(&self) -> Result<Tx<'static>> {
        Ok(self.pool.begin_with("BEGIN IMMEDIATE").await?)
    }
    pub async fn snapshot(&self, db: &mut SqliteConnection) -> Result<Snapshot> {
        let (epoch, seq): (String, i64) = sqlx::query_as("SELECT epoch,seq FROM meta")
            .fetch_one(&mut *db)
            .await?;
        let epoch = Uuid::parse_str(&epoch)
            .map_err(|_| Error::new("invalid_record", "Invalid database identifier"))?;
        let mut cache = self.cache.lock().await;
        if let Some(s) = cache.as_ref().filter(|s| s.seq == seq && s.epoch == epoch) {
            return Ok(s.clone());
        }
        let s = Snapshot {
            seq,
            epoch,
            data: Arc::new(load(db).await?),
        };
        *cache = Some(s.clone());
        Ok(s)
    }
    pub async fn committed(&self, s: Snapshot) {
        self.changed.send_replace(s.seq);
        *self.cache.lock().await = Some(s);
    }
    async fn stage_backup(&self, target: &Path) -> Result<Stage> {
        let stage = Stage::create(target).await.map_err(backup_error)?;
        let copy = stage.path();
        sqlx::query("VACUUM INTO ?")
            .bind(
                copy.to_str()
                    .ok_or_else(|| Error::invalid("Expected a UTF-8 backup path"))?,
            )
            .execute(&self.pool)
            .await?;
        Ok(stage)
    }
    pub async fn backup(&self, target: &Path) -> Result<()> {
        self.stage_backup(target)
            .await?
            .publish(target)
            .await
            .map_err(backup_error)
    }
    pub(crate) async fn download(&self) -> Result<tokio::fs::File> {
        let stage = self
            .stage_backup(self.pool.connect_options().get_filename())
            .await?;
        // VACUUM needs a pathname, but streaming does not. Unlink before even
        // sending the headers so a disconnect or process exit closes the copy.
        blocking(move || {
            stage.restrict()?;
            let file = fs::File::open(stage.path())?;
            stage.dir.close()?;
            Ok(tokio::fs::File::from_std(file))
        })
        .await
        .map_err(backup_error)
    }
    // Operate on a private staging copy. Only publish it after revocation and
    // the WAL checkpoint have succeeded. A failed restore never opens its target.
    pub async fn restore(source: &Path, target: &Path) -> Result<()> {
        let problem = |e: std::io::Error| Error::new("restore_error", e.to_string());
        let stage = Stage::create(target).await.map_err(problem)?;
        let source = source.to_owned();
        let stage = blocking(move || {
            fs::copy(source, stage.path())?;
            stage.restrict()?;
            Ok(stage)
        })
        .await
        .map_err(problem)?;
        let copy = stage.path();
        // Reject empty files and unrelated SQLite databases before running migrations.
        let mut probe = SqliteConnection::connect_with(
            &SqliteConnectOptions::new().filename(&copy).read_only(true),
        )
        .await?;
        let matches:i64=sqlx::query_scalar("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('meta','devices','_sqlx_migrations','lists','plans','items')").fetch_one(&mut probe).await?;
        if matches != 6
            || sqlx::query("SELECT epoch,seq FROM meta WHERE singleton=1")
                .fetch_optional(&mut probe)
                .await?
                .is_none()
        {
            return Err(Error::new("restore_error", "Expected a Planner backup"));
        }
        probe.close().await?;
        let db = Self::open(&copy, chrono_tz::UTC).await?;
        let result = db.restored().await;
        if result.is_ok() {
            let (busy, _, _): (i64, i64, i64) = sqlx::query_as("PRAGMA wal_checkpoint(TRUNCATE)")
                .fetch_one(&db.pool)
                .await?;
            if busy != 0 {
                return Err(Error::new(
                    "restore_error",
                    "Unable to checkpoint restored database",
                ));
            }
        }
        db.pool.close().await;
        result?;
        stage.publish(target).await.map_err(problem)
    }
    pub async fn restored(&self) -> Result<()> {
        let mut tx = self.write().await?;
        let check: String = sqlx::query_scalar("PRAGMA integrity_check")
            .fetch_one(&mut *tx)
            .await?;
        if check != "ok"
            || sqlx::query("PRAGMA foreign_key_check")
                .fetch_optional(&mut *tx)
                .await?
                .is_some()
        {
            return Err(Error::new("restore_error", "SQLite integrity check failed"));
        }
        crate::changes::validate(&self.snapshot(&mut tx).await?.data)?;
        sqlx::query("UPDATE meta SET epoch=?")
            .bind(Uuid::new_v4().to_string())
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE devices SET revoked=? WHERE revoked IS NULL")
            .bind(Utc::now().to_rfc3339())
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM codes").execute(&mut *tx).await?;
        tx.commit().await?;
        self.changed.send_modify(|_| {});
        Ok(())
    }
}

// The caller supplies a static table name from the change dispatcher.
// Only table names enter the SQL text. Bind all record data separately.
pub(crate) async fn save_record(
    db: &mut SqliteConnection,
    table: &'static str,
    id: Uuid,
    body: Option<Value>,
    parent: Option<Uuid>,
) -> Result<()> {
    let key = id.to_string();
    let Some(mut body) = body else {
        QueryBuilder::new("DELETE FROM ")
            .push(table)
            .push(" WHERE id=")
            .push_bind(key)
            .build()
            .execute(&mut *db)
            .await?;
        return Ok(());
    };
    if let Some(parent) = parent {
        sqlx::query("INSERT INTO plans(id,item,body) VALUES(?,?,?)")
            .bind(key)
            .bind(parent.to_string())
            .bind(encode(&body)?)
            .execute(db)
            .await?;
        return Ok(());
    }
    if table == "items" {
        body["plans"] = Value::Array(vec![]);
    }
    QueryBuilder::new("INSERT INTO ")
        .push(table)
        .push("(id,body) VALUES(")
        .push_bind(&key)
        .push(",")
        .push_bind(encode(&body)?)
        .push(") ON CONFLICT(id) DO UPDATE SET body=excluded.body")
        .build()
        .execute(&mut *db)
        .await?;
    let relations: &[(&str, &str, &[&str])] = match table {
        "items" => &[(
            "DELETE FROM item_tags WHERE item=?",
            "INSERT INTO item_tags VALUES(?,?)",
            &["tags"],
        )],
        "views" => &[
            (
                "DELETE FROM view_lists WHERE view=?",
                "INSERT INTO view_lists VALUES(?,?)",
                &["lists", "exclude_lists"],
            ),
            (
                "DELETE FROM view_tags WHERE view=?",
                "INSERT INTO view_tags VALUES(?,?)",
                &["tags_all", "tags_any", "tags_none"],
            ),
        ],
        _ => return Ok(()),
    };
    for &(delete, insert, fields) in relations {
        sqlx::query(delete).bind(&key).execute(&mut *db).await?;
        for linked in fields
            .iter()
            .flat_map(|field| body[*field].as_array().expect("serialized links"))
        {
            sqlx::query(insert)
                .bind(&key)
                .bind(linked.as_str())
                .execute(&mut *db)
                .await?;
        }
    }
    Ok(())
}

pub async fn log_change(
    db: &mut SqliteConnection,
    seq: i64,
    kind: &str,
    key: &str,
    removed: bool,
) -> Result<()> {
    sqlx::query("INSERT INTO change_records VALUES(?,?,?,?)")
        .bind(seq)
        .bind(kind)
        .bind(key)
        .bind(removed)
        .execute(db)
        .await?;
    Ok(())
}
pub async fn changed_after(
    db: &mut SqliteConnection,
    kind: &str,
    key: &str,
    after: i64,
) -> Result<bool> {
    Ok(
        sqlx::query("SELECT 1 FROM change_records WHERE kind=? AND id=? AND seq>? LIMIT 1")
            .bind(kind)
            .bind(key)
            .bind(after)
            .fetch_optional(db)
            .await?
            .is_some(),
    )
}
pub fn id_from(row: &sqlx::sqlite::SqliteRow) -> Result<Uuid> {
    Uuid::parse_str(row.get::<&str, _>("id"))
        .map_err(|_| Error::new("invalid_record", "Invalid credential ID"))
}

fn backup_error(error: io::Error) -> Error {
    Error::new("backup_error", error.to_string())
}

async fn blocking<T: Send + 'static>(
    action: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> io::Result<T> {
    tokio::task::spawn_blocking(action)
        .await
        .map_err(io::Error::other)?
}

fn directory(path: &Path) -> &Path {
    path.parent()
        .filter(|d| !d.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

const STAGE: &str = ".planner-stage-";
const RANDOM_CHARS: usize = 16;
const LEASE: &str = "active.lock";
const COPY: &str = "snapshot.sqlite";

struct Stage {
    _lease: fs::File,
    dir: tempfile::TempDir,
}

impl Stage {
    // Always stage beside the destination, including HTTP snapshots beside
    // the source DB. SQLite may create sidecars, so protect the entire folder.
    async fn create(target: &Path) -> io::Result<Self> {
        let parent = directory(target).to_owned();
        blocking(move || {
            fs::create_dir_all(&parent)?;
            let mut builder = tempfile::Builder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                builder.permissions(fs::Permissions::from_mode(0o700));
            }
            let dir = builder
                .prefix(STAGE)
                .rand_bytes(RANDOM_CHARS)
                .tempdir_in(parent)?;
            let lease = fs::File::create_new(dir.path().join(LEASE))?;
            lease.lock()?;
            Ok(Self { _lease: lease, dir })
        })
        .await
    }
    fn path(&self) -> PathBuf {
        self.dir.path().join(COPY)
    }
    fn restrict(&self) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(self.path(), fs::Permissions::from_mode(0o600))?;
        }
        Ok(())
    }
    async fn publish(self, target: &Path) -> io::Result<()> {
        let target = target.to_owned();
        blocking(move || {
            self.restrict()?;
            let copy = self.path();
            fs::File::open(&copy)?.sync_all()?;
            // Only a completed snapshot is visible. Never replace an existing file.
            fs::hard_link(copy, target)
        })
        .await
    }
}

// A killed server can leave a named copy during VACUUM. Check for the copy
// before taking its lease: the creator locks the lease before creating it.
// Only remove Planner's known files, never a whole directory by prefix.
fn clean_staging(parent: &Path) {
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_prefix(STAGE)) else {
            continue;
        };
        if id.len() != RANDOM_CHARS
            || !id.bytes().all(|b| b.is_ascii_alphanumeric())
            || !entry.file_type().is_ok_and(|kind| kind.is_dir())
        {
            continue;
        }
        let dir = entry.path();
        if !dir.join(COPY).is_file() {
            continue;
        }
        let lock = dir.join(LEASE);
        let Ok(lease) = fs::File::options().read(true).write(true).open(&lock) else {
            continue;
        };
        if lease.try_lock().is_err() {
            continue;
        }
        for suffix in ["-journal", "-wal", "-shm"] {
            let _ = fs::remove_file(dir.join(format!("{COPY}{suffix}")));
        }
        if fs::remove_file(dir.join(COPY)).is_ok() {
            let _ = fs::remove_file(lock);
            let _ = fs::remove_dir(dir);
        }
    }
}
