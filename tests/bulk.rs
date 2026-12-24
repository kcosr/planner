//! Group commands and copies through their published contracts, stored and
//! reloaded between calls like the single-task commands.
use chrono::{NaiveDate, TimeZone, Utc};
use planner::{
    changes, commands,
    db::Database,
    model::{Completion, Data, DueRepeat, Error, Item, Plan, Step},
    registry::{Context, tool, tools, with_grants},
    time,
};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;

#[path = "bulk/day_moves.rs"]
mod day_moves;

struct Harness {
    _dir: tempfile::TempDir,
    db: Database,
    data: Data,
    ctx: Context,
    inbox: Uuid,
}

fn day(s: &str) -> NaiveDate {
    s.parse().unwrap()
}
fn id(v: &Value) -> Uuid {
    v["id"].as_str().unwrap().parse().unwrap()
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
        let ctx = Context {
            seq: snapshot.seq,
            epoch: snapshot.epoch,
            // A Wednesday.
            now: Utc.with_ymd_and_hms(2027, 1, 13, 11, 15, 0).unwrap(),
            grants: None,
        };
        Self {
            _dir: dir,
            db,
            inbox: snapshot.data.lists[0].id,
            data: (*snapshot.data).clone(),
            ctx,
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
            "a rejected {name} must not save anything"
        );
        error
    }
    async fn call(&mut self, name: &str, args: Value) -> Value {
        self.used(name, args).await.0
    }
    async fn used(&mut self, name: &str, args: Value) -> (Value, BTreeSet<String>) {
        let op = tool(name).unwrap();
        let mut wire = args.clone();
        wire["operation_id"] = json!(Uuid::new_v4());
        op.validate_input(&wire).unwrap();
        let before = self.data.clone();
        let (response, used) = with_grants(|| commands::run(name, args, &mut self.data, &self.ctx))
            .unwrap_or_else(|e| panic!("{name}: {e:?}"));
        op.validate_output(&response).unwrap();
        self.store(before).await;
        (response, used)
    }
    async fn store(&mut self, before: Data) {
        changes::validate(&self.data).unwrap();
        self.ctx.seq += 1;
        let mut tx = self.db.write().await.unwrap();
        sqlx::query("INSERT INTO changes(seq,actor,op,action,at) VALUES(?,'actor',?,'test',?)")
            .bind(self.ctx.seq)
            .bind(Uuid::new_v4().to_string())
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
        self.data = (*after.data).clone();
    }
    /// Store a task shape directly, including history no command can produce.
    async fn seed(&mut self, mut item: Item) -> Uuid {
        let before = self.data.clone();
        item.id = Uuid::new_v4();
        item.list = self.inbox;
        for plan in &mut item.plans {
            plan.id = Uuid::new_v4();
        }
        for step in &mut item.checklist {
            step.id = Uuid::new_v4();
        }
        let id = item.id;
        self.data.items.push(item);
        self.store(before).await;
        id
    }
    async fn task(&mut self, title: &str) -> Uuid {
        let args = json!({"list_id":self.inbox,"title":title});
        id(&self.call("create_task", args).await)
    }
    async fn list(&mut self, name: &str) -> Uuid {
        id(&self.call("create_list", json!({"name":name})).await)
    }
    async fn tag(&mut self, name: &str) -> Uuid {
        id(&self.call("create_tag", json!({"name":name})).await)
    }
    fn item(&self, id: Uuid) -> &Item {
        self.data.items.iter().find(|i| i.id == id).unwrap()
    }
    fn edits(&self, ids: &[Uuid]) -> Value {
        ids.iter()
            .map(|id| json!({"id":id,"expected_revision":self.item(*id).revision}))
            .collect()
    }
    fn titles(&self, list: Uuid) -> Vec<&str> {
        let mut rows: Vec<_> = self.data.items.iter().filter(|i| i.list == list).collect();
        rows.sort_by_key(|i| i.order);
        rows.iter().map(|i| i.title.as_str()).collect()
    }
    fn on_day(&self, date: &str) -> Vec<&str> {
        let mut rows: Vec<_> = self
            .data
            .items
            .iter()
            .flat_map(|i| i.plans.iter().map(move |p| (p, i)))
            .filter(|(p, _)| p.day == day(date) && p.start.is_none())
            .collect();
        rows.sort_by_key(|(p, _)| p.order);
        rows.iter().map(|(_, i)| i.title.as_str()).collect()
    }
}

#[tokio::test]
async fn a_group_moves_tags_stars_and_plans_in_the_given_order() {
    let mut h = Harness::new().await;
    let (a, b, c) = (h.task("A").await, h.task("B").await, h.task("C").await);
    let (work, old, new) = (h.list("Work").await, h.tag("old").await, h.tag("new").await);
    let args = json!({"id":b,"expected_revision":h.item(b).revision,"tag_id":old});
    h.call("attach_tag", args).await;
    let args = json!({"task_id":b,"day":"2027-01-13","start":"14:00"});
    h.call("schedule_session", args).await;
    let args = json!({"task_id":a,"day":"2027-01-14"});
    let kept = h.call("add_to_day_list", args).await;
    let args = json!({
        "tasks":h.edits(&[c, b, a]),"list_id":work,"add_tags":[new],"remove_tags":[old],
        "starred":true,"day":"2027-01-14","day_at_top":true
    });
    let result = h.call("update_tasks", args).await;

    assert_eq!(h.titles(work), ["C", "B", "A"]);
    assert_eq!(h.on_day("2027-01-14"), ["C", "B", "A"]);
    for task in [a, b, c] {
        let item = h.item(task);
        assert_eq!(item.tags, [new]);
        assert!(item.focus && !item.done);
    }
    assert_eq!(h.item(b).plans.len(), 2, "the earlier session stays");
    let rows = result["tasks"].as_array().unwrap();
    assert_eq!(
        rows.iter().map(id).collect::<Vec<_>>(),
        [c, b, a],
        "receipts follow the request"
    );
    assert_eq!(rows[2]["day_entry_id"], kept["id"]);
    assert_eq!(rows[2]["day_entry_revision"], kept["revision"]);
    for row in rows {
        let item = h.item(id(row));
        assert_eq!(row["revision"], item.revision);
        assert_eq!(row["changed"], true);
        let entry = item
            .plans
            .iter()
            .find(|p| json!(p.id) == row["day_entry_id"]);
        assert_eq!(row["day_entry_revision"], entry.unwrap().revision);
    }

    // Repeating the same request is harmless and reports that nothing changed.
    let revision = h.item(a).revision;
    let args = json!({"tasks":h.edits(&[a, b]),"list_id":work,"day":"2027-01-14"});
    let again = h.call("update_tasks", args).await;
    assert_eq!(again["tasks"][0]["changed"], false);
    assert_eq!(again["tasks"][0]["revision"], revision);
    assert_eq!(h.item(a).revision, revision);
}

