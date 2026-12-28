import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixture'
import { pickOption } from './picker'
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
  await pickOption(page, 'Existing task', 'Water plants · Inbox')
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

test('edited Day rules check changed dates but keep skipped and past occurrences separate', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const title = 'Water plants'
  const task = await planner.op('create_task', { list_id, title })
  const entry = await planner.op('add_to_day_list', {
    task_id: task.id,
    day: iso(day - 7),
    repeat: 'weekly',
    until: iso(day + 7),
  })
  await planner.op('finish_day_entry', {
    id: entry.id,
    expected_revision: entry.revision,
    occurrence: iso(day + 7),
  })
  for (const offset of [-1, 2, 14])
    await planner.op('add_to_day_list', { task_id: task.id, day: iso(day + offset) })
  await openDay(page)
  await button(page.locator('.agendaTask'), title).click()
  await button(page, 'Show Planned work').click()
  const repeat = page.getByLabel('Repeat on Day list')
  const end = page.getByLabel('Repeat until')
  const save = button(page, 'Save')
  await end.fill(iso(day + 15))
  await expect(save).toBeDisabled()
  await expect(page.getByRole('dialog')).toContainText('Already on the')
  await end.fill(iso(day + 8))
  await expect(save).toBeEnabled()
  await repeat.selectOption('daily')
  await expect(save).toBeDisabled()
  await expect(page.getByRole('dialog')).toContainText('Already on the')
  // Yesterday conflicts only with Entire series. Editing from today is valid.
  await end.fill(iso(day + 1))
  await save.click()
  await expect(button(page, 'Entire series')).toBeDisabled()
  await expect(page.getByText(/Already on the Day list for/)).toBeVisible()
  await button(page, 'This and future occurrences').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const [saved] = (await planner.state()).items
  expect(saved.plans.find((p) => p.repeat === 'daily')).toMatchObject({ day: iso(day), until: iso(day + 1) })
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
  await expect(button(page, 'This and future occurrences')).toBeVisible()
  await expect(button(page, 'Entire series')).toHaveCount(0)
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

test('Day and Calendar order the same routine independently by date without splitting the series', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const defaults = ['Breakfast', 'Dishes', 'Laundry']
  for (const title of defaults) {
    const task = await planner.op('create_task', { list_id, title })
    await planner.op('add_to_day_list', { task_id: task.id, day: iso(day - 1), repeat: 'daily' })
  }
  const dishes = async () => (await planner.state()).items.find((i) => i.title === 'Dishes')!.plans
  const [{ id, order }] = await dishes()
  await openDay(page)
  const rows = page.locator('.agendaTask .listTitle')
  await expect(rows).toHaveText(defaults)
  await rows.nth(1).press('Alt+ArrowUp')
  const first = ['Dishes', 'Breakfast', 'Laundry']
  await expect(rows).toHaveText(first)
  await expect(page.locator('.agendaTask .routineMark')).toHaveText(['Daily', 'Daily', 'Daily'])
  expect(await dishes()).toMatchObject([{ id, order, repeat: 'daily', skip: [] }])

  await button(page.getByRole('navigation', { name: 'Main' }), 'Calendar').click()
  await button(page.getByRole('group', { name: 'Calendar range' }), 'Day').click()
  const calendarRows = page.locator('.dayItems .taskName')
  const titles = calendarRows.locator('.clip')
  await expect(titles).toHaveText(first)
  await button(page, 'Next').click()
  await expect(titles).toHaveText(defaults)
  await calendarRows.nth(1).press('Alt+ArrowDown')
  const last = ['Breakfast', 'Laundry', 'Dishes']
  await expect(titles).toHaveText(last)
  await page.reload()
  await expect(titles).toHaveText(last)
  await button(page, 'Previous').click()
  await expect(titles).toHaveText(first)

  await openDay(page)
  await expect(rows).toHaveText(first)
  await rows.first().click()
  await button(page, 'Show Planned work').click()
  await expect(page.getByLabel('Repeat on Day list')).toHaveValue('daily')
  await page.getByLabel('Day list reminder').fill('07:30')
  await button(page, 'Save').click()
  await button(page, 'Entire series').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(rows).toHaveText(first)
  await button(page, 'Next day').click()
  await expect(rows).toHaveText(last)
  await button(page, 'Next day').click()
  await expect(rows).toHaveText(defaults)
  expect(await dishes()).toMatchObject([{ id, order, repeat: 'daily', skip: [], alert: '07:30' }])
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
  const [moved] = (await water()).plans
  const order = moved.day_orders?.[iso(day)]
  expect(order).toBeDefined()
  await button(page, 'Complete Change water').click()
  await expect(titles).toHaveText(['Clean bowl'])
  const task = await water()
  expect(task).toMatchObject({ done: false, due: iso(day), due_repeat: { every: 'weekly' }, completions: [] })
  expect(task.plans.find((p) => p.routine)).toMatchObject({ day: iso(day), finished: true, order })
  expect(task.plans.find((p) => p.id === moved.id)?.day_orders).toBeUndefined()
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

test('Missed Schedule and S edit the original Day entry and carry its reminder into the proposed block', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const title = 'Post the invitations'
  const { id } = await planner.op('create_task', { list_id, title })
  const older = await planner.op('add_to_day_list', { task_id: id, day: iso(day - 3) })
  const source = await planner.op('add_to_day_list', { task_id: id, day: iso(day - 1) })
  await planner.op('set_reminder', {
    id: source.id,
    expected_revision: source.revision,
    source: 'plan',
    clock: '15:05',
  })
  const before = (await planner.state()).items[0]
  await page.clock.setFixedTime(new Date(iso(day) + 'T10:01:00Z'))
  await page.reload()
  await openDay(page)
  await button(page, 'Missed (1)').click()
  const row = page.locator('.planningRow')
  const editor = page.getByRole('dialog').last()
  const schedule = async () => {
    await button(row, 'Actions for ' + title).click()
    await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click()
  }
  await schedule()
  await expect(editor.getByLabel('Planned date')).toHaveValue(iso(day))
  await expect(editor.getByLabel('Starts')).toHaveValue('10:15')
  await expect(editor.getByLabel('Kept Day list reminder')).toHaveValue('15:05')
  await button(editor, 'Cancel').click()
  await expect(editor).toHaveCount(0)

  await button(row, title).press('s')
  await expect(editor.getByLabel('Planned date')).toHaveValue(iso(day))
  await expect(editor.getByLabel('Kept Day list reminder')).toHaveValue('15:05')
  await editor.getByLabel('Starts').fill('14:20')
  await button(editor, 'Cancel').click()
  await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard changes').click()
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items[0]).toEqual(before)
  await schedule()
  await button(editor, 'Save').click()
  await expect(editor).toHaveCount(0)
  const [task] = (await planner.state()).items
  expect(task.plans).toHaveLength(2)
  expect(task.plans.find((p) => p.id === older.id)).toEqual(before.plans.find((p) => p.id === older.id))
  expect(task.plans.find((p) => p.id === source.id)).toMatchObject({
    day: iso(day),
    start: 615,
    minutes: 30,
    carry: '15:05',
    alert: '',
  })
})

