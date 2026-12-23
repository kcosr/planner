//! Completing a repeating task offline names the occurrence it settles and the
//! day the work was done. Delivery can wait, and another device can complete
//! the same occurrence first. Neither may advance the deadline twice.
use super::*;
use crate::{commands, registry::Context};
use chrono::NaiveDate;
use merge::{Aliases, Fields};
use std::mem::take;

/// A correction needs its entry, and only the latest one can count the
/// deadline again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Limit {
    /// The server removed an entry that the phone corrected.
    Removed,
    /// The deadline an entry led to differs, and a later completion decides the
    /// current one.
    Superseded,
}

pub(super) fn limited() -> Error {
    conflict("The server's history changed too much for this correction. Keep it or save a copy.")
}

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

/// Review must check the same entry that applying the decision would adopt.
/// Distinct completion dates can only be paired by explicit decision, and
/// only when there is one candidate on each side.
fn counterpart<'a>(
    before: &Item,
    after: &Item,
    live: &'a Item,
    mine: &Completion,
    reviewed: bool,
) -> Option<&'a Completion> {
    if let Some(recorded) = entry(live, mine.id) {
        return Some(recorded);
    }
    let candidates: Vec<_> = added(before, live).filter(|c| c.due == mine.due).collect();
    if let [only] = candidates.as_slice()
        && reviewed
        && added(before, after).filter(|c| c.due == mine.due).count() == 1
    {
        return Some(only);
    }
    candidates
        .into_iter()
        .rfind(|c| c.completed_on == mine.completed_on)
}

/// Resolve implicit dates, history IDs and durations before saving. Earlier
/// steps in the same batch can start a repeat or change the task estimate.
pub(super) fn capture(steps: &mut [Value], data: &Data, now: DateTime<Utc>) {
    let implicit_duration = |s: &Value| {
        matches!(
            s["name"].as_str(),
            Some("schedule_session" | "schedule_day_entry")
        ) && s["arguments"]["minutes"].is_null()
    };
    if !steps
        .iter()
        .any(|s| s["name"] == "complete_task" || implicit_duration(s))
    {
        return;
    }
    let mut scratch = data.clone();
    let context = context(now);
    for step in steps {
        let name = step["name"].as_str().unwrap_or("").to_owned();
        let args = &mut step["arguments"];
        batch::canonical_yearly(&name, args, &scratch);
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
        let Ok(receipt) = commands::run(&name, args.clone(), &mut scratch, &context) else {
            break;
        };
        if implicit_duration(step) {
            step["arguments"]["minutes"] = receipt["minutes"].clone();
        }
    }
}

impl Action {
    /// When both devices started a repeat and settled its first date, the
    /// rule decision also decides what that shared completion counted to.
    /// The phone may have saved just the completion in a separate action.
    pub(super) fn join_rule_decision(&mut self, next: &Action, data: &Data) -> bool {
        let [step] = merge::steps(&next.body) else {
            return false;
        };
        if next.blocked_by != Some(self.id) || step["name"] != "complete_task" {
            return false;
        }
        let id = uuid(&step["arguments"]["id"]).ok();
        let (Some(start), Some(before), Some(after), Some(live)) = (
            find(&self.before, id),
            find(&next.before, id),
            find(&next.proposed, id),
            find(data, id),
        ) else {
            return false;
        };
        let Some(occurrence) = added(before, after).next() else {
            return false;
        };
        if start.due_repeat == before.due_repeat
            || before.due_repeat == live.due_repeat
            || !added(before, live)
                .next_back()
                .is_some_and(|c| same(c, occurrence))
        {
            return false;
        }
        let Some(item) = self.proposed.items.iter_mut().find(|i| i.id == before.id) else {
            return false;
        };
        if deadline(item) != deadline(before) || item.completions != before.completions {
            return false;
        }
        item.due = after.due;
        item.completions.push(occurrence.clone());
        self.body["steps"]
            .as_array_mut()
            .unwrap()
            .push(step.clone());
        true
    }

