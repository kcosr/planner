//! Steps are edited one at a time, inside a task that keeps its own state.
use super::*;

impl Harness {
    async fn step(&mut self, task: Uuid, title: &str) -> Uuid {
        id(&self
            .call("create_step", json!({"task_id":task,"title":title}))
            .await)
    }
    fn edit(&self, step: Uuid) -> Value {
        let row = self
            .data
            .items
            .iter()
            .flat_map(|i| &i.checklist)
            .find(|s| s.id == step)
            .unwrap();
        json!({"id":step,"expected_revision":row.revision})
    }
    fn steps(&self, task: Uuid) -> Vec<(&str, bool)> {
        self.item(task)
            .checklist
            .iter()
            .map(|s| (s.title.as_str(), s.done))
            .collect()
    }
}

fn with(mut args: Value, extra: Value) -> Value {
    args.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    args
}

#[tokio::test]
async fn steps_keep_their_identity_through_every_edit() {
    let mut h = Harness::new().await;
    let task = h.task("Launch").await;
    let first = h.step(task, "Draft").await;
    let last = h.step(task, "Publish").await;
    let known = Uuid::new_v4();
    let made = h
        .call(
            "create_step",
            json!({"id":known,"task_id":task,"title":"Review","before":last}),
        )
        .await;
    assert_eq!(made["kind"], "step");
    assert_eq!(made["id"], json!(known));
    assert_eq!(made["item_id"], json!(task));
    assert_eq!(
        h.steps(task),
        [("Draft", false), ("Review", false), ("Publish", false)]
    );

    // Each step has its own revision, so an edit to one leaves the others usable.
    let publish = h.edit(last);
    h.call(
        "rename_step",
        with(h.edit(known), json!({"title":"Legal review"})),
    )
    .await;
    h.call("complete_step", h.edit(known)).await;
    h.call("complete_step", publish.clone()).await;
    h.reject("complete_step", publish, "conflict");
    assert_eq!(
        h.steps(task),
        [("Draft", false), ("Legal review", true), ("Publish", true)]
    );
    h.call("reopen_step", h.edit(last)).await;

    h.call("reorder_step", with(h.edit(last), json!({"before":first})))
        .await;
    assert_eq!(h.item(task).checklist[0].id, last);
    h.call("reorder_step", h.edit(last)).await;
    assert_eq!(h.item(task).checklist[2].id, last);
    h.call("reorder_step", with(h.edit(last), json!({"after":first})))
        .await;
    assert_eq!(
        h.steps(task),
        [("Draft", false), ("Publish", false), ("Legal review", true)]
    );

    let removed = h.call("delete_step", h.edit(first)).await;
    assert_eq!(removed["removed"], true);
    assert_eq!(h.steps(task), [("Publish", false), ("Legal review", true)]);
    h.reject(
        "complete_step",
        json!({"id":first,"expected_revision":1}),
        "not_found",
    );
}

#[tokio::test]
async fn respacing_siblings_reports_the_saved_revisions() {
    let mut h = Harness::new().await;
    let task = h.task("Launch").await;
    let first = h.step(task, "First").await;
    let second = h.step(task, "Second").await;
    let third = h.step(task, "Third").await;
    // Repeated insertion has used up the gap, and the target's own key happens
    // to match its position after respacing.
    let item = h.data.items.iter_mut().find(|i| i.id == task).unwrap();
    for (step, order) in item.checklist.iter_mut().zip([2048, 4096, 4097]) {
        step.order = order;
    }
    // The harness compares both receipt revisions with the reloaded row.
    let moved = h
        .call("reorder_step", with(h.edit(first), json!({"after":second})))
        .await;
    assert_eq!(moved["revision"], h.ctx.seq);
    assert_eq!(moved["item_revision"], h.ctx.seq);
    let order: Vec<_> = h.item(task).checklist.iter().map(|s| s.id).collect();
    assert_eq!(order, [second, first, third]);

    let added = h
        .call(
            "create_step",
            json!({"task_id":task,"title":"Between","before":first}),
        )
        .await;
    assert_eq!(added["item_revision"], h.ctx.seq);
}

#[tokio::test]
async fn unchanged_steps_keep_their_revision() {
    let mut h = Harness::new().await;
    let task = h.task("Pack").await;
    let step = h.step(task, "Passport").await;
    let before = h.item(task).clone();
    h.call("reopen_step", h.edit(step)).await;
    h.call(
        "rename_step",
        with(h.edit(step), json!({"title":"Passport"})),
    )
    .await;
    h.call("reorder_step", h.edit(step)).await;
    assert_eq!(h.item(task), &before);
}

