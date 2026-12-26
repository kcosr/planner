import { nameKey } from './catalogNames.ts'
import { compareIds, type Batch, type Build, type RawItem, type Snapshot, type Step } from './records.ts'
import {
  at,
  dayEntry,
  iso,
  isRoutine,
  item,
  nextOpen,
  occurrences,
  seriesKey,
  today,
  uid,
  type Item,
  type Plan,
} from './calendar.ts'
import { deadlineSteps, doneOn, finished, reopenedOn, settled } from './deadlines.ts'

// Group actions send one single-task step per task in one batch. The phone can
// then merge, review and undo them like any other edit.
type Current = { task: RawItem; ref: { id: string; expected_revision: number } }
function current(state: Snapshot, tasks: Item[], index?: ReadonlyMap<string, RawItem>): Current[] {
  return tasks.map((i) => {
    const task = index ? index.get(i.id) : state.items.find((x) => x.id === i.id)
    if (!task || task.event || task.revision !== i.revision)
      throw Error('Some of these tasks changed. Review the latest versions.')
    return { task, ref: { id: task.id, expected_revision: task.revision } }
  })
}
function batch(rows: Current[], steps: Step[]): Batch {
  // Guard the task even when the command addresses its Day entry. A task
  // that already matches has no step and needs no guard.
  const touched = new Set(steps.map((s) => s.arguments.id))
  return {
    steps,
    guard: rows.flatMap(({ task }) =>
      touched.has(task.id) || task.plans.some((p) => touched.has(p.id))
        ? { id: task.id, revision: task.revision }
        : [],
    ),
  }
}
function named(rows: { id: string; name: string }[], name: string, message: string) {
  const row = rows.find((r) => r.name === name)
  if (!row) throw Error(message)
  return row.id
}

export function moveTasks(tasks: Item[], list_id: string): Build {
  return (state, index) => {
    if (!state.lists.some((l) => l.id === list_id))
      throw Error('This list is no longer available. Choose another.')
    const rows = current(state, tasks, index)
    return batch(
      rows,
      rows
        .filter(({ task }) => task.list !== list_id)
        .map(({ ref }) => ({ name: 'move_task_to_list', arguments: { ...ref, list_id } })),
    )
  }
}