test('Schedule on a timed Missed row moves the original block and keeps its length', async ({ page, planner }) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const title = 'Write agenda'
  const { id } = await planner.op('create_task', { list_id, title })
  await planner.op('schedule_session', { task_id: id, day: iso(day - 1), start: '08:00', minutes: 45 })
  const [source] = (await planner.state()).items[0].plans
  await openDay(page)
  await button(page, 'Missed (1)').click()
  await button(page.locator('.planningRow'), 'Actions for ' + title).click()
  await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click()
  const editor = page.getByRole('dialog')
  await expect(editor.getByLabel('Planned date', { exact: true })).toHaveValue(iso(day))
  await button(editor, 'Save').click()
  await expect(editor).toHaveCount(0)
  const [task] = (await planner.state()).items
  expect(task.plans).toMatchObject([{ id: source.id, day: iso(day), start: expect.any(Number), minutes: 45 }])
})

test('changing a routine reminder after its deadline does not reconfirm the unchanged schedule', async ({
  page,
  planner,
}) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const title = 'Prepare status update'
  const due = iso(day - 2)
  const task = await planner.op('create_task', { list_id, title, due })
  const start = iso(day - 3)
  await planner.op('add_to_day_list', {
    task_id: task.id,
    day: start,
    repeat: 'daily',
    confirm_past_due: { task_id: task.id, revision: task.revision, due, day: start, repeat: 'daily' },
  })
  await openDay(page)
  const row = page.locator('.agendaTask')
  const change = async (choice: string, clock: string) => {
    await button(row, title).click()
    await button(page, 'Show Planned work').click()
    await page.getByLabel('Day list reminder').fill(clock)
    await button(page, 'Save').click()
    await button(page, choice).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await change('This occurrence', '07:15')
  await expect(row.getByTitle('Day list reminder')).toHaveText('7:15 AM')
  await button(page, 'Next day').click()
  await change('This and future occurrences', '08:30')
  const [saved] = (await planner.state()).items
  expect(saved.due).toBe(due)
  expect(saved.plans.find((p) => p.day === start)).toMatchObject({
    until: iso(day),
    skip: [iso(day)],
    repeat: 'daily',
  })
  expect(saved.plans.find((p) => p.routine)).toMatchObject({ day: iso(day), alert: '07:15' })
  expect(saved.plans.find((p) => p.day === iso(day + 1))).toMatchObject({ alert: '08:30', repeat: 'daily' })

  await button(row, title).click()
  await button(page, 'Show Planned work').click()
  await page.getByRole('combobox', { name: 'Placement' }).selectOption('slot')
  await button(page, 'Save').click()
  await button(page, 'This occurrence').click()
  await expect(button(page, 'Keep deadline and continue')).toBeVisible()
  expect((await planner.state()).items[0]).toEqual(saved)
})

