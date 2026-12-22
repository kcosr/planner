import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fromISO, item, plan, updateClock, type Item, type View } from '../src/calendar.ts'
import { createdLabel, sortTasks, type SortKey } from '../src/listSort.ts'
import { commandsFor, library, type Snapshot } from '../src/records.ts'
import { matches, missedCondition, viewClock, viewSummary } from '../src/viewRules.ts'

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
    due('Bill', '2026-12-15', { monthly: true }),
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

test('untagged and recurring narrow both kinds of item and every condition is described', () => {
  updateClock(zone, noon)
  const items = [
    task('Plain'),
    task('Tagged', { tags: ['design'] }),
    task('Rent', { due: fromISO('2027-02-01'), monthly: true }),
    task('Gym', { plans: [{ ...on('2027-01-04', 480), repeat: 'weekly' }], tags: ['health'] }),
    item('Standup', 'Inbox', [{ ...on('2027-01-04', 540), repeat: 'daily' }], { event: true }),
  ]
  assert.deepEqual(found(items, everything({ untagged: true })), ['Plain', 'Rent', 'Standup'])
  assert.deepEqual(found(items, everything({ recurring: true })), ['Rent', 'Gym', 'Standup'])
  assert.deepEqual(found(items, everything({ untagged: true, recurring: true })), ['Rent', 'Standup'])
  assert.equal(
    viewSummary(everything({ overdue: true, dueWithin: 7, noUpcoming: true, untagged: true, recurring: true })),
    'All lists · Untagged · Overdue or due within 7 days · No upcoming plan · Recurring',
  )
  assert.equal(
    viewSummary(everything({ dueWithin: 1, focus: true })),
    'All lists · Due within 1 day · Starred only',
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
    lists: [{ id: 'a', name: 'Someday', order: 0, revision: 2, color: '', keep_on_list: false }],
    views: [],
    items: [],
  }
  const ui = library(raw)
  const editList = { id: 'a', name: 'Someday', color: '', keep_on_list: true }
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