#[tokio::test]
async fn completing_a_group_records_each_repeating_occurrence_once() {
    let mut h = Harness::new().await;
    let plain = h.task("Plain").await;
    let mut repeats = Vec::new();
    for (title, due, rule) in [
        ("Rent", "2027-01-31", DueRepeat::Monthly { day: 31 }),
        (
            "Filter",
            "2027-01-10",
            DueRepeat::AfterCompletion { days: 90 },
        ),
    ] {
        let item = Item {
            title: title.into(),
            due: Some(day(due)),
            due_repeat: Some(rule),
            checklist: vec![Step {
                title: "Check".into(),
                done: true,
                ..Default::default()
            }],
            ..Default::default()
        };
        repeats.push(h.seed(item).await);
    }
    let group = [plain, repeats[0], repeats[1]];
    let args = json!({"tasks":h.edits(&group),"done":true});
    let result = h.call("update_tasks", args.clone()).await;
    assert!(h.item(plain).done);
    assert!(result["tasks"][0]["due"].is_null() && result["tasks"][0]["completion_id"].is_null());
    for (n, next) in [(1, "2027-02-28"), (2, "2027-04-13")] {
        let item = h.item(group[n]);
        assert!(!item.done && item.checklist[0].done);
        assert_eq!(item.due, Some(day(next)));
        let row = &result["tasks"][n];
        assert_eq!((&row["due"], &row["changed"]), (&json!(next), &json!(true)));
        assert_eq!(row["completion_id"], json!(item.completions[0].id));
        assert_eq!(item.completions[0].completed_on, day("2027-01-13"));
    }
    // The request names the revisions it read, so it cannot settle the next one.
    let error = h.reject("update_tasks", args, "conflict");
    assert_eq!(error.details.unwrap()["changed"], json!(group));

    // Reopening a repeating task removes history, which has its own permission.
    let args = |h: &Harness, ids: &[Uuid]| json!({"tasks":h.edits(ids),"done":false});
    h.allow(&["update_tasks", "reopen_task"]);
    let error = h.reject("update_tasks", args(&h, &group), "forbidden");
    assert!(error.message.contains("delete_completion"), "{error:?}");
    h.call("update_tasks", args(&h, &[plain])).await;
    assert!(!h.item(plain).done);
    let grants = ["update_tasks", "reopen_task", "delete_completion"];
    h.allow(&grants);
    let removed = h.item(repeats[0]).completions[0].id;
    let (result, used) = h.used("update_tasks", args(&h, &group)).await;
    assert_eq!(used, grants.iter().map(|g| g.to_string()).collect());
    assert_eq!(result["tasks"][0]["changed"], false);
    assert_eq!(result["tasks"][1]["completion_id"], json!(removed));
    for (n, due) in [(1, "2027-01-31"), (2, "2027-01-10")] {
        let item = h.item(group[n]);
        assert_eq!(item.due, Some(day(due)));
        assert!(item.completions.is_empty() && item.checklist[0].done);
        assert_eq!(result["tasks"][n]["due"], due);
    }
}

#[tokio::test]
async fn one_problem_rejects_the_whole_group_and_names_every_stale_task() {
    let mut h = Harness::new().await;
    let (a, b, c) = (h.task("A").await, h.task("B").await, h.task("C").await);
    let args = json!({"list_id":h.inbox,"title":"Meet","day":"2027-01-14","start":"09:00"});
    let event = id(&h.call("create_event", args).await);
    let unknown = Uuid::new_v4();
    let mut tasks = h.edits(&[a, b, c]);
    tasks[1]["expected_revision"] = json!(0);
    tasks[2]["expected_revision"] = json!(0);
    for extra in [unknown, event] {
        let edit = json!({"id":extra,"expected_revision":1});
        tasks.as_array_mut().unwrap().push(edit);
    }
    let error = h.reject(
        "update_tasks",
        json!({"tasks":tasks,"done":true}),
        "conflict",
    );
    assert_eq!(
        error.details,
        Some(json!({"changed":[b, c],"missing":[unknown, event]}))
    );

    let tasks = h.edits(&[a, b]);
    let missing = Uuid::new_v4();
    for (args, code) in [
        (json!({"starred":true,"list_id":missing}), "not_found"),
        (json!({"starred":true,"add_tags":[missing]}), "not_found"),
        (json!({}), "invalid_input"),
        (
            json!({"add_tags":[missing],"remove_tags":[missing]}),
            "invalid_input",
        ),
    ] {
        let mut args = args;
        args["tasks"] = tasks.clone();
        h.reject("update_tasks", args, code);
    }
    let twice = json!({"tasks":h.edits(&[a, a]),"starred":true});
    h.reject("update_tasks", twice, "invalid_input");
    h.reject(
        "update_tasks",
        json!({"tasks":[],"starred":true}),
        "invalid_input",
    );
}

#[tokio::test]
async fn every_effect_of_a_group_needs_its_own_permission() {
    let mut h = Harness::new().await;
    let task = h.task("A").await;
    let (list, tag) = (h.list("Work").await, h.tag("x").await);
    let effects = [
        ("move_task_to_list", json!({"list_id":list})),
        ("attach_tag", json!({"add_tags":[tag]})),
        ("detach_tag", json!({"remove_tags":[tag]})),
        ("set_starred", json!({"starred":true})),
        ("add_to_day_list", json!({"day":"2027-01-14"})),
        ("complete_task", json!({"done":true})),
        ("reopen_task", json!({"done":false})),
    ];
    for (grant, effect) in &effects {
        let mut args = effect.clone();
        args["tasks"] = h.edits(&[task]);
        // Neither the group tool nor every other effect is enough.
        let mut others: Vec<_> = effects.iter().map(|e| e.0).filter(|g| g != grant).collect();
        others.push("update_tasks");
        h.allow(&others);
        let error = h.reject("update_tasks", args.clone(), "forbidden");
        assert!(error.message.contains(grant), "{error:?}");
        h.allow(&[grant]);
        h.reject("update_tasks", args.clone(), "forbidden");
        h.allow(&["update_tasks", grant]);
        let (_, used) = h.used("update_tasks", args).await;
        assert_eq!(
            used,
            BTreeSet::from(["update_tasks".into(), grant.to_string()])
        );
    }

    let base = json!({"list_id":h.inbox,"tasks":[{"title":"New"}]});
    let with = |key: &str, value: Value| {
        let mut args = base.clone();
        args[key] = value;
        args
    };
    for (grant, args) in [
        ("create_task", base.clone()),
        ("attach_tag", with("tags", json!([tag]))),
        (
            "attach_tag",
            with("tasks", json!([{"title":"New","tags":[tag]}])),
        ),
        (
            "set_due_date",
            with("tasks", json!([{"title":"New","due":"2027-02-01"}])),
        ),
        ("set_starred", with("starred", json!(true))),
        ("add_to_day_list", with("day", json!("2027-01-14"))),
    ] {
        let all = [
            "create_tasks",
            "create_task",
            "attach_tag",
            "set_due_date",
            "set_starred",
            "add_to_day_list",
        ];
        let others: Vec<_> = all.into_iter().filter(|g| *g != grant).collect();
        h.allow(&others);
        let error = h.reject("create_tasks", args.clone(), "forbidden");
        assert!(error.message.contains(grant), "{error:?}");
        h.allow(&["create_tasks", "create_task", grant]);
        let (_, used) = h.used("create_tasks", args).await;
        assert!(used.contains(grant));
    }
}

