//! Bring a plan saved by an earlier app to the current layout. The server
//! migrates its own rows with SQL. This reaches what only the phone holds:
//! private plans, retained copies and edits that are still waiting to sync.
use super::*;

// Match migration 0009, so an untouched layout stays equal to the server's.
fn layout(value: &mut Value) {
    if let Some(order) = value.get_mut("order").and_then(Value::as_array_mut)
        && !order.iter().any(|field| field == "checklist")
    {
        order.push(json!("checklist"));
    }
}

fn is_layout(key: &str) -> bool {
    matches!(key, "shared" | "desktop" | "phone")
}

fn data(data: &mut Data) {
    for (_, value) in data.settings.iter_mut().filter(|(key, _)| is_layout(key)) {
        layout(value);
    }
}

fn action(action: &mut Action) {
    data(&mut action.before);
    data(&mut action.proposed);
    match action.action.as_str() {
        "preference" if action.body["key"].as_str().is_some_and(is_layout) => {
            for side in ["previous", "value"] {
                layout(&mut action.body[side]);
            }
        }
        "import" => {
            if let Some(settings) = action.body["settings"].as_object_mut() {
                for (_, value) in settings.iter_mut().filter(|(key, _)| is_layout(key)) {
                    layout(value);
                }
            }
        }
        _ => {}
    }
}

/// An attempt keeps its exact bytes. The server settles it as an old format
/// before the upgraded edit is sent again.
pub(super) fn run(state: &mut State) {
    data(&mut state.working);
    for copy in [&mut state.base, &mut state.recovery].into_iter().flatten() {
        data(copy);
    }
    for entry in &mut state.queue {
        action(entry);
    }
    if let Some(undo) = &mut state.undo {
        action(&mut undo.action);
    }
    state.version = VERSION;
}
