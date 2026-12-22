import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  at,
  alertTimes,
  fromISO,
  iso,
  item,
  nextMonth,
  normalizeDayOrder,
  monday,
  plan,
  updateClock,
  today,
  now,
  occurrences,
  reviseSeries,
  freeTime,
  isMissed,
  overdue,
  overlaps,
  upcoming,
  uid,
  type Plan,
} from '../src/calendar.ts'
import { matches } from '../src/viewRules.ts'

test('LAN-compatible client IDs, real civil dates and Monday boundaries', () => {
  assert.match(uid(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.notEqual(uid(), uid())
  assert.equal(iso(0), '1970-01-01')
  for (const date of ['1969-12-31', '2026-12-20', '2027-01-11', '2028-02-29']) {
    const d = fromISO(date)
    assert.equal(iso(d), date)
    assert.equal(at(monday(d)).getUTCDay(), 1)
    assert.ok(monday(d) <= d && d - monday(d) < 7)
  }
})

test('clock follows the configured zone across midnight and daylight saving', () => {
  updateClock('America/New_York', new Date('2026-03-08T04:59:00Z'))
  assert.equal(iso(today), '2026-03-07')
  assert.equal(now, 1439)
  updateClock('America/New_York', new Date('2026-03-08T05:00:00Z'))
  assert.equal(iso(today), '2026-03-08')
  assert.equal(now, 0)
  updateClock('America/New_York', new Date('2026-03-08T07:00:00Z'))
  assert.equal(now, 180)
  updateClock('Asia/Tokyo', new Date('2026-03-08T16:00:00Z'))
  assert.equal(iso(today), '2026-03-09')
  assert.equal(now, 60)
})

test('monthly anchor survives February and a future series split', () => {
  const jan = fromISO('2027-01-31'),
    feb = fromISO('2027-02-28'),
    mar = fromISO('2027-03-31')
  const root: Plan = { ...plan(jan, 480), repeat: 'monthly' }
  const next = { ...root, day: feb, start: 540 }
  const [earlier, later] = reviseSeries(root, feb, next, 'future')
  assert.equal(nextMonth(jan), feb)
  assert.equal(nextMonth(feb, 1, 31), mar)
  assert.equal(iso(nextMonth(fromISO('0099-12-31'))), '0100-01-31')
  assert.equal(earlier!.until, feb - 1)
  assert.notEqual(later!.id, root.id)
  assert.deepEqual(
    occurrences(later!, jan, mar).map((x) => x.day),
    [feb, mar],
  )
  assert.deepEqual(
    occurrences(root, jan, mar).map((x) => x.day),
    [jan, feb, mar],
  )
  assert.equal(reviseSeries(root, feb, next, 'all')[0]!.day, jan)
})

test('changing one repeating work session keeps other sessions and dates', () => {
  const d = fromISO('2027-01-11')
  const root: Plan = { ...plan(d, 480), repeat: 'weekly', until: d + 21 }
  const [series, single] = reviseSeries(root, d + 7, { ...root, day: d + 8, finished: true }, 'once')
  assert.deepEqual(
    occurrences(series!, d, d + 50).map((p) => p.day),
    [d, d + 14, d + 21],
  )
  assert.equal(single!.day, d + 8)
  assert.equal(single!.repeat, undefined)
  assert.equal(single!.finished, true)
  assert.deepEqual(reviseSeries(series!, d, undefined, 'future'), [])
  assert.deepEqual(reviseSeries(series!, d, undefined, 'all'), [])
  updateClock('UTC', new Date('2028-01-01'))
  assert.equal(upcoming(series!, item('Series', 'Work', [series!])).day, d + 21)
})

test('availability spans contexts, respects intervals and distinguishes overdue and missed', () => {
  updateClock('UTC', new Date('2027-01-15T10:46Z'))
  const planned = plan(today, 660),
    missing = plan(today, 540)
  const task = item('Brief', 'Atlas', [missing, planned], { tags: ['design'], due: today })
  const event = item('Lunch', 'Home', [plan(today, 720)], { event: true })
  assert.ok(matches(task, { name: 'Work', lists: ['Atlas'], tagsAll: ['design'] }))
  assert.ok(!matches(event, { name: 'Work', lists: ['Atlas'] }))
  assert.equal(freeTime([task, event], today, 30), 780)
  assert.equal(freeTime([task, event], today, 300), null)
  assert.ok(isMissed(task, missing) && !overdue(task))
  assert.ok(overdue({ ...task, due: today - 1 }))
  assert.equal(overlaps([task, event], task, planned).length, 0)
  assert.equal(overlaps([task, event], task, { ...planned, minutes: 61 })[0]?.i.id, event.id)
  assert.deepEqual(alertTimes({ ...planned, alert: 'off' }, task, '5,0'), [])
  assert.deepEqual(alertTimes({ ...planned, alert: '15,0' }, task, '5'), [15, 0])
  assert.deepEqual(alertTimes(planned, task, '5,0'), [5, 0])
})

test('monthly moves preserve skipped occurrences by ordinal across unequal months', () => {
  const jan = fromISO('2027-01-31'),
    feb = fromISO('2027-02-28'),
    mar = fromISO('2027-03-31')
  const root: Plan = { ...plan(jan, 600), repeat: 'monthly', skip: [feb] }
  const shifted = reviseSeries(root, jan, { ...root, day: jan - 2 }, 'all')[0]!
  assert.deepEqual(shifted.skip, [feb])
  assert.deepEqual(
    occurrences(shifted, jan - 2, mar).map((x) => x.day),
    [jan - 2, mar - 2],
  )
  assert.deepEqual(
    reviseSeries({ ...root, skip: [feb, mar] }, jan, { ...root, repeat: 'weekly' }, 'all')[0]!.skip,
    [feb],
  )
  const [earlier, later] = reviseSeries({ ...root, skip: [mar] }, feb, { ...root, day: feb }, 'future')
  assert.deepEqual(earlier!.skip, [])
  assert.deepEqual(later!.skip, [mar])
})

test('overlap warning finds future one-offs and skipped weekly and monthly intersections', () => {
  const d = fromISO('2028-01-31')
  const base = { ...plan(d, 600), repeat: 'monthly' as const }
  const current = item('Review', 'Atlas', [base])
  const feb = fromISO('2028-02-29')
  const appointment = item('Home appointment', 'Home', [plan(feb, 630)], { event: true })
  const weekly = item('Tuesday meeting', 'Inbox', [{ ...plan(d + 1, 610), repeat: 'weekly' }])
  const conflicts = overlaps([current, appointment, weekly], current, base)
  assert.deepEqual(
    conflicts.map((x) => [x.i.title, x.p.day]),
    [
      ['Tuesday meeting', feb],
      ['Home appointment', feb],
    ],
  )
  assert.deepEqual(overlaps([current, appointment, weekly], current, { ...base, skip: [feb], until: feb + 1 }), [])
  assert.deepEqual(overlaps([current, weekly], current, { ...base, repeat: 'weekly' }), [])
})

test('a crowded Day list only rebalances keys belonging to that date', () => {
  const d = fromISO('2030-05-13')
  const x = { ...plan(d), order: 100 },
    y = { ...plan(d), order: 101 },
    z = { ...plan(d), order: 100 }
  const other = plan(d + 1)
  const tasks = [item('Start', 'Office', [x, other]), item('End', 'Office', [y]), item('Moved', 'Home', [z])]
  const next = normalizeDayOrder(tasks, z, y.id)
  assert.deepEqual(
    next.map((i) => i.plans[0].order),
    [1024, 3072, 2048],
  )
  assert.equal(next[0].plans[1], other)
  assert.equal(tasks[0].plans[0].order, 100)
})
