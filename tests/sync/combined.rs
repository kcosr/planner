//! One task can hold a saved link, a checklist, a repeating deadline and a keep
//! choice. A change to one of them must leave the others alone through sync,
//! Undo and queries.
use super::*;
use planner::{
    commands,
    model::{Data, DueRepeat, Item},
    queries,
    registry::{Context, tool},
};

const LINK: &str = "https://example.test/read?id=7";

/// Saved on the phone with its first step checked. Returns the task and steps.
async fn saved(p: &Plan) -> [Uuid; 3] {
    let ids = [Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4()];
    let [task, first, second] = ids;
    let create = p.attempt(
        1,
        "batch",
        json!({"steps":[
            {"name":"create_task","arguments":{"id":task,"list_id":p.inbox,"title":"Read",
                "notes":"Original","url":LINK,"created_at":"2026-11-02T09:00:00Z",
                "checklist":[{"id":first,"title":"Skim"},{"id":second,"title":"Summarize"}]}},
            {"name":"set_keep_on_list","arguments":{"id":task,"expected_revision":0,"keep_on_list":true}},
            {"name":"complete_step","arguments":{"id":first,"expected_revision":0}}
        ]}),
    );
    p.push(&create).await.unwrap();
    ids
}

/// Everything the owner chose, without the server's revisions.
fn content(item: &Item) -> Item {
    let mut item = item.clone();
    item.revision = 0;
    for step in &mut item.checklist {
        step.revision = 0;
    }
    item
}

#[tokio::test]
async fn an_added_note_keeps_the_checklist_and_keep_choice_through_undo_and_deletion() {
    let p = Plan::new().await;
    let (desktop, _) = pair(&p.db, false).await;
    let [task, first, second] = saved(&p).await;
    let current = async || p.snapshot().await.data.items[0].clone();
    let original = current().await;
    assert!(original.keep_on_list && original.checklist[0].done);
    let browser = async |name: &str, arguments: Value| {
        let operation = Uuid::new_v4();
        let steps = json!([{"name":name,"arguments":arguments}]);
        operations::edit(
            &p.db,
            &desktop,
            "batch",
            json!({"operation_id":operation,"steps":steps}),
        )
        .await
        .unwrap();
        operation
    };

    // The desktop checks the other step while the phone holds an older copy.
    let step = json!({"id":second,"expected_revision":2});
    browser("complete_step", step).await;
    let note = json!({"id":task,"text":"Shared again"});
    let stale = p.batch(2, "append_note", note.clone());
    assert_eq!(p.push(&stale).await.unwrap_err().code, "stale_head");
    let append = p.batch(3, "append_note", note);
    let receipt = p.push(&append).await.unwrap();
    assert_eq!(p.push(&append).await.unwrap(), receipt);
    let mut expected = content(&original);
    expected.checklist[1].done = true;
    let mut noted = expected.clone();
    noted.notes = "Original\n\nShared again".into();
    let saved = current().await;
    assert_eq!(content(&saved), noted);
    // Only the task was edited. A queued step edit keeps its own guard.
    let revisions: Vec<_> = saved.checklist.iter().map(|s| s.revision).collect();
    assert_eq!((saved.revision, revisions), (4, vec![2, 3]));

    p.push(&p.attempt(4, "undo", json!({"undo_id":append["operation_id"]})))
        .await
        .unwrap();
    assert_eq!(content(&current().await), expected);

    let delete = browser("delete_task", json!({"id":task,"expected_revision":5})).await;
    assert!(p.snapshot().await.data.items.is_empty());
    operations::edit(
        &p.db,
        &desktop,
        "undo",
        json!({"operation_id":Uuid::new_v4(),"undo_id":delete}),
    )
    .await
    .unwrap();
    let restored = current().await;
    assert_eq!(content(&restored), expected);
    assert_eq!(restored.checklist[0].id, first);
}

