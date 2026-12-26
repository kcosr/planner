import { nextDue, settled } from './deadlines.ts'
import { dayEntry, name, occurrences, overdue, today, type Entry, type Item, type Plan } from './calendar.ts'

export type Group = Entry & { older: Plan[]; checkedRoutine?: boolean }
export type Section = { kind: 'overdue' | 'due' | 'missed'; rows: Group[] }

export function dueLabel(day: number) {
  return (
    'Due ' +
    (day === today ? 'today' : day === today + 1 ? 'tomorrow' : day === today - 1 ? 'yesterday' : name(day))
  )
}

// Keep the source occurrence as well as the task. Pulling a missed task onto
// today's list moves only its newest missed plan. A deadline alone has no source.
export function suggestions(
  tasks: Item[],
  missed: { i: Item; p: Plan }[],
  day: number,
  hideChecked = false,
  hasTimeSlot?: boolean,
) {
  const late: Group[] = []
  const byTask = new Map<string, Group>()
  if (day === today) {
    for (const { i, p } of missed) {
      // Match the original missed booking, never today's empty schedule.
      if (hasTimeSlot != null && (p.start !== null) !== hasTimeSlot) continue
      const previous = byTask.get(i.id)
      if (previous?.p) previous.older.push(previous.p)
      byTask.set(i.id, { i, p, older: previous?.older ?? [] })
    }
  }
  const due: Group[] = []
  for (const i of tasks) {
    if (hasTimeSlot || i.done || i.event || i.due === null) continue
    const pastDue = day === today && overdue(i)
    if (!pastDue && nextDue(i, day) !== day) continue
    // Open hides a checked routine, but its deadline can still be owed.
    // Show that obligation once, without offering a duplicate Day entry.
    const checkedRoutine = hideChecked && !!dayEntry(i, day)?.finished
    if (byTask.has(i.id) && !checkedRoutine) continue
    const target = pastDue ? late : due
    target.push({ i, older: [], checkedRoutine })
  }
  late.sort((a, b) => a.i.due! - b.i.due!)
  const unfinished = [...byTask.values()]
  const available = ({ i, checkedRoutine }: Group) =>
    !settled(i, day) && (checkedRoutine || !i.plans.some((p) => occurrences(p, day, day).length))
  const sections: Section[] = [
    { kind: 'overdue', rows: late.filter(available) },
    { kind: 'due', rows: due.filter(available) },
    { kind: 'missed', rows: unfinished.filter(available) },
  ]
  return {
    sections: sections.filter((s) => s.rows.length),
    count: sections.reduce((n, s) => n + s.rows.length, 0),
    // The optional review can target a different day. Keep already-planned
    // tasks there so it can explain why they are disabled on a particular date.
    review: [...late, ...due].filter(({ i }) => !byTask.has(i.id)).concat(unfinished),
  }
}
