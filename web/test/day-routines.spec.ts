import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixture'
import { dateLabel, iso } from '../src/calendar'

const today = () => Math.floor(Date.now() / 86400000)
const button = (el: Locator | Page, name: string) => el.getByRole('button', { name, exact: true })
const openDay = (page: Page) => button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()

test('a daily Day entry has its own clock, skips Missed and checks just one date', async ({ page, planner }) => {
  const day = today()
  const title = 'Replace cat water'
  const row = page.locator('.agendaTask')
  const dialog = page.getByRole('dialog')
  await openDay(page)
  await button(page, 'New task').click()
  await dialog.getByLabel('Title', { exact: true }).fill(title)
  await button(dialog, 'Show Planned work').click()
  await dialog.getByLabel('Move to date', { exact: true }).fill(iso(day - 1))
  await dialog.getByLabel('Repeat on Day list').selectOption('daily')
  await dialog.getByLabel('Repeat until').fill(iso(day - 2))
  await expect(button(dialog, 'Add')).toBeDisabled()
  await dialog.getByLabel('Repeat until').fill(iso(day + 1))
  await dialog.getByLabel('Day list reminder').fill('08:15')
  await button(dialog, 'Add').click()
  await expect(dialog).toHaveCount(0)
  await expect(row.locator('.listTitle')).toHaveText(title)
  await expect(row.getByTitle('Day list reminder')).toHaveText('8:15 AM')
  await expect(page.getByRole('button', { name: /^Missed/ })).toHaveCount(0)

  await row.locator('.listTitle').focus()
  await page.keyboard.press('Space')
  await expect(row).toHaveCount(0)
  await button(page, 'Done').click()
  await expect(row).toHaveClass(/checked/)
  const [task] = (await planner.state()).items
  expect(task).toMatchObject({ title, done: false, due: null, completions: [] })
  expect(task.plans).toHaveLength(2)
  expect(task.plans.find((p) => p.repeat)).toMatchObject({
    day: iso(day - 1),
    repeat: 'daily',
    until: iso(day + 1),
    alert: '08:15',
    start: null,
    skip: [iso(day)],
  })
  expect(task.plans.find((p) => p.routine)).toMatchObject({
    day: iso(day),
    alert: '08:15',
    start: null,
    finished: true,
  })
  await button(page, 'Open').click()
  await button(page, 'Next day').click()
  await expect(button(row, 'Complete ' + title)).toBeVisible()
  await expect(row.getByTitle('Day list reminder')).toHaveText('8:15 AM')
  await button(page, 'Next day').click()
  await expect(row).toHaveCount(0)
  await button(page, 'Jump to today').click()
  await button(page, 'All').click()
  await button(row, 'Reopen ' + title).click()
  await expect(button(row, 'Complete ' + title)).toBeVisible()
  await expect(page.getByRole('button', { name: /^Missed/ })).toHaveCount(0)
  expect((await planner.state()).items[0].plans.find((p) => p.routine)).toMatchObject({
    day: iso(day),
    finished: false,
  })
})

test('changing a Day reminder and checking the occurrence in the editor leaves the series open', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const title = 'Change towels'
  const task = await planner.op('create_task', { list_id, title })
  const entry = await planner.op('add_to_day_list', { task_id: task.id, day: iso(day - 7), repeat: 'weekly' })
  await button(page.locator('.listTask'), title).click()
  await expect(button(page.getByRole('dialog'), 'Complete task')).toBeVisible()
  await button(page.getByRole('dialog'), 'Cancel').click()
  await openDay(page)
  const row = page.locator('.agendaTask')
  await button(row, title).click()
  await button(page, 'Show Planned work').click()
  await expect(page.getByLabel('Repeat on Day list')).toHaveValue('weekly')
  await page.getByLabel('Day list reminder').fill('07:30')
  await button(page, 'Save').click()
  await button(page, 'This occurrence').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(row.getByTitle('Day list reminder')).toHaveText('7:30 AM')
  await button(row, title).click()
  await button(page, 'Complete ' + dateLabel(day)).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(row).toHaveCount(0)
  const [result] = (await planner.state()).items
  expect(result).toMatchObject({ done: false, completions: [] })
  expect(result.plans.find((p) => p.id === entry.id)).toMatchObject({
    day: iso(day - 7),
    repeat: 'weekly',
    skip: [iso(day)],
    finished: false,
    alert: '',
  })
  expect(result.plans.find((p) => p.routine)).toMatchObject({ day: iso(day), finished: true, alert: '07:30' })
})

test('an existing task can have a new Day series only on dates free of other entries', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const task = await planner.op('create_task', { list_id, title: 'Water plants' })
  await planner.op('add_to_day_list', { task_id: task.id, day: iso(day + 1) })
  await openDay(page)
  await button(page, 'New task').click()
  await button(page, 'Existing task').click()
  await page.getByRole('combobox', { name: 'Existing task' }).selectOption(task.id)
  const repeat = page.getByLabel('Repeat on Day list')
  await repeat.selectOption('daily')
  const add = button(page.getByRole('dialog'), 'Add')
  await expect(add).toBeDisabled()
  await expect(page.getByRole('dialog')).toContainText('Already on the')
  await repeat.selectOption('monthly')
  await add.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const [result] = (await planner.state()).items
  expect(result.plans).toHaveLength(2)
  expect(result.plans.find((p) => p.repeat)).toMatchObject({ day: iso(day), repeat: 'monthly', start: null })
})

