//! Exercise writes through their public contracts, commit each one to a
//! disposable SQLite database and reload it before the next command.
use chrono::{NaiveDate, TimeZone, Utc};
use planner::{
    changes, commands,
    db::Database,
    model::{Data, Error, FocusOnOpen, Item, Plan},
    registry::{Context, tool},
    time,
};
use serde_json::{Value, json};
use uuid::Uuid;

#[path = "commands/checklist.rs"]
mod checklist;
#[path = "commands/day_routines.rs"]
mod day_routines;
#[path = "commands/estimates.rs"]
mod estimates;

struct Harness {
    _dir: tempfile::TempDir,
    db: Database,
    data: Data,
    ctx: Context,
    inbox: Uuid,
}

impl Harness {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("planner.sqlite"), chrono_tz::UTC)
            .await
            .unwrap();
        let mut tx = db.write().await.unwrap();
        let snapshot = db.snapshot(&mut tx).await.unwrap();
        sqlx::query("INSERT INTO devices(id,name,kind,registered,token_hash,grants) VALUES('actor','Test','agent','2027-01-13',x'00','[]')").execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
        let inbox = snapshot.data.lists[0].id;
        let ctx = Context {
            seq: snapshot.seq,
            epoch: snapshot.epoch,
            now: Utc.with_ymd_and_hms(2027, 1, 13, 11, 15, 0).unwrap(),
            grants: None,
        };
        Self {
            _dir: dir,
            db,
            data: (*snapshot.data).clone(),
            ctx,
            inbox,
        }
    }
    fn allow(&mut self, grants: &[&str]) {
        self.ctx.grants = Some(grants.iter().map(|s| s.to_string()).collect());
    }
    fn reject(&mut self, name: &str, args: Value, code: &str) -> Error {
        let before = self.data.clone();
        let error = commands::run(name, args, &mut self.data, &self.ctx).unwrap_err();
        assert_eq!(error.code, code, "{name}: {error:?}");
        assert_eq!(
            self.data, before,
            "a rejected {name} must not change anything"
        );
        error
    }
    async fn call(&mut self, name: &str, args: Value) -> Value {
        let op = tool(name).unwrap();
        let mut wire = args.clone();
        let opid = Uuid::new_v4();
        wire["operation_id"] = json!(opid);
        op.validate_input(&wire)
            .unwrap_or_else(|e| panic!("{name} {wire}: {e:?}"));
        let before = self.data.clone();
        let response = commands::run(name, args, &mut self.data, &self.ctx)
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        op.validate_output(&response)
            .unwrap_or_else(|e| panic!("{name} {response}: {e:?}"));
        changes::validate(&self.data).unwrap();
        self.ctx.seq += 1;
        let mut tx = self.db.write().await.unwrap();
        sqlx::query("INSERT INTO changes(seq,actor,op,action,at) VALUES(?,'actor',?,?,?)")
            .bind(self.ctx.seq)
            .bind(opid.to_string())
            .bind(name)
            .bind(self.ctx.now.to_rfc3339())
            .execute(&mut *tx)
            .await
            .unwrap();
        changes::persist(&mut tx, &before, &mut self.data, self.ctx.seq, false)
            .await
            .unwrap();
        sqlx::query("UPDATE meta SET seq=?")
            .bind(self.ctx.seq)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        let mut conn = self.db.pool.acquire().await.unwrap();
        let after = self.db.snapshot(&mut conn).await.unwrap();
        assert_eq!(*after.data, self.data, "{name} round trip");
        if !response["removed"].as_bool().unwrap() {
            let id = id(&response);
            let rev = self
                .data
                .lists
                .iter()
                .map(|i| (i.id, i.revision))
                .chain(self.data.views.iter().map(|i| (i.id, i.revision)))
                .chain(self.data.tags.iter().map(|i| (i.id, i.revision)))
                .chain(self.data.items.iter().map(|i| (i.id, i.revision)))
                .chain(
                    self.data
                        .items
                        .iter()
                        .flat_map(|i| i.plans.iter().map(|p| (p.id, p.revision))),
                )
                .chain(
                    self.data
                        .items
                        .iter()
                        .flat_map(|i| i.checklist.iter().map(|s| (s.id, s.revision))),
                )
                .find(|(uid, _)| *uid == id)
                .unwrap()
                .1;
            assert_eq!(response["revision"], rev, "{name} receipt");
        }
        if let Some(item) = response["item_id"]
            .as_str()
            .and_then(|s| self.data.items.iter().find(|i| i.id.to_string() == s))
        {
            assert_eq!(
                response["item_revision"], item.revision,
                "{name} parent revision"
            );
        }
        response
    }
    async fn task(&mut self, title: &str) -> Uuid {
        id(&self
            .call("create_task", json!({"list_id":self.inbox,"title":title}))
            .await)
    }
    fn item(&self, id: Uuid) -> &Item {
        self.data.items.iter().find(|i| i.id == id).unwrap()
    }
    fn plan(&self, id: Uuid) -> &Plan {
        self.data
            .items
            .iter()
            .flat_map(|i| &i.plans)
            .find(|p| p.id == id)
            .unwrap()
    }
}
fn id(v: &Value) -> Uuid {
    serde_json::from_value(v["id"].clone()).unwrap()
}
fn date(day: &str) -> NaiveDate {
    day.parse().unwrap()
}

#[tokio::test]
async fn web_links_belong_to_the_task_or_appointment_and_can_be_cleared() {
    let mut h = Harness::new().await;
    for invalid in [
        "javascript:alert(1)",
        "file:///tmp/report",
        "example.org",
        "https://",
        "http://a b",
        "https://host/\npath",
    ] {
        h.reject(
            "create_task",
            json!({"list_id":h.inbox,"title":"Read","url":invalid}),
            "invalid_input",
        );
    }
    let url = "https://example.org/plan?q=one%20two&v=3#details";
    for kind in ["task", "event"] {
        let mut create =
            json!({"list_id":h.inbox,"title":"Read","url":format!(" {url} "),"notes":"Original"});
        if kind == "event" {
            create["day"] = json!("2027-01-14");
            create["start"] = json!("09:00");
        }
        let item = id(&h.call(&format!("create_{kind}"), create).await);
        let update = format!("update_{kind}");
        h.call(
            &update,
            json!({"id":item, "expected_revision":h.item(item).revision, "title":"Review"}),
        )
        .await;
        assert_eq!(h.item(item).url, url);
        h.reject(&update, json!({"id":item, "expected_revision":h.item(item).revision, "url":"data:text/plain,abc"}), "invalid_input");
        h.call(&update, json!({"id":item, "expected_revision":h.item(item).revision, "url":"http://intranet:8888/doc"})).await;
        assert_eq!(h.item(item).url, "http://intranet:8888/doc");
        h.call(
            &update,
            json!({"id":item, "expected_revision":h.item(item).revision, "url":""}),
        )
        .await;
        assert_eq!(h.item(item).url, "");
        assert_eq!(h.item(item).notes, "Original");
        assert_eq!(h.item(item).title, "Review");
        assert_eq!(h.item(item).plans.len(), usize::from(kind == "event"));
    }
}

