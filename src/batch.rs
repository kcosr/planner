//! A browser form can change multiple parts of one plan. Run the same
//! operations as the CLI in order. Nothing commits until the last succeeds.
use crate::{
    commands,
    model::*,
    registry::{Context, input},
    time::{self, Scope},
};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    steps: Vec<Step>,
    #[serde(default)]
    guard: Vec<Guard>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Guard {
    id: Uuid,
    revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    name: String,
    arguments: Value,
}

/// Simultaneous schedule, timing and reminder edit on one placement.
/// The server derives the old and new series. Clients never supply skip sets.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditPlacement {
    id: Uuid,
    expected_revision: i64,
    occurrence: NaiveDate,
    scope: Scope,
    exception_id: Option<Uuid>,
    changes: Option<Details>,
    confirm_past_due: Option<Value>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Details {
    day: NaiveDate,
    start: Option<i32>,
    minutes: i32,
    alert: String,
    carry: Option<String>,
    finished: bool,
    repeat: Option<String>,
    until: Option<NaiveDate>,
}
fn edit_placement(d: &mut Data, ctx: &Context, a: EditPlacement) -> Result<()> {
    let (item, idx) = d
        .items
        .iter_mut()
        .find_map(|i| i.plans.iter().position(|p| p.id == a.id).map(|j| (i, j)))
        .ok_or_else(|| Error::new("not_found", "This time no longer exists"))?;
    let root = &item.plans[idx];
    if root.revision != a.expected_revision {
        return Err(Error::new("conflict", "The scheduled time changed"));
    }
    let change = a.changes.map(|c| {
        let carry = if root.start.is_none() && c.start.is_some() && !root.alert.is_empty() {
            Some(root.alert.clone())
        } else {
            c.carry
        };
        Plan {
            day: c.day,
            start: c.start,
            minutes: c.minutes,
            alert: c.alert,
            carry,
            finished: c.finished,
            repeat: c.repeat,
            until: c.until,
            ..root.clone()
        }
    });
    if let Some(p) = &change {
        if p.finished && p.repeat.is_some() && a.scope != Scope::Once {
            return Err(Error::invalid("Finish only a single occurrence"));
        }
        if root.start.is_some()
            && p.start.is_none()
            && !root.alert.is_empty()
            && root.alert != "off"
            && p.alert.is_empty()
        {
            return Err(Error::invalid(
                "Choose a reminder time for this Day list entry or disable the original reminder first",
            ));
        }
    }
    let moved = change.as_ref().is_some_and(|p| {
        p.day != a.occurrence
            || p.start != root.start
            || p.repeat != root.repeat
            || p.until != root.until
    });
    let replace = change.is_some();
    let mut pieces = time::split_series(root, a.occurrence, change, a.scope)?;
    if replace && let Some(next) = pieces.last_mut() {
        if let Some(id) = a.exception_id
            && next.id != root.id
        {
            next.id = id;
        }
        if moved {
            commands::deadline(item, next, a.confirm_past_due, ctx)?;
        }
    }
    item.plans.splice(idx..=idx, pieces);
    time::validate_item(item)
}

pub fn run(data: &mut Data, ctx: &Context, args: Value) -> Result<String> {
    if ctx.grants.is_some() {
        return Err(crate::auth::forbidden());
    }
    let req: Request = input(args)?;
    for guard in req.guard {
        if !data
            .items
            .iter()
            .any(|i| i.id == guard.id && i.revision == guard.revision)
        {
            return Err(Error::new(
                "conflict",
                "This item changed. Reopen it to see the new version.",
            ));
        }
    }
    let mut labels = vec![];
    for (idx, step) in req.steps.into_iter().enumerate() {
        let result = if step.name == "edit_placement" {
            edit_placement(data, ctx, input(step.arguments)?)
        } else {
            commands::run(&step.name, step.arguments, data, ctx).map(|_| ())
        };
        if let Err(mut e) = result {
            if e.code == "deadline_warning" {
                let details = e.details.get_or_insert(json!({}));
                details["step"] = json!(idx);
            }
            return Err(e);
        }
        if !labels.contains(&step.name) {
            labels.push(step.name)
        }
    }
    Ok(labels.join(", "))
}
