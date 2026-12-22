//! Add to a note without replacing it. The text already in the record always
//! stays, so a caller holding an older copy can still append safely.
use super::*;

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
    let current = data.items[item_index(data, a.id)?].revision;
    let revision = a.expected_revision.unwrap_or(current);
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