#[tokio::test]
async fn new_groups_keep_their_order_at_either_end() {
    let mut h = Harness::new().await;
    let old = h.task("Old").await;
    let tag = h.tag("errand").await;
    let args = json!({"task_id":old,"day":"2027-01-14"});
    h.call("add_to_day_list", args).await;
    let first = Uuid::new_v4();
    let args = json!({
        "list_id":h.inbox,"at_top":true,"tags":[tag],"starred":true,"day":"2027-01-14","day_at_top":true,
        "tasks":[{"id":first,"title":"One","notes":"n","url":"https://example.com","tags":[tag]},{"title":"Two"}]
    });
    let result = h.call("create_tasks", args).await;
    assert_eq!(id(&result["tasks"][0]), first);
    assert_eq!(h.titles(h.inbox), ["One", "Two", "Old"]);
    assert_eq!(h.on_day("2027-01-14"), ["One", "Two", "Old"]);
    let item = h.item(first);
    assert_eq!((item.tags.as_slice(), item.focus), ([tag].as_slice(), true));
    assert_eq!(
        (item.notes.as_str(), item.url.as_str()),
        ("n", "https://example.com")
    );
    assert_eq!(result["tasks"][0]["revision"], item.revision);
    assert_eq!(result["tasks"][0]["day_entry_id"], json!(item.plans[0].id));

    let args =
        json!({"list_id":h.inbox,"day":"2027-01-14","tasks":[{"title":"Three"},{"title":"Four"}]});
    h.call("create_tasks", args).await;
    assert_eq!(h.titles(h.inbox), ["One", "Two", "Old", "Three", "Four"]);
    assert_eq!(
        h.on_day("2027-01-14"),
        ["One", "Two", "Old", "Three", "Four"]
    );

    for tasks in [
        json!([]),
        json!([{"title":"Fine"},{"title":"  "}]),
        json!([{"title":"Fine"},{"title":"Bad link","url":"example"}]),
    ] {
        let args = json!({"list_id":h.inbox,"tasks":tasks});
        h.reject("create_tasks", args, "invalid_input");
    }
    let args = json!({"list_id":h.inbox,"tasks":[{"title":"Fine"},{"id":first,"title":"Taken"}]});
    h.reject("create_tasks", args, "conflict");
}

#[tokio::test]
async fn deadline_decisions_are_collected_and_stay_bound_to_each_task() {
    let mut h = Harness::new().await;
    let mut late = Vec::new();
    for (title, due) in [("A", "2027-01-14"), ("B", "2027-01-15")] {
        let args = json!({"list_id":h.inbox,"title":title,"due":due});
        late.push(id(&h.call("create_task", args).await));
    }
    late.push(h.task("C").await);
    let mut args = json!({"tasks":h.edits(&late),"day":"2027-01-20"});
    let error = h.reject("update_tasks", args.clone(), "deadline_warning");
    let warnings = error.details.unwrap()["confirm_past_due"].clone();
    assert_eq!(warnings.as_array().unwrap().len(), 2);
    assert_eq!(warnings[0]["task_id"], json!(late[0]));
    args["day_at_top"] = json!(true);
    let top = h.reject("update_tasks", args.clone(), "deadline_warning");
    assert_eq!(top.details.unwrap()["confirm_past_due"], warnings);

    args["confirm_past_due"] = json!([warnings[0]]);
    let error = h.reject("update_tasks", args.clone(), "deadline_warning");
    assert_eq!(
        error.details.unwrap()["confirm_past_due"],
        json!([warnings[1]])
    );
    // A decision made for one date does not carry over to another.
    args["confirm_past_due"] = warnings.clone();
    let mut other = args.clone();
    other["day"] = json!("2027-01-21");
    h.reject("update_tasks", other, "deadline_warning");
    h.call("update_tasks", args).await;
    assert_eq!(h.on_day("2027-01-20"), ["A", "B", "C"]);
    assert_eq!(h.item(late[0]).due, Some(day("2027-01-14")));

    // An agent that cannot read tasks does not learn a deadline either.
    h.allow(&["update_tasks", "add_to_day_list"]);
    let args = json!({"tasks":h.edits(&late),"day":"2027-01-22"});
    h.reject("update_tasks", args, "forbidden");
}

/// Due on January 23 after its January 16 occurrence was finished early.
fn weekly(title: &str) -> Item {
    Item {
        title: title.into(),
        due: Some(day("2027-01-23")),
        due_repeat: Some(DueRepeat::Weekly {}),
        completions: vec![Completion {
            id: Uuid::new_v4(),
            due: day("2027-01-16"),
            completed_on: day("2027-01-12"),
            next_due: day("2027-01-23"),
        }],
        ..Default::default()
    }
}

fn decision(item: &Item, due: &str, day: &str) -> Value {
    json!({
        "task_id":item.id,"revision":item.revision,"due":due,"day":day,
        "start":null,"minutes":null,"repeat":null,"until":null
    })
}

