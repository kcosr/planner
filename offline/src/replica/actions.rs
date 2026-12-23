use super::*;
use crate::changes::name_key;
use merge::{Aliases, capture};

impl State {
    pub(super) fn waiting_list(&self) -> Option<Uuid> {
        let epoch = if self.base.is_some() {
            self.epoch
        } else {
            self.recovery_origin?.0
        };
        Some(Uuid::new_v5(&epoch, b"waiting-for-review"))
    }

    // Unsent edits, an in-flight request and the most recent Undo keep
    // their identity even if they wait longer than the local retry window.
    pub(super) fn trim_receipts(&mut self) {
        const KEEP: usize = 256;
        if self.receipts.len() <= KEEP {
            return;
        }
        let mut recent: Vec<_> = self
            .receipts
            .iter()
            .map(|(id, r)| (r.result["seq"].as_i64().unwrap_or_default(), *id))
            .collect();
        recent.select_nth_unstable_by(KEEP, |a, b| b.cmp(a));
        let mut protected: BTreeSet<_> = recent[..KEEP].iter().map(|(_, id)| *id).collect();
        protected.extend(self.queue.iter().map(|a| a.id));
        protected.extend(self.flight.iter().map(|a| a.action_id));
        protected.extend(self.undo.iter().map(|u| u.action.id));
        self.receipts.retain(|id, _| protected.contains(id));
    }

    pub(super) fn identify(arg: &Value) -> Result<(Uuid, String)> {
        let id = uuid(&arg["operation_id"])?;
        Ok((
            id,
            format!("{:x}", Sha256::digest(arg.to_string().as_bytes())),
        ))
    }

    pub(super) fn saved(&self, id: Uuid, input: &str) -> Result<Option<Value>> {
        match self.receipts.get(&id) {
            Some(prior) if prior.input != input => Err(Error::new(
                "operation_mismatch",
                "This save identifier was already used.",
            )),
            prior => Ok(prior.map(|p| p.result.clone())),
        }
    }

    pub(super) fn edit(&mut self, mut arg: Value, now: DateTime<Utc>) -> Result<Value> {
        let (id, input) = Self::identify(&arg)?;
        if let Some(prior) = self.saved(id, &input)? {
            return Ok(prior);
        }
        self.settle(now)?;
        let kind = arg["action"]
            .as_str()
            .ok_or_else(|| Error::invalid("Missing action."))?
            .to_owned();
        let mut body = arg["body"].take();
        if !body.is_object() {
            return Err(Error::invalid("Missing action contents."));
        }
        if kind == "batch" {
            self.require_alert(&mut body, now)?;
        } else if kind == "snooze_reminder"
            && let Some(trigger) = body["id"].as_str()
        {
            time::check_new_snooze(&self.working, trigger, now)?;
        }
        self.commit(id, input, &kind, body, now)
    }

    /// Publish one local save. The caller already compared its operation ID.
    pub(super) fn commit(
        &mut self,
        id: Uuid,
        input: String,
        kind: &str,
        mut body: Value,
        now: DateTime<Utc>,
    ) -> Result<Value> {
        self.generation = self.next()?;
        // Keep the display-only row out of any rebalance when creating a
        // rescue list. It reserves no persistent position on the server.
        if let Some(group) = self.waiting_list()
            && self
                .working
                .lists
                .iter()
                .any(|l| l.id == group && l.order > i64::MAX - 1024)
        {
            let last = self
                .working
                .lists
                .iter()
                .filter(|l| l.id != group)
                .map(|l| l.order)
                .max()
                .unwrap_or_default();
            if let Some(list) = self.working.lists.iter_mut().find(|l| l.id == group) {
                list.order = last.saturating_add(1).min(i64::MAX - 1024);
            }
            db::normalize(&mut self.working);
        }
        let mut undoable = false;
        if kind == "undo" {
            self.undo(id, uuid(&body["undo_id"])?, now)?;
        } else {
            match kind {
                "batch" => capture(&mut body, &self.working, now)?,
                "snooze_reminder" => alerts::concrete(&mut body, &self.working)?,
                _ => {}
            }
            let next = rules::apply(
                &self.working,
                self.device_id,
                self.generation,
                now,
                kind,
                body.clone(),
            )?;
            if next != self.working {
                undoable = kind == "batch";
                // The group was eligible at the instant of local commitment.
                // Replaying a saved edit must not depend on tomorrow's view.
                if let Some(fields) = body.as_object_mut() {
                    fields.remove("group");
                }
                let a = Action::new(id, kind.to_owned(), body, &self.working, &next);
                if let Some(group) = self.waiting_list()
                    && a.uses_list(group)
                {
                    return Err(conflict("Choose a real destination list before saving."));
                }
                for prior in &self.queue {
                    if (prior.conflict.is_some() || prior.blocked_by.is_some())
                        && a.depends_on(prior)
                    {
                        return Err(conflict(
                            "Resolve the earlier change to this field in Sync details first.",
                        ));
                    }
                }
                if undoable {
                    self.undo = Some(Undo {
                        action: a.clone(),
                        operation_id: None,
                    });
                }
                if self.base.is_some() {
                    self.queue.push(a);
                }
                self.replace_working(next);
            }
        }
        let result = json!(Receipt {
            seq: self.generation,
            undoable,
        });
        self.receipts.insert(
            id,
            LocalReceipt {
                input,
                result: result.clone(),
            },
        );
        self.trim_receipts();
        Ok(result)
    }

