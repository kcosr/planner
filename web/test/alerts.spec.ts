import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { test, expect, type Planner } from './fixture'

// Keep the server clock real. Tomorrow's schedule is already in the service's
// 30-day window. The browser clock can advance through it deterministically.
async function prepare(page: Page, planner: Planner) {
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const list_id = (await planner.state()).lists[0].id
  const id = randomUUID(),
    plan_id = randomUUID()
  const session = { day, start: '09:00', minutes: 30 }
  await planner.op('create_event', { id, plan_id, title: 'Team sync', list_id, ...session })
  const slot = (await planner.state()).items.find((item) => item.id === id)!.plans[0]
  await planner.op('set_reminder', {
    id: plan_id,
    expected_revision: slot.revision,
    source: 'plan',
    minutes_before: [5, 0],
  })
  await planner.op('create_task', { list_id, title: 'Write report', session })
  const at = (time: string) => new Date(day + 'T' + time + 'Z')
  await page.clock.install({ time: at('08:45:00') })
  await page.clock.pauseAt(at('08:54:58'))
  expect((await (await reload(page)).json()).alarms).toHaveLength(3)
  await expect(page.locator('main').first()).toBeVisible()
  return page.locator('.plannerAlerts article')
}
const schedule = (page: Page) => page.waitForResponse((r) => new URL(r.url()).pathname === '/api/alarms' && r.ok())
/** Reload and return the new page's first schedule. The page being left can still
 * request one of its own, and that body is gone once the new page replaces it. */
async function reload(page: Page) {
  await page.reload({ waitUntil: 'commit' })
  return schedule(page)
}

test('reminder leads, simultaneous starts, snooze and dismissal survive refresh without repeated delivery', async ({
  page,
  planner,
}) => {
  const alerts = await prepare(page, planner)
  await page.clock.fastForward(3000)
  await expect(alerts).toHaveCount(1)
  await expect(alerts).toContainText('Team sync')
  await reload(page)
  await expect(page.locator('main').first()).toBeVisible()
  await expect(alerts).toHaveCount(0)
  await page.clock.fastForward(300000)
  await expect(alerts).toHaveCount(2)
  const sync = alerts.filter({ hasText: 'Team sync' })
  await sync.getByRole('button', { name: 'Dismiss' }).click()
  await expect(sync).toHaveCount(0)
  const report = alerts.filter({ hasText: 'Write report' })
  await report.getByText('Snooze 10 min').click()
  await expect(report).toHaveCount(0)
  await page.clock.fastForward(590000)
  await expect(alerts).toHaveCount(0)
  await page.clock.fastForward(11000)
  await expect(report).toHaveCount(1)
  await report.getByRole('button', { name: 'Dismiss' }).click()
  await expect(alerts).toHaveCount(0)
})
test('pause skips triggers without cancelling the next session or replaying recent missed alerts', async ({
  page,
  planner,
}) => {
  const alerts = await prepare(page, planner)
  await page.getByRole('button', { name: 'Reminders', exact: true }).click()
  async function toggle(label: string, enabled: boolean) {
    const alarms = page.waitForResponse(
      async (r) => new URL(r.url()).pathname === '/api/alarms' && r.ok() && (await r.json()).enabled === enabled,
    )
    await page.getByRole('button', { name: label, exact: true }).click()
    expect((await (await alarms).json()).alarms).toHaveLength(3)
  }
  await toggle('Pause all', false)
  await page.clock.fastForward(17000)
  await expect(alerts).toHaveCount(0)
  await toggle('Resume', true)
  await page.keyboard.press('Escape')
  await page.clock.fastForward(1000)
  await expect(alerts).toHaveCount(0)
  await page.clock.fastForward(285000)
  await expect(alerts).toHaveCount(2)
})
test('a delayed timer keeps the two 30-minute-old alerts and skips the older lead', async ({ page, planner }) => {
  const alerts = await prepare(page, planner)
  // Wake up at 09:30:00. The 08:55 lead has expired, both 09:00 triggers are in range.
  await page.clock.fastForward(35 * 60000 + 2000)
  await expect(alerts).toHaveCount(2)
  expect((await alerts.locator('strong').allTextContents()).sort()).toEqual(['Team sync', 'Write report'])
})

