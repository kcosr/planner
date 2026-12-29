import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'
import { expect, test, scheduleTask, chooseScheduleList } from './fixture'
import { openPicker, pickerButton, pickOption } from './picker'
import { iso, name } from '../src/calendar'

const today = () => Math.floor(Date.now() / 86400000)
const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }).click()
const heading = (page: Page) => page.getByRole('button', { name: /^Choose date ·/ })

test('Lists and Day share device controls for source names and task tags', async ({ page, planner, browser }) => {
  const list_id = (await planner.state()).lists[0].id
  const day = iso(today())
  const tags = [(await planner.op('create_tag', { name: 'errand' })).id]
  const task = await planner.op('create_task', { list_id, title: 'Post letter', tags })
  const work = await planner.op('create_task', { list_id, title: 'Visit shop', tags })
  await planner.op('add_to_day_list', { task_id: task.id, day })
  for (const start of ['09:00', '14:00']) {
    await planner.op('schedule_session', { task_id: work.id, day, start, minutes: 30 })
  }
  await planner.op('create_event', { list_id, title: 'Meeting', day, start: '11:00', tags })
  const names = page.locator('.itemMeta .source')
  const links = page.locator('.itemMeta .tagLink')
  const listNames = page.getByRole('checkbox', { name: 'Show list names' })
  const showTags = page.getByRole('checkbox', { name: 'Show tags' })
  await expect(names).toHaveCount(2)
  await expect(links).toHaveText(['#errand', '#errand'])
  await nav(page, 'Day')
  await expect(names).toHaveCount(4)
  await expect(page.locator('.agendaTask .tagLink')).toHaveText('#errand')
  await expect(page.locator('.agendaRow .tagLink')).toHaveText(['#errand', '#errand'])
  await expect(page.locator('.appt .tagLink')).toHaveCount(0)

  await button(page, 'Settings').click()
  await expect(listNames).toBeChecked()
  await expect(showTags).toBeChecked()
  await listNames.uncheck()
  await page.keyboard.press('Escape')
  await expect(names).toHaveCount(0)
  await expect(links).toHaveCount(3)
  await nav(page, 'Lists')
  await expect(names).toHaveCount(0)
  await expect(links).toHaveCount(2)
  await button(page, 'Settings').click()
  await showTags.uncheck()
  await expect
    .poll(async () => (await planner.state()).settings)
    .toMatchObject({ showListNames: false, showTags: false })
  await page.reload()
  await expect(page.locator('.listTask')).toHaveCount(2)
  await expect(links).toHaveCount(0)
  await expect(names).toHaveCount(0)
  await nav(page, 'Day')
  await planner.op('create_event', { list_id, title: 'Untagged', day, start: '15:00' })
  await expect(page.locator('.agendaRow')).toHaveCount(4)
  await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('#errand')
  await expect(page.locator('.agendaTitle')).toHaveText(['Visit shop', 'Meeting', 'Visit shop'])
  await expect(page.locator('.agendaTask')).toHaveCount(1)
  await expect(links).toHaveCount(0)
  await expect(names).toHaveCount(0)

  const other = await browser.newPage()
  try {
    await planner.pair(other)
    await expect(other.locator('.listTask .source')).toHaveCount(2)
    await expect(other.locator('.listTask .tagLink')).toHaveCount(2)
  } finally {
    await other.close()
  }
  await button(page, 'Settings').click()
  await button(page, 'Reset Show list names').click()
  await expect(listNames).toBeChecked()
  await expect(showTags).not.toBeChecked()
  await button(page, 'Reset controls').click()
  await page.keyboard.press('Escape')
  await expect(links).toHaveCount(3)
  await expect(names).toHaveCount(4)
})