    /// Nothing about a deadline the server has already moved past is left to
    /// send or to compare.
    pub(super) fn drop_settled(&self, current: &Data, writes: &mut Fields) -> Result<()> {
        for after in &self.proposed.items {
            let id = Some(after.id);
            let (Some(before), Some(live)) = (find(&self.before, id), find(current, id)) else {
                continue;
            };
            if passed(before, after, live) {
                let deadline = format!("{}/deadline", after.id);
                let history = format!("{}/completion/", after.id);
                writes.retain(|key, _| *key != deadline && !key.starts_with(&history));
            } else if added(before, after).next().is_some()
                && before.due_repeat != live.due_repeat
                && after.due_repeat != live.due_repeat
            {
                // Completing early can leave the due date unchanged. The
                // occurrence still depended on the rule used to count it.
                return Err(changed());
            }
        }
        Ok(())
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
            for c in added(before, after) {
                if let Some(other) = counterpart(before, after, live, c, reviewed)
                    && other.id != c.id
                {
                    adopted.history.insert((after.id, c.id), other.id);
                }
            }
        }
    }

    /// Whether applying this change to the current plan can keep what the
    /// phone showed for the completions it corrected.
    pub(super) fn history_limit(&self, data: &Data) -> Option<Limit> {
        if self.action != "batch" {
            return None;
        }
        self.proposed.items.iter().find_map(|after| {
            let id = Some(after.id);
            let (before, live) = (find(&self.before, id)?, find(data, id)?);
            let kept =
                |c: &&Completion| entry(before, c.id).is_none() || entry(after, c.id).is_some();
            let latest = live.completions.iter().rfind(kept);
            if added(before, after).any(|c| {
                counterpart(before, after, live, c, true)
                    .is_some_and(|other| other.next_due != c.next_due && latest != Some(other))
            }) {
                return Some(Limit::Superseded);
            }
            before.completions.iter().find_map(|old| {
                let mine = entry(after, old.id).filter(|mine| *mine != old)?;
                let Some(theirs) = entry(live, old.id) else {
                    return Some(Limit::Removed);
                };
                (theirs.next_due != mine.next_due && latest != Some(theirs))
                    .then_some(Limit::Superseded)
            })
        })
    }

    /// Completions this action added, corrected or removed.
    pub(super) fn completions(&self) -> BTreeSet<(Uuid, Uuid)> {
        fn entries(data: &Data) -> BTreeMap<(Uuid, Uuid), &Completion> {
            data.items
                .iter()
                .flat_map(|i| i.completions.iter().map(move |c| ((i.id, c.id), c)))
                .collect()
        }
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
        for mut step in take(steps) {
            let id = uuid(&step["arguments"]["id"]).ok();
            let (Some(name), Some(old), Some(live)) =
                (deadline_step(&step), find(&self.before, id), find(data, id))
            else {
                if step["name"] == "create_task" {
                    batch::canonical_yearly("create_task", &mut step["arguments"], &self.before);
                }
                steps.push(step);
                continue;
            };
            let (mine, theirs, moved_on) = sides.entry(live.id).or_insert_with(|| {
                let side = |item| Side::new(item, live.revision, data, now);
                let moved_on =
                    find(&self.proposed, id).is_some_and(|after| passed(old, after, live));
                (side(old), side(live), moved_on)
            });
            // Replaying the deadline alone would undo a completion that both
            // devices recorded.
            if *moved_on {
                continue;
            }
            let before = mine.item().clone();
            // A queued proposal records the exact yearly day, even if the
            // move omitted it. Prefer that choice over inferring it from
            // the old month. The move can precede a completion in this save.
            if name == "set_due_date"
                && step["arguments"]["due_repeat"].is_null()
                && let Some(rule @ DueRepeat::Yearly { .. }) = before.due_repeat
                && let Some(saved) = find(&self.proposed, id)
                && let Some(due) = added(old, saved).next().map(|c| c.due).or(saved.due)
                && step["arguments"]["due"] == json!(due)
                && saved.due_repeat == Some(rule.anchored(due))
            {
                step["arguments"]["due_repeat"] = json!(saved.due_repeat);
            }
            batch::canonical_yearly(name, &mut step["arguments"], &mine.data);
            let understood = mine.run(&step);
            let after = mine.item();
            let mut out = Outgoing { theirs, steps };
            if !understood {
                // The save itself reports the error.
                out.send(step);
                continue;
            }
            let proposed = find(&self.proposed, id).unwrap_or(live);
            // A new completion takes over the deadline from the one before.
            if force && name == "complete_task" {
                for c in &proposed.completions {
                    if entry(old, c.id).is_some_and(|old| old != c) {
                        out.recount(c)?;
                    }
                }
            }
            match name {
                "complete_task" if before.due_repeat.is_some() && !before.done => {
                    let Some(c) = added(&before, after).next_back() else {
                        continue; // Already settled on the phone.
                    };
                    let live = out.theirs.item();
                    let open = live.due == Some(c.due) && c.next_due != c.due;
                    let recorded = added(&before, live).any(|o| same(o, c));
                    if recorded || live.completions.iter().any(|o| o.id == c.id) {
                        if !recorded {
                            if !force {
                                return Err(changed());
                            }
                            out.edit(
                                "update_completion",
                                json!({"completion_id":c.id,"completed_on":c.completed_on}),
                            );
                        }
                        // Keep the reviewed rule and deadline with this entry.
                        // Never rewind an advance by a later completion.
                        if open
                            || force
                                && out
                                    .theirs
                                    .item()
                                    .completions
                                    .last()
                                    .is_some_and(|o| o.id == c.id)
                        {
                            out.restore(after);
                        }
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
                    let id = uuid(&step["arguments"]["completion_id"])?;
                    let wanted = entry(proposed, id);
                    // The save left this entry as it was, or both sides removed
                    // it. Never replace the server's own correction.
                    if wanted == entry(old, id)
                        || wanted.is_none() && entry(out.theirs.item(), id).is_none()
                    {
                        continue;
                    }
                    let untouched = out.theirs.item().clone();
                    out.send(step);
                    // A later completion on the server counts for more than a
                    // corrected date that no longer decides the deadline.
                    let last = out.theirs.item().completions.last();
                    if force && last.is_some_and(|c| c.id == id) {
                        let moved = before.due != after.due;
                        out.restore(if moved { after } else { &untouched });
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
                "clear_due_date" if force => out.put_deadline(None, None),
                "set_reminder" if force && out.theirs.item().due.is_none() => {
                    out.put_deadline(before.due, before.due_repeat);
                    out.send(step);
                }
                "set_due_date" => {
                    if let Some((due, rule)) = carried(old, after, live)? {
                        if rule != live.due_repeat && out.theirs.item().done && !after.done {
                            out.edit("reopen_task", json!({}));
                        }
                        // An earlier step can have stopped or moved it.
                        let current = out.theirs.item();
                        if (current.due, current.due_repeat) != (due, rule) {
                            out.put_deadline(due, rule);
                        }
                        continue;
                    }
                    out.send(step);
                    if force {
                        out.restore(after);
                    }
                }
                _ => out.send(step),
            }
        }
        for (id, (_, theirs, moved_on)) in &mut sides {
            let id = Some(*id);
            if let (Some(before), Some(after)) = (find(&self.before, id), find(&self.proposed, id))
                && !*moved_on
            {
                let mut out = Outgoing { theirs, steps };
                out.settle_history(before, after, force)?;
                // A form can move a deadline, correct its history and move it
                // back. The server's deadline stands if the phone's did.
                let completes = merge::steps(&self.body).iter().any(|s| {
                    uuid(&s["arguments"]["id"]).ok() == id
                        && (s["name"] == "complete_task" || s["name"] == "reopen_task")
                });
                if let Some(live) = find(data, id)
                    && deadline(before) == deadline(after)
                    && deadline(live) != deadline(out.theirs.item())
                    && !completes
                    && before.due_alert == after.due_alert
                {
                    out.put_deadline(live.due, live.due_repeat);
                }
            }
        }
        Ok(())
    }
}

/// The same work on the same deadline, whichever device recorded it.
fn same(a: &Completion, b: &Completion) -> bool {
    (a.due, a.completed_on) == (b.due, b.completed_on)
}

/// Whether the server recorded the same completions and went through the
/// deadline this save left behind. Whatever it has now is newer.
fn passed(before: &Item, after: &Item, live: &Item) -> bool {
    // An edit to earlier history in the same save still needs comparing.
    if after.done || !after.completions.starts_with(&before.completions) {
        return false;
    }
    let reopened = |c: &Completion| live.due == Some(c.due) && c.next_due != c.due;
    if live.due_repeat != after.due_repeat
        || !added(before, after).all(|c| {
            added(before, live).any(|o| same(o, c) && o.next_due == c.next_due) && !reopened(c)
        })
    {
        return false;
    }
    let mut expected = before.clone();
    let completed = added(before, after)
        .all(|c| time::complete(&mut expected, c.id, c.completed_on).is_ok())
        && expected.completions.len() > before.completions.len();
    if completed && deadline(&expected) == deadline(after) && before.due_alert == after.due_alert {
        return true;
    }
    // The save also chose the deadline or its rule. The server must have made
    // the same choice before completing it.
    let kept = |changed: bool, matches: bool| !changed || matches;
    deadline(before) != deadline(after)
        && kept(
            before.due_repeat != after.due_repeat,
            live.due_repeat == after.due_repeat,
        )
        && kept(
            before.due_alert != after.due_alert,
            live.due_alert == after.due_alert,
        )
        && added(before, live).any(|o| after.due == Some(o.due) || after.due == Some(o.next_due))
}

/// Where a deadline the phone chose is now, if the server has completed that
/// date since. The server's deadline is newer. A rule that only the phone
/// chose carries on past the completed dates.
fn carried(
    before: &Item,
    after: &Item,
    live: &Item,
) -> Result<Option<(Option<NaiveDate>, Option<DueRepeat>)>> {
    let mut done: Vec<_> = added(before, live).collect();
    if !done.iter().any(|c| Some(c.due) == after.due) {
        return Ok(None);
    }
    let rule = after.due_repeat;
    if rule == live.due_repeat || rule == before.due_repeat {
        return Ok(Some((live.due, live.due_repeat)));
    }
    if rule.is_none() {
        return Ok(Some((live.due, None)));
    }
    let mut next = after.clone();
    while let Some(i) = done.iter().position(|c| Some(c.due) == next.due) {
        let c = done.remove(i);
        time::complete(&mut next, c.id, c.completed_on)?;
    }
    Ok(Some((next.due, rule)))
}

fn changed() -> Error {
    conflict("This completion also changed on the server. Compare both versions.")
}

fn deadline(item: &Item) -> (bool, Option<NaiveDate>, Option<DueRepeat>) {
    (item.done, item.due, item.due_repeat)
}

// Steps that decide a task's deadline and history. A deadline can only be
// cleared after its own reminder.
fn deadline_step(step: &Value) -> Option<&'static str> {
    let source = &step["arguments"]["source"];
    if !source.is_null() && source != "deadline" {
        return None;
    }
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

fn entry(item: &Item, id: Uuid) -> Option<&Completion> {
    item.completions.iter().find(|c| c.id == id)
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
    /// The next deadline an entry led to depends on the order of the edits, and
    /// the server may have followed another one. Arrive at the entries the
    /// phone showed, or ask.
    fn settle_history(&mut self, before: &Item, after: &Item, force: bool) -> Result<()> {
        for c in &after.completions {
            let old = entry(before, c.id);
            let theirs = entry(self.theirs.item(), c.id);
            if old == Some(c) || theirs.is_none_or(|theirs| theirs == c) {
                continue;
            }
            if force {
                self.recount(c)?;
            } else {
                return Err(changed());
            }
        }
        Ok(())
    }
    /// Count the deadline from the latest entry as the phone did, then put the
    /// deadline back.
    fn recount(&mut self, c: &Completion) -> Result<()> {
        let mut expected = self.theirs.item().clone();
        let Some(last) = expected
            .completions
            .last_mut()
            .filter(|last| last.id == c.id && last.next_due != c.next_due)
        else {
            return Ok(());
        };
        // Correct this exact entry in place. Another complete_task would
        // do nothing on a closed task or adopt an earlier matching entry.
        // Use one interval that puts both temporary dates at or before today.
        let today = self.theirs.data.today(self.theirs.context.now);
        let days = (last.next_due.max(c.next_due) - today).num_days().max(1);
        let interval = Duration::days(days);
        if days > 36_500
            || last.next_due.min(c.next_due) - interval < NaiveDate::from_ymd_opt(1, 1, 1).unwrap()
        {
            return Err(limited());
        }
        let fix = |date| json!({"completion_id":c.id,"completed_on":date});
        if last.completed_on != last.next_due - interval {
            if expected.due_repeat.is_some() {
                self.edit("delete_recurrence", json!({}));
            }
            self.edit("update_completion", fix(last.next_due - interval));
        }
        self.edit(
            "set_due_date",
            json!({"due":last.next_due,"due_repeat":{"every":"after_completion","days":days}}),
        );
        self.edit("update_completion", fix(c.next_due - interval));
        if c.completed_on != c.next_due - interval {
            self.edit("delete_recurrence", json!({}));
            self.edit("update_completion", fix(c.completed_on));
        }
        self.put_deadline(expected.due, expected.due_repeat);
        *last = c.clone();
        if self.theirs.item() != &expected {
            return Err(limited());
        }
        Ok(())
    }
    fn put_deadline(&mut self, due: Option<NaiveDate>, rule: Option<DueRepeat>) {
        if due.is_none() && !self.theirs.item().due_alert.is_empty() {
            self.edit("delete_reminder", json!({"source":"deadline"}));
        }
        if rule.is_none() && self.theirs.item().due_repeat.is_some() {
            self.edit("delete_recurrence", json!({}));
        }
        match due {
            Some(due) => self.edit("set_due_date", json!({"due":due,"due_repeat":rule})),
            None => self.edit("clear_due_date", json!({})),
        }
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
