import test from 'node:test'
import assert from 'node:assert/strict'
import { applyPull, phoneSnapshot, Coordinator, type Pull } from '../src/feed.ts'
import { commandsFor, library } from '../src/records.ts'

function data(after: number | null, seq: number): Pull {
  return {
    after,
    seq,
    protocol: 10,
    device_id: 'abc',
    epoch: 'one',
    format: 7,
    alarm_seq: 1,
    complete: true,
    removed: { items: [], lists: [], tags: [], views: [], settings: [] },
    items: [],
    lists: [],
    tags: [],
    views: [],
    settings: {},
  }
}
function initial() {
  const full = data(null, 3)
  full.lists = ['b', 'a'].map((id, i) => ({
    id,
    name: id,
    revision: 1,
    color: '',
    order: i,
    keep_on_list: false,
    exclude_from_search: false,
  }))
  full.tags = [{ id: 'tag', name: 'original', revision: 1 }]
  full.views = [
    {
      id: 'view',
      revision: 1,
      name: 'Work',
      lists: ['a'],
      exclude_lists: [],
      tags_all: ['tag'],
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
  ]
  full.items = ['a', 'b'].map((list, order) => ({
    id: list + '1',
    list,
    order,
    revision: 1,
    focus: false,
    title: list + '1',
    tags: ['tag'],
    plans: [],
    event: false,
    done: false,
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
  }))
  full.settings = { zone: 'UTC', appearance: 'dark' }
  return applyPull(undefined, full)
}
test('deltas retain old drafts and untouched records, update names and apply removals atomically', () => {
  const before = initial()
  const star = data(3, 4)
  star.items = [{ ...before.raw.items[0], revision: 4, focus: true }]
  const starred = applyPull(before, star)
  assert.equal(starred.raw.items[1], before.raw.items[1])
  assert.equal(starred.library.items[0], before.library.items[0])
  assert.equal(starred.library.items[1].focus, true)
  assert.equal(before.library.items[1].focus, false)
  assert.equal(before.byId.get('a1')!.revision, 1)
  assert.equal(starred.byId.get('a1')!.revision, 4)
  const change = data(4, 8)
  change.lists = [{ ...before.raw.lists[1], name: 'Renamed' }]
  change.tags = [{ ...before.raw.tags[0], name: 'Priority' }]
  change.removed.items.push('b1')
  change.removed.settings.push('appearance')
  const next = applyPull(starred, change)
  assert.deepEqual(
    next.library.items.map((x) => [x.list, ...x.tags]),
    [['Renamed', 'Priority']],
  )
  assert.equal(next.byId.has('b1'), false)
  assert.deepEqual(next.library.views.at(-1)?.tagsAll, ['Priority'])
  assert.deepEqual(next.library.views.at(-1)?.lists, ['Renamed'])
  assert.deepEqual(next.raw.settings, { zone: 'UTC' })
  assert.deepEqual(next.library, library(next.raw))
  assert.equal(applyPull(next, data(8, 8)), next)
})
test('a stale row draft cannot remove concurrent tasks or overwrite a newer revision', () => {
  const old = initial()
  const change = data(3, 4)
  change.items = [{ ...old.raw.items[0], id: 'new', revision: 4, order: 45 }]
  const next = applyPull(old, change)
  const value = { ...old.library.items[0], focus: true }
  const { steps } = commandsFor(next.raw, old.library, { item: { id: value.id, value } }, next.byId)
  assert.deepEqual(steps, [
    { name: 'set_starred', arguments: { id: value.id, expected_revision: 1, starred: true } },
  ])
  const concurrent = data(4, 5)
  concurrent.items = [{ ...old.raw.items[1], revision: 5, title: 'Other browser' }]
  const after = applyPull(next, concurrent)
  assert.throws(
    () => commandsFor(after.raw, old.library, { item: { id: value.id, value } }, after.byId),
    /changed/,
  )
})
test('identity, format and completeness precede the equal-cursor fast path', () => {
  const old = initial()
  for (const patch of [
    { device_id: 'other' },
    { epoch: 'other' },
    { format: 8 },
    { complete: false },
    { protocol: 1 },
    { after: 2 },
  ]) {
    assert.throws(() => applyPull(old, { ...data(3, 3), ...patch } as Pull))
  }
  const full = {
    ...old.raw,
    ...data(null, 3),
    format: 8,
    lists: old.raw.lists,
    settings: { zone: 'Europe/London' },
  }
  assert.deepEqual(applyPull(old, full).raw.settings, full.settings)
})
test('one read covers a matching event and receipt and follows a moving head immediately', async () => {
  const requests: ((n: number) => void)[] = []
  const c = new Coordinator(async () => new Promise((resolve) => requests.push(resolve)))
  const read = c.reach(42)
  assert.equal(read, c.reach(42))
  c.reach(43)
  assert.equal(requests.length, 1)
  requests.shift()!(42)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(requests.length, 1)
  requests.shift()!(43)
  await read
  await c.reach(43)
  assert.equal(requests.length, 0)
})
test('a reconnect during a pull requests another check, failed reads never advance the cursor', async () => {
  let count = 0
  const c = new Coordinator(async () => {
    count++
    if (count === 3) throw Error('offline')
    return count
  })
  const read = c.reach()
  c.reach()
  c.reach()
  await read
  assert.equal(count, 2)
  await assert.rejects(c.reach(3))
  await c.reach(3)
  assert.equal(count, 4)
  c.stop()
  await c.reach(5)
  assert.equal(count, 4)
})

test('an equal cursor still refreshes a changed alarm revision and guards the protocol', () => {
  const before = initial()
  const after = applyPull(before, { ...data(3, 3), alarm_seq: 3 })
  assert.equal(after.raw.alarm_seq, 3)
  assert.equal(after.library, before.library)
  assert.throws(() => applyPull(before, { ...data(3, 3), alarm_seq: NaN }))
})

test('a forced check at the current sequence retries in full after a read failure', async () => {
  const requests: boolean[] = []
  const c = new Coordinator(async (full) => {
    requests.push(full)
    if (requests.length === 2) throw Error('connection lost')
    return 2
  })
  await c.reach(2)
  await assert.rejects(c.reach(2, true))
  await c.reach(2)
  assert.deepEqual(requests, [false, true, true])
})

test('a receipt above the server head does not spin or advance the applied cursor', async () => {
  let calls = 0
  const c = new Coordinator(async () => {
    calls++
    assert.ok(calls <= 3)
    return calls === 3 ? 9 : 8
  })
  await c.reach(8)
  await c.reach(9)
  assert.equal(calls, 2)
  await c.reach(9)
  assert.equal(calls, 3)
})

test('phone snapshots reuse unchanged completion histories without hiding same-revision changes', () => {
  const raw = structuredClone(initial().raw)
  raw.items[0].completions = Array.from({ length: 1000 }, (_, index) => ({
    id: String(index),
    due: '2027-03-01',
    completed_on: '2027-03-01',
    next_due: '2027-03-02',
  }))
  const before = phoneSnapshot(raw)
  const next = structuredClone(raw)
  next.seq++
  next.items[1].revision++
  next.items[1].title = 'Renamed'
  const changed = phoneSnapshot(next, before)
  assert.equal(changed.library.items[1], before.library.items[1])
  assert.equal(changed.library.items[1].completions, before.library.items[1].completions)
  assert.equal(changed.library.items[0].title, 'Renamed')
  const adjusted = structuredClone(next)
  adjusted.items[0].created_at = '2027-01-01T00:00:00Z'
  assert.deepEqual(phoneSnapshot(adjusted, changed).library, library(adjusted))
  const relabeled = structuredClone(next)
  relabeled.tags[0].name = 'Changed'
  assert.deepEqual(phoneSnapshot(relabeled, changed).library, library(relabeled))
})

test('editing history sends the saved closed state through the record adapter', () => {
  const before = structuredClone(initial().raw)
  const row = before.items[0]
  row.done = true
  row.due = '2027-01-02'
  row.due_repeat = { every: 'daily' }
  row.completions = [{ id: 'one', due: '2027-01-01', completed_on: '2027-01-01', next_due: '2027-01-02' }]
  const lib = library(before)
  const entry = lib.items.find((i) => i.id === row.id)!
  const value = { ...entry, due: entry.completions[0].due, completions: [] }
  const { steps } = commandsFor(before, lib, { item: { id: row.id, value } })
  assert.deepEqual(
    steps.map((s) => s.name),
    ['delete_completion', 'set_due_date'],
  )
  assert.equal(steps[1].arguments.due, '2027-01-01')
})
