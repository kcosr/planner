// Saved view rules. Conditions that depend on today's date or the current plan
// are evaluated on every read and never stored as results.
// src/queries/conditions.rs applies the same rules for agents.
import {
  clockZone,
  ended,
  moment,
  nextOpen,
  occurrences,
  overdue,
  today,
  type Item,
  type Plan,
  type View,
} from './calendar.ts'
import { nextDue, recurring } from './deadlines.ts'

export const maxDueWithin = 366

// A date that a completion already settled is no longer ahead. The same rule
// as next_open in the service.
function ahead(i: Item, p: Plan) {
  if (p.finished) return false
  // Yesterday's session can still be running when the clocks change.
  let next = nextOpen(i, p, today - 1)
  while (next && (next.start === null ? next.day < today : ended(next))) next = nextOpen(i, p, next.day + 1)
  return !!next
}

const hasDeadline = (v: View) => !!v.overdue || v.dueWithin != null
/** Deadlines to meet and plans to make belong to open tasks. */
export const openTasksOnly = (v: View) => hasDeadline(v) || !!v.noUpcoming
// Deadline choices widen each other because a single deadline can never be
// both past and upcoming.
const deadlineMatches = (i: Item, v: View) =>
  (!!v.overdue && overdue(i)) || (v.dueWithin != null && (nextDue(i, today) ?? Infinity) <= today + v.dueWithin)

// Lists have no selected date. Include a missed session until the task,
// session, or its occurrence has been completed.
export function unfinishedSlot(i: Item) {
  return !i.done && i.plans.some((p) => p.start !== null && !p.finished && !!nextOpen(i, p, p.day))
}

function includesList(view: View, list: string) {
  return view.lists.length ? view.lists.includes(list) : !view.excludeLists?.includes(list)
}
export const viewLists = (view: View | undefined, lists: string[]) =>
  view ? lists.filter((list) => includesList(view, list)) : lists
/** Without a tag to filter by there is nothing to exclude. */
export const excludesTag = (v: View, tag: string) => !!tag && (!!v.untagged || !!v.tagsNone?.includes(tag))

/** Why an item falls outside the conditions of a view. A date must never be
 * invented to make it fit. */
export function missedCondition(i: Item, v: View, date?: number) {
  if (openTasksOnly(v)) {
    if (i.event) return 'it is an appointment'
    if (i.done) return 'it is complete'
  }
  if (hasDeadline(v) && !deadlineMatches(i, v)) return 'it isn’t ' + deadlineLabel(v).toLowerCase()
  if (v.hasTimeSlot != null) {
    if (date == null) {
      if (v.hasTimeSlot !== unfinishedSlot(i))
        return v.hasTimeSlot ? 'it has no unfinished time slot' : 'it has an unfinished time slot'
    } else if (v.hasTimeSlot !== i.plans.some((p) => p.start !== null && occurrences(p, date, date).length))
      return v.hasTimeSlot ? 'it has no time slot on this date' : 'it has a time slot on this date'
  }
  if (v.noUpcoming && i.plans.some((p) => ahead(i, p))) return 'it has a plan'
  const { minEstimateMinutes: min, maxEstimateMinutes: max } = v
  if (v.noEstimate || min != null || max != null) {
    if (i.event) return 'it is an appointment'
    const minutes = i.estimateMinutes
    if (v.noEstimate) {
      if (minutes != null) return 'it has an estimate'
    } else if (minutes == null) return 'it has no estimate'
    else if ((min != null && minutes < min) || (max != null && minutes > max))
      return 'its estimate is ' + minutes + ' min'
  }
  if (v.untagged && i.tags.length) return 'it has a tag'
  if (v.recurring && !recurring(i)) return 'it doesn’t repeat'
}
/** Why an item falls outside a view, from any of its rules. */
export function hiddenBecause(i: Item, v: View, date?: number) {
  if (v.focus && !i.focus) return 'it isn’t starred'
  if (!includesList(v, i.list)) return 'it’s in ' + i.list
  const missing = v.tagsAll?.find((tag) => !i.tags.includes(tag))
  if (missing) return 'it doesn’t have #' + missing
  if (v.tagsAny?.length && !v.tagsAny.some((tag) => i.tags.includes(tag)))
    return 'it doesn’t have ' + v.tagsAny.map((tag) => '#' + tag).join(' or ')
  const excluded = v.tagsNone?.find((tag) => i.tags.includes(tag))
  if (excluded) return 'it has #' + excluded
  return missedCondition(i, v, date)
}
export const matches = (i: Item, v: View, date?: number) => !hiddenBecause(i, v, date)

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
function estimateCondition({ minEstimateMinutes: min, maxEstimateMinutes: max, noEstimate }: View) {
  if (noEstimate) return 'No estimate'
  if (min != null && max != null) return (min === max ? min : min + '–' + max) + ' min'
  if (max != null) return max + ' min or less'
  if (min != null) return min === 1 ? 'Has estimate' : min + ' min or more'
  return ''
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
    v.hasTimeSlot != null && (v.hasTimeSlot ? 'Has time slot' : 'No time slot'),
    estimateCondition(v),
    v.recurring && 'Recurring',
    v.focusOnOpen === 'on' && 'Focus on',
    v.focusOnOpen === 'off' && 'Focus off',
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

// Keep the list boundary visible even when more conditions are in effect.
export function customLabel(v: View) {
  const lists = v.lists.length ? v.lists : (v.excludeLists ?? [])
  const tags = (t: string[]) => (t.length === 1 ? '#' + t[0] : t.length + ' tags')
  const rules = [
    lists.length &&
      (v.lists.length ? (lists.length === 1 ? 'Only ' : '') : 'Except ') +
        (lists.length === 1 ? lists[0] : lists.length + ' lists'),
    v.tagsAll?.length && tags(v.tagsAll),
    v.tagsAny?.length && 'Any of ' + tags(v.tagsAny),
    v.tagsNone?.length && 'Except ' + tags(v.tagsNone),
    v.untagged && 'Untagged',
    deadlineLabel(v),
    v.noUpcoming && 'No upcoming plan',
    v.hasTimeSlot != null && (v.hasTimeSlot ? 'Has time slot' : 'No time slot'),
    estimateCondition(v),
    v.recurring && 'Recurring',
  ].filter(Boolean)
  return rules.length ? rules[0] + (rules.length > 1 ? ' +' + (rules.length - 1) : '') : ''
}
