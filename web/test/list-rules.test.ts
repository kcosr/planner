import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  calendarPlans,
  fromISO,
  isMissed,
  item,
  nextOpen,
  plan,
  updateClock,
  type Item,
  type Plan,
  type View,
} from '../src/calendar.ts'
import { foldText } from '../src/catalogNames.ts'
import type { DueRepeat } from '../src/deadlines.ts'
import { createdLabel, sortTasks, type SortKey } from '../src/listSort.ts'
import { commandsFor, library, type Snapshot } from '../src/records.ts'
import { excludesTag, hiddenBecause, matches, missedCondition, viewClock, viewSummary } from '../src/viewRules.ts'
import { instantAt } from '../src/zoneTime.ts'

const zone = 'America/New_York'
const noon = new Date('2027-01-13T16:00:00Z') // Wednesday, 11:00 in New York
const everything = (set: Partial<View>): View => ({ name: 'Test', lists: [], ...set })
const on = (day: string, start: number | null = null, minutes = 60) => plan(fromISO(day), start, minutes)
const task = (title: string, set: Partial<Item> = {}) => item(title, 'Inbox', set.plans ?? [], set)
const found = (items: Item[], view: View) => items.filter((i) => matches(i, view)).map((i) => i.title)

test('due conditions follow the owner’s date, include repeats and leave out finished work', () => {
  updateClock(zone, noon)
  const due = (title: string, day: string, set: Partial<Item> = {}) => task(title, { due: fromISO(day), ...set })
  const items = [
    due('Yesterday', '2027-01-12'),
    due('Today', '2027-01-13'),
    due('Next week', '2027-01-20'),
    due('Day 8', '2027-01-21'),
    due('Bill', '2026-12-15', { dueRepeat: { every: 'monthly', day: 15 } }),
    due('Done', '2027-01-14', { done: true }),
    task('No deadline'),
    item('Meeting', 'Inbox', [on('2027-01-14', 600)], { event: true }),
  ]
  assert.deepEqual(found(items, everything({ dueWithin: 7 })), ['Today', 'Next week', 'Bill'])
  assert.deepEqual(found(items, everything({ dueWithin: 0 })), ['Today'])
  assert.deepEqual(found(items, everything({ overdue: true })), ['Yesterday', 'Bill'])
  assert.deepEqual(found(items, everything({ overdue: true, dueWithin: 0 })), ['Yesterday', 'Today', 'Bill'])

  // The last minute of the owner's day, already the 14th in UTC.
  updateClock(zone, new Date('2027-01-14T04:59:00Z'))
  assert.deepEqual(found(items, everything({ dueWithin: 7 })), ['Today', 'Next week', 'Bill'])
  updateClock(zone, new Date('2027-01-14T05:00:00Z'))
  assert.deepEqual(found(items, everything({ dueWithin: 7 })), ['Next week', 'Day 8', 'Bill'])
})

test('a plan stops being upcoming when its time ends, and a repeat always has another', () => {
  updateClock(zone, noon)
  const items = [
    task('Backlog'),
    task('Yesterday', { plans: [on('2027-01-12')] }),
    task('Today', { plans: [on('2027-01-13')] }),
    task('Running', { plans: [on('2027-01-13', 630, 60)] }),
    task('Ended', { plans: [on('2027-01-13', 540, 60)] }),
    task('Finished early', { plans: [{ ...on('2027-01-15', 540), finished: true }] }),
    task('Weekly', { plans: [{ ...on('2027-01-06', 540), repeat: 'weekly' }] }),
    task('Series over', { plans: [{ ...on('2027-01-06', 540), repeat: 'weekly', until: fromISO('2027-01-13') }] }),
    task('Complete', { done: true }),
    item('Meeting', 'Inbox', [on('2027-01-12', 600)], { event: true }),
  ]
  const view = everything({ noUpcoming: true })
  const idle = ['Backlog', 'Yesterday', 'Ended', 'Finished early', 'Series over']
  assert.deepEqual(found(items, view), idle)
  const before = viewClock(view)
  updateClock(zone, new Date('2027-01-13T16:30:00Z'))
  assert.notEqual(viewClock(view), before)
  assert.deepEqual(found(items, view), [...idle.slice(0, 2), 'Running', ...idle.slice(2)])
  assert.equal(viewClock(everything({ untagged: true })), undefined)
})

