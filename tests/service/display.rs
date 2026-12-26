use super::*;

async fn window(s: &Service, owner: &Device) -> Events {
    let mut events = Events {
        res: response(s.read(owner, "sync/events?display=5"), 200).await,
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
            "name":"Guide","preset":"custom","tools":["show_on_device","list_lists"]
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
    let show = || s.post("ops/show_on_device", &args).bearer_auth(bearer);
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
    let show = |args: &Value| s.post("ops/show_on_device", args).bearer_auth(bearer);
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
        &json!({"id":credential["id"],"preset":"custom","tools":["show_on_device"]}),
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

async fn grants(s: &Service, owner: &Device, credential: &Value, tools: &[&str]) {
    ok(s.write(
        owner,
        "grants",
        &json!({
            "id":credential["id"], "preset":"custom", "tools":tools
        }),
    ))
    .await;
}

async fn offer(
    s: &Service,
    owner: &Device,
    events: &mut Events,
    request: RequestBuilder,
) -> (String, Value) {
    let receive = async {
        let id = events.next().await.unwrap();
        let reply = ok(s.write(
            owner,
            "display",
            &json!({"request_id":id, "action":"offer"}),
        ))
        .await;
        (id, reply["target"].clone())
    };
    let (result, offered) = tokio::join!(ok(request), receive);
    assert_eq!(result["status"], "offered");
    offered
}

#[tokio::test]
async fn checklist_offers_recheck_the_task_and_its_read_grant() {
    let (s, desk, _) = Service::owners().await;
    let credential = agent(&s, &desk).await;
    let tools = &["show_on_device", "get_task"];
    grants(&s, &desk, &credential, tools).await;
    let bearer = credential["token"].as_str().unwrap();
    let show = |args: &Value| s.post("ops/show_on_device", args).bearer_auth(bearer);
    let open = |id: &str| s.write(&desk, "display", &json!({"request_id":id,"action":"open"}));

    let list = &s.state(&desk).await["lists"][0]["id"];
    let mut create = task(list, "Packing");
    create["checklist"] = json!([{"title":"Passport"}]);
    let saved = ok(s.write(&desk, "ops/create_task", &create)).await;
    let args = || op(json!({"screen":"checklist","task_id":saved["id"]}));
    let before = s.state(&desk).await;
    let mut events = window(&s, &desk).await;
    let first = args();
    let (id, target) = offer(&s, &desk, &mut events, show(&first)).await;
    assert_eq!(
        target,
        json!({"screen":"checklist","task_id":saved["id"],"seq":before["seq"]})
    );
    assert_eq!(s.state(&desk).await, before);
    grants(&s, &desk, &credential, &["show_on_device"]).await;
    assert_eq!(ok(open(&id)).await, json!({"target":null}));
    error(show(&first), 403, "grants_changed").await;

    grants(&s, &desk, &credential, tools).await;
    let second = args();
    let (id, _) = offer(&s, &desk, &mut events, show(&second)).await;
    let remove = op(json!({"id":saved["id"],"expected_revision":saved["revision"]}));
    ok(s.write(&desk, "ops/delete_task", &remove)).await;
    assert_eq!(ok(open(&id)).await, json!({"target":null}));
    assert_eq!(ok(show(&second)).await["status"], "unavailable");
    error(show(&args()), 404, "not_found").await;
    s.stop().await;
}

#[tokio::test]
async fn custom_filter_sends_only_resolved_rules_and_never_retargets_a_pending_offer() {
    let (s, desk, _) = Service::owners().await;
    let credential = agent(&s, &desk).await;
    grants(
        &s,
        &desk,
        &credential,
        &["show_on_device", "list_lists", "list_tags"],
    )
    .await;
    let show = |args: &Value| {
        s.post("ops/show_on_device", args)
            .bearer_auth(credential["token"].as_str().unwrap())
    };
    let add =
        async |path: &str, name: &str| ok(s.write(&desk, path, &op(json!({"name":name})))).await;
    let work = add("ops/create_list", "Daily").await;
    let travel = add("ops/create_list", "Holiday Travel").await;
    let calls = add("ops/create_tag", "Calls").await;
    let weekend = add("ops/create_tag", "Weekend").await;
    let errands = add("ops/create_tag", "Errands").await;
    let before = s.state(&desk).await;
    let mut events = window(&s, &desk).await;
    let args = op(json!({
        "screen":"lists", "list":"Daily", "tag":calls["id"], "query":" Paperwork ", "status":"all",
        "filter":{
            "lists":["daily",travel["id"]], "tags_all":["#calls"], "tags_any":[weekend["id"]], "tags_none":["Errands"],
            "focus":true, "overdue":true, "due_within_days":0, "no_upcoming":true, "recurring":true, "no_estimate":true,"has_time_slot":false
        }
    }));
    let (id, target) = offer(&s, &desk, &mut events, show(&args)).await;
    assert_eq!(
        target,
        json!({
            "screen":"lists", "seq":before["seq"], "list_id":work["id"], "tag_id":calls["id"],
            "query":"Paperwork", "status":"all",
            "filter":{
                "lists":[work["id"],travel["id"]], "exclude_lists":[],
                "tags_all":[calls["id"]], "tags_any":[weekend["id"]], "tags_none":[errands["id"]],
                "focus":true,"overdue":true,"due_within_days":0,"no_upcoming":true,"untagged":false,"recurring":true,
                "min_estimate_minutes":null,"max_estimate_minutes":null,"no_estimate":true,"has_time_slot":false
            }
        })
    );
    assert_eq!(s.state(&desk).await, before);
    let mut changed = args.clone();
    changed["filter"]["focus"] = json!(false);
    error(show(&changed), 409, "operation_mismatch").await;

    let open = || s.write(&desk, "display", &json!({"request_id":id,"action":"open"}));
    let renamed = ok(s.write(
        &desk,
        "ops/rename_tag",
        &op(json!({
            "id":errands["id"],"expected_revision":errands["revision"],"name":"Trips"
        })),
    ))
    .await;
    add("ops/create_tag", "Errands").await;
    assert_eq!(ok(open()).await["target"], target);
    ok(s.write(
        &desk,
        "ops/delete_tag",
        &op(json!({
            "id":errands["id"],"expected_revision":renamed["revision"]
        })),
    ))
    .await;
    assert_eq!(ok(open()).await, json!({"target":null}));
    assert_eq!(ok(show(&args)).await["status"], "unavailable");
    s.stop().await;
}

#[tokio::test]
async fn only_compatible_windows_receive_filter_requests_and_grants_are_rechecked() {
    let (s, desk, phone) = Service::owners().await;
    let credential = agent(&s, &desk).await;
    let show = |args: &Value| {
        s.post("ops/show_on_device", args)
            .bearer_auth(credential["token"].as_str().unwrap())
    };
    let work = ok(s.write(&desk, "ops/create_list", &op(json!({"name":"Work"})))).await;
    let filter = json!({"screen":"day","date":"2032-01-01","has_time_slot":false,"filter":{"exclude_lists":["Work"],"max_estimate_minutes":10}});
    // A version-four client would silently drop a time-slot rule in a custom filter.
    let mut old = Events {
        res: response(s.read(&phone, "sync/events?display=4"), 200).await,
        pending: String::new(),
    };
    old.next().await.unwrap().parse::<i64>().unwrap();
    assert_eq!(ok(show(&op(filter.clone()))).await["status"], "unavailable");
    let mut events = window(&s, &desk).await;
    let args = op(filter);
    let (id, target) = offer(&s, &desk, &mut events, show(&args)).await;
    assert_eq!(target["has_time_slot"], false);
    assert_eq!(
        target["filter"],
        json!({
            "lists":[], "exclude_lists":[work["id"]], "tags_all":[], "tags_any":[], "tags_none":[],
            "focus":false, "overdue":false, "due_within_days":null, "no_upcoming":false, "untagged":false, "recurring":false,
            "min_estimate_minutes":null, "max_estimate_minutes":10, "no_estimate":false, "has_time_slot":null
        })
    );
    grants(&s, &desk, &credential, &["show_on_device"]).await;
    error(show(&args), 403, "grants_changed").await;
    let open = |request: &str| {
        s.write(
            &desk,
            "display",
            &json!({"request_id":request,"action":"open"}),
        )
    };
    assert_eq!(ok(open(&id)).await, json!({"target":null}));
    // A lost read grant also invalidates an untagged-only filter.
    grants(&s, &desk, &credential, &["show_on_device", "list_tags"]).await;
    let args = op(json!({"screen":"calendar","filter":{"untagged":true}}));
    let (id, target) = offer(&s, &desk, &mut events, show(&args)).await;
    assert_eq!(target["filter"]["untagged"], true);
    grants(&s, &desk, &credential, &["show_on_device"]).await;
    error(show(&args), 403, "grants_changed").await;
    assert_eq!(ok(open(&id)).await, json!({"target":null}));
    s.stop().await;
}

#[tokio::test]
async fn filter_validation_checks_grants_before_any_lookup_and_rejects_conflicting_rules() {
    let (s, desk, _) = Service::owners().await;
    let credential = agent(&s, &desk).await;
    let show = |args: Value| {
        s.post("ops/show_on_device", &op(args))
            .bearer_auth(credential["token"].as_str().unwrap())
    };
    let tag = ok(s.write(&desk, "ops/create_tag", &op(json!({"name":"Calls"})))).await;
    let daily = ok(s.write(&desk, "ops/create_list", &op(json!({"name":"Daily"})))).await;
    error(
        show(json!({"screen":"lists","list":"missing","filter":{"tags_any":["Calls"]}})),
        403,
        "forbidden",
    )
    .await;
    grants(&s, &desk, &credential, &["show_on_device"]).await;
    for args in [
        json!({"screen":"calendar","has_time_slot":true}),
        json!({"screen":"day","has_time_slot":true,"filter":{"has_time_slot":false}}),
        json!({"screen":"lists","has_time_slot":false}),
        json!({"screen":"day","section":"due","has_time_slot":false}),
    ] {
        error(show(args), 400, "invalid_input").await;
    }
    assert_eq!(
        ok(show(json!({"screen":"day","has_time_slot":true}))).await["status"],
        "unavailable"
    );
    for filter in [
        json!({"lists":["unknown"]}),
        json!({"exclude_lists":["Daily"]}),
        json!({"tags_any":["unknown"]}),
        json!({"tags_all":[tag["id"]]}),
        json!({"tags_none":["Calls"]}),
        json!({"untagged":true}),
    ] {
        error(
            show(json!({"screen":"day","filter":filter})),
            403,
            "forbidden",
        )
        .await;
    }
    assert_eq!(
        ok(show(
            json!({"screen":"day","filter":{"due_within_days":366}})
        ))
        .await["status"],
        "unavailable"
    );
    grants(
        &s,
        &desk,
        &credential,
        &[
            "show_on_device",
            "list_lists",
            "list_tags",
            "list_views",
            "get_task",
        ],
    )
    .await;
    for filter in [
        json!({}),
        json!({"focus":false,"tags_none":[]}),
        json!({"future_field":true,"focus":true}),
        json!({"all_lists":true}),
        json!({"focus":true,"lists":[]}),
        json!({"due_within_days":367}),
        json!({"no_estimate":false}),
        json!({"no_estimate":true,"min_estimate_minutes":1}),
        json!({"no_estimate":true,"max_estimate_minutes":30}),
        json!({"min_estimate_minutes":11,"max_estimate_minutes":10}),
        json!({"min_estimate_minutes":0}),
        json!({"max_estimate_minutes":1441}),
        json!({"lists":["Inbox"],"exclude_lists":["Daily"]}),
        json!({"exclude_lists":["Inbox","Daily"]}),
        json!({"lists":[daily["id"],"Daily"]}),
        json!({"tags_all":["calls"],"tags_none":[tag["id"]]}),
        json!({"untagged":true,"tags_any":["Calls"]}),
    ] {
        error(
            show(json!({"screen":"lists","filter":filter})),
            400,
            "invalid_input",
        )
        .await;
    }
    for args in [
        json!({"screen":"task","task_id":Uuid::new_v4(),"filter":{"focus":true}}),
        json!({"screen":"lists","view":"Everything","filter":{"focus":true}}),
        json!({"screen":"calendar","list":"Inbox","filter":{"lists":["Daily"]}}),
        json!({"screen":"day","list":daily["id"],"filter":{"exclude_lists":["Daily"]}}),
        json!({"screen":"lists","tag":"Calls","filter":{"untagged":true}}),
        json!({"screen":"lists","tag":tag["id"],"filter":{"tags_none":["Calls"]}}),
    ] {
        error(show(args), 400, "invalid_input").await;
    }
    for filter in [
        json!({"tags_none":["missing"]}),
        json!({"exclude_lists":[Uuid::new_v4()]}),
    ] {
        error(
            show(json!({"screen":"lists","filter":filter})),
            404,
            "not_found",
        )
        .await;
    }
    // Losing the only eligible list while the owner is considering the request invalidates it.
    let mut events = window(&s, &desk).await;
    let (id, _) = offer(
        &s,
        &desk,
        &mut events,
        show(json!({"screen":"lists","filter":{"exclude_lists":["Inbox"]}})),
    )
    .await;
    ok(s.write(
        &desk,
        "ops/delete_list",
        &op(json!({"id":daily["id"],"expected_revision":daily["revision"]})),
    ))
    .await;
    assert_eq!(
        ok(s.write(&desk, "display", &json!({"request_id":id,"action":"open"}))).await,
        json!({"target":null})
    );
    s.stop().await;
}