#[tokio::test]
async fn list_color_is_independent_of_name_and_validated_on_write_and_restore() {
    let mut h = Harness::new().await;
    let list = h.inbox;
    let edit =
        |rev: i64, color: &str| json!({"id": list, "expected_revision": rev, "color": color});
    let first = h.data.lists[0].revision;
    h.allow(&["rename_list"]);
    h.reject("set_list_color", edit(first, "#0cADf1"), "forbidden");
    h.allow(&["set_list_color"]);
    for bad in [
        "red",
        " #aabbcc",
        "#ff00",
        "#cc000000",
        "#xyz000",
        "url(x)",
        "#00000é",
    ] {
        h.reject("set_list_color", edit(first, bad), "invalid_input");
        let mut corrupted = h.data.clone();
        corrupted.lists[0].color = bad.into();
        assert_eq!(
            changes::validate(&corrupted).unwrap_err().code,
            "invalid_input"
        );
    }
    h.call("set_list_color", edit(first, "#0cADf1")).await;
    assert_eq!(h.data.lists[0].color, "#0cadf1");
    let rev = h.data.lists[0].revision;
    h.reject("set_list_color", edit(first, ""), "conflict");
    h.call("set_list_color", edit(rev, "#0CADF1")).await;
    assert_eq!(h.data.lists[0].revision, rev);
    let rename = json!({"id":list,"expected_revision":rev,"name":"Home"});
    h.reject("rename_list", rename.clone(), "forbidden");
    h.allow(&["rename_list", "set_list_color"]);
    h.call("rename_list", rename).await;
    assert_eq!(h.data.lists[0].color, "#0cadf1");
    h.call("set_list_color", edit(h.data.lists[0].revision, ""))
        .await;
    assert_eq!(h.data.lists[0].color, "");
    assert_eq!(h.data.lists[0].name, "Home");
}

#[tokio::test]
async fn agents_create_rename_edit_delete_lists_and_views_with_independent_grants() {
    let mut h = Harness::new().await;
    h.allow(&[
        "create_list",
        "rename_list",
        "create_view",
        "rename_view",
        "update_view",
        "create_task",
        "move_task_to_list",
    ]);
    let list = Uuid::new_v4();
    let view = Uuid::new_v4();
    let created = h
        .call("create_list", json!({"id":list,"name":"Studio"}))
        .await;
    assert_eq!(created["id"], list.to_string());
    let v = h
        .call(
            "create_view",
            json!({"id":view,"name":"Work","lists":[list]}),
        )
        .await;
    let task = id(&h
        .call("create_task", json!({"title":"Overview","list_id":list}))
        .await);
    let renamed = h
        .call(
            "rename_list",
            json!({"id":list,"expected_revision":created["revision"],"name":"Atlas"}),
        )
        .await;
    assert_eq!(h.item(task).list, list);
    assert_eq!(h.data.views[0].lists, [list]);
    assert_eq!(h.data.lists[1].name, "Atlas");
    let v = h
        .call(
            "rename_view",
            json!({"id":view,"expected_revision":v["revision"],"name":"atlas"}),
        )
        .await;
    assert_eq!(h.data.views[0].name, "atlas");
    let collision = h.reject(
        "create_view",
        json!({"name":"Atlas","lists":[list]}),
        "conflict",
    );
    assert_eq!(collision.message, "Choose a different name.");
    assert!(collision.details.is_none());
    let nv = h
        .call(
            "rename_view",
            json!({"id":view,"expected_revision":v["revision"],"name":"Client work"}),
        )
        .await;
    assert_eq!(h.data.views[0].name, "Client work");
    assert_eq!(h.data.views[0].lists, [list]);
    h.reject(
        "update_view",
        json!({"id":view,"expected_revision":v["revision"],"focus_on_open":"keep","lists":[h.inbox]}),
        "conflict",
    );
    h.reject("update_view",json!({"id":view,"expected_revision":nv["revision"],"lists":[h.inbox],"name":"Circumvent rename","focus_on_open":"keep"}),"invalid_input");
    let dl = json!({"id":list,"expected_revision":renamed["revision"]});
    h.reject("delete_list", dl.clone(), "forbidden");
    h.reject(
        "delete_view",
        json!({"id":view,"expected_revision":nv["revision"]}),
        "forbidden",
    );
    h.allow(&["delete_list", "update_view", "move_task_to_list"]);
    h.reject("delete_list", dl.clone(), "conflict");
    h.call(
        "move_task_to_list",
        json!({"id":task,"expected_revision":h.item(task).revision,"list_id":h.inbox}),
    )
    .await;
    h.reject("delete_list", dl.clone(), "conflict");
    let uv = h
        .call(
            "update_view",
            json!({"id":view,"expected_revision":nv["revision"],"lists":[h.inbox],"focus_on_open":"on"}),
        )
        .await;
    h.call("delete_list", dl).await;
    assert_eq!(h.data.views[0].name, "Client work");
    assert_eq!(h.data.views[0].focus_on_open, FocusOnOpen::On);
    h.allow(&["delete_view"]);
    h.call(
        "delete_view",
        json!({"id":view,"expected_revision":uv["revision"]}),
    )
    .await;
    assert!(h.data.views.is_empty());
    assert_eq!(h.data.lists.len(), 1);
    assert_eq!(h.item(task).list, h.inbox);
}

