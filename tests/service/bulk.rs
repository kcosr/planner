//! Group commands over HTTP: retries, permission changes and the owner's Undo.
use super::*;

#[tokio::test]
async fn retrying_a_day_move_returns_the_original_split_ids_and_rechecks_permissions() {
    let (s, first) = Service::start().await;
    let desk = s.pair(&first, "Desk").await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let mut entries = Vec::new();
    for title in ["First", "Second"] {
        let task = ok(s.write(&desk, "ops/create_task", &task(list, title))).await;
        let add = op(json!({"task_id":task["id"],"day":"2027-01-06","repeat":"weekly"}));
        let plan = ok(s.write(&desk, "ops/add_to_day_list", &add)).await;
        entries.push(json!({
            "id":plan["id"],"expected_revision":plan["revision"],
            "expected_task_revision":plan["item_revision"],"occurrence":"2027-01-13"
        }));
    }
    let agent = ok(s.write(
        &desk,
        "agents",
        &json!({
            "name":"Mover","preset":"custom","tools":["move_day_entries","move_day_entry"]
        }),
    ))
    .await;
    let args = op(json!({"day":"2027-01-14","entries":entries}));
    let send = || {
        s.post("ops/move_day_entries", &args)
            .bearer_auth(agent["token"].as_str().unwrap())
    };
    let before = s.state(&desk).await;
    let receipt = ok(send()).await;
    for (n, entry) in entries.iter().enumerate() {
        let row = &receipt["entries"][n];
        assert_eq!(row["series_id"], entry["id"]);
        assert_ne!(row["id"], entry["id"]);
    }
    let after = s.state(&desk).await;
    assert_eq!(after["seq"], before["seq"].as_i64().unwrap() + 1);
    assert_eq!(ok(send()).await, receipt);
    assert_eq!(s.state(&desk).await, after);
    let limit = json!({"id":agent["id"],"preset":"custom","tools":["move_day_entries"]});
    ok(s.write(&desk, "grants", &limit)).await;
    error(send(), 403, "grants_changed").await;
    s.stop().await;
}

#[tokio::test]
async fn a_group_is_saved_once_and_its_receipt_needs_every_permission_it_used() {
    let (s, first) = Service::start().await;
    let desk = s.pair(&first, "Desk").await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    let registration = ok(s.write(&desk, "agents", &json!({"name":"Capture"}))).await;
    let token = registration["token"].as_str().unwrap();
    let grant = |tools: &[&str]| {
        let args = json!({"id":registration["id"],"preset":"custom","tools":tools});
        s.write(&desk, "grants", &args)
    };
    let submit = |name: &str, args: &Value| s.post(&format!("ops/{name}"), args).bearer_auth(token);
    let mut args = op(json!({
        "list_id":list,"starred":true,"tasks":[{"title":"One"},{"title":"Two"}]
    }));
    ok(grant(&["create_tasks", "create_task"])).await;
    error(submit("create_tasks", &args), 403, "forbidden").await;
    assert_eq!(s.state(&desk).await["items"], json!([]));

    let used = ["create_tasks", "create_task", "set_starred"];
    ok(grant(&used)).await;
    let created = ok(submit("create_tasks", &args)).await;
    assert_eq!(created["tasks"].as_array().unwrap().len(), 2);
    let saved = s.state(&desk).await;
    assert_eq!(ok(submit("create_tasks", &args)).await, created);
    assert_eq!(s.state(&desk).await, saved, "a retry saves nothing twice");
    for missing in used {
        let rest: Vec<_> = used.into_iter().filter(|g| *g != missing).collect();
        ok(grant(&rest)).await;
        let code = if missing == "create_tasks" {
            "forbidden"
        } else {
            "grants_changed"
        };
        error(submit("create_tasks", &args), 403, code).await;
    }
    ok(grant(&used)).await;
    args["tasks"][1]["title"] = json!("Three");
    error(submit("create_tasks", &args), 409, "operation_mismatch").await;

    // The phone's copied record is no operation an agent could reach.
    let copy = op(json!({"id":Uuid::new_v4(),"list_id":list,"title":"A"}));
    error(submit("insert_copy", &copy), 404, "not_found").await;
    let step = batch(vec![step("insert_copy", copy)]);
    error(s.post("batch", &step).bearer_auth(token), 403, "forbidden").await;
    assert_eq!(s.state(&desk).await, saved);
    s.stop().await;
}

#[tokio::test]
async fn the_owner_can_undo_a_copy_without_touching_its_source() {
    let (s, first) = Service::start().await;
    let desk = s.pair(&first, "Desk").await;
    let list = &s.state(&desk).await["lists"][0]["id"];
    ok(s.write(
        &desk,
        "batch",
        &batch(vec![step("create_task", {
            let mut args = task(list, "Source");
            args.as_object_mut().unwrap().remove("operation_id");
            args
        })]),
    ))
    .await;
    let before = s.state(&desk).await;
    let source = &before["items"][0];
    let copy = Uuid::new_v4();
    let args = json!({"id":source["id"],"expected_revision":source["revision"],"new_id":copy});
    let save = batch(vec![step("duplicate_task", args)]);
    let receipt = ok(s.write(&desk, "batch", &save)).await;
    assert_eq!(receipt["undoable"], true);
    let after = s.state(&desk).await;
    assert_eq!(after["items"].as_array().unwrap().len(), 2);
    ok(s.write(&desk, "undo", &undo(&save))).await;
    assert_eq!(s.state(&desk).await["items"], before["items"]);
    s.stop().await;
}
