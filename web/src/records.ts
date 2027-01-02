import { builtInViews, foldText, nameKey } from './catalogNames.ts'
import { readSteps, stepCommands, writeSteps, type RawStep } from './checklist.ts'
import {
  fromISO,
  iso,
  nextOccurrence,
  occurrences,
  planOrder,
  plansFor,
  seriesKey,
  uid,
  type Entry,
  type View,
  type Item,
  type Plan,
} from './calendar.ts'
import { deadlineSteps, readCompletion, writeCompletion, type DueRepeat, type RawCompletion } from './deadlines.ts'
import { customLabel, openTasksOnly } from './viewRules.ts'

type Entity = { id: string; revision: number }
type Label = Entity & { name: string }
export type List = Label & { order: number; color: string; keep_on_list: boolean; exclude_from_search: boolean }
export type ListEdit = Pick<List, 'name' | 'color' | 'keep_on_list' | 'exclude_from_search'>
type RawView = Label & RawFilter & { focus_on_open: NonNullable<View['focusOnOpen']> }
export type RawFilter = {
  lists: string[]
  exclude_lists: string[]
  tags_all: string[]
  tags_any: string[]
  tags_none: string[]
  overdue: boolean
  due_within_days: number | null
  no_upcoming: boolean
  has_time_slot: boolean | null
  untagged: boolean
  recurring: boolean
  min_estimate_minutes: number | null
  max_estimate_minutes: number | null
  no_estimate: boolean
}
type RawPlan = Entity & {
  day: string
  start: number | null
  minutes: number
  order: number
  day_orders?: Plan['dayOrders']
  finished: boolean
  routine?: boolean
  alert: string
  carry: string | null
  repeat: Plan['repeat'] | null
  month_anchor: number | null
  until: string | null
  skip: string[]
}
export type RawItem = Entity & {
  title: string
  list: string
  order: number
  tags: string[]
  plans: RawPlan[]
  event: boolean
  done: boolean
  focus: boolean
  due: string | null
  due_alert: string
  due_repeat: DueRepeat | null
  completions: RawCompletion[]
  notes: string
  url: string
  timing: string
  checklist: RawStep[]
  keep_on_list: boolean
  estimate_minutes?: number
  created_at: string | null
}
export type Snapshot = {
  device_id: string
  epoch: string
  seq: number
  settings: Record<string, unknown>
  items: RawItem[]
  lists: List[]
  tags: Label[]
  views: RawView[]
}
export type Library = { items: Item[]; lists: string[]; views: View[] }
export type Step = { name: string; arguments: Record<string, unknown> }
export type Batch = {
  steps: Step[]
  guard: { id: string; revision: number }[]
  /** Recheck a saved view or just the time-dependent rules of a custom filter. */
  group?: {
    view?: Entity
    conditions?: Pick<RawFilter, 'overdue' | 'due_within_days' | 'no_upcoming'>
    labels: Entity[]
  }
}
/** Commands for a change that isn't an edited form, built from the latest confirmed records. */
export type Build = (state: Snapshot, index?: ReadonlyMap<string, RawItem>) => Batch
// After an unknown outcome the change may have been saved. Only the identical
// request is safe to repeat, so hold the text behind it until that settles.
export type SaveOutcome = 'saved' | 'rejected' | 'unknown'
/** One save that can be repeated when its outcome is unknown. */
export type Attempt = {
  operation: string
  /** For a record that this save creates. */
  id: string
  /** The exact request, including any deadline decision added on the way. */
  batch?: Batch
}
/** The receipt and the records visible after catching up to that save.
 * A later remote change may already have advanced a record past seq. */
export type Confirmation = { seq: number; library: Library; lists: List[] }
export type SaveOptions = {
  /** The folded filter is used only locally to identify matching labels. */
  group?: { view?: View; text: string }
  /** Runs after every attempt that was sent, including Retry from the error notice. */
  settled?: (outcome: SaveOutcome, retry: () => void, confirmed?: Confirmation) => void
  /** The owner explicitly chose Retry, possibly on another screen. */
  onRetry?: () => void
  build?: Build
  /** Review the refreshed records instead of showing a general error. */
  conflict?: () => void
  attempt?: Attempt
  item?: { id: string; value: Item | null }
  appendNote?: { id: string; text: string; url: string }
  addToTop?: 'task' | 'day_entry'
  dayList?: { day: number; tasks: Entry[]; insert?: { neighbor: string; edge: 'before' | 'after' } }
  reorder?: {
    kind: 'task' | 'list' | 'day_entry'
    target: string
    neighbor: string
    edge: 'before' | 'after'
    occurrence?: number
  }
  series?: { id: string; day: number; scope: 'once' | 'future' | 'all'; change?: Plan; exceptionId?: string }[]
  editList?: ListEdit & { id: string }
  allowLate?: boolean
  /** Finish this work only while the alert that offered it still stands. */
  alert?: { id: string; at: number }
}
type Kind = 'items' | 'lists' | 'tags' | 'views'
type Edit = { kind: Kind; id: string; revision: number; value: Entity | null }

