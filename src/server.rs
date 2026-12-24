mod address_proof;

use crate::{
    auth::{self, Channel, Key},
    db::Database,
    display, mcp,
    model::{Error, Result},
    operations, registry, selection, sync, time, upload,
};
use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, Method, StatusCode, header, uri::Authority},
    middleware::{self, Next},
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{convert::Infallible, net::SocketAddr, str::FromStr, time::Duration};
use tokio::{io::AsyncReadExt, time::interval};
use url::Url;

#[derive(Clone)]
pub struct Service {
    db: Database,
    addr: SocketAddr,
    origin: Option<String>,
    checks: address_proof::Checks,
}
impl Service {
    pub fn new(db: Database, addr: SocketAddr, origin: Option<&str>) -> Result<Self> {
        let origin = origin
            .map(|s| {
                let u = Url::parse(s).map_err(|_| Error::invalid("Invalid origin"))?;
                if !matches!(u.scheme(), "http" | "https")
                    || u.path() != "/"
                    || u.query().is_some()
                    || u.fragment().is_some()
                    || !u.username().is_empty()
                    || u.password().is_some()
                {
                    return Err(Error::invalid("Expected an HTTP or HTTPS origin"));
                }
                Ok(u.origin().ascii_serialization())
            })
            .transpose()?;
        Ok(Self {
            db,
            addr,
            origin,
            checks: Default::default(),
        })
    }
    fn accepts(&self, headers: &HeaderMap) -> bool {
        if headers.get_all(header::HOST).iter().count() != 1 {
            return false;
        }
        let Some(host) = headers.get(header::HOST).and_then(|x| x.to_str().ok()) else {
            return false;
        };
        let Ok(auth) = Authority::from_str(host) else {
            return false;
        };
        if host.contains('@') {
            return false;
        }
        let expected = if let Some(o) = self.origin.as_ref() {
            if !o
                .rsplit_once("://")
                .is_some_and(|(_, a)| a.eq_ignore_ascii_case(host))
            {
                return false;
            }
            o.to_owned()
        } else {
            if auth.port_u16().unwrap_or(80) != self.addr.port() {
                return false;
            }
            let name = auth.host().trim_matches(['[', ']']);
            if !(name.eq_ignore_ascii_case("localhost")
                || name
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| self.addr.ip().is_unspecified() || self.addr.ip() == ip))
            {
                return false;
            }
            format!("http://{host}")
        };
        headers
            .get_all(header::ORIGIN)
            .iter()
            .all(|v| v.to_str().is_ok_and(|s| s.eq_ignore_ascii_case(&expected)))
    }
    pub fn router(self) -> Router {
        Router::new()
            .route("/health", get(health))
            .route("/api/pair", post(pair).layer(DefaultBodyLimit::max(8192)))
            .route("/api/session", post(session))
            .route("/api/access", get(access))
            .route(
                "/api/sync/verify",
                post(address_proof::verify).layer(DefaultBodyLimit::max(1024)),
            )
            .route("/api/sync/info", get(info))
            .route("/api/sync/pull", get(pull))
            .route("/api/sync/events", get(stream))
            .route("/api/display", post(display_reply))
            .route("/api/selection", post(report_selection))
            .route("/api/sync/push", post(submit::<false>))
            .route("/api/sync/settle", post(submit::<true>))
            .route("/api/backup", post(backup))
            .route("/api/alarms", get(alarms).post(active_alarms))
            .route("/api/activity", get(activity))
            .route("/api/tools", get(tools))
            .route("/api/ops/{name}", post(call))
            .route("/api/{action}", post(owner))
            .route("/mcp", post(rpc))
            .fallback(get(asset))
            .layer(DefaultBodyLimit::max(upload::LIMIT))
            .layer(middleware::from_fn_with_state(self.clone(), boundary))
            .with_state(self)
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let code = match self.code.as_str() {
            "unauthorized" => 401,
            "forbidden" | "invalid_code" | "grants_changed" => 403,
            "not_found" => 404,
            "request_too_large" => 413,
            "rate_limited" => 429,
            "conflict" | "stale_cursor" | "deadline_warning" | "operation_mismatch"
            | "day_entry_exists" | "wrong_epoch" | "wrong_format" | "rollback" | "stale_head"
            | "cancelled" | "stale_alert" | "selection_expired" => 409,
            "contract_error" | "internal" | "invalid_record" | "backup_error" => 500,
            "storage_error" => 503,
            _ => 400,
        };
        (
            StatusCode::from_u16(code).unwrap(),
            Json(json!({"error":self})),
        )
            .into_response()
    }
}
async fn boundary(State(s): State<Service>, req: Request, next: Next) -> Response {
    if !s.accepts(req.headers()) {
        return auth::forbidden().into_response();
    }
    if req.method() == Method::POST
        && req.uri().path().starts_with("/api/")
        && !req.headers().contains_key(header::AUTHORIZATION)
        && req.headers().get("x-planner").is_none_or(|v| v != "1")
    {
        return auth::forbidden().into_response();
    }
    let mut res = next.run(req).await;
    if res.status() == StatusCode::PAYLOAD_TOO_LARGE
        && res
            .headers()
            .get(header::CONTENT_TYPE)
            .is_none_or(|v| v != "application/json")
    {
        res=(StatusCode::PAYLOAD_TOO_LARGE,Json(json!({"error":Error::new("request_too_large","The request is too large. Send less than 16 MiB per change, or 8 KiB for pairing. Nothing was saved.")}))).into_response();
    }
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    h.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    h.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    h.insert(header::CONTENT_SECURITY_POLICY,"default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'".parse().unwrap());
    res
}
async fn health(State(s): State<Service>) -> Result<Json<Value>> {
    sqlx::query("SELECT seq FROM meta")
        .fetch_one(&s.db.pool)
        .await?;
    Ok(Json(
        json!({"status":"ready","version":env!("CARGO_PKG_VERSION")}),
    ))
}
fn with_cookie(s: &Service, token: String, body: impl IntoResponse) -> Response {
    let secure = if s.origin.as_ref().is_some_and(|v| v.starts_with("https://")) {
        "; Secure"
    } else {
        ""
    };
    let header = format!(
        "{}={}; HttpOnly; Path=/; SameSite=Strict; Max-Age=34560000{}",
        auth::COOKIE,
        token,
        secure
    );
    ([(header::SET_COOKIE, header)], body).into_response()
}
async fn pair(State(s): State<Service>, Json(p): Json<auth::Pair>) -> Result<Response> {
    let (body, token) = auth::pair(&s.db, p).await?;
    Ok(match token {
        Some(t) => with_cookie(&s, t, Json(body)),
        None => Json(body).into_response(),
    })
}
async fn session(State(s): State<Service>, h: HeaderMap) -> Result<Response> {
    let token = auth::session(&s.db, &Key::parse(&h)?).await?;
    Ok(with_cookie(&s, token, Json(json!({}))))
}
fn browser(h: &HeaderMap) -> Result<Key> {
    let k = Key::parse(h)?;
    if k.channel != Channel::Browser {
        return Err(auth::forbidden());
    }
    Ok(k)
}
fn device(h: &HeaderMap) -> Result<Key> {
    let key = Key::parse(h)?;
    if key.channel == Channel::Agent {
        return Err(auth::forbidden());
    }
    Ok(key)
}
async fn access(State(s): State<Service>, h: HeaderMap) -> Result<Json<Value>> {
    let key = device(&h)?;
    let mut tx = s.db.pool.begin().await?;
    let a = key.verify(&mut tx).await?;
    Ok(Json(auth::access(&mut tx, &a).await?))
}
fn read_cookie(h: &HeaderMap) -> String {
    h.get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(';'))
        .filter_map(|s| s.trim().split_once('='))
        .find_map(|(k, v)| (k == auth::COOKIE).then_some(v))
        .unwrap_or("")
        .into()
}
async fn submit<const SETTLE: bool>(State(s): State<Service>, req: Request) -> Result<Json<Value>> {
    let key = Key::parse(req.headers())?;
    if key.channel != Channel::Native {
        return Err(auth::forbidden());
    }
    key.verify(&mut *s.db.pool.acquire().await?).await?;
    let params = upload::receive(req).await?;
    Ok(Json(operations::sync(&s.db, &key, params, SETTLE).await?))
}

