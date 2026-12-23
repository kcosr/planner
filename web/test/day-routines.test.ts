import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canEditEntireSeries,
  dayCollision,
  dayEntry,
  fromISO,
  isMissed,
  isRoutine,
  iso,
  item,
  missedBetween,
  nextOccurrence,
  normalizeDayOrder,
  plan,
  reviseSeries,
  seriesKey,
  today,
  type Plan,
} from '../src/calendar.ts'
import { doneOn } from '../src/deadlines.ts'

test('a reordered date keeps its own position through a series edit, split or check', () => {
  const before = iso(today - 1),
    day = iso(today),
    later = iso(today + 1)
  const root: Plan = {
    ...plan(today - 2),
    repeat: 'daily',
    order: 500,
    dayOrders: { [before]: 100, [day]: 200, [later]: 300 },
  }
  const shown = dayEntry({ plans: [root] }, today)!
  assert.equal(shown.order, 200)
  assert.equal(nextOccurrence(root, today)?.order, 200)
  const [whole] = reviseSeries(root, today, { ...shown, alert: '09:00' }, 'all')
  assert.equal(whole.order, 500)
  assert.equal(nextOccurrence(whole, today + 2)?.order, 500)
  const [earlier, future] = reviseSeries(root, today, { ...shown, repeat: 'weekly' }, 'future')
  assert.deepEqual(earlier.dayOrders, { [before]: 100 })
  assert.deepEqual(future.dayOrders, { [day]: 200 })
  assert.equal(future.order, 500)
  const [remaining, checked] = reviseSeries(root, today, { ...root, day: today, finished: true }, 'once')
  assert.deepEqual(remaining.dayOrders, { [before]: 100, [later]: 300 })
  assert.equal(checked.order, 200)
  assert.equal(checked.dayOrders, undefined)
  assert.equal(reviseSeries(root, today, { ...shown, start: 540 }, 'future')[1].dayOrders, undefined)
  assert.deepEqual(root.dayOrders, { [before]: 100, [day]: 200, [later]: 300 })
})

test('inserting into a tight gap orders the target date and leaves routine defaults alone', () => {
  const first: Plan = {
    ...plan(today - 1),
    order: 4000,
    repeat: 'daily',
    dayOrders: { [iso(today)]: 100, [iso(today + 1)]: 50 },
  }
  const last = { ...plan(today), order: 101 }
  const moved = { ...plan(today), order: 100 }
  const tasks = [first, last, moved].map((p) => item(p.id, 'Home', [p]))
  const result = normalizeDayOrder(tasks, moved, last.id)
  assert.deepEqual(
    result.map((i) => dayEntry(i, today)?.order),
    [1024, 3072, 2048],
  )
  assert.equal(dayEntry(result[0], today - 1)?.order, 4000)
  assert.equal(dayEntry(result[0], today + 1)?.order, 50)
  assert.equal(dayEntry(tasks[0], today)?.order, 100)
})

test('reopening a detached date leaves older routine entries out of Missed and keeps the next occurrence open', () => {
  const root: Plan = { ...plan(today - 100), repeat: 'daily', alert: '08:15' }
  const task = item('Feed the cats', 'Home', [root])
  const day = today - 2
  const shown = dayEntry(task, day)!
  assert.equal(seriesKey(shown), root.id)
  assert.equal(isMissed(task, shown), false)
  task.plans = reviseSeries(root, day, { ...shown, finished: true }, 'once')
  const closed = dayEntry(task, day)!
  assert.equal(isRoutine(closed), true)
  assert.equal(doneOn(task, closed), true)
  assert.equal(doneOn(task, dayEntry(task, day + 1)), false)
  assert.equal(dayEntry(task, day + 1)?.alert, '08:15')
  closed.finished = false
  assert.equal(isMissed(task, closed), false)
  const once = plan(today - 1, null)
  const monthly: Plan = { ...plan(today - 2, 600), repeat: 'monthly' }
  const other = item('One-off', 'Work', [once, monthly])
  assert.deepEqual(
    missedBetween([task, other], today - 100, today).map(({ p }) => seriesKey(p)),
    [monthly.id, once.id],
  )
})

