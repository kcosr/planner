// Instants for local times in the Planner zone. src/time/mod.rs applies the
// same rules for agents and reminders.
const formats = new Map<string, Intl.DateTimeFormat>()

/** The local time at an instant, written as if it were UTC. */
export function local(zone: string, instant: number) {
  if (zone === 'UTC') return instant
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
  const date = new Date(0)
  date.setUTCFullYear(get('year'), get('month') - 1, get('day'))
  return date.setUTCHours(get('hour'), get('minute'), get('second'))
}

/** A repeated local time means the earlier one. A skipped time keeps the offset
 * from before the clock change, so 02:20 becomes 03:20 after a one-hour jump. */
export function instantAt(zone: string, day: number, minute: number) {
  const target = day * 86400000 + minute * 60000
  const using = (instant: number) => target - (local(zone, instant) - instant)
  const before = using(target - 86400000)
  const after = using(target + 86400000)
  if (before === after || local(zone, before) === target) return before
  return local(zone, after) === target ? after : before
}

// Recurring blocks can first collide months from now, on a date when the
// clock advances. Index those transitions once per zone and year so interval
// searches do not have to expand every daily occurrence.
type Jump = { end: number; minutes: number }
const jumps = new Map<string, Jump[]>()
export function* forwardJumps(zone: string, from: number, through: number) {
  if (zone === 'UTC' || through < from - 1) return
  const offset = (minute: number) => local(zone, minute * 60000) / 60000 - minute
  for (let bucket = Math.floor((from - 2) / 364); bucket * 364 <= through + 2; bucket++) {
    const key = zone + ':' + bucket
    let changes = jumps.get(key)
    if (!changes) {
      changes = []
      let prior = offset(bucket * 364 * 1440)
      for (let week = 1; week <= 52; week++) {
        const end = (bucket * 364 + week * 7) * 1440
        const current = offset(end)
        if (current > prior) {
          let lo = end - 7 * 1440
          let hi = end
          while (hi - lo > 1) {
            const mid = Math.floor((lo + hi) / 2)
            if (offset(mid) === current) hi = mid
            else lo = mid
          }
          // Starts inside a skipped interval still use the earlier offset.
          changes.push({ end: hi + current, minutes: current - prior })
        }
        prior = current
      }
      jumps.set(key, changes)
    }
    for (const jump of changes) if (jump.end >= (from - 1) * 1440 && jump.end < (through + 2) * 1440) yield jump
  }
}
