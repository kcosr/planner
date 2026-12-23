import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { clock, fromISO, iso as isoDay } from '../src/calendar.ts'
import { resolve, snoozeChoices, suggestSnooze } from '../src/snooze.ts'

type Case = {
  name: string
  zone: string
  now: string
  at: string
  session?: { day: string; start: number; rings: string[] }
  expected: Record<string, string>
}
// tests/alerts.rs runs the same cases against the service.
const shared: {
  choices: Case[]
  local: { zone: string; day: string; clock: string; at: string }[]
} = JSON.parse(readFileSync(new URL('../../tests/data/snooze.json', import.meta.url), 'utf8'))
const iso = (at: number) => new Date(at).toISOString().replace('.000Z', 'Z')

for (const { name, zone, now, at, session, expected } of shared.choices)
  test('snooze choices for ' + name, () => {
    const choices = snoozeChoices({
      zone,
      now: Date.parse(now),
      at: Date.parse(at),
      start: session && { day: fromISO(session.day), minute: session.start },
      rings: session?.rings.map((at) => Date.parse(at)),
    })
    assert.deepEqual(
      choices.map((c) => [c.choice, iso(c.at)]),
      Object.entries(expected),
    )
  })

test('a picked local time resolves like a session start', () => {
  for (const { zone, day, clock, at } of shared.local) {
    const [hours, minutes] = clock.split(':').map(Number)
    assert.equal(iso(resolve(zone, fromISO(day), hours * 60 + minutes)), at, zone + ' ' + day)
  }
})

const suggested = (zone: string, from: number) => {
  const { day, minute } = suggestSnooze(zone, from)
  return { shown: isoDay(day) + ' ' + clock(minute), at: resolve(zone, day, minute) }
}
for (const [name, zone, from, shown, at] of [
  ['a quarter hour', 'UTC', '2026-12-23T08:45:00Z', '2026-12-23 10:00', '2026-12-23T10:00:00Z'],
  ['a full hour', 'UTC', '2026-12-23T10:00:00Z', '2026-12-23 11:00', '2026-12-23T11:00:00Z'],
  ['seconds after the hour', 'UTC', '2026-12-23T10:00:30Z', '2026-12-23 11:00', '2026-12-23T11:00:00Z'],
  ['late evening', 'America/New_York', '2027-01-01T04:45:00Z', '2027-01-01 01:00', '2027-01-01T06:00:00Z'],
  ['a zone 45 minutes off', 'Asia/Kathmandu', '2026-12-23T04:20:00Z', '2026-12-23 11:30', '2026-12-23T05:45:00Z'],
  // New York skips 2 AM to 3 AM.
  [
    'a suggestion in a skipped hour',
    'America/New_York',
    '2026-03-08T05:45:00Z',
    '2026-03-08 03:00',
    '2026-03-08T07:00:00Z',
  ],
  [
    'an hour that ends after a skip',
    'America/New_York',
    '2026-03-08T06:15:00Z',
    '2026-03-08 03:30',
    '2026-03-08T07:30:00Z',
  ],
  // It repeats 1 AM to 2 AM. A picked 1:30 means the first one.
  [
    'the hour before a repeat',
    'America/New_York',
    '2026-11-01T04:30:00Z',
    '2026-11-01 01:30',
    '2026-11-01T05:30:00Z',
  ],
  [
    'a repeated time that has passed',
    'America/New_York',
    '2026-11-01T05:30:00Z',
    '2026-11-01 02:00',
    '2026-11-01T07:00:00Z',
  ],
  [
    'the second of two repeated times',
    'America/New_York',
    '2026-11-01T06:45:00Z',
    '2026-11-01 03:00',
    '2026-11-01T08:00:00Z',
  ],
  // Santiago skips midnight to 1 AM, and Lord Howe Island only half an hour.
  ['a skipped midnight', 'America/Santiago', '2025-09-07T02:45:00Z', '2025-09-07 01:00', '2025-09-07T04:00:00Z'],
  ['a half-hour skip', 'Australia/Lord_Howe', '2026-10-03T14:15:00Z', '2026-10-04 02:30', '2026-10-03T15:30:00Z'],
] as const)
  test('suggested snooze after ' + name, () => {
    const result = suggested(zone, Date.parse(from))
    assert.deepEqual([result.shown, iso(result.at)], [shown, at])
  })

test('a suggested snooze is always at least an hour later on a half hour', () => {
  for (const [zone, noon] of [
    ['America/New_York', '2026-03-07T12:00:00Z'],
    ['America/New_York', '2026-10-31T12:00:00Z'],
    ['Australia/Lord_Howe', '2026-04-04T00:00:00Z'],
    ['America/Santiago', '2025-04-05T12:00:00Z'],
  ])
    for (let k = 0; k < 36 * 4; k++) {
      const from = Date.parse(noon) + k * 15 * 60000
      const { shown, at } = suggested(zone, from)
      const wait = (at - from) / 60000
      // The longest wait skips every half hour of a repeated hour.
      assert.ok(wait >= 60 && wait < 150, zone + ' ' + iso(from) + ' ' + shown)
      assert.match(shown, /:[03]0$/)
    }
})
