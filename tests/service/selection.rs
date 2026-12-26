//! A device reports selections over HTTP independently of plan changes and display offers.
use super::*;

const ACCESS: &[&str] = &["get_selection", "list_tasks"];

async fn agent(s: &Service, owner: &Device, tools: &[&str]) -> Value {
    let args = json!({"name":"Assistant","preset":"custom","tools":tools});
    ok(s.write(owner, "agents", &args)).await
}

async fn grant(s: &Service, owner: &Device, credential: &Value, tools: &[&str]) {
    let args = json!({"id":credential["id"],"preset":"custom","tools":tools});
    ok(s.write(owner, "grants", &args)).await;
}

fn read(s: &Service, credential: &Value, args: Value) -> RequestBuilder {
    s.post("ops/get_selection", &args)
        .bearer_auth(credential["token"].as_str().unwrap())
}

async fn window(s: &Service, owner: &Device) -> Events {
    Events {
        res: response(s.read(owner, "sync/events?display=3&selection=1"), 200).await,
        pending: String::new(),
    }
}

// The stream also carries the initial plan revision and any later updates.
async fn hint(events: &mut Events) -> String {
    loop {
        let data = events.next().await.unwrap();
        if data.parse::<i64>().is_err() {
            return data;
        }
    }
}

async fn source(events: &mut Events) -> Uuid {
    hint(events).await.parse().unwrap()
}

async fn report(s: &Service, device: &Device, body: Value) {
    assert_eq!(ok(s.write(device, "selection", &body)).await, json!({}));
}

async fn expired(s: &Service, device: &Device, body: Value) {
    error(
        s.write(device, "selection", &body),
        409,
        "selection_expired",
    )
    .await;
}

#[tokio::test]
async fn live_selection_is_bound_to_the_current_window_and_each_read_needs_a_new_reply() {
    let (s, desk, mobile) = Service::owners().await;
    let credential = agent(&s, &desk, ACCESS).await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let a = ok(s.write(&desk, "ops/create_task", &task(list, "One"))).await;
    let b = ok(s.write(&desk, "ops/create_task", &task(list, "Two"))).await;
    let before = s.state(&desk).await;
    let mut first = window(&s, &desk).await;
    let old = source(&mut first).await;
    let mut active = window(&s, &desk).await;
    let current = source(&mut active).await;
    assert_ne!(old, current);

    let answer = async {
        let request_id = hint(&mut active).await;
        let mut reply = json!({
            "source":current, "action":"reply", "sequence":1, "request_id":request_id,
            "tasks":[], "after":before["seq"]
        });
        // A second read must not reuse a reply already in transit for the first.
        let overlapping = ok(read(&s, &credential, json!({"device":desk.id}))).await;
        assert_eq!(overlapping["status"], "unavailable");
        assert_eq!(overlapping["tasks"], json!([]));
        // Knowing the current hint doesn't let another pairing or an older window answer.
        expired(&s, &mobile, reply.clone()).await;
        reply["source"] = json!(old);
        expired(&s, &desk, reply.clone()).await;
        reply["source"] = json!(current);
        reply["tasks"] = json!([b["id"], a["id"]]);
        reply["hidden_count"] = json!(1);
        report(&s, &desk, reply).await;
        request_id
    };
    let (result, previous) = tokio::join!(ok(read(&s, &credential, json!({}))), answer);
    assert_eq!(result["status"], "live");
    assert_eq!(result["device"]["id"], desk.id);
    assert_eq!(result["hidden_count"], 1);
    let rows = result["tasks"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["task_id"], b["id"]);
    assert_eq!(rows[0]["title"], "Two");
    assert_eq!(rows[1]["task_id"], a["id"]);
    assert_eq!(rows[1]["revision"], a["revision"]);

    let empty = async {
        let next = hint(&mut active).await;
        assert_ne!(next, previous);
        for (request, tasks) in [(previous, json!([b["id"]])), (next, json!([]))] {
            report(
                &s,
                &desk,
                json!({
                    "source":current,"action":"reply","sequence":2,"request_id":request,
                    "tasks":tasks,"after":before["seq"]
                }),
            )
            .await;
        }
    };
    let (result, ()) = tokio::join!(ok(read(&s, &credential, json!({"device":"Desk"}))), empty);
    assert_eq!(result["status"], "empty");
    assert_eq!(result["tasks"], json!([]));
    assert_eq!(s.state(&desk).await, before);
    s.stop().await;
}

