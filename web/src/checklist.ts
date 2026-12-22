export type Step = { id: string; revision?: number; title: string; done: boolean }
export type RawStep = { id: string; revision: number; title: string; done: boolean; order: number }
type Command = { name: string; arguments: Record<string, unknown> }

// A row without text is never saved, so it never counts.
export const written = (steps: Step[]) => steps.filter((s) => s.title.trim())
export const checked = (steps: Step[]) => written(steps).filter((s) => s.done).length
export const progress = (steps: Step[]) => checked(steps) + '/' + written(steps).length
export const progressLabel = (steps: Step[]) => checked(steps) + ' of ' + written(steps).length + ' done'

// A saved step can only be emptied by mistake. An unsaved one is just a row
// the user has not filled in.
export const missingText = (steps: Step[]) => steps.some((s) => s.revision && !s.title.trim())
/** Trim what the user typed. A step left alone keeps its exact saved text. */
export function tidy(steps: Step[], saved: Step[]) {
  const titles = new Map(saved.map((s) => [s.id, s.title]))
  return written(steps).map((s) => (titles.get(s.id) === s.title ? s : { ...s, title: s.title.trim() }))
}

export function moveStep(steps: Step[], id: string, to: number) {
  const step = steps.find((s) => s.id === id)
  if (!step) return steps
  const rest = steps.filter((s) => s !== step)
  rest.splice(to, 0, step)
  return rest
}

/**
 * Enter, a phone keyboard and a pasted list all put line breaks in the text.
 * Each line becomes a step. `end` is the empty row below the last step.
 */
export function splitStep(steps: Step[], id: string, text: string, end: string, newId: () => string) {
  const at = steps.findIndex((s) => s.id === id)
  const typed = text.split(/\r\n|[\r\n]/)
  const lines = typed.length > 2 ? typed.filter((line) => line.trim()) : typed
  const put = (...rows: Step[]) => [...steps.slice(0, at), ...rows, ...steps.slice(at + 1)]
  const add = (title: string): Step => ({ id: newId(), title, done: false })
  // Before the first character, keep this step's text and open a row above it.
  if (lines.length === 2 && !lines[0].trim())
    return { steps: put(add(''), { ...steps[at], title: lines[1] }), focus: id }
  const first = { ...steps[at], title: lines[0] }
  const next = steps[at + 1]
  if (lines.length === 2 && !lines[1].trim() && !next?.title.trim())
    return { steps: put(first), focus: next?.id ?? end }
  const rest = lines.slice(1).map(add)
  return { steps: put(first, ...rest), focus: rest.at(-1)?.id ?? id }
}

export function readSteps(steps: RawStep[]): Step[] {
  return steps.map(({ id, revision, title, done }) => ({ id, revision, title, done }))
}
export function writeSteps(steps: Step[], saved: RawStep[] = []): RawStep[] {
  const order = new Map(saved.map((s) => [s.id, s.order]))
  return steps.map(({ id, revision = 0, title, done }) => ({
    id,
    revision,
    title,
    done,
    order: order.get(id) ?? 0,
  }))
}

// Keep the longest run of steps already in the requested order. Only the
// others need a move, so an edit elsewhere to a step at rest is undisturbed.
function atRest(ids: string[], saved: RawStep[]) {
  const position = new Map(saved.map((s, n) => [s.id, n]))
  const kept = ids.filter((id) => position.has(id))
  const length = kept.map(() => 1)
  const previous = kept.map(() => -1)
  let last = -1
  for (let k = 0; k < kept.length; k++) {
    for (let j = 0; j < k; j++)
      if (position.get(kept[j])! < position.get(kept[k])! && length[j] >= length[k]) {
        length[k] = length[j] + 1
        previous[k] = j
      }
    if (last < 0 || length[k] > length[last]) last = k
  }
  const rest = new Set<string>()
  for (; last >= 0; last = previous[last]) rest.add(kept[last])
  return rest
}

/** Name each change to a saved checklist, so other steps can sync separately. */
export function stepCommands(taskId: string, before: RawStep[], after: Step[]): Command[] {
  const saved = new Map(before.map((s) => [s.id, s]))
  const ids = after.map((s) => s.id)
  const rest = atRest(ids, before)
  const first = ids.find((id) => rest.has(id))
  const lastSaved = ids.findLastIndex((id) => saved.has(id))
  const commands: Command[] = before
    .filter((s) => !ids.includes(s.id))
    .map((s) => ({ name: 'delete_step', arguments: { id: s.id, expected_revision: s.revision } }))
  after.forEach((step, k) => {
    const { id, title, done } = step
    const old = saved.get(id)
    const ref = { id, expected_revision: old?.revision ?? 0 }
    // Everything above is already in place. With no saved step below, the
    // end of the list needs no neighbor.
    const place = k > lastSaved || (k === lastSaved && !!old) ? {} : k ? { after: ids[k - 1] } : { before: first }
    if (!old) commands.push({ name: 'create_step', arguments: { task_id: taskId, id, title, ...place } })
    else {
      if (!rest.has(id)) commands.push({ name: 'reorder_step', arguments: { ...ref, ...place } })
      if (old.title !== title) commands.push({ name: 'rename_step', arguments: { ...ref, title } })
    }
    if ((old?.done ?? false) !== done)
      commands.push({ name: done ? 'complete_step' : 'reopen_step', arguments: ref })
  })
  return commands
}
