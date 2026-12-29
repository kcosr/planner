import type { Locator, Page } from '@playwright/test'
import { iso } from '../src/calendar'
import { expect, scheduleTask } from './fixture'
import { pickOption } from './picker'
import { test } from './phone'

const day = (offset = 0) => iso(Math.floor(Date.now() / 86400000) + offset)
const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const go = (p: Page, name: string) => button(p.getByRole('navigation', { name: 'Main' }), name).click()
const estimate = (p: Page) => p.getByRole('combobox', { name: 'Estimated effort', exact: true })
const duration = (p: Page) => p.getByRole('combobox', { name: 'Duration', exact: true })
const editor = (p: Page) => p.getByRole('dialog')
async function customEstimate(page: Page, minutes: number) {
  await estimate(page).selectOption('custom')
  await editor(page).getByRole('spinbutton', { name: 'Minutes', exact: true }).fill(String(minutes))
}

async function calendar(page: Page) {
  await go(page, 'Calendar')
  await button(page.getByRole('group', { name: 'Calendar range' }), 'Day').click()
}

test('a task keeps its custom effort through edits and duplication until explicitly cleared', async ({
  page,
  planner,
}) => {
  await button(page, 'New task').click()
  await page.setViewportSize({ width: 320, height: 740 })
  await editor(page).getByLabel('Title').fill('Wash dog')
  await button(editor(page), 'More options').click()
  const choices = estimate(page)
  await expect(choices.locator('option')).toHaveText([
    'None',
    '1 min',
    '5 min',
    '10 min',
    '15 min',
    '30 min',
    '60 min',
    'Custom…',
  ])
  await choices.selectOption('custom')
  const minutes = editor(page).getByRole('spinbutton', { name: 'Minutes', exact: true })
  const add = button(editor(page), 'Add')
  for (const text of ['1441', '2.5', '0', '']) {
    await minutes.fill(text)
    await expect(add).toBeDisabled()
    await expect(editor(page)).toContainText('Enter a whole number')
  }
  await minutes.pressSequentially('37')
  await expect(minutes).toBeFocused()
  await expect(minutes).toHaveValue('37')
  await add.click()
  await expect(editor(page)).toHaveCount(0)
  const task = async () => (await planner.state()).items.find((i) => i.title === 'Wash dog')!
  expect(await task()).toMatchObject({ estimate_minutes: 37, plans: [] })

  await button(page, 'Actions for Wash dog').click()
  await page.getByRole('menuitem', { name: 'Duplicate task' }).click()
  await expect(editor(page)).toContainText('estimated effort')
  await editor(page).getByLabel('Title').fill('Wash car')
  await button(editor(page), 'Duplicate').click()
  await expect(editor(page)).toHaveCount(0)
  await button(page.locator('.entries'), 'Wash dog').click()
  const summary = button(page, 'Show Planned work')
  await expect(summary).toContainText('Est. 37 min')
  await summary.click()
  await expect(minutes).toHaveValue('37')
  await choices.selectOption('')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  expect(await task()).not.toHaveProperty('estimate_minutes')
  expect((await planner.state()).items.find((i) => i.title === 'Wash car')).toMatchObject({
    estimate_minutes: 37,
    plans: [],
  })
  await button(page, 'Undo last change').click()
  await expect.poll(async () => (await task()).estimate_minutes).toBe(37)
})

