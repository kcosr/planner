//! Conditions that depend on today's date or the current plan. A saved view
//! stores the rule, never its results, so every read uses the owner's clock.
//! web/src/viewRules.ts applies the same rules in the interface.
use super::*;
use crate::{
    model::{Item, Plan},
    time,
};
use records::ContextView;

impl ViewInfo {
    /// The words shown beside a saved view, so both searches find the same ones.
    pub fn describe(&self, out: &mut String) {
        for (active, words) in [
            (self.focus, " starred only"),
            (self.overdue, " overdue"),
            (self.no_upcoming, " no upcoming plan"),
            (self.has_time_slot == Some(true), " has time slot"),
            (self.has_time_slot == Some(false), " no time slot"),
            (self.untagged, " untagged"),
            (self.recurring, " recurring"),
            (self.estimate.missing, " no estimate"),
        ] {
            if active {
                out.push_str(words);
            }
        }
        match (self.estimate.min, self.estimate.max) {
            (Some(min), Some(max)) if min == max => out.push_str(&format!(" {min} min")),
            (Some(min), Some(max)) => out.push_str(&format!(" {min}–{max} min")),
            (Some(1), None) => out.push_str(" has estimate"),
            (Some(min), None) => out.push_str(&format!(" {min} min or more")),
            (None, Some(max)) => out.push_str(&format!(" {max} min or less")),
            (None, None) => {}
        }
        match self.due_within_days {
            Some(0) => out.push_str(" due today"),
            Some(1) => out.push_str(" due within 1 day"),
            Some(days) => out.push_str(&format!(" due within {days} days")),
            None => {}
        }
    }
}

impl Catalog<'_> {
    pub fn overdue(&self, i: &Item) -> bool {
        !i.done && i.due.is_some_and(|due| due < self.today)
    }

    pub fn done_on(&self, i: &Item, day: NaiveDate) -> bool {
        i.done || self.history(i).is_some_and(|h| h.contains(day))
    }

    // On Agenda a session stands in for the same date's hidden Day row.
    // Its task check follows that routine, independently of session.finished.
    pub fn placement_done(
        &self,
        i: &Item,
        p: &Plan,
        day: NaiveDate,
        layout: Option<Layout>,
    ) -> bool {
        p.routine() && p.finished
            || self.done_on(i, day)
            || (layout == Some(Layout::Agenda)
                && !i.event
                && p.start.is_some()
                && self.routine_checked(i.id, day))
    }

    pub fn next_unsettled(&self, i: &Item, from: NaiveDate) -> Option<NaiveDate> {
        self.history(i)
            .map_or(Some(from), |h| h.next_unsettled(from))
    }

    pub fn missed(&self, i: &Item, p: &Plan, day: NaiveDate) -> bool {
        !i.event
            && !p.routine()
            && !p.finished
            && !self.done_on(i, day)
            && time::ended(self.data, p, day, self.now)
    }

    pub fn upcoming(&self, i: &Item, p: &Plan, day: NaiveDate) -> bool {
        !self.done_on(i, day) && !p.finished && !time::ended(self.data, p, day, self.now)
    }

    pub fn next_open(&self, i: &Item, p: &Plan) -> Option<NaiveDate> {
        time::next_open(self.data, i, p, self.now, self.history(i))
    }

    // Earlier dates in a series can be settled when a later one was missed.
    // Skip each settled stretch at once instead of testing every occurrence.
    fn first_unsettled(&self, i: &Item, p: &Plan) -> Option<NaiveDate> {
        let mut from = p.day;
        loop {
            let day = time::next_occurrence(p, from)?;
            from = self.next_unsettled(i, day)?;
            if from == day {
                return Some(day);
            }
        }
    }

    // A past slot still belongs to the task until the occurrence is settled.
    pub fn unfinished_slot(&self, i: &Item) -> bool {
        !i.done
            && i.plans
                .iter()
                .any(|p| p.start.is_some() && !p.finished && self.first_unsettled(i, p).is_some())
    }

    pub fn first_missed(&self, i: &Item, p: &Plan) -> Option<NaiveDate> {
        self.first_unsettled(i, p)
            .filter(|day| self.missed(i, p, *day))
    }

    // A non-missed series may have no future occurrence at all. Prefer
    // upcoming work, then look for a date settled by completion history.
    pub fn non_missed(&self, i: &Item, p: &Plan, status: Option<Status>) -> Option<NaiveDate> {
        let first = time::next_occurrence(p, p.day)?;
        if i.done || p.finished {
            return Some(first);
        }
        if status != Some(Status::Completed)
            && let Some(open) = self.next_open(i, p)
        {
            return Some(open);
        }
        // A past routine can be unchecked even when the series has ended.
        // It is never part of the missed-work backlog.
        if status == Some(Status::Open) {
            return if p.routine() {
                self.first_unsettled(i, p)
            } else {
                None
            };
        }
        if (p.routine() && status.is_none()) || self.done_on(i, first) {
            return Some(first);
        }
        // Beyond the first open date only individual deadlines can be settled.
        self.history(i)?
            .deadlines()
            .filter(|d| *d > first && time::occurs(p, *d))
            .min()
    }

    pub fn no_upcoming(&self, i: &Item) -> bool {
        !i.plans.iter().any(|p| self.next_open(i, p).is_some())
    }

    /// Kept individually or through its home list.
    pub fn kept(&self, i: &Item) -> bool {
        !i.event && (i.keep_on_list || self.lists.get(&i.list).is_some_and(|l| l.keep_on_list))
    }

    pub fn in_view(&self, v: &ContextView, i: &Item) -> bool {
        let view = &v.view;
        // Deadlines to meet and plans to make belong to open tasks.
        let open_task = !i.event && !i.done;
        v.includes(i)
            && view.estimate.matches(i)
            && (!view.has_deadline() || open_task && time::deadline_matches(view, i, self.today))
            && (!view.no_upcoming || open_task && self.no_upcoming(i))
            && (!view.untagged || i.tags.is_empty())
            && (!view.recurring || i.recurring())
    }

    /// A condition reveals the same facts as the matching direct filter. An
    /// upcoming plan of a completed task doesn't count, so `no_upcoming` also
    /// tells completed tasks from open ones.
    pub fn view_grants(&self, v: &ContextView, kinds: &[Kind]) -> Result<()> {
        let view = &v.view;
        let events = kinds.iter().all(|k| *k == Kind::Event);
        if view.list_ids().next().is_some() {
            self.ctx.require("list_lists")?
        }
        if view.untagged || view.tag_ids().next().is_some() {
            self.ctx.require("list_tags")?
        }
        if view.has_deadline()
            || view.no_upcoming
            || view.estimate.active()
            || view.recurring && !events
        {
            self.ctx.require("list_tasks")?
        }
        if v.unscheduled || view.no_upcoming || view.recurring && !events {
            self.need_placement_grants()?
        }
        Ok(())
    }

    pub fn need_placement_grants(&self) -> Result<()> {
        self.ctx.require("get_day_list")?;
        self.ctx.require("list_sessions")
    }
}