#[tokio::test]
async fn names_are_unique_per_kind_and_shortcuts_remain_reserved() {
    let mut h = Harness::new().await;
    let view = h
        .call("create_view", json!({"name":"Straße","lists":[h.inbox]}))
        .await;
    let list = h.call("create_list", json!({"name":"STRASSE"})).await;
    assert_ne!(view["id"], list["id"]);
    h.call("create_tag", json!({"name":"Straße"})).await;
    for name in [
        "Straße",
        "Everything",
        "FOCUS",
        "All tasks",
        "Unscheduled",
        "Starred",
    ] {
        h.reject("create_list", json!({"name":name}), "conflict");
        h.reject(
            "create_view",
            json!({"name":name,"lists":[h.inbox]}),
            "conflict",
        );
    }
    h.call("create_tag", json!({"name":"Focus"})).await;
}

#[tokio::test]
async fn no_implicit_writes_or_bypassing_deletion_grants() {
    let mut h = Harness::new().await;
    for op in commands::tools() {
        assert_eq!(op.name.starts_with("delete_"), op.kind == "delete");
        assert!(op.input_schema["properties"]["operation_id"].is_object());
        assert_eq!(
            op.input_schema["additionalProperties"], false,
            "{}",
            op.name
        );
        assert!(op.output_schema["anyOf"].is_array());
    }
    h.reject(
        "delete_list",
        json!({"id":h.inbox,"expected_revision":1}),
        "conflict",
    );
    h.reject(
        "create_list",
        json!({"id":Uuid::nil(),"name":"Test"}),
        "invalid_input",
    );
    let tag = id(&h.call("create_tag", json!({"name":"Design"})).await);
    h.allow(&["create_task", "update_task"]);
    let session = json!({"day":"2027-01-14","start":"09:00"});
    for extra in [
        json!({"session":session}),
        json!({"due":"2027-01-16"}),
        json!({"tags":[tag]}),
    ] {
        let mut data = json!({"list_id":h.inbox,"title":"Review"});
        data.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        h.reject("create_task", data, "forbidden");
    }
    let task = h.task("Review").await;
    let notes = "1".repeat(20_000) + "\nΩ 🚀";
    let edited = h
        .call(
            "update_task",
            json!({"id":task,"expected_revision":h.item(task).revision,"notes":notes}),
        )
        .await;
    h.call(
        "update_task",
        json!({"id":task,"expected_revision":edited["revision"],"title":"Final review"}),
    )
    .await;
    assert_eq!(h.item(task).notes, notes);
    h.reject(
        "update_task",
        json!({"id":task,"expected_revision":h.item(task).revision,"done":true}),
        "invalid_input",
    );
    h.reject(
        "delete_task",
        json!({"id":task,"expected_revision":h.item(task).revision}),
        "forbidden",
    );
    h.allow(&["delete_task"]);
    h.call(
        "delete_task",
        json!({"id":task,"expected_revision":h.item(task).revision}),
    )
    .await;
    assert!(h.data.items.is_empty());
}

#[tokio::test]
async fn append_note_keeps_newer_edits_and_every_other_field() {
    let mut h = Harness::new().await;
    let tag = id(&h.call("create_tag", json!({"name":"Reading"})).await);
    let url = "https://example.test/article";
    let original = "# Plan\n\n- [ ] 漢字 📎\n";
    let task = id(&h
        .call(
            "create_task",
            json!({"list_id":h.inbox,"title":"Read","url":url,"notes":original,"tags":[tag],"due":"2027-01-20"}),
        )
        .await);
    h.call("add_to_day_list", json!({"task_id":task})).await;
    let read = h.item(task).revision;
    h.call(
        "complete_task",
        json!({"id":task,"expected_revision":h.item(task).revision}),
    )
    .await;
    let before = h.item(task).clone();
    // Guard against the copy that was read earlier only on request.
    h.reject(
        "append_note",
        json!({"id":task,"expected_revision":read,"text":"Late"}),
        "conflict",
    );
    let text = "  Second link\n<b>& more</b>  ";
    let receipt = h.call("append_note", json!({"id":task,"text":text})).await;
    assert_eq!(receipt["kind"], "task");
    let after = h.item(task).clone();
    assert_eq!(after.notes, format!("{original}\n{text}"));
    assert_eq!(
        Item {
            notes: before.notes.clone(),
            revision: before.revision,
            ..after.clone()
        },
        before
    );
    h.call(
        "append_note",
        json!({"id":task,"expected_revision":after.revision,"text":"Third"}),
    )
    .await;
    assert_eq!(h.item(task).notes, format!("{original}\n{text}\n\nThird"));

    let event = id(&h
        .call(
            "create_event",
            json!({"list_id":h.inbox,"title":"Meet","day":"2027-01-14","start":"09:00"}),
        )
        .await);
    let receipt = h
        .call("append_note", json!({"id":event,"text":"Agenda"}))
        .await;
    assert_eq!(receipt["kind"], "event");
    assert_eq!(h.item(event).notes, "Agenda");

    for blank in ["", " \n\t"] {
        h.reject(
            "append_note",
            json!({"id":task,"text":blank}),
            "invalid_input",
        );
    }
    h.reject(
        "append_note",
        json!({"id":Uuid::from_u128(99),"text":"Gone"}),
        "not_found",
    );
    h.reject(
        "append_note",
        json!({"id":task,"text":"Rename","title":"Changed"}),
        "invalid_input",
    );
    // A caller that chose the task by its link can require that link.
    let same = json!({"id":task,"text":"By link","expected_url":"https://EXAMPLE.test/article"});
    h.call("append_note", same.clone()).await;
    h.call(
        "update_task",
        json!({"id":task,"expected_revision":h.item(task).revision,"url":format!("{url}?page=2")}),
    )
    .await;
    let before = h.item(task).clone();
    h.reject("append_note", same.clone(), "conflict");
    h.reject(
        "append_note",
        json!({"id":event,"text":"No link","expected_url":url}),
        "conflict",
    );
    h.reject(
        "append_note",
        json!({"id":task,"text":"Bad","expected_url":"example.test"}),
        "invalid_input",
    );
    // An empty link is a condition too, not the same as leaving it out.
    let unlinked = |id| json!({"id":id,"text":"No link","expected_url":""});
    h.reject("append_note", unlinked(task), "conflict");
    h.call("append_note", unlinked(event)).await;
    assert_eq!(h.item(event).notes, "Agenda\n\nNo link");
    assert_eq!(h.item(task), &before);
    // The answer reveals the address, so the caller must be able to read it.
    let by_link = |id, url| json!({"id":id,"text":"Read","expected_url":url});
    h.allow(&["append_note"]);
    h.reject("append_note", by_link(task, &before.url), "forbidden");
    h.reject("append_note", same, "forbidden");
    h.allow(&["append_note", "list_events"]);
    h.reject("append_note", by_link(task, &before.url), "forbidden");
    h.reject("append_note", by_link(event, &before.url), "conflict");
    h.allow(&["append_note", "list_tasks"]);
    h.reject("append_note", by_link(event, &before.url), "forbidden");
    h.call("append_note", by_link(task, &before.url)).await;

    // Appending and rewriting are independent permissions.
    h.allow(&["update_task", "update_event"]);
    h.reject("append_note", json!({"id":task,"text":"No"}), "forbidden");
    h.allow(&["append_note"]);
    h.call("append_note", json!({"id":task,"text":"Yes"})).await;
    h.reject(
        "update_task",
        json!({"id":task,"expected_revision":h.item(task).revision,"notes":""}),
        "forbidden",
    );
}

