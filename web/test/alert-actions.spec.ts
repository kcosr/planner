import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { test, expect, remindNow, type Planner } from './fixture'

// The service keeps its real clock. Tomorrow is always in its 30-day window,
// and the browser clock moves to just before the reminder.
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
const at = (n: number, time: string) => Date.parse(day(n) + 'T' + time + ':00Z')
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true })
const options = (page: Page) => page.getByRole('dialog', { name: 'Reminder', exact: true })
const cards = (page: Page) => page.locator('.plannerAlerts article')
const toast = (page: Page) => page.locator('.toast').last()

async function task(planner: Planner, args: Record<string, unknown>) {
  const state = await planner.state()
  const id = randomUUID()
  await planner.op('create_task', { id, list_id: state.lists[0].id, ...args })
  return { id, read: async () => (await planner.state()).items.find((i) => i.id === id)! }
}
async function remindAtStart(planner: Planner, id: string, minutes = [0]) {
  const plan = (await planner.state()).items.find((i) => i.id === id)!.plans[0]
  await planner.op('set_reminder', {
    id: plan.id,
    expected_revision: plan.revision,
    source: 'plan',
    minutes_before: minutes,
    ...(plan.repeat && { occurrence: plan.day, scope: 'all' }),
  })
}
const schedule = (page: Page) => page.waitForResponse((r) => new URL(r.url()).pathname === '/api/alarms' && r.ok())
/** Open Planner just before a reminder and let it arrive. */
async function deliver(page: Page, when: number) {
  await page.clock.install({ time: new Date(when - 60000) })
  await page.clock.pauseAt(new Date(when - 2000))
  const loaded = schedule(page)
  await page.reload()
  await loaded
  await expect(page.locator('main').first()).toBeVisible()
  await page.clock.fastForward(3000)
  await expect(cards(page)).toHaveCount(1)
}
async function overrides(page: Page, planner: Planner) {
  const { alarms } = await (await page.request.get(planner.origin + '/api/alarms')).json()
  return alarms as { id: string; at: number; day: string; kind: string }[]
}

test('Finish on a card ends one occurrence and keeps the series and its deadline', async ({ page, planner }) => {
  const work = await task(planner, {
    title: 'Practice',
    due: day(20),
    session: { day: day(1), start: '09:00', minutes: 30, repeat: 'daily', until: day(4) },
  })
  await remindAtStart(planner, work.id)
  await deliver(page, at(1, '09:00'))
  await cards(page).getByRole('button', { name: 'Finish session' }).click()
  await expect(toast(page)).toContainText('Session finished')
  await expect(cards(page)).toHaveCount(0)
  const saved = await work.read()
  expect(saved).toMatchObject({ done: false, due: day(20) })
  expect(saved.plans.find((p) => p.repeat)).toMatchObject({ skip: [day(1)], finished: false })
  expect(saved.plans.find((p) => !p.repeat)).toMatchObject({ day: day(1), finished: true })
  expect((await overrides(page, planner)).map((a) => a.day)).toEqual([day(2), day(3), day(4)])
})