function readPlan(p: RawPlan): Plan {
  return {
    id: p.id,
    revision: p.revision,
    day: fromISO(p.day),
    start: p.start,
    minutes: p.minutes,
    order: p.order,
    ...(p.day_orders && { dayOrders: p.day_orders }),
    finished: p.finished,
    ...(p.routine && { routine: true }),
    alert: p.alert,
    carry: p.carry ?? undefined,
    repeat: p.repeat ?? undefined,
    monthAnchor: p.month_anchor ?? undefined,
    until: p.until ? fromISO(p.until) : undefined,
    skip: p.skip.map(fromISO),
  }
}
function writePlan(p: Plan): RawPlan {
  return {
    id: p.id,
    revision: p.revision ?? 0,
    day: iso(p.day),
    start: p.start,
    minutes: Math.round(p.minutes),
    order: p.order,
    ...(p.dayOrders && { day_orders: p.dayOrders }),
    finished: p.finished,
    ...(p.routine && { routine: true }),
    alert: p.alert,
    carry: p.carry ?? null,
    repeat: p.repeat ?? null,
    month_anchor: p.repeat === 'monthly' ? (p.monthAnchor ?? null) : null,
    until: p.repeat && p.until != null ? iso(p.until) : null,
    skip: p.repeat ? (p.skip ?? []).map(iso) : [],
  }
}
const readDeadline = (i: Pick<RawItem, 'done' | 'due' | 'due_repeat' | 'completions'>) => ({
  done: i.done,
  due: i.due ? fromISO(i.due) : null,
  dueRepeat: i.due_repeat ?? undefined,
  completions: i.completions.map(readCompletion),
})
const noDeadline = { due: null, dueRepeat: undefined, completions: [] }
function names(arr: Label[]) {
  const byId = new Map(arr.map((x) => [x.id, x.name]))
  return (id: string) => byId.get(id)!
}
type Lookup = (key: string) => string
function readFilter(v: RawFilter, list: Lookup, tag: Lookup) {
  return {
    lists: v.lists.map(list),
    excludeLists: v.exclude_lists.map(list),
    tagsAll: v.tags_all.map(tag),
    tagsAny: v.tags_any.map(tag),
    tagsNone: v.tags_none.map(tag),
    overdue: v.overdue,
    dueWithin: v.due_within_days ?? undefined,
    noUpcoming: v.no_upcoming,
    hasTimeSlot: v.has_time_slot ?? undefined,
    untagged: v.untagged,
    recurring: v.recurring,
    minEstimateMinutes: v.min_estimate_minutes ?? undefined,
    maxEstimateMinutes: v.max_estimate_minutes ?? undefined,
    noEstimate: v.no_estimate,
  }
}
function writeFilter(v: View, resolveList: Lookup, resolveTag: Lookup): RawFilter {
  return {
    lists: v.lists.map(resolveList),
    exclude_lists: (v.excludeLists ?? []).map(resolveList),
    tags_all: (v.tagsAll ?? []).map(resolveTag),
    tags_any: (v.tagsAny ?? []).map(resolveTag),
    tags_none: (v.tagsNone ?? []).map(resolveTag),
    overdue: !!v.overdue,
    due_within_days: v.dueWithin ?? null,
    no_upcoming: !!v.noUpcoming,
    has_time_slot: v.hasTimeSlot ?? null,
    untagged: !!v.untagged,
    recurring: !!v.recurring,
    min_estimate_minutes: v.minEstimateMinutes ?? null,
    max_estimate_minutes: v.maxEstimateMinutes ?? null,
    no_estimate: !!v.noEstimate,
  }
}