test('offline review distinguishes changed effort from clearing the estimate', async ({ phone, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const { id, revision: expected_revision } = await planner.op('create_task', {
    list_id,
    title: 'Paint',
    estimate_minutes: 30,
  })
  await phone.open(true)
  const p = phone.page
  await p.locator('.listTitle').click()
  await button(p, 'Show Planned work').click()
  await estimate(p).selectOption('')
  await button(editor(p), 'Save').click()
  await expect(editor(p)).toHaveCount(0)
  expect(phone.snapshot.items[0]).not.toHaveProperty('estimate_minutes')
  await planner.op('update_task', { id, expected_revision, estimate_minutes: 45 })
  await phone.pull()
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const dialog = p.getByRole('dialog', { name: 'Resolve differences' })
  await expect(dialog.locator('.syncVersion.phone')).toContainText('No estimate')
  await expect(dialog.locator('.syncVersion.server')).toContainText('Estimated effort · 45 min')
  await dialog.getByRole('radio', { name: /Use this phone/ }).check()
  await button(dialog, 'Apply choice').click()
  await expect(dialog).toHaveCount(0)
  await phone.settleLostReply()
  expect((await planner.state()).items[0]).not.toHaveProperty('estimate_minutes')
})

test('estimates are opt-in per device on Lists, Day entries, sessions and suggestions', async ({
  page,
  planner,
  browser,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const a = await planner.op('create_task', { list_id, title: 'Study', estimate_minutes: 15 })
  const b = await planner.op('create_task', { list_id, title: 'Repair', estimate_minutes: 90 })
  await planner.op('create_task', { list_id, title: 'Order', estimate_minutes: 5, due: day() })
  await planner.op('create_task', { list_id, title: 'No estimate' })
  await planner.op('add_to_day_list', { task_id: a.id, day: day() })
  for (const start of ['09:00', '13:00'])
    await planner.op('schedule_session', { task_id: b.id, day: day(), start, minutes: 30 })
  await planner.op('create_event', { list_id, title: 'Appointment', day: day(), start: '11:00' })
  await expect(page.locator('.listTask')).toHaveCount(4)
  await expect(page.locator('.estimate')).toHaveCount(0)
  const toggle = page.getByRole('checkbox', { name: 'Show estimates' })
  await button(page, 'Settings').click()
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await expect.poll(async () => (await planner.state()).settings.showEstimates).toBe(true)
  await page.reload()
  await expect(page.locator('.listTask .estimate')).toHaveText(['Est. 15 min', 'Est. 90 min', 'Est. 5 min'])
  const other = await browser.newPage()
  try {
    await planner.pair(other)
    await expect(other.locator('.listTask')).toHaveCount(4)
    await expect(other.locator('.estimate')).toHaveCount(0)
  } finally {
    await other.close()
  }
  await go(page, 'Day')
  await button(page, 'Due today (1)').click()
  await expect(page.locator('.planningRow .estimate')).toHaveText('Est. 5 min')
  await expect(page.locator('.agendaTask .estimate')).toHaveText('Est. 15 min')
  await expect(page.locator('.agendaRow .estimate')).toHaveText(['Est. 90 min', 'Est. 90 min'])
  await expect(page.locator('.appt .estimate')).toHaveCount(0)
  await button(page, 'Settings').click()
  await button(page, 'Reset controls').click()
  await expect(toggle).not.toBeChecked()
  await page.keyboard.press('Escape')
  await expect(page.locator('.estimate')).toHaveCount(0)
  await go(page, 'Lists')
  await expect(page.locator('.estimate')).toHaveCount(0)
})

test('Schedule and Find free time use the estimate while explicit and saved session lengths stay independent', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const task = await planner.op('create_task', { list_id, title: 'Call', estimate_minutes: 37 })
  await planner.op('create_event', { list_id, title: 'Meeting', day: day(1), start: '09:30', minutes: 30 })
  await scheduleTask(page, 'Call')
  await expect(duration(page)).toHaveValue('37')
  await editor(page).getByLabel('Date', { exact: true }).fill(day(1))
  await button(page, 'Find free time').click()
  await expect(editor(page).getByLabel('Start time')).toHaveValue('10:00')
  await duration(page).selectOption('45')
  await button(page, 'Edit task details').click()
  await estimate(page).selectOption('15')
  await expect(duration(page)).toHaveValue('45')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  const state = async () => (await planner.state()).items.find((i) => i.id === task.id)!
  expect(await state()).toMatchObject({ estimate_minutes: 15, plans: [{ start: 600, minutes: 45 }] })
  await expect(page.locator('.timedBadge')).toContainText('10 AM')
  await page.locator('.timedBadge button').first().click()
  await page.locator('.blockItem').filter({ hasText: 'Call' }).click()
  await customEstimate(page, 90)
  await expect(duration(page)).toHaveValue('45')
  await button(page, 'More options').click()
  await button(editor(page), 'Add session').click()
  await expect(duration(page)).toHaveValue('90')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  expect((await state()).plans.map((p) => p.minutes).sort()).toEqual([45, 90])
})

test('Calendar slots and Day conversion fit estimated work before midnight without changing appointments', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Study', estimate_minutes: 90 })
  await calendar(page)
  const late = page.locator('.emptySlot[data-minute="1410"]')
  await late.click()
  await customEstimate(page, 90)
  await expect(duration(page)).toHaveValue('90')
  await expect(editor(page).getByLabel('Starts', { exact: true })).toHaveValue('22:30')
  await button(page, 'Appointment').click()
  await expect(estimate(page)).toHaveCount(0)
  await expect(duration(page)).toHaveValue('30')
  await duration(page).selectOption('15')
  await button(page, 'Task').click()
  await estimate(page).selectOption('10')
  await expect(duration(page)).toHaveValue('10')
  await customEstimate(page, 45)
  await expect(duration(page)).toHaveValue('45')
  await button(page, 'Existing task').click()
  await pickOption(editor(page), 'Existing task', 'Study · Inbox')
  await duration(page).selectOption('15')
  await button(page, 'Task').click()
  await estimate(page).selectOption('5')
  await expect(duration(page)).toHaveValue('5')
  await button(page, 'Existing task').click()
  await expect(duration(page)).toHaveValue('15')
  await button(editor(page), 'Clear task').click()
  await pickOption(editor(page), 'Existing task', 'Study · Inbox')
  await expect(duration(page)).toHaveValue('90')
  await expect(editor(page).getByLabel('Starts', { exact: true })).toHaveValue('22:30')
  await button(editor(page), 'Add').click()
  await expect(editor(page)).toHaveCount(0)
  expect((await planner.state()).items[0].plans).toMatchObject([{ start: 1350, minutes: 90 }])

  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Read', estimate_minutes: 1440 })
  await planner.op('add_to_day_list', { task_id, day: day() })
  await go(page, 'Day')
  await button(page.locator('.agendaTask'), 'Read').click()
  await button(page, 'Show Planned work').click()
  await editor(page).getByRole('combobox', { name: 'Placement', exact: true }).selectOption('slot')
  await expect(duration(page)).toHaveValue('1440')
  await expect(editor(page).getByLabel('Starts', { exact: true })).toHaveValue('00:00')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  expect((await planner.state()).items.find((i) => i.id === task_id)?.plans).toMatchObject([
    { start: 0, minutes: 1440 },
  ])
})

