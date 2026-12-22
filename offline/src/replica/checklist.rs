//! Step commands name one step and sometimes a neighbor. Another device may
//! have removed either since this phone saved the edit.
use super::*;

type Live = BTreeSet<Uuid>;
type Place = (&'static str, Uuid);

fn owner(data: &Data, step: Uuid) -> Option<&Item> {
    data.items
        .iter()
        .find(|i| i.checklist.iter().any(|s| s.id == step))
}

/// A deletion can ignore renumbering, but not a step that crossed another
/// surviving step. New or removed siblings cannot prove a move.
pub(super) fn moved(before: &Data, current: &Data, path: &str) -> bool {
    let Some((task, id)) = path
        .strip_suffix("/order")
        .and_then(|p| p.split_once("/step/"))
    else {
        return false;
    };
    let (Ok(task), Ok(id)) = (Uuid::parse_str(task), Uuid::parse_str(id)) else {
        return false;
    };
    let Some(old) = before.items.iter().find(|i| i.id == task) else {
        return false;
    };
    let Some(live) = current.items.iter().find(|i| i.id == task) else {
        return false;
    };
    let side = |item: &Item| {
        let mut above = true;
        item.checklist
            .iter()
            .map(|s| {
                if s.id == id {
                    above = false;
                }
                (s.id, above)
            })
            .collect::<BTreeMap<_, _>>()
    };
    let old = side(old);
    side(live)
        .iter()
        .any(|(step, above)| old.get(step).is_some_and(|was| was != above))
}

/// Each affected checklist in the order the phone had at one command of a
/// save. A later command can move the same step or its neighbors again, so
/// the final order cannot say where an earlier command put something.
struct Shown(BTreeMap<Uuid, Vec<Uuid>>);

fn order(item: &Item) -> (Uuid, Vec<Uuid>) {
    (item.id, item.checklist.iter().map(|s| s.id).collect())
}

impl Shown {
    fn new(data: &Data) -> Self {
        Self(data.items.iter().map(order).collect())
    }

    /// The order before a save, or the last one confirmed around its step.
    fn before(action: &Action) -> Self {
        let mut shown = Self::new(&action.before);
        shown.0.extend(action.confirmed.clone().unwrap_or_default());
        shown
    }

    fn follow(&mut self, name: &str, args: &Value) {
        let Ok(id) = uuid(&args["id"]) else { return };
        match name {
            "create_task" => {
                self.0.insert(id, listed(args).collect());
                return;
            }
            "create_step" => {
                if let Ok(task) = uuid(&args["task_id"]) {
                    self.0.entry(task).or_default().push(id);
                }
            }
            "reorder_step" | "delete_step" => {}
            _ => return,
        }
        let Some(steps) = self.0.values_mut().find(|steps| steps.contains(&id)) else {
            return;
        };
        steps.retain(|s| *s != id);
        if name == "delete_step" {
            return;
        }
        let at = named(args).and_then(|(edge, neighbor)| {
            let at = steps.iter().position(|s| *s == neighbor)?;
            Some(at + usize::from(edge == "after"))
        });
        steps.insert(at.unwrap_or(steps.len()), id);
    }

    fn beside(&self, step: Uuid, live: &Live) -> Option<Place> {
        let steps = self.0.values().find(|steps| steps.contains(&step))?;
        let at = steps.iter().position(|s| *s == step)?;
        let survives = |s: &&Uuid| live.contains(s);
        let above = steps[..at].iter().rev().find(survives);
        let below = steps[at + 1..].iter().find(survives);
        above
            .map(|s| ("after", *s))
            .or_else(|| below.map(|s| ("before", *s)))
    }
}

fn listed(args: &Value) -> impl Iterator<Item = Uuid> + '_ {
    let steps = args["checklist"].as_array().into_iter().flatten();
    steps.filter_map(|s| uuid(&s["id"]).ok())
}

fn named(args: &Value) -> Option<Place> {
    ["before", "after"]
        .into_iter()
        .find_map(|edge| uuid(&args[edge]).ok().map(|id| (edge, id)))
}

fn put(args: &mut Value, place: Option<Place>) {
    if let Some(args) = args.as_object_mut() {
        args.remove("before");
        args.remove("after");
        if let Some((edge, id)) = place {
            args.insert(edge.into(), json!(id));
        }
    }
}

/// Existing steps an edit changes, as opposed to steps it only moves past.
pub(super) fn changed(fields: &[String]) -> Live {
    let step = |path: &String| {
        let mut parts = path.split('/').skip(1);
        (parts.next()? == "step").then(|| parts.next()?.parse().ok())?
    };
    fields.iter().filter_map(step).collect()
}

/// Edits to one step share a decision once another device has removed it.
/// Keeping the first brings the step back and the others follow it. Asked
/// separately, each of them would bring back a step of its own.
pub(super) fn share_removed(a: &Live, prior: &Live, current: &Data) -> bool {
    a.intersection(prior)
        .any(|id| owner(current, *id).is_none())
}

/// Tasks whose steps an edit adds or moves.
fn arranged(action: &Action) -> Live {
    merge::steps(&action.body)
        .iter()
        .filter(|c| matches!(c["name"].as_str(), Some("create_step" | "reorder_step")))
        .filter_map(|c| owner(&action.proposed, uuid(&c["arguments"]["id"]).ok()?))
        .map(|item| item.id)
        .collect()
}

