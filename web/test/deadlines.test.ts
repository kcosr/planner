import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fromISO, iso, item, isMissed, plan, today, upcoming, updateClock, type Item } from '../src/calendar.ts'
import {
  anchorChoices,
  anchored,
  complete,
  completedMessage,
  completionTiming,
  correct,
  corrected,
  deadlineSteps,
  doneOn,
  forget,
  nextDue,
  recorded,
  recurring,
  reopenedOn,
  repeatLabel,
  revert,
  settled,
  skipTo,
  skipped,
  validRepeat,
  type DueRepeat,
} from '../src/deadlines.ts'

const day = fromISO
function repeating(due: string, dueRepeat: DueRepeat, options: Partial<Item> = {}) {
  return item('Water filter', 'Home', [], { due: day(due), dueRepeat, ...options })
}
function finish(i: Item, on: string, id = on) {
  const next = complete(i, id, day(on))
  assert.ok(next)
  return next
}

test('fixed schedules project from their anchor across short months, leap years and the last date', () => {
  const cases: [string, DueRepeat, string[]][] = [
    ['2027-02-27', { every: 'daily' }, ['2027-02-28', '2027-03-01', '2027-03-02']],
    ['2027-12-24', { every: 'weekly' }, ['2027-12-31', '2028-01-07', '2028-01-14']],
    ['2027-01-31', { every: 'monthly', day: 31 }, ['2027-02-28', '2027-03-31', '2027-04-30']],
    ['2028-02-29', { every: 'yearly', day: 29 }, ['2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']],
  ]
  for (const [due, rule, expected] of cases) {
    let i = repeating(due, rule)
    let from = i.due! + 1
    for (const next of expected) {
      assert.equal(iso(nextDue(i, from)!), next)
      from = day(next) + 1
    }
    // A late completion settles one date at a time.
    for (const next of expected) {
      i = finish(i, '2032-12-01', next)
      assert.equal(iso(i.due!), next)
      assert.equal(i.done, false)
    }
    assert.equal(i.completions.length, expected.length)
    for (const back of [...expected.slice(0, -1).reverse(), due]) {
      i = revert(i)
      assert.equal(iso(i.due!), back)
    }
    assert.deepEqual(i.dueRepeat, rule)
  }
  const old = repeating('0001-01-31', { every: 'monthly', day: 31 })
  assert.equal(iso(nextDue(old, day('9999-02-01'))!), '9999-02-28')
  const last = repeating('9999-12-31', { every: 'daily' })
  assert.equal(nextDue(last, day('9999-12-31')), last.due)
  assert.equal(complete(last, 'x', day('9999-12-31')), undefined)
})

test('days after completion count from the actual date and have no fixed next date', () => {
  const i = repeating('2027-01-05', { every: 'after_completion', days: 90 })
  assert.equal(nextDue(i, i.due! + 1), undefined)
  const done = finish(i, '2027-01-13')
  assert.equal(iso(done.due!), '2027-04-13')
  // Correcting the date counts again, unless the deadline has since been moved.
  assert.equal(iso(correct(done, '2027-01-13', day('2027-01-10')).due!), '2027-04-10')
  const moved = { ...done, due: day('2027-05-01') }
  assert.equal(correct(moved, '2027-01-13', day('2027-01-10')).due, moved.due)
  // The same early work on one day is a single completion.
  const early = repeating('2027-01-20', { every: 'after_completion', days: 7 })
  const once = finish(early, '2027-01-13')
  assert.equal(once.due, early.due)
  assert.ok(recorded(once, day('2027-01-13')))
  assert.equal(recorded(once, day('2027-01-14')), false)
  for (const days of [0, 1.5, NaN, 36501])
    assert.equal(validRepeat({ dueRepeat: { every: 'after_completion', days } }), false)
  assert.ok(validRepeat({ dueRepeat: { every: 'after_completion', days: 36500 } }))
})

test('month-end dates offer the days they can stand for', () => {
  const monthly: DueRepeat = { every: 'monthly', day: 30 }
  assert.deepEqual(anchorChoices(monthly, day('2027-02-28')), [28, 30, 31])
  assert.deepEqual(anchorChoices(monthly, day('2027-04-30')), [30, 31])
  assert.deepEqual(anchorChoices(monthly, day('2027-04-29')), [])
  assert.deepEqual(anchorChoices({ every: 'yearly', day: 28 }, day('2027-02-28')), [28, 29])
  assert.deepEqual(anchorChoices({ every: 'yearly', day: 28 }, day('2028-02-28')), [])
  assert.deepEqual(anchored(monthly, day('2027-02-28')), monthly)
  assert.deepEqual(anchored(monthly, day('2027-02-27')), { every: 'monthly', day: 27 })
  assert.equal(repeatLabel({ every: 'monthly', day: 31 }, day('2027-02-28')), 'Monthly on the last day')
  assert.equal(repeatLabel({ every: 'monthly', day: 22 }, day('2027-02-22')), 'Monthly on the 22nd')
  assert.equal(repeatLabel({ every: 'yearly', day: 29 }, day('2027-02-28')), 'Yearly on Feb 29')
})

