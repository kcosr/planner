import type { Page } from '@playwright/test'
import { test, expect, type Planner } from './fixture'
import { dateLabel, iso } from '../src/calendar'

const task = 'Draft FAQ'
const order = ['list', 'deadline', 'notes', 'checklist', 'tags', 'schedule', 'timing', 'url', 'addToTop']
const editing = ['list', 'deadline', 'notes']
const defaults = { order, pinned: [...editing, 'addToTop'] }
const dialog = (page: Page) => page.getByRole('dialog').last()
const control = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true })
const fields = (page: Page) =>
  dialog(page)
    .locator('[data-field]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-field')))

async function seed(planner: Planner) {
  await planner.op('create_task', { title: task, list_id: (await planner.state()).lists[0].id })
}
async function open(page: Page) {
  await page.locator('.entries .listTitle').filter({ hasText: task }).click()
  await expect(dialog(page).getByLabel('Title')).toHaveValue(task)
}
async function customize(page: Page) {
  await control(page, 'Customize').click()
  await expect(dialog(page)).toHaveAccessibleName('Customize task fields')
}

test('Add to top can be hidden under More options and pinned without changing the saved choice', async ({
  page,
  planner,
}) => {
  await page.setViewportSize({ width: 360, height: 720 })
  await seed(planner)
  await page.locator('.fab').click()
  const top = page.getByRole('checkbox', { name: 'Add to top' })
  await top.check()
  await customize(page)
  await control(page, 'This phone only').click()
  await control(page, 'Unpin Add to top').click()
  await control(page, 'Done').click()
  await expect(top).toHaveCount(0)
  await dialog(page).getByLabel('Title', { exact: true }).fill('First on the list')
  await control(page, 'Add').click()
  await expect(page.locator('.entries .listTitle')).toHaveText(['First on the list', task])
  await page.reload()
  await page.locator('.fab').click()
  await expect(top).toHaveCount(0)
  await control(page, 'More options').click()
  await expect(top).toBeChecked()
  await control(page, 'Pin Add to top').click()
  await control(page, 'Fewer options').click()
  await expect(top).toBeChecked()
  await control(page, 'Appointment').click()
  await expect(top).toHaveCount(0)
  await control(page, 'Task').click()
  await expect(top).toBeChecked()
  await control(page, 'Cancel').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await open(page)
  await control(page, 'More options').click()
  await expect(top).toHaveCount(0)
})

test('unpinning Planned work in Day collapses the controls and keeps the selected date and reminder', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 360, height: 720 })
  const day = Math.floor(Date.now() / 86400000) + 1
  const tomorrow = iso(day)
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
  await page.getByRole('button', { name: 'Next day' }).click()
  await page.locator('.fab').click()
  await dialog(page).getByLabel('Title', { exact: true }).fill(task)
  await customize(page)
  await control(page, 'This phone only').click()
  await control(page, 'Pin Planned work').click()
  await expect(control(page, 'Unpin Planned work')).toHaveAttribute('aria-pressed', 'true')
  await control(page, 'Done').click()
  await expect(dialog(page).getByLabel('Move to date')).toHaveValue(tomorrow)
  await dialog(page).getByLabel('Day list reminder').fill('08:15')
  await control(page, 'Add').click()
  const row = page.locator('.agendaTask .listTitle')
  await row.click()
  await expect(dialog(page).getByLabel('Day list reminder')).toHaveValue('08:15')
  await customize(page)
  await control(page, 'Unpin Planned work').click()
  await expect(control(page, 'Pin Planned work')).toHaveAttribute('aria-pressed', 'false')
  await control(page, 'Done').click()
  await expect(dialog(page).locator('[data-field=schedule]')).toHaveCount(0)
  await expect(control(page, 'Show Planned work')).toContainText(dateLabel(day))
  await page.screenshot({ path: info.outputPath('day-unpinned.png') })
  await expect.poll(async () => (await planner.state()).settings.phone).toEqual(defaults)
  await page.reload()
  await row.click()
  await expect(dialog(page).locator('[data-field=schedule]')).toHaveCount(0)
  await control(page, 'Show Planned work').click()
  await expect(dialog(page).getByLabel('Move to date')).toHaveValue(tomorrow)
  await expect(dialog(page).getByLabel('Day list reminder')).toHaveValue('08:15')
  await control(page, 'Cancel').click()
  await page.locator('.fab').click()
  await expect(dialog(page).locator('[data-field=schedule]')).toHaveCount(0)
  await control(page, 'Show Planned work').click()
  await expect(dialog(page).getByLabel('Move to date')).toHaveValue(tomorrow)
})

