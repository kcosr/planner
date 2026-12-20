import test from 'node:test'
import assert from 'node:assert/strict'
import { commandsFor, library, type Snapshot } from '../src/records.ts'

function data(): Snapshot {
  return {
    seq: 8,
    epoch: 'one',
    settings: {},
    lists: [
      { id: 'a', name: 'Work', order: 0, revision: 2 },
      { id: 'b', name: 'Home', order: 1024, revision: 3 },
    ],
    tags: [],
    views: [{ id: 'v', name: 'All projects', lists: ['a', 'b'], revision: 4, tag: null, focus: false }],
    items: ['first', 'second', 'last'].map((id, k) => ({
      id,
      list: 'a',
      revision: k + 5,
      title: id,
      notes: '',
      tags: [],
      order: 0,
      plans: [],
      event: false,
      focus: false,
      done: false,
      due: null,
      monthly: false,
      due_alert: '',
      month_anchor: null,
      timing: '',
    })),
  }
}
test('reorder addresses only the moved row and exact neighbor, even with tied keys', () => {
  const raw = data(),
    ui = library(raw)
  assert.deepEqual(commandsFor(raw, ui, {}), { steps: [], guard: [] })
  const { steps } = commandsFor(raw, ui, {
    reorder: { kind: 'task', target: 'last', edge: 'before', neighbor: 'first' },
  })
  assert.deepEqual(steps, [
    { name: 'reorder_task', arguments: { id: 'last', expected_revision: 7, before: 'first' } },
  ])
  assert.deepEqual(
    commandsFor(raw, ui, { reorder: { kind: 'list', target: 'Work', edge: 'after', neighbor: 'Home' } }).steps,
    [{ name: 'reorder_list', arguments: { id: 'a', expected_revision: 2, after: 'b' } }],
  )
})
test('renaming a list never rewrites tasks or views linked by ID', () => {
  const raw = data(),
    ui = library(raw)
  ui.lists[0] = 'Studio'
  for (const task of ui.items) task.list = 'Studio'
  for (const view of ui.views) view.lists = view.lists.map((x) => (x === 'Work' ? 'Studio' : x))
  assert.deepEqual(commandsFor(raw, ui, { renameList: { from: 'Work', to: 'Studio' } }).steps, [
    { name: 'rename_list', arguments: { id: 'a', expected_revision: 2, name: 'Studio' } },
  ])
})
test('deadline removal clears its own reminder and recurrence in the same guarded form', () => {
  const raw = data()
  Object.assign(raw.items[0], { due: '2028-01-31', monthly: true, month_anchor: 31, due_alert: 'before' })
  const ui = library(raw)
  Object.assign(ui.items[0], { due: null, monthly: false, monthAnchor: undefined, dueAlert: '' })
  const { guard, steps } = commandsFor(raw, ui, {})
  assert.deepEqual(guard, [{ id: 'first', revision: 5 }])
  assert.deepEqual(
    steps.map((s) => s.name),
    ['delete_reminder', 'delete_recurrence', 'clear_due_date'],
  )
})
