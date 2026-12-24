use super::*;
use chrono::{Days, Timelike};
use std::collections::HashSet;

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(super) enum Frequency {
    Daily,
    Weekly,
    Monthly,
}

impl Frequency {
    fn name(self) -> String {
        match self {
            Self::Daily => "daily",
            Self::Weekly => "weekly",
            Self::Monthly => "monthly",
        }
        .into()
    }
}

/// A decision is bound to the task revision and proposed schedule. Echo only
/// after deciding to proceed despite the deadline. A changed proposal warns again.
#[derive(Clone, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
pub(super) struct Deadline {
    pub(super) task_id: Option<Uuid>,
    revision: i64,
    due: NaiveDate,
    day: NaiveDate,
    start: Option<String>,
    minutes: Option<i32>,
    repeat: Option<String>,
    until: Option<NaiveDate>,
    /// Position in the tasks of create_tasks, starting at 0.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) row: Option<u32>,
    /// Source plan being copied by duplicate_task or moved by move_day_entries.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) source_plan_id: Option<Uuid>,
    /// Original date when move_day_entries moves one occurrence of a series.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) source_occurrence: Option<NaiveDate>,
}

pub(super) fn deadline(item: &Item, p: &Plan, ack: Option<Deadline>, ctx: &Context) -> Result<()> {
    let Some(due) = item.due else {
        return Ok(());
    };
    if due
        .succ_opt()
        .and_then(|d| time::next_occurrence(p, d))
        .is_none()
    {
        return Ok(());
    }
    let existing = item.revision != 0;
    if existing && !ctx.can("get_task") && !ctx.can("list_tasks") {
        return Err(Error::new(
            "forbidden",
            "Task read permission is required to resolve this planning decision.",
        ));
    }
    let warning = Deadline {
        task_id: existing.then_some(item.id),
        revision: item.revision,
        due,
        day: p.day,
        start: p.start.map(hhmm),
        minutes: p.start.map(|_| p.minutes),
        repeat: p.repeat.clone(),
        until: p.until,
        row: None,
        source_plan_id: None,
        source_occurrence: None,
    };
    if ack.as_ref() != Some(&warning) {
        return Err(Error::new(
            "deadline_warning",
            "This plan goes past the deadline. To keep the deadline and proceed, repeat the request with the supplied confirm_past_due object.",
        ).details(json!({"confirm_past_due":warning})));
    }
    Ok(())
}

/// Collect the decision each plan of a group needs, so the caller can review
/// them together. New records have no ID to bind to yet, so two of them can
/// propose the same schedule. The caller identifies which one each is for.
pub(super) struct Decisions {
    given: HashSet<Deadline>,
    missing: Vec<Deadline>,
}