test('each repeating deadline shows the dates it is known to have', () => {
  updateClock(zone, noon)
  const rule = (title: string, due: string, dueRepeat: DueRepeat) => task(title, { due: fromISO(due), dueRepeat })
  const items = [
    rule('Daily', '2027-01-10', { every: 'daily' }),
    rule('Weekly', '2027-01-08', { every: 'weekly' }),
    rule('Yearly', '2026-01-16', { every: 'yearly', day: 16 }),
    // The next date is unknown until the overdue work is done.
    rule('Filter', '2027-01-10', { every: 'after_completion', days: 4 }),
    rule('Battery', '2027-01-16', { every: 'after_completion', days: 90 }),
  ]
  const all = items.map((i) => i.title)
  assert.deepEqual(found(items, everything({ dueWithin: 0 })), ['Daily'])
  assert.deepEqual(found(items, everything({ dueWithin: 2 })), ['Daily', 'Weekly'])
  assert.deepEqual(found(items, everything({ dueWithin: 3 })), ['Daily', 'Weekly', 'Yearly', 'Battery'])
  assert.deepEqual(found(items, everything({ overdue: true })), all.slice(0, 4))
  assert.deepEqual(found(items, everything({ overdue: true, dueWithin: 3 })), all)
  assert.deepEqual(found(items, everything({ recurring: true })), all)
})

test('a date that a completion settled is not an upcoming plan', () => {
  updateClock(zone, noon)
  const paid = (title: string, plans: Plan[], due: string, completions: [string, string, string][]) =>
    task(title, {
      plans,
      due: fromISO(due),
      dueRepeat: { every: 'weekly' },
      completions: completions.map(([due, done, next]) => ({
        id: due,
        due: fromISO(due),
        completedOn: fromISO(done),
        nextDue: fromISO(next),
      })),
    })
  const done: [string, string, string][] = [['2027-01-13', '2027-01-13', '2027-01-20']]
  const early: [string, string, string][] = [['2027-01-15', '2027-01-13', '2027-01-22']]
  const weekly = (until: string) => ({
    ...on('2027-01-06', 900),
    repeat: 'weekly' as const,
    until: fromISO(until),
  })
  const items = [
    paid('Today settled', [on('2027-01-13')], '2027-01-20', done),
    paid('Early', [on('2027-01-15')], '2027-01-22', early),
    paid('Last week settled', [weekly('2027-01-13')], '2027-01-20', done),
    paid('Next week open', [weekly('2027-01-20')], '2027-01-20', done),
    paid('Tomorrow open', [on('2027-01-14')], '2027-01-22', early),
  ]
  assert.deepEqual(found(items, everything({ noUpcoming: true })), ['Today settled', 'Early', 'Last week settled'])
  const next = (title: string) => {
    const i = items.find((x) => x.title === title)!
    return nextOpen(i, i.plans[0], fromISO('2027-01-13'))?.day
  }
  assert.equal(next('Last week settled'), undefined)
  assert.equal(next('Next week open'), fromISO('2027-01-20'))

  // The skipped hour leaves a full-day session running at 00:30 the next day.
  const fullDay = [on('2027-03-14', 0, 1440)]
  const night = [
    paid('Running', fullDay, '2027-03-21', []),
    paid('Settled', fullDay, '2027-03-21', [['2027-03-14', '2027-03-14', '2027-03-21']]),
  ]
  updateClock(zone, new Date('2027-03-15T04:30:00Z'))
  assert.deepEqual(found(night, everything({ noUpcoming: true })), ['Settled'])
})

test('a session runs for its elapsed minutes when the clocks change', () => {
  const spring = task('Spring', { plans: [on('2027-03-14', 105)] })
  const allDay = task('All day', { plans: [on('2027-03-14', 0, 1440)] })
  const fall = task('Fall', { plans: [on('2027-11-07', 90)] })
  const items = [spring, allDay, fall]
  const view = everything({ noUpcoming: true })
  // tests/lists.rs checks the server at the same instants.
  for (const [now, expected] of [
    ['2027-03-14T07:10:00Z', []],
    ['2027-03-14T07:44:59Z', []],
    ['2027-03-14T07:45:00Z', ['Spring']],
    ['2027-03-15T04:59:00Z', ['Spring']],
    ['2027-03-15T05:00:00Z', ['Spring', 'All day']],
    ['2027-11-07T06:29:00Z', ['Spring', 'All day']],
    ['2027-11-07T06:30:00Z', ['Spring', 'All day', 'Fall']],
  ] as const) {
    updateClock(zone, new Date(now))
    assert.deepEqual(found(items, view), expected, now)
    const missed = items.filter((i) => isMissed(i, i.plans[0]!)).map((i) => i.title)
    assert.deepEqual(missed, expected, now)
  }
  // The repeated hour shows the same local time twice, and the view still updates.
  updateClock(zone, new Date('2027-11-07T05:30:00Z'))
  const first = viewClock(view)
  updateClock(zone, new Date('2027-11-07T06:30:00Z'))
  assert.notEqual(viewClock(view), first)
  const newYork = viewClock(view)
  updateClock('Europe/London', new Date('2027-11-07T06:30:00Z'))
  assert.notEqual(viewClock(view), newYork)
})

