//! Steps within one task. Every command names a single step, so an agent, a
//! browser and an offline phone can each change different steps of one task.
use super::*;
use crate::model::Step;
use catalog::{GAP, Position, insertion_order, reordered};
use tasks::checked_title;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct NewStep {
    /// Optional new client-generated UUID.
    id: Option<Uuid>,
    #[schemars(length(min = 1))]
    title: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateStep {
    /// Optional new client-generated UUID.
    id: Option<Uuid>,
    /// Task that owns the checklist. Appointments have none.
    task_id: Uuid,
    #[schemars(length(min = 1))]
    title: String,
    /// Place the new step directly before this one. Omit both neighbors to append.
    before: Option<Uuid>,
    /// Place the new step directly after this one. Set only one neighbor.
    after: Option<Uuid>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct RenameStep {
    id: Uuid,
    /// Current revision of this step. Other steps can change independently.
    expected_revision: i64,
    /// Replace the full text.
    #[schemars(length(min = 1))]
    title: String,
}

fn find(data: &Data, id: Uuid) -> Result<(usize, usize)> {
    data.items
        .iter()
        .enumerate()
        .find_map(|(i, item)| {
            item.checklist
                .iter()
                .position(|s| s.id == id)
                .map(|j| (i, j))
        })
        .ok_or_else(not_found)
}

fn receipt(item: &Item, step: Uuid, revision: i64, item_revision: i64) -> Change {
    let mut change = Change::item(item, item_revision);
    change.id = step;
    change.kind = Kind::Step;
    change.revision = revision;
    change
}

pub(super) fn build(data: &Data, steps: Vec<NewStep>) -> Result<Vec<Step>> {
    let steps = (1..)
        .zip(steps)
        .map(|(n, step)| {
            Ok(Step {
                id: step.id.unwrap_or_else(Uuid::new_v4),
                title: checked_title(step.title)?,
                order: n * GAP,
                ..Default::default()
            })
        })
        .collect::<Result<Vec<_>>>()?;
    check_new_ids(data, steps.iter().map(|s| s.id))?;
    Ok(steps)
}

/// Move one step beside a neighbor. Returns whether anything moved. The named
/// step is always part of a move, even when its siblings are respaced too.
fn place(steps: &mut [Step], position: &Position) -> Result<bool> {
    let keys = reordered(position, steps.iter().map(|s| (s.order, s.id)).collect())?;
    for step in steps {
        if let Some(&order) = keys.get(&step.id) {
            step.order = order;
        }
    }
    Ok(!keys.is_empty())
}

pub(super) fn create_step(a: CreateStep, data: &mut Data, ctx: &Context) -> Result<Change> {
    let i = item_index(data, a.task_id)?;
    if data.items[i].event {
        return Err(not_found());
    }
    let id = new_id(data, a.id)?;
    let mut steps = data.items[i].checklist.clone();
    steps.push(Step {
        id,
        title: checked_title(a.title)?,
        order: insertion_order(steps.iter().map(|s| s.order), false)?,
        ..Default::default()
    });
    if a.before.is_some() || a.after.is_some() {
        let position = Position {
            id,
            expected_revision: 0,
            before: a.before,
            after: a.after,
        };
        place(&mut steps, &position)?;
    }
    data.items[i].checklist = steps;
    let next = ctx.seq + 1;
    Ok(receipt(&data.items[i], id, next, next))
}

fn edit(
    data: &mut Data,
    ctx: &Context,
    id: Uuid,
    expected: i64,
    update: impl FnOnce(&mut Step) -> Result<()>,
) -> Result<Change> {
    let (i, j) = find(data, id)?;
    let original = &data.items[i].checklist[j];
    check_revision(original.revision, expected)?;
    let mut step = original.clone();
    update(&mut step)?;
    let differs = step != *original;
    let item = &mut data.items[i];
    item.checklist[j] = step;
    Ok(receipt(
        item,
        id,
        changed(expected, differs, ctx),
        changed(item.revision, differs, ctx),
    ))
}

pub(super) fn rename_step(a: RenameStep, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, |step| {
        step.title = checked_title(a.title)?;
        Ok(())
    })
}

pub(super) fn complete_step(a: Edit, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, |step| {
        step.done = true;
        Ok(())
    })
}

pub(super) fn reopen_step(a: Edit, data: &mut Data, ctx: &Context) -> Result<Change> {
    edit(data, ctx, a.id, a.expected_revision, |step| {
        step.done = false;
        Ok(())
    })
}

pub(super) fn reorder_step(a: Position, data: &mut Data, ctx: &Context) -> Result<Change> {
    let (i, j) = find(data, a.id)?;
    let item = &mut data.items[i];
    check_revision(item.checklist[j].revision, a.expected_revision)?;
    let moved = place(&mut item.checklist, &a)?;
    Ok(receipt(
        item,
        a.id,
        changed(a.expected_revision, moved, ctx),
        changed(item.revision, moved, ctx),
    ))
}

pub(super) fn delete_step(a: Edit, data: &mut Data, ctx: &Context) -> Result<Change> {
    let (i, j) = find(data, a.id)?;
    let item = &mut data.items[i];
    check_revision(item.checklist[j].revision, a.expected_revision)?;
    item.checklist.remove(j);
    let revision = changed(item.revision, true, ctx);
    Ok(receipt(item, a.id, a.expected_revision, revision).remove())
}
