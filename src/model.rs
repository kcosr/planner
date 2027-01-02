//! Canonical planning types shared by browser change sets, HTTP, MCP and storage.
use chrono::{DateTime, NaiveDate, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use uuid::Uuid;

pub use crate::time::{Completion, DueRepeat};

// Protocol 10 includes shared list exclusions for the global search dialog.
pub(crate) const SYNC_PROTOCOL: i64 = 10;

// A version mismatch uses the same settlement path as a format change.
// Either side can have an outstanding delivery from before the upgrade.
pub(crate) fn check_sync_protocol(server: i64, phone: i64) -> Result<()> {
    if server == phone {
        return Ok(());
    }
    let message = if server < phone {
        "Update Planner on the server before syncing."
    } else {
        "Update Planner on this phone before syncing."
    };
    Err(Error::new("wrong_format", message))
}

macro_rules! record{
    ($(#[$attr:meta])* $name:ident {$($body:tt)*})=>{
        #[derive(Clone,Debug,Serialize,Deserialize,PartialEq,Eq,JsonSchema,Default)]
        #[serde(deny_unknown_fields)]
        $(#[$attr])*
        pub struct $name { $($body)* }
    }
}
record!(List {
    pub id:Uuid, #[serde(default)]pub revision:i64, pub name:String, #[serde(default)]pub order:i64,
    /// An empty marker follows the current theme. A custom marker uses #RRGGBB.
    #[serde(default)]pub color:String,
    /// Leave every task here out of Calendar's Unscheduled section.
    #[serde(default)]pub keep_on_list:bool,
    /// Omit this list's contents by default in the global search dialog.
    #[serde(default)]pub exclude_from_search:bool,
});
impl List {
    pub(crate) fn validate_color(color: &str) -> Result<()> {
        if color.is_empty()
            || (color.len() == 7
                && color.starts_with('#')
                && color[1..].bytes().all(|b| b.is_ascii_hexdigit()))
        {
            Ok(())
        } else {
            Err(Error::invalid(
                "Use #RRGGBB for a list color or an empty string for automatic.",
            ))
        }
    }
}
record!(Tag {pub id:Uuid,#[serde(default)]pub revision:i64,pub name:String,});
// A task's estimated effort is independent of the time booked for a session.
// Use the same flat fields in read filters, display requests and saved views.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize, JsonSchema)]
pub struct EstimateFilter {
    /// Inclusive minimum task estimate in minutes. Use 1 for any estimate. Excludes blank estimates. Filtering reads requires list_tasks.
    #[serde(rename = "min_estimate_minutes")]
    #[schemars(range(min = 1, max = 1440))]
    pub min: Option<i32>,
    /// Inclusive maximum task estimate in minutes. Set both bounds equal for an exact match. Excludes blank estimates. Filtering reads requires list_tasks.
    #[serde(rename = "max_estimate_minutes")]
    #[schemars(range(min = 1, max = 1440))]
    pub max: Option<i32>,
    /// True matches only tasks with a blank estimate. Omit both minute bounds when true. False adds no restriction. Use min_estimate_minutes: 1 for any estimate. Excludes appointments. Filtering reads requires list_tasks.
    #[serde(default, rename = "no_estimate")]
    pub missing: bool,
}

impl EstimateFilter {
    pub fn active(self) -> bool {
        self.missing || self.min.is_some() || self.max.is_some()
    }

    pub fn validate(self) -> Result<()> {
        if self.missing && (self.min.is_some() || self.max.is_some()) {
            return Err(Error::invalid(
                "Omit the minute bounds when using no_estimate.",
            ));
        }
        let (min, max) = (self.min.unwrap_or(1), self.max.unwrap_or(1440));
        if min < 1 || max > 1440 || min > max {
            return Err(Error::invalid(
                "Use an estimate range from 1 to 1440 minutes, minimum first.",
            ));
        }
        Ok(())
    }

    pub fn matches(self, item: &Item) -> bool {
        if !self.active() {
            return true;
        }
        if item.event {
            return false;
        }
        match item.estimate_minutes {
            None => self.missing,
            Some(n) => {
                !self.missing
                    && self.min.is_none_or(|min| n >= min)
                    && self.max.is_none_or(|max| n <= max)
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum FocusOnOpen {
    #[default]
    Keep,
    On,
    Off,
}

record!(View {
    pub id:Uuid, pub revision:i64, pub name:String,
    // An empty inclusion set follows all current and future lists.
    pub lists:Vec<Uuid>, pub exclude_lists:Vec<Uuid>,
    pub tags_all:Vec<Uuid>, pub tags_any:Vec<Uuid>, pub tags_none:Vec<Uuid>,
    pub focus_on_open:FocusOnOpen,
    // Deadline choices widen each other. Everything else narrows the view.
    #[serde(default)]pub overdue:bool, pub due_within_days:Option<u32>,
    #[serde(default)]pub no_upcoming:bool, #[serde(default)]pub untagged:bool,
    #[serde(default)]pub recurring:bool,
    pub has_time_slot:Option<bool>,
    #[serde(flatten)]pub estimate:EstimateFilter,
});
impl View {
    /// A view can look at most a year ahead, counting today as day 0.
    pub const MAX_DUE_WITHIN: u32 = 366;
    pub fn has_deadline(&self) -> bool {
        self.overdue || self.due_within_days.is_some()
    }
    pub fn list_ids(&self) -> impl Iterator<Item = &Uuid> {
        self.lists.iter().chain(&self.exclude_lists)
    }
    pub fn tag_ids(&self) -> impl Iterator<Item = &Uuid> {
        self.tags_all
            .iter()
            .chain(&self.tags_any)
            .chain(&self.tags_none)
    }
}

pub fn matches_tags(tags: &[Uuid], all: &[Uuid], any: &[Uuid], none: &[Uuid]) -> bool {
    all.iter().all(|id| tags.contains(id))
        && (any.is_empty() || any.iter().any(|id| tags.contains(id)))
        && !none.iter().any(|id| tags.contains(id))
}
// Derive the field codec on Item itself so every read (SQLite, Undo,
// sync and the phone's working copies) can canonicalize the same rule.
record!(#[serde(remote = "Self")] Item {
    pub id:Uuid,#[serde(default)]pub revision:i64,pub title:String,pub list:Uuid,
    #[serde(default)]pub order:i64,#[serde(default)]pub tags:Vec<Uuid>,#[serde(default)]pub plans:Vec<Plan>,
    #[serde(default)]pub event:bool,#[serde(default)]pub done:bool,#[serde(default)]pub focus:bool,
    pub due:Option<NaiveDate>,#[serde(default)]pub due_alert:String,
    /// Repeat rule for the deadline. Sessions and appointments repeat separately.
    pub due_repeat:Option<DueRepeat>,
    /// Settled occurrences in the order they were completed. Kept if the rule is removed.
    #[serde(default)]pub completions:Vec<Completion>,
    #[serde(default)]pub notes:String,#[serde(default)]pub url:String,
    #[serde(default)]pub timing:String,#[serde(default)]pub checklist:Vec<Step>,
    /// Optional task effort in minutes. Booked sessions keep their own duration.
    #[serde(skip_serializing_if="Option::is_none")]pub estimate_minutes:Option<i32>,
    /// Leave this task out of Calendar's Unscheduled section.
    #[serde(default)]pub keep_on_list:bool,
    /// Null when the original capture time was never recorded.
    pub created_at:Option<DateTime<Utc>>,
});
impl Serialize for Item {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        Self::serialize(self, serializer)
    }
}

impl<'de> Deserialize<'de> for Item {
    fn deserialize<D: serde::Deserializer<'de>>(reader: D) -> std::result::Result<Self, D::Error> {
        let mut item = Self::deserialize(reader)?;
        if let (Some(rule), Some(due)) = (item.due_repeat, item.due) {
            item.due_repeat = Some(rule.canonical(due));
        }
        Ok(item)
    }
}

impl Item {
    // Changes to Day list positions stamp the plan and task, but do not
    // invalidate an alarm. A tie can also reorder the stored plans.
    pub(crate) fn same_schedule(&self, other: &Self) -> bool {
        if self.plans.len() != other.plans.len() {
            return false;
        }
        if self
            .plans
            .iter()
            .zip(&other.plans)
            .all(|(a, b)| a.id == b.id)
        {
            return self
                .plans
                .iter()
                .zip(&other.plans)
                .all(|(a, b)| a.same_schedule(b));
        }
        let by_id: BTreeMap<_, _> = other.plans.iter().map(|p| (p.id, p)).collect();
        self.plans
            .iter()
            .all(|p| by_id.get(&p.id).is_some_and(|q| p.same_schedule(q)))
    }

    /// A repeating deadline, Day entry, work session or appointment.
    pub fn recurring(&self) -> bool {
        self.due_repeat.is_some() || self.plans.iter().any(|p| p.repeat.is_some())
    }
}
// A step keeps its identity and revision when it is renamed or moved, so two
// devices can change different steps of one task independently.
record!(Step {
    pub id:Uuid,#[serde(default)]pub revision:i64,pub title:String,
    #[serde(default)]pub done:bool,#[serde(default)]pub order:i64,
});
record!(Plan {
    pub id:Uuid,#[serde(default)]pub revision:i64,pub day:NaiveDate,pub start:Option<i32>,pub minutes:i32,
    #[serde(default)]pub order:i64,#[serde(default)]pub finished:bool,#[serde(default)]pub alert:String,pub carry:Option<String>,
    /// Per-date ranks on a repeating Day entry. Other dates use the original order.
    #[serde(default,skip_serializing_if="BTreeMap::is_empty")]
    pub day_orders:BTreeMap<NaiveDate, i64>,
    /// A single occurrence detached from an untimed series. It still has
    /// its own check mark and never becomes part of the missed backlog.
    #[serde(default,skip_serializing_if="std::ops::Not::not")]
    pub routine:bool,
    pub repeat:Option<String>,pub month_anchor:Option<u32>,pub until:Option<NaiveDate>,#[serde(default)]pub skip:Vec<NaiveDate>,
});
impl Plan {
    pub(crate) fn same_schedule(&self, other: &Self) -> bool {
        // Decide explicitly whether a new field affects delivered reminders.
        let Self {
            revision: _,
            order: _,
            day_orders: _,
            id,
            day,
            start,
            minutes,
            finished,
            alert,
            carry,
            routine,
            repeat,
            month_anchor,
            until,
            skip,
        } = self;
        id == &other.id
            && day == &other.day
            && start == &other.start
            && minutes == &other.minutes
            && finished == &other.finished
            && alert == &other.alert
            && carry == &other.carry
            && routine == &other.routine
            && repeat == &other.repeat
            && month_anchor == &other.month_anchor
            && until == &other.until
            && skip == &other.skip
    }

    pub fn order_on(&self, day: NaiveDate) -> i64 {
        self.day_orders.get(&day).copied().unwrap_or(self.order)
    }

    pub fn set_order_on(&mut self, day: NaiveDate, order: i64) {
        if self.repeat.is_none() {
            self.order = order;
        } else if order == self.order {
            self.day_orders.remove(&day);
        } else {
            self.day_orders.insert(day, order);
        }
    }

    pub fn routine(&self) -> bool {
        self.start.is_none() && (self.repeat.is_some() || self.routine)
    }

    pub fn on_day_list(&self, day: NaiveDate) -> bool {
        self.start.is_none() && crate::time::occurs(self, day)
    }
}
record!(Data {
    pub lists:Vec<List>,pub tags:Vec<Tag>,pub views:Vec<View>,pub items:Vec<Item>,
    pub settings:BTreeMap<String, Value>,
});
impl Data {
    pub fn zone(&self) -> chrono_tz::Tz {
        self.settings
            .get("zone")
            .and_then(Value::as_str)
            .and_then(|s| s.parse().ok())
            .unwrap_or(chrono_tz::UTC)
    }
    pub fn today(&self, now: DateTime<Utc>) -> NaiveDate {
        now.with_timezone(&self.zone()).date_naive()
    }
    pub fn defaults(&self) -> &str {
        self.settings
            .get("defaults")
            .and_then(Value::as_str)
            .unwrap_or("0")
    }
    pub fn enabled(&self) -> bool {
        self.settings
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(true)
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct Error {
    pub code: String,
    pub message: String,
    pub details: Option<Value>,
    pub retryable: bool,
}
impl Error {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            details: None,
            retryable: false,
        }
    }
    pub fn details(mut self, value: Value) -> Self {
        self.details = Some(value);
        self
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_input", message)
    }
}
pub type Result<T> = std::result::Result<T, Error>;
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}
impl std::error::Error for Error {}

pub fn normalize(data: &mut Data) {
    data.lists.sort_by_key(|l| (l.order, l.id));
    data.views.sort_by_key(|v| v.id);
    data.tags.sort_by_key(|t| t.id);
    data.items.sort_by_key(|i| (i.list, i.order, i.id));
    for i in &mut data.items {
        i.plans.sort_by_key(|p| (p.day, p.start, p.order, p.id));
        i.checklist.sort_by_key(|s| (s.order, s.id));
    }
}