#[tokio::test]
async fn add_to_top_is_scoped_to_the_destination_and_does_not_move_existing_entries() {
    let mut h = Harness::new().await;
    let first = h.task("First").await;
    let mut last_top = first;
    for title in ["Urgent", "Most urgent"] {
        let task = id(&h
            .call(
                "create_task",
                json!({"title":title, "list_id":h.inbox, "at_top":true}),
            )
            .await);
        assert!(h.item(task).order < h.item(last_top).order);
        last_top = task;
    }
    let last = h.task("Last").await;
    assert!(h.item(last).order > h.item(first).order);
    let prior = id(&h.call("add_to_day_list", json!({"task_id":first})).await);
    let top = id(&h
        .call("add_to_day_list", json!({"task_id":last, "at_top":true}))
        .await);
    assert!(h.plan(top).order < h.plan(prior).order);
    assert_eq!(
        id(&h
            .call("add_to_day_list", json!({"task_id":first, "at_top":true}))
            .await),
        prior
    );
    assert!(h.plan(top).order < h.plan(prior).order);
    assert!(h.item(last).order > h.item(first).order);
}

#[tokio::test]
async fn tagging_order_and_focus_do_not_move_originals() {
    let mut h = Harness::new().await;
    let b = id(&h.call("create_list", json!({"name":"Second"})).await);
    h.call(
        "reorder_list",
        json!({"id":b,"expected_revision":h.ctx.seq,"before":h.inbox}),
    )
    .await;
    assert_eq!(h.data.lists[0].id, b);
    let task = h.task("First").await;
    let second = h.task("Second").await;
    h.call(
        "reorder_task",
        json!({"id":task,"expected_revision":h.item(task).revision,"after":second}),
    )
    .await;
    assert_eq!(h.data.items[1].id, task);
    let entry = id(&h.call("add_to_day_list", json!({"task_id":task})).await);
    let other = id(&h.call("add_to_day_list", json!({"task_id":second})).await);
    h.call(
        "reorder_day_entry",
        json!({"id":other,"expected_revision":h.plan(other).revision,"before":entry}),
    )
    .await;
    assert!(h.plan(other).order < h.plan(entry).order);
    let tag = id(&h.call("create_tag", json!({"name":"ui"})).await);
    h.call(
        "attach_tag",
        json!({"id":task,"expected_revision":h.item(task).revision,"tag_id":tag}),
    )
    .await;
    let rn = h
        .call(
            "rename_tag",
            json!({"id":tag,"expected_revision":h.data.tags[0].revision,"name":"design"}),
        )
        .await;
    h.call(
        "set_starred",
        json!({"id":task,"expected_revision":h.item(task).revision,"starred":true}),
    )
    .await;
    assert!(h.item(task).focus);
    assert_eq!(h.item(task).tags, [tag]);
    h.call(
        "detach_tag",
        json!({"id":task,"expected_revision":h.item(task).revision,"tag_id":tag}),
    )
    .await;
    assert!(h.item(task).tags.is_empty());
    h.call(
        "attach_tag",
        json!({"id":task,"expected_revision":h.item(task).revision,"tag_id":tag}),
    )
    .await;
    h.call(
        "delete_tag",
        json!({"id":tag,"expected_revision":rn["revision"]}),
    )
    .await;
    assert!(h.item(task).tags.is_empty());
    assert_eq!(h.item(task).list, h.inbox);
    assert_eq!(h.item(task).plans[0].id, entry);
}

#[tokio::test]
async fn day_entry_and_block_are_independent_and_conversion_preserves_clock() {
    let mut h = Harness::new().await;
    let task = h.task("Draft FAQ").await;
    let entry = id(&h.call("add_to_day_list", json!({"task_id":task})).await);
    assert_eq!(
        entry,
        id(&h.call("add_to_day_list", json!({"task_id":task})).await)
    );
    let block = id(&h
        .call(
            "schedule_session",
            json!({"task_id":task,"day":"2027-01-13","start":"11:15"}),
        )
        .await);
    let two = id(&h
        .call(
            "add_to_day_list",
            json!({"task_id":task,"day":"2027-01-14"}),
        )
        .await);
    h.reject(
        "move_day_entry",
        json!({"id":entry,"expected_revision":h.plan(entry).revision,"day":"2027-01-14"}),
        "day_entry_exists",
    );
    h.call(
        "move_day_entry",
        json!({"id":two,"expected_revision":h.plan(two).revision,"day":"2027-01-15"}),
    )
    .await;
    h.call(
        "remove_from_day_list",
        json!({"id":two,"expected_revision":h.plan(two).revision}),
    )
    .await;
    assert_eq!(h.item(task).plans.len(), 2);
    h.call(
        "unschedule_session",
        json!({"id":block,"expected_revision":h.plan(block).revision}),
    )
    .await;
    assert_eq!(h.item(task).plans.len(), 1);
    h.call("set_reminder",json!({"source":"plan","id":entry,"expected_revision":h.plan(entry).revision,"clock":"10:30"})).await;
    let convert = json!({"id":entry,"expected_revision":h.plan(entry).revision,"start":"10:30"});
    h.allow(&["schedule_day_entry", "schedule_session"]);
    h.reject("schedule_day_entry", convert.clone(), "forbidden");
    h.ctx.grants = None;
    h.call("schedule_day_entry", convert).await;
    assert_eq!(h.plan(entry).carry.as_deref(), Some("10:30"));
    h.call(
        "move_session_to_day_list",
        json!({"id":entry,"expected_revision":h.plan(entry).revision}),
    )
    .await;
    assert_eq!(h.plan(entry).alert, "10:30");
    h.call(
        "remove_from_day_list",
        json!({"id":entry,"expected_revision":h.plan(entry).revision}),
    )
    .await;
    assert!(h.item(task).plans.is_empty());
    assert_eq!(h.item(task).list, h.inbox);
}

