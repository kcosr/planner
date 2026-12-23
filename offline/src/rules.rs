//! One owner edit against a scratch copy of the working plan. Device
//! preferences are flat on the phone and scoped in the server domain.
use crate::{
    batch,
    changes::{self, stamp_row},
    commands,
    model::{Data, Error, Result, normalize},
    registry::{Context, input},
    time,
};
use chrono::{DateTime, Utc};
use serde_json::Value;
use std::collections::HashMap;
use uuid::Uuid;

pub(crate) fn scoped(
    base: &Data,
    device: Uuid,
    edit: impl FnOnce(&mut Data) -> Result<()>,
) -> Result<Data> {
    let mut data = base.clone();
    let prefix = format!("device/{device}/");
    let settings = std::mem::take(&mut data.settings);
    for (key, value) in settings {
        if key.starts_with("device/") {
            return Err(Error::invalid("Expected device-local settings."));
        }
        let key = if changes::local(&key) {
            format!("{prefix}{key}")
        } else {
            key
        };
        data.settings.insert(key, value);
    }
    edit(&mut data)?;
    data.settings = data
        .settings
        .into_iter()
        .filter_map(|(key, value)| {
            Some((
                changes::setting_name(&prefix, &key, true)?.to_owned(),
                value,
            ))
        })
        .collect();
    Ok(data)
}

pub fn apply(
    base: &Data,
    device: Uuid,
    seq: i64,
    now: DateTime<Utc>,
    action: &str,
    body: Value,
) -> Result<Data> {
    if seq < 1 {
        return Err(Error::invalid("Expected a positive revision."));
    }
    let context = Context {
        now,
        seq: seq - 1,
        epoch: Uuid::nil(),
        grants: None,
    };
    let mut presentation_only = false;
    let mut data = match action {
        "preference" => {
            let patch: changes::Preference = input(body)?;
            presentation_only = patch.presentation_only();
            scoped(base, device, |data| {
                changes::preference(data, device, patch)
            })?
        }
        "batch" => {
            let mut data = base.clone();
            batch::run(&mut data, &context, body)?;
            data
        }
        "snooze_reminder" | "dismiss_reminder" => {
            let mut data = base.clone();
            commands::run(action, body, &mut data, &context)?;
            data
        }
        _ => return Err(Error::new("not_found", "Unknown operation")),
    };
    changes::validate(&data)?;
    if !presentation_only {
        time::prune_overrides_after(base, &mut data, now);
    }
    stamp(base, &mut data, seq)?;
    Ok(data)
}

// Always stamp changed plans and steps first. Their new revisions are part of
// the parent record, even if the user did not edit the task itself.
pub fn stamp(old: &Data, new: &mut Data, seq: i64) -> Result<()> {
    normalize(new);
    changes::stamp_plans(new, &changes::index_plans(old), seq)?;
    changes::stamp_steps(new, &changes::index_steps(old), seq)?;
    macro_rules! table {
        ($name:ident) => {{
            let previous: HashMap<_, _> = old.$name.iter().map(|r| (r.id, r)).collect();
            for row in &mut new.$name {
                stamp_row!(row, previous.get(&row.id).copied(), seq);
            }
        }};
    }
    table!(lists);
    table!(tags);
    table!(views);
    // The server may learn a capture timestamp or cap a fast phone's
    // time. This metadata cannot supersede an open local editor.
    let items: HashMap<_, _> = old.items.iter().map(|i| (i.id, i)).collect();
    for row in &mut new.items {
        let timestamp = row.created_at;
        let previous = items.get(&row.id).copied();
        if let Some(i) = previous {
            row.created_at = i.created_at;
        }
        stamp_row!(row, previous, seq);
        row.created_at = timestamp;
    }
    Ok(())
}