type FilterCatalog = Pick<Snapshot, 'lists' | 'tags'>
// A window owns only the rules and IDs. Resolve names against the same
// catalog as the task rows, and never expand a broken selection to all lists.
export function customView(v: RawFilter, c: FilterCatalog): View | undefined {
  const filter = readFilter(v, names(c.lists), names(c.tags))
  if (
    ![filter.lists, filter.excludeLists, filter.tagsAll, filter.tagsAny, filter.tagsNone].every((names) =>
      names.every(Boolean),
    ) ||
    filter.excludeLists.length >= c.lists.length
  )
    return
  return { name: 'Custom filter', ...filter }
}
// An exclusion for a deleted label can never match. Drop just that rule
// from an active filter. An incoming agent request must still resolve in full.
export function localFilter(v: RawFilter, c: FilterCatalog) {
  const lists = new Set(c.lists.map((l) => l.id))
  const tags = new Set(c.tags.map((t) => t.id))
  const exclude_lists = v.exclude_lists.filter((id) => lists.has(id))
  const tags_none = v.tags_none.filter((id) => tags.has(id))
  const rules =
    exclude_lists.length === v.exclude_lists.length && tags_none.length === v.tags_none.length
      ? v
      : { ...v, exclude_lists, tags_none }
  const view = customView(rules, c)
  if (view && customLabel(view)) return { rules, view }
}

export function customRules(v: View, c: FilterCatalog): RawFilter {
  const ids = (records: Label[]) => {
    const byName = new Map(records.map((x) => [x.name, x.id]))
    return (name: string) => byName.get(name)!
  }
  return writeFilter(v, ids(c.lists), ids(c.tags))
}

