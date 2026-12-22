//! Start a new task from an existing one. A copy is always open and never
//! inherits finished work, completion history, earlier plans, dismissed alerts
//! or identifiers.
use super::*;
use crate::model::Step;
use schedule::{Deadline, Decisions};
use std::collections::{BTreeSet, HashSet};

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
    /// A new UUID if the client needs to know the copy's ID before sending.
    new_id: Option<Uuid>,
    /// Title of the copy. Defaults to the source title.
    title: Option<String>,
    /// Home list of the copy. Defaults to the source list.
    list_id: Option<Uuid>,
    /// Copy the tags. Requires list_tags, and attach_tag if there are any.
    #[serde(default = "yes")]
    include_tags: bool,
    /// Also copy the deadline with its repeat, reminders and unfinished plans from today on. A repeating session continues from its next occurrence that no completion has dealt with. Requires list_sessions, get_day_list and list_reminders, and the write permission for each kind of plan present.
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
fn next_open(source: &Item, plan: &Plan, today: NaiveDate) -> Option<NaiveDate> {
    let mut from = today;
    loop {
        let day = time::next_occurrence(plan, from)?;
        from = time::next_unsettled(source, day)?;
        if from == day {
            return Some(day);
        }
    }
}

/// Dates after an open one that are settled all the same. Finishing early
/// settles a later deadline and leaves the dates before it open. Past an open
/// date only a deadline in the history can be settled, so this never expands
/// the series, which can be endless.
fn settled_after(source: &Item, day: NaiveDate) -> impl Iterator<Item = NaiveDate> + '_ {
    let deadlines: BTreeSet<_> = source.completions.iter().map(|c| c.due).collect();
    let mut open = day;
    deadlines.into_iter().filter(move |due| {
        // One lookup covers every deadline up to the next open date.
        if *due > open {
            open = time::next_unsettled(source, *due).unwrap_or(NaiveDate::MAX);
        }
        day < *due && *due < open
    })
}

// Name every field of Item, Plan and Step in the functions below, never `..`.
// A new field then needs a decision here on whether it belongs to a copy.
/// The new plan and the source plan it came from.
fn copy_plan(source: &Item, plan: &Plan, today: NaiveDate) -> Result<Option<(Uuid, Plan)>> {
    if plan.finished {
        return Ok(None);
    }
    let Some(day) = next_open(source, plan, today) else {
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
    // The copy has no history to settle these dates, so it must skip them.
    let settled: Vec<_> = settled_after(source, day)
        .filter(|due| time::occurs(&rest, *due))
        .collect();
    rest.skip.extend(settled);
    rest.skip.sort_unstable();
    let Plan {
        id: _,
        revision: _,
        day,
        start,
        minutes,
        order: _,
        finished: _,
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
        finished: false,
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
        keep_on_list,
        created_at: _,
    } = source.clone();
    let mut copy = Item {
        id,
        revision: 0,
        title: tasks::checked_title(a.title.clone().unwrap_or(title))?,
        list: a.list_id.unwrap_or(list),
        order: 0,
        tags: if a.include_tags { tags } else { Vec::new() },
        plans: Vec::new(),
        event: false,
        done: false,
        focus,
        due: None,
        due_alert: String::new(),
        due_repeat: None,
        completions: Vec::new(),
        notes,
        url,
        timing: String::new(),
        checklist: checklist.into_iter().map(copy_step).collect(),
        keep_on_list,
        created_at: None,
    };
    let mut sources = Vec::new();
    if a.include_schedule {
        copy.due = due;
        copy.due_alert = due_alert;
        copy.due_repeat = due_repeat;
        copy.timing = timing;
        for plan in &plans {
            if let Some((id, plan)) = copy_plan(source, plan, today)? {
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
            copy.due_repeat.is_some() || any(|p| p.repeat.is_some()),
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
        for grant in ["list_sessions", "get_day_list", "list_reminders"] {
            ctx.require(grant)?;
        }
    }
    let source = &data.items[item_index(data, a.id)?];
    if source.event {
        return Err(not_found());
    }
    check_revision(source.revision, a.expected_revision)?;
    let (copy, sources) = copy_task(&a, new_id(data, a.new_id)?, source, data.today(ctx.now))?;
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
    for plan in copy.plans.iter_mut().filter(|p| p.start.is_none()) {
        plan.order = schedule::day_order(data, plan.day, at_top)?;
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
    let mut ids = HashSet::new();
    for (id, revision) in std::iter::once((copy.id, copy.revision))
        .chain(copy.plans.iter().map(|p| (p.id, p.revision)))
        .chain(copy.checklist.iter().map(|s| (s.id, s.revision)))
    {
        new_id(data, Some(id))?;
        if revision != 0 || !ids.insert(id) {
            return Err(Error::invalid("A copied task needs new identifiers."));
        }
    }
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