test('local times resolve like the server through skipped and repeated hours', () => {
  const instant = (z: string, day: string, minute: number) =>
    new Date(instantAt(z, fromISO(day), minute)).toISOString()
  assert.equal(instant(zone, '2027-01-13', 660), '2027-01-13T16:00:00.000Z')
  assert.equal(instant(zone, '2027-03-14', 140), '2027-03-14T07:20:00.000Z')
  assert.equal(instant(zone, '2027-11-07', 90), '2027-11-07T05:30:00.000Z')
  assert.equal(instant('Australia/Lord_Howe', '2027-10-03', 130), '2027-10-02T15:40:00.000Z')
  assert.equal(instant('Asia/Kolkata', '2027-06-01', 0), '2027-05-31T18:30:00.000Z')
})

test('untagged and recurring narrow both kinds of item and every condition is described', () => {
  updateClock(zone, noon)
  const items = [
    task('Plain'),
    task('Tagged', { tags: ['design'] }),
    task('Rent', { due: fromISO('2027-02-01'), dueRepeat: { every: 'monthly', day: 1 } }),
    task('Gym', { plans: [{ ...on('2027-01-04', 480), repeat: 'weekly' }], tags: ['health'] }),
    item('Standup', 'Inbox', [{ ...on('2027-01-04', 540), repeat: 'daily' }], { event: true }),
  ]
  assert.deepEqual(found(items, everything({ untagged: true })), ['Plain', 'Rent', 'Standup'])
  assert.deepEqual(found(items, everything({ recurring: true })), ['Rent', 'Gym', 'Standup'])
  // Only an actual tag filter conflicts with these views.
  assert.deepEqual(
    ['design', ''].map((tag) => excludesTag(everything({ untagged: true }), tag)),
    [true, false],
  )
  assert.deepEqual(
    ['design', 'health', ''].map((tag) => excludesTag(everything({ tagsNone: ['design'] }), tag)),
    [true, false, false],
  )
  assert.deepEqual(found(items, everything({ untagged: true, recurring: true })), ['Rent', 'Standup'])
  assert.equal(
    viewSummary(everything({ overdue: true, dueWithin: 7, noUpcoming: true, untagged: true, recurring: true })),
    'All lists · Untagged · Overdue or due within 7 days · No upcoming plan · Recurring',
  )
  assert.equal(
    viewSummary(everything({ dueWithin: 1, focusOnOpen: 'on' })),
    'All lists · Due within 1 day · Focus on',
  )
})

test('a new item learns why a condition would hide it', () => {
  updateClock(zone, noon)
  const soon = everything({ dueWithin: 7 })
  assert.equal(missedCondition(task('New'), soon), 'it isn’t due within 7 days')
  assert.equal(missedCondition(task('New', { due: fromISO('2027-01-15') }), soon), undefined)
  const event = item('Call', 'Inbox', [on('2027-01-14', 600)], { event: true })
  assert.equal(missedCondition(event, soon), 'it is an appointment')
  assert.equal(
    missedCondition(task('New', { plans: [on('2027-01-13')] }), everything({ noUpcoming: true })),
    'it has a plan',
  )
  assert.equal(missedCondition(task('New'), everything({ tagsAll: ['design'], lists: ['Work'] })), undefined)
})

