//! Canonical planning types shared by browser change sets, HTTP, MCP and storage.
use chrono::{DateTime, NaiveDate, Utc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use uuid::Uuid;

pub use crate::time::{Completion, DueRepeat};

// Protocol 5 adds task estimates to stored items and queued edits.
pub(crate) const SYNC_PROTOCOL: i64 = 5;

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
record!(View {
    pub id:Uuid, pub revision:i64, pub name:String,
    // An empty inclusion set follows all current and future lists.
    pub lists:Vec<Uuid>, pub exclude_lists:Vec<Uuid>,
    pub tags_all:Vec<Uuid>, pub tags_any:Vec<Uuid>, pub tags_none:Vec<Uuid>,
    pub focus:bool,
    // Deadline choices widen each other. Everything else narrows the view.
    #[serde(default)]pub overdue:bool, pub due_within_days:Option<u32>,
    #[serde(default)]pub no_upcoming:bool, #[serde(default)]pub untagged:bool,
    #[serde(default)]pub recurring:bool,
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
    /// A single occurrence detached from an untimed series. It still has
    /// its own check mark and never becomes part of the missed backlog.
    #[serde(default,skip_serializing_if="std::ops::Not::not")]
    pub routine:bool,
    pub repeat:Option<String>,pub month_anchor:Option<u32>,pub until:Option<NaiveDate>,#[serde(default)]pub skip:Vec<NaiveDate>,
});
impl Plan {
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
