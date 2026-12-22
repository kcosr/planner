//! Unsent work saved by the first version never recorded when an item was made.
use serde_json::Value;

/// State that the time is unknown. Without this, each replay and finally the
/// server would each date the item to the moment they ran the command.
pub(super) fn upgrade(action: &mut Value) {
    let steps = action
        .pointer_mut("/body/steps")
        .and_then(Value::as_array_mut);
    for step in steps.into_iter().flatten() {
        if matches!(step["name"].as_str(), Some("create_task" | "create_event"))
            && let Some(args) = step["arguments"].as_object_mut()
        {
            args.entry("created_at").or_insert(Value::Null);
        }
    }
}
