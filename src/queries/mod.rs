//! One read evaluator for HTTP, CLI and MCP. Grants are checked before name
//! resolution or filtering, and projected again when including related data.
mod availability;
mod conditions;
mod contracts;
pub(crate) mod display;
mod evaluate;
mod layouts;
mod records;
mod window;

use crate::{
    model::{Data, Error, Result},
    registry::{Context, Tool, input, output},
};
use chrono::{DateTime, NaiveDate, Utc};
use contracts::*;
use records::Catalog;
use serde_json::Value;
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use window::{Range, Window};

pub fn tools() -> Vec<Tool> {
    vec![
        Tool::read::<Browse, Page<Row>>(
            "list_lists",
            "Discover home lists in manual order. Use a list UUID or unique exact name in filters.",
        ),
        Tool::read::<Lookup, Row>(
            "get_list",
            "Read a list by ID or unique name. Use list_tasks with list to browse its tasks.",
        ),
        Tool::read::<Browse, Page<Row>>(
            "list_tags",
            "Discover cross-list labels, including tags not currently attached to a task.",
        ),
        Tool::read::<Lookup, Row>("get_tag", "Look up a tag by UUID or unique name."),
        Tool::read::<Browse, Page<Row>>(
            "list_views",
            "Discover built-in and saved views. Use list_lists to discover home lists.",
        ),
        Tool::read::<Lookup, Row>(
            "get_view",
            "Read sources, grouping, ordering and date rules for a built-in or saved view. Use get_list for a home list.",
        ),
        Tool::read::<Filter, Page<Row>>(
            "list_tasks",
            "Return one row per task with its estimate, checklist and all permitted schedules. Combine filters, e.g. view Work, tags_all [design], status open and placement none. Use url to check for an existing task before saving a link.",
        ),
        Tool::read::<Lookup, Row>(
            "get_task",
            "Read full task text, URL, estimate, checklist steps, deadline and every permitted placement with series rules, exceptions and reminder settings. A repeating task includes its latest 20 completions. Accepts a UUID or unique title.",
        ),
        Tool::read::<Filter, Page<Row>>(
            "list_completions",
            "Read the history of repeating tasks, one row per completion with the deadline it settled and the actual completion date. Dates filter by completion date. Oldest first unless descending. Sort by due for the deadline each entry settled. Use item_id for one task.",
        ),
        Tool::read::<Filter, Page<Row>>(
            "get_day_list",
            "Read untimed entries for a date (default today) or inclusive range in manual order. Repeating Day entries expand into individual dates, each with its own finished status.",
        ),
        Tool::read::<Lookup, Row>(
            "get_day_entry",
            "Read an untimed placement or series by UUID, or one date by occurrence_id. Identify its home task and check the schedule's routine and finished fields.",
        ),
        Tool::read::<Filter, Page<Row>>(
            "list_sessions",
            "Read work sessions independently of task completion. Without dates, returns series definitions. Supply a date or range to expand occurrences.",
        ),
        Tool::read::<Lookup, Row>(
            "get_session",
            "Read one session or series by placement UUID or one occurrence by occurrence_id.",
        ),
        Tool::read::<Filter, Page<Row>>(
            "list_events",
            "Read appointments and meetings. Without dates returns one row per event. With dates returns individual occurrences.",
        ),
        Tool::read::<Lookup, Row>(
            "get_event",
            "Read full event notes, URL, schedules, recurrence and permitted reminders by UUID or unique title.",
        ),
        Tool::read::<Filter, Page<Row>>(
            "list_reminders",
            "Read reminder triggers including paused schedules. The default window is today through the next 29 days. Date and clock filters apply to trigger times.",
        ),
        Tool::read::<Lookup, Row>(
            "get_reminder",
            "Read a scheduled alert by trigger ID from list_reminders.",
        ),
        Tool::read::<Filter, Page<Row>>(
            "get_calendar",
            "Read the untimed Day list, work sessions and appointments by date or range (default today). Requires the collection grants for the requested kinds.",
        ),
        Tool::read::<ViewQuery, Page<Row>>(
            "query_view",
            "Run a built-in or saved view with extra filters. Use list for a home list, or combine list and view to intersect them. Use agenda with a date for the Day tab (default today). Each matching session hides the same task's untimed entry on that date. Use has_time_slot to see only the timed or untimed side of Day. Use day_list for all untimed entries, overdue for late deadlines or missed for unfinished plans. Requires the corresponding collection grants.",
        ),
        Tool::read::<Filter, Page<Row>>(
            "search",
            "Search all granted collections for words or structured filters. Results group by kind. Completion history is included only when kinds asks for it. Supply kinds to select domains, and dates to expand repeating schedules.",
        ),
        Tool::read::<Availability, Page<Opening>>(
            "find_free_time",
            "Suggest the first fit in each free interval across all sessions and events. Requires list_sessions and list_events. Untimed entries reserve no time.",
        ),
    ]
}

pub(crate) fn fold(text: &str) -> String {
    text.case_fold().nfc().collect()
}

fn not_found() -> Error {
    Error::new(
        "not_found",
        "No matching record. Use search or a collection to discover IDs.",
    )
}

pub fn run(name: &str, args: Value, data: &Data, ctx: &Context) -> Result<Value> {
    ctx.require(name)?;

    macro_rules! collection {
        ($t:ty) => {{
            let f = input::<$t>(args.clone())?;
            let window = Window::parse(name, args, ctx, f.limit, f.cursor.as_deref())?;
            (Catalog::new(data, ctx, window.now), window, f)
        }};
    }
    match name {
        "list_lists" | "list_tags" | "list_views" => {
            let (cat, w, b) = collection!(Browse);
            output(&cat.browse(name, b, &w))
        }
        "get_list" | "get_tag" | "get_view" | "get_task" | "get_session" | "get_day_entry"
        | "get_event" | "get_reminder" => {
            let cat = Catalog::new(data, ctx, ctx.now);
            let mut detail = cat.detail(name, input(args)?)?;
            let excluded = cat.excluded();
            if !excluded.is_empty() {
                detail.excluded = Some(excluded);
            }
            output(&detail)
        }
        "find_free_time" => {
            let (cat, w, f) = collection!(Availability);
            output(&cat.openings(f, &w)?)
        }
        "list_tasks" | "list_completions" | "get_calendar" | "get_day_list" | "list_sessions"
        | "list_events" | "list_reminders" | "query_view" | "search" => {
            let query = if name == "query_view" {
                input::<ViewQuery>(args.clone())?
            } else {
                ViewQuery {
                    filter: input(args.clone())?,
                    has_time_slot: None,
                }
            };
            let f = &query.filter;
            let window = Window::parse(name, args, ctx, f.limit, f.cursor.as_deref())?;
            let cat = Catalog::new(data, ctx, window.now);
            output(&cat.query(name, query, &window)?)
        }
        _ => Err(Error::new("not_found", "Unknown read operation")),
    }
}
