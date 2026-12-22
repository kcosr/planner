//! Read a plan saved before deadlines had repeat rules and history. The saved
//! bytes are the only copy of unsent work, so convert every place a task can
//! appear and leave identifiers, receipts and an outstanding delivery alone.
//! This applies the same conversion as the server's migration 0007.
use super::*;
use chrono::{Datelike, NaiveDate};

pub(super) const FROM: i64 = 1;

pub(super) fn state(state: &mut Value) {
    for key in ["base", "recovery", "working"] {
        data(&mut state[key]);
    }
    if let Some(queue) = state["queue"].as_array_mut() {
        queue.iter_mut().for_each(action);
    }
    if state["undo"].is_object() {
        action(&mut state["undo"]["action"]);
    }
    state["version"] = json!(VERSION);
}

fn data(data: &mut Value) {
    if let Some(items) = data.get_mut("items").and_then(Value::as_array_mut) {
        items.iter_mut().for_each(item);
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
    }
    data(&mut action["before"]);
    data(&mut action["proposed"]);
}
