import test from 'node:test'
import assert from 'node:assert/strict'
import { dayEntry, fromISO, type View } from '../src/calendar.ts'
import { estimateChanged, updateEstimates, validEstimate } from '../src/estimates.ts'
import { createdLabel, sortTasks } from '../src/listSort.ts'
import { commandsFor, library, type Snapshot } from '../src/records.ts'

function data(): Snapshot {
  return {
    seq: 8,
    device_id: 'browser',
    epoch: 'one',
    settings: {},
    lists: [
      {
        id: 'a',
        name: 'Work',
        order: 0,
        revision: 2,
        color: '#af30fc',
        keep_on_list: false,
        exclude_from_search: false,
      },
      {
        id: 'b',
        name: 'Home',
        order: 1024,
        revision: 3,
        color: '',
        keep_on_list: false,
        exclude_from_search: false,
      },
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
        focus_on_open: 'keep',
        overdue: false,
        due_within_days: null,
        no_upcoming: false,
        untagged: false,
        recurring: false,
        min_estimate_minutes: null,
        max_estimate_minutes: null,
        no_estimate: false,
        has_time_slot: null,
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
test('a routine reorders by occurrence and becomes the anchor when moving a task to the top', () => {
  const raw = data()
  const day = '2028-03-21'
  const entry = {
    id: 'a1',
    revision: 5,
    day,
    order: 1024,
    start: null,
    minutes: 60,
    finished: false,
    alert: '',
    carry: null,
    repeat: null,
    month_anchor: null,
    until: null,
    skip: [],
  }
  raw.items[0].plans = [entry]
  raw.items[1].plans = [{ ...entry, id: 'b1', order: 2048, repeat: 'daily', day_orders: { [day]: 0 } }]
  raw.items[2].plans = [{ ...entry, id: 'c1', day: '2028-03-20' }]
  const ui = library(raw)
  const occurrence = fromISO(day)
  const routine = ui.items.find((i) => i.id === 'second')!
  assert.equal(dayEntry(routine, occurrence)?.order, 0)
  assert.deepEqual(commandsFor(raw, ui, { item: { id: routine.id, value: routine } }), { steps: [], guard: [] })
  const reorder = { kind: 'day_entry', target: 'b1', edge: 'after', neighbor: 'a1', occurrence } as const
  assert.deepEqual(commandsFor(raw, ui, { reorder }).steps, [
    { name: 'reorder_day_entry', arguments: { id: 'b1', expected_revision: 5, occurrence: day, after: 'a1' } },
  ])
  const missed = ui.items.find((i) => i.id === 'last')!
  const { steps } = commandsFor(raw, ui, {
    addToTop: 'day_entry',
    dayList: { day: occurrence, tasks: [{ i: missed, p: missed.plans[0] }] },
  })
  assert.deepEqual(steps[1], {
    name: 'reorder_day_entry',
    arguments: { id: 'c1', expected_revision: 5, before: 'b1' },
  })
})
test('a task estimate is omitted on unrelated edits and cleared only by an explicit null', () => {
  const raw = data()
  raw.items[0].estimate_minutes = 37
  const ui = library(raw)
  const value = ui.items[0]
  const steps = () => commandsFor(raw, ui, { item: { id: value.id, value } }).steps
  assert.equal(value.estimateMinutes, 37)
  assert.deepEqual(steps(), [])
  value.title = 'New title'
  assert.equal('estimate_minutes' in steps()[0].arguments, false)
  value.estimateMinutes = undefined
  assert.equal(steps()[0].arguments.estimate_minutes, null)
  value.estimateMinutes = 1440
  assert.equal(steps()[0].arguments.estimate_minutes, 1440)
})
test('quick estimates guard only changed tasks and preserve unrelated updates', () => {
  const raw = data()
  raw.items[0].estimate_minutes = 15
  const ui = library(raw)
  const first = ui.items.find((i) => i.id === 'first')!
  const second = ui.items.find((i) => i.id === 'second')!
  assert.equal(estimateChanged(first, '015'), false)
  assert.equal(estimateChanged(second, ''), false)
  for (const text of ['0', '1441', '1.5', '-5', '1e2', ' ']) assert.equal(validEstimate(text), false)
  const build = updateEstimates(
    new Map([
      [first, ''],
      [second, '1440'],
    ]),
  )
  Object.assign(raw.items[0], { revision: 12, title: 'New title' })
  const save = () => commandsFor(raw, ui, { build })
  assert.deepEqual(save(), {
    guard: [
      { id: 'first', revision: 12 },
      { id: 'second', revision: 6 },
    ],
    steps: [
      { name: 'update_task', arguments: { id: 'first', expected_revision: 12, estimate_minutes: null } },
      { name: 'update_task', arguments: { id: 'second', expected_revision: 6, estimate_minutes: 1440 } },
    ],
  })
  raw.items[1].estimate_minutes = 25
  assert.throws(save, /changed elsewhere/)
  raw.items.splice(1, 1)
  assert.throws(save, /changed elsewhere/)
})
test('renaming a list never rewrites tasks or views linked by ID', () => {
  const raw = data(),
    ui = library(raw)
  ui.lists[0] = 'Studio'
  for (const task of ui.items) task.list = 'Studio'
  for (const view of ui.views) view.lists = view.lists.map((x) => (x === 'Work' ? 'Studio' : x))
  assert.deepEqual(
    commandsFor(raw, ui, {
      editList: { id: 'a', name: 'Studio', color: '#af30fc', keep_on_list: false, exclude_from_search: false },
    }).steps,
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
    editList: { id: 'b', name: 'Personal', color: '', keep_on_list: false, exclude_from_search: false },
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

test('task filters guard only the matching names used by changes, without sending the query', () => {
  const raw = data()
  raw.lists[0].name = 'Straße'
  raw.tags = ['urgent', 'Café', 'other'].map((name, n) => ({ id: 'tag' + n, name, revision: n + 10 }))
  raw.items[0].tags = ['tag0', 'tag1', 'tag2']
  raw.items[1].tags = ['tag0', 'tag1']
  raw.items[1].title = 'Check #urgent'
  raw.items[2].list = 'b'
  const ui = library(raw)
  const view = { id: 'v', revision: 4 }
  const guard = raw.items.slice(0, 2).map(({ id, revision }) => ({ id, revision }))
  const urgent = { id: 'tag0', revision: 10 }
  const group = (text: string, rows = guard) =>
    commandsFor(raw, ui, {
      build: () => ({ guard: rows, steps: [] }),
      group: { text, view: ui.views.find((v) => v.id === view.id) },
    }).group
  // A title already contains the filter. The tag could change without hiding it.
  assert.deepEqual(group('#urgent', [guard[1]]), { view, labels: [] })
  assert.deepEqual(group('#urgent'), { view, labels: [urgent] })
  // First match spans fields and a folded letter expands from one to two.
  assert.deepEqual(group('sse #urgent #caf', [guard[0]]), {
    view,
    labels: [{ id: 'a', revision: 2 }, urgent, { id: 'tag1', revision: 11 }],
  })
  assert.deepEqual(group('#café #other', [guard[0]]), {
    view,
    labels: [
      { id: 'tag1', revision: 11 },
      { id: 'tag2', revision: 12 },
    ],
  })
  const day = commandsFor(raw, ui, {
    group: { text: '#urgent' },
    dayList: { day: 20000, tasks: ui.items.slice(0, 2).map((i) => ({ i })) },
  })
  assert.deepEqual(day.group?.labels, [urgent])
  assert.equal(JSON.stringify(day).includes('urgent'), false)
})

test('a custom filter sends only clock conditions with a group, including Due today', () => {
  const raw = data()
  const ui = library(raw)
  const group = (conditions: Partial<View>) =>
    commandsFor(raw, ui, {
      build: () => ({ guard: [{ id: 'first', revision: 5 }], steps: [] }),
      group: { text: '', view: { name: 'Custom filter', lists: ['Work'], ...conditions } },
    }).group
  assert.equal(group({ focus: true }), undefined)
  assert.deepEqual(group({ dueWithin: 0 }), {
    labels: [],
    conditions: { overdue: false, due_within_days: 0, no_upcoming: false },
  })
  assert.deepEqual(group({ overdue: true, noUpcoming: true }), {
    labels: [],
    conditions: { overdue: true, due_within_days: null, no_upcoming: true },
  })
})