#[tokio::test]
async fn reopening_a_group_checks_the_day_against_each_restored_deadline() {
    let mut h = Harness::new().await;
    let review = h.seed(weekly("Review")).await;
    let done = Item {
        title: "Report".into(),
        done: true,
        due: Some(day("2027-01-18")),
        ..Default::default()
    };
    let report = h.seed(done).await;
    let free = h.task("Any time").await;
    let group = [review, report, free];
    let removed = h.item(review).completions[0].id;
    let mut args = json!({"tasks":h.edits(&group),"done":false,"starred":true,"day":"2027-01-20"});
    let expected = json!([
        decision(h.item(review), "2027-01-16", "2027-01-20"),
        decision(h.item(report), "2027-01-18", "2027-01-20"),
    ]);
    let error = h.reject("update_tasks", args.clone(), "deadline_warning");
    assert_eq!(error.details.unwrap()["confirm_past_due"], expected);

    // Only a decision about the restored deadline counts.
    for (key, value) in [
        ("due", json!("2027-01-23")),
        ("day", json!("2027-01-21")),
        ("revision", json!(h.item(review).revision + 1)),
        ("task_id", json!(free)),
    ] {
        args["confirm_past_due"] = expected.clone();
        args["confirm_past_due"][0][key] = value;
        let error = h.reject("update_tasks", args.clone(), "deadline_warning");
        assert_eq!(
            error.details.unwrap()["confirm_past_due"],
            json!([expected[0]])
        );
    }

    // A decision replaces none of the permissions.
    args["confirm_past_due"] = expected;
    let grants = [
        "update_tasks",
        "reopen_task",
        "delete_completion",
        "set_starred",
        "add_to_day_list",
        "get_task",
    ];
    for (missing, named) in [
        ("reopen_task", "reopen_task"),
        ("delete_completion", "delete_completion"),
        ("add_to_day_list", "add_to_day_list"),
        ("get_task", "Task read permission"),
    ] {
        let others: Vec<_> = grants.into_iter().filter(|g| *g != missing).collect();
        h.allow(&others);
        let error = h.reject("update_tasks", args.clone(), "forbidden");
        assert!(error.message.contains(named), "{error:?}");
    }
    h.allow(&grants);
    let (result, used) = h.used("update_tasks", args).await;
    assert_eq!(used, grants.iter().map(|g| g.to_string()).collect());
    let item = h.item(review);
    assert_eq!(item.due, Some(day("2027-01-16")));
    assert!(item.completions.is_empty() && !h.item(report).done);
    assert_eq!(h.on_day("2027-01-20"), ["Review", "Report", "Any time"]);
    let row = &result["tasks"][0];
    assert_eq!(row["due"], "2027-01-16");
    assert_eq!(row["completion_id"], json!(removed));
    assert_eq!(row["day_entry_id"], json!(item.plans[0].id));
    assert_eq!(row["revision"], item.revision);
}

#[tokio::test]
async fn completing_a_group_checks_the_day_against_each_next_deadline() {
    let mut h = Harness::new().await;
    let mut weekly = weekly("Review");
    weekly.due = Some(day("2027-01-16"));
    weekly.completions.clear();
    let review = h.seed(weekly).await;
    let free = h.task("Any time").await;
    let group = [review, free];
    let mut args = json!({"tasks":h.edits(&group),"done":true,"starred":true,"day":"2027-01-25"});
    let expected = json!([decision(h.item(review), "2027-01-23", "2027-01-25")]);
    let error = h.reject("update_tasks", args.clone(), "deadline_warning");
    assert_eq!(error.details.unwrap()["confirm_past_due"], expected);
    // The deadline being settled is not the one the new entry would miss.
    args["confirm_past_due"] = json!([decision(h.item(review), "2027-01-16", "2027-01-25")]);
    let error = h.reject("update_tasks", args.clone(), "deadline_warning");
    assert_eq!(error.details.unwrap()["confirm_past_due"], expected);

    // January 20 is past the settled deadline and within the next one, so
    // there is nothing to decide and no need to read the task.
    let grants = [
        "update_tasks",
        "complete_task",
        "set_starred",
        "add_to_day_list",
    ];
    h.allow(&grants);
    h.reject("update_tasks", args.clone(), "forbidden");
    let mut within = args.clone();
    within["day"] = json!("2027-01-20");
    within["confirm_past_due"] = json!([]);
    let (result, used) = h.used("update_tasks", within).await;
    assert_eq!(used, grants.iter().map(|g| g.to_string()).collect());
    let item = h.item(review);
    assert_eq!((item.due, item.done), (Some(day("2027-01-23")), false));
    assert_eq!(item.completions[0].due, day("2027-01-16"));
    assert!(h.item(free).done);
    assert_eq!(h.on_day("2027-01-20"), ["Review", "Any time"]);
    let row = &result["tasks"][0];
    assert_eq!(row["due"], "2027-01-23");
    assert_eq!(row["completion_id"], json!(item.completions[0].id));
    assert_eq!(row["day_entry_id"], json!(item.plans[0].id));

    // The next completion can still go past its own deadline once confirmed.
    h.ctx.grants = None;
    let confirmed = decision(h.item(review), "2027-01-30", "2027-02-01");
    let args = json!({
        "tasks":h.edits(&[review]),"done":true,"day":"2027-02-01","confirm_past_due":[confirmed]
    });
    h.call("update_tasks", args).await;
    assert_eq!(h.item(review).due, Some(day("2027-01-30")));
    assert_eq!(h.on_day("2027-02-01"), ["Review"]);
}

#[tokio::test]
async fn new_tasks_with_the_same_deadline_each_need_their_own_decision() {
    let mut h = Harness::new().await;
    let mut args = json!({
        "list_id":h.inbox,"day":"2027-01-20","at_top":true,"day_at_top":true,
        "tasks":[
            {"title":"A","due":"2027-01-14"},
            {"title":"Any time"},
            {"title":"B","due":"2027-01-14"}
        ]
    });
    let error = h.reject("create_tasks", args.clone(), "deadline_warning");
    let warnings = error.details.unwrap()["confirm_past_due"].clone();
    let rows: Vec<_> = warnings
        .as_array()
        .unwrap()
        .iter()
        .map(|w| &w["row"])
        .collect();
    assert_eq!(rows, [&json!(0), &json!(2)], "both plans, in request order");
    for (given, left) in [(0, 1), (1, 0)] {
        args["confirm_past_due"] = json!([warnings[given]]);
        let error = h.reject("create_tasks", args.clone(), "deadline_warning");
        let details = error.details.unwrap();
        assert_eq!(details["confirm_past_due"], json!([warnings[left]]));
    }
    // A decision without its row, or repeated, does not stand for another.
    let mut loose = warnings[0].clone();
    loose.as_object_mut().unwrap().remove("row");
    args["confirm_past_due"] = json!([loose, warnings[0], warnings[0]]);
    h.reject("create_tasks", args.clone(), "deadline_warning");
    args["confirm_past_due"] = warnings;
    h.call("create_tasks", args).await;
    assert_eq!(h.on_day("2027-01-20"), ["A", "Any time", "B"]);

    // The single-task command keeps its own shape without either identity.
    let args = json!({
        "list_id":h.inbox,"title":"One","due":"2027-01-14",
        "session":{"day":"2027-01-20","start":"09:00"}
    });
    let error = h.reject("create_task", args, "deadline_warning");
    let warning = error.details.unwrap()["confirm_past_due"].clone();
    assert!(warning.get("row").is_none() && warning.get("source_plan_id").is_none());
}

fn plan(date: &str, start: Option<i32>) -> Plan {
    Plan {
        day: day(date),
        start,
        minutes: 30,
        ..Default::default()
    }
}

