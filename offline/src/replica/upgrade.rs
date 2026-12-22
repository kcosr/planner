//! Read a plan saved by the previous version. The saved bytes are the only copy
//! of unsent work, so leave identifiers, receipts and an outstanding delivery
//! alone.
use super::*;

pub(super) const FROM: i64 = 1;

pub(super) fn state(state: &mut Value) {
    if let Some(queue) = state["queue"].as_array_mut() {
        queue.iter_mut().for_each(capture_times::upgrade);
    }
    if state["undo"].is_object() {
        capture_times::upgrade(&mut state["undo"]["action"]);
    }
    state["version"] = json!(VERSION);
}