test('narrow Lists and Day rows expand tag links even when filtered to one list', async ({
  page,
  planner,
}, info) => {
  const list_id = (await planner.state()).lists[0].id
  const day = iso(today())
  const tags = []
  for (const name of ['errand', 'groceries', 'weekend', 'z'.repeat(48)]) {
    tags.push((await planner.op('create_tag', { name })).id)
  }
  const task = await planner.op('create_task', { list_id, title: 'Collect prints', tags })
  await planner.op('add_to_day_list', { task_id: task.id, day })
  const work = await planner.op('create_task', { list_id, title: 'Shop', tags })
  await planner.op('schedule_session', { task_id: work.id, day, start: '11:00', minutes: 30 })
  await planner.op('create_task', { list_id, title: 'Other' })
  await expect(page.locator('.listTask .tagLink')).toHaveCount(8)
  await page.setViewportSize({ width: 320, height: 850 })
  await chooseScheduleList(page, 'Inbox')
  await expect(page.locator('.listTask .source')).toHaveCount(0)
  await expect(page.locator('.listTask .tagLink')).toHaveCount(4)
  await nav(page, 'Day')
  await expect(page.locator('.dayLayout .source')).toHaveCount(0)
  for (const selector of ['.agendaTask', '.agendaRow']) {
    const row = page.locator(selector)
    await expect(row.locator('.tagLink')).toHaveCount(2)
    const more = button(row, 'Show 2 more tags')
    await expect(more).toHaveText('+2')
    await expect(more).toHaveCSS('min-height', '32px')
    await more.click()
    await expect(row.locator('.tagLink')).toHaveCount(4)
    expect(await page.locator('.catalog').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(
      await row.locator('.tagLink').evaluateAll((tags) => tags.every((tag) => tag.scrollWidth <= tag.clientWidth)),
    ).toBe(true)
    await page.screenshot({ path: info.outputPath(selector.slice(1) + '-expanded.png'), animations: 'disabled' })
    await button(row, 'Show fewer tags').click()
    await expect(row.locator('.tagLink')).toHaveCount(2)
  }
  await page.screenshot({ path: info.outputPath('day-tags.png'), animations: 'disabled' })
  await button(page.locator('.agendaRow'), 'Show 2 more tags').click()
  await button(page.locator('.agendaRow'), '#weekend').click()
  await expect(page.locator('.listTask .listTitle')).toHaveText(['Collect prints', 'Shop'])
})

test('Day shows the same star on untimed tasks, every session and appointments', async ({
  page,
  planner,
}, info) => {
  const list_id = (await planner.state()).lists[0].id
  const day = iso(today())
  const task = await planner.op('create_task', { list_id, title: 'Buy milk' })
  const timed = await planner.op('create_task', {
    list_id,
    title: 'Review the quarterly project plan',
    url: 'https://example.test/plan',
  })
  const event = await planner.op('create_event', { list_id, title: 'Project meeting', day, start: '11:00' })
  const other = await planner.op('create_task', { list_id, title: 'Check mail' })
  for (const { id } of [task, timed, other]) await planner.op('add_to_day_list', { task_id: id, day })
  for (const start of ['09:00', '14:00']) {
    await planner.op('schedule_session', { task_id: timed.id, day, start, minutes: 30 })
  }
  for (const { id } of [task, timed, event]) {
    const item = (await planner.state()).items.find((i) => i.id === id)!
    await planner.op('set_starred', { id, expected_revision: item.revision, starred: true })
  }
  await nav(page, 'Day')
  await expect(page.locator('.agendaTask .star')).toHaveCount(1)
  await expect(button(page, 'Buy milk')).toHaveAccessibleDescription('Starred')
  await expect(button(page, 'Check mail').locator('.star')).toHaveCount(0)
  await expect(page.locator('.agendaRow .star')).toHaveCount(3)
  await expect(button(page, 'Project meeting')).toHaveAccessibleDescription('Starred')
  const stars = page.locator('.dayPage .star')
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 920 })
    const color = await stars.first().evaluate((el) => getComputedStyle(el).color)
    for (const star of await stars.all()) {
      await expect(star).toBeVisible()
      await expect(star).toHaveCSS('color', color)
    }
    expect(await page.locator('.catalog').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await page.screenshot({ path: info.outputPath('day-stars-' + width + '.png'), animations: 'disabled' })
  }
  await button(page, 'Actions for Review the quarterly project plan · 9 AM').click()
  await page.getByRole('menuitem', { name: 'Unstar task' }).click()
  await expect(page.locator('.agendaRow .star')).toHaveCount(1)
  await expect(button(page, 'Project meeting').locator('.star')).toBeVisible()
})

