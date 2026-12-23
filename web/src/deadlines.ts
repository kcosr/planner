import {
  at,
  datedLabel,
  firstDate,
  fromISO,
  iso,
  lastDate,
  name,
  nextMonth,
  today,
  type Item,
  type Plan,
} from './calendar.ts'

// The same rules as src/time/deadlines.rs. A repeating deadline keeps one task
// open and leaves a history entry each time the task is completed.
export type DueRepeat =
  | { every: 'daily' | 'weekly' }
  | { every: 'monthly' | 'yearly'; day: number }
  | { every: 'after_completion'; days: number }
export type Completion = { id: string; due: number; completedOn: number; nextDue: number }
export type RawCompletion = { id: string; due: string; completed_on: string; next_due: string }
export const maxRepeatDays = 36500

type Repeating = Pick<Item, 'due' | 'dueRepeat' | 'completions'> & { done?: boolean }

export const readCompletion = (c: RawCompletion): Completion => ({
  id: c.id,
  due: fromISO(c.due),
  completedOn: fromISO(c.completed_on),
  nextDue: fromISO(c.next_due),
})
export const writeCompletion = (c: Completion): RawCompletion => ({
  id: c.id,
  due: iso(c.due),
  completed_on: iso(c.completedOn),
  next_due: iso(c.nextDue),
})

const dayOfMonth = (day: number) => at(day).getUTCDate()
const inMonth = (day: number, anchor: number) => nextMonth(day, 0, anchor)

// The days a rule can stand for when its date is the last one in the month.
// February 28 can follow leap years, and April 30 can mean every month's end.
export function anchorChoices(rule: DueRepeat, due: number) {
  const day = dayOfMonth(due)
  if (inMonth(due, 31) !== due) return []
  if (rule.every === 'monthly') return [...new Set([day, rule.day, 31])].sort((a, b) => a - b)
  if (rule.every === 'yearly' && day === 28) return [28, 29]
  return []
}

// Keep an intended day that a shorter month hides. Any other date replaces it.
export function anchored(rule: DueRepeat, due: number): DueRepeat {
  if (rule.every !== 'monthly' && rule.every !== 'yearly') return rule
  const keep = rule.every === 'monthly' || (rule.day === 29 && at(due).getUTCMonth() === 1)
  return { every: rule.every, day: keep && inMonth(due, rule.day) === due ? rule.day : dayOfMonth(due) }
}
export function sameRule(a?: DueRepeat, b?: DueRepeat) {
  const key = (rule?: DueRepeat) =>
    rule && [rule.every, 'day' in rule && rule.day, 'days' in rule && rule.days].join()
  return key(a) === key(b)
}
export const validRepeat = ({ dueRepeat: rule }: Pick<Item, 'dueRepeat'>) =>
  rule?.every !== 'after_completion' ||
  (Number.isInteger(rule.days) && rule.days >= 1 && rule.days <= maxRepeatDays)

const supported = (day: number) => (day <= lastDate ? day : undefined)
function nth(rule: DueRepeat, due: number, n: number) {
  if (n === 0) return due
  switch (rule.every) {
    case 'daily':
      return supported(due + n)
    case 'weekly':
      return supported(due + n * 7)
    case 'monthly':
      return supported(nextMonth(due, n, rule.day))
    case 'yearly':
      return supported(nextMonth(due, n * 12, rule.day))
    case 'after_completion':
      return undefined
  }
}

// The first current or projected deadline on or after a date.
export function nextDue({ due, dueRepeat: rule }: Repeating, from: number) {
  if (due === null || due >= from) return due ?? undefined
  if (!rule) return undefined
  const a = at(due),
    b = at(from)
  const years = b.getUTCFullYear() - a.getUTCFullYear()
  const skipped =
    rule.every === 'daily'
      ? from - due
      : rule.every === 'weekly'
        ? Math.floor((from - due) / 7)
        : rule.every === 'monthly'
          ? years * 12 + b.getUTCMonth() - a.getUTCMonth()
          : years
  const day = nth(rule, due, skipped)
  return day === undefined || day >= from ? day : nth(rule, due, skipped + 1)
}

// A fixed schedule can pass over the dates that were missed. A deadline after
// completion has no later date until the work is done.
export function skipTo(i: Item) {
  if (i.done || !i.dueRepeat || i.dueRepeat.every === 'after_completion' || i.due === null || i.due >= today)
    return undefined
  return nextDue(i, today)
}
export const skipped = (i: Item, due: number): Item => ({
  ...i,
  due,
  dueRepeat: i.dueRepeat && anchored(i.dueRepeat, due),
})