/// A finished task with every kind of current and historical plan.
fn worn(tag: Uuid) -> Item {
    Item {
        title: "Pack".into(),
        notes: "Passport".into(),
        url: "https://example.com/list".into(),
        tags: vec![tag],
        focus: true,
        done: true,
        due: Some(day("2027-03-31")),
        due_alert: "before".into(),
        due_repeat: Some(DueRepeat::Monthly { day: 31 }),
        completions: vec![Completion {
            id: Uuid::new_v4(),
            due: day("2027-02-28"),
            completed_on: day("2027-01-12"),
            next_due: day("2027-03-31"),
        }],
        timing: "15".into(),
        keep_on_list: true,
        created_at: Some(Utc.with_ymd_and_hms(2025, 6, 1, 8, 0, 0).unwrap()),
        checklist: vec![
            Step {
                title: "Socks".into(),
                done: true,
                order: 1024,
                ..Default::default()
            },
            Step {
                title: "Charger".into(),
                order: 2048,
                ..Default::default()
            },
        ],
        plans: vec![
            plan("2027-01-12", None),
            plan("2027-01-12", Some(600)),
            Plan {
                finished: true,
                ..plan("2027-01-14", Some(600))
            },
            Plan {
                alert: "08:30".into(),
                ..plan("2027-01-14", None)
            },
            Plan {
                alert: "5,0".into(),
                carry: Some("07:00".into()),
                ..plan("2027-01-15", Some(660))
            },
            Plan {
                repeat: Some("weekly".into()),
                until: Some(day("2027-02-17")),
                skip: vec![day("2027-01-06"), day("2027-01-27")],
                ..plan("2026-12-30", Some(720))
            },
            Plan {
                repeat: Some("daily".into()),
                until: Some(day("2027-01-10")),
                ..plan("2027-01-01", Some(480))
            },
        ],
        ..Default::default()
    }
}

#[tokio::test]
async fn a_plain_copy_is_an_open_task_without_schedule_or_history() {
    let mut h = Harness::new().await;
    let tag = h.tag("travel").await;
    let source = h.seed(worn(tag)).await;
    let before = h.item(source).clone();
    let revision = before.revision;
    let new = Uuid::new_v4();
    let args = json!({"id":source,"expected_revision":revision,"new_id":new,"title":"Pack again"});
    let result = h.call("duplicate_task", args).await;
    assert_eq!((id(&result), &result["kind"]), (new, &json!("task")));
    let copy = h.item(new);
    assert_eq!(result["revision"], copy.revision);
    let steps: Vec<_> = copy
        .checklist
        .iter()
        .map(|s| (s.title.as_str(), s.done, s.revision))
        .collect();
    assert_eq!(
        steps,
        [
            ("Socks", false, copy.revision),
            ("Charger", false, copy.revision)
        ]
    );
    let ids = |i: &Item| i.checklist.iter().map(|s| s.id).collect::<BTreeSet<_>>();
    assert!(ids(copy).is_disjoint(&ids(&before)));
    assert_eq!(
        *copy,
        Item {
            id: new,
            revision: copy.revision,
            order: copy.order,
            title: "Pack again".into(),
            list: h.inbox,
            notes: before.notes.clone(),
            url: before.url.clone(),
            tags: vec![tag],
            focus: true,
            keep_on_list: true,
            checklist: copy.checklist.clone(),
            created_at: Some(h.ctx.now),
            ..Default::default()
        }
    );
    assert_eq!(*h.item(source), before, "the source is untouched");
    assert_eq!(h.titles(h.inbox), ["Pack", "Pack again"]);

    let work = h.list("Work").await;
    let args = json!({"id":source,"expected_revision":revision,"list_id":work,"include_tags":false,"at_top":true});
    let result = h.call("duplicate_task", args).await;
    let copy = h.item(id(&result));
    assert_eq!((copy.title.as_str(), copy.list), ("Pack", work));
    assert!(copy.tags.is_empty());

    for (args, code) in [
        (
            json!({"id":source,"expected_revision":revision + 1}),
            "conflict",
        ),
        (
            json!({"id":source,"expected_revision":revision,"new_id":source}),
            "conflict",
        ),
        (
            json!({"id":source,"expected_revision":revision,"title":" "}),
            "invalid_input",
        ),
        (
            json!({"id":source,"expected_revision":revision,"list_id":new}),
            "not_found",
        ),
        (
            json!({"id":Uuid::new_v4(),"expected_revision":1}),
            "not_found",
        ),
    ] {
        h.reject("duplicate_task", args, code);
    }
}

#[tokio::test]
async fn a_scheduled_copy_keeps_only_unfinished_plans_from_today_on() {
    let mut h = Harness::new().await;
    let tag = h.tag("travel").await;
    let source = h.seed(worn(tag)).await;
    let other = h.task("Other").await;
    let args = json!({"task_id":other,"day":"2027-01-14"});
    h.call("add_to_day_list", args).await;
    let args =
        json!({"id":source,"expected_revision":h.item(source).revision,"include_schedule":true});
    let result = h.call("duplicate_task", args.clone()).await;
    let (old, copy) = (h.item(source).clone(), h.item(id(&result)).clone());
    assert!(!copy.done);
    assert_eq!(
        (copy.due, copy.due_alert.as_str(), copy.due_repeat),
        (old.due, "before", old.due_repeat)
    );
    assert!(copy.completions.is_empty() && !old.completions.is_empty());
    assert_eq!(copy.timing, "15");
    let used: BTreeSet<_> = old.plans.iter().map(|p| p.id).collect();
    assert!(
        copy.plans
            .iter()
            .all(|p| !used.contains(&p.id) && !p.finished)
    );
    let mut plans = copy.plans.clone();
    for p in &mut plans {
        p.id = Uuid::nil();
        p.revision = 0;
        p.order = 0;
    }
    plans.sort_by_key(|p| (p.day, p.start));
    assert_eq!(
        plans,
        [
            // The weekly series continues with its remaining exception.
            Plan {
                repeat: Some("weekly".into()),
                until: Some(day("2027-02-17")),
                skip: vec![day("2027-01-27")],
                ..plan("2027-01-13", Some(720))
            },
            Plan {
                alert: "08:30".into(),
                ..plan("2027-01-14", None)
            },
            Plan {
                alert: "5,0".into(),
                carry: Some("07:00".into()),
                ..plan("2027-01-15", Some(660))
            },
        ]
    );
    assert_eq!(h.on_day("2027-01-14"), ["Pack", "Other", "Pack"]);
    let mut first = args;
    first["at_top"] = json!(true);
    first["title"] = json!("Top");
    h.call("duplicate_task", first).await;
    assert_eq!(h.on_day("2027-01-14"), ["Top", "Pack", "Other", "Pack"]);
}

