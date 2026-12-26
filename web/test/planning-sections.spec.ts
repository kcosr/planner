import type { Locator, Page } from '@playwright/test'
import { iso } from '../src/calendar'
import { chooseView, expect, test, type Planner } from './fixture'

const day = (n = 0) => iso(Math.floor(Date.now() / 86400000) + n)
const button = (root: Locator | Page, name: string) => root.getByRole('button', { name, exact: true })
const dayTab = (page: Page) => button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
async function create(planner: Planner, title: string, due?: number, extra = {}) {
  const list_id = (await planner.state()).lists[0].id
  return (await planner.op('create_task', { title, list_id, due: due == null ? undefined : day(due), ...extra }))
    .id as string
}

test('Due and Overdue are suggestions. Their footer adds only that section, with one Undo and no deadline changes', async ({
  page,
  planner,
}) => {
  const later = await create(planner, 'Permit', -1)
  const oldest = await create(planner, 'Electricity', -4)
  const first = await create(planner, 'Expenses', 0)
  const second = await create(planner, 'Books', 0)
  const planned = await create(planner, 'Water bill', 0)
  await planner.op('add_to_day_list', { task_id: planned, day: day() })
  await dayTab(page)
  const agenda = page.locator('.agendaTask')
  await expect(agenda).toHaveCount(1)
  await expect(agenda).toContainText('Due today')
  const overdue = page.locator('.planningSection.overdue')
  const due = page.locator('.planningSection.due')
  await expect(page.locator('.planningFooter')).toHaveCount(0)
  await button(page, 'Overdue (2)').click()
  await expect(overdue.locator('.listTitle')).toHaveText(['Electricity', 'Permit'])
  await button(page, 'Due today (2)').click()
  await button(due, 'Add all to today').click()
  await expect(agenda).toHaveCount(3)
  await expect(due).toHaveCount(0)
  await expect(overdue.locator('.planningRow')).toHaveCount(2)
  const state = (await planner.state()).items
  for (const id of [first, second])
    expect(state.find((i) => i.id === id)).toMatchObject({ due: day(), plans: [{ day: day(), start: null }] })
  await button(page, 'Undo last change').click()
  await expect(agenda).toHaveCount(1)
  await expect(due.locator('.planningRow')).toHaveCount(2)
  await button(overdue, 'Add all to today').click()
  const warning = page.getByRole('dialog')
  await expect(warning).toContainText('2 of 2 tasks')
  await button(warning, 'Keep deadline and continue').click()
  await expect(agenda).toHaveCount(3)
  const saved = (await planner.state()).items
  expect(saved.find((i) => i.id === oldest)).toMatchObject({ due: day(-4), plans: [{ day: day() }] })
  expect(saved.find((i) => i.id === later)).toMatchObject({ due: day(-1), plans: [{ day: day() }] })
  await page.reload()
  await expect(button(page, 'Due today (2)')).toHaveAttribute('aria-expanded', 'true')
  await button(due, 'Complete Expenses').click()
  await expect(button(page, 'Due today (1)')).toBeVisible()
  expect((await planner.state()).items.find((i) => i.id === first)).toMatchObject({ done: true, plans: [] })
})

test('Missed wins when also due. Move all warns before converting a session and keeps earlier and future work', async ({
  page,
  planner,
}) => {
  const id = await create(planner, 'Call', 0)
  const other = await create(planner, 'Sweep')
  for (const [task_id, date] of [
    [id, -3],
    [other, -1],
  ] as const)
    await planner.op('add_to_day_list', { task_id, day: day(date) })
  const block = await planner.op('schedule_session', { task_id: id, day: day(-1), start: '10:00' })
  await planner.op('set_reminder', {
    source: 'plan',
    id: block.id,
    expected_revision: block.revision,
    minutes_before: [15],
  })
  await planner.op('schedule_session', { task_id: other, day: day(2), start: '14:00' })
  await dayTab(page)
  await expect(page.locator('.planningToggle')).toHaveCount(1)
  await button(page, 'Missed (2)').click()
  await expect(page.locator('.planningRow').filter({ hasText: 'Call' })).toContainText('Due today')
  await button(page, 'Move all to today').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('session alerts')
  await button(dialog, 'Cancel').click()
  await expect(button(page, 'Missed (2)')).toBeVisible()
  await button(page, 'Move all to today').click()
  await button(dialog, 'Move to Day list').click()
  await expect(page.locator('.agendaTask')).toHaveCount(2)
  await expect(page.locator('.planningToggle')).toHaveCount(0)
  const state = (await planner.state()).items
  expect(
    state
      .find((i) => i.id === id)
      ?.plans.map((p) => p.day)
      .sort(),
  ).toEqual([day(-3), day()])
  expect(
    state
      .find((i) => i.id === other)
      ?.plans.map((p) => p.day)
      .sort(),
  ).toEqual([day(), day(2)])
  await button(page, 'Undo last change').click()
  await expect(button(page, 'Missed (2)')).toBeVisible()
  expect(
    (await planner.state()).items.find((i) => i.id === id)?.plans.find((p) => p.id === block.id),
  ).toMatchObject({ day: day(-1), start: 600 })
})