// Settle one occurrence. A late completion never skips a deadline.
export function complete<T extends Repeating>(item: T, id: string, completedOn: number): T | undefined {
  const { due, dueRepeat: rule } = item
  if (due === null || !rule) return undefined
  const next = rule.every === 'after_completion' ? supported(completedOn + rule.days) : nth(rule, due, 1)
  if (next === undefined) return undefined
  return { ...item, due: next, completions: [...item.completions, { id, due, completedOn, nextDue: next }] }
}
// The task once its work is done today. A repeating task stays open.
export function finished<T extends Repeating & Pick<Item, 'done'>>(item: T, id = ''): T | undefined {
  if (!item.dueRepeat) return { ...item, done: true }
  return recorded(item, today) ? item : complete(item, id, today)
}
// An early completion can count forward to the date it settled. The same work
// on the same day is still one completion.
export function recorded({ due, dueRepeat: rule, completions }: Repeating, completedOn: number) {
  const last = completions.at(-1)
  return (
    rule?.every === 'after_completion' &&
    !!last &&
    last.nextDue === due &&
    last.completedOn + rule.days === due &&
    completions.some((c) => c.due === due && c.completedOn === completedOn)
  )
}
export function revert<T extends Repeating>(item: T): T {
  const last = item.completions.at(-1)
  if (!last) return item
  return {
    ...item,
    due: last.due,
    dueRepeat: item.dueRepeat && anchored(item.dueRepeat, last.due),
    completions: item.completions.slice(0, -1),
  }
}
// If the current deadline was counted from this completion, count it again.
export function correct<T extends Repeating>(item: T, id: string, completedOn: number): T {
  const { dueRepeat: rule } = item
  const old = item.completions.find((c) => c.id === id)
  const counts =
    rule?.every === 'after_completion' &&
    old === item.completions.at(-1) &&
    !!old &&
    item.due === old.nextDue &&
    item.due === old.completedOn + rule.days
  const next = counts ? supported(completedOn + rule.days) : undefined
  return {
    ...item,
    due: next ?? item.due,
    completions: item.completions.map((c) => (c === old ? { ...c, completedOn, nextDue: next ?? c.nextDue } : c)),
  }
}
export const forget = <T extends Repeating>(item: T, id: string): T => ({
  ...item,
  completions: item.completions.filter((c) => c.id !== id),
})

// Dates up to a completion, and the deadline it settled, read as done. That
// follows from the history, so it outlives the rule and the deadline. A date
// is open again once the current deadline is on or before it. Saved items are
// immutable, and a long history is checked for many dates.
const dealtWith = new WeakMap<object, (day: number) => boolean>()
export function settled(item: Repeating, day: number) {
  if (!item.completions.length) return false
  let check = dealtWith.get(item)
  if (!check) {
    const { due, completions } = item
    let through = -Infinity
    for (const c of completions)
      if (due === null || c.completedOn < Math.max(due, c.nextDue)) through = Math.max(through, c.completedOn)
    const settling = new Set(completions.filter((c) => c.due < c.nextDue).map((c) => c.due))
    check = (d) => (due === null || d < due) && (d <= through || settling.has(d))
    dealtWith.set(item, check)
  }
  return check(day)
}
// Take back what settled a date. Only the latest completion can be reversed
// from a dated entry. Earlier ones are managed in the history.
export function reopenedOn(i: Item, day: number) {
  const last = i.completions.at(-1)
  if (!last) return undefined
  const next = i.dueRepeat ? revert(i) : forget(i, last.id)
  return settled(next, day) ? undefined : next
}
export const doneOn = (i: Item, p?: Pick<Plan, 'day'> & Partial<Pick<Plan, 'start' | 'finished'>>) =>
  i.done || (!!p && !i.event && ((p.start === null && !!p.finished) || settled(i, p.day)))

export const recurring = (i: Item) => !!i.dueRepeat || i.plans.some((p) => p.repeat)

export function ordinal(n: number) {
  const suffix = n % 100 > 10 && n % 100 < 14 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
  return n + suffix
}
export function repeatLabel(rule: DueRepeat, due: number) {
  switch (rule.every) {
    case 'daily':
      return 'Daily'
    case 'weekly':
      return 'Weekly on ' + name(due, { weekday: 'long' })
    case 'monthly':
      return 'Monthly on the ' + (rule.day === 31 ? 'last day' : ordinal(rule.day))
    case 'yearly':
      return 'Yearly on ' + name(due, { month: 'short' }) + ' ' + rule.day
    case 'after_completion':
      return rule.days + (rule.days === 1 ? ' day' : ' days') + ' after completion'
  }
}
export const repeatSummary = (i: Item) =>
  i.dueRepeat && i.due !== null
    ? 'Repeats ' + repeatLabel(i.dueRepeat, i.due).replace(/^[A-Z]/, (c) => c.toLowerCase())
    : ''
export const completedMessage = (i: Repeating) =>
  'Completed · ' + (i.due! < today ? 'Still due ' : 'Next due ') + datedLabel(i.due!)
export function completionTiming({ due, completedOn }: Completion) {
  const days = completedOn - due
  const late = Math.abs(days) + (Math.abs(days) === 1 ? ' day ' : ' days ') + (days > 0 ? 'late' : 'early')
  return 'Due ' + datedLabel(due) + ' · ' + (days ? late : 'On time')
}
export const historyChanged = (a: Repeating, b: Repeating) =>
  JSON.stringify(a.completions) !== JSON.stringify(b.completions)