test('Day keeps completed tasks on each date and moves keyboard focus to the next visible task', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 384, height: 730 })
  const list_id = (await planner.state()).lists[0].id
  const day = iso(today())
  const tomorrow = iso(today() + 1)
  const task = await planner.op('create_task', { list_id, title: 'Read the brief' })
  for (const date of [day, tomorrow]) await planner.op('add_to_day_list', { task_id: task.id, day: date })
  const plans = async () => (await planner.state()).items.find((i) => i.id === task.id)!.plans
  const original = await plans()
  const other = await planner.op('create_task', { list_id, title: 'Buy milk' })
  await planner.op('add_to_day_list', { task_id: other.id, day })
  await nav(page, 'Day')
  const rows = page.locator('.agendaTask .listTitle')
  await expect(button(page, 'Open')).toHaveAttribute('aria-pressed', 'true')
  await expect(rows).toHaveText(['Read the brief', 'Buy milk'])
  await rows.first().press('Space')
  await expect(rows).toHaveText(['Buy milk'])
  await expect(rows).toBeFocused()
  await button(page, 'All').click()
  await expect(rows).toHaveText(['Buy milk', 'Read the brief'])
  await button(page, 'Done').click()
  await expect(rows).toHaveText(['Read the brief'])
  await expect(page.locator('.dayPage .count').first()).toHaveText('1 open · 1 done')
  await page.screenshot({ path: info.outputPath('day-done.png'), animations: 'disabled' })
  await button(page, 'Next day').click()
  await expect(rows).toHaveText(['Read the brief'])
  await expect(button(page, 'Reopen Read the brief')).toBeVisible()
  expect(await plans()).toEqual(original)
  await rows.press('Space')
  await expect(button(page, 'Done')).toBeFocused()
  await expect(page.getByText('No completed tasks')).toBeVisible()
  await button(page, 'Open').click()
  await expect(rows).toHaveText(['Read the brief'])
  expect(await plans()).toEqual(original)
})

test('Day filters both sections by text, keeps appointments across statuses and reveals quick additions', async ({
  page,
  planner,
}, info) => {
  const list_id = (await planner.state()).lists[0].id
  const office = await planner.op('create_list', { name: 'Office' })
  const tag = await planner.op('create_tag', { name: 'budget' })
  const day = iso(today())
  const task = await planner.op('create_task', {
    list_id,
    title: 'Check receipts',
    notes: 'Scan invoices',
    tags: [tag.id],
  })
  await planner.op('add_to_day_list', { task_id: task.id, day })
  const session = await planner.op('create_task', { list_id: office.id, title: 'Write report', tags: [tag.id] })
  await planner.op('add_to_day_list', { task_id: session.id, day })
  await planner.op('schedule_session', { task_id: session.id, day, start: '09:00', minutes: 30 })
  await planner.op('create_event', { list_id: office.id, title: 'Team meeting', day, start: '10:00', minutes: 30 })
  await nav(page, 'Day')
  const rows = page.locator('.agendaTask .listTitle')
  const blocks = page.locator('.agendaTitle')
  const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
  await expect(rows).toHaveText(['Check receipts'])
  await expect(blocks).toHaveText(['Write report', 'Team meeting'])
  await filter.fill('  INVoices  ')
  await expect(rows).toHaveText(['Check receipts'])
  await expect(page.getByRole('heading', { name: 'On the calendar' })).toHaveCount(0)
  await filter.fill('office')
  await expect(rows).toHaveCount(0)
  await expect(blocks).toHaveText(['Write report', 'Team meeting'])
  await expect(page.getByText('All Day list tasks are on the calendar.')).toHaveCount(0)
  await filter.fill('#BuDgEt')
  await expect(rows).toHaveText(['Check receipts'])
  await expect(blocks).toHaveText(['Write report'])
  await page.screenshot({ path: info.outputPath('day-filter.png'), animations: 'disabled' })
  await filter.clear()
  await button(page, 'Done').click()
  await expect(rows).toHaveCount(0)
  await expect(blocks).toHaveText(['Team meeting'])
  await filter.fill('unrelated')
  await expect(blocks).toHaveCount(0)
  await expect(page.getByText('No matching tasks')).toBeVisible()
  const input = page.getByRole('textbox', { name: 'New task', exact: true })
  await input.fill('Buy stamps')
  await input.press('Enter')
  await expect(rows).toHaveText(['Check receipts', 'Buy stamps'])
  await expect(input).toBeFocused()
  await expect(filter).toHaveValue('')
  await expect(button(page, 'Open')).toHaveAttribute('aria-pressed', 'true')
})