#[tokio::test]
async fn recurring_time_is_independent_from_deadline_and_other_sessions() {
    let mut h = Harness::new().await;
    let task = h.task("Launch brief").await;
    let root = id(&h
        .call(
            "schedule_session",
            json!({"task_id":task,"day":"2027-01-11","start":"08:00","repeat":"weekly"}),
        )
        .await);
    let extra = id(&h
        .call(
            "schedule_session",
            json!({"task_id":task,"day":"2027-01-15","start":"14:00"}),
        )
        .await);
    let mut move_one =
        json!({"id":root,"expected_revision":h.plan(root).revision,"day":"2027-01-19"});
    h.reject("reschedule_session", move_one.clone(), "invalid_input");
    move_one["scope"] = json!("once");
    move_one["occurrence"] = json!("2027-01-18");
    let moved = id(&h.call("reschedule_session", move_one.clone()).await);
    assert_ne!(moved, root);
    h.reject("reschedule_session", move_one, "conflict");
    assert!(!time::occurs(h.plan(root), date("2027-01-18")));
    assert!(time::occurs(h.plan(root), date("2027-01-25")));
    assert!(time::occurs(h.plan(moved), date("2027-01-19")));
    let finished = id(&h
        .call(
            "finish_session",
            json!({"id":root,"expected_revision":h.plan(root).revision,"occurrence":"2027-01-11"}),
        )
        .await);
    assert!(h.plan(finished).finished);
    assert_ne!(finished, root);
    assert!(!h.item(task).done);
    let future=id(&h.call("reschedule_session",json!({"id":root,"expected_revision":h.plan(root).revision,"occurrence":"2027-02-01","scope":"future","day":"2027-02-02","start":"09:45"})).await);
    assert!(time::occurs(h.plan(root), date("2027-01-25")));
    assert!(!time::occurs(h.plan(root), date("2027-02-01")));
    assert!(time::occurs(h.plan(future), date("2027-02-09")));
    h.call("unschedule_session",json!({"id":future,"expected_revision":h.plan(future).revision,"occurrence":"2027-02-09","scope":"all"})).await;
    assert_eq!(h.plan(extra).day, date("2027-01-15"));
    assert!(h.plan(finished).finished);
    h.call(
        "reopen_session",
        json!({"id":finished,"expected_revision":h.plan(finished).revision}),
    )
    .await;
    assert!(!h.plan(finished).finished);
    h.call(
        "complete_task",
        json!({"id":task,"expected_revision":h.item(task).revision}),
    )
    .await;
    assert!(h.item(task).done);
    h.call(
        "reopen_task",
        json!({"id":task,"expected_revision":h.item(task).revision}),
    )
    .await;
    assert!(!h.item(task).done);
    assert_eq!(h.item(task).plans.len(), 4);
}

#[tokio::test]
async fn warnings_are_bound_to_deadline_proposal_and_task_revision() {
    let mut h = Harness::new().await;
    let task = h.task("Deadline").await;
    h.call(
        "set_due_date",
        json!({"id":task,"expected_revision":h.item(task).revision,"due":"2027-01-14"}),
    )
    .await;
    let mut args = json!({"task_id":task,"day":"2027-01-13","start":"13:00","repeat":"weekly"});
    let warning = h.reject("schedule_session", args.clone(), "deadline_warning");
    args["confirm_past_due"] = warning.details.unwrap()["confirm_past_due"].clone();
    let mut different = args.clone();
    different["start"] = json!("14:00");
    h.reject("schedule_session", different, "deadline_warning");
    h.call(
        "set_due_date",
        json!({"id":task,"expected_revision":h.item(task).revision,"due":"2027-01-15"}),
    )
    .await;
    let again = h.reject("schedule_session", args.clone(), "deadline_warning");
    args["confirm_past_due"] = again.details.unwrap()["confirm_past_due"].clone();
    h.call("schedule_session", args).await;
    assert_eq!(h.item(task).due, Some(date("2027-01-15")));
    let late = json!({"task_id":task,"day":"2027-01-16"});
    h.allow(&["add_to_day_list"]);
    assert!(
        h.reject("add_to_day_list", late.clone(), "forbidden")
            .details
            .is_none()
    );
    h.ctx.grants = None;
    h.reject("add_to_day_list", late, "deadline_warning");
    h.call(
        "clear_due_date",
        json!({"id":task,"expected_revision":h.item(task).revision}),
    )
    .await;
    assert!(h.item(task).due.is_none());
    let mut new = json!({"list_id":h.inbox,"title":"New","due":"2027-02-02","session":{"day":"2027-02-03","start":"08:00"}});
    let warning = h.reject("create_task", new.clone(), "deadline_warning");
    new["confirm_past_due"] = warning.details.unwrap()["confirm_past_due"].clone();
    h.call("create_task", new).await;
    assert_eq!(h.data.items.len(), 2);
}