async fn info(State(s): State<Service>, h: HeaderMap) -> Result<Json<sync::Info>> {
    let key = device(&h)?;
    let mut tx = s.db.pool.begin().await?;
    let actor = key.verify(&mut tx).await?;
    let info = sync::info(&mut tx, actor.id).await?;
    tx.commit().await?;
    Ok(Json(info))
}

async fn pull(
    State(s): State<Service>,
    h: HeaderMap,
    Query(cursor): Query<sync::Cursor>,
) -> Result<Response> {
    let key = device(&h)?;
    let mut tx = s.db.pool.begin().await?;
    let actor = key.verify(&mut tx).await?;
    let native = key.channel == Channel::Native;
    let pull = sync::pull(&s.db, &mut tx, actor.id, native, cursor).await?;
    tx.commit().await?;
    let response = if pull.unchanged() {
        Json(pull.payload()).into_response()
    } else if let Some(body) = pull.small_delta() {
        ([(header::CONTENT_TYPE, "application/json")], body).into_response()
    } else {
        stream_pull(pull)
    };
    Ok(if native {
        response
    } else {
        with_cookie(&s, read_cookie(&h), response)
    })
}

// Stream the frozen snapshot with backpressure instead of allocating another
// library-sized JSON buffer. A dropped connection closes the channel, stopping
// the writer without retaining a SQLite connection or transaction.
fn stream_pull(pull: sync::Pull) -> Response {
    use std::io::{self, Write};
    use tokio::sync::mpsc;
    const CHUNK: usize = 64 * 1024;
    struct Chunks(mpsc::Sender<Bytes>);
    impl Write for Chunks {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let n = CHUNK.min(buf.len());
            self.0
                .blocking_send(Bytes::copy_from_slice(&buf[..n]))
                .map_err(|_| io::ErrorKind::BrokenPipe)?;
            Ok(n)
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let (sender, mut chunks) = mpsc::channel(2);
    let writer = tokio::task::spawn_blocking(move || {
        let mut output = io::BufWriter::with_capacity(CHUNK, Chunks(sender));
        serde_json::to_writer(&mut output, &pull.payload())?;
        output.flush()
    });
    let stream = async_stream::stream! {
        while let Some(bytes) = chunks.recv().await {
            yield Ok(bytes);
        }
        match writer.await {
            Ok(Ok(())) => (),
            Ok(Err(error)) => yield Err(error),
            Err(error) => yield Err(io::Error::other(error)),
        }
    };
    (
        [(header::CONTENT_TYPE, "application/json")],
        Body::from_stream(stream),
    )
        .into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Backup {}
async fn backup(State(s): State<Service>, h: HeaderMap, Json(_): Json<Backup>) -> Result<Response> {
    let key = browser(&h)?;
    key.verify(&mut *s.db.pool.acquire().await?).await?;
    let problem = || Error::new("backup_error", "Could not prepare a Planner backup.");
    let file =
        s.db.download()
            .await
            .map_err(|error| if error.retryable { error } else { problem() })?;
    // A device might have been revoked during the copy.
    key.verify(&mut *s.db.pool.acquire().await?).await?;
    let size = file.metadata().await.map_err(|_| problem())?.len();
    let stream = async_stream::stream! {
        let mut file = file;
        let mut buffer = vec![0; 64 * 1024];
        loop {
            match file.read(&mut buffer).await {
                Ok(0) => break,
                Ok(n) => yield Ok(Bytes::copy_from_slice(&buffer[..n])),
                Err(error) => { yield Err(error); break; }
            }
        }
    };
    Ok((
        [
            (header::CONTENT_TYPE, "application/vnd.sqlite3".to_owned()),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"planner.sqlite\"".to_owned(),
            ),
            (header::CONTENT_LENGTH, size.to_string()),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

#[derive(Deserialize)]
struct AlarmRange {
    from: Option<i64>,
}
async fn alarms(
    State(s): State<Service>,
    h: HeaderMap,
    Query(range): Query<AlarmRange>,
) -> Result<Response> {
    schedule(s, h, range, Vec::new()).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ActiveAlarms {
    active: Vec<String>,
}

// Already visible cards can outlive the delivery window. Their trigger IDs
// belong in the request body rather than a potentially very long URL.
async fn active_alarms(
    State(s): State<Service>,
    h: HeaderMap,
    Query(range): Query<AlarmRange>,
    Json(body): Json<ActiveAlarms>,
) -> Result<Response> {
    schedule(s, h, range, body.active).await
}

async fn schedule(
    s: Service,
    h: HeaderMap,
    range: AlarmRange,
    active: Vec<String>,
) -> Result<Response> {
    let key = Key::parse(&h)?;
    let mut tx = s.db.pool.begin().await?;
    key.verify(&mut tx).await?.owner()?;
    let alarm_seq: i64 = sqlx::query_scalar("SELECT seq FROM alarm_clock")
        .fetch_one(&mut *tx)
        .await?;
    let snap = s.db.snapshot(&mut tx).await?;
    tx.commit().await?;
    let now = Utc::now();
    let through = now + chrono::Duration::days(30);
    // A refresh should keep recently displayed alerts actionable.
    let from = range
        .from
        .and_then(DateTime::from_timestamp_millis)
        .unwrap_or(now)
        .clamp(now - chrono::Duration::minutes(30), now);
    // Expand and serialize the whole window off the async worker, using
    // the committed snapshot and alarm sequence from the same read.
    #[derive(Serialize)]
    struct Schedule {
        enabled: bool,
        through: i64,
        alarms: Vec<time::Alarm>,
        alarm_seq: i64,
    }
    tokio::task::spawn_blocking(move || {
        Json(Schedule {
            enabled: snap.data.enabled(),
            through: through.timestamp_millis(),
            alarms: time::alarms_with_active(&snap.data, from, through, &active, now),
            alarm_seq,
        })
        .into_response()
    })
    .await
    .map_err(|_| Error::new("internal", "Alarm query interrupted"))
}
async fn activity(
    State(s): State<Service>,
    h: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, i64>>,
) -> Result<Json<Value>> {
    let key = device(&h)?;
    let mut tx = s.db.pool.begin().await?;
    key.verify(&mut tx).await?;
    let rows:Vec<(i64,String,String,String)>=sqlx::query_as("SELECT c.seq,c.at,d.name,c.action FROM changes c JOIN devices d ON d.id=c.actor WHERE c.seq<? ORDER BY seq DESC LIMIT 51")
        .bind(query.get("before").copied().unwrap_or(i64::MAX)).fetch_all(&mut *tx).await?;
    let next = if rows.len() > 50 {
        Some(rows[49].0)
    } else {
        None
    };
    Ok(Json(
        json!({"rows":rows.into_iter().take(50).map(|(seq,at,client,action)|json!({"seq":seq,"at":at,"client":client,"action":action})).collect::<Vec<_>>(),"next":next}),
    ))
}
async fn display_reply(
    State(s): State<Service>,
    h: HeaderMap,
    Json(reply): Json<display::Response>,
) -> Result<Json<Value>> {
    Ok(Json(display::respond(&s.db, &device(&h)?, reply).await?))
}

async fn report_selection(
    State(s): State<Service>,
    h: HeaderMap,
    Json(report): Json<selection::Report>,
) -> Result<Json<Value>> {
    let id = device(&h)?
        .verify(&mut *s.db.pool.acquire().await?)
        .await?
        .id;
    s.db.selections.report(id, report)?;
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
struct Events {
    display: Option<u8>,
    selection: Option<u8>,
}

async fn stream(
    State(s): State<Service>,
    h: HeaderMap,
    Query(params): Query<Events>,
) -> Result<Response> {
    let key = device(&h)?;
    let actor = key.verify(&mut *s.db.pool.acquire().await?).await?;
    // Only clients that understand custom filters can open a request.
    // Older clients would ignore the rules and show Everything.
    let mut screen = (params.display == Some(2)).then(|| s.db.displays.connect(actor.id));
    let mut selections = (params.selection == Some(1) && screen.is_some()).then(|| {
        let mut rx = s.db.selections.connect(actor.id);
        rx.mark_changed();
        rx
    });
    let mut receiver = s.db.changed.subscribe();
    let events = async_stream::stream! {
        let mut ticker=interval(Duration::from_secs(12));
        let mut sent=None;
        let mut selection_source=None;
        loop{
            let mut selection = None;
            let display = tokio::select!{
                next=async {
                    let Some(rx) = &mut selections else { return std::future::pending().await };
                    rx.changed().await.ok()?;
                    Some(*rx.borrow_and_update())
                }=>{
                    if next.is_none() {
                        selections = None;
                        yield Ok(Event::default().event("selection").data("superseded"));
                        continue;
                    }
                    selection = next;
                    None
                },
                _=ticker.tick()=>None,
                c=receiver.changed()=>{if c.is_err(){break} None},
                hint=async {
                    let Some(window) = &mut screen else { return std::future::pending().await };
                    window.changed().await.ok()?;
                    Some(*window.borrow_and_update())
                }=>hint,
            };
            let Ok(mut connection)=s.db.pool.acquire().await else{break};
            if let Err(e)=key.verify(&mut connection).await{
                if e.code=="unauthorized"{yield Ok::<_,Infallible>(Event::default().data("revoked"));}
                break
            }
            if let Some(signal) = selection {
                drop(connection);
                if selection_source != Some(signal.source) {
                    selection_source = Some(signal.source);
                    let state = signal.source.map_or_else(|| "off".into(), |id| id.to_string());
                    yield Ok(Event::default().event("selection").data(state));
                }
                if let Some(id) = signal.read {
                    yield Ok(Event::default().event("selection_read").data(id.to_string()));
                }
                continue
            }
            if let Some(id) = display {
                drop(connection);
                yield Ok(Event::default().event("display").data(id.to_string()));
                continue
            }
            let Ok(seq)=sqlx::query_scalar::<_,i64>("SELECT seq FROM meta").fetch_one(&mut *connection).await else{break};
            drop(connection);
            if sent!=Some(seq){sent=Some(seq);yield Ok(Event::default().data(seq.to_string()));}
        }
    };
    Ok(Sse::new(events)
        .keep_alive(KeepAlive::default())
        .into_response())
}
async fn tools(State(s): State<Service>, h: HeaderMap) -> Result<Json<Value>> {
    let key = Key::parse(&h)?;
    if key.channel == Channel::Native {
        return Err(auth::forbidden());
    }
    let a = key.verify(&mut *s.db.pool.acquire().await?).await?;
    let list = registry::tools()
        .iter()
        .filter(|t| a.grants.as_ref().is_none_or(|g| g.contains(t.name)))
        .collect::<Vec<_>>();
    Ok(Json(
        json!({"version":registry::CATALOG_VERSION,"tools":list}),
    ))
}
async fn owner(
    State(s): State<Service>,
    Path(action): Path<String>,
    h: HeaderMap,
    Json(params): Json<Value>,
) -> Result<Json<Value>> {
    let key = Key::parse(&h)?;
    let res = match action.as_str() {
        "batch" | "preference" | "undo" => operations::edit(&s.db, &key, &action, params).await?,
        _ => auth::administer(&s.db, &key, &action, params).await?,
    };
    Ok(Json(res))
}
async fn call(
    State(s): State<Service>,
    Path(name): Path<String>,
    h: HeaderMap,
    Json(args): Json<Value>,
) -> Result<Json<Value>> {
    Ok(Json(
        operations::run(&s.db, &Key::parse(&h)?, &name, args).await?,
    ))
}
async fn rpc(State(s): State<Service>, h: HeaderMap, body: Bytes) -> Result<Response> {
    mcp::handle(&s.db, &h, &body).await
}

#[cfg(web_ready)]
static UI: include_dir::Dir<'_> = include_dir::include_dir!("$CARGO_MANIFEST_DIR/web/dist");
pub async fn asset(uri: axum::http::Uri) -> Response {
    let path = match uri.path() {
        "/" => "index.html",
        p => p.trim_start_matches('/'),
    };
    #[cfg(web_ready)]
    if let Some(file) = UI.get_file(path) {
        let kind = mime_guess::from_path(path)
            .first_or_octet_stream()
            .to_string();
        return ([(header::CONTENT_TYPE, kind)], file.contents()).into_response();
    }
    let _ = path;
    StatusCode::NOT_FOUND.into_response()
}