test('Day keeps its selected date after scheduling and opens Calendar only on request', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 384, height: 730 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const tomorrow = today() + 1
  const inbox = (await planner.state()).lists[0].id
  const list_id = randomUUID()
  const task_id = randomUUID()
  await planner.op('create_list', { id: list_id, name: 'Travel' })
  await planner.op('create_task', { id: task_id, list_id, title: 'Pack' })
  await planner.op('create_task', { list_id: inbox, title: 'Call Sam' })
  await planner.op('add_to_day_list', { task_id, day: iso(today()) })
  await planner.op('create_event', {
    title: 'Departure',
    list_id,
    day: iso(tomorrow),
    start: '15:00',
    minutes: 60,
  })
  await nav(page, 'Day')
  const rows = page.locator('.agendaTask .listTitle')
  const tasks = page.locator('.agendaTitle')
  const calendarSection = page.getByRole('heading', { name: 'On the calendar' })
  const dlg = page.getByRole('dialog')
  await expect(rows).toHaveText(['Pack'])
  await expect(page.locator('.agendaTask .sourceLink')).toHaveText('Travel')
  await expect(tasks).toHaveCount(0)
  await expect(calendarSection).toHaveCount(0)
  await chooseScheduleList(page, 'Travel')
  await expect(page.locator('.dayLayout .source')).toHaveCount(0)
  await button(page, 'Next day').click()
  await expect(heading(page)).toContainText(name(tomorrow))
  await expect(tasks).toHaveText(['Departure'])
  await expect(calendarSection).toBeVisible()
  await expect(rows).toHaveCount(0)
  const add = button(page, 'Add task to ' + name(tomorrow))
  await add.click()
  await button(page, 'Show Planned work').click()
  await expect(dlg.getByLabel('Move to date')).toHaveValue(iso(tomorrow))
  await dlg.getByLabel('Title').fill('Print tickets')
  await button(page.getByRole('dialog'), 'Add').click()
  await expect(rows).toHaveText(['Print tickets'])
  await button(page, 'All').click()
  await add.click()
  await button(page, 'Existing task').click()
  const task = pickerButton(dlg, 'Existing task')
  await expect(task).toHaveText('Choose a task…')
  const picker = await openPicker(dlg, 'Existing task')
  const options = picker.getByRole('option')
  await expect(options).toHaveCount(1)
  await expect(options).toHaveAccessibleName('Pack · Travel')
  const find = picker.getByRole('combobox')
  await find.fill('Print')
  await expect(options).toHaveCount(0)
  await expect(picker).toContainText('All matching tasks are already on this Day list.')
  await find.fill('Missing')
  await expect(picker).toContainText('No matching open tasks.')
  await find.clear()
  await options.click()
  await button(page.getByRole('dialog'), 'Add').click()
  await expect(rows).toHaveText(['Print tickets', 'Pack'])
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await add.click()
  await button(page, 'Existing task').click()
  await expect(task).toHaveCount(0)
  await expect(dlg.getByText(/^Find task/)).toHaveCount(0)
  await expect(dlg).toContainText('All open tasks in this view are already on this Day list.')
  await expect(button(page.getByRole('dialog'), 'Add')).toBeDisabled()
  await page.keyboard.press('Escape')
  const pack = async () => (await planner.state()).items.find((i) => i.id === task_id)!
  expect((await pack()).plans.map((p) => p.day).sort()).toEqual([iso(today()), iso(tomorrow)])
  await page.screenshot({ path: info.outputPath('day-tomorrow.png') })
  await scheduleTask(page, 'Pack')
  await expect(dlg.getByLabel('Date', { exact: true })).toHaveValue(iso(tomorrow))
  await dlg.getByLabel('Start time').fill('10:00')
  await button(page, 'Add to Calendar').click()
  await expect(dlg).toHaveCount(0)
  await expect(heading(page)).toContainText(name(tomorrow))
  await expect(tasks).toHaveText(['Pack', 'Departure'])
  await button(page, 'Show Pack on calendar').click()
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(tomorrow))
  await button(page, 'Toggle sidebar').click()
  await expect(button(page, 'Travel')).toHaveAttribute('aria-current', 'page')
  await button(page, 'Dismiss sidebar').click()
  await expect(page.locator('.blockItem')).toHaveCount(2)
  await page.evaluate(() => window.plannerBack?.())
  await expect(heading(page)).toContainText(name(tomorrow))
  await expect(tasks).toHaveText(['Pack', 'Departure'])
  await expect(rows).toHaveText(['Print tickets'])
  await expect(page.locator('.dayLayout .source')).toHaveCount(0)
  await button(page, 'Actions for Pack · 10 AM').click()
  await page.getByRole('menuitem', { name: 'Remove from ' + name(tomorrow) }).click()
  await expect(dlg).toHaveCount(0)
  await expect(rows).toHaveText(['Print tickets'])
  expect(await pack()).toMatchObject({ list: list_id, done: false })
  expect((await pack()).plans).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ day: iso(today()), start: null }),
      expect.objectContaining({ day: iso(tomorrow), start: 600 }),
    ]),
  )
  expect((await pack()).plans).toHaveLength(2)
  await nav(page, 'Lists')
  await expect(page.getByRole('heading', { name: 'Travel', exact: true })).toBeVisible()
  await expect(button(page, 'Add to Today · Call Sam')).toHaveCount(0)
  await button(page, 'Clear list filter · Travel').click()
  await button(page, 'Add to Today · Call Sam').click()
  await expect(button(page, 'Remove from Today · Call Sam')).toBeVisible()
  await nav(page, 'Day')
  await expect(heading(page)).toContainText(name(tomorrow))
  await expect(page.locator('.activeList')).toHaveCount(0)
  await expect(rows).toHaveText(['Print tickets'])
  await button(page, 'Jump to today').click()
  await expect(rows).toHaveText(['Pack', 'Call Sam'])
})