    fn undo(&mut self, id: Uuid, target: Uuid, now: DateTime<Utc>) -> Result<()> {
        let undo = self
            .undo
            .take()
            .filter(|u| u.action.id == target)
            .ok_or_else(|| conflict("There is no matching edit to undo."))?;
        if self.base.is_some() && undo.operation_id.is_none() {
            let index = self
                .queue
                .iter()
                .position(|a| a.id == target)
                .ok_or_else(|| conflict("There is no matching save."))?;
            if self.queue[index + 1..]
                .iter()
                .any(|a| a.depends_on(&undo.action))
            {
                return Err(conflict("Another edit depends on this one."));
            }
            self.queue.remove(index);
            return self.replay(now);
        }
        let inverse = Action {
            id,
            action: "undo".into(),
            body: json!({"undo_id":undo.operation_id}),
            before: undo.action.proposed,
            proposed: undo.action.before,
            conflict: None,
            blocked_by: None,
            reviewed_note: None,
            confirmed: None,
            limit: None,
        };
        self.replace_working(inverse.inverse(&self.working, self.generation, now)?);
        if self.base.is_some() {
            // Server Undo is scoped to the actor's last reversible batch.
            // Put this directly after its source before advancing that slot.
            let index = self
                .queue
                .iter()
                .position(|a| a.id == target)
                .map_or(0, |i| i + 1);
            self.queue.insert(index, inverse);
        }
        Ok(())
    }

