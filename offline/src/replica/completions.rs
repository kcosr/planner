//! Completing a repeating task offline names the occurrence it settles and the
//! day the work was done. Delivery can wait, and another device can complete
//! the same occurrence first. Neither may advance the deadline twice.
use super::*;
use crate::{commands, registry::Context};
use chrono::NaiveDate;
use merge::{Aliases, Fields};
use std::mem::take;

fn context(now: DateTime<Utc>) -> Context {
    Context {
        now,
        seq: 0,
        epoch: Uuid::nil(),
        grants: None,
    }
}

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
    let context = context(now);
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
    /// another device under a different ID. Only a review can match entries
    /// with different dates, and only if each side has a single candidate.
    pub(super) fn adopt_completions(&self, current: &Data, adopted: &mut Aliases, reviewed: bool) {
        for after in &self.proposed.items {
            let id = Some(after.id);
            let (Some(before), Some(live)) = (find(&self.before, id), find(current, id)) else {
                continue;
            };
            let settled = |item, due| added(before, item).filter(move |c| c.due == due);
            for c in added(before, after) {
                if live.completions.iter().any(|other| other.id == c.id) {
                    continue;
                }
                let exact =
                    settled(live, c.due).rfind(|other| other.completed_on == c.completed_on);
                let alone = reviewed
                    && settled(after, c.due).count() == 1
                    && settled(live, c.due).count() == 1;
                if let Some(other) = exact.or_else(|| settled(live, c.due).find(|_| alone)) {
                    adopted.insert(c.id, other.id);
                }
            }
        }
    }

    /// Completions this action added, corrected or removed.
    pub(super) fn completions(&self) -> BTreeSet<Uuid> {
        let entries = |data: &Data| -> BTreeMap<Uuid, Completion> {
            let all = data.items.iter().flat_map(|i| &i.completions);
            all.map(|c| (c.id, c.clone())).collect()
        };
        let (before, after) = (entries(&self.before), entries(&self.proposed));
        let mut ids: BTreeSet<_> = before.keys().chain(after.keys()).copied().collect();
        ids.retain(|id| before.get(id) != after.get(id));
        ids
    }

    /// Send only what the server lacks. Follow each step on both sides, since
    /// reopening names no completion and must not reach a different one. After
    /// a review, keeping the phone's version means its occurrence and date,
    /// whatever the deadline is now.
    pub(super) fn rebase_completions(
        &self,
        steps: &mut Vec<Value>,
        data: &Data,
        now: DateTime<Utc>,
        force: bool,
    ) -> Result<()> {
        let mut sides = BTreeMap::new();
        for step in take(steps) {
            let id = uuid(&step["arguments"]["id"]).ok();
            let (Some(name), Some(old), Some(live)) =
                (deadline_step(&step), find(&self.before, id), find(data, id))
            else {
                steps.push(step);
                continue;
            };
            let (mine, theirs) = sides.entry(live.id).or_insert_with(|| {
                let side = |item| Side::new(item, live.revision, data, now);
                (side(old), side(live))
            });
            let before = mine.item().clone();
            let understood = mine.run(&step);
            let after = mine.item();
            let mut out = Outgoing { theirs, steps };
            if !understood {
                // The save itself reports the error.
                out.send(step);
                continue;
            }
            match name {
                "complete_task" if before.due_repeat.is_some() && !before.done => {
                    let Some(c) = added(&before, after).next_back() else {
                        continue; // Already settled on the phone.
                    };
                    let live = out.theirs.item();
                    if added(&before, live)
                        .any(|o| (o.due, o.completed_on) == (c.due, c.completed_on))
                    {
                        continue;
                    }
                    if live.completions.iter().any(|o| o.id == c.id) {
                        if !force {
                            return Err(changed());
                        }
                        out.edit(
                            "update_completion",
                            json!({"completion_id":c.id,"completed_on":c.completed_on}),
                        );
                        continue;
                    }
                    if force {
                        out.restore(&before);
                    }
                    out.send(step);
                }
                "complete_task" => {
                    if force {
                        out.restore(&before);
                    }
                    out.send(step);
                }
                "reopen_task" if before.done => {
                    // Reopening it again would remove a completion instead.
                    if out.theirs.item().done {
                        out.send(step);
                    }
                }
                "reopen_task" => {
                    let Some(target) = before
                        .completions
                        .last()
                        .filter(|_| before.due_repeat.is_some())
                    else {
                        continue; // Nothing was reversed on the phone.
                    };
                    let live = out.theirs.item();
                    let present = live.completions.iter().any(|c| c.id == target.id);
                    let latest = live.completions.last().is_some_and(|c| c.id == target.id);
                    let same = deadline(live) == deadline(&before);
                    if latest && same {
                        out.send(step);
                        continue;
                    }
                    let moved = deadline(&before) != deadline(after);
                    if !force && moved && (!same || present) {
                        return Err(changed());
                    }
                    if present {
                        out.edit("delete_completion", json!({"completion_id":target.id}));
                    }
                    if force || moved {
                        out.restore(after);
                    }
                }
                "update_completion" => {
                    let id = step["arguments"]["completion_id"].clone();
                    out.send(step);
                    // A later completion on the server counts for more than a
                    // corrected date that no longer decides the deadline.
                    let last = out.theirs.item().completions.last().map(|c| c.id);
                    if force && before.due != after.due && json!(last) == id {
                        out.restore(after);
                    }
                }
                "delete_completion" => {
                    let id = &step["arguments"]["completion_id"];
                    let live = out.theirs.item();
                    if live.completions.iter().any(|c| json!(c.id) == *id) {
                        out.send(step);
                    }
                }
                "delete_recurrence" => {
                    if out.theirs.item().due_repeat.is_some() {
                        out.send(step);
                    }
                }
                "clear_due_date" => {
                    if force && out.theirs.item().due_repeat.is_some() {
                        out.edit("delete_recurrence", json!({}));
                    }
                    out.send(step);
                }
                _ => {
                    out.send(step);
                    if force && name == "set_due_date" {
                        out.restore(after);
                    }
                }
            }
        }
        Ok(())
    }
}