#[tokio::test]
async fn departure_after_stream_close_is_per_device_and_superseded_on_return() {
    let (s, desk, mobile) = Service::owners().await;
    let credential = agent(&s, &desk, ACCESS).await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let a = ok(s.write(&desk, "ops/create_task", &task(list, "Desk task"))).await;
    let b = ok(s.write(&desk, "ops/create_task", &task(list, "Phone task"))).await;
    let leave = |source, sequence, t: &Value| {
        json!({
            "source":source, "action":"leave","sequence":sequence, "tasks":[t["id"]],"after":b["revision"]
        })
    };
    let mut desktop = window(&s, &desk).await;
    let first = source(&mut desktop).await;
    report(&s, &desk, leave(first, 1, &a)).await;
    let mut phone = window(&s, &mobile).await;
    let second = source(&mut phone).await;
    drop(phone);
    report(&s, &mobile, leave(second, 2, &b)).await;
    report(&s, &mobile, leave(second, 1, &a)).await;
    let ask = ok(read(&s, &credential, json!({}))).await;
    assert_eq!(ask["status"], "choose_device");
    assert_eq!(ask["tasks"], json!([]));
    assert_eq!(ask["choices"].as_array().unwrap().len(), 2);
    let selected = ok(read(&s, &credential, json!({"device":mobile.id}))).await;
    assert_eq!(selected["status"], "departed");
    assert_eq!(selected["tasks"][0]["task_id"], b["id"]);
    let repeated = ok(read(&s, &credential, json!({"device":"Mobile"}))).await;
    assert_eq!(repeated["confirm"], true);

    // A fresh phone session withdraws the old report and rejects late messages from it.
    let mut reopened = window(&s, &mobile).await;
    let third = source(&mut reopened).await;
    assert_ne!(second, third);
    expired(&s, &mobile, leave(second, 3, &b)).await;
    let empty = async {
        let id = hint(&mut reopened).await;
        report(
            &s,
            &mobile,
            json!({
                "source":third, "action":"reply","sequence":1,"request_id":id,"tasks":[]
            }),
        )
        .await;
    };
    let (selected, ()) = tokio::join!(ok(read(&s, &credential, json!({}))), empty);
    assert_eq!(selected["device"]["id"], desk.id);
    assert_eq!(selected["tasks"][0]["task_id"], a["id"]);
    // The other device was in use more recently. Its empty selection must
    // not silently redirect "move these" to an old desktop selection.
    assert_eq!(selected["confirm"], true);

    // A focus change in a window with its stream still open can withdraw the report too.
    report(
        &s,
        &desk,
        json!({"source":first,"action":"return","sequence":3,"tasks":[]}),
    )
    .await;
    report(&s, &desk, leave(first, 2, &a)).await;
    let empty = async {
        let id = hint(&mut desktop).await;
        report(
            &s,
            &desk,
            json!({
                "source":first,"action":"reply","sequence":4,"request_id":id,"tasks":[]
            }),
        )
        .await;
    };
    let (result, ()) = tokio::join!(ok(read(&s, &credential, json!({"device":desk.id}))), empty);
    assert_eq!(result["status"], "empty");
    s.stop().await;
}