test('a new weekly Day rule with a clock can split into a daily rule and stop on one side', async ({
  page,
  planner,
}) => {
  const day = today()
  const title = 'Take recycling out'
  const list_id = (await planner.state()).lists[0].id
  const task = await planner.op('create_task', { list_id, title })
  const entry = await planner.op('add_to_day_list', { task_id: task.id, day: iso(day - 7), repeat: 'weekly' })
  await openDay(page)
  const open = async () => {
    await button(page.locator('.agendaTask'), title).click()
    await button(page, 'Show Planned work').click()
  }
  await open()
  const repeat = page.getByLabel('Repeat on Day list')
  await repeat.selectOption('daily')
  await page.getByLabel('Day list reminder').fill('09:35')
  await button(page, 'Save').click()
  await expect(button(page, 'This occurrence')).toHaveCount(0)
  await button(page, 'This and future occurrences').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const [taskAfterSplit] = (await planner.state()).items
  expect(taskAfterSplit.plans.find((p) => p.id === entry.id)).toMatchObject({
    repeat: 'weekly',
    until: iso(day - 1),
    alert: '',
  })
  expect(taskAfterSplit.plans.find((p) => p.id !== entry.id)).toMatchObject({
    repeat: 'daily',
    day: iso(day),
    alert: '09:35',
  })

  await button(page, 'Next day').click()
  await open()
  await repeat.selectOption('')
  await button(page, 'Save').click()
  await button(page, 'This and future occurrences').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const [afterStop] = (await planner.state()).items
  expect(afterStop.plans).toHaveLength(3)
  expect(afterStop.plans.find((p) => p.repeat === 'daily')).toMatchObject({ until: iso(day) })
  expect(afterStop.plans.find((p) => !p.repeat)).toMatchObject({ day: iso(day + 1), alert: '09:35' })
  await button(page, 'Next day').click()
  await expect(page.locator('.agendaTask')).toHaveCount(0)
})

test('scheduling a single Day occurrence keeps its clock and leaves the remaining dates untimed', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const title = 'Wash dog'
  const task = await planner.op('create_task', { list_id, title })
  const entry = await planner.op('add_to_day_list', { task_id: task.id, day: iso(day - 1), repeat: 'daily' })
  await planner.op('set_reminder', {
    id: entry.id,
    expected_revision: entry.revision,
    source: 'plan',
    occurrence: iso(day),
    scope: 'all',
    clock: '09:00',
  })
  await openDay(page)
  await button(page.locator('.agendaTask'), title).click()
  await button(page, 'Show Planned work').click()
  await page.getByRole('combobox', { name: 'Placement', exact: true }).selectOption('slot')
  await page.getByLabel('Starts', { exact: true }).fill('10:45')
  await button(page, 'Save').click()
  await button(page, 'This occurrence').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.agendaTitle')).toHaveText(title)
  const [saved] = (await planner.state()).items
  expect(saved.plans.find((p) => p.repeat)).toMatchObject({
    start: null,
    repeat: 'daily',
    alert: '09:00',
    skip: [iso(day)],
  })
  expect(saved.plans.find((p) => !p.repeat)).toMatchObject({ start: 645, day: iso(day), carry: '09:00' })
  await button(page, 'Next day').click()
  await expect(page.locator('.agendaTask').getByTitle('Day list reminder')).toHaveText('9 AM')
})

test('reordering, skipping and checking Day entries act on independent dates even on a task with a deadline', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  for (const title of ['Clean bowl', 'Change water']) {
    const task = await planner.op('create_task', { list_id, title })
    await planner.op('add_to_day_list', { task_id: task.id, day: iso(day - 2), repeat: 'daily' })
  }
  const water = async () => (await planner.state()).items.find((i) => i.title === 'Change water')!
  const original = await water()
  await planner.op('set_due_date', {
    id: original.id,
    expected_revision: original.revision,
    due: iso(day),
    due_repeat: { every: 'weekly' },
  })
  await openDay(page)
  const titles = page.locator('.agendaTask .listTitle')
  await expect(titles).toHaveText(['Clean bowl', 'Change water'])
  await titles.last().press('Alt+ArrowUp')
  await expect(titles).toHaveText(['Change water', 'Clean bowl'])
  await button(page, 'Complete Change water').click()
  await expect(titles).toHaveText(['Clean bowl'])
  const task = await water()
  expect(task).toMatchObject({ done: false, due: iso(day), due_repeat: { every: 'weekly' }, completions: [] })
  expect(task.plans.find((p) => p.routine)).toMatchObject({ day: iso(day), finished: true })
  await button(page, 'Remove from Today · Clean bowl').click()
  await button(page, 'This occurrence').click()
  await expect(titles).toHaveCount(0)
  await button(page, 'Next day').click()
  await expect(titles).toHaveText(['Clean bowl', 'Change water'])
})

test('a clock change follows the edited cadence even when its first date was already checked', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const title = 'Replace filter'
  const { id } = await planner.op('create_task', { title, list_id })
  const entry = await planner.op('add_to_day_list', { task_id: id, day: iso(day - 8), repeat: 'daily' })
  await planner.op('finish_day_entry', {
    id: entry.id,
    expected_revision: entry.revision,
    occurrence: iso(day - 8),
  })
  await openDay(page)
  await button(page.locator('.agendaTask'), title).click()
  await button(page, 'Show Planned work').click()
  await page.getByLabel('Repeat on Day list').selectOption('weekly')
  await page.getByLabel('Day list reminder').fill('08:40')
  await button(page, 'Save').click()
  await button(page, 'Entire series').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const [task] = (await planner.state()).items
  expect(task.plans.find((p) => p.repeat)).toMatchObject({
    repeat: 'weekly',
    day: iso(day - 8),
    skip: [iso(day - 8)],
    alert: '08:40',
  })
  expect(task.plans.find((p) => p.routine)).toMatchObject({ day: iso(day - 8), finished: true })
  await button(page, 'Previous day').click()
  await expect(page.locator('.agendaTask').getByTitle('Day list reminder')).toHaveText('8:40 AM')
})
