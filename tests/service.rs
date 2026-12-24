//! End-to-end tests using the same executable, HTTP requests and CLI as a real
//! installation. Every test starts its own service on an OS-assigned port.
use reqwest::{Client, RequestBuilder, Response, header};
use serde_json::{Value, json};
use std::{
    net::{Ipv4Addr, SocketAddrV4, UdpSocket},
    path::Path,
    process::Stdio,
    time::Duration,
};
use tempfile::TempDir;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    time::timeout,
};
use uuid::Uuid;

#[path = "service/bulk.rs"]
mod bulk;
#[path = "service/display.rs"]
mod display;
#[path = "service/feeds.rs"]
mod feeds;
#[path = "service/selection.rs"]
mod selection;

fn planner(dir: &Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_planner"));
    // Never inherit service settings, credentials or proxy configuration.
    cmd.current_dir(dir)
        .env_clear()
        .env("TOKIO_WORKER_THREADS", "2")
        .env("PLANNER_DATABASE", dir.join("planner.sqlite"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    cmd
}

struct Service {
    child: Child,
    dir: TempDir,
    url: String,
    http: Client,
}

struct Device {
    id: Value,
    cookie: String,
}

fn code(line: &str) -> &str {
    line.strip_prefix("Pairing code ")
        .unwrap()
        .split_whitespace()
        .next()
        .unwrap()
}

fn cookie(res: &Response) -> String {
    let line = res.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(line.contains("HttpOnly") && line.contains("SameSite=Strict"));
    line.split_once(';').unwrap().0.to_owned()
}

async fn response(req: RequestBuilder, status: u16) -> Response {
    let res = req.send().await.unwrap();
    assert_eq!(res.status().as_u16(), status, "{}", res.url().path());
    res
}

async fn ok(req: RequestBuilder) -> Value {
    response(req, 200).await.json().await.unwrap()
}

async fn error(req: RequestBuilder, status: u16, code: &str) -> Value {
    let v = response(req, status).await.json::<Value>().await.unwrap();
    assert_eq!(v["error"]["code"], code);
    v["error"]["details"].clone()
}

impl Service {
    async fn start() -> (Self, String) {
        Self::listen(Ipv4Addr::LOCALHOST, Ipv4Addr::LOCALHOST).await
    }
    async fn listen(bind: Ipv4Addr, client: Ipv4Addr) -> (Self, String) {
        let dir = tempfile::tempdir().unwrap();
        let mut child = planner(dir.path())
            .args(["serve", "--listen", &format!("{bind}:0")])
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let (first, second) = timeout(Duration::from_secs(20), async {
            let first = lines.next_line().await.unwrap().expect("pairing code");
            let second = lines.next_line().await.unwrap().expect("service origin");
            (first, second)
        })
        .await
        .expect("server failed to start");
        let bound: SocketAddrV4 = second
            .strip_prefix("Listening on http://")
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(*bound.ip(), bind);
        assert_ne!(bound.port(), 0);
        let url = format!("http://{client}:{}", bound.port());
        let http = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(45))
            .build()
            .unwrap();
        let svc = Self {
            child,
            dir,
            url,
            http,
        };
        assert_eq!(ok(svc.get("health")).await["status"], "ready");
        (svc, code(&first).to_owned())
    }
    async fn stop(mut self) {
        self.child.kill().await.unwrap();
    }
    fn get(&self, path: &str) -> RequestBuilder {
        self.http.get(format!("{}/{path}", self.url))
    }
    fn post(&self, path: &str, args: &Value) -> RequestBuilder {
        self.http
            .post(format!("{}/api/{path}", self.url))
            .json(args)
    }
    fn read(&self, device: &Device, path: &str) -> RequestBuilder {
        self.get(&format!("api/{path}"))
            .header(header::COOKIE, &device.cookie)
    }
    fn write(&self, device: &Device, path: &str, args: &Value) -> RequestBuilder {
        self.post(path, args)
            .header(header::COOKIE, &device.cookie)
            .header(header::ORIGIN, &self.url)
            .header("x-planner", "1")
    }
    fn pair_request(&self, code: &str, name: &str, native: bool) -> RequestBuilder {
        self.post("pair", &json!({"code":code,"name":name,"native":native}))
            .header("x-planner", "1")
    }
    async fn pair(&self, code: &str, name: &str) -> Device {
        let res = response(self.pair_request(code, name, false), 200).await;
        let cookie = cookie(&res);
        let data = res.json::<Value>().await.unwrap();
        assert!(data.get("token").is_none());
        Device {
            id: data["id"].clone(),
            cookie,
        }
    }
    async fn owners() -> (Self, Device, Device) {
        let (s, first) = Self::start().await;
        let desk = s.pair(&first, "Desk").await;
        let grant = ok(s.write(&desk, "codes", &json!({}))).await;
        let mobile = s.pair(grant["code"].as_str().unwrap(), "Mobile").await;
        (s, desk, mobile)
    }
    async fn state(&self, owner: &Device) -> Value {
        let mut snapshot = ok(self.read(owner, "sync/pull")).await;
        // Verify the pairing separately so callers can compare the actual
        // Planner data across browsers and renewed WebView sessions.
        let id = snapshot.as_object_mut().unwrap().remove("device_id");
        assert_eq!(id.as_ref(), Some(&owner.id));
        snapshot
    }
    async fn changes(&self, device: &Device) -> Events {
        let res = response(self.read(device, "sync/events"), 200).await;
        assert!(
            res.headers()[header::CONTENT_TYPE]
                .to_str()
                .unwrap()
                .starts_with("text/event-stream")
        );
        Events {
            res,
            pending: String::new(),
        }
    }
}

// Server events may be fragmented across chunks or coalesced into one chunk.
// The 12-second database poll must not be what wakes a live connection.
struct Events {
    res: Response,
    pending: String,
}
impl Events {
    async fn next(&mut self) -> Option<String> {
        timeout(Duration::from_secs(6), async {
            loop {
                while let Some(n) = self.pending.find('\n') {
                    let line = self.pending.drain(..=n).collect::<String>();
                    if let Some(data) = line.strip_prefix("data:") {
                        return Some(data.trim().to_owned());
                    }
                }
                let chunk = self.res.chunk().await.unwrap()?;
                self.pending.push_str(std::str::from_utf8(&chunk).unwrap());
            }
        })
        .await
        .expect("no live SSE wake")
    }
    async fn expect(&mut self, value: &str) {
        assert_eq!(self.next().await.as_deref(), Some(value))
    }
}

#[tokio::test]
async fn pairing_is_single_use_and_owner_revocation_closes_a_live_stream() {
    let (s, first) = Service::start().await;
    let desktop = s.pair(&first, "Desk").await;
    error(s.pair_request(&first, "Reused", false), 403, "invalid_code").await;
    error(s.get("api/sync/pull"), 401, "unauthorized").await;
    error(
        s.post("codes", &json!({}))
            .header(header::COOKIE, &desktop.cookie),
        403,
        "forbidden",
    )
    .await;
    error(
        s.write(&desktop, "codes", &json!({}))
            .header(header::ORIGIN, "http://other.invalid"),
        403,
        "forbidden",
    )
    .await;

    let issue = ok(s.write(&desktop, "codes", &json!({}))).await;
    let second = issue["code"].as_str().unwrap();
    let (a, b) = tokio::join!(
        s.pair_request(second, "Mobile", false).send(),
        s.pair_request(second, "Mobile", false).send()
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    let (paired, rejected) = if a.status().is_success() {
        (a, b)
    } else {
        (b, a)
    };
    assert_eq!(paired.status(), 200);
    assert_eq!(rejected.status(), 403);
    assert_eq!(
        rejected.json::<Value>().await.unwrap()["error"]["code"],
        "invalid_code"
    );
    let cookie = cookie(&paired);
    let mobile = Device {
        id: paired.json::<Value>().await.unwrap()["id"].clone(),
        cookie,
    };
    assert_ne!(desktop.id, mobile.id);
    let access = ok(s.read(&mobile, "access")).await;
    assert_eq!(access["current"], mobile.id);
    assert_eq!(access["clients"].as_array().unwrap().len(), 2);
    let initial = s.state(&desktop).await;
    let mut events = s.changes(&mobile).await;
    events.expect(&initial["seq"].to_string()).await;
    let create = json!({"operation_id":Uuid::new_v4(),"list_id":initial["lists"][0]["id"],"title":"Live update"});
    let task = ok(s.write(&desktop, "ops/create_task", &create)).await;
    events.expect(&task["revision"].to_string()).await;
    assert_eq!(s.state(&mobile).await["items"][0]["id"], task["id"]);
    ok(s.write(&desktop, "revoke", &json!({"id":mobile.id}))).await;
    events.expect("revoked").await;
    assert!(events.next().await.is_none());
    error(s.read(&mobile, "sync/pull"), 401, "unauthorized").await;
    error(
        s.write(&mobile, "ops/create_task", &create),
        401,
        "unauthorized",
    )
    .await;
    assert_eq!(
        s.state(&desktop).await["items"].as_array().unwrap().len(),
        1
    );
    s.stop().await;
}

#[tokio::test]
async fn cli_pair_replaces_unused_code_and_native_web_sessions_share_revocation() {
    let (s, first) = Service::start().await;
    let desk = s.pair(&first, "Desk").await;
    let unused = ok(s.write(&desk, "codes", &json!({}))).await;
    let fresh = timeout(Duration::from_secs(15), async {
        // In case the same six digits are drawn twice, wait for a distinct code.
        loop {
            let output = planner(s.dir.path()).arg("pair").output().await.unwrap();
            assert!(output.status.success());
            let next = code(std::str::from_utf8(&output.stdout).unwrap());
            if next != unused["code"] {
                break next.to_owned();
            }
        }
    })
    .await
    .expect("fresh pairing code");
    error(
        s.pair_request(unused["code"].as_str().unwrap(), "Old", true),
        403,
        "invalid_code",
    )
    .await;
    let paired = response(s.pair_request(&fresh, "Phone", true), 200).await;
    assert!(!paired.headers().contains_key(header::SET_COOKIE));
    let native = paired.json::<Value>().await.unwrap();
    let token = native["token"].as_str().unwrap();
    let session = || s.post("session", &json!({})).bearer_auth(token);
    let old = Device {
        id: native["id"].clone(),
        cookie: cookie(&response(session(), 200).await),
    };
    assert_eq!(ok(s.read(&old, "access")).await["current"], native["id"]);
    s.state(&old).await;
    let phone = Device {
        id: native["id"].clone(),
        cookie: cookie(&response(session(), 200).await),
    };
    error(s.read(&old, "sync/pull"), 401, "unauthorized").await;
    let alarms = || s.get("api/alarms").bearer_auth(token);
    assert!(ok(alarms()).await["alarms"].is_array());
    error(
        s.post("batch", &batch(vec![])).bearer_auth(token),
        403,
        "forbidden",
    )
    .await;
    assert_eq!(s.state(&desk).await, s.state(&phone).await);
    ok(s.write(&desk, "revoke", &json!({"id":phone.id}))).await;
    error(alarms(), 401, "unauthorized").await;
    error(session(), 401, "unauthorized").await;
    error(s.read(&phone, "sync/pull"), 401, "unauthorized").await;
    s.stop().await;
}

fn op(mut args: Value) -> Value {
    args["operation_id"] = json!(Uuid::new_v4());
    args
}
fn step(name: &str, args: Value) -> Value {
    json!({"name":name,"arguments":args})
}
fn batch(steps: Vec<Value>) -> Value {
    op(json!({"steps":steps}))
}
fn task(list: &Value, title: &str) -> Value {
    op(json!({"list_id":list,"title":title}))
}
fn title_edit(item: &Value, title: &str) -> Value {
    json!({"id":item["id"],"expected_revision":item["revision"],"title":title})
}
fn item<'a>(state: &'a Value, receipt: &Value) -> &'a Value {
    state["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == receipt["id"])
        .expect("missing item")
}
fn undo(edit: &Value) -> Value {
    op(json!({"undo_id":edit["operation_id"]}))
}

#[tokio::test]
async fn concurrent_retries_commit_once_and_reusing_an_id_is_scoped_to_the_device() {
    let (s, desk, mobile) = Service::owners().await;
    let initial = s.state(&desk).await;
    let write = task(&initial["lists"][0]["id"], "From desk");
    let submit = || ok(s.write(&desk, "ops/create_task", &write));
    let (a, b) = tokio::join!(submit(), submit());
    assert_eq!(a, b);
    let mut changed = write.clone();
    changed["title"] = json!("From phone");
    error(
        s.write(&desk, "ops/create_task", &changed),
        409,
        "operation_mismatch",
    )
    .await;
    let other = ok(s.write(&mobile, "ops/create_task", &changed)).await;
    assert_ne!(a["id"], other["id"]);
    let before = s.state(&mobile).await;
    assert_eq!(before["items"].as_array().unwrap().len(), 2);
    assert_eq!(item(&before, &a)["title"], "From desk");
    assert_eq!(item(&before, &other)["title"], "From phone");
    assert_eq!(
        before["seq"].as_i64().unwrap(),
        initial["seq"].as_i64().unwrap() + 2
    );

    let noop = op(title_edit(&a, "From desk"));
    let result = ok(s.write(&desk, "ops/update_task", &noop)).await;
    assert_eq!(result["revision"], a["revision"]);
    assert_eq!(s.state(&mobile).await, before);
    let mut change = noop.clone();
    change["title"] = json!("Try to reuse a no-op id");
    error(
        s.write(&desk, "ops/update_task", &change),
        409,
        "operation_mismatch",
    )
    .await;
    let edit = op(title_edit(&a, "From both"));
    ok(s.write(&mobile, "ops/update_task", &edit)).await;
    assert_eq!(ok(s.write(&desk, "ops/update_task", &noop)).await, result);
    error(
        s.write(&desk, "ops/update_task", &op(title_edit(&a, "Old title"))),
        409,
        "conflict",
    )
    .await;
    assert_eq!(item(&s.state(&desk).await, &a)["title"], "From both");
    let activity = ok(s.read(&desk, "activity")).await;
    let rows = activity["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0]["client"], "Mobile");
    assert_eq!(rows[2]["client"], "Desk");
    s.stop().await;
}

#[tokio::test]
async fn a_batch_from_an_alert_needs_that_alert_when_it_commits() {
    let (s, desk, mobile) = Service::owners().await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let day = (chrono::Utc::now() + chrono::Duration::days(1)).date_naive();
    let mut work = task(list, "Practice");
    work["session"] = json!({"day":day,"start":"09:00","minutes":30});
    let work = ok(s.write(&desk, "ops/create_task", &work)).await;
    let alarms = ok(s.read(&desk, "alarms")).await;
    let shown = &alarms["alarms"][0];
    let guarded = |at: &Value| {
        let mut save = batch(vec![step(
            "complete_task",
            json!({"id":work["id"],"expected_revision":work["revision"]}),
        )]);
        save["guard"] = json!([{"id":work["id"],"revision":work["revision"]}]);
        save["alert"] = json!({"id":shown["id"],"at":at});
        save
    };
    // A snooze moves the alert and leaves the task and session revisions alone.
    let until = json!(shown["at"].as_i64().unwrap() + 600_000);
    let snooze = op(json!({"id":shown["id"],"expected_revision":shown["revision"],"until":until}));
    ok(s.write(&desk, "ops/snooze_reminder", &snooze)).await;
    let before = s.state(&mobile).await;
    assert_eq!(item(&before, &work)["revision"], work["revision"]);
    error(
        s.write(&mobile, "batch", &guarded(&shown["at"])),
        409,
        "stale_alert",
    )
    .await;
    assert_eq!(s.state(&mobile).await, before);

    // So does a dismissal. A retry of a save that came first is still that save.
    let current = guarded(&until);
    let saved = ok(s.write(&mobile, "batch", &current)).await;
    ok(s.write(&mobile, "undo", &undo(&current))).await;
    let state = s.state(&desk).await;
    let alarms = ok(s.read(&desk, "alarms")).await;
    let revision = &alarms["alarms"][0]["revision"];
    let dismiss = op(json!({"id":shown["id"],"expected_revision":revision}));
    ok(s.write(&desk, "ops/dismiss_reminder", &dismiss)).await;
    assert_eq!(ok(s.write(&mobile, "batch", &current)).await, saved);
    let mut late = guarded(&until);
    late["guard"][0]["revision"] = item(&state, &work)["revision"].clone();
    late["steps"][0]["arguments"]["expected_revision"] = late["guard"][0]["revision"].clone();
    error(s.write(&mobile, "batch", &late), 409, "stale_alert").await;
    assert_ne!(item(&s.state(&desk).await, &work)["done"], true);
    s.stop().await;
}

#[tokio::test]
async fn stale_batch_rolls_back_and_undo_is_personal_and_revision_checked() {
    let (s, desk, mobile) = Service::owners().await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let a = ok(s.write(&desk, "ops/create_task", &task(list, "A"))).await;
    let b = ok(s.write(&desk, "ops/create_task", &task(list, "B"))).await;
    let edit_a = batch(vec![step("update_task", title_edit(&a, "A+"))]);
    let result = ok(s.write(&desk, "batch", &edit_a)).await;
    assert_eq!(result["undoable"], true);
    assert_eq!(ok(s.write(&desk, "batch", &edit_a)).await, result);
    let edited = s.state(&mobile).await;
    let edit_b = batch(vec![step("update_task", title_edit(&b, "B+"))]);

    // An unrelated revision on A doesn't block editing B. It *does* forbid
    // committing an earlier update to B if a later step in the batch is stale.
    let failed = batch(vec![
        step("update_task", title_edit(&b, "Partial write")),
        step("update_task", title_edit(&a, "Stale")),
    ]);
    error(s.write(&mobile, "batch", &failed), 409, "conflict").await;
    let mut guarded = edit_b.clone();
    guarded["guard"] = json!([{"id":a["id"],"revision":a["revision"]}]);
    error(s.write(&mobile, "batch", &guarded), 409, "conflict").await;
    assert_eq!(s.state(&mobile).await, edited);
    ok(s.write(&mobile, "batch", &edit_b)).await;
    let both = s.state(&desk).await;
    assert_eq!(item(&both, &a)["title"], "A+");
    assert_eq!(item(&both, &b)["title"], "B+");

    // A no-op neither advances the sequence nor replaces the last real undo.
    let noop = batch(vec![step("update_task", title_edit(item(&both, &a), "A+"))]);
    let untouched = ok(s.write(&desk, "batch", &noop)).await;
    assert_eq!(untouched["seq"], both["seq"]);
    assert_eq!(untouched["undoable"], false);
    error(s.write(&mobile, "undo", &undo(&edit_a)), 409, "conflict").await;
    let revert = undo(&edit_a);
    let reverted = ok(s.write(&desk, "undo", &revert)).await;
    assert_eq!(ok(s.write(&desk, "undo", &revert)).await, reverted);
    error(s.write(&desk, "undo", &undo(&edit_a)), 409, "conflict").await;
    let state = s.state(&desk).await;
    assert_eq!(item(&state, &a)["title"], "A");
    assert_eq!(item(&state, &b), item(&both, &b));

    // The same row changed on a different device since Mobile's B+ action.
    let later = batch(vec![step(
        "update_task",
        title_edit(item(&state, &b), "B++"),
    )]);
    ok(s.write(&desk, "batch", &later)).await;
    error(s.write(&mobile, "undo", &undo(&edit_b)), 409, "conflict").await;
    assert_eq!(item(&s.state(&mobile).await, &b)["title"], "B++");
    s.stop().await;
}

#[tokio::test]
async fn browser_batch_warns_before_moving_past_deadline_then_undo_restores_whole_edit() {
    let (s, desk, mobile) = Service::owners().await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let record = op(json!({
        "list_id":list,"title":"Proposal","due":"2028-03-02",
        "session":{"day":"2028-03-01","start":"14:00","minutes":30}
    }));
    let receipt = ok(s.write(&desk, "ops/create_task", &record)).await;
    let initial = s.state(&desk).await;
    let original = item(&initial, &receipt);
    let plan = &original["plans"][0];
    let mut edit = batch(vec![
        step("update_task", title_edit(original, "Revised proposal")),
        step(
            "reschedule_session",
            json!({
                "id":plan["id"],"expected_revision":plan["revision"],
                "day":"2028-03-03","start":"15:00","minutes":60
            }),
        ),
        step(
            "set_reminder",
            json!({
                "id":plan["id"],"expected_revision":plan["revision"],
                "source":"plan","minutes_before":[15]
            }),
        ),
    ]);
    let warning = error(s.write(&desk, "batch", &edit), 409, "deadline_warning").await;
    assert_eq!(warning["step"], 1);
    assert_eq!(s.state(&mobile).await, initial);
    edit["operation_id"] = json!(Uuid::new_v4());
    edit["steps"][1]["arguments"]["confirm_past_due"] = warning["confirm_past_due"].clone();
    let result = ok(s.write(&desk, "batch", &edit)).await;
    assert_eq!(result["undoable"], true);
    let current = s.state(&mobile).await;
    let changed = item(&current, &receipt);
    assert_eq!(changed["title"], "Revised proposal");
    assert_eq!(changed["due"], original["due"]);
    assert_eq!(changed["plans"][0]["alert"], "15");
    assert_eq!(changed["plans"][0]["day"], "2028-03-03");
    assert_eq!(changed["plans"][0]["start"], 900);
    assert_eq!(changed["plans"][0]["minutes"], 60);
    assert_eq!(changed["plans"][0]["revision"], result["seq"]);
    let stale =
        op(json!({"id":plan["id"],"expected_revision":plan["revision"],"day":"2028-03-02"}));
    error(
        s.write(&mobile, "ops/reschedule_session", &stale),
        409,
        "conflict",
    )
    .await;
    let undo_result = ok(s.write(&desk, "undo", &undo(&edit))).await;
    let mut restored = original.clone();
    restored["revision"] = undo_result["seq"].clone();
    restored["plans"][0]["revision"] = undo_result["seq"].clone();
    assert_eq!(item(&s.state(&mobile).await, &receipt), &restored);
    s.stop().await;
}

async fn cli(
    server: &Service,
    token: &str,
    args: &[&str],
    stdin: Option<&Value>,
    success: bool,
) -> (Value, String) {
    let mut cmd = planner(server.dir.path());
    cmd.args(args)
        .env("PLANNER_URL", &server.url)
        .env("PLANNER_TOKEN", token)
        .stderr(Stdio::piped());
    if stdin.is_some() {
        cmd.stdin(Stdio::piped());
    }
    let mut child = cmd.spawn().unwrap();
    if let Some(body) = stdin {
        let mut pipe = child.stdin.take().unwrap();
        pipe.write_all(&serde_json::to_vec(body).unwrap())
            .await
            .unwrap();
    }
    let result = timeout(Duration::from_secs(20), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();
    let stderr = String::from_utf8(result.stderr).unwrap();
    let stdout = String::from_utf8(result.stdout).unwrap();
    assert!(!stderr.contains(token) && !stdout.contains(token));
    assert_eq!(
        result.status.success(),
        success,
        "planner {args:?}: {stderr}"
    );
    (serde_json::from_str(&stdout).unwrap(), stderr)
}
fn has(tools: &Value, name: &str) -> bool {
    tools["tools"]
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["name"] == name)
}

#[tokio::test]
async fn cli_and_http_share_operation_ids_and_check_current_grants_even_on_retries() {
    let (s, first) = Service::start().await;
    let desk = s.pair(&first, "Desk").await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let registration = ok(s.write(&desk, "agents", &json!({"name":"Scheduling"}))).await;
    let token = registration["token"].as_str().unwrap();
    let grant = |preset: &str, tools: &[&str]| {
        s.write(
            &desk,
            "grants",
            &json!({
                "id":registration["id"],"preset":preset,"tools":tools
            }),
        )
    };
    let submit = |args: &Value| s.post("ops/create_task", args).bearer_auth(token);
    let (read, _) = cli(&s, token, &["tools"], None, true).await;
    assert!(has(&read, "list_lists"));
    assert!(!has(&read, "create_task"));
    assert!(!has(&read, "delete_task"));
    error(submit(&task(list, "Denied")), 403, "forbidden").await;
    error(
        s.post("batch", &batch(vec![])).bearer_auth(token),
        403,
        "forbidden",
    )
    .await;
    error(
        s.post("agents", &json!({"name":"Another"}))
            .bearer_auth(token),
        403,
        "forbidden",
    )
    .await;

    ok(grant("write", &[])).await;
    let write = ok(s.get("api/tools").bearer_auth(token)).await;
    assert!(has(&write, "create_task"));
    assert!(!has(&write, "delete_task"));
    let mut args = json!({
        "list_id":list,"title":"CLI title","notes":"Read from stdin\nPreserve Markdown",
        "session":{"day":"2028-01-04","start":"08:00","minutes":45}
    });
    let (created, stderr) = cli(&s, token, &["call", "create_task", "-"], Some(&args), true).await;
    let id = stderr
        .lines()
        .find_map(|l| l.strip_prefix("operation_id "))
        .unwrap();
    args["operation_id"] = json!(id.parse::<Uuid>().unwrap());
    assert_eq!(ok(submit(&args)).await, created);
    assert_eq!(created["overlaps"], json!([]));
    let before = s.state(&desk).await;
    assert_eq!(item(&before, &created)["notes"], args["notes"]);
    let remove = op(json!({"id":created["id"],"expected_revision":created["revision"]}));
    error(
        s.post("ops/delete_task", &remove).bearer_auth(token),
        403,
        "forbidden",
    )
    .await;

    // Narrow the preset dramatically but retain every permission the original
    // request actually used. Its compact receipt must still be recoverable.
    let used = [
        "create_task",
        "schedule_session",
        "list_sessions",
        "list_events",
    ];
    ok(grant("custom", &used)).await;
    assert_eq!(ok(submit(&args)).await, created);
    let current = ok(s.get("api/tools").bearer_auth(token)).await;
    assert_eq!(current["tools"].as_array().unwrap().len(), used.len());
    assert!(!has(&current, "list_lists"));
    // A removed overlap read or a nested write matters even on an exact replay.
    ok(grant("custom", &used[..3])).await;
    error(submit(&args), 403, "grants_changed").await;
    ok(grant(
        "custom",
        &["create_task", "list_sessions", "list_events"],
    ))
    .await;
    error(submit(&args), 403, "grants_changed").await;
    let mut fresh = args.clone();
    fresh["operation_id"] = json!(Uuid::new_v4());
    error(submit(&fresh), 403, "forbidden").await;
    ok(grant("read", &[])).await;
    error(submit(&args), 403, "forbidden").await;
    ok(grant("custom", &used)).await;
    let (retry, _) = cli(&s, token, &["call", "create_task", "-"], Some(&args), true).await;
    assert_eq!(retry, created);
    assert_eq!(s.state(&desk).await, before);
    ok(s.write(&desk, "revoke", &json!({"id":registration["id"]}))).await;
    error(submit(&args), 401, "unauthorized").await;
    let (denied, _) = cli(&s, token, &["tools"], None, false).await;
    assert_eq!(denied["error"]["code"], "unauthorized");
    assert_eq!(s.state(&desk).await, before);
    s.stop().await;
}

#[tokio::test]
async fn agents_find_a_saved_link_and_append_once_while_the_owner_edits_the_note() {
    let (s, first) = Service::start().await;
    let desk = s.pair(&first, "Desk").await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let url = "https://example.test/read?a=1#top";
    let mut create = task(list, "Article");
    create["url"] = json!(url);
    create["notes"] = json!("Original");
    let saved = ok(s.write(&desk, "ops/create_task", &create)).await;
    let registration = ok(s.write(&desk, "agents", &json!({"name":"Reader"}))).await;
    let token = registration["token"].as_str().unwrap();
    let grant = |tools: &[&str]| {
        s.write(
            &desk,
            "grants",
            &json!({"id":registration["id"],"preset":"custom","tools":tools}),
        )
    };
    let append = op(json!({"id":saved["id"],"text":"Found again"}));
    let submit = || s.post("ops/append_note", &append).bearer_auth(token);
    // Read-only is the default.
    error(submit(), 403, "forbidden").await;
    ok(grant(&["list_tasks", "append_note"])).await;

    let (found, _) = cli(
        &s,
        token,
        &["call", "list_tasks", "-"],
        Some(&json!({"url":url})),
        true,
    )
    .await;
    assert_eq!(found["rows"].as_array().unwrap().len(), 1);
    assert_eq!(found["rows"][0]["id"], saved["id"]);
    assert_eq!(found["rows"][0]["notes"], "Original");
    // The owner saves between the agent's read and its append.
    let edit = op(json!({
        "id":saved["id"],"expected_revision":saved["revision"],"title":"Renamed","notes":"Edited"
    }));
    ok(s.write(&desk, "ops/update_task", &edit)).await;
    let receipt = ok(submit()).await;
    assert_eq!(ok(submit()).await, receipt);
    let (retry, _) = cli(
        &s,
        token,
        &["call", "append_note", "-"],
        Some(&append),
        true,
    )
    .await;
    assert_eq!(retry, receipt);
    let state = s.state(&desk).await;
    let row = item(&state, &saved);
    assert_eq!(row["notes"], "Edited\n\nFound again");
    assert_eq!(row["title"], "Renamed");
    assert_eq!(row["url"], url);
    assert_eq!(row["revision"], receipt["revision"]);
    let mut stale = op(json!({"id":saved["id"],"text":"Late"}));
    stale["expected_revision"] = saved["revision"].clone();
    error(
        s.post("ops/append_note", &stale).bearer_auth(token),
        409,
        "conflict",
    )
    .await;
    // The owner moves the task to another page after the agent finds it.
    let revision = item(&s.state(&desk).await, &saved)["revision"].clone();
    let edit = op(json!({"id":saved["id"],"expected_revision":revision,"url":format!("{url}-2")}));
    ok(s.write(&desk, "ops/update_task", &edit)).await;
    let state = s.state(&desk).await;
    let by_link = op(json!({"id":saved["id"],"text":"Wrong page","expected_url":url}));
    error(
        s.post("ops/append_note", &by_link).bearer_auth(token),
        409,
        "conflict",
    )
    .await;
    // Revoking either permission takes effect on the next call.
    ok(grant(&["append_note"])).await;
    error(
        s.post("ops/append_note", &by_link).bearer_auth(token),
        403,
        "forbidden",
    )
    .await;
    error(
        s.post("ops/list_tasks", &json!({"url":url}))
            .bearer_auth(token),
        403,
        "forbidden",
    )
    .await;
    ok(grant(&["list_tasks"])).await;
    error(submit(), 403, "forbidden").await;
    assert_eq!(s.state(&desk).await, state);

    // An owner batch adds the note with one Undo.
    let edit = batch(vec![step(
        "append_note",
        json!({"id":saved["id"],"text":"From phone"}),
    )]);
    assert_eq!(ok(s.write(&desk, "batch", &edit)).await["undoable"], true);
    ok(s.write(&desk, "undo", &undo(&edit))).await;
    assert_eq!(
        item(&s.state(&desk).await, &saved)["notes"],
        "Edited\n\nFound again"
    );
    s.stop().await;
}

#[tokio::test]
async fn unavailable_overlap_info_does_not_depend_on_unused_read_grants() {
    let (s, first) = Service::start().await;
    let desk = s.pair(&first, "Desk").await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let task = ok(s.write(&desk, "ops/create_task", &task(list, "Review notes"))).await;
    for read in ["list_events", "list_sessions"] {
        // Either read permission alone is insufficient to report overlaps.
        // Removing that one unused permission must still allow a safe retry.
        let reg = ok(s.write(
            &desk,
            "agents",
            &json!({
                "name":read,"preset":"custom","tools":["schedule_session",read]
            }),
        ))
        .await;
        let args = op(json!({"task_id":task["id"],"day":"2028-04-04","start":"09:30"}));
        let schedule = || {
            s.post("ops/schedule_session", &args)
                .bearer_auth(reg["token"].as_str().unwrap())
        };
        let original = ok(schedule()).await;
        assert!(original["overlaps"].is_null());
        ok(s.write(
            &desk,
            "grants",
            &json!({
                "id":reg["id"],"preset":"custom","tools":["schedule_session"]
            }),
        ))
        .await;
        assert_eq!(ok(schedule()).await, original);
    }
    assert_eq!(
        item(&s.state(&desk).await, &task)["plans"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    s.stop().await;
}

#[tokio::test]
async fn pairing_reports_oversize_and_invalid_labels_without_consuming_code() {
    let (s, code) = Service::start().await;
    error(
        s.pair_request(&code, &"x".repeat(8193), false),
        413,
        "request_too_large",
    )
    .await;
    error(
        s.pair_request(&code, &"x".repeat(257), false),
        400,
        "invalid_input",
    )
    .await;
    let browser = s.pair(&code, "Desk").await;
    let mut wrong_host = s.get("health").build().unwrap();
    wrong_host.headers_mut().append(
        header::HOST,
        s.url.strip_prefix("http://").unwrap().parse().unwrap(),
    );
    wrong_host
        .headers_mut()
        .append(header::HOST, "other.invalid".parse().unwrap());
    let r = s.http.execute(wrong_host).await.unwrap();
    assert!(matches!(r.status().as_u16(), 400 | 403));
    let body = json!({"operation_id":Uuid::new_v4(),"name":"x".repeat(16*1024*1024)});
    error(
        s.write(&browser, "ops/create_list", &body),
        413,
        "request_too_large",
    )
    .await;
    assert_eq!(
        ok(s.read(&browser, "sync/pull")).await["lists"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    s.stop().await;
}

fn lan_ipv4() -> Ipv4Addr {
    // Selecting a UDP route does not send any packets. On machines without
    // a default route, prefer a locally bound adapter listed by hostname.
    let route = || {
        let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
        socket.connect((Ipv4Addr::new(192, 0, 2, 1), 9)).ok()?;
        let std::net::SocketAddr::V4(addr) = socket.local_addr().ok()? else {
            return None;
        };
        Some(*addr.ip())
    };
    let usable =
        |a: &Ipv4Addr| !a.is_loopback() && !a.is_unspecified() && UdpSocket::bind((*a, 0)).is_ok();
    if let Some(ip) = route().filter(usable) {
        return ip;
    }
    if let Ok(output) = std::process::Command::new("hostname").arg("-I").output()
        && let Some(ip) = String::from_utf8_lossy(&output.stdout)
            .split_whitespace()
            .filter_map(|s| s.parse().ok())
            .find(usable)
    {
        return ip;
    }
    eprintln!(
        "No non-loopback IPv4 address available. Exercising wildcard listener via localhost."
    );
    Ipv4Addr::LOCALHOST
}

// Probe a separate wildcard TCP listener first. Some isolated build
// environments assign an adapter address but block TCP access to it.
// Never fall back as a result of a Planner connection or HTTP failure.
async fn lan_transport(ip: Ipv4Addr) -> Ipv4Addr {
    if ip.is_loopback() {
        return ip;
    }
    let probe = tokio::net::TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0))
        .await
        .unwrap();
    let port = probe.local_addr().unwrap().port();
    match timeout(
        Duration::from_secs(1),
        tokio::net::TcpStream::connect((ip, port)),
    )
    .await
    {
        Ok(Ok(_)) => {
            eprintln!("LAN test using a non-loopback IPv4 interface");
            ip
        }
        failed => {
            eprintln!(
                "Non-loopback TCP preflight failed ({failed:?}). Testing the LAN Host and Origin on the wildcard listener via loopback."
            );
            Ipv4Addr::LOCALHOST
        }
    }
}

#[tokio::test]
async fn lan_http_accepts_matching_numeric_host_and_origin_only() {
    let address = lan_ipv4();
    let (s, first) = Service::listen(Ipv4Addr::UNSPECIFIED, lan_transport(address).await).await;
    let port = s
        .url
        .strip_prefix("http://")
        .unwrap()
        .parse::<SocketAddrV4>()
        .unwrap()
        .port();
    let authority = format!("{address}:{port}");
    let origin = format!("http://{authority}");
    let unrelated = format!("unrelated.invalid:{port}");
    let other_origin = format!("http://{unrelated}");
    let pair = || s.pair_request(&first, "Desk", false);
    error(
        pair()
            .header(header::HOST, &unrelated)
            .header(header::ORIGIN, &other_origin),
        403,
        "forbidden",
    )
    .await;
    error(
        pair()
            .header(header::HOST, &authority)
            .header(header::ORIGIN, &other_origin),
        403,
        "forbidden",
    )
    .await;
    let paired = response(
        pair()
            .header(header::HOST, &authority)
            .header(header::ORIGIN, &origin),
        200,
    )
    .await;
    let desktop = Device {
        cookie: cookie(&paired),
        id: paired.json::<Value>().await.unwrap()["id"].clone(),
    };
    let proper = s
        .read(&desktop, "access")
        .header(header::HOST, &authority)
        .header(header::ORIGIN, &origin);
    assert_eq!(ok(proper).await["current"], desktop.id);
    error(
        s.read(&desktop, "sync/pull")
            .header(header::HOST, &unrelated),
        403,
        "forbidden",
    )
    .await;
    error(
        s.read(&desktop, "sync/pull")
            .header(header::ORIGIN, other_origin),
        403,
        "forbidden",
    )
    .await;
    s.stop().await;
}

#[tokio::test]
async fn revoking_phone_ends_its_webview_stream_and_native_alarm_access() {
    let (s, first) = Service::listen(Ipv4Addr::UNSPECIFIED, lan_transport(lan_ipv4()).await).await;
    let desktop = s.pair(&first, "Desk").await;
    let grant = ok(s.write(&desktop, "codes", &json!({}))).await;
    let paired = ok(s.pair_request(grant["code"].as_str().unwrap(), "Phone", true)).await;
    let token = paired["token"].as_str().unwrap();
    let session = || {
        s.post("session", &json!({}))
            .bearer_auth(token)
            .header("x-planner", "1")
    };
    let webview = Device {
        id: paired["id"].clone(),
        cookie: cookie(&response(session(), 200).await),
    };
    let initial = s.state(&webview).await;
    let mut events = s.changes(&webview).await;
    events.expect(&initial["seq"].to_string()).await;
    let tomorrow = chrono::Utc::now().date_naive().succ_opt().unwrap();
    let appointment = op(json!({
        "list_id":initial["lists"][0]["id"],"title":"Appointment",
        "day":tomorrow,"start":"09:00"
    }));
    let receipt = ok(s.write(&desktop, "ops/create_event", &appointment)).await;
    events.expect(&receipt["revision"].to_string()).await;
    let alarms = || s.get("api/alarms").bearer_auth(token);
    let scheduled = ok(alarms()).await;
    assert_eq!(scheduled["alarms"][0]["item_id"], receipt["id"]);
    ok(s.write(&desktop, "revoke", &json!({"id":webview.id}))).await;
    events.expect("revoked").await;
    assert!(events.next().await.is_none());
    error(alarms(), 401, "unauthorized").await;
    error(session(), 401, "unauthorized").await;
    for endpoint in ["sync/events", "sync/info", "sync/pull", "alarms"] {
        error(s.read(&webview, endpoint), 401, "unauthorized").await;
    }
    let retained = s.state(&desktop).await;
    assert_eq!(item(&retained, &receipt)["title"], "Appointment");
    s.stop().await;
}

#[tokio::test]
async fn pairing_a_replacement_phone_downloads_the_same_upcoming_schedule() {
    let (service, first) = Service::start().await;
    let desktop = service.pair(&first, "Desk").await;
    let list = service.state(&desktop).await["lists"][0]["id"].clone();
    let phone = async |name: &str| {
        let grant = ok(service.write(&desktop, "codes", &json!({}))).await;
        ok(service.pair_request(grant["code"].as_str().unwrap(), name, true)).await
    };
    let old = phone("Original").await;
    let today = chrono::Utc::now().date_naive();
    for (name, days) in [("Next day", 1), ("Next year", 365)] {
        let day = today + chrono::Duration::days(days);
        ok(service.write(
            &desktop,
            "ops/create_event",
            &op(json!({
                "title":name, "list_id":list, "day":day, "start":"09:00"
            })),
        ))
        .await;
    }
    let alarms = |device: &Value| {
        service
            .get("api/alarms")
            .bearer_auth(device["token"].as_str().unwrap())
    };
    let original = ok(alarms(&old)).await;
    let replacement = phone("Replacement").await;
    let downloaded = ok(alarms(&replacement)).await;
    assert_eq!(original["alarms"], downloaded["alarms"]);
    assert_eq!(downloaded["alarms"].as_array().unwrap().len(), 1);
    assert_eq!(downloaded["alarms"][0]["title"], "Next day");
    assert_eq!(
        service.state(&desktop).await["items"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    ok(service.write(&desktop, "revoke", &json!({"id":old["id"]}))).await;
    error(alarms(&old), 401, "unauthorized").await;
    assert_eq!(ok(alarms(&replacement)).await["alarms"], original["alarms"]);
    service.stop().await;
}