test('dragging an untimed entry previews and books its estimated duration', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Paint', estimate_minutes: 75 })
  await planner.op('add_to_day_list', { task_id, day: day() })
  await calendar(page)
  const grip = page.locator('.dayItems .task .handleGrip')
  const target = page.locator('.emptySlot[data-minute="600"]')
  await target.scrollIntoViewIfNeeded()
  await grip.hover()
  const rect = (await target.boundingBox())!
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width / 2, rect.y + 5, { steps: 5 })
  const height = await page
    .locator('.column.dragTarget')
    .evaluate((el) => getComputedStyle(el).getPropertyValue('--dest-h'))
  expect(parseFloat(height)).toBeCloseTo((75 / 1440) * 100)
  await page.mouse.up()
  await expect(page.locator('.blockItem')).toContainText('Paint')
  expect((await planner.state()).items[0].plans).toMatchObject([{ start: 600, minutes: 75 }])
})

test('correcting estimated effort restores the chosen slot after a midnight adjustment', async ({
  page,
  planner,
}) => {
  await calendar(page)
  await page.locator('.emptySlot[data-minute="1380"]').click()
  const form = editor(page)
  const starts = form.getByLabel('Starts', { exact: true })
  await form.getByLabel('Title').fill('Study')
  await customEstimate(page, 90)
  await expect(starts).toHaveValue('22:30')
  await estimate(page).selectOption('30')
  await expect(starts).toHaveValue('23:00')
  await customEstimate(page, 90)
  await estimate(page).selectOption('')
  await expect(starts).toHaveValue('23:00')
  await expect(duration(page)).toHaveValue('60')

  await starts.fill('23:15')
  await customEstimate(page, 90)
  await expect(starts).toHaveValue('22:30')
  await estimate(page).selectOption('15')
  await expect(starts).toHaveValue('23:15')

  await form.getByLabel('Planned date').fill(day(1))
  await button(form, 'Find free time').click()
  await expect(starts).toHaveValue('09:00')
  await customEstimate(page, 1440)
  await expect(starts).toHaveValue('00:00')
  await estimate(page).selectOption('15')
  await expect(starts).toHaveValue('09:00')
  await button(form, 'Add').click()
  await expect(form).toHaveCount(0)
  expect((await planner.state()).items[0].plans).toMatchObject([{ day: day(1), start: 540, minutes: 15 }])
})