test('unpinning a revealed schedule keeps draft changes and opens the right day on a multi-day task', async ({
  page,
  planner,
}) => {
  const today = Math.floor(Date.now() / 86400000)
  const { id } = await planner.op('create_task', { title: task, list_id: (await planner.state()).lists[0].id })
  for (const date of [today, today + 1]) {
    await planner.op('add_to_day_list', { task_id: id, day: iso(date) })
  }
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
  await page.getByRole('button', { name: 'Next day' }).click()
  await page.locator('.agendaTask .listTitle').click()
  await control(page, 'Show Planned work').click()
  await expect(dialog(page).getByLabel('Move to date')).toHaveValue(iso(today + 1))
  await dialog(page).getByLabel('Day list reminder').fill('11:30')
  await customize(page)
  await control(page, 'Done').click()
  await expect(dialog(page).getByLabel('Day list reminder')).toHaveValue('11:30')
  await customize(page)
  await control(page, 'Pin Planned work').click()
  await control(page, 'Done').click()
  await control(page, 'More options').click()
  await customize(page)
  await control(page, 'Unpin Planned work').click()
  await control(page, 'Done').click()
  await expect(dialog(page).locator('[data-field=schedule]')).toHaveCount(0)
  await control(page, 'Save').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const { plans } = (await planner.state()).items[0]
  expect(plans).toContainEqual(expect.objectContaining({ day: iso(today + 1), alert: '11:30' }))
  expect(plans).toContainEqual(expect.objectContaining({ day: iso(today), alert: '' }))
})

test('Customize reorders pinned fields, resets and undoes independently of unsaved task changes', async ({
  page,
  planner,
}) => {
  await seed(planner)
  await open(page)
  await expect.poll(() => fields(page)).toEqual(editing)
  await dialog(page).getByLabel('Notes', { exact: true }).fill('Keep the draft while customizing')
  await customize(page)
  await expect(control(page, 'Shared layout')).toHaveAttribute('aria-pressed', 'true')
  await expect(control(page, 'Move List up')).toBeDisabled()
  await expect(control(page, 'Move Add to top down')).toBeDisabled()
  await control(page, 'Pin Tags').click()
  await control(page, 'Move Tags up').click()
  await control(page, 'Move Tags up').click()
  await control(page, 'Move Deadline down').click()
  await control(page, 'Unpin Notes').click()
  const custom = {
    order: ['list', 'tags', 'deadline', 'notes', 'checklist', 'schedule', 'timing', 'url', 'addToTop'],
    pinned: ['list', 'deadline', 'addToTop', 'tags'],
  }
  const saved = async () => (await planner.state()).settings.shared
  await expect.poll(saved).toEqual(custom)
  await expect(dialog(page).locator('.fieldOrder').first().locator('b')).toHaveText([
    'List',
    'Tags',
    'Deadline',
    'Notes',
    'Checklist',
    'Planned work',
    'Task reminders',
    'URL',
    'Add to top',
  ])
  await control(page, 'Reset layout').click()
  await expect.poll(saved).toEqual(defaults)
  await expect(control(page, 'Pin Tags')).toBeVisible()
  await control(page, 'Undo reset').click()
  await expect.poll(saved).toEqual(custom)
  await control(page, 'Done').click()
  await expect.poll(() => fields(page)).toEqual(['list', 'tags', 'deadline'])
  await control(page, 'Show Notes').click()
  await expect(dialog(page).locator('.renderNote')).toContainText('Keep the draft while customizing')
  await control(page, 'Edit').click()
  await expect(dialog(page).getByLabel('Notes', { exact: true })).toHaveValue('Keep the draft while customizing')
  await control(page, 'Cancel').click()
  await control(page, 'Discard changes').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.reload()
  await open(page)
  await expect.poll(() => fields(page)).toEqual(['list', 'tags', 'deadline'])
  await expect(control(page, 'Show Notes')).toHaveCount(0)
  await control(page, 'More options').click()
  await expect(dialog(page).getByLabel('Notes', { exact: true })).toHaveValue('')
  await expect.poll(() => fields(page)).toEqual(custom.order.filter((field) => field !== 'addToTop'))
})

