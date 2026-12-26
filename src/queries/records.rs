use super::*;
use crate::{
    model::{Completion, Item, List, Plan, Tag, View},
    time::{self, Alarm},
};
use serde_json::json;
use std::{
    cell::OnceCell,
    collections::{HashMap, HashSet},
};
use uuid::Uuid;
use window::clock;

/// A daily task can collect thousands of completions. list_completions pages
/// through all of them.
const RECENT: usize = 20;

impl Kind {
    pub const ALL: [Kind; 9] = [
        Self::List,
        Self::Tag,
        Self::View,
        Self::Task,
        Self::DayEntry,
        Self::Session,
        Self::Event,
        Self::Reminder,
        Self::Completion,
    ];
    pub fn grant(self) -> &'static str {
        match self {
            Self::List => "list_lists",
            Self::View => "list_views",
            Self::Tag => "list_tags",
            Self::Task => "list_tasks",
            Self::Event => "list_events",
            Self::Session => "list_sessions",
            Self::DayEntry => "get_day_list",
            Self::Reminder => "list_reminders",
            Self::Completion => "list_completions",
        }
    }
    pub fn of(item: &Item, p: &Plan) -> Self {
        if item.event {
            Self::Event
        } else if p.start.is_none() {
            Self::DayEntry
        } else {
            Self::Session
        }
    }
}

