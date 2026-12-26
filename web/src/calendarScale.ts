// The ruler is shared by every visible date. Work in wall minutes so an
// appointment, the clock line and a pointer at the same time always agree.
type Interval = { start: number; end: number }
type Slot = Interval & { gap: boolean }

export function calendarScale(blocks: Interval[], hour: number, compact: boolean, now?: number) {
  const slots: Slot[] = []
  const occupied = new Set<number>()
  const base = hour / 60
  const heights = new Float64Array(1440).fill(base)
  for (const { start, end } of blocks) {
    const first = Math.max(0, start)
    const last = Math.min(1440, end)
    if (first >= last) continue
    for (let m = first - (first % 30); m < last; m += 30) occupied.add(m)
    // Reserve 44px for a tap plus a 4px gap. Give longer blocks a little
    // more space up to one normal hour, shared across overlapping dates.
    const duration = last - first
    const fit = Math.max(48, Math.min(hour, 36 + 1.6 * duration))
    const rate = fit / duration
    if (rate > base) {
      for (let m = first; m < last; m++) heights[m] = Math.max(heights[m], rate)
    }
  }
  if (now !== undefined) occupied.add(now - (now % 30))
  for (let start = 0; start < 1440;) {
    let end = start + 30
    if (compact && !occupied.has(start)) {
      while (end < 1440 && !occupied.has(end)) end += 30
    }
    const gap = end - start > 30
    if (gap) heights.fill(hour / 2 / (end - start), start, end)
    slots.push({ start, end, gap })
    start = end
  }

  const offsets = new Float64Array(1441)
  for (let m = 0; m < 1440; m++) offsets[m + 1] = offsets[m] + heights[m]
  const height = offsets[1440]
  const y = (minute: number) => {
    if (minute >= 1440) return height
    if (minute <= 0) return 0
    const m = Math.floor(minute)
    return offsets[m] + (minute - m) * heights[m]
  }
  function minuteAt(top: number) {
    if (top <= 0) return 0
    if (top >= height) return 1440
    let low = 0,
      high = 1440
    while (high - low > 1) {
      const middle = (low + high) >> 1
      if (offsets[middle] > top) high = middle
      else low = middle
    }
    return low + (top - offsets[low]) / heights[low]
  }
  // Keep the clock and full hours legible first. A crowded single day
  // also needs the start times of short blocks without a time line.
  function labels(single: boolean) {
    const clear = (m: number) => now === undefined || Math.abs(y(m) - y(now)) >= 18
    const hours = slots.filter((s) => !s.gap && s.start && !(s.start % 60) && clear(s.start)).map((s) => s.start)
    if (!single) return hours
    const starts = [...new Set(blocks.filter((b) => b.end - b.start < 40).map((b) => b.start))].sort(
      (a, b) => a - b,
    )
    const ticks = [...hours]
    for (const minute of starts) {
      if (y(minute) < 10 || !clear(minute)) continue
      if (ticks.every((t) => Math.abs(y(minute) - y(t)) >= 18)) ticks.push(minute)
    }
    return ticks
  }
  return { slots, height, y, minuteAt, labels }
}