    pub(super) fn resolve(&mut self, arg: &Value, now: DateTime<Utc>) -> Result<()> {
        if self.flight.is_some() {
            return Err(conflict(
                "Finish the current sync before resolving this change.",
            ));
        }
        if arg["review_seq"] != json!(self.generation) {
            return Err(conflict(
                "Planner changed. Review the latest values before deciding.",
            ));
        }
        let id = uuid(&arg["id"])?;
        let index = self
            .queue
            .iter()
            .position(|a| a.id == id && a.conflict.is_some())
            .ok_or_else(|| conflict("This change is no longer waiting for review."))?;
        if let Some(group) = self.waiting_list()
            && arg["list_id"] == json!(group)
        {
            return Err(conflict("Choose a real destination list before saving."));
        }
        let mut tail = self.queue.split_off(index + 1);
        let mut a = self.queue.pop().unwrap();
        self.generation = self.next()?;
        if self.undo.as_ref().is_some_and(|u| u.action.id == id) {
            self.undo = None;
        }
        if self.base.is_some() {
            // A new destination can have been created specifically to
            // rescue this capture, after its conflict was first displayed.
            if let Ok(dest) = uuid(&arg["list_id"])
                && let Some(at) = tail.iter().position(|entry| {
                    entry.conflict.is_none()
                        && entry.blocked_by.is_none()
                        && entry.proposed.lists.iter().any(|l| l.id == dest)
                        && !entry.before.lists.iter().any(|l| l.id == dest)
                        && entry.proposed.items.is_empty()
                })
            {
                self.queue.push(tail.remove(at));
            }
            self.replay(now)?;
        } else if let Some(recovery) = &self.recovery {
            // Detach retained visible placeholders for unpublished creations.
            // Remove just these projections before resolving the same action.
            let prior = self.working.items.len();
            self.working.items.retain(|i| {
                !a.proposed.items.iter().any(|p| p.id == i.id)
                    || a.before.items.iter().any(|old| old.id == i.id)
                    || recovery.items.iter().any(|old| old.id == i.id)
            });
            if self.working.items.len() != prior {
                self.alarm_generation = self.generation;
            }
        }
        let mut aliases = Aliases::default();
        let choice = arg["choice"]
            .as_str()
            .ok_or_else(|| Error::invalid("Choose a resolution."))?;
        let confirmations = match arg.get("confirm_past_due") {
            None => &[][..],
            Some(Value::Array(values)) => values.as_slice(),
            Some(_) => return Err(Error::invalid("Expected a list of deadline confirmations.")),
        };
        if !confirmations.is_empty() && !matches!(choice, "phone" | "edit") {
            return Err(Error::invalid(
                "This choice does not need deadline confirmations.",
            ));
        }
        if self.base.is_none()
            && matches!(choice, "phone" | "edit")
            && checklist::detached_blocked(&a, &self.queue, &self.working)
        {
            return Err(conflict(
                "Decide about the earlier change to this checklist first.",
            ));
        }
        if self.base.is_some()
            && choice != "copy"
            && a.action == "batch"
            && let Some(index) = tail
                .iter()
                .position(|next| a.join_rule_decision(next, &self.working))
        {
            let joined = tail.remove(index);
            if self.undo.as_ref().is_some_and(|u| u.action.id == joined.id) {
                self.undo = None;
            }
            if choice == "server" {
                joined.adopt_completions(&self.working, &mut aliases, false);
            }
        }
        if choice != "server" {
            let (kind, body) = match choice {
                "phone" | "edit" => {
                    if a.history_limit(&self.working).is_some() {
                        return Err(completions::limited());
                    }
                    a.aliases(&self.working, &mut aliases, true)?;
                    let Some(mut body) = a.body_for(&self.working, now, true)? else {
                        return Err(conflict(
                            "This reminder is no longer active. Keep the current schedule.",
                        ));
                    };
                    if choice == "edit" {
                        amend(&mut body, &a, arg, &self.working)?;
                    }
                    // A merge may remove steps or expose more than one
                    // warning. Match decisions in order against the current
                    // proposal. Partial retries publish no state.
                    for confirmation in confirmations {
                        let error = a
                            .apply_to(
                                &self.working,
                                self.device_id,
                                self.generation,
                                now,
                                body.clone(),
                            )
                            .err()
                            .ok_or_else(|| {
                                conflict("This schedule no longer needs confirmation.")
                            })?;
                        if error.code != "deadline_warning" {
                            return Err(error);
                        }
                        let Some(index) = error
                            .details
                            .as_ref()
                            .filter(|details| details.get("confirm_past_due") == Some(confirmation))
                            .and_then(|details| details["step"].as_u64())
                        else {
                            return Err(conflict(
                                "The schedule changed. Review the deadlines again.",
                            ));
                        };
                        body["steps"][index as usize]["arguments"]["confirm_past_due"] =
                            confirmation.clone();
                    }
                    (a.action.clone(), body)
                }
                "copy" => (
                    "import".into(),
                    a.copy_body(&self.working, arg, &mut aliases)?,
                ),
                _ => return Err(Error::invalid("Unknown resolution.")),
            };
            let changed = if kind == "import" {
                import::merge(
                    &self.working,
                    &parse(body.clone())?,
                    self.device_id,
                    self.generation,
                )?
            } else {
                a.apply_to(
                    &self.working,
                    self.device_id,
                    self.generation,
                    now,
                    body.clone(),
                )?
            };
            if self.base.is_some() && changed != self.working {
                let mut replacement =
                    Action::new(Uuid::new_v4(), kind, body, &self.working, &changed);
                if replacement.action == "batch" {
                    replacement.keep_note_condition(&a);
                }
                if replacement.uses_list(Uuid::new_v5(&self.epoch, b"waiting-for-review")) {
                    return Err(conflict("Choose a real destination list before saving."));
                }
                if replacement.action == "batch"
                    && self.undo.as_ref().is_some_and(|u| u.operation_id.is_some())
                {
                    self.undo = None;
                }
                self.queue.push(replacement);
            }
            self.replace_working(changed);
        }
        for entry in &mut tail {
            // Independent changes made to the live server item while a copy
            // was in review still belong to the original.
            if choice != "copy" || entry.blocked_by.is_some() || entry.depends_on(&a) {
                entry.remap(&aliases);
            }
        }
        if self.base.is_none() && choice != "copy" {
            // A detached copy offers every decision at once. An earlier edit
            // to a step that a later one brought back applies to that step.
            for entry in &mut self.queue {
                entry.remap(&aliases);
            }
        }
        self.queue.extend(tail);
        if self.base.is_some() {
            self.replay(now)?;
        } else if let Some(group) = self.waiting_list()
            && !self.working.items.iter().any(|i| i.list == group)
        {
            self.working.lists.retain(|l| l.id != group);
        }
        Ok(())
    }