test('a hidden Android WebView stops its stream and polling, then catches up on resume', async ({
  page,
  planner,
}) => {
  await page.clock.install()
  await page.addInitScript(() => {
    window.PlannerAndroid = { refresh() {} }
    const Real = window.EventSource
    window.EventSource = class extends Real {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init)
        document.documentElement.dataset.stream = 'open'
      }
      close() {
        document.documentElement.dataset.stream = 'closed'
        super.close()
      }
    }
  })
  await reload(page)
  await expect(page.locator('html')).toHaveAttribute('data-stream', 'open')
  const visibility = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await visibility(true)
  await expect(page.locator('html')).toHaveAttribute('data-stream', 'closed')
  const requests: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/')) requests.push(request.url())
  })
  await planner.op('create_task', { list_id: (await planner.state()).lists[0].id, title: 'Edited on desktop' })
  await page.clock.fastForward(125000)
  await expect(page.locator('.listTitle')).toHaveCount(0)
  expect(requests).toEqual([])
  await visibility(false)
  await expect(page.locator('html')).toHaveAttribute('data-stream', 'open')
  await expect(page.locator('.listTitle')).toContainText('Edited on desktop')
})

test('an already visible reminder accepts a newer star revision without refreshing the schedule', async ({
  page,
  planner,
}) => {
  const alerts = await prepare(page, planner)
  await page.clock.fastForward(303000)
  const report = alerts.filter({ hasText: 'Write report' })
  await expect(report).toHaveCount(1)
  const schedules: string[] = []
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/alarms') schedules.push(r.url())
  })
  const task = (await planner.state()).items.find((i) => i.title === 'Write report')!
  await planner.op('set_starred', { id: task.id, expected_revision: task.revision, starred: true })
  await expect(page.locator('.listTitle .star')).toBeVisible()
  expect(schedules).toEqual([])
  const ack = page.waitForResponse('**/api/ops/snooze_reminder')
  await report.getByText('Snooze 10 min').click()
  expect((await ack).ok()).toBe(true)
  await expect(report).toHaveCount(0)
})

test('a failed schedule refresh keeps visible cards, blocks stale writes and offers Retry', async ({
  page,
  planner,
}) => {
  const cards = await prepare(page, planner)
  await page.clock.fastForward(303000)
  const report = cards.filter({ hasText: 'Write report' })
  await expect(report).toBeVisible()
  const current = await (await page.request.get(planner.origin + '/api/alarms')).json()
  const trigger = current.alarms.find((a: { title: string }) => a.title === 'Write report')
  await page.route('**/api/alarms?*', (r) => r.abort())
  const writes: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/dismiss_reminder')) writes.push(r.url())
  })
  await planner.op('snooze_reminder', {
    id: trigger.id,
    expected_revision: trigger.revision,
    until: trigger.at + 3600000,
  })
  await expect(page.locator('.plannerFault')).toContainText('Could not refresh reminders')
  await expect(report).toBeVisible()
  const failed = page.waitForEvent('requestfailed', (r) => r.url().includes('/api/alarms'))
  await report.getByRole('button', { name: 'Dismiss' }).click()
  await failed
  expect(writes).toHaveLength(0)
  await page.unroute('**/api/alarms?*')
  const refreshed = schedule(page)
  await page.getByRole('button', { name: 'Retry' }).click()
  expect((await refreshed).request().postDataJSON().active).toContain(trigger.id)
  await expect(report).toHaveCount(0)
  await expect(page.locator('.plannerFault')).toHaveCount(0)
})

test('reloading after notifications resume does not replay a lead from the pause window', async ({
  page,
  planner,
}) => {
  const cards = await prepare(page, planner)
  await page.getByRole('button', { name: 'Reminders', exact: true }).click()
  const paused = schedule(page)
  await page.getByRole('button', { name: 'Pause all', exact: true }).click()
  expect((await (await paused).json()).enabled).toBe(false)
  await page.clock.fastForward(17000)
  const enabled = schedule(page)
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  expect((await (await enabled).json()).enabled).toBe(true)
  await reload(page)
  await expect(page.locator('.withBell i')).toBeAttached()
  await page.clock.fastForward(1000)
  await expect(cards).toHaveCount(0)
  await page.clock.fastForward(285000)
  await expect(cards).toHaveCount(2)
})