impl Decisions {
    pub(super) fn new(given: Vec<Deadline>) -> Self {
        Self {
            given: given.into_iter().collect(),
            missing: Vec::new(),
        }
    }
    /// Run one plan's rule. None means that it still waits for a decision.
    pub(super) fn plan<T>(
        &mut self,
        identify: impl FnOnce(&mut Deadline),
        mut run: impl FnMut(Option<Deadline>) -> Result<T>,
    ) -> Result<Option<T>> {
        let error = match run(None) {
            Ok(value) => return Ok(Some(value)),
            Err(error) if error.code == "deadline_warning" => error,
            Err(error) => return Err(error),
        };
        let warning: Deadline = error
            .details
            .and_then(|mut d| input(d["confirm_past_due"].take()).ok())
            .ok_or_else(|| Error::new("contract_error", "Unable to read this decision"))?;
        let mut decision = warning.clone();
        identify(&mut decision);
        if self.given.contains(&decision) {
            return run(Some(warning)).map(Some);
        }
        self.missing.push(decision);
        Ok(None)
    }
    pub(super) fn finish(mut self) -> Result<()> {
        self.missing.sort_by_key(|d| d.row);
        if self.missing.is_empty() {
            return Ok(());
        }
        Err(Error::new(
            "deadline_warning",
            "Some plans go past the deadline. To keep the deadlines and proceed, repeat the request with the supplied confirm_past_due list.",
        )
        .details(json!({"confirm_past_due":self.missing})))
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Slot {
    /// Optional new client-generated plan UUID.
    pub(super) id: Option<Uuid>,
    pub(super) day: NaiveDate,
    /// Local time as HH:MM.
    pub(super) start: String,
    /// Defaults to the task's estimate, otherwise 60 minutes. End by local midnight.
    #[schemars(range(min = 1, max = 1440))]
    pub(super) minutes: Option<i32>,
    /// Requires set_recurrence.
    pub(super) repeat: Option<Frequency>,
    /// Last possible repeat date, inclusive.
    pub(super) until: Option<NaiveDate>,
}

impl Slot {
    pub(super) fn build(self, data: &Data, ctx: &Context) -> Result<Plan> {
        if self.repeat.is_some() {
            ctx.require("set_recurrence")?;
        }
        let p = Plan {
            id: new_id(data, self.id)?,
            day: self.day,
            start: Some(parse_clock(&self.start)?),
            minutes: self.minutes.unwrap_or(60),
            repeat: self.repeat.map(Frequency::name),
            until: self.until,
            ..Default::default()
        };
        time::validate_plan(&p)?;
        Ok(p)
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct AddDay {
    pub(super) id: Option<Uuid>,
    pub(super) task_id: Uuid,
    /// Local date. Defaults to today in Planner.
    pub(super) day: Option<NaiveDate>,
    /// Make a repeating Day entry. Requires set_recurrence.
    repeat: Option<Frequency>,
    /// Inclusive last repeat date.
    until: Option<NaiveDate>,
    /// Insert a new entry first on this date. Existing entries keep their position.
    #[serde(default)]
    pub(super) at_top: bool,
    pub(super) confirm_past_due: Option<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct MoveDay {
    /// Day entry ID and revision.
    id: Uuid,
    expected_revision: i64,
    /// Original occurrence date. Required with a series.
    occurrence: Option<NaiveDate>,
    /// Required for a series.
    scope: Option<Scope>,
    /// New UUID for a single occurrence or future split.
    exception_id: Option<Uuid>,
    /// Optionally change the repeat rule at the same time (future or all).
    rule: Option<RuleEdit>,
    day: NaiveDate,
    confirm_past_due: Option<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Schedule {
    /// Optional new plan ID.
    id: Option<Uuid>,
    task_id: Uuid,
    day: NaiveDate,
    /// Local start as HH:MM.
    start: String,
    /// Defaults to the task's estimate with get_task or list_tasks, otherwise 60 minutes. End by midnight.
    #[schemars(range(min = 1, max = 1440))]
    minutes: Option<i32>,
    /// Requires set_recurrence.
    repeat: Option<Frequency>,
    /// Last possible repeat date, inclusive.
    until: Option<NaiveDate>,
    confirm_past_due: Option<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ConvertDay {
    /// Day entry to convert.
    id: Uuid,
    expected_revision: i64,
    /// Original occurrence date. Required with a series.
    occurrence: Option<NaiveDate>,
    /// Required for a series. Use once or future after the original start date
    /// to keep earlier Day entries untimed. Only the start date allows all.
    scope: Option<Scope>,
    /// New UUID for a single occurrence or future split.
    exception_id: Option<Uuid>,
    /// Optionally change the repeat rule at the same time (future or all).
    rule: Option<RuleEdit>,
    /// Defaults to the entry's date.
    day: Option<NaiveDate>,
    /// Local start (HH:MM).
    start: String,
    /// Defaults to the task's estimate with get_task or list_tasks, otherwise 60 minutes. End by midnight.
    #[schemars(range(min = 1, max = 1440))]
    minutes: Option<i32>,
    confirm_past_due: Option<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ConvertSession {
    /// Session ID and revision.
    id: Uuid,
    expected_revision: i64,
    /// For a series, choose the one date to convert.
    occurrence: Option<NaiveDate>,
    /// Optional new UUID for an exception or future split of a repeating plan.
    exception_id: Option<Uuid>,
    /// Defaults to that occurrence's date.
    day: Option<NaiveDate>,
    /// Optional new HH:MM reminder. Otherwise restore any original Day list reminder.
    reminder: Option<String>,
    /// True to clear an explicit session alert when converting it. Requires delete_reminder.
    #[serde(default)]
    clear_timed_alert: bool,
    confirm_past_due: Option<Deadline>,
}

/// A simultaneous time and repeat change must use one series split.
#[derive(Deserialize, JsonSchema)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum RuleEdit {
    /// Requires set_recurrence.
    Set {
        repeat: Frequency,
        until: Option<NaiveDate>,
    },
    /// Requires delete_recurrence.
    Remove,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Reschedule {
    /// Plan ID. Use the plan revision even on an appointment.
    id: Uuid,
    expected_revision: i64,
    /// Original occurrence date. Required with a series.
    occurrence: Option<NaiveDate>,
    /// Optional new UUID for an exception or future split of a repeating plan.
    exception_id: Option<Uuid>,
    /// Required with a series.
    scope: Option<Scope>,
    /// Proposed date of the selected occurrence.
    day: NaiveDate,
    /// Optional new local start as HH:MM.
    start: Option<String>,
    /// Optional new duration in minutes.
    #[schemars(range(min = 1, max = 1440))]
    minutes: Option<i32>,
    /// Omit to keep the schedule's repeat rule. Only applies to future or all.
    rule: Option<RuleEdit>,
    confirm_past_due: Option<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Finish {
    id: Uuid,
    expected_revision: i64,
    /// Original local date. Required for a series.
    occurrence: Option<NaiveDate>,
    /// Optional new UUID for an exception or future split of a repeating plan.
    exception_id: Option<Uuid>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct RemovePlan {
    id: Uuid,
    expected_revision: i64,
    /// Original local date. Required for a series.
    occurrence: Option<NaiveDate>,
    /// Required for a series.
    scope: Option<Scope>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct DeleteEvent {
    /// ID and revision of the event itself.
    id: Uuid,
    expected_revision: i64,
    /// To delete only a particular plan, identify that plan as well.
    plan_id: Option<Uuid>,
    /// Original occurrence date for a repeating plan.
    occurrence: Option<NaiveDate>,
    /// Required for repeating events. Choose all and omit plan_id to delete the entire event including exceptions.
    scope: Option<Scope>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Recurrence {
    /// Day entry, session or appointment plan ID and revision.
    id: Uuid,
    expected_revision: i64,
    /// Required for edits to an existing series.
    occurrence: Option<NaiveDate>,
    /// Optional new UUID for an exception or future split of a repeating plan.
    exception_id: Option<Uuid>,
    /// For edits to an existing series, choose future or all.
    scope: Option<Scope>,
    repeat: Frequency,
    /// Inclusive end date. Omit to repeat indefinitely.
    until: Option<NaiveDate>,
    confirm_past_due: Option<Deadline>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ClearRecurrence {
    /// Plan ID for a repeating plan or task ID for a repeating deadline.
    id: Uuid,
    expected_revision: i64,
}

#[derive(Deserialize, JsonSchema, Copy, Clone)]
#[serde(rename_all = "snake_case")]
pub(super) enum When {
    LaterToday,
    NextWeek,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Defer {
    /// Placement ID and revision, including for event time blocks.
    id: Uuid,
    expected_revision: i64,
    /// Required for a repeating block. Moves only this occurrence.
    occurrence: Option<NaiveDate>,
    /// Optional new UUID for an exception or future split of a repeating plan.
    exception_id: Option<Uuid>,
    when: When,
    confirm_past_due: Option<Deadline>,
}

pub(super) fn day_keys(data: &Data, day: NaiveDate) -> impl Iterator<Item = i64> + '_ {
    data.items
        .iter()
        .flat_map(|i| &i.plans)
        .filter(move |p| p.on_day_list(day))
        .map(move |p| p.order_on(day))
}

pub(super) fn day_order(data: &Data, day: NaiveDate, at_top: bool) -> Result<i64> {
    catalog::insertion_order(day_keys(data, day), at_top)
}

fn add_plan(
    data: &mut Data,
    ctx: &Context,
    index: usize,
    p: Plan,
    ack: Option<Deadline>,
) -> Result<Change> {
    let item = &data.items[index];
    if item.event {
        return Err(not_found());
    }
    time::validate_plan(&p)?;
    deadline(item, &p, ack, ctx)?;
    let mut change = Change::plan(item, &p, ctx.seq + 1);
    if let Some(start) = p.start {
        change = change.advisory(data, ctx, p.day, start, p.minutes);
    }
    data.items[index].plans.push(p);
    Ok(change)
}

pub(super) fn add_to_day_list(a: AddDay, data: &mut Data, ctx: &Context) -> Result<Change> {
    if a.repeat.is_some() {
        ctx.require("set_recurrence")?;
    } else if a.until.is_some() {
        return Err(Error::invalid("Only a repeating plan has an end date."));
    }
    let idx = item_index(data, a.task_id)?;
    let task = &data.items[idx];
    if task.event {
        return Err(not_found());
    }
    let day = a.day.unwrap_or_else(|| data.today(ctx.now));
    let repeat = a.repeat.map(Frequency::name);
    if let Some(p) = task.plans.iter().find(|p| p.on_day_list(day)) {
        if repeat.is_some() && (p.repeat != repeat || p.until != a.until) {
            return Err(Error::new(
                "day_entry_exists",
                "Already planned. Edit the existing Day entry to change its repeat.",
            ));
        }
        let mut change = Change::plan(task, p, p.revision);
        change.day = Some(day);
        change.series(p, Some(p.revision));
        change.item_revision = Some(task.revision);
        return Ok(change);
    }
    let p = Plan {
        id: new_id(data, a.id)?,
        day,
        minutes: 60,
        order: day_order(data, day, a.at_top)?,
        repeat,
        until: a.until,
        ..Default::default()
    };
    if p.repeat.is_some() {
        // A series may collide later even when its first date is free.
        let mut proposed = task.clone();
        proposed.plans.push(p.clone());
        time::validate_item(&proposed)?;
    }
    add_plan(data, ctx, idx, p, a.confirm_past_due)
}

// The duration is visible in the receipt, so write-only grants must never
// infer a task's private estimate from it or from a midnight validation error.
fn session_minutes(minutes: Option<i32>, item: &Item, ctx: &Context) -> i32 {
    minutes
        .or_else(|| {
            item.estimate_minutes
                .filter(|_| ctx.can("get_task") || ctx.can("list_tasks"))
        })
        .unwrap_or(60)
}

pub(super) fn schedule_session(a: Schedule, data: &mut Data, ctx: &Context) -> Result<Change> {
    if a.repeat.is_some() {
        ctx.require("set_recurrence")?;
    }
    let idx = item_index(data, a.task_id)?;
    let slot = Slot {
        id: a.id,
        day: a.day,
        start: a.start,
        minutes: Some(session_minutes(a.minutes, &data.items[idx], ctx)),
        repeat: a.repeat,
        until: a.until,
    };
    add_plan(data, ctx, idx, slot.build(data, ctx)?, a.confirm_past_due)
}

/// This separate target carries only a copy of the edited plan, so declined
/// warnings, missing permissions or stale revisions never partially mutate it.
pub(super) struct Target {
    pub(super) i: usize,
    j: usize,
    pub(super) plan: Plan,
    pub(super) day: NaiveDate,
    scope: Scope,
    exception_id: Option<Uuid>,
}
enum Effect {
    Schedule(Option<Deadline>),
    Update,
}

impl Target {
    pub(super) fn get(
        data: &Data,
        id: Uuid,
        revision: i64,
        occurrence: Option<NaiveDate>,
        scope: Option<Scope>,
        exception_id: Option<Uuid>,
    ) -> Result<Self> {
        let (i, j) = plan_index(data, id)?;
        let plan = &data.items[i].plans[j];
        check_revision(plan.revision, revision)?;
        if plan.repeat.is_some() && (occurrence.is_none() || scope.is_none()) {
            return Err(Error::invalid(if scope.is_some() {
                "Specify the occurrence date for this repeating plan."
            } else {
                "Specify the occurrence date and scope for this repeating plan."
            }));
        }
        if let Some(id) = exception_id {
            if plan.repeat.is_none() || scope == Some(Scope::All) {
                return Err(Error::invalid(
                    "Use exception_id only to split one or future occurrences of a repeating plan.",
                ));
            }
            new_id(data, Some(id))?;
        }
        let day = occurrence.unwrap_or(plan.day);
        if !time::occurs(plan, day) {
            return Err(not_found());
        }
        Ok(Self {
            i,
            j,
            plan: plan.clone(),
            day,
            scope: scope.unwrap_or(Scope::All),
            exception_id,
        })
    }

    pub(super) fn day_entry(
        data: &Data,
        id: Uuid,
        revision: i64,
        occurrence: Option<NaiveDate>,
        scope: Option<Scope>,
        exception_id: Option<Uuid>,
    ) -> Result<Self> {
        let t = Self::get(data, id, revision, occurrence, scope, exception_id)?;
        if t.plan.start.is_some() {
            return Err(not_found());
        }
        Ok(t)
    }

    fn timed(&self, data: &Data, event: bool) -> Result<()> {
        if self.plan.start.is_none() || data.items[self.i].event != event {
            return Err(not_found());
        }
        Ok(())
    }

    pub(super) fn current(&self) -> Plan {
        Plan {
            day: self.day,
            ..self.plan.clone()
        }
    }

    fn move_to(
        &self,
        data: &mut Data,
        ctx: &Context,
        p: Plan,
        ack: Option<Deadline>,
    ) -> Result<Change> {
        self.apply(data, ctx, p, Effect::Schedule(ack))
    }

    pub(super) fn update(&self, data: &mut Data, ctx: &Context, p: Plan) -> Result<Change> {
        self.apply(data, ctx, p, Effect::Update)
    }

    fn apply(&self, data: &mut Data, ctx: &Context, p: Plan, effect: Effect) -> Result<Change> {
        let original = &data.items[self.i];
        // Normally a no-op leaves an occurrence attached. A phone can
        // explicitly name the single Day entry that later queued steps use.
        let named_day =
            self.plan.start.is_none() && self.scope == Scope::Once && self.exception_id.is_some();
        if self.plan.repeat.is_some() && self.current() == p && !named_day {
            if self.exception_id.is_some() {
                return Err(Error::invalid(
                    "The requested change has no effect, so there is no new record for exception_id.",
                ));
            }
            let mut change = Change::plan(original, &p, self.plan.revision);
            change.series(&self.plan, Some(self.plan.revision));
            change.item_revision = Some(original.revision);
            return Ok(change);
        }
        let day = p.day;
        let mut splits = time::split_series(&self.plan, self.day, Some(p), self.scope)?;
        if let Some(id) = self.exception_id {
            splits.last_mut().expect("nonempty replacement").id = id;
        }
        let next = splits.last_mut().expect("nonempty replacement");
        let bystanders = if next.id != self.plan.id
            && next.start.is_none()
            && self.day == next.day
            && self.plan.start.is_none()
            && self.plan.order_on(self.day) == next.order_on(self.day)
        {
            catalog::keep_day_position(data, &self.current(), next)?
        } else {
            Default::default()
        };
        let day = if time::occurs(next, day) {
            day
        } else {
            time::next_occurrence(next, next.day).ok_or_else(not_found)?
        };
        if let Effect::Schedule(decision) = effect {
            deadline(original, next, decision, ctx)?;
        }
        let start = next.start;
        let minutes = next.minutes;
        let (item, mut change) = replacement(original, self.j, splits, day, ctx)?;
        data.items[self.i] = item;
        catalog::apply_day_keys(data, self.day, bystanders);
        if let Some(t) = start {
            change = change.advisory(data, ctx, day, t, minutes);
        }
        Ok(change)
    }

    fn remove(&self, data: &mut Data, ctx: &Context) -> Result<Change> {
        let pieces = time::split_series(&self.plan, self.day, None, self.scope)?;
        let deleted = pieces.is_empty();
        let mut change = Change::plan(
            &data.items[self.i],
            &self.plan,
            if deleted {
                self.plan.revision
            } else {
                ctx.seq + 1
            },
        );
        change.removed = deleted;
        change.series(&self.plan, (!deleted).then_some(ctx.seq + 1));
        change.day = Some(self.day);
        change.item_revision = Some(ctx.seq + 1);
        data.items[self.i].plans.splice(self.j..=self.j, pieces);
        Ok(change)
    }
}

/// Prepare one replacement without publishing it. A group waits for all
/// placements and deadline decisions before installing any of its rows.
pub(super) fn replacement(
    original: &Item,
    index: usize,
    splits: Vec<Plan>,
    day: NaiveDate,
    ctx: &Context,
) -> Result<(Item, Change)> {
    let old = &original.plans[index];
    let next = splits.last().expect("nonempty replacement");
    let differs = next != old;
    let mut change = Change::plan(original, next, changed(old.revision, differs, ctx));
    change.item_revision = Some(changed(original.revision, differs, ctx));
    let retained = splits.iter().find(|part| part.id == old.id);
    change.series(
        old,
        retained.map(|part| changed(old.revision, part != old, ctx)),
    );
    change.day = Some(day);
    let mut item = original.clone();
    item.plans.splice(index..=index, splits);
    time::validate_item(&item)?;
    Ok((item, change))
}

pub(super) fn move_day_entry(a: MoveDay, data: &mut Data, ctx: &Context) -> Result<Change> {
    RuleEdit::authorize(a.rule.as_ref(), ctx)?;
    let t = Target::day_entry(
        data,
        a.id,
        a.expected_revision,
        a.occurrence,
        a.scope,
        a.exception_id,
    )?;
    let mut p = t.current();
    if p.finished && p.day != a.day {
        return Err(Error::invalid("Reopen this occurrence before moving it."));
    }
    RuleEdit::apply(a.rule, &mut p, t.scope)?;
    if p.day != a.day {
        p.day = a.day;
        p.order = day_order(data, a.day, false)?;
    }
    t.move_to(data, ctx, p, a.confirm_past_due)
}

pub(super) fn remove_from_day_list(
    a: RemovePlan,
    data: &mut Data,
    ctx: &Context,
) -> Result<Change> {
    Target::day_entry(data, a.id, a.expected_revision, a.occurrence, a.scope, None)?
        .remove(data, ctx)
}

pub(super) fn schedule_day_entry(a: ConvertDay, data: &mut Data, ctx: &Context) -> Result<Change> {
    ctx.require("remove_from_day_list")?;
    ctx.require("schedule_session")?;
    RuleEdit::authorize(a.rule.as_ref(), ctx)?;
    let t = Target::day_entry(
        data,
        a.id,
        a.expected_revision,
        a.occurrence,
        a.scope,
        a.exception_id,
    )?;
    let mut p = t.current();
    if p.finished {
        return Err(Error::invalid(
            "Reopen this occurrence before converting it.",
        ));
    }
    RuleEdit::apply(a.rule, &mut p, t.scope)?;
    p.day = a.day.unwrap_or(p.day);
    p.start = Some(parse_clock(&a.start)?);
    p.minutes = session_minutes(a.minutes, &data.items[t.i], ctx);
    if !p.alert.is_empty() {
        p.carry = Some(std::mem::take(&mut p.alert));
    }
    t.move_to(data, ctx, p, a.confirm_past_due)
}

pub(super) fn move_session_to_day_list(
    a: ConvertSession,
    data: &mut Data,
    ctx: &Context,
) -> Result<Change> {
    ctx.require("unschedule_session")?;
    ctx.require("add_to_day_list")?;
    if a.clear_timed_alert {
        ctx.require("delete_reminder")?;
    }
    if a.reminder.is_some() {
        ctx.require("set_reminder")?;
    }
    let t = Target::get(
        data,
        a.id,
        a.expected_revision,
        a.occurrence,
        Some(Scope::Once),
        a.exception_id,
    )?;
    t.timed(data, false)?;
    let mut p = t.current();
    if p.finished {
        return Err(Error::invalid(
            "Reopen a finished session before conversion.",
        ));
    }
    if !p.alert.is_empty() && !a.clear_timed_alert {
        ctx.require("delete_reminder")?;
        return Err(Error::invalid(
            "Confirm removal of the timed alert with clear_timed_alert.",
        ));
    }
    p.start = None;
    p.day = a.day.unwrap_or(p.day);
    p.order = day_order(data, p.day, false)?;
    p.alert = if let Some(value) = a.reminder {
        parse_clock(&value)?;
        value
    } else {
        p.carry.clone().unwrap_or_default()
    };
    p.carry = None;
    t.move_to(data, ctx, p, a.confirm_past_due)
}

fn reschedule(a: Reschedule, data: &mut Data, ctx: &Context, event: bool) -> Result<Change> {
    RuleEdit::authorize(a.rule.as_ref(), ctx)?;
    let t = Target::get(
        data,
        a.id,
        a.expected_revision,
        a.occurrence,
        a.scope,
        a.exception_id,
    )?;
    t.timed(data, event)?;
    let mut p = t.current();
    p.day = a.day;
    if let Some(start) = a.start {
        p.start = Some(parse_clock(&start)?);
    }
    if let Some(minutes) = a.minutes {
        p.minutes = minutes;
    }
    RuleEdit::apply(a.rule, &mut p, t.scope)?;
    t.move_to(data, ctx, p, a.confirm_past_due)
}

impl RuleEdit {
    fn authorize(rule: Option<&Self>, ctx: &Context) -> Result<()> {
        match rule {
            Some(Self::Set { .. }) => ctx.require("set_recurrence"),
            Some(Self::Remove) => ctx.require("delete_recurrence"),
            None => Ok(()),
        }
    }

    fn apply(rule: Option<Self>, p: &mut Plan, scope: Scope) -> Result<()> {
        let Some(rule) = rule else { return Ok(()) };
        if scope == Scope::Once || p.finished {
            return Err(Error::invalid(
                "Change a repeat rule on an open block with scope future or all.",
            ));
        }
        match rule {
            RuleEdit::Set { repeat, until } => {
                p.repeat = Some(repeat.name());
                p.until = until;
            }
            RuleEdit::Remove => {
                if p.repeat.take().is_none() {
                    return Err(not_found());
                }
                p.until = None;
            }
        }
        Ok(())
    }
}

pub(super) fn reschedule_session(a: Reschedule, data: &mut Data, ctx: &Context) -> Result<Change> {
    reschedule(a, data, ctx, false)
}

pub(super) fn reschedule_event(a: Reschedule, data: &mut Data, ctx: &Context) -> Result<Change> {
    reschedule(a, data, ctx, true)
}

fn mark_finished(a: Finish, data: &mut Data, ctx: &Context, finished: bool) -> Result<Change> {
    let t = Target::get(
        data,
        a.id,
        a.expected_revision,
        a.occurrence,
        Some(Scope::Once),
        a.exception_id,
    )?;
    t.timed(data, false)?;
    let mut p = t.current();
    p.finished = finished;
    t.update(data, ctx, p)
}

fn check_day(a: Finish, data: &mut Data, ctx: &Context, finished: bool) -> Result<Change> {
    let t = Target::day_entry(
        data,
        a.id,
        a.expected_revision,
        a.occurrence,
        Some(Scope::Once),
        a.exception_id,
    )?;
    let mut p = t.current();
    if !p.routine() {
        return Err(Error::invalid(
            "Choose an occurrence of a repeating Day entry.",
        ));
    }
    p.finished = finished;
    t.update(data, ctx, p)
}

pub(super) fn finish_day_entry(a: Finish, data: &mut Data, ctx: &Context) -> Result<Change> {
    check_day(a, data, ctx, true)
}

pub(super) fn reopen_day_entry(a: Finish, data: &mut Data, ctx: &Context) -> Result<Change> {
    check_day(a, data, ctx, false)
}

pub(super) fn finish_session(a: Finish, data: &mut Data, ctx: &Context) -> Result<Change> {
    mark_finished(a, data, ctx, true)
}

pub(super) fn reopen_session(a: Finish, data: &mut Data, ctx: &Context) -> Result<Change> {
    mark_finished(a, data, ctx, false)
}

pub(super) fn unschedule_session(a: RemovePlan, data: &mut Data, ctx: &Context) -> Result<Change> {
    let t = Target::get(data, a.id, a.expected_revision, a.occurrence, a.scope, None)?;
    t.timed(data, false)?;
    t.remove(data, ctx)
}

pub(super) fn delete_event(a: DeleteEvent, data: &mut Data, ctx: &Context) -> Result<Change> {
    let i = item_index(data, a.id)?;
    let item = &data.items[i];
    if !item.event {
        return Err(not_found());
    }
    check_revision(item.revision, a.expected_revision)?;
    let original_series = (item.plans.len() == 1).then(|| item.plans[0].clone());
    if let Some(id) = a.plan_id {
        let p = item
            .plans
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(not_found)?;
        let t = Target::get(data, id, p.revision, a.occurrence, a.scope, None)?;
        let change = t.remove(data, ctx)?;
        if !data.items[i].plans.is_empty() {
            return Ok(change);
        }
    } else if a.occurrence.is_some()
        || a.scope.is_some_and(|s| s != Scope::All)
        || (a.scope.is_none() && (item.plans.len() != 1 || item.plans[0].repeat.is_some()))
    {
        return Err(Error::invalid(
            "Use scope all for the entire event, or supply plan_id, occurrence and scope.",
        ));
    }
    let mut change = Change::item(&data.items.remove(i), a.expected_revision).remove();
    if let Some(old) = original_series {
        change.series(&old, None);
    }
    Ok(change)
}

pub(super) fn set_recurrence(a: Recurrence, data: &mut Data, ctx: &Context) -> Result<Change> {
    let t = Target::get(
        data,
        a.id,
        a.expected_revision,
        a.occurrence,
        a.scope,
        a.exception_id,
    )?;
    let mut p = t.current();
    if t.scope == Scope::Once || p.finished {
        return Err(Error::invalid(
            "Choose an open plan and scope future or all.",
        ));
    }
    p.repeat = Some(a.repeat.name());
    p.until = a.until;
    t.move_to(data, ctx, p, a.confirm_past_due)
}

pub(super) fn delete_recurrence(
    a: ClearRecurrence,
    data: &mut Data,
    ctx: &Context,
) -> Result<Change> {
    if let Ok(i) = item_index(data, a.id) {
        if data.items[i].due_repeat.is_none() {
            return Err(not_found());
        }
        return tasks::edit(data, ctx, a.id, a.expected_revision, Some(false), |i| {
            i.due_repeat = None;
            Ok(())
        });
    }
    let (i, j) = plan_index(data, a.id)?;
    let p = &data.items[i].plans[j];
    if p.repeat.is_none() {
        return Err(not_found());
    }
    let date = time::next_occurrence(p, p.day).ok_or_else(not_found)?;
    let t = Target::get(
        data,
        a.id,
        a.expected_revision,
        Some(date),
        Some(Scope::All),
        None,
    )?;
    let mut keep = t.current();
    keep.repeat = None;
    t.update(data, ctx, keep)
}

pub(super) fn defer_plan(a: Defer, data: &mut Data, ctx: &Context) -> Result<Change> {
    use chrono::Datelike;
    let t = Target::get(
        data,
        a.id,
        a.expected_revision,
        a.occurrence,
        Some(Scope::Once),
        a.exception_id,
    )?;
    let mut p = t.current();
    let event = data.items[t.i].event;
    ctx.require(if p.start.is_none() {
        "move_day_entry"
    } else if event {
        "reschedule_event"
    } else {
        "reschedule_session"
    })?;
    if p.finished {
        return Err(Error::invalid(
            "Reopen the finished session before deferring it.",
        ));
    }
    let local = ctx.now.with_timezone(&data.zone());
    let minute = (local.hour() * 60 + local.minute()) as i32;
    let today = local.date_naive();
    match a.when {
        When::NextWeek => {
            let base = today.max(p.day);
            let days =
                7 + p.day.weekday().num_days_from_monday() - base.weekday().num_days_from_monday();
            p.day = base
                .checked_add_days(Days::new(u64::from(days)))
                .ok_or_else(|| Error::invalid("Date out of range."))?;
        }
        When::LaterToday => {
            p.day = today;
            if p.start.is_some() {
                ctx.require("list_sessions")?;
                ctx.require("list_events")?;
                let earliest = 540.max((minute / 15 + 1) * 15);
                let start = (earliest..=1020 - p.minutes)
                    .step_by(15)
                    .find(|n| {
                        time::overlaps(data, today, *n, p.minutes, Some((p.id, t.day))).is_empty()
                    })
                    .ok_or_else(|| {
                        Error::new(
                            "no_opening",
                            "No opening between 09:00 and 17:00 today. Choose another time.",
                        )
                    })?;
                p.start = Some(start);
            } else {
                ctx.require("set_reminder")?;
                if minute >= 1439 {
                    return Err(Error::new("no_opening", "No reminder time remains today."));
                }
                p.alert = hhmm((minute + 120).min(1439));
            }
        }
    }
    if p.start.is_none() && p.day != t.day {
        p.order = day_order(data, p.day, false)?;
    }
    t.move_to(data, ctx, p, a.confirm_past_due)
}