    pub(super) fn detach(&mut self) -> Result<()> {
        // Owner authentication and credential removal happen in Java. Keep
        // the entire previous confirmed view for comparison, even when an
        // older server backup lacks records that were already acknowledged.
        if self.base.is_some() {
            self.recovery_origin = self.after.map(|seq| (self.epoch, seq));
            self.recovery = self.base.take();
            // The retained phone snooze is already the private copy's
            // effective time. There is no other device to reconcile with.
            self.queue.retain(|a| {
                a.blocked_by.is_some() || (a.conflict.is_some() && !a.snooze_applied(&self.working))
            });
            for a in &mut self.queue {
                if a.blocked_by.take().is_some() {
                    a.conflict = Some(conflict(
                        "An earlier change was unresolved when this copy was detached.",
                    ));
                }
            }
        }
        self.flight = None;
        self.undo = None;
        self.trim_receipts();
        self.after = None;
        self.format = None;
        self.epoch = Uuid::new_v4();
        self.device_id = Uuid::new_v4();
        self.generation = self.next()?;
        self.alarm_generation = self.generation;
        db::normalize(&mut self.working);
        changes::validate(&self.working)
    }
}

// An explicit resolution may change selected fields only. Preserve edits on
// the other side to any field left out of the form.
fn amend(body: &mut Value, a: &Action, arg: &Value, data: &Data) -> Result<()> {
    let steps = body["steps"]
        .as_array_mut()
        .ok_or_else(|| Error::invalid("Use the original choices for this change."))?;
    let mut text = serde_json::Map::new();
    for key in ["title", "notes", "url"] {
        if let Some(value) = arg.get(key) {
            if !value.is_string() {
                return Err(Error::invalid("Expected text."));
            }
            text.insert(key.into(), value.clone());
        }
    }
    let mut list = arg.get("list_id");
    if !text.is_empty() || list.is_some() {
        let [item] = a.proposed.items.as_slice() else {
            return Err(Error::invalid("Choose a single item to edit."));
        };
        // The full text chosen in Review replaces every pending addition
        // to this note, even if the owner typed the original text back.
        if text.contains_key("notes") {
            steps.retain(|s| s["name"] != "append_note" || s["arguments"]["id"] != json!(item.id));
        }
        for step in steps.iter_mut().rev() {
            let name = step["name"].as_str().unwrap_or("").to_owned();
            let args = &mut step["arguments"];
            if args["id"] != json!(item.id) {
                continue;
            }
            if matches!(
                name.as_str(),
                "update_event" | "create_event" | "update_task" | "create_task" | "insert_copy"
            ) {
                args.as_object_mut().unwrap().append(&mut text);
            }
            if matches!(
                name.as_str(),
                "update_event"
                    | "create_event"
                    | "create_task"
                    | "move_task_to_list"
                    | "insert_copy"
            ) && let Some(id) = list.take()
            {
                args["list_id"] = id.clone();
            }
        }
        // A move or schedule alone has no existing text command. A task
        // update alone has no destination. Apply each missing edit explicitly.
        if !text.is_empty() || list.is_some() {
            let live = data
                .items
                .iter()
                .find(|i| i.id == item.id)
                .ok_or_else(|| conflict("The item was removed. Save a copy instead."))?;
            let guard = json!({"id":item.id,"expected_revision":live.revision});
            if !text.is_empty() {
                let mut params = guard.clone();
                params.as_object_mut().unwrap().append(&mut text);
                steps.push(json!({"name":if item.event{"update_event"}else{"update_task"},"arguments":params}));
            }
            if let Some(id) = list {
                let mut params = guard;
                params["list_id"] = id.clone();
                steps.push(json!({"name":if item.event{"update_event"}else{"move_task_to_list"},"arguments":params}));
            }
        }
        if arg.get("name").is_some() {
            return Err(Error::invalid("An item needs a title, not a catalog name."));
        }
    } else if let Some(name) = arg.get("name") {
        let Some(step) = steps.iter_mut().rev().find(|s| {
            matches!(
                s["name"].as_str(),
                Some(
                    "create_list"
                        | "create_tag"
                        | "create_view"
                        | "rename_list"
                        | "rename_tag"
                        | "rename_view"
                )
            )
        }) else {
            return Err(Error::invalid("There is no name to edit."));
        };
        step["arguments"]["name"] = name.clone();
    } else {
        return Err(Error::invalid("Choose a field to edit."));
    }
    Ok(())
}

