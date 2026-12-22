import { compareIds, type Batch, type Build, type RawItem, type Snapshot, type Step } from './records.ts'
import { iso, occurrences, today, type Item, type Plan } from './calendar.ts'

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
  // A task that already matches has no step and needs no guard.
  const touched = new Set(steps.map((s) => s.arguments.id))
  return {
    steps,
    guard: rows.flatMap(({ task }) => (touched.has(task.id) ? { id: task.id, revision: task.revision } : [])),
  }
}
function named(rows: { id: string; name: string }[], name: string, message: string) {
  const row = rows.find((r) => r.name === name)
  if (!row) throw Error(message)
  return row.id
}

export function moveTasks(tasks: Item[], list: string): Build {
  return (state, index) => {
    const list_id = named(state.lists, list, 'The list changed. Choose the destination again.')
    const rows = current(state, tasks, index)
    return batch(
      rows,
      rows
        .filter(({ task }) => task.list !== list_id)
        .map(({ ref }) => ({ name: 'move_task_to_list', arguments: { ...ref, list_id } })),
    )
  }
}

export const tagKey = (name: string) => name.trim().replace(/^#/, '').trim().normalize().toLowerCase()
export function tagTasks(
  tasks: Item[],
  { add, remove }: { add: string[]; remove: string[] },
  newId: () => string,
): Build {
  return (state, index) => {
    const rows = current(state, tasks, index)
    const steps: Step[] = []
    const added = add.map((name) => {
      const found = state.tags.find((t) => tagKey(t.name) === tagKey(name))
      if (found) return found.id
      const id = newId()
      steps.push({ name: 'create_tag', arguments: { id, name: name.trim().replace(/^#/, '').trim() } })
      return id
    })
    const removed = remove.map((name) => named(state.tags, name, 'A tag changed. Choose the tags again.'))
    for (const { task, ref } of rows) {
      for (const tag_id of removed)
        if (task.tags.includes(tag_id)) steps.push({ name: 'detach_tag', arguments: { ...ref, tag_id } })
      for (const tag_id of added)
        if (!task.tags.includes(tag_id)) steps.push({ name: 'attach_tag', arguments: { ...ref, tag_id } })
    }
    return batch(rows, steps)
  }
}

export function finishTasks(tasks: Item[], done: boolean): Build {
  return (state, index) => {
    const rows = current(state, tasks, index)
    return batch(
      rows,
      rows
        .filter(({ task }) => task.done !== done)
        .map(({ ref }) => ({ name: done ? 'complete_task' : 'reopen_task', arguments: ref })),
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
  copy: { id: string; title: string; schedule: boolean; top: boolean },
): Build {
  return (state, index) => {
    const [{ ref }] = current(state, [i], index)
    const { id, title, schedule, top } = copy
    return {
      steps: [
        {
          name: 'duplicate_task',
          arguments: { ...ref, new_id: id, title, include_schedule: schedule, at_top: top },
        },
      ],
      guard: [],
    }
  }
}

/** Unfinished plans that a copy keeps, each at its next remaining occurrence. */
export function copiedPlans(i: Item): Plan[] {
  return i.plans
    .filter((p) => !p.finished)
    .flatMap((p) => {
      const from = Math.max(p.day, today)
      const span = p.repeat ? 32 * ((p.skip?.length ?? 0) + 2) : 0
      return occurrences(p, from, from + span).slice(0, 1)
    })
    .sort((a, b) => a.day - b.day || (a.start ?? -1) - (b.start ?? -1) || compareIds(a.id, b.id))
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