fn changed() -> Error {
    conflict("This completion also changed on the server. Compare both versions.")
}

fn deadline(item: &Item) -> (bool, Option<NaiveDate>, Option<DueRepeat>) {
    (item.done, item.due, item.due_repeat)
}

// Steps that decide a task's deadline and history. A deadline can only be
// cleared after its reminder.
fn deadline_step(step: &Value) -> Option<&'static str> {
    [
        "complete_task",
        "reopen_task",
        "update_completion",
        "delete_completion",
        "set_due_date",
        "clear_due_date",
        "delete_recurrence",
        "set_reminder",
        "delete_reminder",
    ]
    .into_iter()
    .find(|name| step["name"] == *name)
}

/// One task as either device sees it, following the steps in turn.
struct Side {
    data: Data,
    context: Context,
}

impl Side {
    fn new(item: &Item, revision: i64, data: &Data, now: DateTime<Utc>) -> Self {
        Self {
            data: Data {
                items: vec![Item {
                    revision,
                    ..item.clone()
                }],
                settings: data.settings.clone(),
                ..Data::default()
            },
            context: context(now),
        }
    }
    fn item(&self) -> &Item {
        &self.data.items[0]
    }
    fn run(&mut self, step: &Value) -> bool {
        let name = step["name"].as_str().unwrap_or("");
        let args = step["arguments"].clone();
        commands::run(name, args, &mut self.data, &self.context).is_ok()
    }
}

struct Outgoing<'a> {
    theirs: &'a mut Side,
    steps: &'a mut Vec<Value>,
}

impl Outgoing<'_> {
    fn send(&mut self, step: Value) {
        self.theirs.run(&step);
        self.steps.push(step);
    }
    fn edit(&mut self, name: &str, mut arguments: Value) {
        let item = self.theirs.item();
        arguments["id"] = json!(item.id);
        arguments["expected_revision"] = json!(item.revision);
        self.send(json!({"name":name,"arguments":arguments}));
    }
    /// Bring the server's deadline to the one the phone's step started from or
    /// left behind. An ordinary deadline keeps the server's date.
    fn restore(&mut self, wanted: &Item) {
        let live = self.theirs.item();
        let (due, rule) = (live.due, live.due_repeat);
        if live.done && !wanted.done {
            self.edit("reopen_task", json!({}));
        }
        if wanted.due_repeat.is_none() {
            if rule.is_some() {
                self.edit("delete_recurrence", json!({}));
            }
        } else if (due, rule) != (wanted.due, wanted.due_repeat) {
            self.edit(
                "set_due_date",
                json!({"due":wanted.due,"due_repeat":wanted.due_repeat}),
            );
        }
    }
}
