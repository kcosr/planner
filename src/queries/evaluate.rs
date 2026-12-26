use super::*;
use crate::{
    links::Link,
    model::{Completion, Item, Plan},
    time,
};
use chrono::{Days, Duration, Timelike};
use records::ContextView;
use std::collections::HashSet;
use uuid::Uuid;
use window::{hours, parse_day};

#[derive(Clone, Copy)]
enum SlotCheck {
    Unfinished(bool),
    OnDate(bool),
}

struct Query<'a> {
    f: Filter,
    slot: Option<SlotCheck>,
    kinds: Vec<Kind>,
    range: Option<Range>,
    view: Option<&'a ContextView>,
    list: Option<Uuid>,
    all: Vec<Uuid>,
    any: Vec<Uuid>,
    none: Vec<Uuid>,
    text: Vec<String>,
    url: Option<Link>,
    due_from: Option<NaiveDate>,
    due_to: Option<NaiveDate>,
    interval: Option<(i32, i32)>,
    sort: Sort,
    open_first: bool,
}

impl<'a> Catalog<'a> {
    fn prepare(&self, name: &str, query: ViewQuery) -> Result<Query<'_>> {
        let ViewQuery {
            filter: mut f,
            has_time_slot,
        } = query;
        let mut range = Range::of(
            f.date.as_deref(),
            f.from.as_deref(),
            f.to.as_deref(),
            self.today,
        )?;
        if name != "query_view" && f.layout.is_some() {
            return Err(Error::invalid("Use layout with query_view"));
        }
        let layout = match name {
            "query_view" => Some(f.layout.unwrap_or_else(|| {
                Layout::default_for(range.is_some() || has_time_slot.is_some())
            })),
            "get_calendar" => Some(Layout::Calendar),
            "get_day_list" => Some(Layout::DayList),
            _ => None,
        };
        if has_time_slot.is_some() && layout != Some(Layout::Agenda) {
            return Err(Error::invalid("Use has_time_slot with the Day agenda"));
        }
        let rule = layout.map(|l| l.rule(self.ctx.can("list_lists"), self.ctx.can("list_tasks")));
        f.layout = layout;
        let open_first = rule
            .as_ref()
            .is_some_and(|r| r.order.contains(&OrderKey::OpenDayEntriesFirst));
        let allowed = if let Some(rule) = &rule {
            if rule.date_rule == DateRule::Today {
                range.get_or_insert(Range::day(self.today));
            }
            match rule.layout {
                Layout::Overdue => {
                    if f.overdue == Some(false) {
                        return Err(Error::invalid("Overdue view cannot exclude overdue tasks"));
                    }
                    f.overdue = Some(true);
                }
                Layout::Missed => {
                    if f.missed == Some(false) {
                        return Err(Error::invalid("Missed view cannot exclude missed plans"));
                    }
                    f.missed = Some(true);
                }
                _ => (),
            }
            rule.kinds.clone()
        } else {
            match name {
                "list_tasks" => vec![Kind::Task],
                "list_sessions" => vec![Kind::Session],
                "list_events" => vec![Kind::Event],
                "list_reminders" => vec![Kind::Reminder],
                "list_completions" => vec![Kind::Completion],
                _ => Kind::ALL.to_vec(),
            }
        };
        let mut kinds = if f.kinds.is_empty() {
            if name == "search" {
                allowed
                    .into_iter()
                    // Every past completion repeats its task's title.
                    .filter(|k| *k != Kind::Completion && self.ctx.can(k.grant()))
                    .collect()
            } else {
                allowed
            }
        } else {
            if f.kinds.iter().any(|k| !allowed.contains(k)) {
                return Err(Error::invalid(
                    "Requested kind is outside this collection or layout",
                ));
            }
            f.kinds.clone()
        };
        let view = if let Some(needle) = f.view.as_deref() {
            self.ctx.require("list_views")?;
            Some(self.resolve_view(needle)?)
        } else {
            None
        };
        let saved = view.and_then(|v| v.view.has_time_slot);
        if saved.is_some() && has_time_slot.is_some() && saved != has_time_slot {
            return Err(Error::invalid("Time slot conflicts with the saved view"));
        }
        let has_time_slot = has_time_slot.or(saved);
        if let Some(timed) = has_time_slot
            && matches!(
                layout,
                Some(Layout::Agenda | Layout::Calendar | Layout::Missed)
            )
        {
            kinds.retain(|k| (*k != Kind::DayEntry) == timed);
            if kinds.is_empty() {
                return Err(Error::invalid(
                    "Requested kinds conflict with has_time_slot",
                ));
            }
        }
        if let Some(v) = view {
            self.view_grants(v, &kinds)?;
        }
        // Missed is fully determined by the original plan kind above.
        let slot = match (layout, has_time_slot) {
            (_, None) | (Some(Layout::Missed), _) => None,
            (Some(Layout::Agenda | Layout::Calendar | Layout::DayList), Some(timed)) => {
                Some(SlotCheck::OnDate(timed))
            }
            (_, Some(timed)) => Some(SlotCheck::Unfinished(timed)),
        };
        if slot.is_some() && !kinds.iter().all(|k| *k == Kind::Event) {
            self.ctx.require("list_sessions")?;
            if matches!(slot, Some(SlotCheck::Unfinished(_))) {
                self.ctx.require("list_tasks")?;
            }
        }
        for k in &kinds {
            self.ctx.require(k.grant())?
        }
        if name == "list_completions" && f.schedule_filters() {
            return Err(Error::invalid(
                "Session, placement and clock filters do not apply to completion history",
            ));
        }
        if kinds.is_empty() {
            return Err(Error::new(
                "forbidden",
                "Search requires at least one collection grant",
            ));
        }
        if kinds.iter().all(|k| *k == Kind::Reminder) {
            range.get_or_insert(Range {
                from: self.today,
                to: self.today + Days::new(29),
            });
        }
        // Apply grants to filters as well as output fields. For example, a caller
        // without appointments cannot infer them by asking for a free interval.
        let tasks = kinds.contains(&Kind::Task);
        let task_filter = f.status.is_some()
            || f.missed.is_some()
            || f.checklist.is_some()
            || f.estimate.active()
            || f.overdue.is_some()
            || f.has_due.is_some()
            || f.due_from.is_some()
            || f.due_to.is_some()
            || f.keep_on_list.is_some();
        if task_filter || f.sort == Some(Sort::Due) && kinds.iter().any(|k| *k != Kind::Completion)
        {
            self.ctx.require("list_tasks")?
        }
        // A history entry survives the removal of the repeat rule. Test
        // recurrence on its current task, including either kind of placement.
        if kinds.contains(&Kind::Completion) && f.recurring.is_some() && !f.schedule_filters() {
            self.ctx.require("list_tasks")?;
            self.need_placement_grants()?;
        }
        if f.sort == Some(Sort::Created) && !kinds.iter().all(|k| *k == Kind::Event) {
            self.ctx.require("list_tasks")?
        }
        if f.session_status.is_some() {
            self.ctx.require("list_sessions")?
        }
        match f.placement {
            Some(Placement::Day) => self.ctx.require("get_day_list")?,
            Some(Placement::Session) => self.ctx.require("list_sessions")?,
            Some(Placement::Upcoming | Placement::NoUpcoming)
                if kinds.iter().all(|k| *k == Kind::Event) => {}
            Some(Placement::Upcoming | Placement::NoUpcoming) => {
                // Completing a task retires its plans, so this tells whether
                // the parent is done.
                self.ctx.require("list_tasks")?;
                self.need_placement_grants()?
            }
            Some(_) => self.need_placement_grants()?,
            None => (),
        }
        // A filter restricted to one placement kind only needs that source.
        if tasks
            && f.session_status.is_none()
            && !matches!(f.placement, Some(Placement::Session | Placement::Day))
            && (range.is_some()
                || f.plan_id.is_some()
                || f.missed.is_some()
                || f.recurring.is_some()
                || f.start.is_some()
                || f.end.is_some())
        {
            self.need_placement_grants()?
        }
        // A link is part of its task or event. Reading only the placements
        // must not reveal which address the parent has.
        if f.url.is_some()
            && (!self.ctx.can("list_events")
                || kinds.iter().all(|k| {
                    matches!(
                        k,
                        Kind::Task | Kind::DayEntry | Kind::Session | Kind::Completion
                    )
                }))
        {
            self.ctx.require("list_tasks")?
        }
        if f.list.is_some() || f.keep_on_list.is_some() {
            self.ctx.require("list_lists")?
        }
        if f.untagged.is_some()
            || !f.tags_all.is_empty()
            || !f.tags_any.is_empty()
            || !f.tags_none.is_empty()
        {
            self.ctx.require("list_tags")?
        }
        let list = f
            .list
            .as_deref()
            .map(|n| self.resolve_list(n))
            .transpose()?;
        let ids = |tags: &[String]| {
            tags.iter()
                .map(|t| self.resolve_tag(t))
                .collect::<Result<Vec<_>>>()
        };
        let due_from = f
            .due_from
            .as_deref()
            .map(|s| parse_day(s, self.today))
            .transpose()?;
        let due_to = f
            .due_to
            .as_deref()
            .map(|s| parse_day(s, self.today))
            .transpose()?;
        if let (Some(a), Some(b)) = (due_from, due_to)
            && b < a
        {
            return Err(Error::invalid("due_to precedes due_from"));
        }
        if f.has_due == Some(false) && (due_from.is_some() || due_to.is_some()) {
            return Err(Error::invalid(
                "Cannot filter a due range with has_due false",
            ));
        }
        f.estimate.validate()?;
        let interval = if f.start.is_some() || f.end.is_some() {
            Some(hours(
                f.start.as_deref().unwrap_or("00:00"),
                f.end.as_deref().unwrap_or("24:00"),
            )?)
        } else {
            None
        };
        let sort = f
            .sort
            .or_else(|| rule.map(|r| r.sort))
            .unwrap_or(match name {
                "search" => Sort::Kind,
                "list_tasks" => Sort::Manual,
                _ => Sort::Time,
            });
        Ok(Query {
            slot,
            range,
            kinds,
            list,
            view,
            all: ids(&f.tags_all)?,
            any: ids(&f.tags_any)?,
            none: ids(&f.tags_none)?,
            text: fold(f.text.as_deref().unwrap_or_default())
                .split_whitespace()
                .map(str::to_owned)
                .collect(),
            url: f.url.as_deref().map(Link::parse).transpose()?,
            due_from,
            due_to,
            interval,
            sort,
            open_first,
            f,
        })
    }

    fn matches_link(&self, link: &Link, i: &Item) -> bool {
        let source = if i.event { Kind::Event } else { Kind::Task };
        self.ctx.can(source.grant()) && link.matches(&i.url)
    }

    fn matches_item(&self, q: &Query<'_>, i: &Item) -> bool {
        let f = &q.f;
        if q.list.is_some_and(|l| l != i.list)
            || q.view.is_some_and(|v| !self.in_view(v, i))
            || matches!(q.slot, Some(SlotCheck::Unfinished(timed)) if self.unfinished_slot(i) != timed)
            || f.item_id.is_some_and(|id| id != i.id)
            || f.starred.is_some_and(|b| b != i.focus)
            || f.untagged.is_some_and(|b| b != i.tags.is_empty())
            || !crate::model::matches_tags(&i.tags, &q.all, &q.any, &q.none)
            || q.url
                .as_ref()
                .is_some_and(|link| !self.matches_link(link, i))
        {
            return false;
        }
        // A date can be checked while the parent task stays open. Apply the
        // precise status test to each matching placement below.
        if f.status.is_some_and(|s| {
            i.event
                || match s {
                    Status::Open => i.done,
                    Status::Completed => {
                        // Even a plain open task can have a finished agenda row.
                        f.layout != Some(Layout::Agenda)
                            && !i.done
                            && i.completions.is_empty()
                            && !(self.ctx.can("get_day_list")
                                && i.plans.iter().any(|p| p.finished && p.routine()))
                    }
                }
        }) || f.overdue.is_some_and(|b| i.event || b != self.overdue(i))
            || f.has_due.is_some_and(|b| i.event || b != i.due.is_some())
            || f.keep_on_list.is_some_and(|b| i.event || b != self.kept(i))
            || !f.estimate.matches(i)
            || f.checklist.is_some_and(|state| {
                let open = i.checklist.iter().any(|s| !s.done);
                i.event
                    || !match state {
                        ChecklistState::None => i.checklist.is_empty(),
                        ChecklistState::Any => !i.checklist.is_empty(),
                        ChecklistState::Incomplete => open,
                        ChecklistState::Complete => !i.checklist.is_empty() && !open,
                    }
            })
        {
            return false;
        }
        if q.due_from.is_some() || q.due_to.is_some() {
            let Some(due) = i.due else { return false };
            let next = time::next_due(i, q.due_from.unwrap_or(due));
            if next.is_none_or(|day| q.due_to.is_some_and(|last| day > last)) {
                return false;
            }
        }
        match f.placement {
            None => true,
            Some(Placement::None) => !i.event && i.plans.is_empty(),
            Some(Placement::Upcoming) => true,
            Some(Placement::NoUpcoming) => self.no_upcoming(i),
            Some(Placement::Both) => {
                let placed = |timed| {
                    i.plans.iter().any(|p| {
                        p.start.is_some() == timed
                            && q.range.is_none_or(|r| {
                                time::next_occurrence(p, r.from).is_some_and(|d| d <= r.to)
                            })
                    })
                };
                !i.event && placed(true) && placed(false)
            }
            Some(_) => !i.event,
        }
    }

    fn matches_plan(
        &self,
        q: &Query<'_>,
        i: &Item,
        p: &Plan,
        d: NaiveDate,
        is_trigger: bool,
    ) -> bool {
        let f = &q.f;
        // A timed session supersedes the same date's untimed row, even if
        // other filters exclude it. Missed instead uses the original plan kind.
        if let Some(SlotCheck::OnDate(timed)) = q.slot
            && p.start.is_none()
            && timed
                != i.plans
                    .iter()
                    .any(|s| s.start.is_some() && time::occurs(s, d))
        {
            return false;
        }
        if f.plan_id.is_some_and(|id| id != p.id)
            || f.missed
                .is_some_and(|b| i.event || b != self.missed(i, p, d))
            || f.session_status.is_some_and(|s| {
                i.event || p.start.is_none() || p.finished != (s == SessionStatus::Finished)
            })
            || f.recurring.is_some_and(|b| b != (p.repeat.is_some() || p.routine()))
            // A reminder always identifies an actual occurrence, even in
            // a mixed search without an explicit date range.
            || f.layout != Some(Layout::Agenda) && !q.status(if is_trigger || q.expanded() || p.repeat.is_none() {
                self.placement_done(i, p, d, f.layout)
            } else {
                i.done
            })
        {
            return false;
        }
        if !is_trigger && let Some((left, right)) = q.interval {
            let Some(s) = p.start else { return false };
            let zone = self.data.zone();
            let (a, b) = time::bounds(zone, d, s, p.minutes);
            if a >= time::resolve(zone, d, right) || b <= time::resolve(zone, d, left) {
                return false;
            }
        }
        match f.placement {
            Some(Placement::Day) => p.start.is_none(),
            Some(Placement::Session) => p.start.is_some(),
            Some(Placement::Upcoming) => self.upcoming(i, p, d),
            _ => true,
        }
    }

    /// Evaluate all predicates on the same occurrence. A finished Monday
    /// session never makes an open Wednesday session a finished match.
    fn matching_days(&self, q: &Query<'_>, i: &Item, p: &Plan) -> Vec<NaiveDate> {
        if q.f.missed == Some(true) && (i.done || p.finished || i.event || p.routine()) {
            return vec![];
        }
        let mut days = if let Some(range) = q.range {
            let mut from = range.from.max(p.day);
            if q.f.missed == Some(true) {
                let Some(day) = self.next_unsettled(i, from) else {
                    return vec![];
                };
                from = day;
            }
            time::occurrences(p, from, range.to)
        } else if q.f.placement == Some(Placement::Upcoming) {
            self.next_open(i, p).into_iter().collect()
        } else if q.f.missed == Some(true) {
            self.first_missed(i, p).into_iter().collect()
        } else if q.f.missed == Some(false) && p.repeat.is_some() {
            self.non_missed(i, p, q.f.status).into_iter().collect()
        } else {
            time::next_occurrence(p, p.day).into_iter().collect()
        };
        days.retain(|d| self.matches_plan(q, i, p, *d, false));
        days
    }

    fn source_matches(&self, q: &Query<'_>, i: &Item) -> bool {
        if !q.needs_plan() {
            return q.status(i.done) && q.f.recurring.is_none_or(|b| b == i.recurring());
        }
        i.plans
            .iter()
            .any(|p| !self.matching_days(q, i, p).is_empty())
    }

    fn matches_text(
        &self,
        q: &Query<'_>,
        i: &Item,
        p: Option<&Plan>,
        d: Option<NaiveDate>,
        extra: &str,
    ) -> bool {
        if q.text.is_empty() {
            return true;
        }
        let mut fields = vec![i.title.clone(), extra.to_owned()];
        if self.ctx.can("list_lists")
            && let Some(l) = self.lists.get(&i.list)
        {
            fields.push(l.name.clone())
        }
        if self.ctx.can("list_tags") {
            fields.extend(
                i.tags
                    .iter()
                    .filter_map(|id| self.tags.get(id))
                    .map(|t| format!("#{}", t.name)),
            );
        }
        if i.focus {
            fields.push("starred".into());
        }
        if i.event {
            fields.extend([
                i.notes.clone(),
                i.url.clone(),
                "event appointment meeting".into(),
            ]);
        } else if self.ctx.can("list_tasks") {
            fields.extend([i.notes.clone(), i.url.clone()]);
            fields.extend(i.checklist.iter().map(|s| s.title.clone()));
            let done = match (p, d) {
                (Some(p), Some(day)) => self.placement_done(i, p, day, q.f.layout),
                _ => i.done,
            };
            fields.push(if done { "done completed" } else { "open" }.into());
            if self.overdue(i) {
                fields.push("overdue".into())
            }
            if let Some(d) = i.due {
                fields.push(format!("due {d}"))
            }
            if let Some(rule) = i.due_repeat {
                fields.push(format!("repeats {}", rule.name()))
            }
            // A list-wide setting is a fact about the list.
            if i.keep_on_list || self.ctx.can("list_lists") && self.kept(i) {
                fields.push("kept on list".into())
            }
            if self.ctx.can("list_sessions") && self.ctx.can("get_day_list") {
                fields.push(
                    if i.plans.is_empty() {
                        "unscheduled"
                    } else {
                        "scheduled"
                    }
                    .into(),
                );
            }
        }
        if let Some(p) = p {
            let day = d.unwrap_or(p.day);
            if !i.event {
                fields.push(
                    if p.start.is_some() {
                        "work session time block"
                    } else {
                        "day list"
                    }
                    .into(),
                );
            }
            fields.push(day.to_string());
            if let Some(s) = p.start {
                fields.push(window::clock(s))
            }
            if let Some(rule) = &p.repeat {
                fields.push(rule.clone())
            }
            if p.routine() {
                fields.push("routine".into())
            }
            if self.ctx.can("list_tasks") && self.missed(i, p, day) {
                fields.push("missed".into())
            }
        }
        q.text_matches(&fields.join(" "))
    }

    pub fn query(&self, name: &str, f: ViewQuery, w: &Window) -> Result<Page<Row>> {
        let mut q = self.prepare(name, f)?;
        if q.f.layout == Some(Layout::Missed) && q.range.is_none() {
            // Today includes earlier unfinished work, however old it is.
            // Only permitted sources may influence the reported date range.
            let from = self
                .data
                .items
                .iter()
                .filter(|i| !i.event && !i.done && self.matches_item(&q, i))
                .flat_map(|i| &i.plans)
                .filter(|p| {
                    !p.finished
                        && !p.routine()
                        && q.kinds.contains(&if p.start.is_some() {
                            Kind::Session
                        } else {
                            Kind::DayEntry
                        })
                })
                .map(|p| p.day)
                .fold(self.today, NaiveDate::min);
            q.range = Some(Range {
                from,
                to: self.today,
            });
        }
        let mut hits = Vec::new();
        if !q.item_filters() {
            for kind in [Kind::List, Kind::Tag, Kind::View] {
                if !q.kinds.contains(&kind) {
                    continue;
                }
                for row in self.metadata(kind) {
                    let mut key = if kind == Kind::Tag {
                        format!("#{}", row.title)
                    } else {
                        row.title.clone()
                    };
                    // Command-K also searches the list and tag names in a
                    // view's definition. Only index labels visible in this row.
                    if let Some(view) = &row.view {
                        for label in [&view.lists, &view.exclude_lists]
                            .into_iter()
                            .flatten()
                            .flatten()
                        {
                            key.push(' ');
                            key.push_str(&label.name);
                        }
                        for tag in [&view.tags_all, &view.tags_any, &view.tags_none]
                            .into_iter()
                            .flatten()
                            .flatten()
                        {
                            key.push_str(" #");
                            key.push_str(&tag.name);
                        }
                        view.describe(&mut key);
                    }
                    if q.text_matches(&key) {
                        hits.push(Hit::Other(Box::new(row)))
                    }
                }
            }
        }
        for item in &self.data.items {
            if q.f.missed == Some(true) && (item.done || item.event) || !self.matches_item(&q, item)
            {
                continue;
            }
            let entity = if item.event { Kind::Event } else { Kind::Task };
            let source_event = item.event && q.range.is_none();
            if (!item.event || source_event)
                && q.kinds.contains(&entity)
                && self.source_matches(&q, item)
                && (self.matches_text(&q, item, None, None, "")
                    || (source_event
                        && item
                            .plans
                            .iter()
                            .any(|p| self.matches_text(&q, item, Some(p), None, ""))))
            {
                hits.push(Hit::Item(item))
            }
            if source_event {
                continue;
            }
            if q.kinds.contains(&Kind::Completion)
                && !q.f.schedule_filters()
                && q.f.recurring.is_none_or(|b| b == item.recurring())
                && q.status(item.done)
            {
                hits.extend(
                    item.completions
                        .iter()
                        .filter(|c| {
                            q.range
                                .is_none_or(|r| (r.from..=r.to).contains(&c.completed_on))
                        })
                        .filter(|c| {
                            let extra = format!("completed {} due {}", c.completed_on, c.due);
                            self.matches_text(&q, item, None, None, &extra)
                        })
                        .map(|c| Hit::Completion(item, c)),
                );
            }
            for p in &item.plans {
                if !q.kinds.contains(&Kind::of(item, p)) {
                    continue;
                }
                for day in self.matching_days(&q, item, p) {
                    let occurrence = q.expanded().then_some(day);
                    let on = occurrence.or_else(|| p.repeat.is_none().then_some(day));
                    if self.matches_text(&q, item, Some(p), on, "") {
                        hits.push(Hit::Plan(item, p, occurrence));
                    }
                }
            }
        }
        if q.kinds.contains(&Kind::Reminder) {
            self.add_alarms(&q, &mut hits)?;
        }
        if q.f.layout == Some(Layout::Agenda)
            && q.kinds.contains(&Kind::DayEntry)
            && q.kinds.contains(&Kind::Session)
        {
            // Only a matching, visible occurrence replaces its Day list row.
            // Do this before paging so the two can never straddle a cursor.
            let scheduled: HashSet<_> = hits
                .iter()
                .filter_map(|hit| match hit {
                    Hit::Plan(i, p, Some(day)) if !i.event && p.start.is_some() => {
                        Some((i.id, *day))
                    }
                    _ => None,
                })
                .collect();
            hits.retain(|hit| {
                !matches!(hit, Hit::Plan(i, p, Some(day))
                    if p.start.is_none() && scheduled.contains(&(i.id, *day)))
            });
        }
        // Filter agenda rows after replacing Day entries. Otherwise finishing
        // a session would put its untimed entry back under Open.
        if q.f.layout == Some(Layout::Agenda) && q.f.status.is_some() {
            hits.retain(|hit| {
                matches!(hit, Hit::Plan(i, p, Some(day))
                if q.status(self.placement_done(i, p, *day, q.f.layout)))
            });
        }
        hits.sort_by_cached_key(|hit| hit.order(self, &q));
        if q.f.descending && !q.ranked() {
            hits.reverse()
        }
        Ok(w.page(
            hits,
            self.data.zone().to_string(),
            q.range,
            self.excluded(),
            |hit| match hit {
                Hit::Item(i) => self.item(i),
                Hit::Plan(i, p, d) => self.placement(i, p, d, q.f.layout),
                Hit::Completion(i, c) => self.completion(i, c),
                Hit::Alarm(_, r) | Hit::Other(r) => *r,
            },
        ))
    }

    fn add_alarms(&self, q: &Query<'_>, hits: &mut Vec<Hit<'a>>) -> Result<()> {
        let zone = self.data.zone();
        let r = q.range.unwrap_or(Range {
            from: self.today,
            to: self.today + Days::new(29),
        });
        let first = time::resolve(zone, r.from, 0);
        let last = time::resolve(zone, r.to, 1440) - Duration::milliseconds(1);
        for a in time::alarms(self.data, first, last) {
            if !self.permitted_alarm(&a) {
                continue;
            }
            let Some(i) = self.items.get(&a.item_id) else {
                continue;
            };
            if !self.matches_item(q, i) {
                continue;
            }
            if let Some((l, r)) = q.interval {
                let moment = DateTime::from_timestamp_millis(a.at)
                    .ok_or_else(|| Error::invalid("Invalid alert time"))?
                    .with_timezone(&zone);
                let min = moment.hour() as i32 * 60 + moment.minute() as i32;
                if !(l..r).contains(&min) {
                    continue;
                }
            }
            let plan = a.plan_id.and_then(|id| i.plans.iter().find(|p| p.id == id));
            if let Some(p) = plan {
                if !self.matches_plan(q, i, p, a.day, true) {
                    continue;
                }
            } else if q.f.plan_id.is_some()
                || q.f.missed.is_some()
                || q.f.session_status.is_some()
                || q.f.recurring.is_some_and(|b| b != i.due_repeat.is_some())
                || !q.status(i.done)
                || matches!(
                    q.f.placement,
                    Some(Placement::Day | Placement::Session | Placement::Upcoming)
                )
            {
                continue;
            }
            if !self.matches_text(q, i, plan, Some(a.day), &a.body) {
                continue;
            }
            hits.push(Hit::Alarm(i, Box::new(self.trigger(a)?)));
        }
        Ok(())
    }
}