test('a dated entry reads as done once its deadline is settled', () => {
  updateClock('UTC', new Date('2027-01-15T12:00:00Z'))
  const entry = plan(day('2027-01-13'))
  let i = repeating('2027-01-13', { every: 'weekly' }, { plans: [entry] })
  assert.ok(isMissed(i, entry))
  i = finish(i, '2027-01-15')
  assert.ok(doneOn(i, entry))
  assert.equal(doneOn(i), false)
  assert.equal(isMissed(i, entry), false)
  assert.ok(settled(i, today))
  assert.equal(settled(i, day('2027-01-20')), false)
  // Stopping the repeat or clearing the deadline leaves the past settled.
  assert.ok(settled({ ...i, due: null, dueRepeat: undefined }, entry.day))
  assert.equal(settled({ ...i, due: entry.day }, entry.day), false)
  const reopened = reopenedOn(i, entry.day)!
  assert.equal(iso(reopened.due!), '2027-01-13')
  assert.deepEqual(reopened.completions, [])
  // An earlier completion is not the one a dated check would reverse.
  assert.equal(reopenedOn(finish(i, '2027-01-15', 'later'), entry.day), undefined)
  // Several missed dates stay open after one late completion.
  const behind = finish(repeating('2027-01-05', { every: 'daily' }), '2027-01-15')
  assert.ok(settled(behind, day('2027-01-05')))
  assert.equal(settled(behind, day('2027-01-06')), false)
  assert.equal(completedMessage(behind), 'Completed · Still due Jan 6')
  assert.equal(completionTiming(behind.completions[0]!), 'Due Jan 5 · 10 days late')
})

test('a repeating session moves on from a settled date and stays separate', () => {
  updateClock('UTC', new Date('2027-01-15T12:00:00Z'))
  const session = { ...plan(day('2027-01-08'), 540), repeat: 'weekly' as const }
  const i = repeating('2027-01-15', { every: 'weekly' }, { plans: [session] })
  assert.equal(iso(upcoming(session, i).day), '2027-01-15')
  const done = finish(i, '2027-01-15')
  assert.equal(iso(upcoming(session, done).day), '2027-01-22')
  assert.deepEqual(done.plans, i.plans)
  assert.ok(recurring(done))
  assert.ok(recurring({ ...i, dueRepeat: undefined }))
  assert.equal(recurring({ ...i, dueRepeat: undefined, plans: [] }), false)
})

test('skipping is offered only for a missed fixed deadline and records nothing', () => {
  updateClock('UTC', new Date('2027-03-01T12:00:00Z'))
  const i = repeating('2027-01-31', { every: 'monthly', day: 31 })
  assert.equal(iso(skipTo(i)!), '2027-03-31')
  const next = skipped(i, skipTo(i)!)
  assert.deepEqual([next.dueRepeat, next.completions], [i.dueRepeat, []])
  assert.equal(skipTo(next), undefined)
  assert.equal(skipTo(repeating('2027-01-31', { every: 'daily' })), today)
  assert.equal(skipTo(repeating('2027-01-31', { every: 'after_completion', days: 3 })), undefined)
  assert.equal(skipTo({ ...i, dueRepeat: undefined }), undefined)
  assert.equal(skipTo({ ...i, done: true }), undefined)
})

// Apply commands with the server's rules, documented beside each operation.
function run(i: Item, steps: { name: string; arguments: Record<string, unknown> }[]) {
  for (const { name, arguments: a } of steps) {
    if (name === 'reopen_task') {
      assert.ok(i.dueRepeat)
      i = revert(i)
    } else if (name === 'delete_completion') {
      assert.ok(i.completions.some((c) => c.id === a.completion_id))
      i = forget(i, String(a.completion_id))
    } else if (name === 'update_completion') i = correct(i, String(a.completion_id), day(String(a.completed_on)))
    else if (name === 'delete_recurrence') {
      assert.ok(i.dueRepeat)
      i = { ...i, dueRepeat: undefined }
    } else if (name === 'clear_due_date') {
      assert.equal(i.dueRepeat, undefined)
      i = { ...i, due: null }
    } else if (name === 'set_due_date') {
      const due = day(String(a.due))
      const rule = (a.due_repeat as DueRepeat | undefined) ?? (i.dueRepeat && anchored(i.dueRepeat, due))
      i = { ...i, due, dueRepeat: rule }
    } else {
      assert.equal(name, 'complete_task')
      assert.equal(iso(i.due!), a.occurrence)
      i = finish(i, String(a.completed_on), String(a.completion_id))
    }
  }
  return i
}
const ref = { id: 'task', expected_revision: 4 }
const state = (i: Item) => [i.due, i.dueRepeat, i.completions]

