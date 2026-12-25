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

/** A session at 10 AM. Its Day list clock stays at 9 AM when the session moves. */
async function fixedClock(planner: Planner) {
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
  await planner.op('set_reminder', {
    id: session.id,
    expected_revision: session.revision,
    source: 'plan',
    off: true,
  })
  return {
    ...work,
    move: async (start: string) => {
      const { id, revision } = (await work.read()).plans[0]
      await planner.op('reschedule_session', { id, expected_revision: revision, day: day(1), start })
    },
  }
}
/** Hold the next save between its checks in this tab and the server. */
async function holdSave(page: Page) {
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/batch', async (route) => {
    await gate
    await route.continue()
  })
  return release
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

test('scheduling from a reminder leaves an estimate draft and its original list in place', async ({
  page,
  planner,
}) => {
  const work = await task(planner, { title: 'File report', due: day(2) })
  await planner.op('set_reminder', {
    id: work.id,
    expected_revision: (await work.read()).revision,
    source: 'deadline',
    when_due: 'day_before',
  })
  const when = (await overrides(page, planner))[0].at
  await page.clock.install({ time: new Date(when - 60000) })
  await page.clock.pauseAt(new Date(when - 2000))
  const loaded = schedule(page)
  await page.reload()
  await loaded
  await button(page, 'Edit estimates').click()
  const field = page.getByRole('textbox', { name: 'File report, minutes' })
  await field.fill('45')
  await page.clock.fastForward(3000)
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await options(page)
    .getByRole('button', { name: /^Plan time for this/ })
    .click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Schedule…/ })
    .click()
  await button(page, 'Add to Calendar').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.schedule')).toHaveCount(0)
  await expect(field).toHaveValue('45')
  await cards(page).getByRole('button', { name: 'Dismiss', exact: true }).click()
  await expect(cards(page)).toHaveCount(0)
  await button(page, 'Save').click()
  await expect(page.locator('.listTask')).toHaveCount(1)
  await expect(field).toHaveCount(0)
  expect(await work.read()).toMatchObject({ estimate_minutes: 45, plans: [{ day: day(1) }] })
})

test('a repeating Day reminder completes only that date and leaves the task open', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Replace cat water' })
  const entry = await planner.op('add_to_day_list', {
    task_id: work.id,
    day: day(1),
    repeat: 'daily',
    until: day(3),
  })
  await planner.op('set_reminder', {
    id: entry.id,
    expected_revision: entry.revision,
    source: 'plan',
    clock: '08:00',
    occurrence: day(1),
    scope: 'all',
  })
  await deliver(page, at(1, '08:00'))
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await expect(options(page).getByRole('button', { name: /^Complete task/ })).toHaveCount(0)
  await expect(options(page).getByRole('button', { name: /^Complete Day entry/ })).toContainText('Task stays open')
  await page.keyboard.press('Escape')
  await cards(page).getByRole('button', { name: 'Complete', exact: true }).click()
  await expect(cards(page)).toHaveCount(0)
  const saved = await work.read()
  expect(saved.done).toBe(false)
  expect(saved.plans.find((p) => p.repeat)).toMatchObject({ skip: [day(1)], finished: false })
  expect(saved.plans.find((p) => !p.repeat)).toMatchObject({ day: day(1), finished: true, routine: true })
  expect((await overrides(page, planner)).map((a) => a.day)).toEqual([day(2), day(3)])
})

test('a routine reminder can change its clock without offering a move onto the same Day list', async ({
  page,
  planner,
}) => {
  const work = await task(planner, { title: 'Morning routine' })
  const entry = await planner.op('add_to_day_list', { task_id: work.id, day: day(1), repeat: 'weekly' })
  await planner.op('set_reminder', {
    id: entry.id,
    expected_revision: entry.revision,
    source: 'plan',
    clock: '08:00',
    occurrence: day(1),
    scope: 'all',
  })
  await deliver(page, at(1, '08:00'))
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await options(page)
    .getByRole('button', { name: /^Reschedule/ })
    .click()
  const move = page.getByRole('dialog', { name: 'Reschedule', exact: true })
  await expect(move.getByRole('button', { name: /^Today/ })).toBeDisabled()
  await expect(move.getByRole('button', { name: /^Tomorrow/ })).toBeEnabled()
  await move.getByLabel('Pick a date').fill(day(1))
  await expect(move.getByRole('button', { name: 'Already planned', exact: true })).toBeDisabled()
  expect((await work.read()).plans).toHaveLength(1)
  await move.getByRole('button', { name: /^Remind me today/ }).click()
  await expect(move).toHaveCount(0)
  const saved = await work.read()
  expect(saved.plans.find((p) => p.repeat)).toMatchObject({ skip: [day(1)], alert: '08:00' })
  expect(saved.plans.find((p) => p.routine)).toMatchObject({ day: day(1), alert: '10:00' })
})

