import type { Step } from './checklist.ts'
import { settled, type Completion, type DueRepeat } from './deadlines.ts'
import { forwardJumps, instantAt, local } from './zoneTime.ts'

export const at = (d: number) => new Date(d * 86400000)
export const iso = (d: number) => at(d).toISOString().slice(0, 10)
export const fromISO = (value: string) =>
  Math.round((Date.parse(value + 'T00:00:00Z') - at(0).getTime()) / 86400000)
// Match the service's four-digit civil years.
export const firstDate = fromISO('0001-01-01')
export const lastDate = fromISO('9999-12-31')
const labelFormats = new Map<string, Intl.DateTimeFormat>()
export function name(
  d: number,
  opts: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' },
) {
  const key = JSON.stringify(opts)
  if (!labelFormats.has(key)) labelFormats.set(key, new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }))
  return labelFormats.get(key)!.format(at(d))
}
export const weekday = (d: number) => name(d, { weekday: 'short' })
export const dateLabel = (d: number) => name(d, { month: 'short', day: 'numeric' })
export const datedLabel = (d: number) =>
  at(d).getUTCFullYear() === at(today).getUTCFullYear()
    ? dateLabel(d)
    : name(d, { month: 'short', day: 'numeric', year: 'numeric' })
export const monday = (d: number) => Math.floor((d + 3) / 7) * 7 - 3
export const clock = (n: number) =>
  String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
export function time(n: number, full = true) {
  return (
    (Math.floor(n / 60) % 12 || 12) +
    (n % 60 ? ':' + String(n % 60).padStart(2, '0') : '') +
    (full ? (n % 1440 < 720 ? ' AM' : ' PM') : '')
  )
}
// Resolve the start in Planner's zone. Only the duration counts elapsed minutes.
export function blockTimes(day: number, minute: number, duration: number) {
  const start = instantAt(clockZone, day, minute)
  const wall = (at: number) => Math.floor(local(clockZone, at) / 60000) - day * 1440
  return { start: wall(start), end: wall(start + duration * 60000) }
}
export function range(t: number, l: number, day: number) {
  const { start, end } = blockTimes(day, t, l)
  return (
    time(start, Math.floor(start / 720) !== Math.floor(end / 720)) +
    ' – ' +
    time(end) +
    (end > 1440 ? ' next day' : end <= start ? ' (' + l + ' min)' : '')
  )
}
export function clockLabel(value: string) {
  const [hours, minutes] = value.split(':').map(Number)
  return time(hours * 60 + minutes)
}
export const sequence = (length: number, start = 0) => Array.from({ length }, (_, i) => i + start)