fn january(date: u32) -> NaiveDate {
    NaiveDate::from_ymd_opt(2027, 1, date).unwrap()
}

/// Every date of a task's plans from today through `to`.
fn dates(item: &Item, to: &str) -> Vec<(NaiveDate, Option<i32>)> {
    let mut dates: Vec<_> = item
        .plans
        .iter()
        .flat_map(|p| {
            time::occurrences(p, january(13), day(to))
                .into_iter()
                .map(|d| (d, p.start))
        })
        .collect();
    dates.sort();
    dates
}

#[tokio::test]
async fn a_scheduled_copy_skips_dates_settled_by_a_completion() {
    let mut h = Harness::new().await;
    let source = h
        .seed(Item {
            title: "Backup".into(),
            due: Some(day("2027-01-16")),
            due_repeat: Some(DueRepeat::Weekly {}),
            plans: vec![
                plan("2027-01-13", None),
                Plan {
                    repeat: Some("daily".into()),
                    until: Some(day("2027-01-16")),
                    ..plan("2027-01-11", Some(600))
                },
            ],
            ..Default::default()
        })
        .await;
    let copy = async |h: &mut Harness| {
        let revision = h.item(source).revision;
        let args = json!({"id":source,"expected_revision":revision,"include_schedule":true});
        let copy = id(&h.call("duplicate_task", args).await);
        let item = h.item(copy);
        (item.due, dates(item, "2027-01-31"))
    };
    let today = day("2027-01-13");
    let mut both = vec![(today, None)];
    both.extend((13..=16).map(|d| (january(d), Some(600))));
    assert_eq!(copy(&mut h).await, (Some(day("2027-01-16")), both));
    // Today's work is done for the source, and so is the deadline it settled
    // early. Its copy has what is left between them.
    let args = json!({"id":source,"expected_revision":h.item(source).revision});
    h.call("complete_task", args).await;
    let rest = vec![(january(14), Some(600)), (january(15), Some(600))];
    assert_eq!(copy(&mut h).await, (Some(day("2027-01-23")), rest));
}

#[tokio::test]
async fn an_endless_copy_leaves_out_later_dates_settled_early() {
    let mut h = Harness::new().await;
    // Two weekly deadlines were settled ahead of time on January 13.
    let settled = |due: &str, next: &str| Completion {
        id: Uuid::new_v4(),
        due: day(due),
        completed_on: day("2027-01-13"),
        next_due: day(next),
    };
    let series = |repeat: &str, start: &str, skip: &[&str]| Plan {
        repeat: Some(repeat.into()),
        skip: skip.iter().map(|d| day(d)).collect(),
        ..plan(start, Some(600))
    };
    let source = h
        .seed(Item {
            title: "Backup".into(),
            due: Some(day("2027-01-30")),
            due_repeat: Some(DueRepeat::Weekly {}),
            completions: vec![
                settled("2027-01-16", "2027-01-23"),
                settled("2027-01-23", "2027-01-30"),
            ],
            plans: vec![
                // An existing exception can fall on a settled date.
                series("daily", "2027-01-11", &["2027-01-18", "2027-01-23"]),
                // Both settled dates come first here.
                series("weekly", "2027-01-16", &["2027-02-06"]),
                // Nothing has happened yet in this one.
                series("daily", "2027-01-22", &[]),
            ],
            ..Default::default()
        })
        .await;
    let copy = async |h: &mut Harness| {
        let revision = h.item(source).revision;
        let mut args = json!({"id":source,"expected_revision":revision,"include_schedule":true});
        // An endless series always goes past the deadline.
        let error = h.reject("duplicate_task", args.clone(), "deadline_warning");
        args["confirm_past_due"] = error.details.unwrap()["confirm_past_due"].take();
        id(&h.call("duplicate_task", args).await)
    };
    let first = copy(&mut h).await;
    let (old, new) = (h.item(source), h.item(first));
    assert!(new.completions.is_empty());
    let plans: Vec<_> = new.plans.iter().map(|p| (p.day, p.skip.clone())).collect();
    assert_eq!(
        plans,
        [
            (january(14), [16, 18, 23].map(january).to_vec()),
            (january(22), vec![january(23)]),
            (january(30), vec![day("2027-02-06")]),
        ]
    );
    // The copy is open on exactly the dates that are open in the source.
    let mut open = dates(old, "2027-04-30");
    open.retain(|(d, _)| !time::settled(old, *d));
    assert_eq!(dates(new, "2027-04-30"), open);

    // Moving the deadline back opens those dates again for both.
    let back = json!({"id":source,"expected_revision":h.item(source).revision,"due":"2027-01-14"});
    h.call("set_due_date", back).await;
    let second = copy(&mut h).await;
    let daily = &h.item(second).plans[0];
    assert_eq!(
        (daily.day, daily.skip.clone()),
        (january(14), [18, 23].map(january).to_vec())
    );
    assert_eq!(h.item(second).plans[1].day, january(16));
}

#[tokio::test]
async fn a_copy_leaves_out_consecutive_dates_settled_early() {
    let mut h = Harness::new().await;
    let source = h
        .seed(Item {
            title: "Practice".into(),
            due: Some(day("2027-01-15")),
            due_repeat: Some(DueRepeat::Daily {}),
            plans: vec![Plan {
                repeat: Some("daily".into()),
                until: Some(day("2027-01-19")),
                ..plan("2027-01-14", Some(600))
            }],
            ..Default::default()
        })
        .await;
    for _ in 15..=17 {
        let args = json!({"id":source,"expected_revision":h.item(source).revision});
        h.call("complete_task", args).await;
    }
    let revision = h.item(source).revision;
    let mut args = json!({"id":source,"expected_revision":revision,"include_schedule":true});
    let error = h.reject("duplicate_task", args.clone(), "deadline_warning");
    args["confirm_past_due"] = error.details.unwrap()["confirm_past_due"].take();
    let copy = id(&h.call("duplicate_task", args).await);
    let copy = h.item(copy);
    assert_eq!(copy.due, Some(january(18)));
    assert_eq!(copy.plans[0].skip, [15, 16, 17].map(january));
    let left = [14, 18, 19].map(|d| (january(d), Some(600)));
    assert_eq!(dates(copy, "2027-01-31"), left);
}

