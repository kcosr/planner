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
    group: Option<Group>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Guard {
    id: Uuid,
    revision: i64,
}
/// A matching list or tag can be renamed without changing any task or
/// saved view revision. A custom filter has no stored revision, so the
/// client supplies its clock-dependent conditions directly.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    view: Option<Guard>,
    conditions: Option<Conditions>,
    labels: Vec<Guard>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Conditions {
    overdue: bool,
    due_within_days: Option<u32>,
    no_upcoming: bool,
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
fn check_group(data: &Data, ctx: &Context, group: &Group, guard: &[Guard]) -> Result<()> {
    let stale = || Error::new("conflict", "The view changed. Review the tasks again.");
    if !group.labels.is_empty() {
        let mut missing: std::collections::HashSet<_> =
            group.labels.iter().map(|g| (g.id, g.revision)).collect();
        for current in data
            .lists
            .iter()
            .map(|l| (l.id, l.revision))
            .chain(data.tags.iter().map(|t| (t.id, t.revision)))
        {
            missing.remove(&current);
        }
        if !missing.is_empty() {
            return Err(stale());
        }
    }
    let custom;
    let view = match (&group.view, &group.conditions) {
        (Some(saved), None) => data
            .views
            .iter()
            .find(|v| v.id == saved.id && v.revision == saved.revision)
            .ok_or_else(stale)?,
        (None, Some(filter)) => {
            if filter
                .due_within_days
                .is_some_and(|n| n > View::MAX_DUE_WITHIN)
            {
                return Err(Error::invalid(
                    "Choose 0 to 366 days for upcoming deadlines.",
                ));
            }
            custom = View {
                overdue: filter.overdue,
                due_within_days: filter.due_within_days,
                no_upcoming: filter.no_upcoming,
                ..View::default()
            };
            &custom
        }
        (None, None) => return Ok(()),
        (Some(_), Some(_)) => {
            return Err(Error::invalid("Choose a saved view or a custom filter."));
        }
    };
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

/// An owner batch records the calendar chosen in the editor. A queued move
/// can leave the yearly day implicit, keeping the prior day clipped to the
/// end of the new month. Resolve it against the task at this step, before
/// a completion in the same save advances the deadline. The original
/// request and its operation identity stay unchanged.
pub(crate) fn canonical_yearly(name: &str, args: &mut Value, data: &Data) {
    if !matches!(name, "create_task" | "set_due_date") {
        return;
    }
    let Some(due) = args["due"].as_str().and_then(|v| v.parse().ok()) else {
        return;
    };
    let rule = if name == "set_due_date" && args["due_repeat"].is_null() {
        args["id"]
            .as_str()
            .and_then(|s| s.parse::<Uuid>().ok())
            .and_then(|id| data.items.iter().find(|i| i.id == id))
            .and_then(|i| i.due_repeat)
    } else if args["due_repeat"]["every"] == "yearly" {
        serde_json::from_value(args["due_repeat"].clone()).ok()
    } else {
        None
    };
    if let Some(rule) = rule
        && let canonical = rule.canonical(due)
        && rule != canonical
    {
        args["due_repeat"] = json!(canonical);
    }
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
        && !time::displayed_alarm(data, &shown.id, shown.at, ctx.now)
            .is_some_and(|(a, _)| a.at == shown.at)
    {
        return Err(time::stale_alert());
    }
    let mut labels = vec![];
    for (idx, mut step) in req.steps.into_iter().enumerate() {
        let mut label = step.name;
        canonical_yearly(&label, &mut step.arguments, data);
        let result = match label.as_str() {
            // One batch is already atomic. Single-task steps keep the merge,
            // review and Undo of each task separate on a phone.
            "create_tasks" | "update_tasks" | "move_day_entries" => {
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
    fn group_checks_only_the_names_used_in_the_filter_before_writing() {
        let ctx = Context {
            now: DateTime::<Utc>::UNIX_EPOCH,
            seq: 10,
            epoch: Uuid::nil(),
            grants: None,
        };
        let (task, list, tag, other, view) = (
            Uuid::from_u128(1),
            Uuid::from_u128(2),
            Uuid::from_u128(3),
            Uuid::from_u128(4),
            Uuid::from_u128(5),
        );
        let mut data = Data {
            lists: vec![List {
                id: list,
                name: "Work".into(),
                revision: 2,
                ..Default::default()
            }],
            tags: vec![
                Tag {
                    id: tag,
                    name: "urgent".into(),
                    revision: 3,
                },
                Tag {
                    id: other,
                    name: "other".into(),
                    revision: 4,
                },
            ],
            views: vec![View {
                id: view,
                revision: 5,
                ..Default::default()
            }],
            items: vec![Item {
                id: task,
                list,
                tags: vec![tag, other],
                revision: 1,
                ..Default::default()
            }],
            ..Data::default()
        };
        let args = json!({
            "guard":[{"id":task,"revision":1}],
            "group":{"view":{"id":view,"revision":5},"labels":[{"id":list,"revision":2},{"id":tag,"revision":3}]},
            "steps":[{"name":"complete_task","arguments":{"id":task,"expected_revision":1}}]
        });
        for source in [list, tag, view] {
            let mut changed = data.clone();
            if source == list {
                changed.lists[0].revision += 1;
            } else if source == tag {
                changed.tags[0].revision += 1;
            } else {
                changed.views[0].revision += 1;
            }
            assert_eq!(
                run(&mut changed, &ctx, args.clone()).unwrap_err().code,
                "conflict"
            );
            assert!(!changed.items[0].done);
        }
        data.tags[1].revision += 1;
        run(&mut data, &ctx, args).unwrap();
        assert!(data.items[0].done);
    }

    #[test]
    fn group_uses_current_clock_even_when_revisions_are_unchanged() {
        let today = Context {
            now: DateTime::<Utc>::UNIX_EPOCH,
            seq: 0,
            epoch: Uuid::nil(),
            grants: None,
        };
        let tomorrow = Context {
            now: today.now + Duration::days(1),
            ..today.clone()
        };
        let day = today.now.date_naive();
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
        let saved = json!({"guard":[g], "group":{"view":g,"labels":[]}, "steps":[]});
        let custom = |overdue: bool, due_within_days: Option<u32>, no_upcoming: bool| {
            json!({
                "guard":[g], "steps":[],
                "group":{"labels":[], "conditions":{
                    "overdue":overdue, "due_within_days":due_within_days, "no_upcoming":no_upcoming
                }}
            })
        };
        for request in [saved.clone(), custom(false, Some(0), false)] {
            run(&mut data, &today, request.clone()).unwrap();
            assert_eq!(
                run(&mut data, &tomorrow, request).unwrap_err().code,
                "conflict"
            );
        }
        run(&mut data, &tomorrow, custom(true, Some(0), false)).unwrap();

        data.views[0].due_within_days = None;
        data.views[0].no_upcoming = true;
        data.items[0].plans.push(Plan {
            day,
            ..Plan::default()
        });
        for request in [saved, custom(false, None, true)] {
            run(&mut data, &tomorrow, request.clone()).unwrap();
            assert_eq!(
                run(&mut data, &today, request).unwrap_err().code,
                "conflict"
            );
        }
    }
}