#[tokio::test]
async fn calendar_overlap_and_event_permissions() {
    let mut h = Harness::new().await;
    let source = id(&h.call("create_list", json!({"name":"Home"})).await);
    let event=id(&h.call("create_event",json!({"title":"Dentist","list_id":source,"day":"2027-01-13","start":"13:00","repeat":"weekly"})).await);
    h.call(
        "update_event",
        json!({"id":event,"expected_revision":h.item(event).revision,"notes":"Bring notes."}),
    )
    .await;
    let task = h.task("Draft FAQ").await;
    let slot = json!({"task_id":task,"day":"2027-01-13","start":"13:15"});
    let block = h.call("schedule_session", slot.clone()).await;
    assert_eq!(block["overlaps"][0]["title"], "Dentist");
    h.allow(&["schedule_session", "list_sessions"]);
    let another = h.call("schedule_session", slot).await;
    assert!(another["overlaps"].is_null());
    h.ctx.grants = None;
    let plan = h.item(event).plans[0].clone();
    h.reject(
        "unschedule_session",
        json!({"id":plan.id,"expected_revision":plan.revision,"occurrence":plan.day,"scope":"all"}),
        "not_found",
    );
    h.reject(
        "delete_task",
        json!({"id":event,"expected_revision":h.item(event).revision}),
        "not_found",
    );
    h.reject(
        "delete_event",
        json!({"id":event,"expected_revision":h.item(event).revision}),
        "invalid_input",
    );
    let moved=id(&h.call("reschedule_event",json!({"id":plan.id,"expected_revision":plan.revision,"occurrence":plan.day,"scope":"once","day":"2027-01-14","start":"08:00"})).await);
    assert_eq!(h.plan(moved).day, date("2027-01-14"));
    h.call("delete_event",json!({"id":event,"expected_revision":h.item(event).revision,"plan_id":plan.id,"occurrence":"2027-01-20","scope":"once"})).await;
    assert!(!time::occurs(h.plan(plan.id), date("2027-01-20")));
    h.call(
        "delete_event",
        json!({"id":event,"expected_revision":h.item(event).revision,"scope":"all"}),
    )
    .await;
    assert_eq!(h.data.items.len(), 1);
    assert_eq!(h.item(task).plans.len(), 2);
}

#[tokio::test]
async fn recurrence_end_and_monthly_deadline_anchor() {
    let mut h = Harness::new().await;
    let task = h.task("Monthly bill").await;
    h.call("set_due_date",json!({"id":task,"expected_revision":h.item(task).revision,"due":"2027-01-31","due_repeat":{"every":"monthly"}})).await;
    for expected in ["2027-02-28", "2027-03-31"] {
        h.call(
            "complete_task",
            json!({"id":task,"expected_revision":h.item(task).revision}),
        )
        .await;
        assert_eq!(h.item(task).due, Some(date(expected)));
        assert!(!h.item(task).done);
    }
    h.reject(
        "clear_due_date",
        json!({"id":task,"expected_revision":h.item(task).revision}),
        "conflict",
    );
    h.call(
        "delete_recurrence",
        json!({"id":task,"expected_revision":h.item(task).revision}),
    )
    .await;
    assert!(h.item(task).due_repeat.is_none());
    let plan = id(&h
        .call(
            "schedule_session",
            json!({"task_id":task,"day":"2027-01-13","start":"08:00"}),
        )
        .await);
    h.call("set_recurrence",json!({"id":plan,"expected_revision":h.plan(plan).revision,"repeat":"daily","until":"2027-01-15"})).await;
    assert!(time::occurs(h.plan(plan), date("2027-01-15")));
    assert!(!time::occurs(h.plan(plan), date("2027-01-16")));
    h.call(
        "delete_recurrence",
        json!({"id":plan,"expected_revision":h.plan(plan).revision}),
    )
    .await;
    assert!(time::occurs(h.plan(plan), date("2027-01-13")));
    assert!(!time::occurs(h.plan(plan), date("2027-01-14")));
}

#[tokio::test]
async fn deferral_selects_free_time_and_untimed_defer_stays_untimed() {
    let mut h = Harness::new().await;
    let task = h.task("Missed work").await;
    let block = id(&h
        .call(
            "schedule_session",
            json!({"task_id":task,"day":"2027-01-13","start":"08:00","minutes":15}),
        )
        .await);
    h.call("create_event",json!({"title":"Meeting","list_id":h.inbox,"day":"2027-01-13","start":"11:30","minutes":30})).await;
    let defer = json!({"id":block,"expected_revision":h.plan(block).revision,"when":"later_today"});
    h.allow(&["defer_plan", "reschedule_session", "list_sessions"]);
    h.reject("defer_plan", defer.clone(), "forbidden");
    h.ctx.grants = None;
    let new = h.call("defer_plan", defer).await;
    assert_eq!(new["start"], "12:00");
    h.call("create_event",json!({"title":"Afternoon off","list_id":h.inbox,"day":"2027-01-13","start":"12:00","minutes":300})).await;
    h.reject(
        "defer_plan",
        json!({"id":block,"expected_revision":new["revision"],"when":"later_today"}),
        "no_opening",
    );
    let entry = id(&h.call("add_to_day_list", json!({"task_id":task})).await);
    h.call(
        "defer_plan",
        json!({"id":entry,"expected_revision":h.plan(entry).revision,"when":"later_today"}),
    )
    .await;
    assert_eq!(h.plan(entry).alert, "13:15");
    assert_eq!(h.plan(entry).start, None);
    h.call(
        "defer_plan",
        json!({"id":entry,"expected_revision":h.plan(entry).revision,"when":"next_week"}),
    )
    .await;
    assert_eq!(h.plan(entry).day, date("2027-01-20"));
    h.call(
        "defer_plan",
        json!({"id":entry,"expected_revision":h.plan(entry).revision,"when":"next_week"}),
    )
    .await;
    assert_eq!(h.plan(entry).day, date("2027-01-27"));
    assert_eq!(h.plan(block).day, date("2027-01-13"));
}

