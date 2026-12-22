import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fromISO } from '../src/calendar.ts'
import { resolve, snoozeChoices } from '../src/snooze.ts'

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