#[tokio::test]
async fn agents_combine_link_checklist_and_keep_filters_with_the_grants_of_each() {
    let p = Plan::new().await;
    let [task, ..] = saved(&p).await;
    let s = p.snapshot().await;
    let agent = |grants: &[&str]| Context {
        now: "2027-01-13T12:00:00Z".parse().unwrap(),
        seq: s.seq,
        epoch: s.epoch,
        grants: Some(grants.iter().map(|g| g.to_string()).collect()),
    };
    let list = |data: &Data, grants: &[&str], args: Value| {
        let schema = tool("list_tasks").unwrap();
        schema.validate_input(&args).unwrap();
        let page = queries::run("list_tasks", args, data, &agent(grants))?;
        schema.validate_output(&page).unwrap();
        Ok::<_, planner::model::Error>(page["rows"].as_array().unwrap().clone())
    };
    let reader = [
        "list_tasks",
        "list_lists",
        "get_day_list",
        "list_sessions",
        "list_views",
    ];
    let rows = list(
        &s.data,
        &reader,
        json!({"url":LINK,"checklist":"incomplete","keep_on_list":true}),
    )
    .unwrap();
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row["id"], json!(task));
    assert_eq!(row["checklist_progress"], json!({"completed":1,"total":2}));
    assert_eq!(row["keep_on_list"], true);
    assert_eq!(row["created_at"], "2026-11-02T09:00:00Z");
    for other in [
        json!({"url":LINK,"checklist":"complete"}),
        json!({"url":LINK,"keep_on_list":false}),
        json!({"url":"https://example.test/read?id=8","checklist":"any"}),
        // The Unscheduled sidebar leaves the task out whatever its steps say.
        json!({"status":"open","placement":"none","keep_on_list":false}),
    ] {
        assert!(list(&s.data, &reader, other.clone()).unwrap().is_empty());
    }

    // Each filter still needs the grant behind the fact it reveals.
    let only_tasks = ["list_tasks"];
    assert_eq!(
        list(&s.data, &only_tasks, json!({"url":LINK,"checklist":"any"}))
            .unwrap()
            .len(),
        1
    );
    let error = list(
        &s.data,
        &only_tasks,
        json!({"url":LINK,"keep_on_list":true}),
    )
    .unwrap_err();
    assert_eq!(error.code, "forbidden");
}

#[tokio::test]
async fn completing_and_reopening_a_repeat_leaves_the_checklist_and_keep_choice() {
    let p = Plan::new().await;
    let [task, first, second] = saved(&p).await;
    let current = async || p.snapshot().await.data.items[0].clone();
    let repeat = json!({"id":task,"expected_revision":2,"due":"2027-01-31","due_repeat":{"every":"monthly"}});
    p.push(&p.batch(2, "set_due_date", repeat)).await.unwrap();
    let original = content(&current().await);
    assert_eq!(original.due_repeat, Some(DueRepeat::Monthly { day: 31 }));

    // Both kinds of progress can travel in one save.
    let completion = Uuid::new_v4();
    let save = p.attempt(
        3,
        "batch",
        json!({"steps":[
            {"name":"complete_step","arguments":{"id":second,"expected_revision":2}},
            {"name":"complete_task","arguments":{"id":task,"expected_revision":3,
                "occurrence":"2027-01-31","completed_on":"2026-12-01","completion_id":completion}}
        ]}),
    );
    p.push(&save).await.unwrap();
    let saved = current().await;
    assert_eq!(json!(saved.due), "2027-02-28");
    assert!(!saved.done);
    assert_eq!(saved.completions.len(), 1);
    let mut expected = original.clone();
    expected.checklist[1].done = true;
    let mut rest = content(&saved);
    rest.due = expected.due;
    rest.completions.clear();
    assert_eq!(
        rest, expected,
        "the next occurrence keeps every checked step"
    );

    // Unchecking a step is not a reopen, and reopening does not uncheck one.
    let uncheck = json!({"id":first,"expected_revision":2});
    p.push(&p.batch(4, "reopen_step", uncheck)).await.unwrap();
    let saved = current().await;
    assert_eq!(saved.completions[0].id, completion);
    expected.checklist[0].done = false;
    let reopen = json!({"id":task,"expected_revision":saved.revision});

    // Reopening removes the history entry, so an agent needs that grant too.
    let s = p.snapshot().await;
    let agent = |grants: &[&str]| Context {
        now: "2027-01-13T12:00:00Z".parse().unwrap(),
        seq: s.seq,
        epoch: s.epoch,
        grants: Some(grants.iter().map(|g| g.to_string()).collect()),
    };
    for (grants, allowed) in [
        (&["reopen_task"][..], false),
        (&["reopen_task", "delete_step", "reopen_step"], false),
        (&["reopen_task", "delete_completion"], true),
    ] {
        let mut data = Data::clone(&s.data);
        let result = commands::run("reopen_task", reopen.clone(), &mut data, &agent(grants));
        if allowed {
            result.unwrap();
            assert_eq!(content(&data.items[0]), expected);
        } else {
            assert_eq!(result.unwrap_err().code, "forbidden");
            assert_eq!(data, *s.data);
        }
    }
    let undoable = p.batch(5, "reopen_task", reopen);
    p.push(&undoable).await.unwrap();
    assert_eq!(content(&current().await), expected);
    p.push(&p.attempt(6, "undo", json!({"undo_id":undoable["operation_id"]})))
        .await
        .unwrap();
    assert_eq!(content(&current().await), content(&saved));
}

