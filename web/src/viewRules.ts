// Saved view rules. Conditions that depend on today's date or the current plan
// are evaluated on every read and never stored as results.
// src/queries/conditions.rs applies the same rules for agents.
import {
  clockZone,
  ended,
  moment,
  occurrences,
  overdue,
  today,
  type Item,
  type Plan,
  type View,
} from './calendar.ts'

export const maxDueWithin = 366

/** Does completing this task move its deadline to another date? This and
 * dueDates are the only places that know the kinds of repeating deadline. */
export const recurringDeadline = (i: Item) => i.monthly
export const recurring = (i: Item) => recurringDeadline(i) || i.plans.some((p) => p.repeat)

/** Dates earlier than the current deadline were already settled. */
export function dueDates(i: Item, from: number, to: number) {
  if (i.due === null) return []
  const deadline: Plan = {
    id: '',
    day: i.due,
    start: null,
    minutes: 0,
    alert: '',
    finished: false,
    order: 0,
    repeat: recurringDeadline(i) ? 'monthly' : undefined,
    monthAnchor: i.monthAnchor,
  }
  return occurrences(deadline, from, to).map((p) => p.day)
}

function next(p: Plan, from: number) {
  const start = Math.max(p.day, from)
  // Each skipped occurrence can push the next one out by up to a month.
  return occurrences(p, start, start + 32 * ((p.skip?.length ?? 0) + 2))[0]
}
function upcoming(p: Plan) {
  if (p.finished) return false
  // Yesterday's session can still be running when the clocks change.
  let first = next(p, today - 1)
  while (first && (first.start === null ? first.day < today : ended(first))) first = next(p, first.day + 1)
  return !!first
}

const hasDeadline = (v: View) => !!v.overdue || v.dueWithin != null
/** Deadlines to meet and plans to make belong to open tasks. */
export const openTasksOnly = (v: View) => hasDeadline(v) || !!v.noUpcoming
// Deadline choices widen each other because a single deadline can never be
// both past and upcoming.
const deadlineMatches = (i: Item, v: View) =>
  (!!v.overdue && overdue(i)) || (v.dueWithin != null && dueDates(i, today, today + v.dueWithin).length > 0)

function includesList(view: View, list: string) {
  return view.lists.length ? view.lists.includes(list) : !view.excludeLists?.includes(list)
}
export const viewLists = (view: View | undefined, lists: string[]) =>
  view ? lists.filter((list) => includesList(view, list)) : lists
/** Without a tag there is nothing to exclude. */
export const excludesTag = (v: View, tag: string) => !!tag && (!!v.untagged || !!v.tagsNone?.includes(tag))

/** Why an item falls outside the conditions of a view. A date must never be
 * invented to make it fit. */
export function missedCondition(i: Item, v: View) {
  if (openTasksOnly(v)) {
    if (i.event) return 'it is an appointment'
    if (i.done) return 'it is complete'
  }
  if (hasDeadline(v) && !deadlineMatches(i, v)) return 'it isn’t ' + deadlineLabel(v).toLowerCase()
  if (v.noUpcoming && i.plans.some(upcoming)) return 'it has a plan'
  if (v.untagged && i.tags.length) return 'it has a tag'
  if (v.recurring && !recurring(i)) return 'it doesn’t repeat'
}
/** Why an item falls outside a view, from any of its rules. */
export function hiddenBecause(i: Item, v: View) {
  if (!includesList(v, i.list)) return 'it’s in ' + i.list
  if (v.focus && !i.focus) return 'it isn’t starred'
  const missing = v.tagsAll?.find((tag) => !i.tags.includes(tag))
  if (missing) return 'it doesn’t have #' + missing
  if (v.tagsAny?.length && !v.tagsAny.some((tag) => i.tags.includes(tag)))
    return 'it doesn’t have ' + v.tagsAny.map((tag) => '#' + tag).join(' or ')
  const excluded = v.tagsNone?.find((tag) => i.tags.includes(tag))
  if (excluded) return 'it has #' + excluded
  return missedCondition(i, v)
}
export const matches = (i: Item, v: View) => !hiddenBecause(i, v)

/** The part of the clock that can change what this view matches. */
export const viewClock = (v: View) =>
  v.noUpcoming ? clockZone + ' ' + moment : hasDeadline(v) ? today * 1440 : undefined

export function dueLabel(days: number) {
  return days === 0 ? 'Due today' : 'Due within ' + days + (days === 1 ? ' day' : ' days')
}
function deadlineLabel(v: View) {
  const due = v.dueWithin == null ? '' : dueLabel(v.dueWithin)
  return v.overdue ? 'Overdue' + (due && ' or ' + due.toLowerCase()) : due
}
export function viewSummary(v: View) {
  const tags = (names: string[], join: string) => names.map((tag) => '#' + tag).join(join)
  return [
    v.lists.length
      ? v.lists.join(' + ')
      : v.excludeLists?.length
        ? 'All except ' + v.excludeLists.join(', ')
        : 'All lists',
    v.tagsAll?.length && tags(v.tagsAll, ' and '),
    v.tagsAny?.length && tags(v.tagsAny, ' or '),
    v.tagsNone?.length && 'Exclude ' + tags(v.tagsNone, ' or '),
    v.untagged && 'Untagged',
    deadlineLabel(v),
    v.noUpcoming && 'No upcoming plan',
    v.recurring && 'Recurring',
    v.focus && 'Starred only',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function initialTags(view?: View, choice?: string) {
  const tags = [...(view?.tagsAll ?? [])]
  if (view?.tagsAny?.length === 1) tags.push(view.tagsAny[0])
  else if (choice) tags.push(choice)
  return tags
}
