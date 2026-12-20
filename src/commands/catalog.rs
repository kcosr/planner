use super::*;
use crate::model::{List, Tag, View};
use std::collections::{HashMap, HashSet};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateName {
    /// Optional new client-generated UUID.
    id: Option<Uuid>,
    name: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Rename {
    id: Uuid,
    expected_revision: i64,
    name: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Position {
    id: Uuid,
    expected_revision: i64,
    /// Neighbor in the same collection. Omit both neighbors to move to the end.
    before: Option<Uuid>,
    /// Set only one neighbor. Hidden rows retain their relative order.
    after: Option<Uuid>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Label {
    /// Task or event ID.
    id: Uuid,
    expected_revision: i64,
    tag_id: Uuid,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateView {
    id: Option<Uuid>,
    name: String,
    /// UUIDs of source lists.
    #[schemars(length(min = 1))]
    lists: Vec<Uuid>,
    /// Narrow to this tag.
    tag: Option<Uuid>,
    /// Show only starred items.
    #[serde(default)]
    focus: bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct UpdateView {
    id: Uuid,
    expected_revision: i64,
    /// All lists for the new filter.
    #[schemars(length(min = 1))]
    lists: Vec<Uuid>,
    /// Omit to clear the tag filter.
    tag: Option<Uuid>,
    /// Omit to include unstarred items too.
    #[serde(default)]
    focus: bool,
}

fn check_name(data: &Data, name: &str, except: Uuid, tag: bool) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::invalid("Enter a nonempty name."));
    }
    if tag && name.starts_with('#') {
        return Err(Error::invalid("Use a tag name without the # prefix."));
    }
    let key = |s: &str| s.trim().case_fold().nfc().collect::<String>();
    let value = key(name);
    let conflict = if tag {
        data.tags
            .iter()
            .any(|x| x.id != except && key(&x.name) == value)
    } else {
        data.lists
            .iter()
            .any(|x| x.id != except && key(&x.name) == value)
            || data
                .views
                .iter()
                .any(|x| x.id != except && key(&x.name) == value)
            || ["everything", "focus", "all tasks", "unscheduled", "starred"]
                .contains(&value.as_str())
    };
    if conflict {
        return Err(Error::new("conflict", "Choose a different name."));
    }
    Ok(name.into())
}

pub(super) fn create_list(a: CreateName, data: &mut Data, ctx: &Context) -> Result<Change> {
    let id = new_id(data, a.id)?;
    let name = check_name(data, &a.name, id, false)?;
    let order = next_order(data.lists.iter().map(|l| l.order))?;
    data.lists.push(List {
        id,
        name,
        order,
        ..Default::default()
    });
    Ok(Change::row(id, Kind::List, ctx.seq + 1))
}

pub(super) fn create_tag(a: CreateName, data: &mut Data, ctx: &Context) -> Result<Change> {
    let id = new_id(data, a.id)?;
    let name = check_name(data, &a.name, id, true)?;
    data.tags.push(Tag {
        id,
        name,
        ..Default::default()
    });
    Ok(Change::row(id, Kind::Tag, ctx.seq + 1))
}

macro_rules! rename {
    ($fn:ident,$rows:ident,$kind:ident,$tag:literal) => {
        pub(super) fn $fn(a: Rename, data: &mut Data, ctx: &Context) -> Result<Change> {
            let idx = data
                .$rows
                .iter()
                .position(|r| r.id == a.id)
                .ok_or_else(not_found)?;
            let rev = data.$rows[idx].revision;
            check_revision(rev, a.expected_revision)?;
            let name = check_name(data, &a.name, a.id, $tag)?;
            let row = &mut data.$rows[idx];
            let revision = changed(rev, row.name != name, ctx);
            row.name = name;
            Ok(Change::row(a.id, Kind::$kind, revision))
        }
    };
}
rename!(rename_list, lists, List, false);
rename!(rename_tag, tags, Tag, true);
rename!(rename_view, views, View, false);

pub(super) fn delete_list(a: Edit, data: &mut Data, _: &Context) -> Result<Change> {
    let l = data
        .lists
        .iter()
        .find(|l| l.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(l.revision, a.expected_revision)?;
    if data.lists.len() == 1
        || data.items.iter().any(|i| i.list == a.id)
        || data.views.iter().any(|v| v.lists.contains(&a.id))
    {
        return Err(Error::new(
            "conflict",
            "Keep at least one list. Move any tasks and events out of this list and remove it from saved views first.",
        ));
    }
    data.lists.retain(|l| l.id != a.id);
    Ok(Change::row(a.id, Kind::List, a.expected_revision).remove())
}

pub(super) fn delete_tag(a: Edit, data: &mut Data, _: &Context) -> Result<Change> {
    let t = data
        .tags
        .iter()
        .find(|t| t.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(t.revision, a.expected_revision)?;
    if data.views.iter().any(|v| v.tag == Some(a.id)) {
        return Err(Error::new(
            "conflict",
            "Remove this tag from saved filters before deleting it.",
        ));
    }
    for item in &mut data.items {
        item.tags.retain(|t| *t != a.id);
    }
    data.tags.retain(|t| t.id != a.id);
    Ok(Change::row(a.id, Kind::Tag, a.expected_revision).remove())
}

fn set_label(a: Label, data: &mut Data, ctx: &Context, attach: bool) -> Result<Change> {
    let idx = item_index(data, a.id)?;
    let item = &mut data.items[idx];
    check_revision(item.revision, a.expected_revision)?;
    if !data.tags.iter().any(|t| t.id == a.tag_id) {
        return Err(not_found());
    }
    let update = item.tags.contains(&a.tag_id) != attach;
    if update {
        if attach {
            item.tags.push(a.tag_id);
        } else {
            item.tags.retain(|t| *t != a.tag_id);
        }
    }
    Ok(Change::item(item, changed(item.revision, update, ctx)))
}

pub(super) fn attach_tag(a: Label, data: &mut Data, ctx: &Context) -> Result<Change> {
    set_label(a, data, ctx, true)
}
pub(super) fn detach_tag(a: Label, data: &mut Data, ctx: &Context) -> Result<Change> {
    set_label(a, data, ctx, false)
}

pub(super) fn check_source(data: &Data, list: Uuid, tags: &[Uuid]) -> Result<()> {
    if !data.lists.iter().any(|l| l.id == list)
        || tags
            .iter()
            .any(|tag| !data.tags.iter().any(|t| t.id == *tag))
    {
        return Err(not_found());
    }
    if tags.iter().collect::<HashSet<_>>().len() != tags.len() {
        return Err(Error::invalid("Choose each tag once."));
    }
    Ok(())
}

fn check_view(data: &Data, lists: &[Uuid], tag: Option<Uuid>) -> Result<()> {
    if lists.is_empty() || lists.iter().collect::<HashSet<_>>().len() != lists.len() {
        return Err(Error::invalid("Choose one or more distinct source lists."));
    }
    for &list in lists {
        check_source(data, list, tag.as_slice())?;
    }
    Ok(())
}

pub(super) fn create_view(a: CreateView, data: &mut Data, ctx: &Context) -> Result<Change> {
    let id = new_id(data, a.id)?;
    let name = check_name(data, &a.name, id, false)?;
    check_view(data, &a.lists, a.tag)?;
    data.views.push(View {
        id,
        name,
        lists: a.lists,
        tag: a.tag,
        focus: a.focus,
        ..Default::default()
    });
    Ok(Change::row(id, Kind::View, ctx.seq + 1))
}

pub(super) fn update_view(a: UpdateView, data: &mut Data, ctx: &Context) -> Result<Change> {
    check_view(data, &a.lists, a.tag)?;
    let view = data
        .views
        .iter_mut()
        .find(|x| x.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(view.revision, a.expected_revision)?;
    let differs = view.lists != a.lists || view.tag != a.tag || view.focus != a.focus;
    view.lists = a.lists;
    view.tag = a.tag;
    view.focus = a.focus;
    Ok(Change::row(
        view.id,
        Kind::View,
        changed(view.revision, differs, ctx),
    ))
}

pub(super) fn delete_view(a: Edit, data: &mut Data, _: &Context) -> Result<Change> {
    let view = data
        .views
        .iter()
        .find(|x| x.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(view.revision, a.expected_revision)?;
    data.views.retain(|v| v.id != a.id);
    Ok(Change::row(a.id, Kind::View, a.expected_revision).remove())
}

const GAP: i64 = 1024;
pub(super) fn next_order(values: impl Iterator<Item = i64>) -> Result<i64> {
    values
        .max()
        .unwrap_or(0)
        .checked_add(GAP)
        .ok_or_else(|| Error::invalid("Order key out of range."))
}

// Fractional positions in an integer gap. Rebalance only when neighbors are
// adjacent. Absolute order values need not be stable across rebalances.
fn reordered(a: &Position, mut rows: Vec<(i64, Uuid)>) -> Result<HashMap<Uuid, i64>> {
    if a.before.is_some() && a.after.is_some() {
        return Err(Error::invalid("Choose before or after, never both."));
    }
    rows.sort_unstable();
    let mut map = HashMap::new();
    let old = rows
        .iter()
        .position(|r| r.1 == a.id)
        .ok_or_else(not_found)?;
    rows.remove(old);
    let pos = if let Some(neighbor) = a.before.or(a.after) {
        rows.iter()
            .position(|r| r.1 == neighbor)
            .ok_or_else(not_found)?
            + usize::from(a.after.is_some())
    } else {
        rows.len()
    };
    if pos == old {
        return Ok(map);
    }
    let left = pos.checked_sub(1).map(|k| rows[k].0);
    let right = rows.get(pos).map(|r| r.0);
    let gap = match (left, right) {
        (Some(l), Some(r)) => {
            let m = l.midpoint(r);
            (l < m && m < r).then_some(m)
        }
        (Some(l), None) => l.checked_add(GAP),
        (None, Some(r)) => r.checked_sub(GAP),
        (None, None) => Some(GAP),
    };
    if let Some(v) = gap {
        map.insert(a.id, v);
    } else {
        rows.insert(pos, (0, a.id));
        for (n, (_, id)) in rows.into_iter().enumerate() {
            map.insert(id, (n as i64 + 1) * GAP);
        }
    }
    Ok(map)
}

pub(super) fn reorder_list(a: Position, data: &mut Data, ctx: &Context) -> Result<Change> {
    let list = data
        .lists
        .iter()
        .find(|l| l.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(list.revision, a.expected_revision)?;
    let keys = reordered(&a, data.lists.iter().map(|l| (l.order, l.id)).collect())?;
    let moved = keys.get(&a.id).is_some_and(|&k| k != list.order);
    for l in &mut data.lists {
        if let Some(&k) = keys.get(&l.id) {
            l.order = k;
        }
    }
    Ok(Change::row(
        a.id,
        Kind::List,
        changed(a.expected_revision, moved, ctx),
    ))
}

pub(super) fn reorder_task(a: Position, data: &mut Data, ctx: &Context) -> Result<Change> {
    let idx = item_index(data, a.id)?;
    let item = &data.items[idx];
    if item.event {
        return Err(not_found());
    }
    check_revision(item.revision, a.expected_revision)?;
    let keys = reordered(
        &a,
        data.items
            .iter()
            .filter(|x| !x.event && x.list == item.list)
            .map(|x| (x.order, x.id))
            .collect(),
    )?;
    let moved = keys.get(&a.id).is_some_and(|&k| k != item.order);
    for i in &mut data.items {
        if let Some(&k) = keys.get(&i.id) {
            i.order = k;
        }
    }
    Ok(Change::item(
        &data.items[idx],
        changed(a.expected_revision, moved, ctx),
    ))
}

pub(super) fn reorder_day_entry(a: Position, data: &mut Data, ctx: &Context) -> Result<Change> {
    let (i, j) = plan_index(data, a.id)?;
    let p = &data.items[i].plans[j];
    if p.start.is_some() {
        return Err(not_found());
    }
    check_revision(p.revision, a.expected_revision)?;
    let keys = reordered(
        &a,
        data.items
            .iter()
            .flat_map(|x| &x.plans)
            .filter(|x| x.day == p.day && x.start.is_none())
            .map(|x| (x.order, x.id))
            .collect(),
    )?;
    let moved = keys.get(&a.id).is_some_and(|&k| k != p.order);
    for x in &mut data.items {
        for p in &mut x.plans {
            if let Some(&k) = keys.get(&p.id) {
                p.order = k;
            }
        }
    }
    let mut out = Change::plan(
        &data.items[i],
        &data.items[i].plans[j],
        changed(a.expected_revision, moved, ctx),
    );
    out.item_revision = Some(changed(data.items[i].revision, moved, ctx));
    Ok(out)
}