#[tokio::test]
async fn day_selection_requires_day_access_and_resolves_the_exact_routine_occurrence() {
    let (s, desk, _) = Service::owners().await;
    let credential = agent(&s, &desk, ACCESS).await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let task = ok(s.write(&desk, "ops/create_task", &task(list, "Cat water"))).await;
    let add = op(json!({"task_id":task["id"], "day":"2032-01-01", "repeat":"daily"}));
    let series = ok(s.write(&desk, "ops/add_to_day_list", &add)).await;
    let day = "2032-01-03";
    let token = source(&mut window(&s, &desk).await).await;
    let leave = |seq, after: &Value| {
        json!({
            "source":token,"action":"leave","sequence":seq,"after":after,"day":day,"tasks":[task["id"]]
        })
    };
    report(&s, &desk, leave(1, &series["revision"])).await;
    let get = || read(&s, &credential, json!({}));
    error(get(), 403, "forbidden").await;
    grant(
        &s,
        &desk,
        &credential,
        &["get_selection", "list_tasks", "get_day_list"],
    )
    .await;
    let result = ok(get()).await;
    assert_eq!(result["status"], "departed");
    assert_eq!(result["day"], day);
    let row = &result["tasks"][0];
    assert_eq!(row["plan_id"], series["id"]);
    assert_eq!(row["plan_revision"], series["revision"]);
    assert_eq!(row["revision"], series["item_revision"]);
    assert_eq!(row["routine"], true);
    assert_eq!(row["finished"], false);
    assert_eq!(
        row["occurrence_id"],
        format!("{}@{day}", series["id"].as_str().unwrap())
    );

    let finish =
        op(json!({"id":row["plan_id"],"expected_revision":row["plan_revision"],"occurrence":day}));
    let checked = ok(s.write(&desk, "ops/finish_day_entry", &finish)).await;
    let stale = ok(get()).await;
    assert_eq!(stale["status"], "stale");
    assert_eq!(stale["tasks"], json!([]));
    report(&s, &desk, leave(2, &checked["revision"])).await;
    let refreshed = ok(get()).await;
    let row = &refreshed["tasks"][0];
    assert_eq!(row["plan_id"], checked["id"]);
    assert_ne!(row["plan_id"], series["id"]);
    assert!(row["occurrence_id"].is_null());
    assert_eq!(row["routine"], true);
    assert_eq!(row["finished"], true);
    assert_eq!(row["done"], false);
    s.stop().await;
}

#[tokio::test]
async fn unsynced_or_changed_selections_never_return_a_partial_group() {
    let (s, desk, _) = Service::owners().await;
    let credential = agent(&s, &desk, ACCESS).await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let a = ok(s.write(&desk, "ops/create_task", &task(list, "A"))).await;
    let b = ok(s.write(&desk, "ops/create_task", &task(list, "B"))).await;
    let source = source(&mut window(&s, &desk).await).await;
    let get = || read(&s, &credential, json!({}));
    report(
        &s,
        &desk,
        json!({
            "source":source,"action":"leave","sequence":1,"tasks":[a["id"],b["id"]],"pending":true
        }),
    )
    .await;
    let unsynced = ok(get()).await;
    assert_eq!(unsynced["status"], "sync_required");
    assert_eq!(unsynced["tasks"], json!([]));

    report(
        &s,
        &desk,
        json!({
            "source":source,"action":"leave","sequence":2,
            "tasks":[a["id"],b["id"]],"after":b["revision"]
        }),
    )
    .await;
    ok(s.write(
        &desk,
        "ops/update_task",
        &op(title_edit(&b, "Changed elsewhere")),
    ))
    .await;
    let stale = ok(get()).await;
    assert_eq!(stale["status"], "stale");
    assert_eq!(stale["tasks"], json!([]));

    let after = &s.state(&desk).await["seq"];
    report(
        &s,
        &desk,
        json!({
            "source":source,"action":"leave","sequence":3,
            "tasks":[a["id"],Uuid::new_v4()],"after":after
        }),
    )
    .await;
    let missing = ok(get()).await;
    assert_eq!(missing["status"], "stale");
    assert_eq!(missing["tasks"], json!([]));
    s.stop().await;
}