test('every rule a draft can break is named, and no tag means nothing to exclude', () => {
  updateClock(zone, noon)
  const view = everything({
    lists: ['Inbox'],
    focus: true,
    tagsAll: ['project'],
    tagsAny: ['calls', 'email'],
    tagsNone: ['waiting'],
    dueWithin: 7,
  })
  const good = task('Good', { focus: true, tags: ['project', 'email'], due: fromISO('2027-01-15') })
  assert.equal(hiddenBecause(good, view), undefined)
  for (const [change, reason] of [
    [{ list: 'Home' }, 'it’s in Home'],
    [{ focus: false }, 'it isn’t starred'],
    [{ tags: ['email'] }, 'it doesn’t have #project'],
    [{ tags: ['project'] }, 'it doesn’t have #calls or #email'],
    [{ tags: ['project', 'email', 'waiting'] }, 'it has #waiting'],
    [{ due: null }, 'it isn’t due within 7 days'],
  ] as const) {
    const draft = { ...good, ...change } as Item
    assert.equal(hiddenBecause(draft, view), reason)
    assert.equal(matches(draft, view), false)
  }
  assert.equal(excludesTag(view, 'waiting'), true)
  assert.equal(excludesTag(everything({ untagged: true }), 'project'), true)
  assert.equal(excludesTag(everything({ untagged: true }), ''), false)
  assert.equal(excludesTag(view, ''), false)
})

test('titles sort like the server, with spaces kept and letters folded one at a time', () => {
  // tests/lists.rs expects this order from list_tasks.
  const titles = ['Apple', '\u{1f600}', '\uff21', 'σασα', 'ΣΑΣ', ' Zebra']
  assert.deepEqual(
    sortTasks(
      titles.map((t) => task(t)),
      { by: 'title', descending: false },
    ).map((i) => i.title),
    [' Zebra', 'Apple', 'ΣΑΣ', 'σασα', '\uff21', '\u{1f600}'],
  )
})

test('sorting keeps manual order for ties, puts unknown dates last and never touches the source', () => {
  const at = (day: string) => Date.parse(day + 'T12:00:00Z')
  const rows = [
    task('beta', { due: fromISO('2027-01-20'), createdAt: at('2027-01-03') }),
    task('Alpha', { createdAt: null }),
    task('Straße', { due: fromISO('2027-01-15'), focus: true, createdAt: at('2027-01-01') }),
    task('Gamma', { due: fromISO('2027-01-20'), focus: true, createdAt: at('2027-01-02') }),
  ]
  const original = rows.slice()
  const sorted = (by: SortKey, descending = false) => sortTasks(rows, { by, descending }).map((i) => i.title)
  assert.deepEqual(sorted('due'), ['Straße', 'beta', 'Gamma', 'Alpha'])
  assert.deepEqual(sorted('due', true), ['beta', 'Gamma', 'Straße', 'Alpha'])
  assert.deepEqual(sorted('title'), ['Alpha', 'beta', 'Gamma', 'Straße'])
  assert.deepEqual(sorted('title', true), ['Straße', 'Gamma', 'beta', 'Alpha'])
  assert.deepEqual(sorted('starred'), ['Straße', 'Gamma', 'beta', 'Alpha'])
  assert.deepEqual(sorted('created'), ['Straße', 'Gamma', 'beta', 'Alpha'])
  assert.deepEqual(sorted('created', true), ['beta', 'Gamma', 'Straße', 'Alpha'])
  assert.deepEqual(rows, original)
  assert.equal(sortTasks(rows), rows)
})

test('creation dates are shown in the owner’s zone and admit when they are unknown', () => {
  updateClock(zone, noon)
  assert.equal(createdLabel(Date.parse('2027-01-02T03:00:00Z'), zone), 'Created Jan 1')
  assert.equal(createdLabel(Date.parse('2027-01-01T03:00:00Z'), zone), 'Created Dec 31, 2026')
  assert.equal(createdLabel(null, zone), 'Created date unknown')
})

test('keep on list and conditions become named commands and creation time is never sent', () => {
  const raw: Snapshot = {
    seq: 8,
    device_id: 'browser',
    epoch: 'one',
    settings: {},
    tags: [],
    lists: [
      {
        id: 'a',
        name: 'Someday',
        order: 0,
        revision: 2,
        color: '',
        keep_on_list: false,
        exclude_from_search: false,
      },
    ],
    views: [],
    items: [],
  }
  const ui = library(raw)
  const editList = { id: 'a', name: 'Someday', color: '', keep_on_list: true, exclude_from_search: false }
  assert.deepEqual(commandsFor(raw, ui, { editList }).steps, [
    { name: 'set_list_keep_on_list', arguments: { id: 'a', expected_revision: 2, keep_on_list: true } },
  ])
  const fresh = item('Paint', 'Someday', [], { keepOnList: true })
  const { steps } = commandsFor(raw, ui, { item: { id: fresh.id, value: fresh } })
  assert.deepEqual(
    steps.map((s) => s.name),
    ['create_task', 'set_keep_on_list'],
  )
  assert.ok(!('created_at' in steps[0].arguments))
  ui.views.push({ name: 'Soon', lists: [], dueWithin: 0, overdue: true })
  const [create] = commandsFor(raw, ui, {}).steps
  assert.equal(create.name, 'create_view')
  assert.equal(create.arguments.due_within_days, 0)
  assert.equal(create.arguments.overdue, true)
  assert.equal(create.arguments.no_upcoming, false)
  assert.equal(create.arguments.all_lists, true)
})