test('unpinning URL elsewhere keeps an incomplete address visible and editable', async ({ page, planner }) => {
  await seed(planner)
  await open(page)
  const other = await page.context().newPage()
  try {
    await other.goto(planner.origin)
    await open(other)
    await customize(other)
    await control(other, 'Pin URL').click()
    const url = dialog(page).getByLabel('URL', { exact: true })
    await url.fill('https://')
    await expect(control(page, 'Save')).toBeDisabled()
    await control(other, 'Unpin URL').click()
    // Wait for a subsequent layout update to reach the editing window.
    await control(other, 'Pin Tags').click()
    await expect(dialog(page).getByLabel('Tags', { exact: true })).toBeVisible()
    await expect(url).toHaveValue('https://')
    await expect(url).toBeFocused()
    await expect(dialog(page).getByText(/Enter a web address/)).toBeVisible()
    await url.pressSequentially('example.org/plan')
    await control(page, 'Save').click()
    await expect(page.locator('.listTask .itemLink')).toHaveAttribute('href', 'https://example.org/plan')
  } finally {
    await other.close()
  }
})

test('paired phone follows shared fields, stores its own override and can rejoin the shared layout', async ({
  page,
  browser,
  planner,
}) => {
  await seed(planner)
  const phone = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, isMobile: true })
  try {
    await planner.pair(phone)
    await open(page)
    await open(phone)
    const device = async () => (await (await phone.request.get(planner.origin + '/api/sync/pull')).json()).settings
    await customize(page)
    await control(page, 'Pin Tags').click()
    await expect.poll(() => fields(phone)).toEqual([...editing, 'tags'])
    await control(page, 'This desktop only').click()
    await control(page, 'Unpin Deadline').click()
    await control(page, 'Done').click()
    await expect.poll(() => fields(page)).toEqual(['list', 'notes', 'tags'])
    await expect
      .poll(async () => (await planner.state()).settings.desktop)
      .toEqual({ order, pinned: ['list', 'notes', 'addToTop', 'tags'] })
    expect((await device()).desktop).toBeUndefined()
    await customize(phone)
    await control(phone, 'This phone only').tap()
    await control(phone, 'Unpin Notes').tap()
    await expect
      .poll(async () => (await device()).phone)
      .toEqual({ order, pinned: ['list', 'deadline', 'addToTop', 'tags'] })
    await control(phone, 'Done').tap()
    await expect.poll(() => fields(phone)).toEqual(['list', 'deadline', 'tags'])
    await page.reload()
    await phone.reload()
    await open(page)
    await open(phone)
    await expect.poll(() => fields(page)).toEqual(['list', 'notes', 'tags'])
    await expect.poll(() => fields(phone)).toEqual(['list', 'deadline', 'tags'])
    expect((await planner.state()).settings.phone).toBeUndefined()
    await customize(page)
    await control(page, 'Shared layout').click()
    await control(page, 'Pin Planned work').click()
    await control(page, 'Done').click()
    const shared = [...editing, 'tags', 'schedule']
    await expect
      .poll(async () => (await device()).shared)
      .toEqual({ order, pinned: [...defaults.pinned, 'tags', 'schedule'] })
    await expect.poll(() => fields(page)).toEqual(shared)
    await expect.poll(() => fields(phone)).toEqual(['list', 'deadline', 'tags'])
    await customize(phone)
    await control(phone, 'Shared layout').tap()
    await expect.poll(async () => (await device()).phone).toBeUndefined()
    await control(phone, 'Done').tap()
    await expect.poll(() => fields(phone)).toEqual(shared)
  } finally {
    await phone.close()
  }
})