#[tokio::test]
async fn explicit_due_alert_and_occurrence_override_are_independent() {
    let mut h = Harness::new().await;
    let task=id(&h.call("create_task",json!({"title":"Prepare","list_id":h.inbox,"due":"2027-01-31","session":{"day":"2027-01-14","start":"08:00","repeat":"weekly","until":"2027-01-29"}})).await);
    let session = h.item(task).plans[0].id;
    h.call("set_reminder",json!({"source":"deadline","id":task,"expected_revision":h.item(task).revision,"when_due":"day_before"})).await;
    h.call("set_reminder",json!({"source":"item","id":task,"expected_revision":h.item(task).revision,"minutes_before":[0,5]})).await;
    let m=id(&h.call("set_reminder",json!({"source":"plan","id":session,"expected_revision":h.plan(session).revision,"occurrence":"2027-01-21","scope":"once","off":true})).await);
    assert_eq!(h.plan(m).alert, "off");
    let end = Utc.with_ymd_and_hms(2027, 1, 31, 23, 59, 59).unwrap();
    let alarms = time::alarms(&h.data, h.ctx.now, end);
    assert_eq!(alarms.len(), 5);
    assert!(alarms.iter().all(|a| a.day != date("2027-01-21")));
    let due = alarms.iter().find(|a| a.plan_id.is_none()).unwrap();
    let result = h
        .call(
            "snooze_reminder",
            json!({"id":due.id,"expected_revision":due.revision,"until":due.at+300_000}),
        )
        .await;
    let snoozed = time::alarm(&h.data, &due.id).unwrap();
    assert_eq!(snoozed.at, due.at + 300_000);
    assert_eq!(result["alarm_revision"], snoozed.revision);
    h.reject(
        "dismiss_reminder",
        json!({"id":due.id,"expected_revision":due.revision}),
        "conflict",
    );
    h.call(
        "dismiss_reminder",
        json!({"id":due.id,"expected_revision":snoozed.revision}),
    )
    .await;
    assert!(time::alarm(&h.data, &due.id).is_none());
    assert_eq!(h.item(task).due_alert, "before");
    h.call(
        "delete_reminder",
        json!({"id":m,"expected_revision":h.plan(m).revision,"source":"plan"}),
    )
    .await;
    assert_eq!(time::alarms(&h.data, h.ctx.now, end).len(), 6);
    assert_eq!(h.item(task).timing, "5,0");
    h.call(
        "delete_reminder",
        json!({"id":task,"expected_revision":h.item(task).revision,"source":"deadline"}),
    )
    .await;
    assert_eq!(h.item(task).due_alert, "");
}

#[tokio::test]
async fn named_agent_can_manage_collections_without_broad_mutation_rights() {
    use axum::http::{HeaderMap, header};
    use planner::{auth, operations::run};
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("agents.sqlite"), chrono_tz::UTC)
        .await
        .unwrap();
    let code = auth::issue(&mut db.pool.acquire().await.unwrap())
        .await
        .unwrap()
        .code;
    let (_, cookie) = auth::pair(
        &db,
        auth::Pair {
            code,
            name: "Local".into(),
            native: false,
        },
    )
    .await
    .unwrap();
    let mut browser = HeaderMap::new();
    browser.insert(
        header::COOKIE,
        format!("{}={}", auth::COOKIE, cookie.unwrap())
            .parse()
            .unwrap(),
    );
    let admin = auth::Key::parse(&browser).unwrap();
    let mut grants = vec![
        "create_list",
        "rename_list",
        "create_view",
        "rename_view",
        "update_view",
        "list_views",
        "list_lists",
        "get_view",
    ];
    let registration = auth::administer(
        &db,
        &admin,
        "agents",
        json!({"name":"Organizer","preset":"custom","tools":grants}),
    )
    .await
    .unwrap();
    let mut bearer = HeaderMap::new();
    bearer.insert(
        header::AUTHORIZATION,
        format!("Bearer {}", registration["token"].as_str().unwrap())
            .parse()
            .unwrap(),
    );
    let key = auth::Key::parse(&bearer).unwrap();
    let new = json!({"name":"Atlas","operation_id":Uuid::new_v4()});
    let list = run(&db, &key, "create_list", new.clone()).await.unwrap();
    let orig = run(
        &db,
        &key,
        "create_view",
        json!({"name":"Work","lists":[list["id"]],"operation_id":Uuid::new_v4()}),
    )
    .await
    .unwrap();
    let view=run(&db,&key,"rename_view",json!({"id":orig["id"],"expected_revision":orig["revision"],"name":"Studio","operation_id":Uuid::new_v4()})).await.unwrap();
    let renamed=run(&db,&key,"rename_list",json!({"id":list["id"],"expected_revision":list["revision"],"name":"Product","operation_id":Uuid::new_v4()})).await.unwrap();
    let info = run(&db, &key, "get_view", json!({"id":"Studio"}))
        .await
        .unwrap();
    assert_eq!(info["view"]["lists"][0]["id"], list["id"]);
    assert_eq!(info["view"]["lists"][0]["name"], "Product");
    let duplicate = run(&db, &key, "create_list", new.clone()).await.unwrap();
    assert_eq!(
        duplicate, list,
        "retrying a create must return the original receipt"
    );
    let delete_view =
        json!({"id":view["id"],"expected_revision":view["revision"],"operation_id":Uuid::new_v4()});
    let delete_list = json!({"id":renamed["id"],"expected_revision":renamed["revision"],"operation_id":Uuid::new_v4()});
    assert_eq!(
        run(&db, &key, "delete_view", delete_view.clone())
            .await
            .unwrap_err()
            .code,
        "forbidden"
    );
    assert_eq!(
        run(&db, &key, "delete_list", delete_list.clone())
            .await
            .unwrap_err()
            .code,
        "forbidden"
    );
    grants.extend(["delete_list", "delete_view"]);
    auth::administer(
        &db,
        &admin,
        "grants",
        json!({"id":registration["id"],"preset":"custom","tools":grants}),
    )
    .await
    .unwrap();
    assert_eq!(
        run(&db, &key, "delete_list", delete_list.clone())
            .await
            .unwrap_err()
            .code,
        "conflict"
    );
    run(&db, &key, "delete_view", delete_view).await.unwrap();
    run(&db, &key, "delete_list", delete_list).await.unwrap();
    assert_eq!(
        run(&db, &key, "create_list", new.clone()).await.unwrap(),
        list
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM lists")
            .fetch_one(&db.pool)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM views")
            .fetch_one(&db.pool)
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        run(
            &db,
            &key,
            "create_task",
            json!({"list_id":list["id"],"title":"No","operation_id":Uuid::new_v4()})
        )
        .await
        .unwrap_err()
        .code,
        "forbidden"
    );
    auth::administer(&db, &admin, "revoke", json!({"id":registration["id"]}))
        .await
        .unwrap();
    assert_eq!(
        run(&db, &key, "create_list", new).await.unwrap_err().code,
        "unauthorized"
    );
}