test('Only the selected date’s deadlines appear away from Today, including calendar repeats', async ({
  page,
  planner,
}) => {
  const id = await create(planner, 'Return form', 0, { due_repeat: { every: 'daily' } })
  await create(planner, 'Late', -3)
  await planner.op('add_to_day_list', { task_id: await create(planner, 'Missed'), day: day(-1) })
  await dayTab(page)
  await expect(page.locator('.planningToggle')).toHaveCount(3)
  await button(page, 'Next day').click()
  await expect(page.locator('.planningToggle')).toHaveCount(1)
  await button(page, 'Due tomorrow (1)').click()
  await button(page, 'Add to tomorrow').click()
  await expect(page.getByRole('dialog')).toContainText('still has an open deadline on')
  await button(page, 'Keep deadline and continue').click()
  await expect(page.locator('.agendaTask')).toContainText('Return form')
  expect((await planner.state()).items.find((i) => i.id === id)).toMatchObject({
    due: day(),
    plans: [{ day: day(1) }],
  })
})

test('checking a time block finishes it and checks only that date of the Day routine', async ({
  page,
  planner,
}) => {
  const task_id = await create(planner, 'Give medicine')
  await planner.op('add_to_day_list', { task_id, day: day(), repeat: 'daily' })
  await planner.op('schedule_session', { task_id, day: day(), start: '08:00' })
  await dayTab(page)
  await expect(page.locator('.agendaTask')).toHaveCount(0)
  await button(page.locator('.agendaRow'), 'Finish session · Give medicine · 8 AM').click()
  await expect(page.locator('.agendaRow')).toHaveCount(0)
  const saved = (await planner.state()).items.find((i) => i.id === task_id)!
  expect(saved.done).toBe(false)
  expect(saved.plans.find((p) => p.start === null && p.finished)).toMatchObject({ day: day(), routine: true })
  expect(saved.plans.find((p) => p.start === 480)).toMatchObject({ day: day(), finished: true })
  await button(page, 'Next day').click()
  await expect(button(page, 'Complete Give medicine')).toBeVisible()
})

test('the footer explains a task leaving a saved view after it gains a plan', async ({ page, planner }) => {
  await create(planner, 'Call client', 0)
  await planner.op('create_view', { name: 'To plan', all_lists: true, no_upcoming: true })
  await dayTab(page)
  await chooseView(page, 'To plan')
  await button(page, 'Due today (1)').click()
  await button(page, 'Add to today').click()
  await expect(page.getByText(/Hidden by To plan because it has a plan/)).toBeVisible()
  await expect(page.locator('.planningToggle')).toHaveCount(0)
})