export type View = {
  id?: string
  revision?: number
  name: string
  lists: string[]
  excludeLists?: string[]
  tagsAll?: string[]
  tagsAny?: string[]
  tagsNone?: string[]
  // Only focusOnOpen is saved. The current window overlays its own star filter.
  focusOnOpen?: 'keep' | 'on' | 'off'
  focus?: boolean
  // Deadline choices widen each other. Everything else narrows the view.
  overdue?: boolean
  dueWithin?: number
  noUpcoming?: boolean
  hasTimeSlot?: boolean
  untagged?: boolean
  recurring?: boolean
  minEstimateMinutes?: number
  maxEstimateMinutes?: number
  noEstimate?: boolean
}
// crypto.randomUUID requires a secure context. The LAN app also runs on HTTP.
export function uid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 15) | 64
  bytes[8] = (bytes[8]! & 63) | 128
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-')
}
export type Plan = {
  revision?: number
  id: string
  day: number
  start: number | null
  minutes: number
  carry?: string
  alert: string
  finished: boolean
  /** A single untimed occurrence detached from a repeating Day entry. */
  routine?: boolean
  order: number
  /** Positions on individual dates of a repeating Day entry, keyed by ISO date. */
  dayOrders?: Record<string, number>
  repeat?: 'daily' | 'weekly' | 'monthly'
  monthAnchor?: number
  until?: number
  skip?: number[]
  // Occurrence projections are never stored in the source task.
  series?: string
}
export type Item = {
  revision?: number
  order?: number
  id: string
  title: string
  list: string
  plans: Plan[]
  tags: string[]
  event: boolean
  focus: boolean
  keepOnList: boolean
  estimateMinutes?: number
  // Milliseconds, or null when the original capture time was never recorded.
  createdAt: number | null
  done: boolean
  due: number | null
  dueAlert: string
  dueRepeat?: DueRepeat
  completions: Completion[]
  notes?: string
  url?: string
  timing?: string
  checklist: Step[]
}
export const plan = (
  day: number,
  start: number | null = null,
  minutes = 60,
  alert = '',
  finished = false,
): Plan => ({ id: uid(), day, start, minutes, alert, finished, order: Date.now() })
export function item(title: string, list: string, plans: Plan[], options: Partial<Item> = {}): Item {
  return {
    id: uid(),
    title,
    list,
    plans,
    tags: [],
    event: false,
    focus: false,
    keepOnList: false,
    createdAt: null,
    done: false,
    due: null,
    dueAlert: '',
    completions: [],
    checklist: [],
    ...options,
  }
}
export const isRoutine = (p: Plan) => p.start === null && !!(p.repeat || p.routine)
export function isMissed(i: Item, p: Plan) {
  const passed = p.start === null ? p.day < today : ended(p)
  return !i.done && !i.event && !p.finished && !isRoutine(p) && passed && !settled(i, p.day)
}
/** A session lasts its advertised minutes even when the clocks change, so one
 * that began yesterday can still be running after midnight. */
export function ended(p: Plan) {
  if (p.start === null || p.day > today) return false
  return p.day < today - 1 || instantAt(clockZone, p.day, p.start) + p.minutes * 60000 <= moment * 60000
}
/** On a clock tick only yesterday and today can newly become missed. */
export function missedBetween(tasks: Item[], from: number, through: number) {
  return tasks
    .flatMap((i) =>
      i.done || i.event
        ? []
        : i.plans.flatMap((p) =>
            p.finished || isRoutine(p)
              ? []
              : occurrences(p, Math.max(from, p.day), through)
                  .filter((x) => isMissed(i, x))
                  .map((x) => ({ i, p: x })),
          ),
    )
    .sort((a, b) => planOrder(a.p, b.p))
}
export const overdue = (i: Item) => !i.done && i.due !== null && i.due < today
export type Entry = { i: Item; p?: Plan }
export const allPlans = (items: Item[]) => items.flatMap((i) => i.plans.map((p) => ({ i, p })))
export function freeTime(items: Item[], d: number, minutes: number, skip?: string, earliest = 540) {
  const occupied = plansFor(items, d - 1, d + 1)
    .filter(({ p }) => p.start !== null && p.id !== skip && seriesKey(p) !== skip)
    .map(({ p }) => {
      const start = instantAt(clockZone, p.day, p.start!)
      return { start, end: start + p.minutes * 60000 }
    })
  const start = Math.max(540, earliest, d === today ? now + 1 : 0)
  for (let t = Math.ceil(start / 15) * 15; t + minutes <= 1020; t += 15) {
    const slot = instantAt(clockZone, d, t)
    if (!occupied.some(({ start, end }) => start < slot + minutes * 60000 && end > slot)) return t
  }
  return null
}

// Moving a timed block preserves its duration. An untimed Day entry
// doesn't reserve time, so use the task's estimate when placing it.
export function sessionMinutes(i: Item, p?: Plan) {
  return p?.start != null ? p.minutes : (i.estimateMinutes ?? p?.minutes ?? 60)
}