#[tokio::test]
async fn copying_needs_the_read_and_write_permission_of_everything_copied() {
    let mut h = Harness::new().await;
    let tag = h.tag("travel").await;
    let source = h.seed(worn(tag)).await;
    let bare = h.task("Bare").await;
    let args = |h: &Harness, task: Uuid, schedule: bool| json!({"id":task,"expected_revision":h.item(task).revision,"include_schedule":schedule});
    let reads = [
        "get_task",
        "list_tags",
        "list_sessions",
        "get_day_list",
        "list_reminders",
        "list_completions",
    ];
    let writes = [
        "duplicate_task",
        "create_task",
        "attach_tag",
        "create_step",
        "set_starred",
        "set_keep_on_list",
        "set_due_date",
        "set_recurrence",
        "add_to_day_list",
        "schedule_session",
        "set_reminder",
    ];
    let all: Vec<_> = reads.into_iter().chain(writes).collect();
    for grant in &all {
        let others: Vec<_> = all.iter().copied().filter(|g| g != grant).collect();
        h.allow(&others);
        let error = h.reject("duplicate_task", args(&h, source, true), "forbidden");
        assert!(error.message.contains(grant), "{error:?}");
    }
    h.allow(&all);
    let (_, used) = h.used("duplicate_task", args(&h, source, true)).await;
    assert_eq!(used, all.iter().map(|s| s.to_string()).collect());

    // Reads depend on the request, so a refusal says nothing about the task.
    h.allow(&["duplicate_task", "create_task", "get_task"]);
    for task in [source, bare] {
        let error = h.reject("duplicate_task", args(&h, task, false), "forbidden");
        assert!(error.message.contains("list_tags"), "{error:?}");
    }
    h.allow(&["duplicate_task", "create_task", "get_task", "list_tags"]);
    h.call("duplicate_task", args(&h, bare, false)).await;
}

#[tokio::test]
async fn a_copy_past_its_deadline_waits_for_one_decision_per_plan() {
    let mut h = Harness::new().await;
    // Two of the sessions are identical in every detail except their ID.
    let source = h
        .seed(Item {
            title: "Late".into(),
            due: Some(day("2027-01-14")),
            plans: vec![
                plan("2027-01-20", None),
                plan("2027-01-21", Some(600)),
                plan("2027-01-21", Some(600)),
            ],
            ..Default::default()
        })
        .await;
    let mut args =
        json!({"id":source,"expected_revision":h.item(source).revision,"include_schedule":true});
    let error = h.reject("duplicate_task", args.clone(), "deadline_warning");
    let warnings = error.details.unwrap()["confirm_past_due"].clone();
    let named: BTreeSet<_> = warnings
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["source_plan_id"].as_str().unwrap().to_owned())
        .collect();
    let plans = &h.item(source).plans;
    assert_eq!(named, plans.iter().map(|p| p.id.to_string()).collect());
    assert!(
        warnings[0]["task_id"].is_null(),
        "the copy does not exist yet"
    );
    args["confirm_past_due"] = json!([warnings[0], warnings[1]]);
    let error = h.reject("duplicate_task", args.clone(), "deadline_warning");
    let details = error.details.unwrap();
    assert_eq!(details["confirm_past_due"], json!([warnings[2]]));
    args["confirm_past_due"] = warnings;
    let result = h.call("duplicate_task", args).await;
    assert_eq!(h.item(id(&result)).plans.len(), 3);
}

