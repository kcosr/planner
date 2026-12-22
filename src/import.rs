//! Apply an owner-reviewed set of additions to a scratch copy. Shared by the
//! phone preview and the server transaction. The caller discards it on error.
use crate::{
    changes::{self, Preference},
    model::{Data, Error, Result},
    time,
};
use chrono::DateTime;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Override {
    at: Value,
    dismissed_snooze: Option<i64>,
    #[serde(rename = "revision")]
    _revision: i64,
}

pub fn apply(data: &mut Data, actor: Uuid, mut additions: Data, seq: i64) -> Result<()> {
    let overrides = additions.settings.remove("reminder_overrides");
    for (key, value) in additions.settings {
        // Import carries flat settings. Only the authenticated owner can be
        // the destination of device preferences, regardless of the source.
        let stored = changes::stored_preference(actor, &key)?;
        let previous = data.settings.get(&stored).cloned().unwrap_or(Value::Null);
        changes::preference(
            data,
            actor,
            Preference {
                key,
                previous,
                value,
            },
        )?;
    }

    // Append, never upsert. Validation below checks identities and references
    // across both sets. The server additionally checks tombstones at persist.
    for list in &mut additions.lists {
        list.revision = seq;
    }
    for tag in &mut additions.tags {
        tag.revision = seq;
    }
    for view in &mut additions.views {
        view.revision = seq;
    }
    for item in &mut additions.items {
        item.revision = seq;
        for plan in &mut item.plans {
            plan.revision = seq;
        }
        for step in &mut item.checklist {
            step.revision = seq;
        }
    }
    let first = data.items.len();
    data.lists.extend(additions.lists);
    data.tags.extend(additions.tags);
    data.views.extend(additions.views);
    data.items.extend(additions.items);
    changes::validate(data)?;

    if let Some(values) = overrides {
        let Value::Object(values) = values else {
            return Err(Error::invalid("Invalid reminder overrides."));
        };
        let imported: HashSet<_> = data.items[first..].iter().map(|i| i.id).collect();
        for (id, value) in values {
            if !id
                .split_once(':')
                .and_then(|(item, _)| Uuid::parse_str(item).ok())
                .is_some_and(|item| imported.contains(&item))
            {
                return Err(Error::invalid(
                    "An imported reminder must belong to an imported item.",
                ));
            }
            let record: Override = serde_json::from_value(value)
                .map_err(|_| Error::invalid("Invalid reminder override."))?;
            let until = if record.at.is_null() {
                None
            } else {
                Some(
                    record
                        .at
                        .as_i64()
                        .and_then(DateTime::from_timestamp_millis)
                        .ok_or_else(|| Error::invalid("Invalid snooze time."))?,
                )
            };
            // Reconstruct a dismissed snooze through the ordinary rules.
            // This checks the original trigger and the effective snooze time.
            if let Some(ms) = record.dismissed_snooze {
                let snooze = DateTime::from_timestamp_millis(ms)
                    .filter(|_| until.is_none())
                    .ok_or_else(|| Error::invalid("Invalid dismissed snooze."))?;
                time::set_override(data, &id, Some(snooze), seq)?;
            }
            time::set_override(data, &id, until, seq)?;
        }
    }
    Ok(())
}