#[tokio::test]
async fn completion_scheduling_and_steps_are_independent() {
    let mut h = Harness::new().await;
    let task = h.task("Close the month").await;
    let step = h.step(task, "Reconcile").await;
    h.call(
        "set_due_date",
        json!({"id":task,"expected_revision":h.item(task).revision,"due":"2027-01-31","due_repeat":{"every":"monthly"}}),
    )
    .await;
    h.call("complete_step", h.edit(step)).await;
    assert!(!h.item(task).done, "the last step leaves its task open");

    // A repeating deadline advances without touching the steps.
    let edit = |h: &Harness| json!({"id":task,"expected_revision":h.item(task).revision});
    h.call("complete_task", edit(&h)).await;
    assert_eq!(h.item(task).due, Some(date("2027-02-28")));
    assert_eq!(h.steps(task), [("Reconcile", true)]);

    let plain = h.task("Ship").await;
    let open = h.step(plain, "Tag").await;
    let revision = json!({"id":plain,"expected_revision":h.item(plain).revision});
    h.call("complete_task", revision).await;
    assert_eq!(h.steps(plain), [("Tag", false)]);
    h.call("complete_step", h.edit(open)).await;
    h.call("reopen_step", h.edit(open)).await;
    assert!(h.item(plain).done, "steps never reopen their task");
    h.call(
        "schedule_session",
        json!({"task_id":plain,"day":"2027-01-14","start":"09:00","minutes":30}),
    )
    .await;
    assert_eq!(h.steps(plain), [("Tag", false)]);
}

#[tokio::test]
async fn invalid_steps_and_neighbors_change_nothing() {
    let mut h = Harness::new().await;
    let task = h.task("One").await;
    let other = h.task("Two").await;
    let step = h.step(task, "Mine").await;
    let foreign = h.step(other, "Theirs").await;
    h.reject(
        "create_step",
        json!({"task_id":task,"title":"  "}),
        "invalid_input",
    );
    h.reject(
        "rename_step",
        with(h.edit(step), json!({"title":" "})),
        "invalid_input",
    );
    h.reject(
        "create_step",
        json!({"task_id":task,"title":"New","after":foreign}),
        "not_found",
    );
    h.reject(
        "reorder_step",
        with(h.edit(step), json!({"before":foreign})),
        "not_found",
    );
    for taken in [task, step, foreign, h.inbox] {
        h.reject(
            "create_step",
            json!({"id":taken,"task_id":task,"title":"New"}),
            "conflict",
        );
    }
    h.reject(
        "create_task",
        json!({"id":step,"list_id":h.inbox,"title":"New"}),
        "conflict",
    );
    let event = id(&h
        .call(
            "create_event",
            json!({"list_id":h.inbox,"title":"Review","day":"2027-01-14","start":"09:00","minutes":30}),
        )
        .await);
    h.reject(
        "create_step",
        json!({"task_id":event,"title":"New"}),
        "not_found",
    );
    let mut data = h.data.clone();
    let steps = h.item(task).checklist.clone();
    let at = data.items.iter().position(|i| i.id == event).unwrap();
    data.items[at].checklist = steps;
    assert!(changes::validate(&data).is_err());
}

#[tokio::test]
async fn new_task_can_include_steps_with_the_step_grant() {
    let mut h = Harness::new().await;
    let known = Uuid::new_v4();
    let args = json!({
        "list_id":h.inbox,"title":"Trip",
        "checklist":[{"title":"Book"},{"id":known,"title":"Pack"}]
    });
    h.allow(&["create_task"]);
    h.reject("create_task", args.clone(), "forbidden");
    h.allow(&["create_task", "create_step"]);
    let task = id(&h.call("create_task", args.clone()).await);
    assert_eq!(h.steps(task), [("Book", false), ("Pack", false)]);
    assert_eq!(h.item(task).checklist[1].id, known);
    h.reject("create_task", args, "conflict");

    // Each step operation has its own grant, with removal in the delete group.
    h.reject("complete_step", h.edit(known), "forbidden");
    h.allow(&["complete_step"]);
    h.call("complete_step", h.edit(known)).await;
    h.reject("delete_step", h.edit(known), "forbidden");
    assert_eq!(tool("delete_step").unwrap().kind, "delete");
}