#[tokio::test]
async fn a_scheduled_copy_reports_overlaps_only_with_both_calendar_grants() {
    let mut h = Harness::new().await;
    let source = h
        .seed(Item {
            title: "Focus work".into(),
            plans: vec![
                plan("2027-01-14", Some(600)),
                plan("2027-01-14", Some(615)),
                plan("2027-01-15", None),
            ],
            ..Default::default()
        })
        .await;
    let args =
        json!({"list_id":h.inbox,"title":"Meet","day":"2027-01-14","start":"10:20","minutes":30});
    let event = h.call("create_event", args).await;
    let args = |h: &Harness, schedule: bool| {
        let revision = h.item(source).revision;
        json!({"id":source,"expected_revision":revision,"include_schedule":schedule})
    };
    let sessions: Vec<_> = h
        .item(source)
        .plans
        .iter()
        .filter(|p| p.start.is_some())
        .map(|p| p.id)
        .collect();
    let mut grants = vec![
        "duplicate_task",
        "create_task",
        "get_task",
        "list_tags",
        "list_sessions",
        "get_day_list",
        "list_reminders",
        "list_completions",
        "schedule_session",
        "add_to_day_list",
    ];
    // Without events the check is incomplete, so it reports nothing at all.
    h.allow(&grants);
    let (limited, used) = h.used("duplicate_task", args(&h, true)).await;
    assert!(limited["overlaps"].is_null());
    assert!(!used.contains("list_events"));
    let copy = id(&limited);
    h.ctx.grants = None;
    let args_delete = json!({"id":copy,"expected_revision":h.item(copy).revision});
    h.call("delete_task", args_delete).await;

    grants.push("list_events");
    h.allow(&grants);
    let (plain, used) = h.used("duplicate_task", args(&h, false)).await;
    assert!(plain["overlaps"].is_null(), "nothing was scheduled");
    assert!(!used.contains("list_events"));
    let (full, used) = h.used("duplicate_task", args(&h, true)).await;
    assert!(used.contains("list_events"));
    let found: BTreeSet<_> = full["overlaps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["plan_id"].as_str().unwrap().to_owned())
        .collect();
    let mut expected: BTreeSet<_> = sessions.iter().map(ToString::to_string).collect();
    expected.insert(event["plan_id"].as_str().unwrap().into());
    assert_eq!(found, expected);
    assert_eq!(
        full["overlaps"].as_array().unwrap().len(),
        3,
        "each block once"
    );
}

#[test]
fn copied_records_are_an_owner_step_and_never_a_published_tool() {
    assert!(tools().iter().all(|t| t.name != "insert_copy"));
    for name in [
        "create_tasks",
        "update_tasks",
        "move_day_entries",
        "duplicate_task",
    ] {
        assert_eq!(tool(name).unwrap().kind, "write");
    }
}

#[tokio::test]
async fn compound_commands_check_every_requested_grant_before_looking_up_records() {
    let mut h = Harness::new().await;
    let taken = h.inbox;
    let missing = Uuid::new_v4();
    let date = "2027-01-16";
    for (grant, field) in [
        (
            "create_step",
            json!({"checklist":[{"id":taken,"title":"Pack"}]}),
        ),
        ("attach_tag", json!({"tags":[missing]})),
        ("set_due_date", json!({"due":date})),
        (
            "schedule_session",
            json!({"session":{"day":date,"start":"09:00"}}),
        ),
        (
            "set_recurrence",
            json!({"due":date,"due_repeat":{"every":"daily"}}),
        ),
        (
            "set_recurrence",
            json!({"session":{"day":date,"start":"09:00","repeat":"weekly"}}),
        ),
    ] {
        let mut args = json!({"title":"Test","id":taken,"list_id":missing});
        args.as_object_mut()
            .unwrap()
            .extend(field.as_object().unwrap().clone());
        h.allow(
            &["create_task", "schedule_session", "set_due_date"]
                .into_iter()
                .filter(|g| *g != grant)
                .collect::<Vec<_>>(),
        );
        let e = h.reject("create_task", args, "forbidden");
        assert!(e.message.contains(grant), "{e:?}");
    }
    h.allow(&["create_tasks", "create_task"]);
    for (grant, later) in [
        ("attach_tag", json!({"title":"Second","tags":[missing]})),
        ("set_due_date", json!({"title":"Second","due":date})),
    ] {
        let args = json!({"list_id":missing,"tasks":[{"id":taken,"title":"First"},later]});
        let e = h.reject("create_tasks", args, "forbidden");
        assert!(e.message.contains(grant), "{e:?}");
    }
    h.allow(&["create_event", "schedule_session"]);
    for (command, args) in [
        (
            "create_event",
            json!({"title":"Test","id":taken,"list_id":missing,"day":date,"start":"09:00","repeat":"weekly"}),
        ),
        (
            "schedule_session",
            json!({"task_id":missing,"day":date,"start":"09:00","repeat":"weekly"}),
        ),
    ] {
        let e = h.reject(command, args, "forbidden");
        assert!(e.message.contains("set_recurrence"), "{e:?}");
    }
    h.allow(&["reschedule_event", "reschedule_session"]);
    for command in ["reschedule_event", "reschedule_session"] {
        for (grant, rule) in [
            ("set_recurrence", json!({"action":"set","repeat":"weekly"})),
            ("delete_recurrence", json!({"action":"remove"})),
        ] {
            let e = h.reject(
                command,
                json!({"id":missing,"expected_revision":1,"day":date,"rule":rule}),
                "forbidden",
            );
            assert!(e.message.contains(grant), "{e:?}");
        }
    }
    h.allow(&[
        "move_session_to_day_list",
        "unschedule_session",
        "add_to_day_list",
    ]);
    for (grant, field, value) in [
        ("delete_reminder", "clear_timed_alert", json!(true)),
        ("set_reminder", "reminder", json!("09:00")),
    ] {
        let mut args = json!({"id":missing,"expected_revision":1});
        args[field] = value;
        let e = h.reject("move_session_to_day_list", args, "forbidden");
        assert!(e.message.contains(grant), "{e:?}");
    }
}

#[tokio::test]
async fn a_link_guard_does_not_distinguish_missing_and_unreadable_items() {
    let mut h = Harness::new().await;
    let task = h.task("Task").await;
    let event = id(&h
        .call(
            "create_event",
            json!({"list_id":h.inbox,"title":"Event","day":"2027-01-16","start":"09:00"}),
        )
        .await);
    let guard = |id| json!({"id":id,"text":"Append","expected_url":""});
    for (grants, hidden) in [
        (vec!["append_note"], vec![task, event]),
        (vec!["append_note", "list_events"], vec![task]),
        (vec!["append_note", "list_tasks"], vec![event]),
    ] {
        h.allow(&grants);
        let missing = h.reject("append_note", guard(Uuid::new_v4()), "forbidden");
        for id in hidden {
            let error = h.reject("append_note", guard(id), "forbidden");
            assert_eq!(error.message, missing.message);
        }
    }
    h.allow(&["append_note", "list_events", "list_tasks"]);
    h.reject("append_note", guard(Uuid::new_v4()), "not_found");
    let (_, used) = h.used("append_note", guard(task)).await;
    assert_eq!(
        used,
        BTreeSet::from(["append_note".into(), "list_tasks".into()])
    );
}

#[tokio::test]
async fn bulk_entry_and_edits_in_a_large_plan_preserve_order_and_unrelated_rows() {
    let mut h = Harness::new().await;
    let list = h.list("Work").await;
    let tags = [h.tag("one").await, h.tag("two").await, h.tag("three").await];
    // Exercise the command directly. Persisting the fixture would mostly
    // measure SQLite I/O and the enclosing transaction's snapshot checks.
    h.data.items.extend((0..10_000).map(|n| {
        Item {
            id: Uuid::new_v4(),
            list: h.inbox,
            title: format!("Existing {n}"),
            order: (n + 1) * 1024,
            plans: vec![Plan {
                id: Uuid::new_v4(),
                day: day("2027-01-16"),
                minutes: 60,
                order: (n + 1) * 1024,
                ..Default::default()
            }],
            checklist: (0..2)
                .map(|k| Step {
                    id: Uuid::new_v4(),
                    title: format!("Step {k}"),
                    order: (k + 1) * 1024,
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        }
    }));
    let tasks: Vec<_> = (0..300)
        .map(|n| json!({"title":format!("New {n}")}))
        .collect();
    let create =
        json!({"list_id":h.inbox,"tasks":tasks,"at_top":true,"day":"2027-01-16","day_at_top":true});
    let before = &h.data.items[9999];
    let mut collision = create.clone();
    collision["tasks"][299]["id"] = json!(before.checklist[1].id);
    h.reject("create_tasks", collision, "conflict");
    let result = commands::run("create_tasks", create, &mut h.data, &h.ctx).unwrap();
    let ids: Vec<_> = result["tasks"].as_array().unwrap().iter().map(id).collect();
    assert_eq!(ids.len(), 300);
    let new = &h.data.items[10_000..];
    assert!(new.windows(2).all(
        |pair| pair[0].order < pair[1].order && pair[0].plans[0].order < pair[1].plans[0].order
    ));
    assert!(new[299].order < h.data.items[0].order);
    assert!(new[299].plans[0].order < h.data.items[0].plans[0].order);
    let edits: Vec<_> = ids
        .iter()
        .map(|id| json!({"id":id,"expected_revision":0}))
        .collect();
    let update = json!({"tasks":edits,"list_id":list,"add_tags":tags,"day":"2027-01-17"});
    let result = commands::run("update_tasks", update.clone(), &mut h.data, &h.ctx).unwrap();
    assert!(
        result["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["changed"] == true)
    );
    for (i, item) in h.data.items[10_000..].iter().enumerate() {
        assert_eq!(item.id, ids[i]);
        assert_eq!(item.list, list);
        assert_eq!(item.tags, tags);
        assert_eq!(item.plans.len(), 2);
        assert_eq!(item.order, (i as i64 + 1) * 1024);
        assert_eq!(item.plans[1].order, item.order);
    }
    let again = commands::run("update_tasks", update, &mut h.data, &h.ctx).unwrap();
    assert!(
        again["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["changed"] == false)
    );
    assert!(
        h.data.items[..10_000]
            .iter()
            .all(|i| i.tags.is_empty() && i.list == h.inbox && i.plans.len() == 1)
    );
}
