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
    group: Option<Guard>,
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

/// Revision guards cover the fixed list, tag and star filters. Dates and
/// upcoming plans can stop matching even when neither record has changed.
fn check_group(data: &Data, ctx: &Context, group: &Guard, guard: &[Guard]) -> Result<()> {
    let stale = || Error::new("conflict", "The view changed. Review the tasks again.");
    let view = data
        .views
        .iter()
        .find(|v| v.id == group.id && v.revision == group.revision)
        .ok_or_else(stale)?;
    if !view.has_deadline() && !view.no_upcoming {
        return Ok(());
    }
    let today = data.today(ctx.now);
    for g in guard {
        let item = data.items.iter().find(|i| i.id == g.id).ok_or_else(stale)?;
        if item.event
            || item.done
            || view.has_deadline() && !time::deadline_matches(view, item, today)
        {
            return Err(stale());
        }
        if view.no_upcoming {
            let history = (!item.completions.is_empty()).then(|| time::Settled::new(item));
            if item
                .plans
                .iter()
                .any(|p| time::next_open(data, item, p, ctx.now, history.as_ref()).is_some())
            {
                return Err(stale());
            }
        }
    }
    Ok(())
}

pub fn run(data: &mut Data, ctx: &Context, args: Value) -> Result<String> {
    if ctx.grants.is_some() {
        return Err(crate::registry::forbidden());
    }
    let req: Request = input(args)?;
    check_guard(data, &req.guard)?;
    if let Some(group) = req.group {
        check_group(data, ctx, &group, &req.guard)?;
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{DateTime, Duration, Utc};

    #[test]
    fn group_uses_current_clock_even_when_revisions_are_unchanged() {
        let mut ctx = Context {
            now: DateTime::<Utc>::UNIX_EPOCH,
            seq: 0,
            epoch: Uuid::nil(),
            grants: None,
        };
        let day = ctx.now.date_naive();
        let mut data = Data {
            items: vec![Item {
                due: Some(day),
                ..Item::default()
            }],
            views: vec![View {
                due_within_days: Some(0),
                ..View::default()
            }],
            ..Data::default()
        };
        let g = json!({"id": Uuid::nil(), "revision": 0});
        let args = json!({"guard":[g], "group":g, "steps":[]});
        run(&mut data, &ctx, args.clone()).unwrap();
        ctx.now += Duration::days(1);
        assert_eq!(
            run(&mut data, &ctx, args.clone()).unwrap_err().code,
            "conflict"
        );

        data.views[0].due_within_days = None;
        data.views[0].no_upcoming = true;
        data.items[0].plans.push(Plan {
            day,
            ..Plan::default()
        });
        run(&mut data, &ctx, args.clone()).unwrap();
        ctx.now -= Duration::days(1);
        assert_eq!(run(&mut data, &ctx, args).unwrap_err().code, "conflict");
    }
}
