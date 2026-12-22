import test from 'node:test'
import assert from 'node:assert/strict'
import { createdLabel, sortTasks } from '../src/listSort.ts'
import { commandsFor, library, type Snapshot } from '../src/records.ts'

function data(): Snapshot {
  return {
    seq: 8,
    device_id: 'browser',
    epoch: 'one',
    settings: {},
    lists: [
      { id: 'a', name: 'Work', order: 0, revision: 2, color: '#af30fc', keep_on_list: false },
      { id: 'b', name: 'Home', order: 1024, revision: 3, color: '', keep_on_list: false },
    ],
    tags: [],
    views: [
      {
        id: 'v',
        name: 'All projects',
        lists: ['a', 'b'],
        revision: 4,
        exclude_lists: [],
        tags_all: [],
        tags_any: [],
        tags_none: [],
        focus: false,
        overdue: false,
        due_within_days: null,
        no_upcoming: false,
        untagged: false,
        recurring: false,
      },
    ],
    items: ['first', 'second', 'last'].map((id, k) => ({
      id,
      list: 'a',
      revision: k + 5,
      title: id,
      notes: '',
      url: '',
      tags: [],
      order: 0,
      plans: [],
      event: false,
      focus: false,
      done: false,
      due: null,
      due_repeat: null,
      completions: [],
      due_alert: '',
      timing: '',
      checklist: [],
      keep_on_list: false,
      created_at: null,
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
  assert.deepEqual(
    commandsFor(raw, ui, { editList: { id: 'a', name: 'Studio', color: '#af30fc', keep_on_list: false } }).steps,
    [{ name: 'rename_list', arguments: { id: 'a', expected_revision: 2, name: 'Studio' } }],
  )
})
test('a dynamic view retains its exclusions and tag groups when a list is renamed or added', () => {
  const raw = data()
  raw.tags = ['project', 'calls', 'email', 'waiting'].map((name, n) => ({ id: 'tag' + n, name, revision: 3 }))
  Object.assign(raw.views[0], {
    lists: [],
    exclude_lists: ['b'],
    tags_all: ['tag0'],
    tags_any: ['tag1', 'tag2'],
    tags_none: ['tag3'],
  })
  const ui = library(raw)
  const view = ui.views.find((v) => v.id === 'v')!
  assert.deepEqual(view.excludeLists, ['Home'])
  assert.deepEqual(view.tagsAny, ['calls', 'email'])
  assert.deepEqual(commandsFor(raw, ui, {}).steps, [])
  ui.lists[1] = 'Personal'
  view.excludeLists = ['Personal']
  ui.lists.push('Studio')
  const { steps } = commandsFor(raw, ui, {
    editList: { id: 'b', name: 'Personal', color: '', keep_on_list: false },
  })
  assert.deepEqual(
    steps.map((s) => s.name),
    ['rename_list', 'create_list'],
  )
  assert.deepEqual(steps[0].arguments, { id: 'b', expected_revision: 3, name: 'Personal' })
})
test('deadline removal clears its own reminder and recurrence in the same guarded form', () => {
  const raw = data()
  Object.assign(raw.items[0], {
    due: '2028-01-31',
    due_repeat: { every: 'monthly', day: 31 },
    due_alert: 'before',
  })
  const ui = library(raw)
  Object.assign(ui.items[0], { due: null, dueRepeat: undefined, dueAlert: '' })
  const { guard, steps } = commandsFor(raw, ui, { item: { id: 'first', value: ui.items[0] } })
  assert.deepEqual(guard, [{ id: 'first', revision: 5 }])
  assert.deepEqual(
    steps.map((s) => s.name),
    ['delete_reminder', 'delete_recurrence', 'clear_due_date'],
  )
})
test('appending sends the added text and the link that chose the task, without a guard a newer edit would fail', () => {
  const raw = data(),
    ui = library(raw)
  const append = (id: string) =>
    commandsFor(raw, ui, { appendNote: { id, text: ' Line\n', url: 'https://example.test/' } })
  assert.deepEqual(append('first'), {
    steps: [
      { name: 'append_note', arguments: { id: 'first', text: ' Line\n', expected_url: 'https://example.test/' } },
    ],
    guard: [],
  })
  assert.throws(() => append('missing'), /deleted/)
})

test('a UTC leap second can be displayed and sorted without rewriting the capture time', () => {
  const raw = data()
  raw.items[0].created_at = '2017-01-01T00:00:00Z'
  raw.items[1].created_at = '2016-12-31T23:59:60.123Z'
  const ui = library(raw)
  const byCreation = sortTasks(ui.items, { by: 'created', descending: false })
  assert.equal(createdLabel(byCreation[0].createdAt, 'UTC'), 'Created Dec 31, 2016')
  assert.deepEqual(
    byCreation.map((item) => item.id),
    ['second', 'first', 'last'],
  )
  assert.deepEqual(commandsFor(raw, ui, {}), { steps: [], guard: [] })
})