test('search and sort fold Latin-1 and mixed scripts consistently', () => {
  assert.equal(foldText('CRÈME · ÉTÉ 19'), 'crème · été 19')
  assert.equal(foldText('5µm STRAßE'), '5μm strasse')
  assert.equal(foldText('Iı Straße Σς e\u0301 𐐀'), 'iı strasse σσ é 𐐨')
})

test('estimate bounds use task effort across placements and keep completion independent', () => {
  const blank = task('Unestimated', { plans: [on('2027-01-13', 600, 15)] })
  const finished = task('Finished', { estimateMinutes: 10, done: true })
  const scheduled = task('Scheduled', { estimateMinutes: 15, focus: true, plans: [on('2027-01-13', 720, 60)] })
  const appointment = task('Meeting', { event: true, plans: [on('2027-01-13', 800, 10)] })
  const items = [blank, finished, scheduled, appointment]
  const range = everything({ minEstimateMinutes: 10, maxEstimateMinutes: 15 })
  const missing = everything({ noEstimate: true })
  assert.deepEqual(found(items, range), ['Finished', 'Scheduled'])
  assert.deepEqual(found(items, { ...range, focus: true }), ['Scheduled'])
  assert.deepEqual(found(items, everything({ minEstimateMinutes: 1 })), ['Finished', 'Scheduled'])
  assert.deepEqual(found(items, everything({ maxEstimateMinutes: 10 })), ['Finished'])
  assert.deepEqual(found(items, missing), ['Unestimated'])
  assert.equal(hiddenBecause(blank, range), 'it has no estimate')
  assert.equal(hiddenBecause(scheduled, missing), 'it has an estimate')
  assert.equal(hiddenBecause(appointment, missing), 'it is an appointment')
  assert.equal(viewSummary(range), 'All lists · 10–15 min')
  assert.equal(viewSummary(missing), 'All lists · No estimate')
  assert.equal(viewSummary(everything({ minEstimateMinutes: 1 })), 'All lists · Has estimate')
  assert.equal(viewSummary(everything({ minEstimateMinutes: 15 })), 'All lists · 15 min or more')
})

test('slot views keep past bookings, follow completion and evaluate skipped dates independently', () => {
  updateClock(zone, noon)
  const start = fromISO('2027-01-11')
  const skip = start + 1
  const routine = task('Practice', {
    plans: [
      { ...plan(start), repeat: 'daily' },
      { ...plan(start, 600), repeat: 'daily', skip: [skip], until: start + 2 },
    ],
  })
  const past = on('2027-01-12', 720)
  const missed = task('Call', { plans: [past] })
  const finished = task('Finished', { plans: [{ ...past, finished: true }] })
  const completed = task('Closed', { plans: [past], done: true })
  const items = [missed, finished, completed, routine]
  const timed = everything({ hasTimeSlot: true })
  const untimed = everything({ hasTimeSlot: false })
  assert.deepEqual(found(items, timed), ['Call', 'Practice'])
  assert.deepEqual(found(items, untimed), ['Finished', 'Closed'])
  assert.ok(matches(missed, { ...timed, noUpcoming: true }))
  assert.ok(matches(finished, timed, skip))
  assert.ok(matches(routine, untimed, skip))
  assert.deepEqual(
    calendarPlans([routine], start, start + 2, { hasTimeSlot: true, split: true }).map(({ p }) => p.day),
    [start, start + 2],
  )
  assert.deepEqual(
    calendarPlans([routine], start, start + 2, { hasTimeSlot: false, split: true }).map(({ p }) => p.day),
    [skip],
  )
  assert.equal(calendarPlans([routine], start, start + 2, { split: false }).length, 5)
  const split = calendarPlans([routine], start, start + 2, { split: true })
  assert.deepEqual(
    split.filter(({ p }) => p.start === null).map(({ p }) => p.day),
    [skip],
  )
  assert.deepEqual(
    split.filter(({ p }) => p.start !== null).map(({ p }) => p.day),
    [start, start + 2],
  )
})