pub(super) fn detached_blocked(a: &Action, queue: &[Action], current: &Data) -> bool {
    let changes = queue
        .iter()
        .map(|prior| changed(&prior.fields()))
        .collect::<Vec<_>>();
    arranged_around(
        a,
        &changed(&a.fields()),
        queue.iter().zip(&changes),
        current,
    )
    .is_some()
}

/// Find the save an arrangement has to wait for. While a save that can put a
/// missing step back is undecided, only its own order says where that step
/// goes. Sending a move across that place first would lose it. An addition or
/// a move elsewhere in the checklist can go ahead.
pub(super) fn arranged_around<'a>(
    a: &Action,
    own: &Live,
    waiting: impl Iterator<Item = (&'a Action, &'a Live)> + Clone,
    current: &Data,
) -> Option<&'a Action> {
    let tasks = arranged(a);
    if tasks.is_empty() || waiting.clone().next().is_none() {
        return None;
    }
    let members = |data: &Data| {
        data.items
            .iter()
            .filter(|i| tasks.contains(&i.id))
            .flat_map(|i| i.checklist.iter().map(|s| s.id))
            .collect::<Live>()
    };
    let present = members(current);
    let prior_members = members(&a.before);
    let after = Shown::new(&a.proposed);
    waiting.clone().find_map(|(prior, changes)| {
        changes
            .difference(own)
            .any(|id| {
                let Some(item) = owner(&a.proposed, *id)
                    .filter(|item| tasks.contains(&item.id) && !present.contains(id))
                else {
                    return false;
                };
                // Saves that arrange one checklist keep their order.
                if waiting.clone().any(|(w, _)| arranged(w).contains(&item.id)) {
                    return true;
                }
                let live = item
                    .checklist
                    .iter()
                    .map(|s| s.id)
                    .filter(|s| present.contains(s) || !prior_members.contains(s))
                    .collect();
                Shown::before(prior).beside(*id, &live) != after.beside(*id, &live)
            })
            .then_some(prior)
    })
}

/// Moves made while a save waits are delivered around its steps. When one of
/// those steps is then removed, remember the order it was last seen in. Steps
/// removed by an earlier pull keep their place in it.
pub(super) fn remember_order(waiting: &mut Action, prior: &Data, next: &Data) {
    for id in changed(&waiting.fields()) {
        let Some(item) = owner(prior, id).filter(|_| owner(next, id).is_none()) else {
            continue;
        };
        let (task, mut steps) = order(item);
        let earlier = Shown::before(waiting).0.remove(&task).unwrap_or_default();
        let mut below = 0;
        for step in earlier {
            below = 1 + steps.iter().position(|s| *s == step).unwrap_or_else(|| {
                steps.insert(below, step);
                below
            });
        }
        waiting
            .confirmed
            .get_or_insert_default()
            .insert(task, steps);
    }
}

/// Steps the user chose to keep after another device removed them. The server
/// retires a removed ID, so each comes back under a new one. Later edits in
/// the queue follow it.
pub(super) fn replacements(commands: &[Value], before: &Data, current: &Data) -> merge::Aliases {
    let records = commands
        .iter()
        .filter(|c| c["name"] != "delete_step")
        .filter_map(|c| uuid(&c["arguments"]["id"]).ok())
        .filter(|id| owner(before, *id).is_some() && owner(current, *id).is_none())
        .map(|id| (id, Uuid::new_v4()))
        .collect();
    merge::Aliases {
        records,
        ..Default::default()
    }
}

/// Fit saved commands to the current steps. A step already removed needs no
/// second removal. After review, a kept step is created again where it was,
/// so the moves saved after it still have it to go around.
pub(super) fn rebase(commands: &mut Vec<Value>, action: &Action, current: &Data, reviewed: bool) {
    let mut live: Live = current
        .items
        .iter()
        .flat_map(|i| &i.checklist)
        .map(|s| s.id)
        .collect();
    let mut shown = Shown::before(action);
    let mut restored = Live::new();
    for mut command in std::mem::take(commands) {
        let name = command["name"].as_str().unwrap_or("").to_owned();
        let args = &mut command["arguments"];
        shown.follow(&name, args);
        if name == "create_task" {
            live.extend(listed(args));
        }
        let Some(id) = uuid(&args["id"]).ok().filter(|_| name.ends_with("_step")) else {
            commands.push(command);
            continue;
        };
        let moves = matches!(name.as_str(), "create_step" | "reorder_step");
        let place = match named(args) {
            Some((_, neighbor)) if !live.contains(&neighbor) => shown.beside(id, &live),
            None if !moves => shown.beside(id, &live),
            named => named,
        };
        if name == "create_step" || live.contains(&id) {
            if moves {
                put(args, place);
            }
            if restored.contains(&id) {
                // The step came back with its final text and state.
                if !moves {
                    continue;
                }
                args["expected_revision"] = json!(0);
            }
            if name == "delete_step" {
                live.remove(&id);
            } else {
                live.insert(id);
            }
            commands.push(command);
            continue;
        }
        // The save itself ends without this step, as the other device did.
        let Some(item) = owner(&action.proposed, id) else {
            continue;
        };
        if !reviewed {
            commands.push(command);
            continue;
        }
        let step = item.checklist.iter().find(|s| s.id == id).unwrap();
        let mut create = json!({"id":id,"task_id":item.id,"title":step.title});
        put(&mut create, place);
        commands.push(json!({"name":"create_step","arguments":create}));
        if step.done {
            commands
                .push(json!({"name":"complete_step","arguments":{"id":id,"expected_revision":0}}));
        }
        live.insert(id);
        restored.insert(id);
    }
}
