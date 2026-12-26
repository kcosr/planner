import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarScale } from '../src/calendarScale.ts'

test('a shared scale fits short, overlapping and late blocks without stretching the rest of the day', () => {
  const blocks = [
    { start: 555, end: 556 },
    { start: 556, end: 561 },
    { start: 557, end: 558 },
    { start: 561, end: 576 },
    { start: 1439, end: 1445 },
  ]
  for (const hour of [56, 72, 132]) {
    for (const compact of [true, false]) {
      const scale = calendarScale(blocks, hour, compact, 558)
      for (const { start, end } of blocks) assert.ok(scale.y(end) - scale.y(start) >= 48 - 1e-8)
      for (let t = 0; t <= 1440; t += 0.5) {
        assert.ok(Math.abs(scale.minuteAt(scale.y(t)) - t) < 1e-8)
      }
      assert.equal(scale.labels(true).includes(558), false)
      assert.ok(scale.labels(true).includes(556))
      assert.ok(scale.labels(false).every((t) => t % 60 === 0))
      assert.ok(Math.abs(scale.y(60) - scale.y(0) - (compact ? hour / 18 : hour)) < 1e-8)
    }
  }
})

test('compact hours leave the clock and all occupied half hours open', () => {
  const scale = calendarScale([{ start: 570, end: 601 }], 72, true, 765)
  assert.deepEqual(
    scale.slots.filter((s) => !s.gap).map((s) => s.start),
    [570, 600, 750],
  )
  assert.ok(Math.abs(scale.y(570) - 36) < 1e-8)
  assert.ok(Math.abs(scale.y(765) - scale.y(750) - 18) < 1e-8)
  assert.ok(Math.abs(calendarScale([], 72, false).height - 24 * 72) < 1e-8)
})