// Planner accepts UTC leap seconds. JavaScript cannot represent them, so
// display the last millisecond of that minute and keep the original in the snapshot.
function captureTime(value: string | null) {
  if (value === null) return null
  const time = Date.parse(value.replace(/:60(?:\.\d+)?Z$/, ':59.999Z'))
  return Number.isFinite(time) ? time : null
}
// UUIDs are lowercase ASCII, so code-unit ordering matches the database.
export const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
export function library(state: Snapshot, reuse?: ReadonlyMap<string, Item>): Library {
  const list = names(state.lists),
    tag = names(state.tags)
  const lists = state.lists.map((x) => x.name)
  const views: View[] = [
    ...builtInViews,
    ...state.views.map((v) => ({
      id: v.id,
      revision: v.revision,
      name: v.name,
      focusOnOpen: v.focus_on_open,
      ...readFilter(v, list, tag),
    })),
  ]
  const sort = new Map(state.lists.map((x, k) => [x.id, k]))
  const items = state.items
    .slice()
    .sort((a, b) => sort.get(a.list)! - sort.get(b.list)! || a.order - b.order || compareIds(a.id, b.id))
    .map(
      (i) =>
        reuse?.get(i.id) ?? {
          id: i.id,
          revision: i.revision,
          title: i.title,
          list: list(i.list),
          order: i.order,
          tags: i.tags.map(tag),
          plans: i.plans.map(readPlan),
          event: i.event,
          focus: i.focus,
          ...readDeadline(i),
          dueAlert: i.due_alert,
          notes: i.notes,
          url: i.url,
          timing: i.timing,
          checklist: readSteps(i.checklist),
          keepOnList: i.keep_on_list,
          estimateMinutes: i.estimate_minutes,
          createdAt: captureTime(i.created_at),
        },
    )
  return { lists, views, items }
}
export function equivalent(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => equivalent(v, b[i]))
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const left = a as Record<string, unknown>,
      right = b as Record<string, unknown>
    return (
      Object.keys(left).length === Object.keys(right).length &&
      Object.entries(left).every(([k, v]) => equivalent(v, right[k]))
    )
  }
  return false
}
function diff(state: Snapshot, lib: Library, options: SaveOptions): Edit[] {
  const changes: Edit[] = []
  function compare<T extends Entity>(kind: Kind, old: T[], next: T[]) {
    const byId = new Map(old.map((x) => [x.id, x]))
    for (const row of next) {
      const prior = byId.get(row.id)
      if (!equivalent(prior, row)) changes.push({ kind, id: row.id, revision: row.revision, value: row })
      byId.delete(row.id)
    }
    for (const prev of byId.values()) changes.push({ kind, id: prev.id, revision: prev.revision, value: null })
  }
  const lists = lib.lists.map((name) => {
    const edit = options.editList?.name === name ? options.editList : undefined
    const prior = state.lists.find((v) => (edit ? v.id === edit.id : v.name === name))
    return {
      name,
      id: prior?.id ?? edit?.id ?? uid(),
      color: edit?.color ?? prior?.color ?? '',
      keep_on_list: edit?.keep_on_list ?? prior?.keep_on_list ?? false,
      exclude_from_search: edit?.exclude_from_search ?? prior?.exclude_from_search ?? false,
      revision: prior?.revision ?? 0,
      order: prior?.order ?? 0,
    }
  })
  const homes = new Map(lists.map((x) => [x.name, x.id]))
  function resolveList(name: string) {
    const id = homes.get(name)
    if (!id) throw Error('The list changed. Reopen the item to see its new location.')
    return id
  }
  const tags = state.tags.slice()
  const labels = new Map(tags.map((t) => [nameKey(t.name), t.id]))
  function resolveTag(label: string) {
    const name = label.trim().replace(/^#/, '')
    const found = labels.get(nameKey(name))
    if (found) return found
    const id = uid()
    tags.push({ id, name, revision: 0 })
    labels.set(nameKey(name), id)
    return id
  }
  const views = lib.views
    .filter((v) => !builtInViews.some((builtIn) => builtIn.name === v.name))
    .map((v) => ({
      id: v.id ?? uid(),
      revision: v.revision ?? 0,
      name: v.name,
      focus_on_open: v.focusOnOpen ?? 'keep',
      ...writeFilter(v, resolveList, resolveTag),
    }))
  const items: RawItem[] = []
  const oldItems = new Map(state.items.map((i) => [i.id, i]))
  for (const i of lib.items) {
    const list = resolveList(i.list)
    const was = oldItems.get(i.id)
    items.push({
      id: i.id,
      revision: i.revision ?? 0,
      title: i.title,
      list,
      order: was?.list === list ? was.order : (items.at(-1)?.order ?? 0) + 1024,
      tags: [...new Set(i.tags.map(resolveTag))],
      plans: i.plans.map(writePlan),
      event: i.event,
      done: i.done,
      focus: i.focus,
      due: i.due === null ? null : iso(i.due),
      due_alert: i.dueAlert,
      due_repeat: i.dueRepeat ?? null,
      completions: i.completions.map(writeCompletion),
      notes: i.notes ?? '',
      url: i.url ?? '',
      timing: i.timing ?? '',
      checklist: writeSteps(i.checklist, was?.checklist),
      keep_on_list: i.keepOnList,
      ...(i.estimateMinutes !== undefined && { estimate_minutes: i.estimateMinutes }),
      // The service records the capture time. No edit changes it.
      created_at: was?.created_at ?? null,
    })
  }
  compare('lists', state.lists, lists)
  compare('views', state.views, views)
  compare('tags', state.tags, tags)
  compare('items', state.items, items)
  return changes
}

// Convert a form into named operations with individual revision checks. The
// server applies all steps in one transaction and determines series exceptions.
function slot(p: RawPlan) {
  return {
    day: p.day,
    start:
      p.start === null
        ? undefined
        : [Math.floor(p.start / 60), p.start % 60].map((n) => String(n).padStart(2, '0')).join(':'),
    minutes: p.minutes,
    repeat: p.repeat,
    until: p.until,
  }
}
function leads(value: string) {
  return value === 'off' ? { off: true } : { minutes_before: value.split(',').map(Number) }
}

/** Match the same fields on Lists and Day. On save, report the names used by
 * the first match, which may span a list and several tags. Work in folded
 * offsets throughout because one letter can expand to several. */
export function matchesTaskText(i: Item, text: string, matched?: (kind: 'lists' | 'tags', name: string) => void) {
  const own = foldText([i.title, i.notes, ...i.checklist.map((s) => s.title), i.url].join(' '))
  if (own.includes(text)) return true
  const labels = [foldText(i.list), ...i.tags.map((tag) => '#' + foldText(tag))]
  const start = [own, ...labels].join(' ').indexOf(text)
  if (start < 0) return false
  if (matched) {
    let offset = own.length + 1
    for (let n = 0; n < labels.length && offset < start + text.length; n++) {
      offset += labels[n].length
      if (offset > start) matched(n ? 'tags' : 'lists', n ? i.tags[n - 1] : i.list)
      offset++
    }
  }
  return true
}

export function commandsFor(
  state: Snapshot,
  lib: Library,
  options: SaveOptions,
  index?: ReadonlyMap<string, RawItem>,
): Batch {
  function reviewed(batch: Batch) {
    if (!options.group) return batch
    const { view, text } = options.group
    const labels = new Map<string, Entity>()
    if (text) {
      const touched = new Set(batch.guard.map((g) => g.id))
      const names = {
        lists: new Map(state.lists.map((l) => [l.name, l])),
        tags: new Map(state.tags.map((t) => [t.name, t])),
      }
      for (const item of lib.items) {
        if (!touched.has(item.id)) continue
        const visible = matchesTaskText(item, text, (kind, name) => {
          const label = names[kind].get(name)
          if (!label) throw Error('The list or tag changed. Review the tasks again.')
          labels.set(label.id, { id: label.id, revision: label.revision })
        })
        if (!visible) throw Error('These tasks changed. Review the latest list.')
      }
    }
    const group: NonNullable<Batch['group']> = { labels: [...labels.values()] }
    if (view?.id) group.view = { id: view.id, revision: view.revision! }
    else if (view && openTasksOnly(view))
      group.conditions = {
        overdue: !!view.overdue,
        due_within_days: view.dueWithin ?? null,
        no_upcoming: !!view.noUpcoming,
      }
    if (group.view || group.conditions || labels.size) batch.group = group
    return batch
  }
  if (options.build) return reviewed(options.build(state, index))
  if (options.appendNote) {
    // The server adds to its latest notes, so this needs no revision guard.
    // The link chose this task, so it must still be there when the note lands.
    const { id, text, url } = options.appendNote
    if (!(index ? index.get(id) : state.items.find((i) => i.id === id)))
      throw Error('This task was deleted. Go back to choose another action.')
    return { steps: [{ name: 'append_note', arguments: { id, text, expected_url: url } }], guard: [] }
  }
  if (options.dayList) {
    // One reviewed batch gives the whole selection one Undo. Bind each
    // deadline decision to the exact task revision and day shown in review.
    const day = iso(options.dayList.day)
    const guard: { id: string; revision: number }[] = []
    const steps: Step[] = []
    const { tasks, insert, day: date } = options.dayList
    const top = !insert && options.addToTop === 'day_entry'
    // A move appends, so place it before the first entry on this date, even
    // when that entry is hidden by the current view. Prepend in reverse order.
    let first =
      top && tasks.some(({ p }) => p)
        ? state.items
            .flatMap((i) =>
              i.plans.filter(
                (p) =>
                  p.start === null && (p.repeat ? occurrences(readPlan(p), date, date).length : p.day === day),
              ),
            )
            .sort(
              (a, b) =>
                (a.day_orders?.[day] ?? a.order) - (b.day_orders?.[day] ?? b.order) || compareIds(a.id, b.id),
            )[0]?.id
        : undefined
    for (const { i, p } of top || insert?.edge === 'after' ? [...tasks].reverse() : tasks) {
      const task = index ? index.get(i.id) : state.items.find((x) => x.id === i.id)
      if (!task || task.revision !== i.revision || task.done || task.event)
        throw Error('These tasks changed. Go back and review the latest list.')
      guard.push({ id: task.id, revision: task.revision })
      const confirm_past_due =
        task.due && task.due < day ? { task_id: task.id, revision: task.revision, due: task.due, day } : undefined
      // A series projection has a synthetic id. Convert only the selected
      // occurrence, then order the newly detached entry in this same batch.
      const id = !p || p.series ? uid() : p.id
      if (p) {
        const target = { id: seriesKey(p), expected_revision: p.revision, day, confirm_past_due }
        if (p.start === null)
          steps.push({
            name: 'move_day_entry',
            arguments: {
              ...target,
              ...(p.series && { occurrence: iso(p.day), scope: 'once', exception_id: id }),
            },
          })
        else
          steps.push({
            name: 'move_session_to_day_list',
            arguments: {
              ...target,
              ...(p.series ? { occurrence: iso(p.day), exception_id: id } : {}),
              clear_timed_alert: !!p.alert,
            },
          })
      } else {
        steps.push({
          name: 'add_to_day_list',
          arguments: { task_id: task.id, id, day, at_top: top, confirm_past_due },
        })
      }
      const position = insert
        ? { [insert.edge]: insert.neighbor }
        : p && first && top
          ? { before: first }
          : undefined
      if (position)
        steps.push({
          name: 'reorder_day_entry',
          arguments: { id, expected_revision: !p || p.series ? 0 : p.revision, ...position },
        })
      first = id
    }
    return reviewed({ steps, guard })
  }
  // Send the selected row and its visible neighbor. Only the database can
  // decide if a rebalance is needed, including hidden rows and tied keys.
  if (options.reorder) {
    const { kind, target, neighbor, edge, occurrence } = options.reorder
    const lookup = (key: string) => {
      if (kind === 'list') return state.lists.find((l) => l.name === key)
      if (kind === 'task') return index ? index.get(key) : state.items.find((i) => i.id === key)
      for (const i of state.items) {
        const p = i.plans.find((p) => p.id === key && p.start === null)
        if (p) return p
      }
    }
    const row = lookup(target),
      dest = lookup(neighbor)
    if (!row || !dest || row === dest) throw Error('The order changed. Refresh and try again.')
    return {
      steps: [
        {
          name: 'reorder_' + kind,
          arguments: {
            id: row.id,
            expected_revision: row.revision,
            [edge]: dest.id,
            ...(kind === 'day_entry' &&
              'repeat' in row &&
              row.repeat &&
              occurrence !== undefined && { occurrence: iso(occurrence) }),
          },
        },
      ] as Step[],
      guard: [],
    }
  }
  // Only a deliberate item edit can generate task commands. A stale draft or
  // catalog edit that lacks another client's new row must never delete it.
  const item = options.item
  const prior = item && (index ? index.get(item.id) : state.items.find((i) => i.id === item.id))
  if (item?.value && (item.value.id !== item.id || item.value.revision !== prior?.revision))
    throw Error('This item changed elsewhere. Close and reopen it before saving.')
  const edits = item
    ? diff(
        { ...state, items: prior ? [prior] : [], views: [] },
        { lists: state.lists.map((l) => l.name), items: item.value ? [item.value] : [], views: [] },
        options,
      )
    : diff({ ...state, items: [] }, { ...lib, items: [] }, options)
  const steps: Step[] = [],
    ordering: Step[] = []
  const guard: { id: string; revision: number }[] = []
  function add(name: string, args: Record<string, unknown>) {
    steps.push({ name, arguments: args })
  }
  function position(name: string, ref: { id: string; expected_revision: number }, ids: string[]) {
    const next = ids[ids.indexOf(ref.id) + 1]
    ordering.unshift({ name, arguments: { ...ref, before: next } })
  }
  function adjust(
    source: string,
    ref: { id: string; expected_revision: number },
    v: string,
    extra: Record<string, unknown> = {},
  ) {
    add(v ? 'set_reminder' : 'delete_reminder', {
      ...ref,
      source,
      ...extra,
      ...(!v
        ? {}
        : source === 'deadline'
          ? { when_due: v === 'before' ? 'day_before' : 'on_date' }
          : v.includes(':')
            ? { clock: v }
            : leads(v)),
    })
  }
  for (const edit of edits.filter((x) => x.kind === 'tags' && x.value)) {
    const tag = edit.value as Label
    add('create_tag', { id: tag.id, name: tag.name })
  }
  for (const { kind, id, revision, value } of edits) {
    const ref = { id, expected_revision: revision }
    if (kind === 'tags') continue
    if (kind === 'lists') {
      const before = state.lists.find((l) => l.id === id),
        after = value as List | null
      if (!after) add('delete_list', ref)
      else {
        if (!before) add('create_list', { id, name: after.name })
        else if (before.name !== after.name) add('rename_list', { ...ref, name: after.name })
        if ((before?.color ?? '') !== after.color) add('set_list_color', { ...ref, color: after.color })
        if ((before?.keep_on_list ?? false) !== after.keep_on_list)
          add('set_list_keep_on_list', { ...ref, keep_on_list: after.keep_on_list })
        if ((before?.exclude_from_search ?? false) !== after.exclude_from_search)
          add('set_list_exclude_from_search', { ...ref, exclude_from_search: after.exclude_from_search })
      }
      continue
    }
    if (kind === 'views') {
      const before = state.views.find((v) => v.id === id),
        v = value as RawView | null
      if (!v) add('delete_view', ref)
      else {
        const filter = {
          lists: v.lists,
          exclude_lists: v.exclude_lists,
          all_lists: !v.lists.length,
          tags_all: v.tags_all,
          tags_any: v.tags_any,
          tags_none: v.tags_none,
          focus_on_open: v.focus_on_open,
          overdue: v.overdue,
          due_within_days: v.due_within_days,
          no_upcoming: v.no_upcoming,
          has_time_slot: v.has_time_slot,
          untagged: v.untagged,
          recurring: v.recurring,
          min_estimate_minutes: v.min_estimate_minutes,
          max_estimate_minutes: v.max_estimate_minutes,
          no_estimate: v.no_estimate,
        }
        if (!before) add('create_view', { id, name: v.name, ...filter })
        else {
          if (before.name !== v.name) add('rename_view', { ...ref, name: v.name })
          if (!equivalent({ ...before, name: v.name }, v)) add('update_view', { ...ref, ...filter })
        }
      }
      continue
    }
    const old = prior,
      i = value as RawItem | null
    if (old) guard.push({ id, revision })
    if (!i) {
      if (old?.event) add('delete_event', { ...ref, scope: 'all' })
      else add('delete_task', ref)
      continue
    }
    if (!old) {
      const create = { id, title: i.title, list_id: i.list, notes: i.notes, url: i.url, tags: i.tags }
      if (i.event) add('create_event', { ...create, plan_id: i.plans[0].id, ...slot(i.plans[0]) })
      else {
        add('create_task', {
          ...create,
          ...(i.estimate_minutes !== undefined && { estimate_minutes: i.estimate_minutes }),
          checklist: i.checklist.map(({ id, title }) => ({ id, title })),
          at_top: options.addToTop === 'task',
        })
        for (const s of i.checklist) if (s.done) add('complete_step', { id: s.id, expected_revision: 0 })
      }
    } else {
      const estimateChanged = old.estimate_minutes !== i.estimate_minutes
      if (
        old.title !== i.title ||
        old.notes !== i.notes ||
        old.url !== i.url ||
        estimateChanged ||
        (i.event && old.list !== i.list)
      ) {
        add(i.event ? 'update_event' : 'update_task', {
          ...ref,
          title: i.title,
          notes: i.notes,
          url: i.url,
          ...(estimateChanged && { estimate_minutes: i.estimate_minutes ?? null }),
          ...(i.event ? { list_id: i.list } : {}),
        })
      }
      if (!i.event && old.list !== i.list) add('move_task_to_list', { ...ref, list_id: i.list })
      for (const tag of old.tags) if (!i.tags.includes(tag)) add('detach_tag', { ...ref, tag_id: tag })
      for (const tag of i.tags) if (!old.tags.includes(tag)) add('attach_tag', { ...ref, tag_id: tag })
      steps.push(...stepCommands(id, old.checklist, i.checklist))
    }
    if ((old?.focus ?? false) !== i.focus) add('set_starred', { ...ref, starred: i.focus })
    if ((old?.timing ?? '') !== i.timing) adjust('item', ref, i.timing)
    if (!i.event) {
      if ((old?.keep_on_list ?? false) !== i.keep_on_list)
        add('set_keep_on_list', { ...ref, keep_on_list: i.keep_on_list })
      const { edits, completing } = deadlineSteps(ref, old ? readDeadline(old) : noDeadline, readDeadline(i))
      if (old?.due_alert && !i.due_alert) adjust('deadline', ref, '')
      steps.push(...edits)
      if (i.due_alert && old?.due_alert !== i.due_alert) adjust('deadline', ref, i.due_alert)
      steps.push(...completing)
      if ((old?.done ?? false) !== i.done) add(i.done ? 'complete_task' : 'reopen_task', ref)
    }
    const handled = new Set<string>()
    for (const p of old?.plans ?? []) {
      const sel = options.series?.find((c) => c.id === p.id)
      handled.add(p.id)
      if (sel?.exceptionId) handled.add(sel.exceptionId)
      const current = i.plans.find((x) => x.id === p.id)
      const newPlan = sel ? (sel.change ? writePlan(sel.change) : undefined) : current
      const planRef = { id: p.id, expected_revision: p.revision }
      if (!newPlan) {
        const choice = sel ? { occurrence: iso(sel.day), scope: sel.scope } : {}
        if (i.event) add('delete_event', { ...ref, plan_id: p.id, ...choice })
        else if (p.start === null) add('remove_from_day_list', { ...planRef, ...choice })
        else add('unschedule_session', { ...planRef, ...choice })
        continue
      }
      // The first edit in a series can split it. All following operations
      // apply to the resulting plan, in this same transaction, before the
      // server stamps the new revisions. A new exception starts at revision 0.
      let currentRef = planRef
      const chosen = sel ? iso(sel.day) : p.day
      let day = chosen
      let alert = p.alert,
        carry = p.carry ?? ''
      let scope = sel?.scope ?? 'all'
      let exception = sel?.exceptionId
      let repeats = !!p.repeat
      const revised = sel && i.plans.find((x) => x.id === (sel.exceptionId ?? p.id))
      let followUp = false
      function target(withScope = true) {
        if (!repeats) return {}
        // After a change of frequency the selected date may no longer
        // occur. Address the whole series' reminders by a real date in
        // the revised rule. Finish still acts only on the selected date.
        const first = followUp && withScope && revised ? nextOccurrence(readPlan(revised)) : undefined
        return {
          occurrence: first ? iso(first.day) : day,
          exception_id: exception,
          ...(withScope ? { scope } : {}),
        }
      }
      function applied() {
        if (exception) currentRef = { id: exception, expected_revision: 0 }
        repeats = scope !== 'once' && !!newPlan?.repeat
        day = newPlan!.day
        scope = 'all'
        exception = undefined
        followUp = true
      }
      const ruleChanged = scope !== 'once' && (p.repeat !== newPlan.repeat || p.until !== newPlan.until)
      const rule = !ruleChanged
        ? undefined
        : newPlan.repeat
          ? { action: 'set', repeat: newPlan.repeat, until: newPlan.until }
          : { action: 'remove' }
      if (p.start === null) {
        if (newPlan.start !== null) {
          add('schedule_day_entry', {
            ...currentRef,
            ...target(),
            day: newPlan.day,
            start: slot(newPlan).start,
            minutes: newPlan.minutes,
            rule,
          })
          carry = alert
          alert = ''
          applied()
        } else if (newPlan.day !== day || ruleChanged) {
          add('move_day_entry', { ...currentRef, ...target(), day: newPlan.day, rule })
          applied()
        }
      } else if (newPlan.start === null) {
        // The server checks that this is an open session and restores
        // any carried clock. Treat a further clock edit as a separate step.
        add('move_session_to_day_list', {
          ...currentRef,
          ...target(false),
          day: newPlan.day,
          clear_timed_alert: !!p.alert,
        })
        alert = carry
        carry = ''
        applied()
        if (!p.repeat && newPlan.repeat)
          add('set_recurrence', { ...currentRef, repeat: newPlan.repeat, until: newPlan.until })
      } else {
        if (day !== newPlan.day || p.start !== newPlan.start || p.minutes !== newPlan.minutes || ruleChanged) {
          add(i.event ? 'reschedule_event' : 'reschedule_session', {
            ...currentRef,
            ...target(),
            day: newPlan.day,
            start: slot(newPlan).start,
            minutes: newPlan.minutes,
            rule,
          })
          applied()
        }
      }
      if (newPlan.finished !== p.finished) {
        const action = newPlan.start === null ? 'day_entry' : 'session'
        add((newPlan.finished ? 'finish_' : 'reopen_') + action, { ...currentRef, ...target(false) })
        applied()
      }
      if (newPlan.alert !== alert) {
        adjust('plan', currentRef, newPlan.alert, target())
        applied()
      }
      if ((newPlan.carry ?? '') !== carry && newPlan.start !== null) {
        adjust('carried_clock', currentRef, newPlan.carry ?? '', target())
      }
      // Reordering on the same date uses the explicit reorder action above.
      // A detached date can have a different order from the series default.
      if (
        newPlan.start === null &&
        (!newPlan.repeat || sel?.scope === 'once') &&
        (p.start !== null || chosen !== newPlan.day)
      ) {
        const date = fromISO(newPlan.day)
        const same = plansFor(lib.items, date, date)
          .map(({ p }) => p)
          .filter((x) => x.start === null)
          .sort(planOrder)
        position(
          'reorder_day_entry',
          { id: sel?.exceptionId ?? p.id, expected_revision: sel?.exceptionId ? 0 : p.revision },
          same.map(seriesKey),
        )
      }
    }
    for (const p of i.plans) {
      if (handled.has(p.id)) continue
      if (!i.event) {
        if (p.start === null)
          add('add_to_day_list', {
            task_id: id,
            id: p.id,
            day: p.day,
            at_top: options.addToTop === 'day_entry',
            ...(p.repeat && { repeat: p.repeat, until: p.until }),
          })
        else add('schedule_session', { task_id: id, id: p.id, ...slot(p) })
      } else if (old || p !== i.plans[0]) {
        throw Error('Add additional appointments separately.')
      }
      const planRef = { id: p.id, expected_revision: 0 }
      const occurrence = p.repeat ? { occurrence: p.day, scope: 'all' } : {}
      if (p.alert) adjust('plan', planRef, p.alert, occurrence)
      if (p.carry) adjust('carried_clock', planRef, p.carry, occurrence)
      if (p.finished) add('finish_session', planRef)
    }
  }
  return { steps: [...steps, ...ordering], guard }
}