export function suggestSession(items: Item[], day: number, previous?: Plan, estimate?: number) {
  const minutes = estimate ?? (previous?.start != null ? previous.minutes : 30)
  const after = previous?.start != null ? blockTimes(previous.day, previous.start, previous.minutes).end : 540
  const start =
    freeTime(items, day, minutes, undefined, after) ??
    (after > 540 ? freeTime(items, day, minutes) : null) ??
    Math.min(1440 - minutes, Math.max(after, day === today ? Math.ceil((now + 1) / 15) * 15 : 0))
  return plan(day, start, minutes)
}
export function nextMonth(d: number, offset = 1, anchor = at(d).getUTCDate()) {
  // Date.UTC would interpret years 1 through 99 as 1901 through 1999.
  const date = at(d)
  date.setUTCMonth(date.getUTCMonth() + offset + 1, 0)
  return date.setUTCDate(Math.min(anchor, date.getUTCDate())) / 86400000
}
// One series per schedule. Derive only the occurrences used by a given view.
export function seriesKey(p: Plan) {
  return p.series ?? p.id
}
// The same ordinal model as the server keeps exceptions on the right occurrence
// when a monthly series crosses a short month or is split into a new series.
function ordinal(p: Plan, d: number) {
  if (d <= p.day) return 0
  if (p.repeat === 'monthly') {
    const a = at(p.day),
      b = at(d)
    return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth()
  }
  return Math.floor((d - p.day) / (p.repeat === 'weekly' ? 7 : 1))
}
function nth(p: Plan, index: number) {
  if (index === 0) return p.day
  return p.repeat === 'monthly'
    ? nextMonth(p.day, index, p.monthAnchor)
    : p.day + index * (p.repeat === 'weekly' ? 7 : 1)
}
function occurrence(p: Plan, day: number): Plan {
  const result = { ...p, id: p.id + '@' + day, series: p.id, day }
  if (p.dayOrders) {
    result.order = p.dayOrders[iso(day)] ?? p.order
    delete result.dayOrders
  }
  return result
}
export function occurrences(p: Plan, from: number, to: number): Plan[] {
  if (!p.repeat) return p.day >= from && p.day <= to ? [p] : []
  const last = Math.min(to, p.until ?? to)
  if (last < p.day) return []
  const out: Plan[] = []
  const skipped = new Set(p.skip)
  for (let k = ordinal(p, from); ; k++) {
    const d = nth(p, k)
    if (!Number.isFinite(d) || d > last) break
    if (d >= from && !skipped.has(d)) out.push(occurrence(p, d))
  }
  return out
}
export function plansFor(items: Item[], from: number, to: number) {
  return items.flatMap((i) => i.plans.flatMap((p) => occurrences(p, from, to).map((p) => ({ i, p }))))
}
/** In Both, show booked work on the grid once per session. The standalone
 * Day list still includes the original entry. Match on the occurrence date
 * even when a series skips a day or a slot has already finished. */
export function calendarPlans(
  items: Item[],
  from: number,
  to: number,
  { hasTimeSlot, split }: { hasTimeSlot?: boolean; split: boolean },
) {
  const blocks = plansFor(items, from, to)
  if (!split && hasTimeSlot == null) return blocks
  const slots = blocks.filter(({ p }) => p.start !== null)
  if (hasTimeSlot) return slots
  const booked = new Set(slots.map(({ i, p }) => i.id + ':' + p.day))
  return blocks.filter(({ i, p }) => (p.start !== null ? hasTimeSlot == null : !booked.has(i.id + ':' + p.day)))
}
/** Keep the selected date on a series projection. Its storage ID is seriesKey(p). */
export function dayEntry(i: Pick<Item, 'plans'>, day: number): Plan | undefined {
  for (const plan of i.plans) {
    if (plan.start !== null) continue
    const entry = occurrences(plan, day, day)[0]
    if (entry) return entry
  }
}
/** Find an actual occurrence even if the series starts with a skipped date.
 * Supply the item when looking for work a completion hasn't settled. */