#[tokio::test]
async fn split_receipts_return_exception_and_source_series_revisions() {
    let mut h = Harness::new().await;
    let task = h.task("Commuting").await;
    let mut series = h
        .call(
            "schedule_session",
            json!({"task_id":task,"day":"2027-01-11","start":"08:00","repeat":"weekly"}),
        )
        .await;
    let source = id(&series);
    let mut revision = series["revision"].clone();
    for (command, date, mut args) in [
        (
            "reschedule_session",
            "2027-01-11",
            json!({"scope":"once","day":"2027-01-12"}),
        ),
        ("finish_session", "2027-01-18", json!({})),
        ("defer_plan", "2027-01-25", json!({"when":"later_today"})),
    ] {
        let exception = Uuid::new_v4();
        args["id"] = json!(source);
        args["expected_revision"] = revision;
        args["occurrence"] = json!(date);
        args["exception_id"] = json!(task);
        h.reject(command, args.clone(), "conflict");
        args["exception_id"] = json!(exception);
        series = h.call(command, args).await;
        assert_eq!(id(&series), exception);
        assert_eq!(series["series_id"], json!(source));
        assert_eq!(series["series_revision"], h.plan(source).revision);
        assert_eq!(series["series_removed"], false);
        revision = series["series_revision"].clone();
    }
    // No occurrences before February remain on the original series.
    let replacement = Uuid::new_v4();
    let mut shift = json!({
        "id":source,"expected_revision":revision,"occurrence":"2027-02-01",
        "scope":"all","day":"2027-02-01","start":"10:45","exception_id":replacement
    });
    h.reject("reschedule_session", shift.clone(), "invalid_input");
    shift["scope"] = json!("future");
    let moved = h.call("reschedule_session", shift).await;
    assert_eq!(id(&moved), replacement);
    assert_eq!(moved["series_id"], json!(source));
    assert_eq!(moved["series_removed"], true);
    assert!(moved["series_revision"].is_null());
    assert!(h.item(task).plans.iter().all(|p| p.id != source));
}

#[tokio::test]
async fn simultaneous_time_and_repeat_edits_split_once_and_require_both_grants() {
    let mut h = Harness::new().await;
    let task = h.task("Proofread").await;
    let plan = id(&h
        .call(
            "schedule_session",
            json!({"task_id":task,"day":"2027-01-13","start":"09:00","repeat":"weekly"}),
        )
        .await);
    let exception = Uuid::new_v4();
    let req = json!({"id":plan,"expected_revision":h.plan(plan).revision,"day":"2027-01-21","start":"15:00","scope":"future","occurrence":"2027-01-20","exception_id":exception,"rule":{"action":"set","repeat":"daily","until":"2027-01-31"}});
    h.allow(&["reschedule_session"]);
    h.reject("reschedule_session", req.clone(), "forbidden");
    h.allow(&["reschedule_session", "set_recurrence"]);
    let change = h.call("reschedule_session", req).await;
    assert_eq!(id(&change), exception);
    assert_eq!(h.item(task).plans.len(), 2);
    assert_eq!(h.plan(plan).until, Some(date("2027-01-19")));
    assert_eq!(h.plan(exception).repeat.as_deref(), Some("daily"));
    assert_eq!(h.plan(exception).start, Some(900));
    let req = json!({"id":exception,"expected_revision":h.plan(exception).revision,"day":"2027-01-23","scope":"all","occurrence":"2027-01-21","rule":{"action":"remove"}});
    h.reject("reschedule_session", req.clone(), "forbidden");
    h.allow(&["reschedule_session", "delete_recurrence"]);
    h.call("reschedule_session", req).await;
    assert_eq!(h.plan(exception).repeat, None);
    assert_eq!(h.plan(exception).day, date("2027-01-23"));
}

#[tokio::test]
async fn saved_view_rules_round_trip_and_protect_all_list_and_tag_references() {
    let mut h = Harness::new().await;
    let home = id(&h.call("create_list", json!({"name":"Home"})).await);
    let mut tags = Vec::new();
    for name in ["work", "email", "calls", "waiting"] {
        tags.push(h.call("create_tag", json!({"name":name})).await);
    }
    let ids = tags.iter().map(id).collect::<Vec<_>>();
    for bad in [
        json!({}),
        json!({"lists":[]}),
        json!({"lists":[home,home]}),
        json!({"all_lists":true,"lists":[home]}),
        json!({"lists":[home],"exclude_lists":[h.inbox]}),
        json!({"all_lists":true,"exclude_lists":[home,home]}),
        json!({"all_lists":true,"exclude_lists":[Uuid::new_v4()]}),
        json!({"all_lists":true,"tags_none":[Uuid::new_v4()]}),
        json!({"all_lists":true,"tags_all":[ids[0]],"tags_any":[ids[0]]}),
        json!({"all_lists":true,"tags_any":[ids[1]],"tags_none":[ids[1]]}),
        json!({"lists":[home],"tag":ids[0]}),
        json!({"all_lists":true,"focus":true}),
        json!({"all_lists":true,"focus_on_open":"always"}),
    ] {
        let mut args = bad;
        args["name"] = json!("Invalid view");
        h.reject("create_view", args, "invalid_input");
    }
    let created = h
        .call(
            "create_view",
            json!({"name":"Outreach","all_lists":true,"exclude_lists":[home],
        "tags_all":[ids[0]],"tags_any":[ids[1],ids[2]],"tags_none":[ids[3]],"focus_on_open":"on"}),
        )
        .await;
    let view = &h.data.views[0];
    assert!(view.lists.is_empty() && view.focus_on_open == FocusOnOpen::On);
    assert_eq!(view.exclude_lists, [home]);
    assert_eq!(view.tags_all, ids[0..1]);
    assert_eq!(view.tags_any, ids[1..3]);
    assert_eq!(view.tags_none, ids[3..]);
    for t in &tags {
        h.reject(
            "delete_tag",
            json!({"id":t["id"],"expected_revision":t["revision"]}),
            "conflict",
        );
    }
    let del = json!({"id":home,"expected_revision":h.data.lists.iter().find(|l|l.id==home).unwrap().revision});
    h.reject("delete_list", del.clone(), "conflict");
    let edit =
        json!({"id":created["id"],"expected_revision":created["revision"],"lists":[h.inbox]});
    h.reject("update_view", edit.clone(), "invalid_input");
    let mut edit = edit;
    edit["focus_on_open"] = json!("off");
    h.call("update_view", edit.clone()).await;
    h.reject("update_view", edit, "conflict");
    let v = &h.data.views[0];
    assert_eq!(v.lists, [h.inbox]);
    assert!(
        v.exclude_lists.is_empty()
            && v.tag_ids().next().is_none()
            && v.focus_on_open == FocusOnOpen::Off
    );
    h.call("delete_list", del).await;
    for t in &tags {
        h.call(
            "delete_tag",
            json!({"id":t["id"],"expected_revision":t["revision"]}),
        )
        .await;
    }
}