test('browsing an existing task leaves no changes to discard, but editing its plan does', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Message Mom' })
  await nav(page, 'Day')
  await expect(page.getByRole('textbox', { name: 'New task' })).toHaveAttribute(
    'placeholder',
    'Add a task to Inbox',
  )
  const pick = async () => {
    await button(page, 'New task').click()
    await button(page, 'Existing task').click()
    await pickOption(page, 'Existing task', 'Message Mom · Inbox')
  }
  await pick()
  await button(page, 'Task').click()
  await button(page, 'Cancel').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await pick()
  await page.getByLabel('Day list reminder').fill('11:00')
  await button(page, 'Task').click()
  await button(page, 'Cancel').click()
  await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toBeVisible()
  await page.keyboard.press('Escape')
  await button(page, 'Existing task').click()
  await expect(page.getByLabel('Day list reminder')).toHaveValue('11:00')
})

test('Existing task adds just the new plan to a task renamed and planned elsewhere', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const { id } = await planner.op('create_task', { list_id, title: 'Message Mom' })
  await nav(page, 'Day')
  const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
  await filter.fill('mom')
  await button(page, 'New task').click()
  await button(page, 'Existing task').click()
  const picker = pickerButton(page, 'Existing task')
  await pickOption(page, 'Existing task', 'Message Mom · Inbox')
  const date = iso(today() + 1)
  const other = iso(today())
  await page.getByLabel('Planned date').fill(date)
  await page.getByLabel('Day list reminder').fill('10:30')
  await planner.op('add_to_day_list', { task_id: id, day: other })
  await planner.op('update_task', {
    id,
    expected_revision: (await planner.state()).items[0].revision,
    title: 'Call Mom',
  })
  await expect(picker).toHaveText('Call Mom · Inbox')
  await expect(page.getByLabel('Planned date')).toHaveValue(date)
  await button(page.getByRole('dialog'), 'Add').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(filter).toHaveValue('mom')
  await expect(heading(page)).toContainText(name(today()))
  const { items } = await planner.state()
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({ id, title: 'Call Mom', list: list_id })
  expect(items[0].plans.map((p) => p.day).sort()).toEqual([other, date])
  await button(page, 'Next day').click()
  await button(page, 'Call Mom').click()
  await button(page, 'Show Planned work').click()
  await expect(page.getByRole('dialog').getByLabel('Day list reminder')).toHaveValue('10:30')
})

test('checking Existing task preserves a new draft, its date and the discard warning', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const { id } = await planner.op('create_task', { list_id, title: 'Message Mom' })
  await nav(page, 'Day')
  await button(page, 'All').click()
  await button(page, 'New task').click()
  const title = page.getByLabel('Title', { exact: true })
  const date = page.getByLabel('Move to date', { exact: true })
  await title.fill('New errand')
  await button(page, 'Show Planned work').click()
  await date.fill(iso(today() + 2))
  await button(page, 'Existing task').click()
  await expect(page.getByText('Find task for ' + name(today()), { exact: true })).toBeVisible()
  await button(page, 'Cancel').click()
  const discard = page.getByRole('dialog', { name: 'Discard changes?' })
  await expect(discard).toBeVisible()
  await page.keyboard.press('Escape')
  const picker = pickerButton(page, 'Existing task')
  await pickOption(page, 'Existing task', 'Message Mom · Inbox')
  const existingDate = page.getByLabel('Planned date', { exact: true })
  await existingDate.fill(iso(today() + 1))
  await button(page, 'Task').click()
  await expect(title).toHaveValue('New errand')
  await expect(date).toHaveValue(iso(today() + 2))
  await button(page, 'Existing task').click()
  await expect(picker).toHaveText('Message Mom · Inbox')
  await expect(existingDate).toHaveValue(iso(today() + 1))
  await button(page, 'Task').click()
  await button(page.getByRole('dialog'), 'Add').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Jump to today')).toHaveAttribute('aria-current', 'date')
  const { items } = await planner.state()
  expect(items.find((task) => task.id === id)?.plans).toHaveLength(0)
  expect(items.find((task) => task.title === 'New errand')?.plans[0].day).toBe(iso(today() + 2))
})