export function nextOccurrence(p: Plan, from = p.day, item?: Item): Plan | undefined {
  const open = (day: number) => !item || item.event || !settled(item, day)
  if (!p.repeat) return p.day >= from && open(p.day) ? p : undefined
  const last = p.until ?? lastDate
  const skipped = new Set(p.skip)
  for (let index = ordinal(p, from); ; index++) {
    const day = nth(p, index)
    if (!Number.isFinite(day) || day > last) return undefined
    if (day >= from && !skipped.has(day) && open(day)) return occurrence(p, day)
  }
}
export const nextOpen = (i: Item, p: Plan, from: number) => nextOccurrence(p, from, i)
// A completed deadline can already have settled the first occurrence.
export function upcoming(p: Plan, i: Item) {
  if (!p.repeat) return p
  const from = Math.max(p.day, today)
  return (
    nextOpen(i, p, from) ??
    nextOccurrence(p, from) ??
    occurrences(
      p,
      Math.max(p.day, Math.min(from, p.until ?? from) - 32 * ((p.skip?.length ?? 0) + 2)),
      Math.min(from, p.until ?? from),
    ).at(-1) ??
    p
  )
}
export const upcomingPlans = (i: Item) => i.plans.map((p) => upcoming(p, i))
export function editingAt(i: Item, p?: Plan) {
  if (!p?.series) return i
  return { ...i, plans: i.plans.map((x) => (x.id === p.series ? { ...x, day: p.day } : x)) }
}
export type Scope = 'once' | 'future' | 'all'
// Converting later Day entries to timed sessions must leave earlier dates
// untimed, otherwise an unchecked routine would suddenly count as Missed.
export function canEditEntireSeries(root: Plan, atDay: number, change: Plan | undefined) {
  return !(isRoutine(root) && atDay > root.day && change?.start != null)
}
// Keep ranks on surviving calendar dates only, even when a rule shifts.
function keepDayOrders(root: Plan, result: Plan, from = result.day) {
  delete result.dayOrders
  if (!root.dayOrders || result.start !== null || !result.repeat) return
  const skipped = new Set(result.skip)
  for (const [date, order] of Object.entries(root.dayOrders)) {
    const d = fromISO(date)
    if (d < from || d < result.day || d > (result.until ?? lastDate) || skipped.has(d)) continue
    if (nth(result, ordinal(result, d)) === d) (result.dayOrders ??= {})[date] = order
  }
}
export function reviseSeries(root: Plan, atDay: number, change: Plan | undefined, scope: Scope): Plan[] {
  if (scope === 'all' && !canEditEntireSeries(root, atDay, change))
    throw new Error(
      'To keep earlier Day entries untimed, schedule this occurrence or this and future occurrences.',
    )
  const retained: Plan[] = []
  if (scope !== 'all' && (scope === 'once' || atDay > root.day)) {
    const before: Plan =
      scope === 'once'
        ? { ...root, skip: [...(root.skip ?? []), atDay].sort((a, b) => a - b) }
        : { ...root, until: atDay - 1, skip: root.skip?.filter((d) => d < atDay) }
    keepDayOrders(root, before)
    if (nextOccurrence(before)) retained.push(before)
  }
  if (!change) return retained
  const shift = change.day - atDay
  const next: Plan = {
    ...change,
    id: scope === 'all' ? root.id : uid(),
    revision: scope === 'all' ? root.revision : undefined,
    repeat: scope === 'once' ? undefined : change.repeat,
    series: undefined,
    monthAnchor: undefined,
    skip: undefined,
  }
  if (scope === 'once' && root.start === null && next.start === null) next.routine = true
  else delete next.routine
  if (!next.repeat) {
    next.until = undefined
    if (root.start === null && next.start === null && !shift)
      next.order = root.dayOrders?.[iso(atDay)] ?? root.order
  } else {
    if (!shift) next.order = root.order
    if (next.until === root.until && root.until != null) next.until = root.until + shift
    if (scope === 'all') next.day = root.day + shift
    if (next.repeat === root.repeat && next.repeat === 'monthly') {
      next.monthAnchor = shift ? at(change.day).getUTCDate() : (root.monthAnchor ?? at(root.day).getUTCDate())
      if (scope === 'all' && shift) next.day = nextMonth(change.day, -ordinal(root, atDay))
    }
    // Checked or otherwise detached Day entries stay on their original
    // dates. Only timed series move their skips by occurrence number.
    if (next.repeat === root.repeat && (root.start !== null || next.start !== null)) {
      const first = scope === 'all' ? 0 : ordinal(root, atDay)
      next.skip = (root.skip ?? []).flatMap((day) => {
        const index = ordinal(root, day)
        if (index < first || nth(root, index) !== day) return []
        const shifted = nth(next, index - first)
        return next.until != null && shifted > next.until ? [] : [shifted]
      })
    } else {
      next.skip = (root.skip ?? []).filter(
        (d) =>
          (scope === 'all' || d >= atDay) &&
          d >= next.day &&
          (next.until == null || d <= next.until) &&
          nth(next, ordinal(next, d)) === d,
      )
    }
  }
  keepDayOrders(root, next, scope === 'all' ? next.day : atDay)
  return [...retained, next]
}
// Check a pair of civil-time rules without expanding all days in the calendar.
// Weekly and daily intersections repeat immediately. A Gregorian month paired
// with a weekday repeats on the 400-year calendar cycle, including leap days.
function firstSharedDay(a: Plan, b: Plan, start: number) {
  const end = Math.min(a.repeat ? (a.until ?? lastDate) : a.day, b.repeat ? (b.until ?? lastDate) : b.day)
  if (start > end) return null
  const spacing = (p: Plan) => (p.repeat === 'monthly' ? 31 : p.repeat === 'weekly' ? 7 : 1)
  const [stepping, tested] = spacing(a) > spacing(b) ? [a, b] : [b, a]
  const first = ordinal(stepping, start)
  const skips = new Set([...(a.skip ?? []), ...(b.skip ?? [])])
  const cycle = stepping.repeat === 'monthly' ? 4800 : 1
  // Each skipped matching occurrence may require trying the next full cycle.
  const final = first + (1 + skips.size) * cycle + 1
  for (let k = first; k <= final; k++) {
    const day = nth(stepping, k)
    if (day > end || !Number.isFinite(day)) break
    if (day >= start && !skips.has(day) && nth(tested, ordinal(tested, day)) === day) return day
  }
  return null
}
// Check the replacement against both other Day entries and any dates
// retained before the split. A detached occurrence is a single date.
export function replacementClash(root: Plan, replacements: Plan[], entries: Plan[]) {
  const replacement = replacements.at(-1)
  if (replacement?.start !== null) return
  const others = entries.filter((x) => x.id !== root.id).concat(replacements.slice(0, -1))
  if (replacement.repeat) return dayCollision(replacement, others)
  return dayEntry({ plans: others }, replacement.day)?.day
}