test('an individual routine date cannot move onto another occurrence', async ({ page, planner }) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { title: 'Water', list_id })
  await planner.op('add_to_day_list', { task_id, day: iso(day - 3), repeat: 'daily' })
  await openDay(page)
  await button(page.locator('.agendaTask'), 'Water').click()
  await button(page, 'Show Planned work').click()
  await page.getByLabel('Move to date', { exact: true }).fill(iso(day + 1))
  await button(page, 'Save').click()
  await expect(button(page, 'This occurrence')).toBeDisabled()
  await expect(page.getByText(/Already on the Day list for/)).toBeVisible()
  await expect(button(page, 'This and future occurrences')).toBeEnabled()
})

test('an edited cadence cannot leave the entire series without a single date', async ({ page, planner }) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { title: 'Water', list_id })
  const first = iso(day - 1)
  const entry = await planner.op('add_to_day_list', { task_id, day: first, repeat: 'daily', until: iso(day + 3) })
  await planner.op('finish_day_entry', { id: entry.id, expected_revision: entry.revision, occurrence: first })
  await openDay(page)
  await button(page.locator('.agendaTask'), 'Water').click()
  await button(page, 'Show Planned work').click()
  await page.getByLabel('Repeat on Day list').selectOption('weekly')
  await page.getByLabel('Repeat until').fill(iso(day + 3))
  await button(page, 'Save').click()
  await expect(button(page, 'Entire series')).toBeDisabled()
  await expect(page.getByText(/No dates remain/)).toBeVisible()
  await button(page, 'This and future occurrences').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const [task] = (await planner.state()).items
  expect(task.plans.find((p) => p.repeat)).toMatchObject({ day: iso(day), repeat: 'weekly' })
})

test('shifting weekly work warns about a later clash for each scope before saving', async ({ page, planner }) => {
  const day = today()
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { title: 'Pick up groceries', list_id })
  await planner.op('add_to_day_list', { task_id, day: iso(day - 7), repeat: 'weekly' })
  await planner.op('add_to_day_list', { task_id, day: iso(day + 8) })
  await openDay(page)
  await button(page.locator('.agendaTask'), 'Pick up groceries').click()
  await button(page, 'Show Planned work').click()
  await page.getByLabel('Move to date', { exact: true }).fill(iso(day + 1))
  await button(page, 'Save').click()
  await expect(button(page, 'This and future occurrences')).toBeDisabled()
  await expect(button(page, 'Entire series')).toBeDisabled()
  await expect(button(page, 'This occurrence')).toBeEnabled()
  await button(page, 'This occurrence').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const [task] = (await planner.state()).items
  expect(task.plans).toHaveLength(3)
  expect(task.plans.find((p) => p.repeat)).toMatchObject({ skip: [iso(day)] })
})

test('a Day session checkbox finishes only its time and today’s routine, together in one Undo', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { title: 'Replace cat water', list_id })
  const day = iso(today() - 1)
  await planner.op('add_to_day_list', { task_id, day: iso(today() - 2), repeat: 'daily' })
  await planner.op('schedule_session', {
    task_id,
    day: iso(today() - 2),
    start: '09:34',
    minutes: 1,
    repeat: 'daily',
  })
  await planner.op('schedule_session', { task_id, day, start: '13:00', minutes: 15 })
  const state = async () => (await planner.state()).items.find((i) => i.id === task_id)!
  await page.setViewportSize({ width: 384, height: 800 })
  await openDay(page)
  await button(page, 'Previous day').click()
  const check = button(page, 'Finish session · Replace cat water · 9:34 AM')
  const other = button(page, 'Finish session · Replace cat water · 1 PM')
  await check.click()
  await expect(check).toHaveCount(0)
  await expect(other).toBeVisible()
  const saved = await state()
  expect(saved.done).toBe(false)
  expect(saved.plans.filter((p) => p.finished)).toHaveLength(2)
  expect(saved.plans.filter((p) => p.repeat).map((p) => p.skip)).toEqual([[day], [day]])
  expect(saved.plans.filter((p) => p.finished).every((p) => p.day === day)).toBe(true)
  const query = async (status: string) =>
    (await planner.op('query_view', { layout: 'agenda', date: day, status })).rows
  expect(await query('completed')).toMatchObject([
    { done: true, schedule: { finished: true, missed: false, start: '09:34' } },
  ])
  expect(await query('open')).toMatchObject([
    { done: false, schedule: { finished: false, missed: true, start: '13:00' } },
  ])
  await button(page, 'Undo last change').click()
  await expect(check).toBeVisible()
  expect((await state()).plans.filter((p) => p.finished)).toHaveLength(0)
  await check.click()
  await expect(check).toHaveCount(0)
  await button(page, 'Done').click()
  await button(page, 'Reopen session · Replace cat water · 9:34 AM').click()
  await button(page, 'Open').click()
  await expect(check).toBeVisible()
  expect((await state()).plans.filter((p) => p.finished)).toMatchObject([{ start: null, day }])
  // A previously checked routine must not obscure or toggle either session.
  await check.click()
  await expect(check).toHaveCount(0)
  await expect(other).toBeVisible()
  expect((await state()).plans.filter((p) => p.finished)).toHaveLength(2)
  await button(page, 'Next day').click()
  await expect(check).toBeVisible()
})
