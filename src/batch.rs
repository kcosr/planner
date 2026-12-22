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
struct Guard {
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

pub fn run(data: &mut Data, ctx: &Context, args: Value) -> Result<String> {
    if ctx.grants.is_some() {
        return Err(crate::registry::forbidden());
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
    if let Some(shown) = req.alert
        && !time::alarm(data, &shown.id).is_some_and(|a| a.at == shown.at)
    {
        return Err(time::stale_alert());
    }
    let mut labels = vec![];
    for (idx, step) in req.steps.into_iter().enumerate() {
        let result = commands::run(&step.name, step.arguments, data, ctx);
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
