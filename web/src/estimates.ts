import type { Item } from './calendar.ts'
import type { Build, Step } from './records.ts'

export const estimateChoices = [5, 15, 30, 45, 60, 90]

export function validMinutes(value: number) {
  return Number.isInteger(value) && value >= 1 && value <= 1440
}

export function validEstimate(text: string) {
  return text === '' || (/^\d+$/.test(text) && validMinutes(Number(text)))
}

export const estimateText = (i: Item) => String(i.estimateMinutes ?? '')
const minutes = (text: string) => (text === '' ? undefined : Number(text))

export function estimateLabel(text: string) {
  if (!validEstimate(text)) return 'Invalid estimate'
  return text ? Number(text) + ' min' : 'No estimate'
}

export function estimateChanged(i: Item, text: string) {
  return !validEstimate(text) || minutes(text) !== i.estimateMinutes
}

/** A draft keeps its own task order. Check the estimate the owner edited,
 * then guard the latest revision so unrelated edits can safely survive. */
export function updateEstimates(changes: ReadonlyMap<Item, string>): Build {
  return (state, index) => {
    const items = index ?? new Map(state.items.map((i) => [i.id, i]))
    const guard = []
    const steps: Step[] = []
    for (const [i, text] of changes) {
      if (!validEstimate(text)) throw Error('Enter 1 to 1,440 minutes or leave the estimate blank.')
      const task = items.get(i.id)
      if (!task || task.event || task.estimate_minutes !== i.estimateMinutes)
        throw Error('A task changed elsewhere. Review the estimates again.')
      const { id, revision } = task
      guard.push({ id, revision })
      steps.push({
        name: 'update_task',
        arguments: { id, expected_revision: revision, estimate_minutes: minutes(text) ?? null },
      })
    }
    return { guard, steps }
  }
}
