import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  copiedPlans,
  createTasks,
  duplicateTask,
  finishTasks,
  moveTasks,
  tagTasks,
  taskLines,
} from '../src/bulk.ts'
import { iso, item, plan, today } from '../src/calendar.ts'
import { library, type RawItem, type Snapshot } from '../src/records.ts'

const raw = (id: string, options: Partial<RawItem> = {}): RawItem => ({
  id,
  revision: 3,
  title: id,
  list: 'inbox',
  order: 1024,
  tags: [],
  plans: [],
  event: false,
  done: false,
  focus: false,
  due: null,
  due_alert: '',
  monthly: false,
  month_anchor: null,
  notes: '',
  url: '',
  timing: '',
  ...options,
})
const state = (items: RawItem[]): Snapshot => ({
  device_id: 'device',
  epoch: 'epoch',
  seq: 3,
  settings: {},
  items,
  lists: [
    { id: 'inbox', name: 'Inbox', color: '', order: 1, revision: 1 },
    { id: 'work', name: 'Work', color: '', order: 2, revision: 1 },
  ],
  tags: [{ id: 'home', name: 'Home', revision: 1 }],
  views: [],
})
const counter = () => {
  let n = 0
  return () => 'new-' + ++n
}

test('pasted lines drop blank lines and markers only when they are markers', () => {
  const clean = (text: string) => taskLines(text).clean
  assert.deepEqual(clean('- Milk\r\n\r\n* Eggs\n• Bread\n– Tea\n'), ['Milk', 'Eggs', 'Bread', 'Tea'])
  assert.deepEqual(clean('- [ ] Milk\n- [x] Eggs\n[ ] Bread'), ['Milk', 'Eggs', 'Bread'])
  assert.deepEqual(clean('1. Pack\n2) Drive\n10. Unpack'), ['Pack', 'Drive', 'Unpack'])
  // A number in just one line is part of its title, and so is a leading hyphen without a space.
  assert.deepEqual(clean('3. draft of the brief\nCall Sam'), ['3. draft of the brief', 'Call Sam'])
  assert.deepEqual(clean('-5 degrees\n2026 plan'), ['-5 degrees', '2026 plan'])
  assert.deepEqual(clean('1. Only one'), ['1. Only one'])
  assert.equal(taskLines('One\nTwo').marked, false)
  assert.equal(taskLines('- One\nTwo').marked, true)
  assert.deepEqual(taskLines('- One\nTwo').lines, ['- One', 'Two'])
  assert.deepEqual(clean('-\n*\nTwo'), ['-', '*', 'Two'])
  assert.deepEqual(clean(' \n\t'), [])
})

test('a group guards each task it changes and skips tasks that already match', () => {
  const base = state([raw('a'), raw('b', { list: 'work', tags: ['home'] }), raw('c', { done: true })])
  const { items } = library(base)
  const moved = moveTasks(items, 'Work')(base)
  assert.deepEqual(
    moved.steps.map((s) => [s.name, s.arguments.id, s.arguments.list_id]),
    [
      ['move_task_to_list', 'a', 'work'],
      ['move_task_to_list', 'c', 'work'],
    ],
  )
  assert.deepEqual(moved.guard, [
    { id: 'a', revision: 3 },
    { id: 'c', revision: 3 },
  ])
  assert.deepEqual(
    finishTasks(items, true)(base).steps.map((s) => s.arguments.id),
    ['a', 'b'],
  )
  assert.deepEqual(
    finishTasks(items, false)(base).steps.map((s) => [s.name, s.arguments.id]),
    [['reopen_task', 'c']],
  )
})

test('a group refuses a task that changed after it was reviewed', () => {
  const before = library(state([raw('a'), raw('b')])).items
  const next = state([raw('a'), raw('b', { revision: 4 })])
  assert.throws(() => moveTasks(before, 'Work')(next), /changed/)
  assert.throws(() => finishTasks(before, true)(state([raw('a')])), /changed/)
  assert.throws(() => moveTasks(library(next).items, 'Missing')(next), /destination/)
})

test('tag changes reuse an existing spelling, create a new tag once and leave other tags alone', () => {
  const base = state([raw('a', { tags: ['home'] }), raw('b')])
  const { items } = library(base)
  const { steps } = tagTasks(items, { add: ['#home', 'Errands'], remove: [] }, counter())(base)
  assert.deepEqual(
    steps.map((s) => [s.name, s.arguments.id, s.arguments.tag_id ?? s.arguments.name]),
    [
      ['create_tag', 'new-1', 'Errands'],
      ['attach_tag', 'a', 'new-1'],
      ['attach_tag', 'b', 'home'],
      ['attach_tag', 'b', 'new-1'],
    ],
  )
  const removed = tagTasks(items, { add: [], remove: ['Home'] }, counter())(base)
  assert.deepEqual(
    removed.steps.map((s) => [s.name, s.arguments.id]),
    [['detach_tag', 'a']],
  )
  assert.deepEqual(
    removed.guard.map((g) => g.id),
    ['a'],
  )
})

test('new tasks keep the typed order at either end of the list or date', () => {
  const base = state([])
  const titles = ['One', 'Two', 'Three']
  const order = (draft: ReturnType<typeof item>, top: boolean) =>
    createTasks(titles, draft, top, counter())(base).steps
  const listed = item('', 'Inbox', [], { tags: ['Home'], focus: true })
  assert.deepEqual(
    order(listed, false).map((s) => s.name),
    ['create_task', 'create_task', 'create_task', 'set_starred', 'set_starred', 'set_starred'],
  )
  const top = order(item('', 'Inbox', []), true)
  // Each insertion goes first, so the last line is sent first.
  assert.deepEqual(
    top.map((s) => [s.arguments.title, s.arguments.at_top]),
    [
      ['Three', true],
      ['Two', true],
      ['One', true],
    ],
  )
  const dated = order(item('', 'Inbox', [plan(today)]), true)
  // On a date, Add to top orders only the Day list.
  assert.deepEqual(
    dated.slice(0, 3).map((s) => [s.arguments.title, s.arguments.at_top]),
    [
      ['One', false],
      ['Two', false],
      ['Three', false],
    ],
  )
  assert.deepEqual(
    dated.slice(3).map((s) => [s.name, s.arguments.task_id, s.arguments.day, s.arguments.at_top]),
    ['new-3', 'new-2', 'new-1'].map((id) => ['add_to_day_list', id, iso(today), true]),
  )
})

test('a copy is bound to the task revision shown and lists only the plans it keeps', () => {
  const base = state([raw('a')])
  const [task] = library(base).items
  const copy = { id: 'copy', title: 'Again', schedule: true, top: false }
  assert.deepEqual(duplicateTask(task, copy)(base).steps, [
    {
      name: 'duplicate_task',
      arguments: {
        id: 'a',
        expected_revision: 3,
        new_id: 'copy',
        title: 'Again',
        include_schedule: true,
        at_top: false,
      },
    },
  ])
  assert.throws(() => duplicateTask(task, copy)(state([raw('a', { revision: 9 })])), /changed/)
  const past = plan(today - 2)
  const finished = plan(today + 1, 600, 30, '', true)
  const later = plan(today + 3, 600)
  const weekly = { ...plan(today - 7, 540), repeat: 'weekly' as const }
  const ended = { ...plan(today - 21, 540), repeat: 'weekly' as const, until: today - 7 }
  const i = item('Mixed', 'Inbox', [later, past, finished, weekly, ended])
  assert.deepEqual(
    copiedPlans(i).map((p) => [p.day, p.start]),
    [
      [today, 540],
      [today + 3, 600],
    ],
  )
})