#[tokio::test]
async fn selection_permission_changes_apply_to_the_open_stream_and_pending_reads() {
    let (s, desk, other) = Service::owners().await;
    let credential = agent(&s, &desk, &["get_selection"]).await;
    let get = || read(&s, &credential, json!({}));
    error(get(), 403, "forbidden").await;
    error(
        s.write(&desk, "ops/get_selection", &json!({})),
        403,
        "forbidden",
    )
    .await;
    let mut events = window(&s, &desk).await;
    assert_eq!(hint(&mut events).await, "off");
    grant(&s, &desk, &credential, ACCESS).await;
    let current = source(&mut events).await;

    let revoke = async {
        let id = hint(&mut events).await;
        grant(&s, &desk, &credential, &["list_tasks"]).await;
        assert_eq!(hint(&mut events).await, "off");
        let reply = json!({
            "source":current,"action":"reply","sequence":1,"request_id":id,"tasks":[]
        });
        error(
            s.post("selection", &reply)
                .bearer_auth(credential["token"].as_str().unwrap()),
            403,
            "forbidden",
        )
        .await;
        expired(&s, &desk, reply).await;
    };
    tokio::join!(error(get(), 403, "forbidden"), revoke);
    grant(&s, &desk, &credential, ACCESS).await;
    let fresh = source(&mut events).await;
    assert_ne!(fresh, current);
    let revoke_device = async {
        let id = hint(&mut events).await;
        ok(s.write(&other, "revoke", &json!({"id":desk.id}))).await;
        let late = json!({"source":fresh,"action":"reply","sequence":1,"request_id":id,"tasks":[]});
        error(s.write(&desk, "selection", &late), 401, "unauthorized").await;
    };
    let (result, ()) = tokio::join!(ok(get()), revoke_device);
    assert_eq!(result["status"], "unavailable");
    assert_eq!(result["tasks"], json!([]));
    s.stop().await;
}

#[tokio::test]
async fn an_uncertain_read_cannot_make_the_same_departure_fresh_again() {
    let (s, desk, mobile) = Service::owners().await;
    let credential = agent(&s, &desk, ACCESS).await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let selected = ok(s.write(&desk, "ops/create_task", &task(list, "Call"))).await;
    let phone = source(&mut window(&s, &mobile).await).await;
    report(
        &s,
        &mobile,
        json!({
            "source":phone,"action":"leave","sequence":1,
            "tasks":[selected["id"]],"after":selected["revision"]
        }),
    )
    .await;

    // The other window returns to the foreground just as it is queried.
    // This cancels its pending read without confirming what was selected.
    let mut events = window(&s, &desk).await;
    let desktop = source(&mut events).await;
    let cancel = async {
        hint(&mut events).await;
        report(
            &s,
            &desk,
            json!({"source":desktop,"action":"return","sequence":1,"tasks":[]}),
        )
        .await;
    };
    let (first, ()) = tokio::join!(ok(read(&s, &credential, json!({}))), cancel);
    assert_eq!(first["tasks"][0]["task_id"], selected["id"]);
    assert_eq!(first["confirm"], true);
    let repeated = ok(read(&s, &credential, json!({"device":mobile.id}))).await;
    assert_eq!(repeated["tasks"], first["tasks"]);
    assert_eq!(repeated["confirm"], true);
    s.stop().await;
}

#[tokio::test]
async fn an_older_live_selection_needs_confirmation_after_using_another_device() {
    let (s, desk, mobile) = Service::owners().await;
    let credential = agent(&s, &desk, ACCESS).await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let a = ok(s.write(&desk, "ops/create_task", &task(list, "Desk task"))).await;
    let mut desktop = window(&s, &desk).await;
    let first = source(&mut desktop).await;
    let mut phone = window(&s, &mobile).await;
    let second = source(&mut phone).await;
    let answer = async {
        let request = hint(&mut desktop).await;
        report(
            &s,
            &desk,
            json!({
                "source":first,"action":"reply","sequence":1,"request_id":request,
                "tasks":[a["id"]],"after":a["revision"]
            }),
        )
        .await;
        let request = hint(&mut phone).await;
        report(
            &s,
            &mobile,
            json!({
                "source":second,"action":"reply","sequence":1,"request_id":request,"tasks":[]
            }),
        )
        .await;
    };
    let (result, ()) = tokio::join!(ok(read(&s, &credential, json!({}))), answer);
    assert_eq!(result["status"], "live");
    assert_eq!(result["device"]["id"], desk.id);
    assert_eq!(result["tasks"][0]["task_id"], a["id"]);
    assert_eq!(result["confirm"], true);
    s.stop().await;
}

