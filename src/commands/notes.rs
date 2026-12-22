//! Add to a note without replacing it. The text already in the record always
//! stays, so a caller holding an older copy can still append safely.
use super::*;
use crate::links::Link;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Append {
    /// Task or event ID.
    id: Uuid,
    /// Plain text or Markdown to add as a new paragraph after the current notes.
    #[schemars(length(min = 1))]
    text: String,
    /// Omit to add to the latest notes, including edits since your last read. Supply a revision to refuse if anything on the item changed.
    expected_revision: Option<i64>,
    /// Supply the link you searched for to refuse if the item no longer has that address. The comparison follows the url filter. An empty string requires an item without a link. Needs list_tasks for a task or list_events for an event.
    expected_url: Option<String>,
}

fn append(notes: &mut String, text: &str) {
    if !notes.is_empty() {
        let breaks = notes
            .chars()
            .rev()
            .filter(|c| *c != '\r')
            .take_while(|c| *c == '\n')
            .take(2)
            .count();
        notes.push_str(&"\n\n"[breaks..]);
    }
    notes.push_str(text);
}

pub(super) fn append_note(a: Append, data: &mut Data, ctx: &Context) -> Result<Change> {
    if a.text.trim().is_empty() {
        return Err(Error::invalid("Enter the text to add."));
    }
    let item = if let Some(url) = &a.expected_url {
        // Unknown IDs must look like unreadable items. Only record the read
        // grant we actually use when the caller can see both kinds.
        let readable = |name: &str| ctx.grants.as_ref().is_none_or(|g| g.contains(name));
        let (tasks, events) = (readable("list_tasks"), readable("list_events"));
        if !tasks && !events {
            return Err(crate::registry::forbidden());
        }
        let link = (!url.is_empty()).then(|| Link::parse(url)).transpose()?;
        let item = data.items.iter().find(|i| i.id == a.id).ok_or_else(|| {
            if tasks && events {
                not_found()
            } else {
                crate::registry::forbidden()
            }
        })?;
        if !ctx.can(if item.event {
            "list_events"
        } else {
            "list_tasks"
        }) {
            return Err(crate::registry::forbidden());
        }
        if !link.map_or_else(|| item.url.is_empty(), |l| l.matches(&item.url)) {
            return Err(Error::new(
                "conflict",
                "The link on this item changed. Check that the note still belongs here.",
            ));
        }
        item
    } else {
        &data.items[item_index(data, a.id)?]
    };
    let revision = a.expected_revision.unwrap_or(item.revision);
    tasks::edit(data, ctx, a.id, revision, None, |i| {
        append(&mut i.notes, &a.text);
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::append;

    #[test]
    fn existing_text_is_kept_and_one_blank_line_separates_the_addition() {
        for (before, after) in [
            ("", "New"),
            ("Old", "Old\n\nNew"),
            ("Old\n", "Old\n\nNew"),
            ("Old\r\n", "Old\r\n\nNew"),
            ("Old\n\n", "Old\n\nNew"),
            ("Old\n\n\n", "Old\n\n\nNew"),
            ("  ", "  \n\nNew"),
        ] {
            let mut notes = before.to_owned();
            append(&mut notes, "New");
            assert_eq!(notes, after, "{before:?}");
        }
    }
}
