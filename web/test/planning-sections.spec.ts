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
  await button(page, 'Keep deadline and continue').click()
  await expect(page.locator('.agendaTask')).toContainText('Return form')
  expect((await planner.state()).items.find((i) => i.id === id)).toMatchObject({
    due: day(),
    plans: [{ day: day(1) }],
  })
})

test('a time block showing the repeating Day entry checks only that date', async ({ page, planner }) => {
  const task_id = await create(planner, 'Give medicine')
  await planner.op('add_to_day_list', { task_id, day: day(), repeat: 'daily' })
  await planner.op('schedule_session', { task_id, day: day(), start: '08:00' })
  await dayTab(page)
  await expect(page.locator('.agendaTask')).toHaveCount(0)
  await button(page.locator('.agendaRow'), 'Complete Give medicine').click()
  await expect(page.locator('.agendaRow')).toHaveCount(0)
  const saved = (await planner.state()).items.find((i) => i.id === task_id)!
  expect(saved.done).toBe(false)
  expect(saved.plans.find((p) => p.start === null && p.finished)).toMatchObject({ day: day(), routine: true })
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
