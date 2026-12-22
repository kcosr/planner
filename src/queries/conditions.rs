//! Conditions that depend on today's date or the current plan. A saved view
//! stores the rule, never its results, so every read uses the owner's clock.
//! web/src/viewRules.ts applies the same rules in the interface.
use super::*;
use crate::{
    model::{Item, Plan, View},
    time,
};
use chrono::Days;
use records::ContextView;

impl ViewInfo {
    /// The words shown beside a saved view, so both searches find the same ones.
    pub fn describe(&self, out: &mut String) {
        for (active, words) in [
            (self.focus, " starred only"),
            (self.overdue, " overdue"),
            (self.no_upcoming, " no upcoming plan"),
            (self.untagged, " untagged"),
            (self.recurring, " recurring"),
        ] {
            if active {
                out.push_str(words);
            }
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

    pub fn upcoming(&self, i: &Item, p: &Plan, day: NaiveDate) -> bool {
        !i.done
            && !p.finished
            && !time::missed(self.data, i, p, day, self.now)
            && p.start
                .is_none_or(|s| time::bounds(self.data.zone(), day, s, p.minutes).1 > self.now)
    }

    pub fn next_open(&self, i: &Item, p: &Plan) -> Option<NaiveDate> {
        if i.done || p.finished {
            return None;
        }
        // Yesterday's session can still be running when the clocks change.
        let from = self.today.pred_opt().unwrap_or(self.today);
        let mut day = time::next_occurrence(p, from)?;
        while !self.upcoming(i, p, day) {
            day = time::next_occurrence(p, day.succ_opt()?)?;
        }
        Some(day)
    }

    pub fn no_upcoming(&self, i: &Item) -> bool {
        !i.plans.iter().any(|p| self.next_open(i, p).is_some())
    }

    /// Kept individually or through its home list.
    pub fn kept(&self, i: &Item) -> bool {
        !i.event && (i.keep_on_list || self.lists.get(&i.list).is_some_and(|l| l.keep_on_list))
    }

    /// Deadline choices widen each other because a single deadline can never be
    /// both past and upcoming.
    fn deadline(&self, v: &View, i: &Item) -> bool {
        v.overdue && self.overdue(i)
            || v.due_within_days.is_some_and(|days| {
                let last = self.today + Days::new(days.into());
                !time::due_dates(i, self.today, last).is_empty()
            })
    }

    pub fn in_view(&self, v: &ContextView, i: &Item) -> bool {
        let view = &v.view;
        // Deadlines to meet and plans to make belong to open tasks.
        let open_task = !i.event && !i.done;
        v.includes(i)
            && (!view.has_deadline() || open_task && self.deadline(view, i))
            && (!view.no_upcoming || open_task && self.no_upcoming(i))
            && (!view.untagged || i.tags.is_empty())
            && (!view.recurring || time::recurring(i))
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
        if view.has_deadline() || view.no_upcoming || view.recurring && !events {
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