test('each form becomes the commands that lead to it', () => {
  const start = repeating('2027-01-31', { every: 'monthly', day: 31 })
  const one = finish(start, '2027-01-30', 'a')
  const two = finish(one, '2027-02-20', 'b')
  const names = (from: Item, to: Item) => {
    const { edits, completing } = deadlineSteps(ref, from, to)
    assert.deepEqual(state(run(from, [...edits, ...completing])), state(to))
    return [...edits, ...completing].map((s) => s.name)
  }
  assert.deepEqual(names(start, start), [])
  assert.deepEqual(names(start, one), ['complete_task'])
  assert.deepEqual(names(two, revert(two)), ['reopen_task'])
  assert.deepEqual(names(two, revert(revert(two))), ['reopen_task', 'reopen_task'])
  assert.deepEqual(names(two, forget(two, 'b')), ['delete_completion'])
  assert.deepEqual(names(two, forget(two, 'a')), ['delete_completion'])
  assert.deepEqual(names(two, correct(two, 'a', day('2027-01-29'))), ['update_completion'])
  assert.deepEqual(names(two, { ...two, dueRepeat: undefined }), ['delete_recurrence'])
  assert.deepEqual(names(two, { ...two, dueRepeat: undefined, due: null }), [
    'delete_recurrence',
    'clear_due_date',
  ])
  assert.deepEqual(names(two, { ...two, dueRepeat: { every: 'daily' } }), ['set_due_date'])
  assert.deepEqual(names(start, skipped(start, day('2027-03-31'))), ['set_due_date'])
  // Moving the date first settles the date the form shows.
  const earlier = { ...start, due: day('2027-01-20'), dueRepeat: anchored(start.dueRepeat!, day('2027-01-20')) }
  assert.deepEqual(names(start, finish(earlier, '2027-01-19', 'c')), ['set_due_date', 'complete_task'])
  // Keep the server's rule and its anchor unless the form changes them.
  const { edits } = deadlineSteps(ref, start, skipped(start, day('2027-02-28')))
  assert.deepEqual(edits[0]!.arguments, { ...ref, due: '2027-02-28' })
})

test('moving a deadline and correcting its completion keep the order of the form', () => {
  const start = finish(repeating('2027-01-10', { every: 'after_completion', days: 7 }), '2027-01-10', 'a')
  assert.equal(iso(start.due!), '2027-01-17')
  const move = (i: Item, due: string): Item => ({ ...i, due: day(due) })
  const fix = (i: Item, on: string) => correct(i, 'a', day(on))
  const save = (to: Item) => {
    const { edits } = deadlineSteps(ref, start, to)
    const result = run(start, edits)
    assert.deepEqual(state(result), state(to))
    return { result, names: edits.map((s) => s.name) }
  }
  // The deadline no longer counts from this completion, so its history keeps
  // the date it led to and the January 10 entry stays done.
  const moved = save(fix(move(start, '2027-01-20'), '2027-01-01'))
  assert.deepEqual(moved.names, ['set_due_date', 'update_completion'])
  assert.equal(iso(moved.result.completions[0]!.nextDue), '2027-01-17')
  assert.ok(settled(moved.result, day('2027-01-10')))
  const counted = save(move(fix(start, '2027-01-01'), '2027-01-20'))
  assert.deepEqual(counted.names, ['update_completion', 'set_due_date'])
  assert.equal(iso(counted.result.completions[0]!.nextDue), '2027-01-08')
  // A detour can end on the date it started from, or correct the entry again.
  save(move(fix(move(start, '2027-01-20'), '2027-01-01'), '2027-01-17'))
  save(fix(move(fix(start, '2027-01-01'), '2027-01-20'), '2027-01-02'))
  save(fix(move(fix(start, '2027-01-01'), '2027-01-20'), '2027-01-09'))
  save({ ...fix(move(start, '2027-01-20'), '2027-01-01'), due: null, dueRepeat: undefined })
})