/** The first clash between a new Day series and any other Day entry.
 * Check singles without building one skip set per historical exception. */
export function dayCollision(series: Plan, entries: Plan[]) {
  const skipped = new Set(series.skip)
  for (const other of entries) {
    if (series.id === other.id || other.start !== null) continue
    if (other.repeat) {
      const day = firstSharedDay(series, other, Math.max(series.day, other.day))
      if (day !== null) return day
    } else if (
      other.day >= series.day &&
      other.day <= (series.until ?? lastDate) &&
      !skipped.has(other.day) &&
      nth(series, ordinal(series, other.day)) === other.day
    )
      return other.day
  }
}
function collision(a: Plan, day: number, b: Plan, otherDay: number) {
  const x = instantAt(clockZone, day, a.start!)
  const y = instantAt(clockZone, otherDay, b.start!)
  return x < y + b.minutes * 60000 && y < x + a.minutes * 60000
}

function conflictDay(a: Plan, b: Plan) {
  if (!a.repeat || !b.repeat) {
    // A long session can run into the following date across a clock jump.
    const day = a.repeat ? b.day : a.day
    for (const left of occurrences(a, day - 1, day + 1))
      for (const right of occurrences(b, day - 1, day + 1))
        if (collision(a, left.day, b, right.day)) return right.day
    return null
  }
  const start = Math.max(a.day, b.day)
  // The ordinary civil-time intersection can disappear when clocks fall
  // back. In that case continue to the next shared date.
  let first: number | null = null
  if (a.start! < b.start! + b.minutes && b.start! < a.start! + a.minutes) {
    first = firstSharedDay(a, b, start)
    while (first !== null && !collision(a, first, b, first)) first = firstSharedDay(a, b, first + 1)
  }
  if (first === start) return first
  // A forward jump can also bring otherwise separate blocks together,
  // including work spilling into the next date. Inspect one calendar cycle.
  const end = Math.min(first ?? lastDate, a.until ?? lastDate, b.until ?? lastDate, start + 146097)
  const scheduled = (p: Plan, day: number) =>
    day >= p.day && day <= (p.until ?? lastDate) && nth(p, ordinal(p, day)) === day && !p.skip?.includes(day)
  const across = (left: Plan, right: Plan, jump: { end: number; minutes: number }) => {
    // Only the last start before the jump and the first one after it
    // can newly intersect. Subtract the jump from the latter clock.
    const before = Math.ceil((jump.end - left.start!) / 1440) - 1
    const after = Math.ceil((jump.end - right.start!) / 1440)
    const delta = (after - before) * 1440 + right.start! - left.start! - jump.minutes
    if (
      delta < left.minutes &&
      delta > -right.minutes &&
      scheduled(left, before) &&
      scheduled(right, after) &&
      collision(left, before, right, after)
    )
      return left === b ? before : after
    return null
  }
  for (const jump of forwardJumps(clockZone, start, end)) {
    const overlap = across(a, b, jump) ?? across(b, a, jump)
    if (overlap !== null) return first === null ? overlap : Math.min(first, overlap)
  }
  return first
}

