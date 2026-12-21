//! Relative dates, query clocks and continuation. These cursors are deliberately
//! independent of change-stream positions and never stand in for authorization.
use super::{Kind, Page};
use crate::{
    model::{Error, Result},
    registry::Context,
};
use chrono::{DateTime, Datelike, Days, NaiveDate, Utc};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub(super) struct Window {
    pub now: DateTime<Utc>,
    offset: usize,
    limit: usize,
    key: Sha256,
}
impl Window {
    pub fn parse(
        name: &str,
        args: Value,
        ctx: &Context,
        limit: Option<usize>,
        cursor: Option<&str>,
    ) -> Result<Self> {
        let mut query = args;
        let obj = query
            .as_object_mut()
            .ok_or_else(|| Error::invalid("Expected an object"))?;
        let limit = limit.unwrap_or(50);
        obj.remove("limit");
        if !(1..=500).contains(&limit) {
            return Err(Error::invalid("Use a limit of 1 to 500"));
        }
        obj.remove("cursor");
        query.sort_all_objects();
        let mut key = Sha256::new();
        key.update(
            json!([
                crate::registry::CATALOG_VERSION,
                name,
                query,
                ctx.epoch,
                ctx.seq,
                ctx.grants
            ])
            .to_string(),
        );
        let mut w = Window {
            now: ctx.now,
            offset: 0,
            limit,
            key,
        };
        if let Some(c) = cursor {
            let stale = || {
                Error::new(
                    "stale_cursor",
                    "Restart this query without cursor. The data, permissions, or filters changed, or the cursor is invalid.",
                )
            };
            let mut parts = c.split('.');
            w.offset = parts
                .next()
                .and_then(|v| v.parse().ok())
                .ok_or_else(stale)?;
            let seconds = parts
                .next()
                .and_then(|v| v.parse().ok())
                .ok_or_else(stale)?;
            let nanos = parts
                .next()
                .and_then(|v| v.parse().ok())
                .ok_or_else(stale)?;
            w.now = DateTime::from_timestamp(seconds, nanos).ok_or_else(stale)?;
            if w.token(w.offset) != c {
                return Err(stale());
            }
        }
        Ok(w)
    }
    fn token(&self, offset: usize) -> String {
        let prefix = format!(
            "{offset}.{}.{}",
            self.now.timestamp(),
            self.now.timestamp_subsec_nanos()
        );
        let hash = self.key.clone().chain_update(prefix.as_bytes()).finalize();
        format!("{prefix}.{}", hex::encode(hash))
    }
    pub fn page<T, U>(
        &self,
        items: Vec<T>,
        zone: String,
        range: Option<Range>,
        excluded: Vec<Kind>,
        map: impl Fn(T) -> U,
    ) -> Page<U> {
        let after = self.offset.saturating_add(self.limit);
        let next_cursor = (after < items.len()).then(|| self.token(after));
        Page {
            rows: items
                .into_iter()
                .skip(self.offset)
                .take(self.limit)
                .map(map)
                .collect(),
            next_cursor,
            zone,
            as_of: self.now,
            from: range.map(|r| r.from),
            to: range.map(|r| r.to),
            excluded,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct Range {
    pub from: NaiveDate,
    pub to: NaiveDate,
}
impl Range {
    pub fn day(day: NaiveDate) -> Self {
        Self { from: day, to: day }
    }
    pub fn of(
        date: Option<&str>,
        from: Option<&str>,
        to: Option<&str>,
        today: NaiveDate,
    ) -> Result<Option<Self>> {
        let r = match (date, from, to) {
            (None, None, None) => return Ok(None),
            (Some("this_week" | "next_week" | "last_week"), None, None) => {
                let offset = match date {
                    Some("last_week") => -7,
                    Some("next_week") => 7,
                    _ => 0,
                };
                let from = today
                    + chrono::Duration::days(
                        offset - i64::from(today.weekday().num_days_from_monday()),
                    );
                Self {
                    from,
                    to: from + Days::new(6),
                }
            }
            (Some(day), None, None) => Self::day(parse_day(day, today)?),
            (None, Some(first), Some(last)) => Self {
                from: parse_day(first, today)?,
                to: parse_day(last, today)?,
            },
            _ => return Err(Error::invalid("Use date, or both from and to")),
        };
        if r.to < r.from {
            return Err(Error::invalid("The end precedes the start"));
        }
        if (r.to - r.from).num_days() >= 366 {
            return Err(Error::invalid(
                "Expand up to 366 days at a time. Continue from the following day.",
            ));
        }
        Ok(Some(r))
    }
}

pub(super) fn parse_day(value: &str, today: NaiveDate) -> Result<NaiveDate> {
    match value {
        "today" => Ok(today),
        "tomorrow" => Ok(today + Days::new(1)),
        "yesterday" => Ok(today - Days::new(1)),
        _ => value
            .parse::<NaiveDate>()
            .ok()
            .filter(|d| (1..=9999).contains(&d.year()) && d.to_string() == value)
            .ok_or_else(|| Error::invalid("Use YYYY-MM-DD, yesterday, today or tomorrow")),
    }
}
pub(super) fn minutes(value: &str, end: bool) -> Result<i32> {
    if end && value == "24:00" {
        return Ok(1440);
    }
    crate::time::clock(value).ok_or_else(|| Error::invalid("Use HH:MM in the Planner time zone"))
}
pub(super) fn hours(start: &str, end: &str) -> Result<(i32, i32)> {
    let pair = (minutes(start, false)?, minutes(end, true)?);
    if pair.0 >= pair.1 {
        return Err(Error::invalid("End time must be after start time"));
    }
    Ok(pair)
}
pub(super) fn clock(t: i32) -> String {
    format!("{:02}:{:02}", t / 60, t % 60)
}
