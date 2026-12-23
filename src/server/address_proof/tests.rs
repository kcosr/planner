use super::*;
use crate::{auth, db::Database};
use reqwest::{Client, RequestBuilder};
use serde_json::{Value, json};
use tokio::net::TcpListener;

#[test]
fn android_vectors_cover_both_directions_and_the_entire_revision() {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../android/app/src/test/resources/address-proof.json"
    ))
    .unwrap();
    let hash = auth::hash(vectors["token"].as_str().unwrap());
    let request: Challenge = serde_json::from_value(vectors["request"].clone()).unwrap();
    for expected in [&vectors["active"], &vectors["revoked"]] {
        let reply = request
            .answer(
                Some(&hash),
                expected["epoch"].as_str().unwrap(),
                expected["seq"].as_i64().unwrap(),
                expected["revoked"].as_bool().unwrap(),
            )
            .unwrap();
        assert_eq!(&json!(reply), expected);
    }
}

fn signed(id: &Value, token: &str, issued_at: i64) -> Value {
    let request = Challenge {
        device_id: serde_json::from_value(id.clone()).unwrap(),
        nonce: rand::random(),
        issued_at,
        proof: [0; 32],
    };
    let kdf = Hkdf::from_prk(&auth::hash(token)).unwrap();
    let mac = request.mac(&kdf, REQUEST);
    json!({
        "device_id": id, "nonce": hex::encode(request.nonce),
        "issued_at": issued_at, "proof": hex::encode(mac.finalize().into_bytes())
    })
}

async fn ok(request: RequestBuilder) -> Value {
    let response = request.send().await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    response.json().await.unwrap()
}

async fn denied(request: RequestBuilder) -> String {
    let response = request.send().await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    response.text().await.unwrap()
}

#[tokio::test]
async fn only_a_fresh_native_challenge_can_learn_registration_and_history() {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.sqlite"), chrono_tz::UTC)
        .await
        .unwrap();
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = socket.local_addr().unwrap();
    let router = Service::new(db.clone(), addr, None).unwrap().router();
    let server = tokio::spawn(async move { axum::serve(socket, router).await.unwrap() });
    let http = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let api = format!("http://{addr}/api");
    let post = |path: &str| http.post(format!("{api}/{path}")).header("X-Planner", "1");
    let verify = |body: &Value| post("sync/verify").json(body);

    let code = auth::issue(&mut db.pool.acquire().await.unwrap())
        .await
        .unwrap()
        .code;
    let device = ok(post("pair").json(&json!({"native":true,"name":"Phone","code":code}))).await;
    let id = &device["id"];
    let token = device["token"].as_str().unwrap();
    // Creating a linked browser session doesn't turn its web cookie into a proof key.
    let session = post("session")
        .bearer_auth(token)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    let cookie = session.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let web = cookie.split_once('=').unwrap().1;
    let agent = ok(post("agents")
        .bearer_auth(token)
        .json(&json!({"name":"Test"})))
    .await;

    let now = Utc::now().timestamp();
    let raw = signed(id, token, now);
    let missing = signed(&json!(Uuid::new_v4()), token, now);
    let denial = denied(verify(&missing)).await;
    assert!(!denial.contains("epoch") && !denial.contains("revoked") && !denial.contains("seq"));
    let mut changed = raw.clone();
    changed["nonce"] = json!(hex::encode([7; 32]));
    let mut extra = raw.clone();
    extra["unexpected"] = json!(true);
    for attempt in [
        verify(&changed),
        verify(&extra),
        verify(&signed(id, "wrong", now)),
        verify(&signed(id, token, now - 350)),
        verify(&signed(id, token, now + 350)),
        verify(&signed(id, web, now)),
        verify(&signed(&agent["id"], agent["token"].as_str().unwrap(), now)),
        verify(&raw).header(header::COOKIE, cookie),
        verify(&raw).bearer_auth(token),
        verify(&raw).header(header::ORIGIN, format!("http://{addr}")),
    ] {
        assert_eq!(denied(attempt).await, denial);
    }
    let oversized = verify(&json!({"nonce":"0".repeat(1024)}))
        .send()
        .await
        .unwrap();
    assert_eq!(oversized.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let wrong_host = verify(&raw)
        .header(header::HOST, "other.invalid")
        .send()
        .await
        .unwrap();
    assert_eq!(wrong_host.status(), StatusCode::FORBIDDEN);

    // Read the current head, including a change committed after pairing.
    ok(post("ops/create_list")
        .header(header::COOKIE, cookie)
        .json(&json!({"name":"Work","operation_id":Uuid::new_v4()})))
    .await;
    let active = verify(&raw).send().await.unwrap();
    assert_eq!(active.status(), StatusCode::OK);
    assert!(!active.headers().contains_key(header::SET_COOKIE));
    assert_eq!(active.headers()[header::CACHE_CONTROL], "private, no-store");
    let state: Value = active.json().await.unwrap();
    let info = ok(http.get(format!("{api}/sync/info")).bearer_auth(token)).await;
    assert!(info["seq"].as_i64().unwrap() > 1);
    assert_eq!(state.as_object().unwrap().len(), 4);
    assert_eq!(state["epoch"], info["epoch"]);
    assert_eq!(state["seq"], info["seq"]);
    assert_eq!(state["revoked"], false);
    assert_eq!(denied(verify(&raw)).await, denial);

    ok(post("revoke").bearer_auth(token).json(&json!({"id":id}))).await;
    let fresh = || verify(&signed(id, token, Utc::now().timestamp()));
    let after = ok(fresh()).await;
    assert_eq!(after["revoked"], true);
    assert_eq!(after["epoch"], info["epoch"]);
    assert_eq!(denied(verify(&signed(id, "wrong", now))).await, denial);

    db.restored().await.unwrap();
    let restored = ok(fresh()).await;
    assert_eq!(restored["revoked"], true);
    assert_ne!(restored["epoch"], info["epoch"]);
    assert_eq!(restored["seq"], info["seq"]);
    server.abort();
}

#[test]
fn rejected_checks_also_count_towards_the_shared_rate_limit() {
    let checks = Checks::default();
    for _ in 0..MAX_ATTEMPTS {
        checks.clone().admit().unwrap();
    }
    let error = checks.admit().unwrap_err();
    assert_eq!(error.code, "rate_limited");
    assert!(error.retryable);
    checks.0.lock().unwrap().attempts[0] = Instant::now() - WINDOW;
    checks.admit().unwrap();
}
