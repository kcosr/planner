//! Public JSON contracts. Collection rows keep stable source IDs, with occurrence
//! IDs on schedules so callers can edit a series or one selected date.
use crate::model::EstimateFilter;
use crate::time::{Completion, DueRepeat};
use chrono::{DateTime, NaiveDate, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

macro_rules! choices {
    ($name:ident { $($case:ident),+ }) => {
        #[derive(Clone,Copy,Debug,PartialEq,Eq,PartialOrd,Ord,Serialize,Deserialize,JsonSchema)]
        #[serde(rename_all="snake_case")]
        pub(super) enum $name { $($case),+ }
    }
}

choices!(Kind {
    List,
    Tag,
    View,
    Task,
    DayEntry,
    Session,
    Event,
    Reminder,
    Completion
});
choices!(Layout {
    Tasks,
    Agenda,
    Calendar,
    DayList,
    Overdue,
    Missed
});
choices!(Sort {
    Manual,
    Title,
    Due,
    Starred,
    Created,
    Time,
    Kind
});
choices!(Placement {
    None,
    Day,
    Session,
    Both,
    Upcoming,
    NoUpcoming
});
choices!(Status { Open, Completed });
choices!(Screen {
    Lists,
    Day,
    Calendar,
    Task,
    Checklist
});
choices!(RowStatus {
    Open,
    Completed,
    All
});
choices!(CalendarMode { Day, Week });
choices!(Section {
    Overdue,
    Due,
    Missed
});
choices!(ChecklistState {
    None,
    Any,
    Incomplete,
    Complete
});
choices!(SessionStatus { Planned, Finished });
choices!(ViewSource { BuiltIn, Saved });
choices!(Group {
    HomeList,
    Day,
    UntimedOrTimed,
    Deadline
});
choices!(DateRule {
    Unfiltered,
    Today,
    HistoryThroughToday
});
choices!(OrderKey {
    ListOrder,
    TaskOrder,
    Day,
    UntimedFirst,
    OpenDayEntriesFirst,
    Start,
    PlanOrder,
    Due,
    Id
});

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Lookup {
    /// UUID or unique exact name. A session or Day list entry also accepts its occurrence ID. Use the trigger ID for a reminder.
    #[schemars(length(min = 1))]
    pub id: String,
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Browse {
    /// Match words in the name without regard to case.
    pub text: Option<String>,
    /// Page size from 1 to 500. Defaults to 50.
    #[schemars(range(min = 1, max = 500))]
    pub limit: Option<usize>,
    /// Repeat the same request with next_cursor to continue.
    pub cursor: Option<String>,
}

#[derive(Default, Deserialize, JsonSchema)]
// The flattened Filter already denies unknown fields, including those
// passed through to its own flattened estimate conditions.
#[schemars(deny_unknown_fields)]
pub(super) struct ViewQuery {
    /// Day agenda only. True returns timed sessions and appointments. False returns Day list tasks with no work session on the same date, even when a different date has one. Requires list_sessions to check for absent sessions. Omit for both. Defaults to today's agenda.
    pub has_time_slot: Option<bool>,
    #[serde(flatten)]
    pub filter: Filter,
}

#[derive(Default, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Filter {
    /// Saved or built-in view by UUID or exact name. Use list to filter by home list.
    pub view: Option<String>,
    /// A home list, by UUID or unique exact name. Intersects the view.
    pub list: Option<String>,
    /// Must contain every listed tag. Accepts IDs or exact names.
    #[serde(default)]
    pub tags_all: Vec<String>,
    /// Must contain at least one of these tags.
    #[serde(default)]
    pub tags_any: Vec<String>,
    /// Reject items with any of these tags.
    #[serde(default)]
    pub tags_none: Vec<String>,
    /// True for items without tags, false for items with at least one.
    pub untagged: Option<bool>,
    /// All words must occur in the title, notes, checklist, URL, labels or other visible fields.
    pub text: Option<String>,
    /// Same HTTP or HTTPS address as the item's link. Letter case in the host and a missing slash after it are ignored. The path, query and fragment must match exactly. Finds open and completed tasks unless status is set. Use text to search part of an address.
    pub url: Option<String>,
    /// Limit a mixed collection to these result kinds.
    #[serde(default)]
    pub kinds: Vec<Kind>,
    /// query_view only. Defaults to tasks, or agenda with a date or range.
    pub layout: Option<Layout>,
    /// Filter by source task or event ID.
    pub item_id: Option<Uuid>,
    /// Restrict matches to one Day list entry, series or session UUID.
    pub plan_id: Option<Uuid>,
    pub starred: Option<bool>,
    /// Whether a task is kept on its list, individually or through the whole list. Calendar's Unscheduled section shows open tasks with placement none and keep_on_list false.
    pub keep_on_list: Option<bool>,
    /// Task completion, including dates settled by a deadline completion. A checked routine completes its own Day entry. In the agenda layout, each finished session also counts as completed independently of other sessions.
    pub status: Option<Status>,
    /// Progress of the task's checklist, independent of its completion. None means no steps, any at least one. Incomplete has an unchecked step. Complete has steps, all checked.
    pub checklist: Option<ChecklistState>,
    #[serde(flatten)]
    pub estimate: EstimateFilter,
    /// Only tasks or sessions with a matching timed session on the selected dates.
    pub session_status: Option<SessionStatus>,
    /// Whether a task is incomplete with a deadline before today's local date.
    pub overdue: Option<bool>,
    /// Whether a session ended unfinished or a one-time Day entry is unfinished on a past date. Repeating Day entries never count as missed. Requires list_tasks.
    pub missed: Option<bool>,
    /// None means no placements. Upcoming includes in-progress work. Both requires timed and untimed placements in the selected range.
    pub placement: Option<Placement>,
    /// Restrict to tasks with or without a due date.
    pub has_due: Option<bool>,
    /// Inclusive first due date. A repeating deadline can match a future occurrence. One that repeats after completion only has its current date.
    pub due_from: Option<String>,
    /// Inclusive last due date. Independent of the schedule range.
    pub due_to: Option<String>,
    /// Restrict to recurring schedules, including repeating deadlines on tasks. On completion rows this tests the current parent task and requires list_tasks, list_sessions and get_day_list.
    pub recurring: Option<bool>,
    /// YYYY-MM-DD, today, yesterday, tomorrow, this_week, last_week or next_week (Monday start). Resolves in Planner's zone. Applies to the actual completion date in list_completions.
    pub date: Option<String>,
    /// Inclusive start date instead of date. Supply to as well. Up to 366 days per expansion.
    pub from: Option<String>,
    /// Inclusive end date.
    pub to: Option<String>,
    /// Start of daily interval (HH:MM, inclusive) to match overlapping blocks or reminder triggers.
    pub start: Option<String>,
    /// End of daily interval (HH:MM, exclusive, allows 24:00).
    pub end: Option<String>,
    /// Default is view order or kind grouping for search. Starred puts stars first. Created starts with the oldest. Changing the sort never changes the saved manual order.
    pub sort: Option<Sort>,
    /// Reverse the sort. Rows without a due or creation date always come last.
    #[serde(default)]
    pub descending: bool,
    /// Rows per page, 1 to 500. Defaults to 50.
    #[schemars(range(min = 1, max = 500))]
    pub limit: Option<usize>,
    /// Pass next_cursor with the same filters to continue the snapshot.
    pub cursor: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Availability {
    /// YYYY-MM-DD, today, tomorrow, yesterday, this_week, next_week or last_week. Default today.
    pub date: Option<String>,
    /// First date of an inclusive range of up to 366 days instead of date.
    pub from: Option<String>,
    pub to: Option<String>,
    /// Earliest local start, HH:MM. Defaults to 09:00.
    pub start: Option<String>,
    /// Latest local end, HH:MM. Defaults to 17:00. Allows 24:00.
    pub end: Option<String>,
    /// Required consecutive minutes, including blocks crossing a change of UTC offset.
    #[schemars(range(min = 1, max = 1440))]
    pub minutes: i32,
    /// Page size, 1 to 500. Defaults to 50.
    #[schemars(range(min = 1, max = 500))]
    pub limit: Option<usize>,
    pub cursor: Option<String>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct Page<T> {
    pub rows: Vec<T>,
    /// Null on the last page. A stale cursor requires a fresh query.
    pub next_cursor: Option<String>,
    pub zone: String,
    pub as_of: DateTime<Utc>,
    /// Inclusive occurrence range, null when returning source records.
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
    /// Domains excluded by this credential, independent of which records exist.
    pub excluded: Vec<Kind>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct Opening {
    pub day: NaiveDate,
    pub start: String,
    pub end: String,
    pub starts_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct Label {
    pub id: Uuid,
    pub name: String,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct ViewInfo {
    pub source: ViewSource,
    /// True includes lists created later. Null if the grant omits list metadata.
    pub all_lists: Option<bool>,
    /// Explicit sources in manual list order. Empty when all_lists is true.
    pub lists: Option<Vec<Label>>,
    /// Lists omitted from the dynamic all-lists scope. Null without list metadata.
    pub exclude_lists: Option<Vec<Label>>,
    /// Every tag is required. Each tag group is null without tag metadata.
    pub tags_all: Option<Vec<Label>>,
    /// At least one tag is required when this group is nonempty.
    pub tags_any: Option<Vec<Label>>,
    /// Any of these tags excludes the item.
    pub tags_none: Option<Vec<Label>>,
    /// Opening preference. Only on restricts agent queries to starred items.
    pub focus_on_open: crate::model::FocusOnOpen,
    /// Matches open tasks due before today. Either deadline condition is enough.
    pub overdue: bool,
    /// Matches tasks due from today through this many days ahead. Null does not look ahead.
    pub due_within_days: Option<u32>,
    /// Matches tasks without an unfinished plan today or later.
    pub no_upcoming: bool,
    /// Matches items without tags.
    pub untagged: bool,
    /// Matches items with a repeating placement or deadline.
    pub recurring: bool,
    /// True matches timed sessions and appointments, false matches tasks without a time slot. Null for either. Day and Calendar check each date separately. Missed uses the original booking. Lists count any unfinished slot, including past ones.
    pub has_time_slot: Option<bool>,
    #[serde(flatten)]
    pub estimate: EstimateFilter,
    pub unscheduled: bool,
    pub default_layout: Layout,
    pub default_dated_layout: Layout,
    pub today: NaiveDate,
    /// get_view includes the full rules. Use agenda with a date for the Day tab. The default is today.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layouts: Option<Vec<LayoutRule>>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct LayoutRule {
    pub layout: Layout,
    pub kinds: Vec<Kind>,
    pub grouping: Vec<Group>,
    /// Sort applied when the caller omits sort.
    pub sort: Sort,
    /// Tie breakers from first to last.
    pub order: Vec<OrderKey>,
    /// Date selection when the caller omits date, from and to.
    pub date_rule: DateRule,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct Timing {
    pub delivery_enabled: bool,
    /// Inheritance level, e.g. default, item, session, day_entry or due.
    pub source: String,
    /// Configured lead minutes, comma-separated. An empty value inherits. Day entries use a local clock. Deadlines use on or before.
    pub configured: String,
    /// Effective alert times in local minutes from midnight. Negative times fall on earlier dates.
    pub minutes: Vec<i32>,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct Schedule {
    pub plan_id: Uuid,
    pub plan_revision: i64,
    /// Local date of this occurrence, or initial date for a series definition.
    pub day: NaiveDate,
    pub occurrence_id: Option<String>,
    /// Original civil start of a repeating schedule, also available for each occurrence.
    pub series_start: Option<NaiveDate>,
    /// Scheduled wall time. Across a skipped local hour, starts_at gives the resolved instant.
    pub start: Option<String>,
    /// Actual local end after the elapsed minutes. Midnight is shown as 24:00.
    pub end: Option<String>,
    pub end_day: Option<NaiveDate>,
    pub starts_at: Option<DateTime<Utc>>,
    pub ends_at: Option<DateTime<Utc>>,
    pub minutes: Option<i32>,
    /// Manual sort key for this Day entry on the reported date. Equal keys sort by plan_id.
    pub order: i64,
    /// A repeating Day entry or one of its individually changed occurrences. Each date is checked independently.
    pub routine: bool,
    /// This timed work session or Day routine occurrence was finished independently of the task.
    pub finished: bool,
    /// Whether this unfinished placement was missed. Omitted on task placements without list_tasks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missed: Option<bool>,
    pub repeat: Option<String>,
    pub until: Option<NaiveDate>,
    pub skip: Vec<NaiveDate>,
    pub month_anchor: Option<u32>,
    pub timing: Option<Timing>,
    /// Preserved Day list clock after conversion into a timed session.
    pub carry: Option<String>,
}

/// One checklist step. Use its own ID and revision with the step commands.
#[derive(Serialize, JsonSchema)]
pub(super) struct ChecklistStep {
    pub id: Uuid,
    pub revision: i64,
    pub title: String,
    pub done: bool,
}

/// Checked steps out of all steps in the task's checklist.
#[derive(Serialize, JsonSchema)]
pub(super) struct Progress {
    pub completed: usize,
    pub total: usize,
}

#[derive(Serialize, JsonSchema)]
pub(super) struct Trigger {
    pub plan_id: Option<Uuid>,
    pub day: NaiveDate,
    pub kind: String,
    pub at: DateTime<Utc>,
    pub lead: Option<i32>,
    pub body: String,
    pub delivery_enabled: bool,
}

// Optional fields are omitted unless they apply to this kind of row and are
// authorized. History appears on tasks that have completed an occurrence. A
// detail response includes the entire original notes field, every checklist step
// in order and the most recent completions first.
macro_rules! row {
    ($($name:ident : $value:ty),+ $(,)?)=>{
        #[derive(Serialize,JsonSchema)]
        pub(super) struct Row {
            pub kind:Kind,
            /// Source UUID or generated alert ID. For a repeating placement use schedule.occurrence_id to distinguish occurrences.
            pub id:String,
            pub title:String,
            pub revision:i64,
            $(
                #[serde(skip_serializing_if="Option::is_none")]
                pub $name:Option<$value>,
            )+
        }
        impl Row {
            pub fn new(kind:Kind,id:impl ToString,title:impl Into<String>,revision:i64)->Self{
                Self{kind,id:id.to_string(),title:title.into(),revision,$($name:None),+}
            }
        }
    }
}
row!(
    order:i64, color:String, keep_on_list:bool, exclude_from_search:bool, created_at:DateTime<Utc>, view:ViewInfo, excluded:Vec<Kind>, zone:String,
    item_id:Uuid, item_revision:i64, list:Label, tags:Vec<Label>, notes:String, url:String,
    checklist:Vec<ChecklistStep>, checklist_progress:Progress, estimate_minutes:i32,
    starred:bool, done:bool, due:NaiveDate, due_repeat:DueRepeat, overdue:bool,
    last_completed:NaiveDate, completion_count:usize, completions:Vec<Completion>, completion:Completion,
    due_alert:Timing, timing:String, schedules:Vec<Schedule>, schedule:Schedule, reminder:Trigger,
);
