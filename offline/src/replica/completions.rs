//! Completing a repeating task offline names the occurrence it settles and the
//! day the work was done. Delivery can wait, and another device can complete
//! the same occurrence first. Neither may advance the deadline twice.
use super::*;
use crate::{commands, registry::Context};
use merge::{Aliases, Fields};
use std::mem::take;

fn find(data: &Data, id: Option<Uuid>) -> Option<&Item> {
    data.items.iter().find(|i| Some(i.id) == id)
}

fn added<'a>(before: &Item, after: &'a Item) -> impl DoubleEndedIterator<Item = &'a Completion> {
    let known: BTreeSet<_> = before.completions.iter().map(|c| c.id).collect();
    after
        .completions
        .iter()
        .filter(move |c| !known.contains(&c.id))
}

/// Fix the deadline, local date and history ID once, before anything is saved.
/// Earlier steps in the same save can start a repeat or move the deadline.
pub(super) fn capture(steps: &mut [Value], data: &Data, now: DateTime<Utc>) {
    if !steps.iter().any(|s| s["name"] == "complete_task") {
        return;
    }
    let mut scratch = data.clone();
    let context = Context {
        now,
        seq: 0,
        epoch: Uuid::nil(),
        grants: None,
    };
    for step in steps {
        let name = step["name"].as_str().unwrap_or("").to_owned();
        let args = &mut step["arguments"];
        if name == "complete_task"
            && let Some(item) = find(&scratch, uuid(&args["id"]).ok())
            && item.due_repeat.is_some()
            && !item.done
        {
            for (key, value) in [
                ("occurrence", json!(item.due)),
                ("completed_on", json!(data.today(now))),
                ("completion_id", json!(Uuid::new_v4())),
            ] {
                if args[key].is_null() {
                    args[key] = value;
                }
            }
        }
        // The save itself reports the error.
        if commands::run(&name, args.clone(), &mut scratch, &context).is_err() {
            break;
        }
    }
}

impl Action {
    /// The server recorded the same completions, and possibly later ones.
    /// Nothing about this deadline is left to send or to compare.
    pub(super) fn drop_settled(&self, current: &Data, writes: &mut Fields) {
        for after in &self.proposed.items {
            let id = Some(after.id);
            let (Some(before), Some(live)) = (find(&self.before, id), find(current, id)) else {
                continue;
            };
            // An explicit deadline edit in the same save still needs comparing.
            let mut expected = before.clone();
            let mut completed = false;
            for c in added(before, after) {
                let same = added(before, live)
                    .any(|other| (other.due, other.completed_on) == (c.due, c.completed_on));
                if !same || time::complete(&mut expected, c.id, c.completed_on).is_err() {
                    completed = false;
                    break;
                }
                completed = true;
            }
            if completed
                && (expected.done, expected.due, expected.due_repeat)
                    == (after.done, after.due, after.due_repeat)
                && expected.due_alert == after.due_alert
                && expected.completions == after.completions
            {
                let deadline = format!("{}/deadline", after.id);
                let history = format!("{}/completion/", after.id);
                writes.retain(|key, _| *key != deadline && !key.starts_with(&history));
            }
        }
    }

    /// Later edits can correct a completion that reached the server from
    /// another device under a different ID.
    pub(super) fn adopt_completions(&self, current: &Data, adopted: &mut Aliases, reviewed: bool) {
        for after in &self.proposed.items {
            let id = Some(after.id);
            let (Some(before), Some(live)) = (find(&self.before, id), find(current, id)) else {
                continue;
            };
            for c in added(before, after) {
                if let Some(other) = added(before, live).rfind(|other| {
                    other.due == c.due && (reviewed || other.completed_on == c.completed_on)
                }) && other.id != c.id
                {
                    adopted.insert(c.id, other.id);
                }
            }
        }
    }

    /// Send only what the server lacks. After a review, keeping the phone's
    /// version means its occurrence and date, whatever the deadline is now.
    pub(super) fn rebase_completions(&self, steps: &mut Vec<Value>, data: &Data, force: bool) {
        let mut restored = BTreeSet::new();
        for step in take(steps) {
            let args = &step["arguments"];
            let id = uuid(&args["id"]).ok();
            let (Some(old), Some(live)) = (find(&self.before, id), find(data, id)) else {
                steps.push(step);
                continue;
            };
            let edit = |name: &str, extra: Value| {
                let mut arguments = json!({"id":live.id,"expected_revision":live.revision});
                arguments
                    .as_object_mut()
                    .unwrap()
                    .extend(extra.as_object().cloned().unwrap_or_default());
                json!({"name":name,"arguments":arguments})
            };
            let deadline = |item: &Item| {
                edit(
                    "set_due_date",
                    json!({"due":item.due,"due_repeat":item.due_repeat}),
                )
            };
            match step["name"].as_str() {
                Some("complete_task") => {
                    if let Some(c) = added(old, live).rfind(|c| json!(c.due) == args["occurrence"])
                    {
                        if json!(c.completed_on) != args["completed_on"] {
                            steps.push(edit(
                                "update_completion",
                                json!({"completion_id":c.id,"completed_on":args["completed_on"]}),
                            ));
                        }
                        continue;
                    }
                    let first = restored.insert(live.id)
                        && (args["occurrence"].is_null() || args["occurrence"] == json!(old.due));
                    if force && first {
                        if live.done && !old.done {
                            steps.push(edit("reopen_task", json!({})));
                        }
                        if (old.due, old.due_repeat) != (live.due, live.due_repeat) {
                            if old.due_repeat.is_some() {
                                steps.push(deadline(old));
                            } else if live.due_repeat.is_some() {
                                steps.push(edit("delete_recurrence", json!({})));
                            }
                        }
                    }
                }
                Some("reopen_task") if force && !old.done && old.due_repeat.is_some() => {
                    if let Some(last) = old.completions.last()
                        && live.completions.last().map(|c| c.id) != Some(last.id)
                        && let Some(after) = find(&self.proposed, id)
                    {
                        if live.completions.iter().any(|c| c.id == last.id) {
                            steps.push(edit("delete_completion", json!({"completion_id":last.id})));
                        }
                        steps.push(deadline(after));
                        continue;
                    }
                }
                _ => {}
            }
            steps.push(step);
        }
    }
}