test('a Day series checks single dates and other series, including month-end dates, skips and the inclusive end', () => {
  const feb = fromISO('2028-02-29')
  const mar = fromISO('2028-03-31')
  const root: Plan = { ...plan(fromISO('2028-01-31')), repeat: 'monthly', until: mar }
  const weekly: Plan = { ...plan(feb - 7), repeat: 'weekly' }
  assert.equal(dayCollision(root, [root, weekly]), feb)
  assert.equal(dayCollision(root, [root, { ...weekly, skip: [feb] }]), undefined)
  const exceptions = { ...root, skip: [feb] }
  assert.equal(dayCollision(exceptions, [plan(feb), plan(mar, 540), plan(mar + 30)]), undefined)
  assert.equal(dayCollision(exceptions, [plan(feb), plan(mar)]), mar)
  const future = reviseSeries(root, feb, { ...root, day: feb }, 'future')
  assert.equal(dayEntry({ plans: future }, mar)?.monthAnchor, 31)
  assert.equal(dayEntry({ plans: future }, mar + 30), undefined)
  assert.equal(dayCollision(future[0], future), undefined)
})

test('converting or ending a series clears the detached Day marker', () => {
  const weekly: Plan = { ...plan(today - 14), repeat: 'weekly' }
  const task = item('Gardening', 'Home', [weekly])
  task.plans = reviseSeries(weekly, today, { ...weekly, day: today, alert: '08:30' }, 'once')
  assert.equal(dayEntry(task, today)?.routine, true)
  assert.equal(dayEntry(task, today + 7)?.alert, '')
  task.plans = reviseSeries(weekly, today, { ...weekly, day: today, start: 510 }, 'once')
  assert.equal(dayEntry(task, today), undefined)
  assert.equal(isRoutine(task.plans[1]), false)
  task.plans = reviseSeries(weekly, today, { ...weekly, day: today, repeat: undefined }, 'future')
  assert.equal(isRoutine(dayEntry(task, today)!), false)
  assert.equal(dayEntry(task, today + 7), undefined)
})

test('shifting a Day series still skips the date already checked rather than the date after it', () => {
  const root: Plan = { ...plan(today - 4), repeat: 'daily', skip: [today - 2] }
  const checked: Plan = { ...plan(today - 2), routine: true, finished: true }
  const [later] = reviseSeries(root, today, { ...root, day: today + 1 }, 'all')
  assert.deepEqual(later.skip, [today - 2])
  assert.equal(dayCollision(later, [later, checked]), undefined)
  assert.equal(dayEntry({ plans: [later, checked] }, today - 1)?.series, root.id)
  const [timed] = reviseSeries(root, root.day, { ...root, day: root.day + 1, start: 570 }, 'all')
  assert.deepEqual(timed.skip, [today - 1])
})

test('scheduling a later Day entry leaves earlier dates untimed and out of Missed', () => {
  const root: Plan = { ...plan(today - 1000), repeat: 'daily' }
  const change = { ...root, day: today, start: 570 }
  assert.equal(canEditEntireSeries(root, today, change), false)
  assert.throws(() => reviseSeries(root, today, change, 'all'), /earlier Day entries/)
  assert.equal(canEditEntireSeries(root, root.day, change), true)
  assert.equal(canEditEntireSeries(root, today, { ...root, alert: '08:00' }), true)
  assert.equal(canEditEntireSeries(root, today, undefined), true)
  const plans = reviseSeries(root, today, change, 'future')
  const task = item('Change water', 'Home', plans)
  assert.equal(dayEntry(task, today - 1)?.start, null)
  assert.equal(plans[1].day, today)
  assert.equal(plans[1].start, 570)
  assert.deepEqual(missedBetween([task], root.day, today - 1), [])
})