// A date being typed in the history belongs to the form. Saving, completing
// and closing all see it before the owner confirms the row.
export type Correction = { id: string; value: string }
export function corrected<T extends Repeating>(item: T, correction?: Correction) {
  const entry = item.completions.find((c) => c.id === correction?.id)
  if (!correction || !entry || correction.value === iso(entry.completedOn))
    return { item, changed: false, valid: true }
  const day = correction.value ? fromISO(correction.value) : NaN
  const valid = Number.isFinite(day) && day >= firstDate && day <= today
  return { item: valid ? correct(item, entry.id, day) : item, changed: true, valid }
}

type Step = { name: string; arguments: Record<string, unknown> }
// Name each change to a deadline and its history. New completions come last.
// The next date an entry led to depends on whether the deadline still counted
// from it, so follow the order that arrives at exactly what the form showed.
export function deadlineSteps(ref: { id: string; expected_revision: number }, old: Repeating, next: Repeating) {
  const edits: Step[] = [],
    completing: Step[] = []
  const known = new Set(old.completions.map((c) => c.id))
  const kept = new Map(next.completions.map((c) => [c.id, c]))
  if (kept.size !== next.completions.length)
    throw Error('These completions share an identifier. Reopen the task before saving.')
  const added = next.completions.filter((c) => !known.has(c.id))
  // A form can move the deadline and then complete it.
  const due = added[0]?.due ?? next.due
  const rule = next.dueRepeat && due !== null ? anchored(next.dueRepeat, due) : undefined
  let now: Repeating = { due: old.due, dueRepeat: old.dueRepeat, completions: old.completions }
  const send = (name: string, args = {}) => edits.push({ name, arguments: { ...ref, ...args } })
  const stop = () => {
    if (!now.dueRepeat) return
    send('delete_recurrence')
    now = { ...now, dueRepeat: undefined }
  }
  const move = (due: number | null, rule?: DueRepeat) => {
    if (!rule) stop()
    if (due === null) {
      if (now.due !== null) send('clear_due_date')
    } else {
      const same = sameRule(now.dueRepeat && anchored(now.dueRepeat, due), rule)
      // A stored move to February 28 must say whether to follow leap years,
      // even if the phone and server were updated at different times.
      if (now.due !== due || !same)
        send('set_due_date', { due: iso(due), ...(!same || rule?.every === 'yearly' ? { due_repeat: rule } : {}) })
    }
    now = { ...now, due, dueRepeat: rule }
  }
  const fix = (id: string, completedOn: number) => {
    send('update_completion', { completion_id: id, completed_on: iso(completedOn) })
    now = correct(now, id, completedOn)
  }

  let removed = old.completions.length
  while (removed && !kept.has(old.completions[removed - 1]!.id)) removed--
  if (!old.done && old.dueRepeat && old.completions[removed]?.due === due)
    while (now.completions.length > removed) {
      send('reopen_task')
      now = revert(now)
    }
  for (const { id } of now.completions)
    if (!kept.has(id)) {
      send('delete_completion', { completion_id: id })
      now = forget(now, id)
    }
  // Only the latest entry can decide the deadline.
  for (const { id, completedOn } of now.completions.slice(0, -1)) {
    const wanted = kept.get(id)!
    if (wanted.completedOn !== completedOn) fix(id, wanted.completedOn)
  }
  const last = now.completions.at(-1)
  const wanted = last && kept.get(last.id)!
  if (last && wanted && (wanted.completedOn !== last.completedOn || wanted.nextDue !== last.nextDue)) {
    const { id } = last
    const arrives = (from: Repeating) =>
      correct(from, id, wanted.completedOn).completions.at(-1)!.nextDue === wanted.nextDue
    if (!arrives(now) && arrives({ ...now, due, dueRepeat: rule })) move(due, rule)
    if (!arrives(now) && wanted.nextDue !== last.nextDue) {
      // The deadline was counted from this entry and then one of them changed
      // again. Count to that date once more before going on.
      const days = Math.min(maxRepeatDays, last.nextDue - firstDate, wanted.nextDue - firstDate)
      // Both dates must count from the same interval. Start by restoring
      // the prior date and matching the recorded next deadline.
      if (last.completedOn !== last.nextDue - days) {
        stop()
        fix(id, last.nextDue - days)
      }
      move(last.nextDue, { every: 'after_completion', days })
      fix(id, wanted.nextDue - days)
    }
    if (!arrives(now)) stop()
    const current = now.completions.at(-1)!
    if (current.completedOn !== wanted.completedOn || current.nextDue !== wanted.nextDue)
      fix(id, wanted.completedOn)
  }
  move(due, rule)
  for (const c of added)
    completing.push({
      name: 'complete_task',
      arguments: { ...ref, occurrence: iso(c.due), completed_on: iso(c.completedOn), completion_id: c.id },
    })
  return { edits, completing }
}
