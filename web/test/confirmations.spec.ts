import type { Page } from '@playwright/test'
import { test, expect, type Planner } from './fixture'
import { iso } from '../src/calendar'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
const dayCheck = (page: Page) => page.getByRole('checkbox', { name: 'Confirm removing tasks from Day lists' })
const sessionCheck = (page: Page) => page.getByRole('checkbox', { name: 'Confirm unscheduling work sessions' })
const openSettings = async (page: Page) => {
  if (!(await button(page, 'Settings').isVisible())) await button(page, 'Toggle sidebar').click()
  await button(page, 'Settings').click()
  await expect(dialog(page, 'Settings')).toBeVisible()
}
const onDay = (page: Page) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day', exact: true }).click()
const dayRemove = (page: Page) => button(page, 'Remove from Today · Send notes')
const timeRemove = (page: Page) => page.getByRole('button', { name: /^Unschedule Today .*Send notes/ })
async function plans(planner: Planner, repeating = false) {
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Send notes' })
  const day = iso(Math.floor(Date.now() / 86400000))
  const entry = await planner.op('add_to_day_list', { day, task_id })
  await planner.op('set_reminder', {
    id: entry.id,
    expected_revision: entry.revision,
    source: 'plan',
    clock: '08:15',
  })
  const session = await planner.op('schedule_session', {
    day,
    task_id,
    start: '10:00',
    minutes: 30,
    repeat: repeating ? 'weekly' : undefined,
  })
  await planner.op('set_reminder', {
    id: session.id,
    expected_revision: session.revision,
    ...(repeating ? { occurrence: day, scope: 'all' } : {}),
    source: 'plan',
    minutes_before: [15],
  })
  return task_id
}

test('confirmation defaults follow touch input, and overrides, resets and undo stay on one pairing', async ({
  page,
  browser,
  planner,
}, info) => {
  await plans(planner)
  await openSettings(page)
  await expect(dayCheck(page)).not.toBeChecked()
  await expect(sessionCheck(page)).not.toBeChecked()
  await dayCheck(page).check()
  await expect.poll(async () => (await planner.state()).settings.confirmDayRemoval).toBe(true)
  await page.keyboard.press('Escape')
  const phone = await browser.newPage({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 320, height: 640 },
    colorScheme: 'dark',
  })
  try {
    await planner.pair(phone)
    await openSettings(phone)
    await expect(dayCheck(phone)).toBeChecked()
    await expect(sessionCheck(phone)).toBeChecked()
    const section = phone.getByRole('region', { name: 'Confirmations' })
    await section.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await phone.screenshot({ path: info.outputPath('confirmation-settings.png'), animations: 'disabled' })
    await dayCheck(phone).uncheck()
    const phoneSettings = async () =>
      (await (await phone.request.get(planner.origin + '/api/state')).json()).settings
    await expect.poll(phoneSettings).toMatchObject({ confirmDayRemoval: false })
    await button(phone, 'Reset confirmations').tap()
    await expect(dayCheck(phone)).toBeChecked()
    await button(phone, 'Undo reset').tap()
    await expect(dayCheck(phone)).not.toBeChecked()
    await expect.poll(phoneSettings).toMatchObject({ confirmDayRemoval: false, confirmUnschedule: true })
    await phone.setViewportSize({ width: 844, height: 390 })
    await phone.reload()
    await timeRemove(phone).tap()
    await expect(dialog(phone, 'Unschedule session?')).toBeVisible()
    await button(phone, 'Cancel').tap()
    await page.reload()
    await dayRemove(page).click()
    await expect(dialog(page, 'Remove from Day list?')).toBeVisible()
    await button(page, 'Cancel').click()
    await dayRemove(phone).tap()
    await expect(dayRemove(phone)).toHaveCount(0)
    await expect(page.locator('.dayBadge')).toHaveCount(0)
    await timeRemove(page).click()
    await expect.poll(async () => (await planner.state()).items[0].plans).toHaveLength(0)
  } finally {
    await phone.close()
  }
})