#[tokio::test]
async fn a_closed_task_keeps_its_own_status_on_an_unchecked_day_entry() {
    let (s, desk, _) = Service::owners().await;
    let credential = agent(&s, &desk, &["get_selection", "list_tasks", "get_day_list"]).await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let task = ok(s.write(&desk, "ops/create_task", &task(list, "Paid bill"))).await;
    let day = "2032-01-01";
    let add = op(json!({"task_id":task["id"], "day":day}));
    let entry = ok(s.write(&desk, "ops/add_to_day_list", &add)).await;
    let finish = op(json!({"id":task["id"], "expected_revision":entry["item_revision"]}));
    let closed = ok(s.write(&desk, "ops/complete_task", &finish)).await;
    let token = source(&mut window(&s, &desk).await).await;
    report(
        &s,
        &desk,
        json!({
            "source":token,"sequence":1,"action":"leave","tasks":[task["id"]],"day":day,
            "after":closed["revision"]
        }),
    )
    .await;
    let result = ok(read(&s, &credential, json!({}))).await;
    assert_eq!(result["tasks"][0]["finished"], false);
    assert_eq!(result["tasks"][0]["done"], true);
    s.stop().await;
}

#[tokio::test]
async fn day_permission_applies_to_the_chosen_rows_only() {
    let (s, desk, phone) = Service::owners().await;
    let credential = agent(&s, &desk, ACCESS).await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let a = ok(s.write(&desk, "ops/create_task", &task(list, "Batteries"))).await;
    let desktop = source(&mut window(&s, &desk).await).await;
    let mobile = source(&mut window(&s, &phone).await).await;
    let get = || read(&s, &credential, json!({}));
    let day = "2032-01-01";
    let hidden = json!({"source":desktop,"action":"leave","sequence":1,"tasks":[],"day":day,"hidden_count":2});
    report(&s, &desk, hidden).await;
    let empty = ok(get()).await;
    assert_eq!(empty["status"], "empty");
    assert!(empty["day"].is_null());
    assert_eq!(empty["hidden_count"], 0);
    report(
        &s,
        &phone,
        json!({"source":mobile,"action":"leave","sequence":1,
        "tasks":[a["id"]],"after":a["revision"]}),
    )
    .await;
    let lists = ok(get()).await;
    assert_eq!(lists["status"], "departed");
    assert_eq!(lists["tasks"][0]["task_id"], a["id"]);
    report(
        &s,
        &desk,
        json!({"source":desktop,"action":"leave","sequence":2,
        "tasks":[a["id"]],"day":day,"after":a["revision"]}),
    )
    .await;
    let both = ok(get()).await;
    assert_eq!(both["status"], "choose_device");
    assert_eq!(both["tasks"], json!([]));
    error(
        read(&s, &credential, json!({"device":desk.id})),
        403,
        "forbidden",
    )
    .await;
    s.stop().await;
}

#[tokio::test]
async fn empty_reports_prefer_hidden_selections_then_the_last_active_device() {
    let (s, desk, phone) = Service::owners().await;
    let credential = agent(&s, &desk, ACCESS).await;
    let desktop = source(&mut window(&s, &desk).await).await;
    let mobile = source(&mut window(&s, &phone).await).await;
    let hidden = |source, sequence, hidden_count| {
        json!({
            "source":source,"action":"leave","sequence":sequence,"tasks":[],"hidden_count":hidden_count
        })
    };
    report(&s, &desk, hidden(desktop, 1, 2)).await;
    report(&s, &phone, hidden(mobile, 1, 0)).await;
    let get = || read(&s, &credential, json!({}));
    let filtered = ok(get()).await;
    assert_eq!(filtered["status"], "empty");
    assert_eq!(filtered["device"]["id"], desk.id);
    assert_eq!(filtered["hidden_count"], 2);
    report(&s, &phone, hidden(mobile, 2, 1)).await;
    assert_eq!(ok(get()).await["device"]["id"], phone.id);
    report(&s, &desk, hidden(desktop, 2, 1)).await;
    assert_eq!(ok(get()).await["device"]["id"], desk.id);
    s.stop().await;
}