test('an unpaid deadline survives checking a routine and only eligible rows are added', async ({
  page,
  planner,
}) => {
  for (const [title, due] of [
    ['Meter', -1],
    ['Water', 0],
  ] as const) {
    const task_id = await create(planner, title)
    await planner.op('add_to_day_list', { task_id, day: day(-2), repeat: 'daily' })
    const task = (await planner.state()).items.find((i) => i.id === task_id)!
    await planner.op('set_due_date', { id: task_id, expected_revision: task.revision, due: day(due) })
  }
  await create(planner, 'Receipt', 0)
  await dayTab(page)
  await button(page, 'Complete Meter').click()
  await button(page, 'Overdue (1)').click()
  const overdue = page.locator('.planningSection.overdue')
  await expect(overdue).toContainText('Day entry complete')
  await expect(overdue.locator('.planningGrip, .planningFooter')).toHaveCount(0)
  await button(page, 'Complete Water').click()
  await button(page, 'Due today (2)').click()
  const due = page.locator('.planningSection.due')
  await expect(due.locator('.planningGrip')).toHaveCount(1)
  await button(due, 'Add to today').click()
  await expect(button(page, 'Due today (1)')).toBeVisible()
  await expect(due.locator('.listTitle')).toHaveText('Water')
  await expect(due.locator('.planningFooter')).toHaveCount(0)
  await expect(page.locator('.agendaTask .listTitle')).toHaveText('Receipt')
  await button(page.locator('.dayPage'), 'All').click()
  await expect(page.locator('.planningSection')).toHaveCount(0)
  await expect(page.locator('.agendaTask')).toHaveCount(3)
  const state = (await planner.state()).items
  for (const title of ['Water', 'Meter']) {
    const item = state.find((i) => i.title === title)!
    expect(item.done).toBe(false)
    expect(item.due).toBe(day(title === 'Meter' ? -1 : 0))
    expect(item.plans.filter((p) => p.day === day())).toMatchObject([{ finished: true }])
  }
})

test('keyboard focus follows remaining suggestions and returns to the date after the last one', async ({
  page,
  planner,
}) => {
  await create(planner, 'First', 0)
  await create(planner, 'Second', 0)
  await planner.op('add_to_day_list', { task_id: await create(planner, 'Move me'), day: day(-1) })
  await dayTab(page)
  await button(page, 'Due today (2)').click()
  const titles = page.locator('.planningRow .listTitle')
  await titles.first().press('Space')
  await expect(titles).toHaveCount(1)
  await expect(titles).toBeFocused()
  await button(page, 'Add to today').press('Enter')
  const missed = button(page, 'Missed (1)')
  await expect(missed).toBeFocused()
  await missed.press('Enter')
  await button(page, 'Move to today').press('Enter')
  await expect(page.locator('.dayStepper h1 button')).toBeFocused()
})

test('historical deadlines can be inspected without planning work in the past', async ({ page, planner }) => {
  await create(planner, 'Receipt', -1)
  await dayTab(page)
  await button(page, 'Previous day').click()
  await button(page, 'Due yesterday (1)').click()
  await expect(page.locator('.planningRow')).toHaveCount(1)
  await expect(page.locator('.planningGrip,.planningFooter')).toHaveCount(0)
})

test('a remote change to a previously focused suggestion leaves the reader in place', async ({
  page,
  planner,
}) => {
  const id = await create(planner, 'Apply for permit', 0)
  await create(planner, 'Fill out form', 0)
  await dayTab(page)
  await button(page, 'Due today (2)').click()
  const title = button(page.locator('.planningSection'), 'Apply for permit')
  await title.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(title).toBeFocused()
  await title.blur()
  const item = (await planner.state()).items.find((i) => i.id === id)!
  await planner.op('complete_task', { id, expected_revision: item.revision })
  await expect(button(page, 'Due today (1)')).toBeVisible()
  await expect(page.locator('body')).toBeFocused()
})

test('T explains when a future deadline is already planned for today', async ({ page, planner }) => {
  const task_id = await create(planner, 'Apply for permit', 1)
  await planner.op('add_to_day_list', { task_id, day: day() })
  await dayTab(page)
  await button(page, 'Next day').click()
  await button(page, 'Due tomorrow (1)').click()
  await page.locator('.planningRow .listTitle').press('t')
  await expect(page.getByText('Already planned', { exact: true })).toBeVisible()
  expect((await planner.state()).items[0].plans).toHaveLength(1)
})

test('the deadline confirmation restores focus to the next overdue suggestion after T', async ({
  page,
  planner,
}) => {
  await create(planner, 'Claim', -2)
  await create(planner, 'Review', -1)
  await dayTab(page)
  await button(page, 'Overdue (2)').click()
  const titles = page.locator('.planningRow .listTitle')
  await titles.first().press('t')
  await button(page, 'Keep deadline and continue').press('Enter')
  await expect(titles).toHaveText(['Review'])
  await expect(titles).toBeFocused()
})
