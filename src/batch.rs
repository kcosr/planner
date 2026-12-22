//! A browser form can change multiple parts of one plan. Run the same
//! operations as the CLI in order. Nothing commits until the last succeeds.
use crate::{
    commands,
    model::*,
    registry::{Context, input},
    time,
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    steps: Vec<Step>,
    #[serde(default)]
    guard: Vec<Guard>,
    alert: Option<Shown>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Guard {
    id: Uuid,
    revision: i64,
}
/// The alert that offered this change. A dismissal or snooze elsewhere leaves
/// the item's revision alone, so its guard cannot notice one.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Shown {
    id: String,
    at: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Step {
    name: String,
    arguments: Value,
}

pub(crate) fn check_guard(data: &Data, guard: &[Guard]) -> Result<()> {
    let current = |g: &Guard| {
        data.items
            .iter()
            .any(|i| i.id == g.id && i.revision == g.revision)
    };
    if guard.iter().all(current) {
        return Ok(());
    }
    Err(Error::new(
        "conflict",
        "This item changed. Reopen it to see the new version.",
    ))
}

pub fn run(data: &mut Data, ctx: &Context, args: Value) -> Result<String> {
    if ctx.grants.is_some() {
        return Err(crate::registry::forbidden());
    }
    let req: Request = input(args)?;
    check_guard(data, &req.guard)?;
    if let Some(shown) = req.alert
        && !time::alarm(data, &shown.id).is_some_and(|a| a.at == shown.at)
    {
        return Err(time::stale_alert());
    }
    let mut labels = vec![];
    for (idx, step) in req.steps.into_iter().enumerate() {
        let mut label = step.name;
        let result = match label.as_str() {
            // One batch is already atomic. Single-task steps keep the merge,
            // review and Undo of each task separate on a phone.
            "create_tasks" | "update_tasks" => {
                return Err(Error::invalid("List each task as its own step."));
            }
            "insert_copy" => {
                label = "duplicate_task".into();
                commands::insert_copy(step.arguments, data, ctx)
            }
            name => commands::run(name, step.arguments, data, ctx).map(drop),
        };
        if let Err(mut e) = result {
            if e.code == "deadline_warning" {
                let details = e.details.get_or_insert(json!({}));
                details["step"] = json!(idx);
            }
            return Err(e);
        }
        if !labels.contains(&label) {
            labels.push(label)
        }
    }
    Ok(labels.join(", "))
}
