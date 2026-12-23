//! Resolve a display request just like a query. Send stable IDs to the
//! destination so a rename can't redirect a pending offer to another record.
use super::*;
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
    /// Choose lists for a filtered list, day for an agenda or planning section,
    /// calendar for a date or week, or task for a specific task's details.
    screen: Screen,
    /// Task UUID from get_task or list_tasks. Only for screen task. Requires get_task.
    task_id: Option<Uuid>,
    /// Saved view name or UUID, Everything (default), Focus, or Unscheduled on Lists. Requires list_views.
    view: Option<String>,
    /// Source list name or UUID, optionally inside the view. Requires list_lists.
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
    /// Calendar layout. Omit to keep this device's layout.
    mode: Option<CalendarMode>,
    /// Expand a Day planning section. Overdue and Missed are available today.
    section: Option<Section>,
}

impl Show {
    pub fn resolve(&self, data: &Data, ctx: &Context) -> Result<Value> {
        use Screen::*;
        let screen = self.screen;
        if self.operation_id.is_nil() {
            return Err(Error::invalid("Use a nonzero operation_id"));
        }
        if (screen == Task) != self.task_id.is_some()
            || screen == Task && (self.view.is_some() || self.list.is_some())
            || self.tag.is_some() && screen != Lists
            || self.date.is_some() && !matches!(screen, Day | Calendar)
            || self.mode.is_some() && screen != Calendar
            || self.section.is_some() && screen != Day
            || (self.status.is_some() || self.query.is_some()) && !matches!(screen, Lists | Day)
        {
            return Err(Error::invalid(
                "Use task_id alone for task. Use tag on Lists, status and query on Lists or Day, date on Day or Calendar, section on Day and mode on Calendar.",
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
        if let Some(id) = self.task_id {
            if !data.items.iter().any(|i| !i.event && i.id == id) {
                return Err(not_found());
            }
            return Ok(json!({"screen":screen, "task_id":id}));
        }
        let mut target = json!({"screen":screen});
        if matches!(screen, Day | Calendar) {
            let today = data.today(ctx.now);
            let date = window::parse_day(self.date.as_deref().unwrap_or("today"), today)?;
            if matches!(self.section, Some(Section::Overdue | Section::Missed)) && today != date {
                return Err(Error::invalid("Use today's date for Overdue and Missed"));
            }
            target["date"] = json!(date);
        }
        if let Some(mode) = self.mode {
            target["mode"] = json!(mode);
        }
        if let Some(status) = self.status {
            target["status"] = json!(status);
        }
        if let Some(section) = self.section {
            target["section"] = json!(section);
        }
        if let Some(text) = &self.query {
            if text.trim().is_empty() || text.chars().any(char::is_control) {
                return Err(Error::invalid("Use nonempty single-line filter text"));
            }
            target["query"] = json!(text.trim());
        }
        if self.view.is_none() && self.list.is_none() && self.tag.is_none() {
            return Ok(target);
        }
        let catalog = Catalog::new(data, ctx, ctx.now);
        let list = self
            .list
            .as_deref()
            .map(|name| catalog.resolve_list(name))
            .transpose()?;
        let tag = self
            .tag
            .as_deref()
            .map(|name| catalog.resolve_tag(name))
            .transpose()?;
        if let Some(id) = list {
            target["list_id"] = json!(id);
        }
        if let Some(id) = tag {
            target["tag_id"] = json!(id);
        }
        if let Some(name) = self.view.as_deref() {
            let v = catalog.resolve_view(name)?;
            let view = &v.view;
            if list.is_some_and(|id| {
                (!view.lists.is_empty() && !view.lists.contains(&id))
                    || view.exclude_lists.contains(&id)
            }) || tag.is_some_and(|id| view.untagged || view.tags_none.contains(&id))
            {
                return Err(Error::invalid("The chosen view excludes this list or tag"));
            }
            match v.source {
                ViewSource::Saved => target["view_id"] = json!(view.id),
                ViewSource::BuiltIn if v.unscheduled => {
                    if screen != Lists || list.is_some() {
                        return Err(Error::invalid(
                            "Show Unscheduled on Lists without a source list",
                        ));
                    }
                    target["list_id"] = json!("Unscheduled");
                }
                ViewSource::BuiltIn if view.focus => target["view_id"] = json!("Focus"),
                ViewSource::BuiltIn => {}
            }
        }
        Ok(target)
    }
}