#[tokio::test]
async fn history_is_filtered_by_its_tasks_link_and_checklist_only_with_task_access() {
    let p = Plan::new().await;
    let [task, ..] = saved(&p).await;
    let save = p.attempt(
        2,
        "batch",
        json!({"steps":[
            {"name":"set_due_date","arguments":{"id":task,"expected_revision":2,"due":"2026-12-01",
                "due_repeat":{"every":"after_completion","days":30}}},
            {"name":"complete_task","arguments":{"id":task,"expected_revision":2,"completed_on":"2026-12-03"}}
        ]}),
    );
    p.push(&save).await.unwrap();
    let s = p.snapshot().await;
    let read = |grants: &[&str], name: &str, args: Value| {
        let ctx = Context {
            now: "2026-12-05T12:00:00Z".parse().unwrap(),
            seq: s.seq,
            epoch: s.epoch,
            grants: Some(grants.iter().map(|g| g.to_string()).collect()),
        };
        let schema = tool(name).unwrap();
        schema.validate_input(&args).unwrap();
        let out = queries::run(name, args, &s.data, &ctx)?;
        schema.validate_output(&out).unwrap();
        Ok::<_, planner::model::Error>(out)
    };
    let history = ["list_completions"];
    let both = ["list_completions", "list_tasks"];
    for (filter, expected) in [
        (json!({"url":LINK}), 1),
        (json!({"url":"https://example.test/other"}), 0),
        (json!({"checklist":"incomplete"}), 1),
        (json!({"checklist":"complete"}), 0),
    ] {
        let error = read(&history, "list_completions", filter.clone()).unwrap_err();
        assert_eq!(error.code, "forbidden", "{filter}");
        let page = read(&both, "list_completions", filter.clone()).unwrap();
        assert_eq!(page["rows"].as_array().unwrap().len(), expected, "{filter}");
    }
    let page = read(&history, "list_completions", json!({})).unwrap();
    assert!(page["rows"][0].get("url").is_none());
    assert!(page["rows"][0].get("checklist").is_none());

    // Progress belongs to the task. When it was done before is its history.
    let row = read(&["get_task"], "get_task", json!({"id":task})).unwrap();
    assert!(row.get("completion_count").is_none());
    let row = read(
        &["get_task", "list_completions"],
        "get_task",
        json!({"id":task}),
    )
    .unwrap();
    assert_eq!(row["due"], "2027-01-02");
    assert_eq!(row["completion_count"], 1);
    assert_eq!(row["checklist_progress"], json!({"completed":1,"total":2}));
}
