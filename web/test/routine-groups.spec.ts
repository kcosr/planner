import type { Locator, Page } from '@playwright/test'
import { iso } from '../src/calendar'
import { expect, test, type Planner } from './fixture'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const tab = (p: Page, name: string) => button(p.getByRole('navigation', { name: 'Main' }), name)
const bar = (p: Page) => p.getByRole('toolbar', { name: 'Selected tasks' })
const date = (offset: number) => iso(Math.floor(Date.now() / 86400000) + offset)
const task = async (planner: Planner, title: string) =>
  (await planner.state()).items.find((i) => i.title === title)!

async function seed(planner: Planner, title: string, repeat?: 'daily' | 'weekly', deadline = false) {
  const list_id = (await planner.state()).lists[0].id
  const { id } = await planner.op('create_task', {
    list_id,
    title,
    ...(deadline && { due: date(7), due_repeat: { every: 'weekly' } }),
  })
  await planner.op('add_to_day_list', {
    task_id: id,
    day: date(repeat ? -7 : 0),
    repeat,
    ...(deadline && repeat && { until: date(7) }),
  })
}

async function selectAll(page: Page, count: number) {
  const rows = page.locator(':is(.agendaTask, .listTask) .listTitle')
  await expect(rows).toHaveCount(count)
  await rows.first().press('x')
  await page.keyboard.press('Control+a')
  await expect(bar(page)).toContainText(count + ' selected')
}

test('Day checks and reopens only the selected date, even when the task also has a repeating deadline', async ({
  page,
  planner,
}) => {
  await seed(planner, 'Water', 'daily', true)
  await seed(planner, 'Milk')
  const before = await task(planner, 'Water')
  const [series] = before.plans
  await tab(page, 'Day').click()
  await button(page, 'All').click()
  await selectAll(page, 2)
  const sending = page.waitForRequest('**/api/batch')
  await button(bar(page), 'Complete').click()
  const batch = (await sending).postDataJSON()
  expect(batch.guard).toContainEqual({ id: before.id, revision: before.revision })
  expect(batch.steps).toContainEqual({
    name: 'finish_day_entry',
    arguments: {
      id: series.id,
      expected_revision: series.revision,
      occurrence: date(0),
      exception_id: expect.any(String),
    },
  })
  await expect(page.locator('.toast')).toHaveText('1 task and 1 Day entry completed')
  expect((await task(planner, 'Milk')).done).toBe(true)
  const checked = await task(planner, 'Water')
  expect(checked).toMatchObject({ done: false, due: before.due, completions: [] })
  expect(checked.plans).toHaveLength(2)
  expect(checked.plans.find((p) => p.id === series.id)).toMatchObject({ skip: [date(0)], finished: false })
  const entry = checked.plans.find((p) => p.routine)!
  expect(entry).toMatchObject({ day: date(0), finished: true })
  await selectAll(page, 2)
  await button(bar(page), 'Reopen').click()
  await expect(page.locator('.toast')).toHaveText('1 task and 1 Day entry reopened')
  const reopened = await task(planner, 'Water')
  expect(reopened.plans).toHaveLength(2)
  expect(reopened.plans.find((p) => p.id === entry.id)).toMatchObject({ day: date(0), finished: false })
  expect(reopened).toMatchObject({ done: false, due: before.due, completions: [] })
  await button(page, 'Undo last change').click()
  await expect(page.locator('.agendaTask.checked')).toHaveCount(2)
  await button(page, 'Next day').click()
  await expect(page.locator('.agendaTask:not(.checked) .listTitle')).toHaveText(['Water'])
})

test('a mixed Day review distinguishes a repeating Day entry from a repeating deadline', async ({
  page,
  planner,
}) => {
  await seed(planner, 'Water', 'daily')
  await seed(planner, 'Bill', undefined, true)
  await tab(page, 'Day').click()
  await button(page, 'All').click()
  await selectAll(page, 2)
  await button(bar(page), 'Complete').click()
  const review = page.getByRole('dialog', { name: 'Complete tasks' })
  await expect(review.getByRole('checkbox', { name: 'Water' })).toHaveAccessibleDescription(
    /Complete only the .* Day entry/,
  )
  await expect(review.getByRole('checkbox', { name: 'Bill' })).toHaveAccessibleDescription(/Next due/)
  await button(review, 'Complete 2').click()
  await expect(page.locator('.agendaTask.checked')).toHaveCount(2)
  expect((await task(planner, 'Bill')).due).toBe(date(14))
  await selectAll(page, 2)
  await button(bar(page), 'Reopen').click()
  const reopen = page.getByRole('dialog', { name: 'Reopen tasks' })
  await expect(reopen.getByRole('checkbox', { name: 'Water' })).toHaveAccessibleDescription(
    /Reopen only the .* Day entry/,
  )
  await button(reopen, 'Reopen 2').click()
  await expect(page.locator('.agendaTask.checked')).toHaveCount(0)
  expect((await task(planner, 'Bill')).due).toBe(date(7))
  expect((await task(planner, 'Water')).plans.every((p) => !p.finished)).toBe(true)
})

test('moving a Day selection detaches this date only and skips covered or completed entries', async ({
  page,
  planner,
}) => {
  await seed(planner, 'Laundry', 'weekly')
  await seed(planner, 'Water', 'daily')
  await seed(planner, 'Floors', 'weekly')
  const [floors] = (await task(planner, 'Floors')).plans
  await planner.op('finish_day_entry', { id: floors.id, expected_revision: floors.revision, occurrence: date(0) })
  const before = await planner.state()
  await tab(page, 'Day').click()
  await button(page, 'All').click()
  await selectAll(page, 3)
  await button(bar(page), 'Add to day').click()
  const review = page.getByRole('dialog', { name: 'Add to day' })
  await review.getByRole('checkbox', { name: 'Remove from Today' }).check()
  await expect(review.getByRole('checkbox', { name: 'Water' })).toBeDisabled()
  await expect(review.getByRole('checkbox', { name: 'Floors' })).toBeDisabled()
  await button(review, 'Move 1 to Tomorrow').click()
  await expect(review).toHaveCount(0)
  const laundry = await task(planner, 'Laundry')
  expect(laundry.plans).toHaveLength(2)
  expect(laundry.plans.find((p) => p.repeat)).toMatchObject({ day: date(-7), repeat: 'weekly', skip: [date(0)] })
  expect(laundry.plans.find((p) => p.routine)).toMatchObject({ day: date(1), finished: false })
  for (const i of before.items.filter((i) => i.title !== 'Laundry'))
    expect(await task(planner, i.title)).toEqual(i)
})

test('Lists still completes and reopens the whole task when a Day entry repeats', async ({ page, planner }) => {
  await seed(planner, 'Water', 'daily')
  const before = await task(planner, 'Water')
  await button(page, 'All tasks').click()
  await button(page, 'All').click()
  await selectAll(page, 1)
  await button(bar(page), 'Complete').click()
  await expect(page.locator('.toast')).toHaveText('1 task completed')
  expect(await task(planner, 'Water')).toMatchObject({ done: true, plans: before.plans })
  await selectAll(page, 1)
  await button(bar(page), 'Reopen').click()
  await expect(page.locator('.toast')).toHaveText('1 task reopened')
  expect(await task(planner, 'Water')).toMatchObject({ done: false, plans: before.plans })
})
