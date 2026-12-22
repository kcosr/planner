import { readClock } from './calendar.ts'

const MINUTE = 60000
const DAY = 86400000

// A browser converts an instant to local time but not back. Compare the
// offsets on either side of a possible clock change. Like the service, use the
// first of two repeated times and move a skipped one forward by the gap.
export function resolve(zone: string, day: number, minute: number) {
  const wall = day * DAY + minute * MINUTE
  const local = (at: number) => {
    const c = readClock(zone, new Date(at))
    return c.day * DAY + c.minute * MINUTE
  }
  const [before, after] = [wall - DAY, wall + DAY].map((at) => local(at) - at)
  const matches = [wall - before, wall - after].filter((at) => local(at) === wall)
  return matches.length ? Math.min(...matches) : wall - before
}

/**
 * The first suggestion for a picked time: an hour from the current or scheduled
 * minute, rounded up to the next half hour. Seconds don't count, so 10:00:30
 * suggests 11:00. Add the hour as elapsed time, since a clock change can repeat
 * or skip it.
 */
export function suggestSnooze(zone: string, from: number) {
  const earliest = (Math.floor(from / MINUTE) + 60) * MINUTE
  const { day, minute } = readClock(zone, new Date(earliest))
  let next = Math.ceil(minute / 30) * 30
  // A repeated time means the first one, which can be too early.
  while (resolve(zone, day, next) < earliest) next += 30
  // Read a skipped time back as the one when the reminder will ring.
  return readClock(zone, new Date(resolve(zone, day, next)))
}

export type SnoozeChoice = {
  choice: '10m' | '30m' | '1h' | 'at_start' | 'later_today' | 'tomorrow'
  /** Counted from the moment of the choice. Absent for a time of day. */
  minutes?: number
  at: number
}
export const choiceLabels: Record<SnoozeChoice['choice'], string> = {
  '10m': '10 minutes',
  '30m': '30 minutes',
  '1h': '1 hour',
  at_start: 'When it starts',
  later_today: 'Later today',
  tomorrow: 'Tomorrow morning',
}

const morning = 9 * 60
const evening = 21 * 60

// The service has the same rules in src/time/snooze.rs. Both must match
// tests/data/snooze.json.
export function snoozeChoices({
  zone,
  now,
  at,
  start,
  rings = [],
}: {
  zone: string
  now: number
  /** The alert's current time. A snooze only moves it later. */
  at: number
  /** Start of its timed block. */
  start?: { day: number; minute: number }
  /** Times of this occurrence's alerts after any snooze or dismissal. */
  rings?: number[]
}) {
  const { day, minute } = readClock(zone, new Date(now))
  const choices: SnoozeChoice[] = [
    { choice: '10m', minutes: 10, at: now + 10 * MINUTE },
    { choice: '30m', minutes: 30, at: now + 30 * MINUTE },
    { choice: '1h', minutes: 60, at: now + 60 * MINUTE },
  ]
  const begins = start && resolve(zone, start.day, start.minute)
  if (begins !== undefined && !rings.includes(begins)) choices.push({ choice: 'at_start', at: begins })
  const later = Math.min(evening, Math.max(morning, Math.ceil((minute + 180) / 30) * 30))
  if (later - minute >= 90) choices.push({ choice: 'later_today', at: resolve(zone, day, later) })
  choices.push({ choice: 'tomorrow', at: resolve(zone, day + 1, morning) })
  return choices.filter((c) => c.at > now && c.at > at).sort((a, b) => a.at - b.at)
}