impl Filter {
    fn schedule_filters(&self) -> bool {
        self.plan_id.is_some()
            || self.missed.is_some()
            || self.session_status.is_some()
            || self.placement.is_some()
            || self.start.is_some()
            || self.end.is_some()
    }
}

impl Query<'_> {
    /// These sorts leave missing values last and ties in manual order, so
    /// `descending` applies to the value alone.
    fn ranked(&self) -> bool {
        matches!(self.sort, Sort::Due | Sort::Starred | Sort::Created)
    }
    fn status(&self, done: bool) -> bool {
        self.f
            .status
            .is_none_or(|s| (s == Status::Completed) == done)
    }
    /// A representative occurrence also has its own completion status.
    fn expanded(&self) -> bool {
        self.range.is_some()
            || self.f.missed.is_some()
            || self.f.placement == Some(Placement::Upcoming)
    }
    fn needs_plan(&self) -> bool {
        self.range.is_some()
            || self.f.plan_id.is_some()
            || self.f.missed.is_some()
            || self.f.session_status.is_some()
            || self.interval.is_some()
            || matches!(
                self.f.placement,
                Some(Placement::Day | Placement::Session | Placement::Upcoming)
            )
    }
    fn item_filters(&self) -> bool {
        let f = &self.f;
        self.needs_plan()
            || self.view.is_some()
            || self.list.is_some()
            || f.item_id.is_some()
            || f.starred.is_some()
            || f.keep_on_list.is_some()
            || f.status.is_some()
            || f.checklist.is_some()
            || f.estimate.active()
            || f.placement.is_some()
            || f.recurring.is_some()
            || f.has_due.is_some()
            || f.overdue.is_some()
            || f.untagged.is_some()
            || self.url.is_some()
            || self.due_from.is_some()
            || self.due_to.is_some()
            || !self.any.is_empty()
            || !self.all.is_empty()
            || !self.none.is_empty()
    }
    fn text_matches(&self, value: &str) -> bool {
        let s = fold(value);
        self.text.iter().all(|term| match term.as_str() {
            "scheduled" | "unscheduled" => s.split_whitespace().any(|word| word == term),
            _ => s.contains(term),
        })
    }
}