test('Complete on a monthly deadline advances it once and names the next date', async ({ page, planner }) => {
  const when = await remindNow(page, planner)
  const rent = await task(planner, { title: 'Rent' })
  const { revision } = await planner.op('set_due_date', {
    id: rent.id,
    expected_revision: (await rent.read()).revision,
    due: day(0),
    due_repeat: { every: 'monthly' },
  })
  await planner.op('set_reminder', {
    id: rent.id,
    expected_revision: revision,
    source: 'deadline',
    when_due: 'on_date',
  })
  await deliver(page, when)
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await expect(options(page).getByRole('button', { name: /^Complete task/ })).toContainText('Next due')
  await expect(options(page).getByRole('button', { name: /^Finish session/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await cards(page).getByRole('button', { name: 'Complete', exact: true }).click()
  await expect(toast(page)).toContainText('Completed · Next due')
  await expect(cards(page)).toHaveCount(0)
  const saved = await rent.read()
  expect(saved.done).toBeFalsy()
  expect(saved.completions).toMatchObject([{ due: day(0), completed_on: day(0), next_due: saved.due }])
  expect(saved.due!.slice(0, 7) > day(0).slice(0, 7)).toBe(true)
})

test('an appointment offers every quick time but no completion', async ({ page, planner }) => {
  const { lists } = await planner.state()
  const event = randomUUID()
  await planner.op('create_event', {
    id: event,
    list_id: lists[0].id,
    title: 'Studio visit',
    day: day(1),
    start: '14:00',
    minutes: 60,
  })
  await remindAtStart(planner, event, [15])
  await deliver(page, at(1, '13:45'))
  await expect(cards(page).getByRole('button')).toHaveText([/^Studio visit/, '', 'Snooze 10 min', 'More…'])
  await cards(page).getByRole('button', { name: 'More…' }).click()
  const choices = options(page).locator('.dayOptions button span')
  await expect(choices).toHaveText([
    '10 minutes',
    'When it starts',
    '30 minutes',
    '1 hour',
    'Later today',
    'Tomorrow morning',
  ])
  await expect(options(page).getByRole('button', { name: /^(Complete|Finish)/ })).toHaveCount(0)
  await options(page)
    .getByRole('button', { name: /^When it starts/ })
    .click()
  await expect(toast(page)).toContainText('Snoozed until 2 PM')
  await expect(cards(page)).toHaveCount(0)
  expect((await overrides(page, planner))[0].at).toBe(at(1, '14:00'))
  // The snooze moves the alert and nothing else.
  const saved = (await planner.state()).items.find((i) => i.id === event)!
  expect(saved.plans[0]).toMatchObject({ day: day(1), start: 840, minutes: 60 })
  await page.clock.fastForward(14 * 60000)
  await expect(cards(page)).toHaveCount(0)
  await page.clock.fastForward(61000)
  await expect(cards(page)).toHaveCount(1)
})

test('a picked date and time uses the calendar zone and explains a skipped hour', async ({ page, planner }) => {
  const { settings } = await planner.state()
  await page.request.post(planner.origin + '/api/preference', {
    headers: { 'X-Planner': '1' },
    data: { operation_id: randomUUID(), key: 'zone', previous: settings.zone, value: 'America/New_York' },
  })
  const work = await task(planner, {
    title: 'File taxes',
    due: day(1),
    session: { day: day(1), start: '10:00', minutes: 30 },
  })
  await remindAtStart(planner, work.id)
  const when = (await overrides(page, planner))[0].at
  await deliver(page, when)
  await cards(page).getByRole('button', { name: 'More…' }).click()
  const form = options(page).locator('form')
  await expect(form.getByRole('status')).toHaveText('Times are in America/New_York.')
  await form.getByLabel('Date').fill(day(1))
  await form.getByLabel('Time').fill('09:59')
  await expect(form.getByRole('status')).toContainText('Choose a time after 10 AM')
  await expect(form.getByRole('button', { name: 'Snooze' })).toBeDisabled()
  // The second Sunday of the next March in New York.
  const year = Number(day(3).slice(0, 4)) + (day(3).slice(5) > '03-07' ? 1 : 0)
  const first = new Date(Date.UTC(year, 2, 1)).getUTCDay()
  const change = `${year}-03-${String(8 + ((7 - first) % 7)).padStart(2, '0')}`
  await form.getByLabel('Date').fill(change)
  await form.getByLabel('Time').fill('02:30')
  await expect(form.getByRole('status')).toContainText('Clocks skip 2:30 AM that day.')
  await expect(form.getByRole('status')).toContainText('3:30 AM')
  const request = page.waitForRequest('**/api/ops/snooze_reminder')
  await form.getByRole('button', { name: 'Snooze' }).click()
  expect((await request).postDataJSON().until).toBe(Date.parse(change + 'T07:30:00Z'))
  await expect(toast(page)).toContainText('Snoozed until')
  expect((await work.read()).due).toBe(day(1))
})

test('Reschedule moves only the occurrence that rang', async ({ page, planner }) => {
  const work = await task(planner, {
    title: 'Practice',
    due: day(20),
    session: { day: day(1), start: '09:00', minutes: 30, repeat: 'weekly', until: day(15) },
  })
  await remindAtStart(planner, work.id)
  await deliver(page, at(1, '09:00'))
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await options(page)
    .getByRole('button', { name: /^Reschedule/ })
    .click()
  const move = page.getByRole('dialog', { name: 'Reschedule', exact: true })
  await move.getByRole('button', { name: /^Tomorrow at 9 AM/ }).click()
  await expect(toast(page)).toContainText('Moved to')
  await expect(cards(page)).toHaveCount(0)
  const saved = await work.read()
  expect(saved.due).toBe(day(20))
  expect(saved.plans.map((p) => [p.day, p.start, p.repeat ?? null]).sort()).toEqual(
    [
      [day(1), 540, 'weekly'],
      [day(2), 540, null],
    ].sort(),
  )
})

test('a card never finishes a session that moved after it appeared', async ({ page, planner }) => {
  // The Day list clock stays at 9 AM when its session moves.
  const work = await task(planner, { title: 'Draft agenda' })
  const entry = await planner.op('add_to_day_list', { task_id: work.id, day: day(1) })
  const alert = await planner.op('set_reminder', {
    id: entry.id,
    expected_revision: entry.revision,
    source: 'plan',
    clock: '09:00',
  })
  const session = await planner.op('schedule_day_entry', {
    id: alert.id,
    expected_revision: alert.revision,
    start: '10:00',
    minutes: 30,
  })
  const off = await planner.op('set_reminder', {
    id: session.id,
    expected_revision: session.revision,
    source: 'plan',
    off: true,
  })
  await deliver(page, at(1, '09:00'))
  await page.route('**/api/alarms?*', (r) => r.abort())
  await planner.op('reschedule_session', {
    id: session.id,
    expected_revision: off.revision,
    day: day(1),
    start: '11:00',
  })
  await expect(page.locator('.plannerFault')).toContainText('Could not refresh reminders')
  await page.unroute('**/api/alarms?*')
  await cards(page).getByRole('button', { name: 'Finish session' }).click()
  await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
  expect((await work.read()).plans[0].finished).toBeFalsy()
  // The refreshed card describes the new time, so its button works.
  await expect(cards(page)).toContainText('at 11:00')
  await cards(page).getByRole('button', { name: 'Finish session' }).click()
  await expect.poll(async () => (await work.read()).plans[0].finished).toBe(true)
})

test('open choices close down when another device handles the reminder', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
  await remindAtStart(planner, work.id)
  await deliver(page, at(1, '09:00'))
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await expect(options(page).getByRole('button', { name: /^10 minutes/ })).toBeEnabled()
  const [alert] = await overrides(page, planner)
  await planner.op('dismiss_reminder', { id: alert.id, expected_revision: (await work.read()).revision })
  await expect(options(page).getByRole('alert')).toContainText('This reminder changed')
  await expect(options(page).getByRole('button', { name: /^10 minutes/ })).toHaveCount(0)
  await options(page).getByRole('button', { name: 'Open' }).click()
  await expect(page.getByRole('dialog').getByLabel('Title', { exact: true })).toHaveValue('Call')
})

test('Android can open the choices for one alert from a link or a running page', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
  await remindAtStart(planner, work.id)
  const [alert] = await overrides(page, planner)
  const query = new URLSearchParams({ alert: alert.id, at: String(alert.at), view: 'snooze' })
  await page.goto(planner.origin + '/?' + query)
  await expect(options(page).getByLabel('Date')).toBeFocused()
  expect(new URL(page.url()).search).toBe('')
  const send = (detail: object) =>
    page.evaluate((detail) => window.dispatchEvent(new CustomEvent('planner:alert', { detail })), detail)
  await send({ id: alert.id, at: alert.at, view: 'reschedule' })
  await expect(options(page)).toBeVisible()
  await expect(toast(page)).toContainText('Finish the current edit')
  await page.keyboard.press('Escape')
  await send({ id: alert.id, at: alert.at, view: 'reschedule' })
  await expect(page.getByRole('dialog', { name: 'Reschedule', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await send({ id: alert.id, at: alert.at - 60000 })
  await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('upcoming reminders can be moved later from the schedule on a phone screen', async ({ page, planner }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  const work = await task(planner, {
    title: 'Prepare the quarterly planning review for everyone',
    due: day(3),
    session: { day: day(1), start: '09:00', minutes: 45, repeat: 'daily', until: day(3) },
  })
  await remindAtStart(planner, work.id, [15])
  await deliver(page, at(1, '08:45'))
  const fits = (selector: string) =>
    page
      .locator(selector)
      .evaluate((e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth)
  expect(await fits('.plannerAlerts')).toBe(true)
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/card-phone.png' })
  await cards(page).getByRole('button', { name: 'Dismiss' }).click()
  await expect(cards(page)).toHaveCount(0)
  await button(page, 'Reminders').click()
  const row = page.locator('.scheduledReminder').first()
  await expect(row).toBeVisible()
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/panel-phone.png' })
  await row.getByRole('button', { name: 'Snooze or change' }).click()
  await expect(options(page)).toContainText('Reminds Tomorrow, 8:45 AM')
  expect(await fits('dialog[open]')).toBe(true)
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/options-phone.png' })
  await options(page).getByLabel('Date').fill(day(2))
  await options(page).getByLabel('Time').fill('12:15')
  await options(page).getByRole('button', { name: 'Snooze', exact: true }).click()
  await expect(toast(page)).toContainText('Snoozed until Tomorrow, 12:15 PM')
  expect((await overrides(page, planner)).map((a) => a.at)).toContain(at(2, '12:15'))
})
