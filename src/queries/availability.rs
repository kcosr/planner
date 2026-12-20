use super::*;
use crate::time;
use chrono::{Days, Duration, Timelike};
use window::clock;
use window::hours;
impl Catalog<'_> {
    pub(super) fn openings(&self, f: Availability, w: &Window) -> Result<Page<Opening>> {
        self.ctx.require("list_events")?;
        self.ctx.require("list_sessions")?;
        if !(1..=1440).contains(&f.minutes) {
            return Err(Error::invalid("Choose a duration from 1 to 1440 minutes"));
        }
        let range = Range::of(
            f.date.as_deref(),
            f.from.as_deref(),
            f.to.as_deref(),
            self.today,
        )?
        .unwrap_or_else(|| Range::day(self.today));
        let (left, right) = hours(
            f.start.as_deref().unwrap_or("09:00"),
            f.end.as_deref().unwrap_or("17:00"),
        )?;
        let zone = self.data.zone();
        let mut openings = Vec::new();
        let mut busy = Vec::new();
        for p in self.data.items.iter().flat_map(|i| &i.plans) {
            let Some(start) = p.start else { continue };
            for day in time::occurrences(p, range.from - Days::new(1), range.to + Days::new(1)) {
                busy.push(time::bounds(zone, day, start, p.minutes));
            }
        }
        busy.sort_unstable();
        for day in range.from.iter_days().take_while(|day| *day <= range.to) {
            if day < self.today {
                continue;
            }
            let end = time::resolve(zone, day, right);
            let mut cursor = left;
            if day == self.today {
                let local = self.now.with_timezone(&zone);
                let min = local.hour() as i32 * 60 + local.minute() as i32;
                cursor = left.max((min / 15 + 1) * 15);
            }
            // Walk civil candidate times, comparing elapsed UTC intervals. Never
            // suggest a nonexistent local start in a skipped hour.
            while cursor + f.minutes <= right {
                let (a, b) = time::bounds(zone, day, cursor, f.minutes);
                let local = a.with_timezone(&zone);
                if a < self.now
                    || b > end
                    || local.date_naive() != day
                    || local.hour() as i32 * 60 + local.minute() as i32 != cursor
                {
                    cursor += 1;
                    continue;
                }
                let first = busy.partition_point(|(s, _)| *s <= a - Duration::days(1));
                let next = busy[first..].iter().find(|(_, e)| *e > a);
                if next.is_none_or(|(s, _)| *s >= b) {
                    let local_end = b.with_timezone(&zone);
                    openings.push(Opening {
                        day,
                        start: clock(cursor),
                        end: if local_end.date_naive() > day {
                            "24:00".into()
                        } else {
                            local_end.format("%H:%M").to_string()
                        },
                        starts_at: a,
                        ends_at: b,
                    });
                }
                let Some((_, e)) = next else { break };
                if *e >= end {
                    break;
                }
                // A three-hour event starting at midnight may end at 02:00
                // after a repeated hour. Advance by the actual local end.
                let after = e.with_timezone(&zone);
                cursor = (after.hour() as i32 * 60 + after.minute() as i32).max(cursor + 1);
            }
        }
        Ok(w.page(
            openings,
            zone.to_string(),
            Some(range),
            self.excluded(),
            |o| o,
        ))
    }
}
