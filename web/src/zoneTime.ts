// Instants for local times in the Planner zone. src/time/mod.rs applies the
// same rules for agents and reminders.
const formats = new Map<string, Intl.DateTimeFormat>()

/** The local time at an instant, written as if it were UTC. */
function local(zone: string, instant: number) {
  if (!formats.has(zone))
    formats.set(
      zone,
      new Intl.DateTimeFormat('en-GB', {
        timeZone: zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }),
    )
  const parts = formats.get(zone)!.formatToParts(instant)
  const get = (key: string) => Number(parts.find((p) => p.type === key)!.value)
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
}

/** A repeated local time means the earlier one. A skipped time keeps the offset
 * from before the clock change, so 02:20 becomes 03:20 after a one-hour jump. */
export function instantAt(zone: string, day: number, minute: number) {
  const target = day * 86400000 + minute * 60000
  const using = (instant: number) => target - (local(zone, instant) - instant)
  const before = using(target - 86400000)
  const matches = [before, using(target + 86400000)].filter((t) => local(zone, t) === target)
  return matches.length ? Math.min(...matches) : before
}
