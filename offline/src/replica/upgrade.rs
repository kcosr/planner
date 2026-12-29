//! Upgrade a saved phone plan. The server migrates its own rows with SQL. This
//! reaches what only the phone holds, its private plans, retained copies and
//! unsent edits. The saved bytes are the only copy of that work, so convert
//! every place a record can appear and leave identifiers, receipts and an
//! outstanding delivery alone. Deadlines follow migration 0007 and editor
//! layouts follow 0009. A capture time was never saved and stays unknown.
use super::*;
use chrono::{Datelike, NaiveDate};

// Convert the old records before typed deserialization. Day reorders still
// need the original version number once the records can be read.
pub(super) fn state(state: &mut Value) {
    if state["version"] == 1 {
        deadlines(state);
    }
    for key in ["base", "working", "recovery"] {
        views(&mut state[key]);
    }
    if let Some(queue) = state["queue"].as_array_mut() {
        queue.iter_mut().for_each(view_action);
    }
    if state["undo"].is_object() {
        view_action(&mut state["undo"]["action"]);
    }
    // Never rewrite flight.bytes or a receipt. Settle the original operation first.
}

fn focus(view: &mut Value) {
    if let Some(fields) = view.as_object_mut() {
        let on = fields.remove("focus") == Some(Value::Bool(true));
        fields.insert(
            "focus_on_open".into(),
            json!(if on { "on" } else { "keep" }),
        );
    }
}

fn views(data: &mut Value) {
    if let Some(rows) = data.get_mut("views").and_then(Value::as_array_mut) {
        rows.iter_mut().for_each(focus);
    }
}

fn view_action(action: &mut Value) {
    views(&mut action["before"]);
    views(&mut action["proposed"]);
    if action["action"] == "import" {
        views(&mut action["body"]);
    } else if action["action"] == "batch"
        && let Some(steps) = action["body"]["steps"].as_array_mut()
    {
        for step in steps {
            if matches!(step["name"].as_str(), Some("create_view" | "update_view")) {
                focus(&mut step["arguments"]);
            }
        }
    }
}

// Version 1 (0.2.6) needs a JSON conversion before the records can be read.
fn deadlines(state: &mut Value) {
    for key in ["base", "recovery", "working"] {
        data(&mut state[key]);
    }
    if let Some(queue) = state["queue"].as_array_mut() {
        queue.iter_mut().for_each(action);
    }
    if state["undo"].is_object() {
        action(&mut state["undo"]["action"]);
    }
    state["version"] = json!(2);
}

fn data(data: &mut Value) {
    if let Some(items) = data.get_mut("items").and_then(Value::as_array_mut) {
        items.iter_mut().for_each(item);
    }
    if let Some(settings) = data.get_mut("settings").and_then(Value::as_object_mut) {
        for (_, value) in settings.iter_mut().filter(|(key, _)| is_layout(key)) {
            layout(value);
        }
    }
}

fn is_layout(key: &str) -> bool {
    matches!(key, "shared" | "desktop" | "phone")
}

// Append the field as the server does, so an untouched layout stays equal.
fn layout(value: &mut Value) {
    if let Some(order) = value.get_mut("order").and_then(Value::as_array_mut)
        && !order.iter().any(|field| field == "checklist")
    {
        order.push(json!("checklist"));
    }
}

fn item(item: &mut Value) {
    let Some(fields) = item.as_object_mut() else {
        return;
    };
    let monthly = fields.remove("monthly") == Some(json!(true));
    let anchor = fields.remove("month_anchor").and_then(|day| day.as_u64());
    let due: Option<NaiveDate> = fields
        .get("due")
        .and_then(Value::as_str)
        .and_then(|day| day.parse().ok());
    if monthly && let Some(due) = due {
        let day = anchor
            .and_then(|day| day.try_into().ok())
            .unwrap_or(due.day());
        fields.insert(
            "due_repeat".into(),
            json!(DueRepeat::Monthly { day }.anchored(due)),
        );
    }
}

fn action(action: &mut Value) {
    let monthly = |action: &Value, id: &Value| {
        action["before"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|i| i["id"] == *id && i["monthly"] == true)
    };
    let due = |action: &Value, id: &Value| {
        action["proposed"]["items"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|i| i["id"] == *id)
            .map(|i| i["due"].clone())
            .filter(Value::is_string)
    };
    if action["action"] == "batch" {
        let mut repeats = BTreeMap::<String, bool>::new();
        let steps = action["body"]["steps"].take();
        let steps: Vec<_> = steps
            .as_array()
            .into_iter()
            .flatten()
            .cloned()
            .filter_map(|mut step| {
                let id = step["arguments"]["id"].clone();
                let repeats = repeats
                    .entry(id.to_string())
                    .or_insert_with(|| monthly(action, &id));
                match step["name"].as_str() {
                    Some("set_due_date") => {
                        let args = step["arguments"].as_object_mut()?;
                        if args.remove("monthly") == Some(json!(true)) {
                            *repeats = true;
                            args.insert("due_repeat".into(), json!({"every":"monthly"}));
                        }
                    }
                    Some("delete_recurrence") => *repeats = false,
                    // Leaving the time out would let each replay, and finally
                    // the server, date the item to when it ran the command.
                    Some("create_task" | "create_event") => {
                        let args = step["arguments"].as_object_mut()?;
                        args.entry("created_at").or_insert(Value::Null);
                    }
                    // The day of this completion was never saved. Keep its
                    // effect on the deadline without inventing history.
                    Some("complete_task") if *repeats => {
                        step["name"] = json!("set_due_date");
                        step["arguments"]["due"] = due(action, &id)?;
                    }
                    _ => {}
                }
                Some(step)
            })
            .collect();
        action["body"]["steps"] = json!(steps);
    } else if action["action"] == "import" {
        data(&mut action["body"]);
    } else if action["action"] == "preference"
        && action["body"]["key"].as_str().is_some_and(is_layout)
    {
        for side in ["previous", "value"] {
            if let Some(value) = action["body"].get_mut(side) {
                layout(value);
            }
        }
    }
    data(&mut action["before"]);
    data(&mut action["proposed"]);
}

// Version 2 phones gave each dragged routine date a new ID. Later edits,
// reminders and the saved Undo may already use it. Detach the unchecked
// date with that same ID, then reorder it in the same batch. Keep the
// original in-flight bytes until the server settles that delivery.
pub(super) fn day_reorders(state: &mut State) {
    let undo = state.undo.iter_mut().map(|u| &mut u.action);
    for action in state.queue.iter_mut().chain(undo) {
        if action.action != "batch" {
            continue;
        }
        let Some(steps) = action.body.get_mut("steps").and_then(Value::as_array_mut) else {
            continue;
        };
        for mut step in std::mem::take(steps) {
            if step["name"] == "reorder_day_entry"
                && let Some(args) = step.get_mut("arguments").and_then(Value::as_object_mut)
                && let Some(child) = args.remove("exception_id").filter(|v| !v.is_null())
            {
                let series = args.insert("id".into(), child.clone());
                let revision = args.insert("expected_revision".into(), json!(0));
                let day = args.remove("occurrence");
                steps.push(json!({"name":"reopen_day_entry","arguments":{
                    "id":series,"expected_revision":revision,"occurrence":day,"exception_id":child
                }}));
            }
            steps.push(step);
        }
    }
    state.version = 3;
}