test('combined history, rule and date edits always arrive at the form', () => {
  // A small generator with a fixed seed keeps failures reproducible.
  let seed = 20270113
  const pick = (n: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % n
  }
  const rules: DueRepeat[] = [
    { every: 'daily' },
    { every: 'weekly' },
    { every: 'monthly', day: 31 },
    { every: 'yearly', day: 29 },
    { every: 'after_completion', days: 7 },
    { every: 'after_completion', days: 30 },
  ]
  let ids = 0
  function change(i: Item): Item {
    const entry = i.completions[pick(i.completions.length || 1)]
    const on = day('2027-01-20') + pick(60)
    switch (pick(7)) {
      case 0:
        return i.dueRepeat && !recorded(i, on) ? (complete(i, 'c' + ids++, on) ?? i) : i
      case 1:
        return revert(i)
      case 2:
        return entry ? forget(i, entry.id) : i
      case 3:
        return entry ? correct(i, entry.id, on) : i
      case 4: {
        const due = day('2027-01-31') + pick(80)
        return { ...i, due, dueRepeat: anchored(rules[pick(rules.length)]!, due) }
      }
      case 5:
        return { ...i, dueRepeat: undefined }
      default:
        return i.dueRepeat && i.due !== null ? skipped(i, i.due + pick(30)) : i
    }
  }
  for (let round = 0; round < 4000; round++) {
    const rule = rules[pick(rules.length)]!
    let old = repeating('2027-02-28', anchored(rule, day('2027-02-28')))
    for (let n = pick(5); n; n--) old = change(old)
    let next = old
    for (let n = 1 + pick(4); n; n--) next = change(next)
    // One form records at most one completion, and always last.
    const known = new Set(old.completions.map((c) => c.id))
    if (next.completions.some((c) => !known.has(c.id))) continue
    const on = day('2027-02-10') + pick(30)
    if (pick(2) && next.dueRepeat && !recorded(next, on)) next = complete(next, 'new', on) ?? next
    const { edits, completing } = deadlineSteps(ref, old, next)
    assert.equal(completing.length, next.completions.at(-1)?.id === 'new' ? 1 : 0)
    const result = run(old, [...edits, ...completing])
    assert.deepEqual(
      state(result),
      state(next),
      JSON.stringify({ round, old: state(old), next: state(next), edits }),
    )
  }
})

test('yearly anchors retain only real leap days and monthly anchors still clip', () => {
  const january = { every: 'yearly', day: 31 } as const
  assert.deepEqual(anchored(january, day('2027-04-30')), { every: 'yearly', day: 30 })
  assert.deepEqual(anchored(january, day('2027-02-28')), { every: 'yearly', day: 28 })
  assert.deepEqual(anchored({ ...january, day: 29 }, day('2027-02-28')), { every: 'yearly', day: 29 })
  assert.deepEqual(anchored({ ...january, every: 'monthly' }, day('2027-02-28')), { every: 'monthly', day: 31 })
})

test('undo completion on a closed task removes history and restores the deadline without reopening', () => {
  const closed = {
    ...finish(repeating('2027-01-31', { every: 'monthly', day: 31 }), '2027-01-31', 'c'),
    done: true,
  }
  const desired = revert(closed)
  const { edits } = deadlineSteps(ref, closed, desired)
  assert.deepEqual(
    edits.map((step) => step.name),
    ['delete_completion', 'set_due_date'],
  )
  assert.deepEqual(run(closed, edits), desired)
})

test('correcting a deadline with a coincidental new interval preserves the date and recorded advance', () => {
  const fixed = finish(repeating('2027-01-01', { every: 'daily' }), '2027-01-01', 'c')
  const manually = { ...fixed, due: day('2027-01-08'), dueRepeat: { every: 'after_completion', days: 7 } as const }
  const changed = correct(manually, 'c', day('2026-12-31'))
  assert.equal(changed.due, manually.due)
  assert.equal(iso(changed.completions[0].nextDue), '2027-01-02')
  assert.deepEqual(
    deadlineSteps(ref, manually, changed).edits.map((s) => s.name),
    ['update_completion'],
  )
  for (const value of ['0000-01-01', '10000-01-01'])
    assert.equal(corrected(changed, { id: 'c', value }).valid, false)
  assert.throws(
    () =>
      deadlineSteps(ref, manually, {
        ...manually,
        completions: [...manually.completions, ...manually.completions],
      }),
    /identifier/,
  )
})

test('a yearly move records the February day chosen in the editor, even when completing it now', () => {
  const start = repeating('2026-01-31', { every: 'yearly', day: 31 })
  for (const anchor of [28, 29]) {
    const goal = repeating('2026-02-28', { every: 'yearly', day: anchor })
    for (const next of [goal, finish(goal, '2026-02-28')]) {
      const { edits } = deadlineSteps(ref, start, next)
      assert.deepEqual(edits[0]!.arguments, { ...ref, due: '2026-02-28', due_repeat: goal.dueRepeat })
    }
  }
})