export const tagName = (text: string) => text.trim().replace(/^#/, '').trim()
export const tagKey = (text: string) => nameKey(tagName(text))
export type NewTag = { id: string; name: string }
/** Tags are chosen by ID. Only one typed here as new is ever created. */
export function tagTasks(
  tasks: Item[],
  { add, remove, create = [] }: { add: string[]; remove: string[]; create?: NewTag[] },
): Build {
  return (state, index) => {
    const rows = current(state, tasks, index)
    const steps: Step[] = []
    function resolve(id: string) {
      const typed = create.find((t) => t.id === id)
      // Someone may have created the same tag since it was typed here.
      const found = state.tags.find((t) => (typed ? tagKey(t.name) === tagKey(typed.name) : t.id === id))
      if (!found && !typed) throw Error('A tag is no longer available. Choose the tags again.')
      return { id: found?.id, typed }
    }
    const added = add.map((tag) => {
      const { id, typed } = resolve(tag)
      if (!id) steps.push({ name: 'create_tag', arguments: { id: tag, name: tagName(typed!.name) } })
      return id ?? tag
    })
    const removed = remove.flatMap((tag) => resolve(tag).id ?? [])
    for (const { task, ref } of rows) {
      for (const tag_id of removed)
        if (task.tags.includes(tag_id)) steps.push({ name: 'detach_tag', arguments: { ...ref, tag_id } })
      for (const tag_id of added)
        if (!task.tags.includes(tag_id)) steps.push({ name: 'attach_tag', arguments: { ...ref, tag_id } })
    }
    return batch(rows, steps)
  }
}

/** Match the circle on the selected row. In Lists this always acts on the
 * whole task. A Day entry can have its own check, or be done because its
 * task or a repeating deadline was completed. */
export function selectionStatus(i: Item, day?: number) {
  const p = day === undefined ? undefined : dayEntry(i, day)
  const done = doneOn(i, p ?? (day === undefined ? undefined : { day }))
  const entry = !i.done && p && isRoutine(p) && (p.finished || !done) ? p : undefined
  return { done, entry, review: !entry && !i.done && (done || !!i.dueRepeat) }
}

/** One task once it is completed or reopened, or nothing when that changes
 * nothing. On a date, a repeating task counts as done once a completion
 * settled that date, so completing never moves its deadline a second time and
 * reopening takes back only the completion that settled it. */
export function finishedAs(i: Item, done: boolean, day?: number, id?: string): Item | undefined {
  if (doneOn(i, day === undefined ? undefined : { day }) === done) return undefined
  if (!done) return i.done ? { ...i, done: false } : reopenedOn(i, day!)
  const next = finished(i, id)
  return next === i ? undefined : next
}
function checkPlacement(p: Plan, done: boolean, newId: () => string): Step {
  return {
    name: (done ? 'finish_' : 'reopen_') + (p.start === null ? 'day_entry' : 'session'),
    arguments: {
      id: seriesKey(p),
      expected_revision: p.revision,
      ...(p.repeat && { occurrence: iso(p.day), exception_id: newId() }),
    },
  }
}

// One session checkbox, one guarded batch. A routine and a repeating session
// each need their own exception for the selected date.
export function finishAgendaSession(i: Item, session: Plan): Build {
  return (state, index) => {
    const rows = current(state, [i], index)
    const entry = dayEntry(i, session.day)
    const steps = [checkPlacement(session, true, uid)]
    if (entry && isRoutine(entry) && !entry.finished) steps.push(checkPlacement(entry, true, uid))
    return batch(rows, steps)
  }
}

export function finishTasks(tasks: Item[], done: boolean, day?: number, newId = uid): Build {
  return (state, index) => {
    const rows = current(state, tasks, index)
    return batch(
      rows,
      rows.flatMap(({ ref }, n): Step[] => {
        const i = tasks[n]
        const { entry } = selectionStatus(i, day)
        if (entry) {
          if (entry.finished === done) return []
          return [checkPlacement(entry, done, newId)]
        }
        const next = finishedAs(i, done, day, newId())
        if (!next) return []
        if (next.done !== i.done) return [{ name: done ? 'complete_task' : 'reopen_task', arguments: ref }]
        // Name the deadline shown in the review, so it settles only once.
        const { edits, completing } = deadlineSteps(ref, i, next)
        return [...edits, ...completing]
      }),
    )
  }
}

/** The draft carries the list, tags, star and Day of the view it came from. */
export function createTasks(titles: string[], draft: Item, top: boolean, newId: () => string): Build {
  return (state) => {
    const list_id = named(state.lists, draft.list, 'The list changed. Choose the destination again.')
    const tags = draft.tags.map((name) => named(state.tags, name, 'A tag in this view changed. Try again.'))
    const day = draft.plans[0]?.day
    const rows = titles.map((title) => ({ id: newId(), title }))
    // Repeatedly inserting first reverses the group, so start with its end.
    const inOrder = (first: boolean) => (first ? [...rows].reverse() : rows)
    // The preference applies to the collection on screen, as in quick entry.
    const steps = inOrder(top && day === undefined).map(({ id, title }): Step => ({
      name: 'create_task',
      arguments: { id, title, list_id, notes: '', url: '', tags, at_top: top && day === undefined },
    }))
    if (draft.focus)
      for (const { id } of rows)
        steps.push({ name: 'set_starred', arguments: { id, expected_revision: 0, starred: true } })
    if (day !== undefined)
      for (const { id } of inOrder(top))
        steps.push({
          name: 'add_to_day_list',
          arguments: { task_id: id, id: newId(), day: iso(day), at_top: top },
        })
    return { steps, guard: [] }
  }
}

export function duplicateTask(
  i: Item,
  copy: { id: string; title: string; schedule: boolean; reviewedDay: number; top: boolean },
): Build {
  return (state, index) => {
    const [{ ref }] = current(state, [i], index)
    const { id, title, schedule, top } = copy
    return {
      steps: [
        {
          name: 'duplicate_task',
          arguments: {
            ...ref,
            new_id: id,
            title,
            include_schedule: schedule,
            expected_day: schedule ? iso(copy.reviewedDay) : undefined,
            at_top: top,
          },
        },
      ],
      guard: [],
    }
  }
}

/** Unfinished plans that a copy keeps, each from its first open date. A copy
 * has no history, so later dates that a completion settled are skipped. The
 * same rules as copy_plan in src/commands/duplicate.rs. */
export function copiedPlans(i: Item): Plan[] {
  return i.plans
    .flatMap((p) => {
      const next = p.finished ? undefined : nextOpen(i, p, today)
      if (!next?.repeat) return next ?? []
      const later = i.completions.map((c) => c.due).filter((d) => settled(i, d) && occurrences(p, d, d).length)
      const skip = [...new Set([...(p.skip ?? []), ...later])].filter((d) => d > next.day)
      // A series from January 31 that continues on February 28 is still due on March 31.
      const monthAnchor = p.repeat === 'monthly' ? (p.monthAnchor ?? at(p.day).getUTCDate()) : undefined
      return { ...next, monthAnchor, skip: skip.sort((a, b) => a - b) }
    })
    .sort((a, b) => a.day - b.day || (a.start ?? -1) - (b.start ?? -1) || compareIds(a.id, b.id))
}

/** The copy as the service creates it, to tell which views will show it. */
export function copyOf(i: Item, { title, schedule }: { title: string; schedule: boolean }): Item {
  const { due, dueAlert, dueRepeat, timing } = i
  return item(title, i.list, schedule ? copiedPlans(i).map((p) => ({ ...p, series: undefined })) : [], {
    tags: i.tags,
    focus: i.focus,
    keepOnList: i.keepOnList,
    estimateMinutes: i.estimateMinutes,
    notes: i.notes,
    url: i.url,
    checklist: i.checklist.map((s) => ({ ...s, done: false })),
    ...(schedule && { due, dueAlert, dueRepeat, timing }),
  })
}

const bullet = /^(?:[-*+•‣◦▪–—]\s+)(?=\S)/
const box = /^\[[ xX]?\]\s+(?=\S)/
const number = /^\d{1,4}[.)]\s+(?=\S)/
/** One title per line. Numbers are only markers when every line has one. */
export function taskLines(text: string) {
  const lines = text
    .split(/\r\n?|[\n\u2028\u2029]/)
    .map((line) => line.trim())
    .filter(Boolean)
  const numbered = lines.length > 1 && lines.every((line) => number.test(line))
  const clean = lines.map((line) =>
    (numbered ? line.replace(number, '') : line.replace(bullet, '')).replace(box, '').trim(),
  )
  return { lines, clean, marked: clean.some((line, n) => line !== lines[n]) }
}