test('Existing task hides entries added elsewhere and still allows scheduling a timed session', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const { id } = await planner.op('create_task', { list_id, title: 'Message Mom' })
  await nav(page, 'Day')
  await button(page, 'New task').click()
  await button(page, 'Existing task').click()
  const picker = pickerButton(page, 'Existing task')
  await pickOption(page, 'Existing task', 'Message Mom · Inbox')
  await expect(button(page.getByRole('dialog'), 'Add')).toBeEnabled()
  await planner.op('add_to_day_list', { task_id: id, day: iso(today()) })
  await expect(picker).toHaveCount(0)
  await expect(button(page.getByRole('dialog'), 'Add')).toBeDisabled()
  await expect(page.getByRole('dialog')).toContainText('All open tasks in this view are already on this Day list.')
  await button(page, 'Cancel').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await nav(page, 'Calendar')
  await page
    .getByRole('group', { name: 'Calendar range' })
    .getByRole('button', { name: 'Day', exact: true })
    .click()
  await page.locator('.emptySlot[data-minute="540"]').click()
  await button(page, 'Existing task').click()
  await pickOption(page, 'Existing task', 'Message Mom · Inbox')
  await button(page.getByRole('dialog'), 'Add').click()
  await expect(page.locator('.blockItem')).toHaveText(/Message Mom/)
  await expect(page.locator('.dayItems .task')).toHaveCount(0)
  await button(page, 'Day list').click()
  await expect(page.locator('.dayItems .task')).toHaveCount(1)
})

test('a scheduled task keeps its Day list place and reminder through multiple sessions', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 384, height: 800 })
  const day = iso(today() + 1)
  const list_id = (await planner.state()).lists[0].id
  const titles = ['Breakfast', 'Replace cat water', 'Dishes']
  const ids: string[] = []
  for (const title of titles) {
    const { id: task_id } = await planner.op('create_task', { list_id, title })
    ids.push(task_id)
    const entry = await planner.op('add_to_day_list', { task_id, day })
    if (title === titles[1])
      await planner.op('set_reminder', {
        id: entry.id,
        expected_revision: entry.revision,
        source: 'plan',
        clock: '08:15',
      })
  }
  const plans = async () => (await planner.state()).items.find((x) => x.id === ids[1])!.plans
  const original = await plans()
  await planner.op('schedule_session', { task_id: ids[1], day, start: '10:00', minutes: 30 })
  await nav(page, 'Day')
  await button(page, 'Next day').click()
  await chooseScheduleList(page, 'Inbox')
  const daily = page.locator('.agendaTask .listTitle')
  const sessions = page.locator('.agendaTitle')
  const reminder = page.getByTitle('Day list reminder')
  await expect(daily).toHaveText([titles[0], titles[2]])
  await expect(sessions).toHaveText([titles[1]])
  await expect(reminder).toHaveText('8:15 AM')
  await expect(page.locator('.dayLayout .source')).toHaveCount(0)
  await sessions.click()
  await button(page, 'Show other plans').click()
  await button(page, 'Add session').click()
  await expect(page.getByLabel('Planned date', { exact: true })).toHaveValue(day)
  await expect(page.getByLabel('Starts', { exact: true })).toHaveValue('10:30')
  await button(page, 'Save').click()
  await expect(sessions).toHaveText([titles[1], titles[1]])
  await expect(reminder).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('day-sessions.png'), animations: 'disabled' })
  const menu = button(page, 'Actions for Replace cat water · 10 AM')
  const finished = page.locator('.agendaRow').filter({ hasText: 'Finished' })
  await button(page, 'All').click()
  await menu.click()
  await page.getByRole('menuitem', { name: 'Finish this session' }).click()
  await expect(finished).toHaveCount(1)
  await expect(finished).toContainText('10 – 10:30 AM')
  await expect(button(page, 'Finish session · Replace cat water · 10:30 AM')).toBeVisible()
  await menu.click()
  await page.getByRole('menuitem', { name: 'Reopen this session' }).click()
  await expect(finished).toHaveCount(0)
  await button(page, 'Open').click()
  await button(page, 'Finish session · Replace cat water · 10 AM').click()
  await expect(sessions).toHaveCount(1)
  await expect(button(page, 'Finish session · Replace cat water · 10:30 AM')).toBeVisible()
  await button(page, 'Done').click()
  await expect(page.locator('.agendaRow.checked')).toHaveCount(1)
  await button(page, 'Reopen session · Replace cat water · 10 AM').click()
  await expect(sessions).toHaveCount(0)
  await button(page, 'Open').click()
  await expect(sessions).toHaveCount(2)
  await expect(page.locator('.agendaRow.checked')).toHaveCount(0)
  await button(page, 'Unschedule').first().click()
  await expect(sessions).toHaveCount(1)
  await expect(daily).toHaveText([titles[0], titles[2]])
  await expect(reminder).toHaveText('8:15 AM')
  await button(page, 'Unschedule').click()
  await expect(daily).toHaveText(titles)
  await expect(page.locator('.agendaTask').nth(1).getByTitle('Day list reminder')).toHaveText('8:15 AM')
  expect(await plans()).toEqual(original)
  await button(page, 'Undo last change').click()
  await expect(sessions).toHaveCount(1)
  await expect(daily).toHaveText([titles[0], titles[2]])
})