export function overlaps(items: Item[], i: Item, p: Plan) {
  if (p.start === null) return []
  const candidates = allPlans([...items.filter((x) => x.id !== i.id), i])
  return candidates
    .flatMap(({ i: owner, p: other }) => {
      if (seriesKey(other) === seriesKey(p) || other.start === null) return []
      const day = conflictDay(p, other)
      return day === null ? [] : [{ i: owner, p: { ...other, day } }]
    })
    .sort((a, b) => planOrder(a.p, b.p))
}
export function alertTimes(p: Plan, i: Item, defaults: string) {
  const value = p.alert || i.timing || defaults
  return !value || value === 'off' || p.start === null
    ? []
    : [...new Set(value.split(',').map(Number))].filter(Number.isFinite).sort((a, b) => b - a)
}
export let today = 0,
  now = 0,
  /** Whole minutes since 1970. Unlike `now`, it never repeats or skips. */
  moment = 0
export let clockZone = 'UTC'
export function readClock(zone: string, instant = new Date()) {
  const wall = Math.floor(local(zone, instant.getTime()) / 60000)
  const day = Math.floor(wall / 1440)
  return { day, minute: wall - day * 1440 }
}
export function updateClock(zone: string, instant = new Date()) {
  const clock = readClock(zone, instant)
  today = clock.day
  now = clock.minute
  moment = Math.floor(instant.getTime() / 60000)
  clockZone = zone
}
updateClock('UTC')

export function planOrder(a: Plan, b: Plan) {
  return (
    a.day - b.day ||
    (a.start ?? -1) - (b.start ?? -1) ||
    a.order - b.order ||
    seriesKey(a).localeCompare(seriesKey(b))
  )
}

// Keep ordinary moves to one item. Reindex only the affected date if its two
// neighboring order keys no longer have an integer gap.
export function normalizeDayOrder(items: Item[], moved: Plan, before?: string) {
  const siblings = plansFor(items, moved.day, moved.day)
    .map(({ p }) => p)
    .filter((p) => p.start === null && seriesKey(p) !== seriesKey(moved))
  const date = iso(moved.day)
  const order = moved.dayOrders?.[date] ?? moved.order
  if (Number.isSafeInteger(order) && siblings.every((p) => p.order !== order)) return items
  siblings.sort(planOrder)
  const index = siblings.findIndex((p) => p.id === before || seriesKey(p) === before)
  siblings.splice(index < 0 ? siblings.length : index, 0, moved)
  const positions = new Map(siblings.map((p, n) => [seriesKey(p), (n + 1) * 1024]))
  return items.map((i) => ({
    ...i,
    plans: i.plans.map((p) => {
      const order = positions.get(p.id)
      if (order === undefined) return p
      return p.repeat ? { ...p, dayOrders: { ...p.dayOrders, [date]: order } } : { ...p, order }
    }),
  }))
}