test('Planner midnight retires routine cards and their actions but keeps an explicit snooze', async ({
  page,
  planner,
}) => {
  const { settings } = await planner.state()
  await page.request.post(planner.origin + '/api/preference', {
    headers: { 'X-Planner': '1' },
    data: { operation_id: randomUUID(), key: 'zone', previous: settings.zone, value: 'Asia/Tokyo' },
  })
  async function add(title: string, clock: string, routine = true) {
    const work = await task(planner, { title })
    const entry = await planner.op('add_to_day_list', {
      task_id: work.id,
      day: day(1),
      ...(routine && { repeat: 'daily', until: day(3) }),
    })
    await planner.op('set_reminder', {
      id: entry.id,
      expected_revision: entry.revision,
      source: 'plan',
      clock,
      ...(routine && { occurrence: day(1), scope: 'all' }),
    })
    return work
  }
  const snoozed = await add('Snoozed', '23:53')
  await add('One time', '23:54', false)
  const water = await add('Cat water', '23:55')
  await add('Delayed timer', '23:58')
  // Midnight in Tokyo is 15:00 UTC. Keep the loaded schedule across that boundary.
  const alert = (await overrides(page, planner)).find((a) => a.at === at(1, '14:55'))!
  await deliver(page, at(1, '14:53'))
  await cards(page).getByRole('button', { name: 'Snooze 10 min' }).click()
  await expect(cards(page)).toHaveCount(0)
  await page.clock.fastForward(2 * 60000)
  await expect(cards(page)).toHaveCount(2)
  const card = (title: string) => cards(page).filter({ hasText: title })
  await card('Cat water').getByRole('button', { name: 'More…' }).click()
  await expect(options(page).getByRole('button', { name: /^Complete Day entry/ })).toBeVisible()
  // The timer for 23:58 wakes after midnight, inside the normal delivery grace period.
  await page.clock.fastForward(6 * 60000)
  await expect(options(page).getByRole('alert')).toContainText('This reminder changed')
  await expect(options(page).getByRole('button', { name: /^Complete Day entry/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(cards(page)).toHaveCount(1)
  await expect(card('One time')).toBeVisible()
  await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('planner:alert', { detail })), alert)
  await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
  await expect(options(page)).toHaveCount(0)
  expect((await water.read()).plans).toMatchObject([{ finished: false, skip: [] }])
  await page.clock.fastForward(2 * 60000)
  await card('Snoozed').getByRole('button', { name: 'Complete', exact: true }).click()
  await expect(card('Snoozed')).toHaveCount(0)
  expect((await snoozed.read()).plans.find((p) => p.routine)).toMatchObject({ day: day(1), finished: true })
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

test('an appointment card can open over estimates without offering a view switch', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Pack' })
  const id = randomUUID()
  await planner.op('create_event', {
    id,
    list_id: (await work.read()).list,
    title: 'Studio visit',
    day: day(1),
    start: '14:00',
  })
  await remindAtStart(planner, id)
  await deliver(page, at(1, '14:00'))
  await button(page, 'Edit estimates').press('Enter')
  const field = page.getByRole('textbox', { name: 'Pack, minutes' })
  await field.fill('15')
  await cards(page)
    .getByRole('button', { name: /^Studio visit/ })
    .click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await expect(button(page, 'Actions for Studio visit')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(field).toHaveValue('15')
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
  await expect(form.getByLabel('Date')).toHaveValue(day(1))
  await expect(form.getByLabel('Time')).toHaveValue('11:00')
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

for (const choice of ['Finish session', 'Complete task'] as const)
  for (const handled of ['dismissed', 'snoozed'] as const)
    test(`a delayed ${choice} changes nothing once another device ${handled} the reminder`, async ({
      page,
      planner,
    }) => {
      const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
      await remindAtStart(planner, work.id)
      await deliver(page, at(1, '09:00'))
      const [alert] = await overrides(page, planner)
      const release = await holdSave(page)
      const request = page.waitForRequest('**/api/batch')
      if (choice === 'Complete task') {
        await cards(page).getByRole('button', { name: 'More…' }).click()
        await options(page)
          .getByRole('button', { name: /^Complete task/ })
          .click()
      } else await cards(page).getByRole('button', { name: choice }).click()
      expect((await request).postDataJSON().alert).toEqual({ id: alert.id, at: alert.at })
      // This leaves the revisions of the task and its session alone.
      const before = await work.read()
      const args = { id: alert.id, expected_revision: before.revision }
      if (handled === 'dismissed') await planner.op('dismiss_reminder', args)
      else await planner.op('snooze_reminder', { ...args, until: at(1, '15:00') })
      release()
      await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
      await expect(page.locator('.plannerFault').getByRole('button', { name: 'Retry' })).toHaveCount(0)
      expect(await work.read()).toEqual(before)
      await expect(cards(page)).toHaveCount(0)
    })

test('a delayed Finish still saves once when nothing else handled the reminder', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
  await remindAtStart(planner, work.id)
  await deliver(page, at(1, '09:00'))
  // The first response is lost after the server saved it.
  let sent = 0
  await page.route('**/api/batch', async (route) => {
    if (sent++) return route.continue()
    await route.fetch()
    await route.abort()
  })
  await cards(page).getByRole('button', { name: 'Finish session' }).click()
  await expect(toast(page)).toContainText('Session finished')
  await expect(cards(page)).toHaveCount(0)
  expect(sent).toBe(2)
  expect((await work.read()).plans[0].finished).toBe(true)
})

test('open choices follow a session that moves under its reminder', async ({ page, planner }) => {
  const work = await fixedClock(planner)
  await deliver(page, at(1, '09:00'))
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await expect(options(page)).toContainText('10 – 10:30 AM')
  await work.move('11:00')
  await expect(options(page)).toContainText('11 – 11:30 AM')
  await options(page)
    .getByRole('button', { name: /^Finish session/ })
    .click()
  await expect(toast(page)).toContainText('Session finished')
  expect((await work.read()).plans[0].finished).toBe(true)
})

test('open choices keep their times and offers current', async ({ page, planner }) => {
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
  await cards(page).getByRole('button', { name: 'More…' }).click()
  const choice = (name: string) => options(page).getByRole('button', { name: new RegExp('^' + name) })
  await expect(choice('10 minutes')).toContainText('1:55 PM')
  await choice('30 minutes').focus()
  await page.clock.runFor(7 * 60000)
  await expect(choice('10 minutes')).toContainText('2:02 PM')
  await expect(choice('30 minutes')).toBeFocused()
  await expect(choice('When it starts')).toBeVisible()
  await page.clock.runFor(8 * 60000)
  await expect(choice('10 minutes')).toContainText('2:10 PM')
  await expect(choice('When it starts')).toHaveCount(0)
  await expect(choice('30 minutes')).toBeFocused()
})

test('a card never finishes a session that moved after it appeared', async ({ page, planner }) => {
  const work = await fixedClock(planner)
  await deliver(page, at(1, '09:00'))
  await page.route('**/api/alarms?*', (r) => r.abort())
  await work.move('11:00')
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

/** Whether the browser's own date and time text fits beside its picker icons. */
async function readable(page: Page) {
  const session = await page.context().newCDPSession(page)
  await session.send('DOM.enable')
  const { nodes } = await session.send('DOM.getFlattenedDocument', { depth: -1, pierce: true })
  const widths = (part: string) =>
    Promise.all(
      nodes
        .filter((n) => n.attributes?.includes(part))
        .map(async ({ nodeId }) => (await session.send('DOM.getBoxModel', { nodeId })).model.width),
    )
  const space = await widths('-webkit-datetime-edit')
  const text = await widths('-webkit-datetime-edit-fields-wrapper')
  await session.detach()
  expect(text).toHaveLength(2)
  return text.every((width, k) => width <= space[k])
}

for (const width of [320, 360])
  test(`upcoming reminders can be moved later from the schedule on a ${width}px phone`, async ({
    page,
    planner,
  }) => {
    await page.setViewportSize({ width, height: 740 })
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
    const lefts = await cards(page)
      .locator('.actions button')
      .evaluateAll((all) => all.map((e) => ({ x: e.getBoundingClientRect().x, y: e.getBoundingClientRect().y })))
    // A button that wraps starts at the left again.
    for (const [k, { x, y }] of lefts.entries()) if (k && y > lefts[k - 1].y) expect(x).toBe(lefts[0].x)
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
    const snooze = options(page).getByRole('button', { name: 'Snooze', exact: true })
    await expect(options(page).getByLabel('Date')).toHaveValue(day(2))
    await expect(options(page).getByLabel('Time')).toHaveValue('10:00')
    await expect(options(page).getByRole('status')).not.toContainText('Choose a time after')
    await expect(snooze).toBeEnabled()
    expect(await readable(page)).toBe(true)
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/options-phone.png' })
    await options(page).getByLabel('Date').fill(day(2))
    await options(page).getByLabel('Time').fill('12:15')
    expect(await readable(page)).toBe(true)
    await snooze.click()
    await expect(toast(page)).toContainText('Snoozed until Tomorrow, 12:15 PM')
    expect((await overrides(page, planner)).map((a) => a.at)).toContain(at(2, '12:15'))
  })

test('a late reminder suggests a time after midnight and changes nothing until it is sent', async ({
  page,
  planner,
}) => {
  const work = await task(planner, { title: 'Lock up', session: { day: day(2), start: '23:45', minutes: 15 } })
  await remindAtStart(planner, work.id, [15])
  const before = await work.read()
  let sent = 0
  page.on('request', (r) => (sent += Number(r.url().endsWith('/api/ops/snooze_reminder'))))
  const choose = async () => {
    await button(page, 'Reminders').click()
    await page.locator('.scheduledReminder').getByRole('button', { name: 'Snooze or change' }).click()
  }
  const [date, time] = ['Date', 'Time'].map((name) => options(page).getByLabel(name))
  const snooze = options(page).getByRole('button', { name: 'Snooze', exact: true })
  await choose()
  await expect(date).toHaveValue(day(3))
  await expect(time).toHaveValue('00:30')
  await expect(snooze).toBeEnabled()

  // An edited time stays while the plan changes on another device.
  await time.fill('06:15')
  await planner.op('rename_list', {
    id: before.list,
    expected_revision: (await planner.state()).lists[0].revision,
    name: 'Home',
  })
  const { revision } = await work.read()
  await planner.op('update_task', { id: work.id, expected_revision: revision, title: 'Lock the shop' })
  await expect(options(page)).toContainText('Lock the shop')
  await expect(date).toHaveValue(day(3))
  await expect(time).toHaveValue('06:15')
  await page.keyboard.press('Escape')
  await expect(options(page)).toHaveCount(0)
  expect(sent).toBe(0)
  expect((await overrides(page, planner)).map((a) => a.at)).toEqual([at(2, '23:30')])

  await page.reload()
  await choose()
  await expect(time).toHaveValue('00:30')
  await snooze.click()
  await expect(toast(page)).toContainText('Snoozed until')
  expect(sent).toBe(1)
  expect((await overrides(page, planner)).map((a) => a.at)).toEqual([at(3, '00:30')])
  expect((await work.read()).plans).toMatchObject([{ day: day(2), start: before.plans[0].start }])
})

test('a reminder shortcut preserves a snooze made while Reschedule is open', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
  await remindAtStart(planner, work.id)
  await deliver(page, at(1, '09:00'))
  const [alert] = await overrides(page, planner)
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await options(page)
    .getByRole('button', { name: /^Reschedule/ })
    .click()
  const move = page.getByRole('dialog', { name: 'Reschedule', exact: true })
  await expect(move).toBeVisible()
  const before = await work.read()
  const until = at(1, '15:00')
  await planner.op('snooze_reminder', { id: alert.id, expected_revision: before.revision, until })
  await expect(cards(page)).toHaveCount(0)
  const sent = page.waitForRequest('**/api/batch')
  await move.getByRole('button', { name: /^Tomorrow at 9 AM/ }).click()
  expect((await sent).postDataJSON().alert).toEqual({ id: alert.id, at: alert.at })
  await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
  expect(await work.read()).toEqual(before)
  expect((await overrides(page, planner))[0].at).toBe(until)
})

test('an old card cannot finish work under a different title', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Review memo', session: { day: day(1), start: '09:00', minutes: 30 } })
  await remindAtStart(planner, work.id)
  await deliver(page, at(1, '09:00'))
  await page.route('**/api/alarms?*', (r) => r.abort())
  await planner.op('update_task', {
    id: work.id,
    expected_revision: (await work.read()).revision,
    title: 'Send tax return',
  })
  await expect(page.locator('.plannerFault')).toContainText('Could not refresh reminders')
  await expect(cards(page)).toContainText('Review memo')
  await page.unroute('**/api/alarms?*')
  await cards(page).getByRole('button', { name: 'Finish session' }).click()
  await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
  await expect(cards(page)).toContainText('Send tax return')
  expect((await work.read()).plans[0].finished).toBeFalsy()
})

for (const action of ['Dismiss', 'Snooze 10 min', '10 minutes']) {
  test('a pending ' + action + ' prevents another action on the same reminder', async ({ page, planner }) => {
    const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
    await remindAtStart(planner, work.id)
    await deliver(page, at(1, '09:00'))
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const path = '**/api/ops/' + (action === 'Dismiss' ? 'dismiss_reminder' : 'snooze_reminder')
    let sent = 0
    await page.route(path, async (r) => {
      sent++
      await gate
      await r.continue()
    })
    const panel = action === '10 minutes'
    if (panel) await cards(page).getByRole('button', { name: 'More…' }).click()
    const container = panel ? options(page) : cards(page)
    const button = container.getByRole('button', { name: new RegExp('^' + action) })
    try {
      await button.dblclick()
      await expect.poll(() => sent).toBe(1)
      await expect(button).toBeDisabled()
      if (panel) await expect(container.getByRole('button', { name: 'Open', exact: true })).toBeDisabled()
      else await expect(container.locator('button:enabled')).toHaveCount(0)
    } finally {
      release()
    }
    await expect(container).toHaveCount(0)
    expect(sent).toBe(1)
    await expect(page.locator('.plannerFault')).toHaveCount(0)
  })
}

test('a merged lead does not ring again when its representative changes', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
  await remindAtStart(planner, work.id, [10, 0])
  const [lead, start] = await overrides(page, planner)
  await planner.op('snooze_reminder', {
    id: lead.id,
    expected_revision: (await work.read()).revision,
    until: start.at,
  })
  expect(await overrides(page, planner)).toHaveLength(1)
  await deliver(page, start.at)
  const refreshed = schedule(page)
  await cards(page).getByRole('button', { name: 'Dismiss' }).click()
  await refreshed
  expect((await overrides(page, planner))[0].id).toEqual(lead.id)
  await expect(cards(page)).toHaveCount(0)
  await page.clock.fastForward(1000)
  await expect(cards(page)).toHaveCount(0)
})

test('a start outside the available schedule is not offered as a silent snooze', async ({ page, planner }) => {
  const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
  await remindAtStart(planner, work.id, [10, 0])
  const [lead] = await overrides(page, planner)
  await page.route('**/api/alarms?*', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({
      response,
      json: {
        ...body,
        through: lead.at + 300000,
        alarms: body.alarms.filter((a: { at: number }) => a.at <= lead.at),
      },
    })
  })
  await deliver(page, lead.at)
  await cards(page).getByRole('button', { name: 'More…' }).click()
  await expect(options(page).getByRole('button', { name: /^10 minutes/ })).toBeVisible()
  await expect(options(page).getByRole('button', { name: /^When it starts/ })).toHaveCount(0)
})

for (const action of ['Finish session', 'Android Reschedule']) {
  test('a delayed ' + action + ' lookup leaves a new draft open', async ({ page, planner }) => {
    const work = await task(planner, { title: 'Call', session: { day: day(1), start: '09:00', minutes: 30 } })
    await remindAtStart(planner, work.id)
    await deliver(page, at(1, '09:00'))
    const [alarm] = await overrides(page, planner)
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/alarms?*', async (route) => {
      await gate
      await route.continue()
    })
    const lookup = page.waitForRequest('**/api/alarms?*')
    const refreshed = schedule(page)
    const draft = page.getByRole('dialog', { name: 'New item', exact: true }).getByLabel('Title', { exact: true })
    try {
      await task(planner, { title: 'Other work', session: { day: day(2), start: '10:00', minutes: 20 } })
      await lookup
      if (action === 'Finish session') await cards(page).getByRole('button', { name: action }).click()
      else
        await page.evaluate(
          ({ id, at }) =>
            window.dispatchEvent(new CustomEvent('planner:alert', { detail: { id, at, view: 'reschedule' } })),
          alarm,
        )
      // The reminder card can cover the header button. Enter still activates it.
      await button(page, 'New task').press('Enter')
      await draft.fill('Keep these edits')
    } finally {
      release()
    }
    await refreshed
    if (action === 'Finish session') await expect(cards(page).locator('button:disabled')).toHaveCount(0)
    else await expect(toast(page)).toContainText('Finish the current edit')
    await expect(draft).toHaveValue('Keep these edits')
    expect((await work.read()).plans[0].finished).toBeFalsy()
  })
}
