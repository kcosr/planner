use crate::{
    db::{self, Database},
    model::{Error, Result},
    registry,
};
use axum::http::{HeaderMap, header};
use chrono::Utc;
use rand::{Rng, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{Row, SqliteConnection};
use std::collections::BTreeSet;
use uuid::Uuid;

pub const COOKIE: &str = "planner_session";
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Channel {
    Browser,
    Native,
    Agent,
}
#[derive(Clone)]
pub struct Key {
    hash: Vec<u8>,
    pub channel: Channel,
}
#[derive(Debug, Clone)]
pub struct Actor {
    pub id: Uuid,
    pub grants: Option<BTreeSet<String>>,
}
impl Actor {
    pub fn owner(&self) -> Result<()> {
        if self.grants.is_some() {
            Err(forbidden())
        } else {
            Ok(())
        }
    }
}
pub fn unauthorized() -> Error {
    Error::new(
        "unauthorized",
        "Pair this device or supply a valid agent credential",
    )
}
pub use crate::registry::forbidden;
pub fn hash(text: &str) -> Vec<u8> {
    Sha256::digest(text.as_bytes()).to_vec()
}
fn token(prefix: &str) -> String {
    format!("{prefix}_{}", hex::encode(OsRng.r#gen::<[u8; 32]>()))
}
impl Key {
    pub fn parse(h: &HeaderMap) -> Result<Self> {
        if h.get_all(header::AUTHORIZATION).iter().count() > 1 {
            return Err(unauthorized());
        }
        let mut cookies = h
            .get_all(header::COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .flat_map(|s| s.split(';'))
            .filter_map(|s| s.trim().split_once('='))
            .filter_map(|(name, t)| (name == COOKIE).then_some(t));
        let cookie = cookies.next();
        if cookies.next().is_some() {
            return Err(unauthorized());
        }
        let (channel, raw) = if let Some(bearer) = h.get(header::AUTHORIZATION) {
            if cookie.is_some() {
                return Err(unauthorized());
            }
            let raw = bearer
                .to_str()
                .ok()
                .and_then(|s| s.strip_prefix("Bearer "))
                .ok_or_else(unauthorized)?;
            let channel = if raw.starts_with("native_") {
                Channel::Native
            } else if raw.starts_with("agent_") {
                Channel::Agent
            } else {
                return Err(unauthorized());
            };
            (channel, raw)
        } else {
            (
                Channel::Browser,
                cookie
                    .filter(|s| s.starts_with("web_"))
                    .ok_or_else(unauthorized)?,
            )
        };
        Ok(Self {
            hash: hash(raw),
            channel,
        })
    }
    pub async fn verify(&self, db: &mut SqliteConnection) -> Result<Actor> {
        let sql = match self.channel {
            Channel::Browser => {
                "SELECT id,grants FROM devices WHERE web_hash=? AND revoked IS NULL AND kind='device'"
            }
            Channel::Native => {
                "SELECT id,grants FROM devices WHERE token_hash=? AND revoked IS NULL AND kind='device'"
            }
            Channel::Agent => {
                "SELECT id,grants FROM devices WHERE token_hash=? AND revoked IS NULL AND kind='agent'"
            }
        };
        let row = sqlx::query(sql)
            .bind(&self.hash)
            .fetch_optional(db)
            .await?
            .ok_or_else(unauthorized)?;
        Ok(Actor {
            id: db::id_from(&row)?,
            grants: if self.channel == Channel::Agent {
                Some(effective(row.get("grants"))?)
            } else {
                None
            },
        })
    }
}
#[derive(Serialize)]
pub struct Code {
    pub code: String,
    pub expires: String,
}
pub async fn issue(db: &mut SqliteConnection) -> Result<Code> {
    let code = format!("{:06}", OsRng.gen_range(0..1_000_000));
    let expires = Utc::now() + chrono::Duration::minutes(5);
    sqlx::query("DELETE FROM codes").execute(&mut *db).await?;
    sqlx::query("INSERT INTO codes(digest,expires) VALUES(?,?)")
        .bind(hash(&code))
        .bind(expires.timestamp())
        .execute(db)
        .await?;
    Ok(Code {
        code,
        expires: expires.to_rfc3339(),
    })
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pair {
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub native: bool,
}
fn check_name(name: &str) -> Result<&str> {
    if name.trim().chars().count() > 256 {
        return Err(Error::invalid("Use a client name of up to 256 characters"));
    }
    if name.trim().is_empty() || name.chars().any(char::is_control) {
        Err(Error::invalid("Choose a name for this client"))
    } else {
        Ok(name.trim())
    }
}
pub async fn pair(store: &Database, p: Pair) -> Result<(Value, Option<String>)> {
    let name = check_name(&p.name)?;
    let mut tx = store.write().await?;
    let ok = sqlx::query("DELETE FROM codes WHERE digest=? AND expires>? AND attempts<10")
        .bind(hash(p.code.trim()))
        .bind(Utc::now().timestamp())
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 1;
    if !ok {
        sqlx::query("UPDATE codes SET attempts=attempts+1 WHERE attempts<10")
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Err(Error::new(
            "invalid_code",
            "Check the code or generate a new one. Codes expire after five minutes or ten failed tries.",
        ));
    }
    let id = Uuid::new_v4();
    let native = token("native");
    let web = (!p.native).then(|| token("web"));
    sqlx::query("INSERT INTO devices(id,name,kind,registered,token_hash,web_hash,grants) VALUES(?,?,'device',?,?,?,'[]')")
        .bind(id.to_string()).bind(name).bind(Utc::now().to_rfc3339()).bind(hash(&native)).bind(web.as_deref().map(hash))
        .execute(&mut *tx).await?;
    tx.commit().await?;
    let mut result = json!({"id":id});
    if p.native {
        result["token"] = json!(native);
    }
    Ok((result, web))
}
pub async fn session(store: &Database, key: &Key) -> Result<String> {
    if key.channel != Channel::Native {
        return Err(forbidden());
    }
    let mut tx = store.write().await?;
    let actor = key.verify(&mut tx).await?;
    let web = token("web");
    sqlx::query("UPDATE devices SET web_hash=? WHERE id=?")
        .bind(hash(&web))
        .bind(actor.id.to_string())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    store.changed.send_modify(|_| {});
    Ok(web)
}
pub async fn access(db: &mut SqliteConnection, actor: &Actor) -> Result<Value> {
    actor.owner()?;
    let mut clients = vec![];
    for row in sqlx::query("SELECT id,name,kind,registered,grants FROM devices WHERE revoked IS NULL ORDER BY registered,id").fetch_all(db).await?{
        clients.push(json!({"id":db::id_from(&row)?,"name":row.get::<&str,_>("name"),"kind":row.get::<&str,_>("kind"),"created":row.get::<&str,_>("registered"),"preset":db::decode::<Value>(row.get("grants"))?["preset"],"tools":if row.get::<&str,_>("kind")=="agent"{effective(row.get("grants"))?}else{BTreeSet::new()}}));
    }
    let tools = registry::tools()
        .iter()
        .map(|t| json!({"name":t.name,"description":t.description,"kind":t.kind}))
        .collect::<Vec<_>>();
    Ok(json!({"current":actor.id,"clients":clients,"tools":tools}))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    #[serde(default = "read_only")]
    preset: String,

    name: String,
    #[serde(default)]
    tools: BTreeSet<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Grants {
    preset: String,

    id: Uuid,
    #[serde(default)]
    tools: BTreeSet<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revoke {
    id: Uuid,
}
fn read_only() -> String {
    "read".to_owned()
}
fn effective(json: &str) -> Result<BTreeSet<String>> {
    let rule: Value = db::decode(json)?;
    let preset = rule["preset"].as_str().unwrap_or("");
    match preset {
        "custom" => registry::input(rule["tools"].clone()),
        "read" | "write" => Ok(registry::tools()
            .iter()
            .filter(|t| t.kind == "read" || (preset == "write" && t.kind == "write"))
            .map(|t| t.name.to_owned())
            .collect()),
        _ => Err(forbidden()),
    }
}
fn grants(preset: &str, set: &BTreeSet<String>) -> Result<String> {
    if matches!(preset, "read" | "write") {
        return db::encode(&json!({"preset":preset}));
    }
    if preset != "custom" {
        return Err(Error::invalid(
            "Choose read, write or custom agent permissions",
        ));
    }
    for t in set {
        registry::tool(t)?;
    }
    db::encode(&json!({"preset":preset,"tools":set}))
}
// Selection traffic is opt-in. Both read presets deliberately exclude it.
pub(crate) async fn selection_enabled(db: &mut SqliteConnection) -> Result<bool> {
    for rule in sqlx::query_scalar::<_,String>("SELECT grants FROM devices WHERE kind='agent' AND revoked IS NULL AND json_extract(grants,'$.preset')='custom'")
        .fetch_all(db).await? {
        let tools = effective(&rule)?;
        if tools.contains("get_selection") && tools.contains("list_tasks") {
            return Ok(true);
        }
    }
    Ok(false)
}

pub async fn administer(store: &Database, key: &Key, op: &str, params: Value) -> Result<Value> {
    let _access = store.selections.access.lock().await;
    let mut tx = store.write().await?;
    let actor = key.verify(&mut tx).await?;
    actor.owner()?;
    let mut revoked = None;
    let result = match op {
        "codes" => json!(issue(&mut tx).await?),
        "agents" => {
            let Create {
                name,
                tools,
                preset,
            } = registry::input(params)?;
            let id = Uuid::new_v4();
            let token = token("agent");
            sqlx::query("INSERT INTO devices(id,name,kind,registered,token_hash,grants) VALUES(?,?,'agent',?,?,?)")
                .bind(id.to_string()).bind(check_name(&name)?).bind(Utc::now().to_rfc3339()).bind(hash(&token)).bind(grants(&preset,&tools)?).execute(&mut *tx).await?;
            json!({"id":id,"token":token})
        }
        "grants" => {
            let Grants { id, tools, preset } = registry::input(params)?;
            if sqlx::query(
                "UPDATE devices SET grants=? WHERE id=? AND kind='agent' AND revoked IS NULL",
            )
            .bind(grants(&preset, &tools)?)
            .bind(id.to_string())
            .execute(&mut *tx)
            .await?
            .rows_affected()
                != 1
            {
                return Err(Error::new("not_found", "No such active agent"));
            }
            json!({})
        }
        "revoke" => {
            let Revoke { id } = registry::input(params)?;
            revoked = Some(id);
            if sqlx::query("UPDATE devices SET revoked=? WHERE id=? AND revoked IS NULL")
                .bind(Utc::now().to_rfc3339())
                .bind(id.to_string())
                .execute(&mut *tx)
                .await?
                .rows_affected()
                != 1
            {
                return Err(Error::new("not_found", "No such active client"));
            }
            json!({})
        }
        _ => return Err(Error::new("not_found", "Unknown operation")),
    };
    let selection = selection_enabled(&mut tx).await?;
    tx.commit().await?;
    store.selections.configure(selection, revoked);
    store.changed.send_modify(|_| {});
    Ok(result)
}
