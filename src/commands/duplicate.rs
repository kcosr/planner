//! Start a new task from an existing one. A copy is always open and never
//! inherits finished work, completion history, earlier plans, dismissed alerts
//! or identifiers.
use super::*;
use crate::model::Step;
use schedule::{Deadline, Decisions};
use std::collections::{BTreeSet, HashMap};
use std::ops::Bound::{Excluded, Unbounded};

fn yes() -> bool {
    true
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Duplicate {
    /// Task to copy.
    id: Uuid,
    /// Current revision of the source task. The source does not change.
    expected_revision: i64,
    /// Calendar date in Planner's zone when the copy was reviewed. Refuse a stale preview if today has changed.
    expected_day: Option<NaiveDate>,
    /// A new UUID if the client needs to know the copy's ID before sending.
    new_id: Option<Uuid>,
    /// Title of the copy. Defaults to the source title.
    title: Option<String>,
    /// Home list of the copy. Defaults to the source list.
    list_id: Option<Uuid>,
    /// Copy the tags. Requires list_tags, and attach_tag if there are any.
    #[serde(default = "yes")]
    include_tags: bool,
    /// Also copy the deadline with its repeat, reminders and unfinished plans from today on. A repeating plan continues from its next occurrence that no completion has dealt with. Requires list_sessions, get_day_list, list_reminders and list_completions, and the write permission for each kind of plan present.
    #[serde(default)]
    include_schedule: bool,
    /// Insert the copy first in its list and on any copied Day lists.
    #[serde(default)]
    at_top: bool,
    /// Echo the supplied list only after deciding to plan beyond the deadline.
    #[serde(default)]
    confirm_past_due: Vec<Deadline>,
}

/// The first date from today on that is still ahead. Completing a repeating
/// task settles its dates up to then, and a copy starts without that history.
fn next_open(history: &time::Settled, plan: &Plan, today: NaiveDate) -> Option<NaiveDate> {
    let mut from = today;
    loop {
        let day = time::next_occurrence(plan, from)?;
        from = history.next_unsettled(day)?;
        if from == day {
            return Some(day);
        }
    }
}

// Name every field of Item, Plan and Step in the functions below, never `..`.
// A new field then needs a decision here on whether it belongs to a copy.
/// The new plan and the source plan it came from.
fn copy_plan(
    history: &time::Settled,
    deadlines: &BTreeSet<NaiveDate>,
    plan: &Plan,
    today: NaiveDate,
) -> Result<Option<(Uuid, Plan)>> {
    if plan.finished {
        return Ok(None);
    }
    let Some(day) = next_open(history, plan, today) else {
        return Ok(None);
    };
    let mut rest = if day == plan.day {
        plan.clone()
    } else {
        let next = Plan {
            day,
            ..plan.clone()
        };
        time::split_series(plan, day, Some(next), Scope::Future)?
            .pop()
            .ok_or_else(not_found)?
    };
    // After the first open date only individual deadlines can already be
    // settled. The new task has no history, so skip them on its series.
    if rest.repeat.is_some() {
        let settled: Vec<_> = deadlines
            .range((Excluded(day), Unbounded))
            .copied()
            .filter(|due| time::occurs(&rest, *due))
            .collect();
        rest.skip.extend(settled);
        rest.skip.sort_unstable();
    }
    let Plan {
        id: _,
        revision: _,
        day,
        start,
        minutes,
        order: _,
        day_orders: _,
        finished: _,
        routine,
        alert,
        carry,
        repeat,
        month_anchor,
        until,
        skip,
    } = rest;
    let copy = Plan {
        id: Uuid::new_v4(),
        revision: 0,
        day,
        start,
        minutes,
        order: 0,
        day_orders: Default::default(),
        finished: false,
        routine,
        alert,
        carry,
        repeat,
        month_anchor,
        until,
        skip,
    };
    Ok(Some((plan.id, copy)))
}

fn copy_step(step: Step) -> Step {
    let Step {
        id: _,
        revision: _,
        title,
        done: _,
        order,
    } = step;
    Step {
        id: Uuid::new_v4(),
        revision: 0,
        title,
        done: false,
        order,
    }
}

fn copy_task(
    a: &Duplicate,
    id: Uuid,
    source: &Item,
    today: NaiveDate,
) -> Result<(Item, Vec<Uuid>)> {
    let Item {
        id: _,
        revision: _,
        title,
        list,
        order: _,
        tags,
        plans,
        event: _,
        done: _,
        focus,
        due,
        due_alert,
        due_repeat,
        completions: _,
        notes,
        url,
        timing,
        checklist,
        estimate_minutes,
        keep_on_list,
        created_at: _,
    } = source;
    let mut copy = Item {
        id,
        revision: 0,
        title: tasks::checked_title(a.title.as_ref().unwrap_or(title).clone())?,
        list: a.list_id.unwrap_or(*list),
        order: 0,
        tags: if a.include_tags {
            tags.clone()
        } else {
            Vec::new()
        },
        plans: Vec::new(),
        event: false,
        done: false,
        focus: *focus,
        due: None,
        due_alert: String::new(),
        due_repeat: None,
        completions: Vec::new(),
        notes: notes.clone(),
        url: url.clone(),
        timing: String::new(),
        checklist: checklist.iter().cloned().map(copy_step).collect(),
        estimate_minutes: *estimate_minutes,
        keep_on_list: *keep_on_list,
        created_at: None,
    };
    let mut sources = Vec::new();
    if a.include_schedule {
        copy.due = *due;
        copy.due_alert.clone_from(due_alert);
        copy.due_repeat = *due_repeat;
        copy.timing.clone_from(timing);
        let history = time::Settled::new(source);
        let deadlines = history.deadlines().collect();
        for plan in plans {
            if let Some((id, plan)) = copy_plan(&history, &deadlines, plan, today)? {
                sources.push(id);
                copy.plans.push(plan);
            }
        }
    }
    Ok((copy, sources))
}

/// Every effect needs the permission that would create it on its own.
fn authorize(copy: &Item, ctx: &Context) -> Result<()> {
    let any = |test: fn(&Plan) -> bool| copy.plans.iter().any(test);
    for (grant, needed) in [
        ("attach_tag", !copy.tags.is_empty()),
        ("create_step", !copy.checklist.is_empty()),
        ("set_starred", copy.focus),
        ("set_keep_on_list", copy.keep_on_list),
        ("set_due_date", copy.due.is_some()),
        (
            "set_recurrence",
            copy.due_repeat.is_some() || any(|p| p.repeat.is_some() || p.routine),
        ),
        ("add_to_day_list", any(|p| p.start.is_none())),
        ("schedule_session", any(|p| p.start.is_some())),
        (
            "set_reminder",
            !copy.due_alert.is_empty()
                || !copy.timing.is_empty()
                || any(|p| !p.alert.is_empty() || p.carry.as_ref().is_some_and(|c| !c.is_empty())),
        ),
    ] {
        if needed {
            ctx.require(grant)?;
        }
    }
    Ok(())
}

pub(super) fn duplicate_task(a: Duplicate, data: &mut Data, ctx: &Context) -> Result<Change> {
    ctx.require("get_task")?;
    ctx.require("create_task")?;
    // The request alone decides which reads are needed. A missing permission
    // then never reveals whether the source has tags or plans.
    if a.include_tags {
        ctx.require("list_tags")?;
    }
    if a.include_schedule {
        for grant in [
            "list_sessions",
            "get_day_list",
            "list_reminders",
            "list_completions",
        ] {
            ctx.require(grant)?;
        }
    }
    let source = &data.items[item_index(data, a.id)?];
    if source.event {
        return Err(not_found());
    }
    check_revision(source.revision, a.expected_revision)?;
    let today = data.today(ctx.now);
    if a.expected_day.is_some_and(|day| day != today) {
        return Err(Error::new(
            "conflict",
            "The calendar date changed. Review the schedule before duplicating.",
        ));
    }
    let (copy, sources) = copy_task(&a, new_id(data, a.new_id)?, source, today)?;
    authorize(&copy, ctx)?;
    let mut decisions = Decisions::new(a.confirm_past_due);
    for (plan, source) in copy.plans.iter().zip(sources) {
        decisions.plan(
            |decision| decision.source_plan_id = Some(source),
            |ack| schedule::deadline(&copy, plan, ack, ctx),
        )?;
    }
    decisions.finish()?;
    insert(copy, a.at_top, data, ctx)
}

fn insert(mut copy: Item, at_top: bool, data: &mut Data, ctx: &Context) -> Result<Change> {
    catalog::check_source(data, copy.list, &copy.tags)?;
    copy.order = catalog::insertion_order(
        data.items
            .iter()
            .filter(|i| i.list == copy.list)
            .map(|i| i.order),
        at_top,
    )?;
    // A copy can include many dates. Find all their insertion points in
    // one pass over the calendar.
    let mut edges: HashMap<_, Option<i64>> = copy
        .plans
        .iter()
        .filter(|p| p.start.is_none())
        .map(|p| (p.day, None))
        .collect();
    if !edges.is_empty() {
        for p in data
            .items
            .iter()
            .flat_map(|i| &i.plans)
            .filter(|p| p.start.is_none())
        {
            let update = |edge: &mut Option<i64>, order| {
                let old = edge.unwrap_or(order);
                *edge = Some(if at_top {
                    old.min(order)
                } else {
                    old.max(order)
                });
            };
            if p.repeat.is_some() {
                for (day, edge) in &mut edges {
                    if time::occurs(p, *day) {
                        update(edge, p.order_on(*day));
                    }
                }
            } else if let Some(edge) = edges.get_mut(&p.day) {
                update(edge, p.order);
            }
        }
        for plan in copy.plans.iter_mut().filter(|p| p.start.is_none()) {
            plan.order = catalog::insertion_order(edges[&plan.day].into_iter(), at_top)?;
        }
    }
    // A copy is captured when it is made, not when its source was.
    copy.created_at = tasks::capture_time(copy.created_at.map(Some), ctx);
    time::validate_item(&copy)?;
    let mut change = Change::item(&copy, ctx.seq + 1);
    // A copied session starts at the same time as its source.
    for plan in &copy.plans {
        if let Some(start) = plan.start {
            change = change.advisory(data, ctx, plan.day, start, plan.minutes);
        }
    }
    data.items.push(copy);
    Ok(change)
}

/// A phone stores the copy it showed, so syncing it later cannot pick up edits
/// made to the source since. This is an owner step, not a published operation.
/// Its arguments are the new record itself, with list_id like other commands.
pub(crate) fn insert_copy(mut args: Value, data: &mut Data, ctx: &Context) -> Result<()> {
    let fields = args
        .as_object_mut()
        .ok_or_else(|| Error::invalid("Expected a copied task."))?;
    let at_top = input(fields.remove("at_top").unwrap_or_default())?;
    let list = fields.remove("list_id").unwrap_or_default();
    fields.insert("list".into(), list);
    let copy: Item = input(args)?;
    if copy.revision != 0
        || copy.plans.iter().any(|p| p.revision != 0)
        || copy.checklist.iter().any(|s| s.revision != 0)
    {
        return Err(Error::invalid("A copied task needs new identifiers."));
    }
    check_new_ids(
        data,
        std::iter::once(copy.id)
            .chain(copy.plans.iter().map(|p| p.id))
            .chain(copy.checklist.iter().map(|s| s.id)),
    )?;
    if copy.event
        || copy.done
        || !copy.completions.is_empty()
        || copy.plans.iter().any(|p| p.finished)
        || copy.checklist.iter().any(|s| s.done)
    {
        return Err(Error::invalid(
            "A copied task starts without finished work.",
        ));
    }
    tasks::checked_title(copy.title.clone())?;
    insert(copy, at_top, data, ctx)?;
    Ok(())
}