/// Exact names are convenient, UUIDs disambiguate. Only ever supply candidates
/// that the operation is allowed to look up.
fn locate<'a, I>(query: &str, candidates: I) -> Result<Uuid>
where
    I: Iterator<Item = (Uuid, &'a str)>,
{
    let mut hits = Vec::new();
    let id = Uuid::parse_str(query).ok();
    let needle = fold(query);
    for (key, title) in candidates {
        if Some(key) == id {
            return Ok(key);
        }
        if fold(title) == needle {
            hits.push(key);
        }
    }
    match hits.as_slice() {
        [one] => Ok(*one),
        [] => Err(not_found()),
        _ => Err(Error::new("ambiguous_name", "Choose a matching UUID")
            .details(json!({"candidates":hits}))),
    }
}

pub(super) struct ContextView {
    pub view: View,
    pub source: ViewSource,
    pub unscheduled: bool,
}
impl ContextView {
    /// The fixed part of a view. `Catalog::in_view` adds the current conditions.
    pub fn includes(&self, item: &Item) -> bool {
        (self.view.lists.is_empty() || self.view.lists.contains(&item.list))
            && !self.view.exclude_lists.contains(&item.list)
            && crate::model::matches_tags(
                &item.tags,
                &self.view.tags_all,
                &self.view.tags_any,
                &self.view.tags_none,
            )
            && (!self.view.focus || item.focus)
            && (!self.unscheduled || (!item.event && item.plans.is_empty()))
    }
}

/// Build the catalog once per immutable read. Related metadata and recurring
/// occurrences are projected only after filtering and selecting a page.
pub(super) struct Catalog<'a> {
    pub data: &'a Data,
    pub ctx: &'a Context,
    pub now: DateTime<Utc>,
    pub today: NaiveDate,
    pub lists: HashMap<Uuid, &'a List>,
    pub tags: HashMap<Uuid, &'a Tag>,
    pub items: HashMap<Uuid, &'a Item>,
    // Index only requested tasks, once even for years of occurrences.
    history: HashMap<Uuid, OnceCell<time::Settled>>,
    routine_checks: OnceCell<HashSet<(Uuid, NaiveDate)>>,
    views: Vec<ContextView>,
}
impl<'a> Catalog<'a> {
    pub fn new(data: &'a Data, ctx: &'a Context, now: DateTime<Utc>) -> Self {
        let mut views = Vec::new();
        for name in ["Everything", "Focus", "Unscheduled"] {
            let id = Uuid::new_v5(
                &Uuid::NAMESPACE_URL,
                format!("planner:views:{name}").as_bytes(),
            );
            views.push(ContextView {
                view: View {
                    id,
                    name: name.into(),
                    focus: name == "Focus",
                    ..View::default()
                },
                source: ViewSource::BuiltIn,
                unscheduled: name == "Unscheduled",
            });
        }
        views.extend(data.views.iter().map(|v| ContextView {
            view: v.clone(),
            source: ViewSource::Saved,
            unscheduled: false,
        }));
        Self {
            data,
            ctx,
            now,
            today: data.today(now),
            lists: data.lists.iter().map(|l| (l.id, l)).collect(),
            tags: data.tags.iter().map(|t| (t.id, t)).collect(),
            items: data.items.iter().map(|i| (i.id, i)).collect(),
            history: data
                .items
                .iter()
                .filter(|i| !i.completions.is_empty())
                .map(|i| (i.id, OnceCell::new()))
                .collect(),
            routine_checks: OnceCell::new(),
            views,
        }
    }
    pub fn history(&self, i: &Item) -> Option<&time::Settled> {
        self.history
            .get(&i.id)
            .map(|entry| entry.get_or_init(|| time::Settled::new(i)))
    }
    // Only detached occurrences carry a check. Index them once for all
    // projected sessions in an Agenda range, even across many dates.
    pub fn routine_checked(&self, item: Uuid, day: NaiveDate) -> bool {
        self.ctx.can("get_day_list")
            && self
                .routine_checks
                .get_or_init(|| {
                    self.data
                        .items
                        .iter()
                        .flat_map(|i| {
                            i.plans
                                .iter()
                                .filter(|p| p.finished && p.routine())
                                .map(|p| (i.id, p.day))
                        })
                        .collect()
                })
                .contains(&(item, day))
    }
    pub fn excluded(&self) -> Vec<Kind> {
        Kind::ALL
            .into_iter()
            .filter(|k| !self.ctx.can(k.grant()))
            .collect()
    }
    pub fn resolve_list(&self, needle: &str) -> Result<Uuid> {
        locate(
            needle,
            self.data.lists.iter().map(|l| (l.id, l.name.as_str())),
        )
    }
    pub fn resolve_tag(&self, needle: &str) -> Result<Uuid> {
        locate(
            needle.strip_prefix('#').unwrap_or(needle),
            self.data.tags.iter().map(|t| (t.id, t.name.as_str())),
        )
    }
    pub fn resolve_view(&self, needle: &str) -> Result<&ContextView> {
        let id = locate(
            needle,
            self.views.iter().map(|v| (v.view.id, v.view.name.as_str())),
        )?;
        self.views
            .iter()
            .find(|v| v.view.id == id)
            .ok_or_else(not_found)
    }
    fn list_label(&self, id: Uuid) -> Option<Label> {
        self.lists.get(&id).map(|l| Label {
            id,
            name: l.name.clone(),
        })
    }
    fn tag_label(&self, id: Uuid) -> Option<Label> {
        self.tags.get(&id).map(|t| Label {
            id,
            name: t.name.clone(),
        })
    }
    fn list(&self, l: &List) -> Row {
        let mut row = Row::new(Kind::List, l.id, &l.name, l.revision);
        row.order = Some(l.order);
        row.color = Some(l.color.clone());
        row.keep_on_list = Some(l.keep_on_list);
        row
    }
    fn tag(&self, t: &Tag) -> Row {
        Row::new(Kind::Tag, t.id, &t.name, t.revision)
    }
    fn view(&self, v: &ContextView, detail: bool) -> Row {
        let mut row = Row::new(Kind::View, v.view.id, &v.view.name, v.view.revision);
        row.zone = Some(self.data.zone().to_string());
        let can_list = self.ctx.can("list_lists");
        let lists = |ids: &[Uuid]| {
            can_list.then(|| {
                let mut labels: Vec<_> = ids.iter().filter_map(|id| self.list_label(*id)).collect();
                labels.sort_by_key(|l| (self.lists[&l.id].order, l.id));
                labels
            })
        };
        let tags = |ids: &[Uuid]| {
            self.ctx
                .can("list_tags")
                .then(|| ids.iter().filter_map(|id| self.tag_label(*id)).collect())
        };
        row.view = Some(ViewInfo {
            source: v.source,
            focus: v.view.focus,
            unscheduled: v.unscheduled,
            all_lists: can_list.then_some(v.view.lists.is_empty()),
            lists: lists(&v.view.lists),
            exclude_lists: lists(&v.view.exclude_lists),
            tags_all: tags(&v.view.tags_all),
            tags_any: tags(&v.view.tags_any),
            tags_none: tags(&v.view.tags_none),
            overdue: v.view.overdue,
            due_within_days: v.view.due_within_days,
            no_upcoming: v.view.no_upcoming,
            untagged: v.view.untagged,
            recurring: v.view.recurring,
            has_time_slot: v.view.has_time_slot,
            estimate: v.view.estimate,
            default_layout: Layout::default_for(false),
            default_dated_layout: Layout::default_for(true),
            today: self.today,
            layouts: detail.then(|| {
                Layout::ALL
                    .into_iter()
                    .map(|layout| {
                        layout.rule(
                            can_list && v.view.lists.len() != 1,
                            self.ctx.can("list_tasks"),
                        )
                    })
                    .collect()
            }),
        });
        row
    }
    pub fn metadata(&self, kind: Kind) -> Vec<Row> {
        match kind {
            Kind::List => self.data.lists.iter().map(|l| self.list(l)).collect(),
            Kind::Tag => self.data.tags.iter().map(|t| self.tag(t)).collect(),
            Kind::View => self.views.iter().map(|v| self.view(v, false)).collect(),
            _ => Vec::new(),
        }
    }
    pub fn browse(&self, name: &str, b: Browse, w: &Window) -> Page<Row> {
        let kind = match name {
            "list_lists" => Kind::List,
            "list_tags" => Kind::Tag,
            _ => Kind::View,
        };
        let mut rows = self.metadata(kind);
        if let Some(text) = b.text {
            let text = fold(&text);
            rows.retain(|row| {
                let title = fold(&row.title);
                text.split_whitespace()
                    .all(|term| title.contains(term.trim_start_matches('#')))
            });
        }
        rows.sort_by_cached_key(|row| (row.order, fold(&row.title), row.id.clone()));
        w.page(
            rows,
            self.data.zone().to_string(),
            None,
            self.excluded(),
            |r| r,
        )
    }
    pub fn detail(&self, name: &str, Lookup { id }: Lookup) -> Result<Row> {
        match name {
            "get_list" => Ok(self.list(self.lists[&self.resolve_list(&id)?])),
            "get_tag" => Ok(self.tag(self.tags[&self.resolve_tag(&id)?])),
            "get_view" => Ok(self.view(self.resolve_view(&id)?, true)),
            "get_task" | "get_event" => {
                let event = name == "get_event";
                let item_id = locate(
                    &id,
                    self.data
                        .items
                        .iter()
                        .filter(|i| i.event == event)
                        .map(|i| (i.id, i.title.as_str())),
                )?;
                let item = self.items[&item_id];
                let mut row = self.item(item);
                if !item.completions.is_empty() && self.ctx.can("list_completions") {
                    row.completions = Some(
                        item.completions
                            .iter()
                            .rev()
                            .take(RECENT)
                            .cloned()
                            .collect(),
                    );
                }
                Ok(row)
            }
            "get_session" | "get_day_entry" => {
                let (uuid, day) = if let Some((uuid, d)) = id.split_once('@') {
                    (uuid, Some(window::parse_day(d, self.today)?))
                } else {
                    (id.as_str(), None)
                };
                let uuid = Uuid::parse_str(uuid)
                    .map_err(|_| Error::invalid("Use a plan UUID or occurrence ID"))?;
                for i in self.data.items.iter().filter(|i| !i.event) {
                    if let Some(p) = i
                        .plans
                        .iter()
                        .find(|p| p.id == uuid && (p.start.is_none() == (name == "get_day_entry")))
                    {
                        if day.is_some_and(|d| !time::occurs(p, d)) {
                            return Err(not_found());
                        }
                        return Ok(self.placement(i, p, day, None));
                    }
                }
                Err(not_found())
            }
            "get_reminder" => {
                let a = time::alarm(self.data, &id)
                    .filter(|a| self.permitted_alarm(a))
                    .ok_or_else(not_found)?;
                self.trigger(a)
            }
            _ => Err(not_found()),
        }
    }
    pub fn permitted_alarm(&self, a: &Alarm) -> bool {
        let kind = match a.kind.as_str() {
            "event" => Kind::Event,
            "session" => Kind::Session,
            "day" => Kind::DayEntry,
            _ => Kind::Task,
        };
        self.ctx.can(kind.grant())
    }
    pub fn trigger(&self, a: Alarm) -> Result<Row> {
        let mut r = Row::new(Kind::Reminder, a.id, &a.title, a.revision);
        let i = self.items.get(&a.item_id).ok_or_else(not_found)?;
        self.source(&mut r, i);
        if a.plan_id.is_some() && r.done.is_some() {
            r.done = Some(self.done_on(i, a.day));
        }
        r.reminder = Some(Trigger {
            plan_id: a.plan_id,
            day: a.day,
            kind: a.kind,
            at: DateTime::from_timestamp_millis(a.at)
                .ok_or_else(|| Error::invalid("Invalid reminder time"))?,
            lead: a.lead,
            body: a.body,
            delivery_enabled: self.data.enabled(),
        });
        Ok(r)
    }
    fn source(&self, r: &mut Row, i: &Item) {
        r.zone = Some(self.data.zone().to_string());
        r.item_id = Some(i.id);
        r.item_revision = Some(i.revision);
        if self.ctx.can("list_lists") {
            r.list = self.list_label(i.list);
        }
        if self.ctx.can("list_tags") {
            r.tags = Some(i.tags.iter().filter_map(|id| self.tag_label(*id)).collect());
        }
        r.starred = Some(i.focus);
        if !i.event && (r.kind == Kind::Task || self.ctx.can("list_tasks")) {
            r.done = Some(i.done);
            r.estimate_minutes = i.estimate_minutes;
            r.due = i.due;
            r.due_repeat = i.due_repeat;
            if !i.completions.is_empty() && self.ctx.can("list_completions") {
                r.completion_count = Some(i.completions.len());
                r.last_completed = i.completions.iter().map(|c| c.completed_on).max();
            }
            r.overdue = Some(self.overdue(i));
            r.checklist_progress = (!i.checklist.is_empty()).then(|| Progress {
                completed: i.checklist.iter().filter(|s| s.done).count(),
                total: i.checklist.len(),
            });
            if self.ctx.can("list_reminders") && i.due.is_some() {
                let at = time::due_minute(self.data);
                r.due_alert = Some(Timing {
                    delivery_enabled: self.data.enabled(),
                    source: "due".into(),
                    configured: i.due_alert.clone(),
                    minutes: match i.due_alert.as_str() {
                        "on" => vec![at],
                        "before" => vec![at - 1440],
                        _ => Vec::new(),
                    },
                });
            }
        }
    }
    pub fn item(&self, i: &Item) -> Row {
        let mut r = Row::new(
            if i.event { Kind::Event } else { Kind::Task },
            i.id,
            &i.title,
            i.revision,
        );
        self.source(&mut r, i);
        r.notes = Some(i.notes.clone());
        r.url = Some(i.url.clone());
        r.checklist = (!i.event).then(|| {
            i.checklist
                .iter()
                .map(|s| ChecklistStep {
                    id: s.id,
                    revision: s.revision,
                    title: s.title.clone(),
                    done: s.done,
                })
                .collect()
        });
        r.order = Some(i.order);
        r.created_at = i.created_at;
        r.keep_on_list = (!i.event).then_some(i.keep_on_list);
        r.timing = self.ctx.can("list_reminders").then(|| i.timing.clone());
        r.schedules = Some(
            i.plans
                .iter()
                .filter(|p| i.event || self.ctx.can(Kind::of(i, p).grant()))
                .map(|p| self.schedule(i, p, None))
                .collect(),
        );
        r
    }
    fn schedule(&self, i: &Item, p: &Plan, occurrence: Option<NaiveDate>) -> Schedule {
        let day = occurrence.unwrap_or(p.day);
        let bounds = p
            .start
            .map(|s| time::bounds(self.data.zone(), day, s, p.minutes));
        let end = bounds.map(|(_, end)| end.with_timezone(&self.data.zone()));
        let show_timing = self.ctx.can("list_reminders");
        let source = if p.start.is_none() {
            "day_entry"
        } else if !p.alert.is_empty() {
            "session"
        } else if !i.timing.is_empty() {
            "item"
        } else {
            "default"
        };
        Schedule {
            plan_id: p.id,
            plan_revision: p.revision,
            day,
            occurrence_id: occurrence.map(|d| format!("{}@{d}", p.id)),
            series_start: p.repeat.as_ref().map(|_| p.day),
            start: p.start.map(clock),
            end: end.map(|e| {
                if e.date_naive() > day && e.time() == chrono::NaiveTime::MIN {
                    "24:00".into()
                } else {
                    e.format("%H:%M").to_string()
                }
            }),
            end_day: end.map(|e| e.date_naive()),
            starts_at: bounds.map(|b| b.0),
            ends_at: bounds.map(|b| b.1),
            minutes: p.start.map(|_| p.minutes),
            order: p.order_on(day),
            routine: p.routine(),
            finished: p.finished,
            missed: (i.event || self.ctx.can("list_tasks"))
                .then(|| time::occurs(p, day) && self.missed(i, p, day)),
            repeat: p.repeat.clone(),
            until: p.until,
            skip: p.skip.clone(),
            month_anchor: p.month_anchor,
            timing: show_timing.then(|| Timing {
                delivery_enabled: self.data.enabled(),
                source: source.into(),
                configured: p.alert.clone(),
                minutes: time::reminder_times(p, i, self.data.defaults()),
            }),
            carry: p.carry.clone().filter(|_| show_timing),
        }
    }
    pub fn placement(
        &self,
        i: &Item,
        p: &Plan,
        occurrence: Option<NaiveDate>,
        layout: Option<Layout>,
    ) -> Row {
        let mut r = if i.event {
            let mut row = Row::new(Kind::Event, i.id, &i.title, i.revision);
            row.created_at = i.created_at;
            row.notes = Some(i.notes.clone());
            row.url = Some(i.url.clone());
            row
        } else {
            Row::new(Kind::of(i, p), p.id, &i.title, p.revision)
        };
        self.source(&mut r, i);
        if r.done.is_some() && (occurrence.is_some() || p.repeat.is_none()) {
            r.done = Some(self.placement_done(i, p, occurrence.unwrap_or(p.day), layout));
        }
        r.schedule = Some(self.schedule(i, p, occurrence));
        r
    }
    pub fn completion(&self, i: &Item, c: &Completion) -> Row {
        let mut r = Row::new(Kind::Completion, c.id, &i.title, i.revision);
        self.source(&mut r, i);
        r.completion = Some(c.clone());
        r
    }
}
