use super::*;

async fn window(s: &Service, owner: &Device) -> Events {
    let mut events = Events {
        res: response(s.read(owner, "sync/events?display=1"), 200).await,
        pending: String::new(),
    };
    events.next().await.unwrap().parse::<i64>().unwrap();
    events
}

async fn agent(s: &Service, owner: &Device) -> Value {
    ok(s.write(
        owner,
        "agents",
        &json!({
            "name":"Guide","preset":"custom","tools":["show_view","list_lists"]
        }),
    ))
    .await
}

#[tokio::test]
async fn live_display_is_bound_to_one_window_and_deduplicated_across_retries() {
    let (s, desk, phone) = Service::owners().await;
    let credential = agent(&s, &desk).await;
    let bearer = credential["token"].as_str().unwrap();
    let args = json!({"operation_id":Uuid::new_v4(),"screen":"day","date":"2032-01-01"});
    let show = || s.post("ops/show_view", &args).bearer_auth(bearer);
    let start = s.state(&desk).await;
    let mut other = window(&s, &desk).await;
    let mut target = window(&s, &desk).await;
    let receive = async {
        let id = target.next().await.unwrap();
        Uuid::parse_str(&id).unwrap();
        let open = json!({"request_id":id,"action":"open"});
        // A different pairing can't claim it, even with the exact hint.
        assert_eq!(
            ok(s.write(&phone, "display", &open)).await,
            json!({"target":null})
        );
        error(
            s.post("display", &open).bearer_auth(bearer),
            403,
            "forbidden",
        )
        .await;
        let place = ok(s.write(&desk, "display", &open)).await;
        assert_eq!(
            place["target"],
            json!({"screen":"day","date":"2032-01-01","seq":start["seq"]})
        );
        ok(s.write(
            &desk,
            "display",
            &json!({"request_id":id,"action":"opened"}),
        ))
        .await;
        assert!(ok(s.write(&desk, "display", &open)).await["target"].is_null());
    };
    let (one, two, ()) = tokio::join!(ok(show()), ok(show()), receive);
    assert_eq!(one["status"], "opened");
    assert_eq!(one, two);
    assert_eq!(ok(show()).await, one);
    assert_eq!(s.state(&desk).await, start);
    // A real plan edit reaches both streams with no intervening replay.
    ok(s.write(
        &desk,
        "ops/create_list",
        &json!({"operation_id":Uuid::new_v4(),"name":"Next"}),
    ))
    .await;
    let seq = s.state(&desk).await["seq"].to_string();
    target.expect(&seq).await;
    other.expect(&seq).await;
    s.stop().await;
}

#[tokio::test]
async fn an_offer_rechecks_grants_and_an_offline_request_cannot_jump_on_reconnect() {
    let (s, desk, _) = Service::owners().await;
    let credential = agent(&s, &desk).await;
    let bearer = credential["token"].as_str().unwrap();
    let show = |args: &Value| s.post("ops/show_view", args).bearer_auth(bearer);
    let offline = json!({"operation_id":Uuid::new_v4(),"screen":"calendar"});
    let mut ordinary = s.changes(&desk).await;
    ordinary.next().await.unwrap();
    assert_eq!(ok(show(&offline)).await["status"], "unavailable");
    let mut events = window(&s, &desk).await;
    assert_eq!(ok(show(&offline)).await["status"], "unavailable");
    let args =
        json!({"operation_id":Uuid::new_v4(),"screen":"lists","list":"Inbox","device":desk.id});
    let receive = async {
        let id = events.next().await.unwrap();
        let available =
            ok(s.write(&desk, "display", &json!({"request_id":id,"action":"offer"}))).await;
        assert_eq!(available["target"]["screen"], "lists");
        id
    };
    let (reply, id) = tokio::join!(ok(show(&args)), receive);
    assert_eq!(reply["status"], "offered");
    ok(s.write(
        &desk,
        "grants",
        &json!({"id":credential["id"],"preset":"custom","tools":["show_view"]}),
    ))
    .await;
    let open = json!({"request_id":id,"action":"open"});
    assert_eq!(
        ok(s.write(&desk, "display", &open)).await,
        json!({"target":null})
    );
    error(show(&args), 403, "grants_changed").await;
    s.stop().await;
}