// Delay copying notes, schedules and linked data until after pagination.
enum Hit<'a> {
    Item(&'a Item),
    Plan(&'a Item, &'a Plan, Option<NaiveDate>),
    Completion(&'a Item, &'a Completion),
    /// A reminder with the task or appointment it belongs to.
    Alarm(&'a Item, Box<Row>),
    Other(Box<Row>),
}
#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum SortValue {
    Position(i64, i64),
    Ranked(i64, i64, i64),
    Text(String),
    Time(i64, bool, i64),
}
impl Hit<'_> {
    fn order(&self, c: &Catalog<'_>, q: &Query<'_>) -> (Option<Kind>, SortValue, String) {
        let (kind, title, id, item, p, d) = match self {
            Self::Item(i) => (
                if i.event { Kind::Event } else { Kind::Task },
                i.title.as_str(),
                i.id.to_string(),
                Some(*i),
                None,
                None,
            ),
            Self::Plan(i, p, d) => (
                Kind::of(i, p),
                i.title.as_str(),
                format!("{}@{}", p.id, d.unwrap_or(p.day)),
                Some(*i),
                Some(*p),
                *d,
            ),
            Self::Completion(i, c) => (
                Kind::Completion,
                i.title.as_str(),
                c.id.to_string(),
                Some(*i),
                None,
                None,
            ),
            Self::Alarm(i, r) => (r.kind, r.title.as_str(), r.id.clone(), Some(*i), None, None),
            Self::Other(r) => (r.kind, r.title.as_str(), r.id.clone(), None, None, None),
        };
        let sort = if q.sort == Sort::Kind {
            match kind {
                Kind::Task | Kind::List => Sort::Manual,
                Kind::Tag | Kind::View => Sort::Title,
                _ => Sort::Time,
            }
        } else {
            q.sort
        };
        let alert = |r: &Row| {
            r.reminder
                .as_ref()
                .map_or(i64::MAX, |a| a.at.timestamp_millis())
        };
        let manual = || {
            let order = match self {
                Self::Item(i) => i.order,
                Self::Plan(_, p, day) => p.order_on(day.unwrap_or(p.day)),
                // A task's position belongs to the task. Without that grant a
                // time this reader can see settles ties instead.
                Self::Completion(i, _) | Self::Alarm(i, _) if c.ctx.can("list_tasks") => i.order,
                Self::Completion(_, entry) => entry.completed_on.to_epoch_days().into(),
                Self::Alarm(_, r) => alert(r),
                Self::Other(r) => r.order.unwrap_or_default(),
            };
            // Day entries are ordered across home lists within each date.
            if let Self::Plan(_, p, day) = self
                && p.start.is_none()
            {
                return (i64::from(day.unwrap_or(p.day).to_epoch_days()), order);
            }
            let list = if c.ctx.can("list_lists") {
                item.and_then(|i| c.lists.get(&i.list))
                    .map_or(0, |l| l.order)
            } else {
                0
            };
            (list, order)
        };
        let ranked = |value: Option<i64>| {
            let (list, order) = manual();
            let value = value.map_or(i64::MAX, |v| if q.f.descending { -v } else { v });
            SortValue::Ranked(value, list, order)
        };
        let key = match sort {
            Sort::Time if let Self::Completion(_, entry) = self => {
                let at = |day| time::resolve(c.data.zone(), day, 0).timestamp_millis();
                SortValue::Time(at(entry.completed_on), false, at(entry.due))
            }
            Sort::Title => SortValue::Text(fold(title)),
            Sort::Manual => {
                let (list, order) = manual();
                SortValue::Position(list, order)
            }
            Sort::Due if let Self::Completion(_, entry) = self => {
                ranked(Some(i64::from(entry.due.to_epoch_days())))
            }
            Sort::Due => ranked(
                item.and_then(|i| i.due)
                    .map(|due| i64::from(due.to_epoch_days())),
            ),
            Sort::Starred => ranked(item.map(|i| i64::from(!i.focus))),
            Sort::Created => ranked(
                item.and_then(|i| i.created_at)
                    .map(|at| at.timestamp_millis()),
            ),
            _ if let Self::Alarm(_, r) = self => SortValue::Time(alert(r), false, 0),
            _ => {
                let plan = p.or_else(|| {
                    item.filter(|i| {
                        i.event || c.ctx.can("list_sessions") && c.ctx.can("get_day_list")
                    })?
                    .plans
                    .iter()
                    .min_by_key(|s| (s.day, s.start))
                });
                if let Some(p) = plan {
                    let day = d.unwrap_or(p.day);
                    let t = time::resolve(c.data.zone(), day, p.start.unwrap_or_default())
                        .timestamp_millis();
                    SortValue::Time(
                        if p.start.is_none() {
                            t.saturating_sub(1)
                        } else {
                            t
                        },
                        p.start.is_none()
                            && q.open_first
                            && item.is_some_and(|i| c.placement_done(i, p, day, q.f.layout)),
                        p.order_on(day),
                    )
                } else {
                    SortValue::Time(i64::MAX, false, 0)
                }
            }
        };
        ((q.sort == Sort::Kind).then_some(kind), key, id)
    }
}
