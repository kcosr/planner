//! Step commands name one step and sometimes a neighbor. Another device may
//! have removed either since this phone saved the edit.
use super::*;

type Live = BTreeSet<Uuid>;

fn owner(data: &Data, step: Uuid) -> Option<&Item> {
    data.items
        .iter()
        .find(|i| i.checklist.iter().any(|s| s.id == step))
}

/// The closest surviving step in the order the user saved.
fn neighbor(proposed: &Data, step: Uuid, live: &Live) -> Option<(&'static str, Uuid)> {
    let steps = &owner(proposed, step)?.checklist;
    let at = steps.iter().position(|s| s.id == step)?;
    let survives = |s: &&Step| live.contains(&s.id);
    let above = steps[..at].iter().rev().find(survives);
    let below = steps[at + 1..].iter().find(survives);
    above
        .map(|s| ("after", s.id))
        .or_else(|| below.map(|s| ("before", s.id)))
}

fn anchor(args: &mut Value, proposed: &Data, step: Uuid, live: &Live) {
    let missing = ["before", "after"]
        .iter()
        .any(|key| uuid(&args[*key]).is_ok_and(|id| !live.contains(&id)));
    if missing && let Some(args) = args.as_object_mut() {
        args.remove("before");
        args.remove("after");
        if let Some((edge, id)) = neighbor(proposed, step, live) {
            args.insert(edge.into(), json!(id));
        }
    }
}

/// Steps the user chose to keep after another device removed them. The server
/// retires a removed ID, so each comes back under a new one. Later edits in
/// the queue follow it.
pub(super) fn replacements(commands: &[Value], before: &Data, current: &Data) -> merge::Aliases {
    commands
        .iter()
        .filter(|c| c["name"] != "delete_step")
        .filter_map(|c| uuid(&c["arguments"]["id"]).ok())
        .filter(|id| owner(before, *id).is_some() && owner(current, *id).is_none())
        .map(|id| (id, Uuid::new_v4()))
        .collect()
}

/// Commands that add a kept step with its final text, state and place.
fn restore(proposed: &Data, id: Uuid, live: &Live) -> Option<Vec<Value>> {
    let item = owner(proposed, id)?;
    let step = item.checklist.iter().find(|s| s.id == id)?;
    let mut args = json!({"id":id,"task_id":item.id,"title":step.title});
    if let Some((edge, other)) = neighbor(proposed, id, live) {
        args[edge] = json!(other);
    }
    let mut commands = vec![json!({"name":"create_step","arguments":args})];
    if step.done {
        commands.push(json!({"name":"complete_step","arguments":{"id":id,"expected_revision":0}}));
    }
    Some(commands)
}

/// Fit saved commands to the current steps. A step already removed needs no
/// second removal. After review, the commands for a kept step create it.
pub(super) fn rebase(commands: &mut Vec<Value>, proposed: &Data, current: &Data, reviewed: bool) {
    let mut live: Live = current
        .items
        .iter()
        .flat_map(|i| &i.checklist)
        .map(|s| s.id)
        .collect();
    let mut restored = Live::new();
    for mut command in std::mem::take(commands) {
        let name = command["name"].as_str().unwrap_or("").to_owned();
        let args = &mut command["arguments"];
        if name == "create_task" {
            let steps = args["checklist"].as_array().into_iter().flatten();
            live.extend(steps.filter_map(|s| uuid(&s["id"]).ok()));
        }
        let step = uuid(&args["id"]).ok().filter(|_| name.ends_with("_step"));
        if let Some(id) = step {
            if restored.contains(&id) {
                continue;
            }
            if name == "delete_step" {
                if !live.remove(&id) {
                    continue;
                }
            } else if name == "create_step" || live.contains(&id) {
                anchor(args, proposed, id, &live);
                live.insert(id);
            } else if reviewed && let Some(replacement) = restore(proposed, id, &live) {
                commands.extend(replacement);
                live.insert(id);
                restored.insert(id);
                continue;
            }
        }
        commands.push(command);
    }
}
