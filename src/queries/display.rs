//! Resolve a display request just like a query. Send stable IDs to the
//! destination so a rename can't redirect a pending offer to another record.
use super::*;
use crate::model::{EstimateFilter, FocusOnOpen, View};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Show {
    #[schemars(skip)] // The registry adds operation_id to every non-read schema.
    pub operation_id: Uuid,
    /// Paired device UUID or exact name. Omit only when one device is connected.
    /// If asked to choose, ask the owner and send a new operation with its ID.
    #[schemars(length(min = 1, max = 256))]
    pub device: Option<String>,
    /// Choose lists for a list, day for an agenda or planning section, calendar for a
    /// date or week, task for task details, or checklist to check off steps inside
    /// one task. If there are no steps, checklist opens the task editor at Checklist.
    screen: Screen,
    /// Task UUID from get_task or list_tasks. Required only for task and checklist. Both need get_task.
    task_id: Option<Uuid>,
    /// Saved view name or UUID, Everything, or Unscheduled on Lists. Requires list_views.
    view: Option<String>,
    /// Show starred items only. Omit to use true for an on view, false otherwise. Independent of the device's current setting.
    focus: Option<bool>,
    /// Custom rules for Lists, Day or Calendar. Supply at least one rule and omit view.
    /// Omitting both view and filter starts from Everything. Repeat the filter on follow-ups.
    filter: Option<CustomFilter>,
    /// Source list name or UUID, optionally inside the view or filter. Requires list_lists.
    list: Option<String>,
    /// One further tag on Lists, by name or UUID. Requires list_tags.
    tag: Option<String>,
    /// Text in the Lists or Day task filter.
    #[schemars(length(min = 1, max = 256))]
    query: Option<String>,
    /// Lists or Day task filter, default open.
    status: Option<RowStatus>,
    /// Day or Calendar date in Planner's zone. YYYY-MM-DD, yesterday, today (default) or tomorrow.
    date: Option<String>,
    /// Day only, without section. True shows timed work sessions and appointments. False shows Day list tasks without a work session on that date. Omit for both. Combine with view or filter and repeat on follow-ups.
    has_time_slot: Option<bool>,
    /// Calendar layout. Omit to keep this device's layout.
    mode: Option<CalendarMode>,
    /// Expand a Day planning section. Overdue and Missed are available today.
    section: Option<Section>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct CustomFilter {
    /// Include only these lists by exact name or UUID. Omit for all lists. Requires list_lists.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schemars(length(min = 1))]
    lists: Vec<String>,
    /// Exclude lists by exact name or UUID. Omit lists and leave at least one eligible list. Requires list_lists.
    #[serde(default)]
    exclude_lists: Vec<String>,
    /// Require every tag by exact name or UUID. Use each tag in only one group. Requires list_tags.
    #[serde(default)]
    tags_all: Vec<String>,
    /// Require at least one of these tags by exact name or UUID. Requires list_tags.
    #[serde(default)]
    tags_any: Vec<String>,
    /// Exclude items with any of these tags by exact name or UUID. Requires list_tags.
    #[serde(default)]
    tags_none: Vec<String>,
    /// Show open tasks with deadlines before today. When combined with due_within_days, either deadline condition matches.
    #[serde(default)]
    overdue: bool,
    /// Show open tasks due from today through this many days ahead, including recurring deadlines. Zero means today.
    #[schemars(range(min = 0, max = 366))]
    due_within_days: Option<u32>,
    /// Show open tasks with no unfinished Day entry or work session today or later.
    #[serde(default)]
    no_upcoming: bool,
    /// Show items without tags. Leave tags_all and tags_any empty. Requires list_tags.
    #[serde(default)]
    untagged: bool,
    /// Show items with a repeating Day entry, session, appointment or deadline.
    #[serde(default)]
    recurring: bool,
    /// True matches timed sessions and appointments, false matches tasks without a time slot. Omit for either. Day and Calendar check each date separately. Missed uses the original booking. Lists count any unfinished slot, including past ones.
    has_time_slot: Option<bool>,
    #[serde(flatten)]
    estimate: EstimateFilter,
}

impl CustomFilter {
    fn check_grants(&self, ctx: &Context) -> Result<()> {
        if !self.lists.is_empty() || !self.exclude_lists.is_empty() {
            ctx.require("list_lists")?;
        }
        if self.untagged
            || !self.tags_all.is_empty()
            || !self.tags_any.is_empty()
            || !self.tags_none.is_empty()
        {
            ctx.require("list_tags")?;
        }
        Ok(())
    }

    fn resolve(&self, catalog: &Catalog) -> Result<View> {
        let lists = |names: &[String]| {
            names
                .iter()
                .map(|s| catalog.resolve_list(s))
                .collect::<Result<_>>()
        };
        let tags = |names: &[String]| {
            names
                .iter()
                .map(|s| catalog.resolve_tag(s))
                .collect::<Result<_>>()
        };
        let view = View {
            lists: lists(&self.lists)?,
            exclude_lists: lists(&self.exclude_lists)?,
            tags_all: tags(&self.tags_all)?,
            tags_any: tags(&self.tags_any)?,
            tags_none: tags(&self.tags_none)?,
            overdue: self.overdue,
            due_within_days: self.due_within_days,
            no_upcoming: self.no_upcoming,
            untagged: self.untagged,
            recurring: self.recurring,
            has_time_slot: self.has_time_slot,
            estimate: self.estimate,
            ..View::default()
        };
        if view == View::default() {
            return Err(Error::invalid(
                "Choose at least one filter rule or omit filter.",
            ));
        }
        Self::validate(&view, catalog.data)?;
        Ok(view)
    }

    fn validate(view: &View, data: &Data) -> Result<()> {
        crate::changes::validate_view(
            view,
            &data.lists.iter().map(|l| l.id).collect(),
            &data.tags.iter().map(|t| t.id).collect(),
        )?;
        if view.exclude_lists.len() == data.lists.len() {
            return Err(Error::invalid("Leave at least one list in the filter."));
        }
        Ok(())
    }
}

// Keep typed references until the destination accepts the request. A
// deleted list or tag must never turn an offered filter into a broader one.
#[derive(Default)]
pub(crate) struct Target {
    pub seq: i64,
    page: Value,
    task: Option<Uuid>,
    view: Option<Uuid>,
    list: Option<Uuid>,
    tag: Option<Uuid>,
    filter: Option<View>,
}

impl Target {
    fn compatible(&self, view: &View) -> bool {
        if let Some(timed) = self.page["has_time_slot"].as_bool()
            && view.has_time_slot.is_some_and(|rule| rule != timed)
        {
            return false;
        }
        self.list.is_none_or(|id| {
            (view.lists.is_empty() || view.lists.contains(&id)) && !view.exclude_lists.contains(&id)
        }) && self
            .tag
            .is_none_or(|id| !view.untagged && !view.tags_none.contains(&id))
    }

    pub fn available(&self, data: &Data) -> bool {
        self.task
            .is_none_or(|id| data.items.iter().any(|i| i.id == id && !i.event))
            && self
                .list
                .is_none_or(|id| data.lists.iter().any(|l| l.id == id))
            && self
                .tag
                .is_none_or(|id| data.tags.iter().any(|t| t.id == id))
            && self
                .view
                .is_none_or(|id| data.views.iter().any(|v| v.id == id && self.compatible(v)))
            && self
                .filter
                .as_ref()
                .is_none_or(|v| CustomFilter::validate(v, data).is_ok())
    }

    pub fn payload(&self) -> Value {
        let mut target = self.page.clone();
        // The display hint can reach a phone before the pull containing the target.
        target["seq"] = json!(self.seq);
        for (field, id) in [
            ("task_id", self.task),
            ("view_id", self.view),
            ("list_id", self.list),
            ("tag_id", self.tag),
        ] {
            if let Some(id) = id {
                target[field] = json!(id);
            }
        }
        if let Some(v) = &self.filter {
            target["filter"] = json!({
                "lists":v.lists, "exclude_lists":v.exclude_lists,
                "tags_all":v.tags_all, "tags_any":v.tags_any, "tags_none":v.tags_none,
                "overdue":v.overdue, "due_within_days":v.due_within_days,
                "no_upcoming":v.no_upcoming, "untagged":v.untagged, "recurring":v.recurring,
                "min_estimate_minutes":v.estimate.min, "max_estimate_minutes":v.estimate.max,
                "no_estimate":v.estimate.missing, "has_time_slot":v.has_time_slot,
            });
        }
        target
    }
}

impl Show {
    pub fn resolve(&self, data: &Data, ctx: &Context) -> Result<Target> {
        use Screen::*;
        let screen = self.screen;
        if self.operation_id.is_nil() {
            return Err(Error::invalid("Use a nonzero operation_id"));
        }
        if self.view.is_some() && self.filter.is_some() {
            return Err(Error::invalid("Choose either view or filter."));
        }
        if self.has_time_slot.is_some() && (screen != Day || self.section.is_some()) {
            return Err(Error::invalid(
                "Use has_time_slot on Day without a planning section.",
            ));
        }
        let task_screen = matches!(screen, Task | Checklist);
        if task_screen != self.task_id.is_some()
            || task_screen
                && (self.focus.is_some()
                    || self.view.is_some()
                    || self.filter.is_some()
                    || self.list.is_some())
            || self.tag.is_some() && screen != Lists
            || self.date.is_some() && !matches!(screen, Day | Calendar)
            || self.mode.is_some() && screen != Calendar
            || self.section.is_some() && screen != Day
            || (self.status.is_some() || self.query.is_some()) && !matches!(screen, Lists | Day)
        {
            return Err(Error::invalid(
                "Use task_id alone for task or checklist. Use tag on Lists, status and query on Lists or Day, date on Day or Calendar, section on Day and mode on Calendar.",
            ));
        }
        for (requested, grant) in [
            (self.task_id.is_some(), "get_task"),
            (self.list.is_some(), "list_lists"),
            (self.tag.is_some(), "list_tags"),
            (self.view.is_some(), "list_views"),
        ] {
            if requested {
                ctx.require(grant)?;
            }
        }
        if let Some(filter) = &self.filter {
            filter.check_grants(ctx)?;
        }

        let mut target = Target {
            seq: ctx.seq,
            page: json!({"screen":screen}),
            task: self.task_id,
            ..Target::default()
        };
        if self.task_id.is_some() {
            if !target.available(data) {
                return Err(not_found());
            }
            return Ok(target);
        }
        if matches!(screen, Day | Calendar) {
            let today = data.today(ctx.now);
            let date = window::parse_day(self.date.as_deref().unwrap_or("today"), today)?;
            if matches!(self.section, Some(Section::Overdue | Section::Missed)) && today != date {
                return Err(Error::invalid("Use today's date for Overdue and Missed"));
            }
            target.page["date"] = json!(date);
        }
        if let Some(mode) = self.mode {
            target.page["mode"] = json!(mode);
        }
        if let Some(status) = self.status {
            target.page["status"] = json!(status);
        }
        if let Some(timed) = self.has_time_slot {
            target.page["has_time_slot"] = json!(timed);
        }
        if let Some(section) = self.section {
            target.page["section"] = json!(section);
        }
        if let Some(text) = &self.query {
            if text.trim().is_empty() || text.chars().any(char::is_control) {
                return Err(Error::invalid("Use nonempty single-line filter text"));
            }
            target.page["query"] = json!(text.trim());
        }
        target.page["focus"] = json!(self.focus.unwrap_or(false));
        if self.view.is_none() && self.filter.is_none() && self.list.is_none() && self.tag.is_none()
        {
            return Ok(target);
        }
        let catalog = Catalog::new(data, ctx, ctx.now);
        target.list = self
            .list
            .as_deref()
            .map(|name| catalog.resolve_list(name))
            .transpose()?;
        target.tag = self
            .tag
            .as_deref()
            .map(|name| catalog.resolve_tag(name))
            .transpose()?;
        if let Some(filter) = &self.filter {
            let rules = filter.resolve(&catalog)?;
            if !target.compatible(&rules) {
                return Err(Error::invalid(
                    "The chosen filter excludes this list, tag or time-slot selection",
                ));
            }
            target.filter = Some(rules);
        }
        if let Some(name) = self.view.as_deref() {
            let v = catalog.resolve_view(name)?;
            let view = &v.view;
            if !target.compatible(view) {
                return Err(Error::invalid(
                    "The chosen view excludes this list, tag or time-slot selection",
                ));
            }
            match v.source {
                ViewSource::Saved => {
                    target.view = Some(view.id);
                    if self.focus.is_none() {
                        target.page["focus"] = json!(view.focus_on_open == FocusOnOpen::On);
                    }
                }
                ViewSource::BuiltIn if v.unscheduled => {
                    if screen != Lists || target.list.is_some() {
                        return Err(Error::invalid(
                            "Show Unscheduled on Lists without a source list",
                        ));
                    }
                    target.page["list_id"] = json!("Unscheduled");
                }
                ViewSource::BuiltIn => {}
            }
        }
        Ok(target)
    }
}
