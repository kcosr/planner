use super::*;
use crate::changes::{RESERVED_NAMES, name_key};
use crate::model::{EstimateFilter, FocusOnOpen, List, Tag, View};
use std::collections::{HashMap, HashSet};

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
pub(super) struct ListColor {
    id: Uuid,
    expected_revision: i64,
    /// Six hexadecimal digits with a leading #, e.g. #267b92. Send an empty string to use the theme again.
    color: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ListKeep {
    id: Uuid,
    expected_revision: i64,
    /// True leaves every task in this list out of Calendar's Unscheduled section. False restores tasks not kept individually.
    keep_on_list: bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ListSearch {
    id: Uuid,
    expected_revision: i64,
    /// True omits this list's contents by default. False includes them.
    exclude_from_search: bool,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Position {
    pub id: Uuid,
    pub expected_revision: i64,
    /// Neighbor in the same collection. Omit both neighbors to move to the end.
    pub before: Option<Uuid>,
    /// Set only one neighbor. Hidden rows retain their relative order.
    pub after: Option<Uuid>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Label {
    /// Task or event ID.
    pub(super) id: Uuid,
    pub(super) expected_revision: i64,
    pub(super) tag_id: Uuid,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CreateView {
    id: Option<Uuid>,
    name: String,
    /// Set Focus when this view is selected. Defaults to keep. Only on filters agent queries to starred items.
    #[serde(default)]
    focus_on_open: FocusOnOpen,
    #[serde(flatten)]
    filter: ViewFilter,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct UpdateView {
    id: Uuid,
    expected_revision: i64,
    /// Set Focus when this view is selected. Use the current value to leave the opening behavior unchanged.
    focus_on_open: FocusOnOpen,
    #[serde(flatten)]
    filter: ViewFilter,
}

#[derive(Deserialize, JsonSchema)]
struct ViewFilter {
    /// Fixed list UUIDs. Choose one or more, or use all_lists instead.
    #[serde(default)]
    lists: Vec<Uuid>,
    /// Include current and future lists. Leave lists empty in this mode.
    #[serde(default)]
    all_lists: bool,
    /// List UUIDs to omit when all_lists is true.
    #[serde(default)]
    exclude_lists: Vec<Uuid>,
    /// Require every tag UUID. Use each UUID in only one group.
    #[serde(default)]
    tags_all: Vec<Uuid>,
    /// Require at least one of these tag UUIDs when nonempty.
    #[serde(default)]
    tags_any: Vec<Uuid>,
    /// Exclude items with any of these tag UUIDs.
    #[serde(default)]
    tags_none: Vec<Uuid>,
    /// Match open tasks with a deadline before today. Combined with due_within_days, either deadline matches.
    #[serde(default)]
    overdue: bool,
    /// Match tasks due from today through this many days ahead. 0 is today only and 7 includes the same weekday next week. Repeating deadlines match on future dates too. Rolls over at midnight in Planner's zone.
    #[schemars(range(min = 0, max = 366))]
    due_within_days: Option<u32>,
    /// Match tasks without an unfinished Day list entry or session today or later.
    #[serde(default)]
    no_upcoming: bool,
    /// Match items without tags. Leave tags_all and tags_any empty.
    #[serde(default)]
    untagged: bool,
    /// Match items with a repeating Day entry, work session, appointment or deadline.
    #[serde(default)]
    recurring: bool,
    /// True matches timed sessions and appointments, false matches tasks without a time slot. Omit for either. Day and Calendar check each date separately. Missed uses the original booking. Lists count any unfinished slot, including past ones.
    has_time_slot: Option<bool>,
    /// Inclusive minimum task estimate. Use 1 for any estimate. Excludes blank estimates.
    #[schemars(range(min = 1, max = 1440))]
    min_estimate_minutes: Option<i32>,
    /// Inclusive maximum task estimate. Set both bounds equal for an exact match.
    #[schemars(range(min = 1, max = 1440))]
    max_estimate_minutes: Option<i32>,
    /// True matches only tasks with a blank estimate. Omit both minute bounds when true. False adds no restriction. Use min_estimate_minutes: 1 for any estimate.
    #[serde(default)]
    no_estimate: bool,
}

fn check_name<'a>(
    name: &str,
    mut existing: impl Iterator<Item = &'a str>,
    tag: bool,
) -> Result<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Error::invalid("Enter a nonempty name."));
    }
    if tag && name.starts_with('#') {
        return Err(Error::invalid("Use a tag name without the # prefix."));
    }
    let value = name_key(name);
    if (!tag && RESERVED_NAMES.contains(&value.as_str())) || existing.any(|s| name_key(s) == value)
    {
        return Err(Error::new("conflict", "Choose a different name."));
    }
    Ok(name.into())
}

pub(super) fn create_list(a: CreateName, data: &mut Data, ctx: &Context) -> Result<Change> {
    let id = new_id(data, a.id)?;
    let name = check_name(&a.name, data.lists.iter().map(|l| l.name.as_str()), false)?;
    // An existing review group can occupy the last integer position.
    // Recover space for the next real list without changing visible order.
    if data.lists.iter().any(|l| l.order > i64::MAX - GAP) {
        data.lists.sort_by_key(|l| (l.order, l.id));
        for (index, list) in data.lists.iter_mut().enumerate() {
            list.order = (index as i64 + 1) * GAP;
        }
    }
    let order = insertion_order(data.lists.iter().map(|l| l.order), false)?;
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
    let name = check_name(&a.name, data.tags.iter().map(|t| t.name.as_str()), true)?;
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
            let others = data
                .$rows
                .iter()
                .filter(|r| r.id != a.id)
                .map(|r| r.name.as_str());
            let name = check_name(&a.name, others, $tag)?;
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

pub(super) fn set_list_color(a: ListColor, data: &mut Data, ctx: &Context) -> Result<Change> {
    let list = data
        .lists
        .iter_mut()
        .find(|l| l.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(list.revision, a.expected_revision)?;
    List::validate_color(&a.color)?;
    let color = a.color.to_ascii_lowercase();
    let revision = changed(list.revision, list.color != color, ctx);
    list.color = color;
    Ok(Change::row(a.id, Kind::List, revision))
}

pub(super) fn set_list_keep_on_list(a: ListKeep, data: &mut Data, ctx: &Context) -> Result<Change> {
    let list = data
        .lists
        .iter_mut()
        .find(|l| l.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(list.revision, a.expected_revision)?;
    let revision = changed(list.revision, list.keep_on_list != a.keep_on_list, ctx);
    list.keep_on_list = a.keep_on_list;
    Ok(Change::row(a.id, Kind::List, revision))
}

pub(super) fn set_list_exclude_from_search(
    a: ListSearch,
    data: &mut Data,
    ctx: &Context,
) -> Result<Change> {
    let list = data
        .lists
        .iter_mut()
        .find(|l| l.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(list.revision, a.expected_revision)?;
    let revision = changed(
        list.revision,
        list.exclude_from_search != a.exclude_from_search,
        ctx,
    );
    list.exclude_from_search = a.exclude_from_search;
    Ok(Change::row(a.id, Kind::List, revision))
}

pub(super) fn delete_list(a: Edit, data: &mut Data, _: &Context) -> Result<Change> {
    let l = data
        .lists
        .iter()
        .find(|l| l.id == a.id)
        .ok_or_else(not_found)?;
    check_revision(l.revision, a.expected_revision)?;
    if data.lists.len() == 1
        || data.items.iter().any(|i| i.list == a.id)
        || data
            .views
            .iter()
            .any(|v| v.list_ids().any(|id| *id == a.id))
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
    if data.views.iter().any(|v| v.tag_ids().any(|id| *id == a.id)) {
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

impl ViewFilter {
    fn build(
        self,
        data: &Data,
        id: Uuid,
        name: String,
        revision: i64,
        focus_on_open: FocusOnOpen,
    ) -> Result<View> {
        if self.lists.is_empty() != self.all_lists {
            return Err(Error::invalid(
                "Choose one or more lists or set all_lists to true.",
            ));
        }
        let view = View {
            id,
            name,
            revision,
            lists: self.lists,
            exclude_lists: self.exclude_lists,
            tags_all: self.tags_all,
            tags_any: self.tags_any,
            tags_none: self.tags_none,
            focus_on_open,
            overdue: self.overdue,
            due_within_days: self.due_within_days,
            no_upcoming: self.no_upcoming,
            untagged: self.untagged,
            recurring: self.recurring,
            has_time_slot: self.has_time_slot,
            estimate: EstimateFilter {
                min: self.min_estimate_minutes,
                max: self.max_estimate_minutes,
                missing: self.no_estimate,
            },
        };
        crate::changes::validate_view(
            &view,
            &data.lists.iter().map(|l| l.id).collect(),
            &data.tags.iter().map(|t| t.id).collect(),
        )?;
        Ok(view)
    }
}

pub(super) fn create_view(a: CreateView, data: &mut Data, ctx: &Context) -> Result<Change> {
    let id = new_id(data, a.id)?;
    let name = check_name(&a.name, data.views.iter().map(|v| v.name.as_str()), false)?;
    data.views
        .push(a.filter.build(data, id, name, 0, a.focus_on_open)?);
    Ok(Change::row(id, Kind::View, ctx.seq + 1))
}

pub(super) fn update_view(a: UpdateView, data: &mut Data, ctx: &Context) -> Result<Change> {
    let idx = data
        .views
        .iter()
        .position(|v| v.id == a.id)
        .ok_or_else(not_found)?;
    let view = &data.views[idx];
    check_revision(view.revision, a.expected_revision)?;
    let next = a.filter.build(
        data,
        a.id,
        view.name.clone(),
        view.revision,
        a.focus_on_open,
    )?;
    let revision = changed(view.revision, *view != next, ctx);
    data.views[idx] = next;
    Ok(Change::row(a.id, Kind::View, revision))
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

pub(super) const GAP: i64 = 1024;
pub(super) fn insertion_order(values: impl Iterator<Item = i64>, at_top: bool) -> Result<i64> {
    let (edge, step) = if at_top {
        (values.min(), -GAP)
    } else {
        (values.max(), GAP)
    };
    let Some(edge) = edge else { return Ok(GAP) };
    edge.checked_add(step)
        .ok_or_else(|| Error::invalid("Order key out of range."))
}

// Fractional positions in an integer gap. Rebalance only when neighbors are
// adjacent. Absolute order values need not be stable across rebalances, but the
// moved row always gets a new one. Its revision and a phone's queued edit both
// recognize a move by that change.
pub(super) fn reordered(a: &Position, mut rows: Vec<(i64, Uuid)>) -> Result<HashMap<Uuid, i64>> {
    if a.before.is_some() && a.after.is_some() {
        return Err(Error::invalid("Choose before or after, never both."));
    }
    rows.sort_unstable();
    let mut map = HashMap::new();
    let old = rows
        .iter()
        .position(|r| r.1 == a.id)
        .ok_or_else(not_found)?;
    let target = rows.remove(old);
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
        let (order, id) = target;
        rows.insert(pos, (0, id));
        let first = if order == (pos as i64 + 1) * GAP {
            2
        } else {
            1
        };
        for (n, (_, id)) in rows.into_iter().enumerate() {
            map.insert(id, (n as i64 + first) * GAP);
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

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct DayPosition {
    #[serde(flatten)]
    position: Position,
    /// Date to reorder. Required for a series, which keeps its plan ID.
    occurrence: Option<NaiveDate>,
}

// Always include every entry on the date, even if the current view hides
// some. When a real edit splits a series, use the new ID to break ties.
fn day_positions(
    data: &Data,
    day: NaiveDate,
    original: Uuid,
    a: &Position,
) -> Result<HashMap<Uuid, i64>> {
    reordered(
        a,
        data.items
            .iter()
            .flat_map(|i| &i.plans)
            .filter(|p| p.on_day_list(day))
            .map(|p| (p.order_on(day), if p.id == original { a.id } else { p.id }))
            .collect(),
    )
}

// Equal numeric positions are ordered by ID. Preserve the place of a
// detached occurrence when its new ID would put it across a tied neighbor.
pub(super) fn keep_day_position(
    data: &Data,
    old: &Plan,
    new: &mut Plan,
) -> Result<HashMap<Uuid, i64>> {
    let forward = old.id < new.id;
    let order = old.order_on(old.day);
    let crossed = data
        .items
        .iter()
        .flat_map(|i| &i.plans)
        .filter(|p| p.order_on(old.day) == order && p.on_day_list(old.day))
        .map(|p| p.id)
        .filter(|&id| old.id.min(new.id) < id && id < old.id.max(new.id));
    let Some(neighbor) = (if forward {
        crossed.min()
    } else {
        crossed.max()
    }) else {
        return Ok(HashMap::new());
    };
    let pos = Position {
        id: new.id,
        expected_revision: new.revision,
        before: forward.then_some(neighbor),
        after: (!forward).then_some(neighbor),
    };
    let mut keys = day_positions(data, old.day, old.id, &pos)?;
    if let Some(order) = keys.remove(&new.id) {
        new.set_order_on(old.day, order);
    }
    Ok(keys)
}

pub(super) fn apply_day_keys(data: &mut Data, day: NaiveDate, keys: HashMap<Uuid, i64>) {
    if !keys.is_empty() {
        for plan in data.items.iter_mut().flat_map(|x| &mut x.plans) {
            if let Some(&key) = keys.get(&plan.id) {
                plan.set_order_on(day, key);
            }
        }
    }
}

pub(super) fn reorder_day_entry(
    args: DayPosition,
    data: &mut Data,
    ctx: &Context,
) -> Result<Change> {
    let a = args.position;
    let target = schedule::Target::day_entry(
        data,
        a.id,
        a.expected_revision,
        args.occurrence,
        Some(Scope::Once),
        None,
    )?;
    let keys = day_positions(data, target.day, a.id, &a)?;
    let moved = keys.contains_key(&a.id);
    let item = &data.items[target.i];
    let revision = changed(target.plan.revision, moved, ctx);
    let mut out = Change::plan(item, &target.plan, revision);
    out.day = Some(target.day);
    out.item_revision = Some(changed(item.revision, moved, ctx));
    out.series(&target.plan, Some(revision));
    apply_day_keys(data, target.day, keys);
    Ok(out)
}