fn unique(name: &mut String, taken: &mut BTreeSet<String>) {
    let original = name.clone();
    let mut n = 1;
    while !taken.insert(name_key(name)) {
        *name = if n == 1 {
            format!("{original} (phone)")
        } else {
            format!("{original} (phone {n})")
        };
        n += 1;
    }
}

impl Action {
    fn uses_list(&self, id: Uuid) -> bool {
        merge::steps(&self.body).iter().any(|s| {
            s["name"] == "reorder_list"
                && ["before", "after"]
                    .iter()
                    .any(|key| uuid(&s["arguments"][key]).ok() == Some(id))
        }) || [&self.before, &self.proposed].into_iter().any(|side| {
            side.lists.iter().any(|l| l.id == id)
                || side.items.iter().any(|i| i.list == id)
                || side.views.iter().any(|v| v.list_ids().any(|l| *l == id))
        })
    }

    fn copy_body(&self, live: &Data, arg: &Value, map: &mut Aliases) -> Result<Value> {
        let mut copy = self.clone();
        let original = if self.action == "import" {
            parse(self.body.clone())?
        } else {
            self.proposed.clone()
        };
        if self.action != "import"
            && original.items.is_empty()
            && original.lists.is_empty()
            && original.tags.is_empty()
            && original.views.is_empty()
        {
            return Err(Error::invalid("No records to copy."));
        }
        copy.proposed = original;
        if self.action == "import" {
            // A previously mapped destination might have been deleted. Save
            // a copy can recreate the reviewed row under a new identifier.
            copy.proposed.lists.extend(
                self.before
                    .lists
                    .iter()
                    .filter(|l| !live.lists.iter().any(|x| x.id == l.id))
                    .cloned(),
            );
            copy.proposed.tags.extend(
                self.before
                    .tags
                    .iter()
                    .filter(|t| !live.tags.iter().any(|x| x.id == t.id))
                    .cloned(),
            );
        } else {
            copy.proposed.settings.clear();
            if !copy.proposed.items.is_empty() {
                copy.proposed
                    .lists
                    .retain(|l| !live.lists.iter().any(|x| x.id == l.id));
                copy.proposed
                    .tags
                    .retain(|l| !live.tags.iter().any(|x| x.id == l.id));
            }
        }
        let mut lists: BTreeSet<_> = live.lists.iter().map(|l| name_key(&l.name)).collect();
        let mut views: BTreeSet<_> = live.views.iter().map(|v| name_key(&v.name)).collect();
        let mut tags: BTreeSet<_> = live.tags.iter().map(|t| name_key(&t.name)).collect();
        for list in &mut copy.proposed.lists {
            map.records.insert(list.id, Uuid::new_v4());
            if let Some(name) = arg["name"].as_str() {
                list.name = name.into();
            }
            unique(&mut list.name, &mut lists);
        }
        for view in &mut copy.proposed.views {
            map.records.insert(view.id, Uuid::new_v4());
            if let Some(name) = arg["name"].as_str() {
                view.name = name.into();
            }
            unique(&mut view.name, &mut views);
        }
        for tag in &mut copy.proposed.tags {
            map.records.insert(tag.id, Uuid::new_v4());
            if let Some(name) = arg["name"].as_str() {
                tag.name = name.into();
            }
            unique(&mut tag.name, &mut tags);
        }
        for item in &mut copy.proposed.items {
            // Deleted tags cannot accompany a rescued task. Tags being
            // copied in the same import will be remapped below.
            item.tags.retain(|id| {
                live.tags
                    .iter()
                    .chain(&copy.proposed.tags)
                    .any(|t| t.id == *id)
            });
            map.records.insert(item.id, Uuid::new_v4());
            for plan in &item.plans {
                map.records.insert(plan.id, Uuid::new_v4());
            }
            for step in &item.checklist {
                map.records.insert(step.id, Uuid::new_v4());
            }
            for completion in &item.completions {
                map.history.insert((item.id, completion.id), Uuid::new_v4());
            }
            if let Some(id) = arg.get("list_id") {
                item.list = uuid(id)?;
            }
            if let Some(title) = arg["title"].as_str() {
                item.title = title.into();
            }
        }
        copy.remap(map);
        Ok(json!(copy.proposed))
    }
}