test('expanding Schedule and saving a session for another date keeps the place in Day', async ({
  page,
  planner,
}, info) => {
  const list_id = (await planner.state()).lists[0].id
  const selected = today() + 1
  await planner.op('create_tasks', {
    list_id,
    day: iso(selected),
    tasks: Array.from({ length: 20 }, (_, n) => ({ title: 'Review notes ' + n })),
  })
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Send notes' })
  await planner.op('add_to_day_list', { task_id, day: iso(selected) })
  await nav(page, 'Day')
  await button(page, 'Next day').click()
  await button(page, 'All').click()
  const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
  await filter.fill('notes')
  await scheduleTask(page, 'Send notes')
  const pane = page.locator('.catalog')
  const scroll = await pane.evaluate((el) => el.scrollTop)
  expect(scroll).toBeGreaterThan(0)
  const dlg = page.getByRole('dialog')
  await dlg.getByLabel('Date', { exact: true }).fill(iso(selected + 1))
  await button(page, 'Find free time').click()
  await expect(dlg.getByLabel('Start time')).toHaveValue('09:00')
  await dlg.getByLabel('Start time').fill('11:45')
  await page.screenshot({ path: info.outputPath('schedule-compact.png'), animations: 'disabled' })
  await button(page, 'Edit task details').click()
  await expect(dlg).toHaveCount(1)
  await expect(dlg.getByLabel('Starts', { exact: true })).toHaveValue('11:45')
  await dlg.getByLabel('Title', { exact: true }).fill('Send meeting notes')
  await button(page, 'Save').click()
  await expect(dlg).toHaveCount(0)
  await expect(heading(page)).toContainText(name(selected))
  await expect(filter).toHaveValue('notes')
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await expect(pane).toHaveJSProperty('scrollTop', scroll)
  await expect(button(page, 'Send meeting notes')).toBeInViewport()
  const task = (await planner.state()).items.find((x) => x.id === task_id)!
  expect(task.title).toBe('Send meeting notes')
  expect(task.plans).toHaveLength(2)
  expect(task.plans).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ day: iso(selected), start: null }),
      expect.objectContaining({ day: iso(selected + 1), start: 705, minutes: 30 }),
    ]),
  )
})

