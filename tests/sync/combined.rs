//! One task can hold a saved link, a checklist and a keep choice. A change to
//! one of them must leave the others alone through sync, Undo and queries.
use super::*;
use planner::{
    model::{Data, Item},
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