test.describe('Touch removal', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 384, height: 730 } })
  test('Lists chips and both Day actions protect only the chosen placement', async ({ page, planner }, info) => {
    await page.emulateMedia({ colorScheme: 'dark' })
    const id = await plans(planner)
    const original = (await planner.state()).items[0]
    await dayRemove(page).tap()
    const removal = dialog(page, 'Remove from Day list?')
    await expect(removal).toContainText('Send notes')
    await expect(removal.locator('p')).toHaveText('The task stays in Inbox. Its other plans won’t change.')
    await expect(removal).toContainText('8:15 AM')
    await page.screenshot({ path: info.outputPath('day-removal.png'), animations: 'disabled' })
    await button(page, 'Cancel').tap()
    await timeRemove(page).tap()
    const timed = dialog(page, 'Unschedule session?')
    await expect(timed).toContainText('10 – 10:30 AM')
    await expect(timed).toContainText('Session reminders')
    expect(await page.evaluate(() => window.plannerBack?.())).toBe(true)
    await expect(timed).toHaveCount(0)
    expect((await planner.state()).items[0]).toEqual(original)
    await onDay(page)
    await button(page, 'Unschedule').tap()
    await expect(timed).toContainText('Send notes')
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 320, height: 640 })
    await page.screenshot({ path: info.outputPath('unschedule.png'), animations: 'disabled' })
    await timed.getByRole('button', { name: 'Unschedule', exact: true }).tap()
    await expect(page.getByTitle('Day list reminder')).toHaveText('8:15 AM')
    await dayRemove(page).tap()
    await expect(removal.locator('p')).toHaveText('The task stays in Inbox.')
    await button(page, 'Remove').tap()
    await expect
      .poll(async () => (await planner.state()).items[0])
      .toMatchObject({ id, list: original.list, plans: [] })
    await button(page, 'Undo last change').tap()
    await expect(page.getByTitle('Day list reminder')).toHaveText('8:15 AM')
  })

  test('a session moved on another client while the prompt is open survives confirmation', async ({
    page,
    planner,
  }) => {
    await plans(planner)
    const slot = (await planner.state()).items[0].plans.find((p) => p.start !== null)!
    await timeRemove(page).tap()
    const prompt = dialog(page, 'Unschedule session?')
    await expect(prompt).toContainText('10 – 10:30 AM')
    await planner.op('reschedule_session', {
      id: slot.id,
      expected_revision: slot.revision,
      day: slot.day,
      start: '13:30',
    })
    await expect(page.locator('.timedBadge')).toContainText('1:30 PM')
    await prompt.getByRole('button', { name: 'Unschedule', exact: true }).tap()
    await expect(page.locator('.plannerFault')).toContainText('changed')
    const saved = (await planner.state()).items[0].plans
    expect(saved).toHaveLength(2)
    expect(saved.find((p) => p.id === slot.id)).toMatchObject({ start: 810, alert: '15' })
  })

  test('repeats ask for scope once, menu removals stay direct, and task deletion always asks', async ({
    page,
    planner,
  }) => {
    await plans(planner, true)
    await timeRemove(page).tap()
    await expect(dialog(page, 'Remove repeating time')).toBeVisible()
    await button(page, 'This occurrence').tap()
    await expect
      .poll(async () => (await planner.state()).items[0].plans.find((p) => p.repeat)?.skip)
      .toHaveLength(1)
    await button(page, 'Actions for Send notes').tap()
    await page.getByRole('menuitem', { name: /Planned work/ }).tap()
    await button(page, 'Remove from Today').tap()
    await expect.poll(async () => (await planner.state()).items[0].plans).toHaveLength(1)
    await openSettings(page)
    await dayCheck(page).uncheck()
    await sessionCheck(page).uncheck()
    await expect
      .poll(async () => (await planner.state()).settings)
      .toMatchObject({ confirmDayRemoval: false, confirmUnschedule: false })
    await page.keyboard.press('Escape')
    await button(page, 'Actions for Send notes').tap()
    await page.getByRole('menuitem', { name: 'Delete task' }).tap()
    await expect(dialog(page, 'Delete task?')).toBeVisible()
    await button(page, 'Cancel').tap()
    expect((await planner.state()).items).toHaveLength(1)
  })
})
