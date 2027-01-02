import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  copiedPlans,
  copyOf,
  createTasks,
  duplicateTask,
  finishedAs,
  finishTasks,
  moveTasks,
  tagTasks,
  taskLines,
} from '../src/bulk.ts'
import {
  fromISO,
  iso,
  item,
  occurrences,
  plan,
  today,
  updateClock,
  type Item,
  type Plan,
} from '../src/calendar.ts'
import type { DueRepeat, RawCompletion } from '../src/deadlines.ts'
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
  due_repeat: null,
  completions: [],
  notes: '',
  url: '',
  timing: '',
  checklist: [],
  keep_on_list: false,
  created_at: null,
  ...options,
})
const state = (items: RawItem[]): Snapshot => ({
  device_id: 'device',
  epoch: 'epoch',
  seq: 3,
  settings: {},
  items: items.map((i, n) => ({ ...i, order: i.order + n })),
  lists: [
    {
      id: 'inbox',
      name: 'Inbox',
      color: '',
      order: 1,
      revision: 1,
      keep_on_list: false,
      exclude_from_search: false,
    },
    {
      id: 'work',
      name: 'Work',
      color: '',
      order: 2,
      revision: 1,
      keep_on_list: false,
      exclude_from_search: false,
    },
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
  const moved = moveTasks(items, 'work')(base)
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
  assert.throws(() => moveTasks(before, 'work')(next), /changed/)
  assert.throws(() => finishTasks(before, true)(state([raw('a')])), /changed/)
  assert.throws(() => moveTasks(library(next).items, 'missing')(next), /no longer available/)
})

test('tag changes create a typed tag once and leave other tags alone', () => {
  const base = state([raw('a', { tags: ['home'] }), raw('b')])
  const { items } = library(base)
  const create = [{ id: 'new-1', name: '#Errands' }]
  const { steps } = tagTasks(items, { add: ['home', 'new-1'], remove: [], create })(base)
  assert.deepEqual(
    steps.map((s) => [s.name, s.arguments.id, s.arguments.tag_id ?? s.arguments.name]),
    [
      ['create_tag', 'new-1', 'Errands'],
      ['attach_tag', 'a', 'new-1'],
      ['attach_tag', 'b', 'home'],
      ['attach_tag', 'b', 'new-1'],
    ],
  )
  const removed = tagTasks(items, { add: [], remove: ['home'] })(base)
  assert.deepEqual(
    removed.steps.map((s) => [s.name, s.arguments.id]),
    [['detach_tag', 'a']],
  )
  assert.deepEqual(
    removed.guard.map((g) => g.id),
    ['a'],
  )
})

test('a chosen tag follows a rename, and only a typed tag can be created', () => {
  const base = state([raw('a'), raw('b')])
  const { items } = library(base)
  const tags = (...rows: [string, string][]) => ({
    ...base,
    tags: rows.map(([id, name]) => ({ id, name, revision: 2 })),
  })
  const names = (steps: { name: string; arguments: Record<string, unknown> }[]) =>
    steps.map((s) => [s.name, s.arguments.tag_id ?? s.arguments.name])
  // Chosen as Home, then renamed on another device before saving.
  const chosen = tagTasks(items, { add: ['home'], remove: [] })
  assert.deepEqual(names(chosen(tags(['home', 'House'])).steps), [
    ['attach_tag', 'home'],
    ['attach_tag', 'home'],
  ])
  // A deleted tag isn't brought back, even if another one now has its name.
  assert.throws(() => chosen(tags()), /no longer available/)
  assert.throws(() => chosen(tags(['other', 'Home'])), /no longer available/)
  // The same name under Planner's Unicode rules reuses a tag created meanwhile.
  const typed = tagTasks(items, { add: ['new'], remove: [], create: [{ id: 'new', name: 'Straße' }] })
  assert.deepEqual(names(typed(tags(['street', 'STRASSE'])).steps), [
    ['attach_tag', 'street'],
    ['attach_tag', 'street'],
  ])
  assert.deepEqual(names(typed(base).steps), [
    ['create_tag', 'Straße'],
    ['attach_tag', 'new'],
    ['attach_tag', 'new'],
  ])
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
  const copy = { id: 'copy', title: 'Again', schedule: true, reviewedDay: today, top: false }
  assert.deepEqual(duplicateTask(task, copy)(base).steps, [
    {
      name: 'duplicate_task',
      arguments: {
        id: 'a',
        expected_revision: 3,
        new_id: 'copy',
        title: 'Again',
        include_schedule: true,
        expected_day: iso(today),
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

const wednesday = new Date('2027-01-13T12:00:00Z')
const weekly: DueRepeat = { every: 'weekly' }
const settled = (due: string, completed_on: string, next_due: string): RawCompletion => ({
  id: 'on-' + due,
  due,
  completed_on,
  next_due,
})

test('a group settles the deadline shown for every kind of repeat and never the next one', () => {
  updateClock('UTC', wednesday)
  const due = '2027-01-11'
  const rules: [DueRepeat, string][] = [
    [{ every: 'daily' }, '2027-01-12'],
    [{ every: 'weekly' }, '2027-01-18'],
    [{ every: 'monthly', day: 11 }, '2027-02-11'],
    [{ every: 'yearly', day: 11 }, '2028-01-11'],
    [{ every: 'after_completion', days: 90 }, '2027-04-13'],
  ]
  const base = state([
    raw('plain'),
    ...rules.map(([due_repeat]) => raw(due_repeat.every, { due, due_repeat })),
    // Finished today and due again tomorrow. The same work isn't done twice.
    raw('today', {
      due: '2027-01-13',
      due_repeat: { every: 'after_completion', days: 1 },
      completions: [
        settled('2027-01-13', '2027-01-13', '2027-01-14'),
        settled('2027-01-14', '2027-01-12', '2027-01-13'),
      ],
    }),
  ])
  const { items } = library(base)
  assert.deepEqual(
    rules.map(([rule], n) => [rule.every, iso(finishedAs(items[n + 1], true)!.due!)]),
    rules.map(([rule, next]) => [rule.every, next]),
  )
  const { steps } = finishTasks(items, true, undefined, counter())(base)
  assert.deepEqual(steps[0], { name: 'complete_task', arguments: { id: 'plain', expected_revision: 3 } })
  assert.deepEqual(
    steps.slice(1).map((s) => s.arguments),
    rules.map(([rule], n) => ({
      id: rule.every,
      expected_revision: 3,
      occurrence: due,
      completed_on: '2027-01-13',
      completion_id: 'new-' + (n + 2),
    })),
  )
  updateClock('UTC')
})

test('on a date, a settled entry counts as done and reopening takes back only what settled it', () => {
  updateClock('UTC', wednesday)
  const history = [
    settled('2027-01-06', '2027-01-06', '2027-01-13'),
    settled('2027-01-13', '2027-01-13', '2027-01-20'),
  ]
  const base = state([
    raw('weekly', { due: '2027-01-20', due_repeat: weekly, completions: history }),
    // The rule was removed later, so the deadline stays where it is.
    raw('stopped', { due: '2027-01-20', completions: history }),
    raw('done', { done: true }),
    raw('open'),
  ])
  const { items } = library(base)
  const day = fromISO('2027-01-13')
  const steps = (done: boolean, on?: number) =>
    finishTasks(
      items,
      done,
      on,
      counter(),
    )(base).steps.map((s) => [s.name, s.arguments.id, s.arguments.occurrence])
  assert.deepEqual(steps(true, day), [['complete_task', 'open', undefined]])
  assert.deepEqual(steps(false, day), [
    ['reopen_task', 'weekly', undefined],
    ['delete_completion', 'stopped', undefined],
    ['reopen_task', 'done', undefined],
  ])
  const back = finishedAs(items[0], false, day)!
  assert.deepEqual([iso(back.due!), back.completions.map((c) => iso(c.due))], ['2027-01-13', ['2027-01-06']])
  // An earlier completion settled this date. Its history is left alone.
  assert.equal(finishedAs(items[0], false, fromISO('2027-01-06')), undefined)
  // The list shows the task as open for its next deadline.
  assert.deepEqual(steps(false), [['reopen_task', 'done', undefined]])
  assert.deepEqual(steps(true)[0], ['complete_task', 'weekly', '2027-01-20'])
  updateClock('UTC')
})

// The same source and results as an_endless_copy_leaves_out_later_dates_settled_early in tests/bulk.rs.
test('a copied series starts at its first open date and skips later dates settled early', () => {
  updateClock('UTC', wednesday)
  const series = (repeat: Plan['repeat'], start: string, skip: string[] = []): Plan => ({
    ...plan(fromISO(start), 600),
    repeat,
    skip: skip.map(fromISO),
  })
  const completion = (due: string, next: string) => ({
    id: due,
    due: fromISO(due),
    completedOn: today,
    nextDue: fromISO(next),
  })
  const source: Item = item(
    'Backup',
    'Inbox',
    [
      series('daily', '2027-01-11', ['2027-01-18', '2027-01-23']),
      series('weekly', '2027-01-16', ['2027-02-06']),
      series('daily', '2027-01-22'),
      plan(today),
      plan(fromISO('2027-01-16'), 660),
      plan(fromISO('2027-01-17'), 660),
    ],
    {
      due: fromISO('2027-01-30'),
      dueRepeat: weekly,
      completions: [completion('2027-01-16', '2027-01-23'), completion('2027-01-23', '2027-01-30')],
      checklist: [{ id: 'step', revision: 2, title: 'Check the log', done: true }],
      keepOnList: true,
      focus: true,
    },
  )
  assert.deepEqual(
    copiedPlans(source).map((p) => [iso(p.day), p.start, p.skip?.map(iso)]),
    [
      ['2027-01-14', 600, ['2027-01-16', '2027-01-18', '2027-01-23']],
      ['2027-01-17', 660, undefined],
      ['2027-01-22', 600, ['2027-01-23']],
      ['2027-01-30', 600, ['2027-02-06']],
    ],
  )
  const copy = copyOf(source, { title: 'Again', schedule: true })
  assert.deepEqual([copy.due, copy.dueRepeat, copy.completions], [source.due, weekly, []])
  assert.deepEqual([copy.focus, copy.keepOnList, copy.done], [true, true, false])
  assert.deepEqual(
    copy.checklist.map((s) => s.done),
    [false],
  )
  const bare = copyOf(source, { title: 'Again', schedule: false })
  assert.deepEqual([bare.due, bare.dueRepeat, bare.plans, bare.keepOnList], [null, undefined, [], true])
  updateClock('UTC')
})

test('a monthly copy keeps the day that a shorter month hides', () => {
  updateClock('UTC', new Date('2027-02-10T12:00:00Z'))
  const monthly = (start: string, monthAnchor?: number): Plan => ({
    ...plan(fromISO(start), 600),
    repeat: 'monthly',
    until: fromISO('2027-04-30'),
    monthAnchor,
  })
  const dates = (p: Plan) =>
    copiedPlans(item('Books', 'Inbox', [p])).map((copy) => [
      copy.monthAnchor,
      ...occurrences(copy, copy.day, fromISO('2027-12-31')).map((x) => iso(x.day)),
    ])
  // The original day comes from its first date, or from an anchor saved with it.
  assert.deepEqual(dates(monthly('2027-01-31')), [[31, '2027-02-28', '2027-03-31', '2027-04-30']])
  assert.deepEqual(dates(monthly('2027-02-28', 31)), [[31, '2027-02-28', '2027-03-31', '2027-04-30']])
  assert.deepEqual(dates(monthly('2027-01-28')), [[28, '2027-02-28', '2027-03-28', '2027-04-28']])
  assert.deepEqual(
    copiedPlans(item('Weekly', 'Inbox', [{ ...plan(today), repeat: 'weekly' }]))[0].monthAnchor,
    undefined,
  )
  updateClock('UTC')
})