test('pick a Day by month or date, step across years, and restore the selected day with Back', async ({
  page,
  planner: _planner,
}, info) => {
  const end = Date.UTC(new Date().getUTCFullYear(), 11, 31) / 86400000
  await nav(page, 'Day')
  await heading(page).click()
  await page.getByLabel('Go to date').fill(iso(end))
  await button(page, 'Go').click()
  await expect(heading(page)).toContainText(name(end))
  await button(page, 'Next day').click()
  await expect(heading(page)).toContainText(name(end + 1) + ', ' + iso(end + 1).slice(0, 4))
  await page.screenshot({ path: info.outputPath('day-desktop.png') })
  await page.setViewportSize({ width: 320, height: 640 })
  const jump = button(page, 'Jump to today')
  await expect(jump).toBeInViewport({ ratio: 1 })
  expect(await jump.evaluate((b) => b.clientHeight)).toBeLessThanOrEqual(40)
  await page.screenshot({ path: info.outputPath('day-cross-year-320.png') })
  await heading(page).click()
  await button(page, 'Next month').click()
  await page.screenshot({ path: info.outputPath('day-picker-320.png') })
  const dialog = page.getByRole('dialog')
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: name(end + 32), exact: true }).click()
  await expect(heading(page)).toContainText(name(end + 32))
  await button(page, 'Previous day').click()
  await expect(heading(page)).toContainText(name(end + 31))
  await heading(page).click()
  await page.evaluate(() => window.plannerBack?.())
  await expect(dialog).toHaveCount(0)
  await expect(heading(page)).toContainText(name(end + 31))
  await page.evaluate(() => window.plannerBack?.())
  await expect(heading(page)).toContainText(name(end + 32))
  expect(await page.locator('.catalog').evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  await nav(page, 'Calendar')
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(end + 32))
  await button(page, 'Jump to today').click()
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(today()))
  await nav(page, 'Day')
  await expect(heading(page)).toContainText(name(end + 32))
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('today')
  await page.keyboard.press('Enter')
  await expect(heading(page)).toContainText(name(today()))
})

test('Day arrows, month grid and direct date entry agree on the supported years', async ({
  page,
  planner: _planner,
}) => {
  await nav(page, 'Day')
  for (const [date, direction] of [
    ['0001-01-01', 'Previous'],
    ['9999-12-31', 'Next'],
  ]) {
    await heading(page).click()
    await page.getByLabel('Go to date').fill(date)
    await button(page, 'Go').click()
    await expect(button(page, direction + ' day')).toBeDisabled()
    await heading(page).click()
    await expect(button(page, direction + ' month')).toBeDisabled()
    if (direction === 'Next') await expect(page.locator('.dayPicker .other').last()).toBeDisabled()
    await page.keyboard.press('Escape')
  }
})

test('Day follows the calendar zone until a specific date is chosen', async ({ page, planner }) => {
  const zone = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Honolulu'
  const changed = today() + (zone === 'Pacific/Kiritimati' ? 1 : -1)
  const changeZone = async (value: string) => {
    await button(page, 'Settings').click()
    await pickOption(page, 'Calendar time zone', value)
    await expect.poll(async () => (await planner.state()).settings.zone).toBe(value)
    await page.keyboard.press('Escape')
  }
  await nav(page, 'Day')
  await changeZone(zone)
  await expect(heading(page)).toContainText(name(changed))
  await button(page, changed > today() ? 'Next day' : 'Previous day').click()
  const chosen = changed + Math.sign(changed - today())
  await expect(heading(page)).toContainText(name(chosen))
  await changeZone('UTC')
  await expect(heading(page)).toContainText(name(chosen))
  await button(page, 'Jump to today').click()
  await changeZone(zone)
  await expect(heading(page)).toContainText(name(changed))
})

test('Day orders sessions by resolved start and shows Day details on the first real session', async ({
  page,
  planner,
}) => {
  const day = '2027-03-14'
  const list_id = (await planner.state()).lists[0].id
  const { id } = await planner.op('create_task', { list_id, title: 'Early shift' })
  const entry = await planner.op('add_to_day_list', { task_id: id, day })
  await planner.op('set_reminder', {
    id: entry.id,
    expected_revision: entry.revision,
    source: 'plan',
    clock: '08:15',
  })
  const session = (start: string) => planner.op('schedule_session', { task_id: id, day, start, minutes: 10 })
  const skipped = await session('02:20')
  const earlier = await session('03:05')
  const changed = await page.request.post(planner.origin + '/api/preference', {
    headers: { 'X-Planner': '1' },
    data: { operation_id: randomUUID(), key: 'zone', previous: 'UTC', value: 'America/New_York' },
  })
  expect(changed.ok()).toBeTruthy()
  await page.clock.setFixedTime(new Date(day + 'T06:00:00Z'))
  await page.reload()
  await nav(page, 'Day')
  const rows = page.locator('.agendaRow')
  await expect(rows).toHaveCount(2)
  await expect(rows.first()).toHaveAttribute('data-placement', earlier.id)
  await expect(rows.first()).toContainText('3:05 – 3:15 AM')
  await expect(rows.first().getByTitle('Day list reminder')).toHaveText('8:15 AM')
  await expect(rows.last()).toHaveAttribute('data-placement', skipped.id)
  await expect(rows.last()).toContainText('3:20 – 3:30 AM')
  await expect(rows.last().getByTitle('Day list reminder')).toHaveCount(0)
})
