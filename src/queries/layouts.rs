//! get_view publishes the same definitions used to resolve query_view.
use super::contracts::*;

impl Layout {
    pub const ALL: [Self; 6] = [
        Self::Tasks,
        Self::Agenda,
        Self::Calendar,
        Self::DayList,
        Self::Overdue,
        Self::Missed,
    ];

    pub fn default_for(dated: bool) -> Self {
        if dated { Self::Agenda } else { Self::Tasks }
    }

    pub fn rule(self, combined_lists: bool, task_status: bool) -> LayoutRule {
        use DateRule::*;
        use OrderKey::*;
        let (kinds, grouping, sort, order, date_rule) = match self {
            Self::Tasks => {
                let (groups, order) = if combined_lists {
                    (vec![Group::HomeList], vec![ListOrder, TaskOrder, Id])
                } else {
                    (vec![], vec![TaskOrder, Id])
                };
                (vec![Kind::Task], groups, Sort::Manual, order, Unfiltered)
            }
            Self::Overdue => {
                let order = if combined_lists {
                    vec![Due, ListOrder, TaskOrder, Id]
                } else {
                    vec![Due, TaskOrder, Id]
                };
                (
                    vec![Kind::Task],
                    vec![Group::Deadline],
                    Sort::Due,
                    order,
                    Unfiltered,
                )
            }
            Self::DayList => (
                vec![Kind::DayEntry],
                vec![Group::Day],
                Sort::Time,
                vec![Day, PlanOrder, Id],
                Today,
            ),
            Self::Agenda | Self::Calendar | Self::Missed => {
                let mut order = vec![Day, UntimedFirst];
                if self == Self::Agenda && task_status {
                    order.push(OpenDayEntriesFirst);
                }
                order.extend([Start, PlanOrder, Id]);
                let mut kinds = vec![Kind::DayEntry, Kind::Session];
                let dates = if self == Self::Missed {
                    HistoryThroughToday
                } else {
                    kinds.push(Kind::Event);
                    Today
                };
                (
                    kinds,
                    vec![Group::Day, Group::UntimedOrTimed],
                    Sort::Time,
                    order,
                    dates,
                )
            }
        };
        LayoutRule {
            layout: self,
            kinds,
            grouping,
            sort,
            order,
            date_rule,
        }
    }
}
