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
  range,
  nextOpen,
  missedBetween,
  blockTimes,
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

test('monthly edits retain the selected date even when the selected or root month is short', () => {
  const jan = fromISO('2027-01-31'),
    feb = fromISO('2027-02-28'),
    mar = fromISO('2027-03-31')
  const root: Plan = { ...plan(jan, 480), repeat: 'monthly', skip: [mar], until: fromISO('2027-04-30') }
  const changed = reviseSeries(root, feb, { ...root, day: feb - 1 }, 'all')[0]!
  assert.equal(iso(changed.day), '2027-01-27')
  assert.deepEqual(changed.skip, [fromISO('2027-03-27')])
  assert.deepEqual(
    occurrences(changed, jan - 4, root.until!).map((p) => iso(p.day)),
    ['2027-01-27', '2027-02-27', '2027-04-27'],
  )
  const short = { ...root, day: feb - 1, skip: [] }
  const longer = reviseSeries(short, mar - 4, { ...short, day: mar }, 'all')[0]!
  assert.equal(longer.day, feb)
  assert.equal(longer.monthAnchor, 31)
  assert.equal(occurrences(longer, mar, mar).length, 1)
})

test('elapsed ends, labels, overlaps and free slots follow the Planner zone through DST', () => {
  updateClock('America/New_York', new Date('2027-03-01T12:00:00Z'))
  const spring = fromISO('2027-03-14')
  const session = plan(spring, 105, 60)
  const owner = item('Session', 'Work', [session])
  const event = item('Appointment', 'Work', [plan(spring, 210)], { event: true })
  assert.deepEqual(blockTimes(spring, 105, 60), { start: 105, end: 225 })
  assert.equal(range(105, 60, spring), '1:45 – 3:45 AM')
  assert.equal(overlaps([owner, event], owner, session).length, 1)
  assert.equal(overlaps([owner, event], owner, { ...session, minutes: 45 }).length, 0)
  const full = item('Morning', 'Work', [plan(spring, 105, 405)])
  assert.equal(freeTime([full], spring, 30), 570)
  const long = { ...session, start: 60, minutes: 1380 }
  assert.equal(range(60, long.minutes, spring), '1 AM – 1 AM next day')
  const tomorrow = item('Midnight', 'Work', [plan(spring + 1, 15)])
  assert.equal(overlaps([owner, tomorrow], owner, long)[0]?.p.day, spring + 1)
  const fall = fromISO('2027-11-07')
  assert.equal(range(105, 60, fall), '1:45 – 1:45 AM (60 min)')
  assert.equal(overlaps([owner, item('Later', 'Work', [plan(fall, 120)])], owner, plan(fall, 105, 60)).length, 0)
  updateClock('UTC')
})

test('two weekly series can first overlap on a clock change', () => {
  updateClock('America/New_York')
  const jump = fromISO('2027-03-14')
  const left: Plan = { ...plan(jump - 7, 105), repeat: 'weekly', until: jump + 7 }
  const right: Plan = { ...plan(jump - 7, 210), repeat: 'weekly', until: jump + 7 }
  const a = item('A', 'Work', [left]),
    b = item('B', 'Work', [right])
  assert.equal(overlaps([a, b], a, left)[0]?.p.day, jump)
  assert.deepEqual(overlaps([a, b], a, { ...left, skip: [jump] }), [])
  updateClock('UTC')
})

test('lazy next occurrence skips closed history and the missed rows split across the day boundary exactly once', () => {
  updateClock('UTC', new Date('2027-04-01T12:00:00Z'))
  const p: Plan = { ...plan(today - 3, 600), repeat: 'daily', skip: [today - 2] }
  const task = item('A', 'Work', [p], {
    completions: [{ id: 'c', due: today - 3, completedOn: today - 3, nextDue: today - 2 }],
  })
  assert.equal(nextOpen(task, p, today - 3)?.day, today - 1)
  const older = missedBetween([task], -Infinity, today - 2)
  const recent = missedBetween([task], today - 1, today)
  assert.deepEqual(
    older.concat(recent).map(({ p }) => p.day),
    [today - 1, today],
  )
})
