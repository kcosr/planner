import type { Locator, Page } from '@playwright/test'
import { iso } from '../src/calendar'
import { expect, test, type Planner } from './fixture'

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name)
const finder = (page: Page) => page.getByRole('dialog', { name: 'Search everywhere' })

async function daily(page: Page, planner: Planner, offset = -1) {
  const today = Math.floor(Date.now() / 86400000)
  const [{ id: list_id }] = (await planner.state()).lists
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Water daisies' })
  const { id, revision } = await planner.op('add_to_day_list', {
    task_id,
    day: iso(today + offset),
    repeat: 'daily',
  })
  await tab(page, 'Day').click()
  await button(page, 'All').click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText('Water daisies')
  return { id, expected_revision: revision, occurrence: iso(today) }
}

test('the focused Day entry has its own check and search status, while Lists completes the task', async ({
  page,
  planner,
}) => {
  await daily(page, planner)
  const row = page.locator('.agendaTask .listTitle')
  const search = finder(page)
  await row.press('Control+k')
  await expect(search.getByRole('option', { name: /^Complete task/ })).toHaveCount(0)
  await search.getByRole('option', { name: /^Complete Day entry.*Water daisies.*Today/ }).click()
  await expect(page.locator('.agendaTask.checked')).toHaveCount(1)
  expect((await planner.state()).items[0].done).toBe(false)

  await row.press('Control+k')
  await button(search, 'Calendar').click()
  const query = search.getByRole('combobox')
  const result = search.getByRole('option')
  await query.fill('Water done')
  await expect(result).toHaveCount(1)
  await expect(result).toContainText('Today · Day list · Completed')
  await query.fill('Water open')
  await expect(result).toHaveCount(1)
  await expect(result).toContainText('Tomorrow · Day list')
  await query.fill('Reopen')
  await button(search, 'Commands').click()
  await search.getByRole('option', { name: /^Reopen Day entry/ }).click()
  await expect(page.locator('.agendaTask:not(.checked)')).toHaveCount(1)
  await tab(page, 'Lists').click()
  await page.locator('.listTask .listTitle').press('Control+k')
  await search.getByRole('option', { name: /^Complete task/ }).click()
  await expect(search).toHaveCount(0)
  expect((await planner.state()).items[0].done).toBe(true)
})

for (const change of ['detached', 'stopped'])
  test(
    'a remotely ' + change + ' repeat cannot turn a Day command into whole-task completion',
    async ({ page, planner }) => {
      const target = await daily(page, planner, 0)
      await page.locator('.agendaTask .listTitle').press('Control+k')
      const search = finder(page)
      await button(search, 'Commands').click()
      await search.getByRole('combobox').fill('Complete')
      await expect(search.getByRole('option', { name: /^Complete Day entry/ })).toHaveCount(1)
      if (change === 'detached') {
        await planner.op('finish_day_entry', target)
        await expect(page.locator('.agendaTask.checked')).toHaveCount(1)
      } else {
        await planner.op('delete_recurrence', { id: target.id, expected_revision: target.expected_revision })
        await expect(page.locator('.agendaTask .routineMark')).toHaveCount(0)
      }
      await expect(search.getByRole('option')).toHaveCount(0)
      await search.getByRole('combobox').press('Enter')
      await expect(search).toBeVisible()
      expect((await planner.state()).items[0].done).toBe(false)
    },
  )

test('a past detached reminder does not replace the next date in a search result', async ({ page, planner }) => {
  const target = await daily(page, planner)
  const yesterday = iso(Math.floor(Date.now() / 86400000) - 1)
  await planner.op('set_reminder', {
    ...target,
    occurrence: yesterday,
    source: 'plan',
    scope: 'once',
    clock: '09:15',
  })
  await button(page, 'Previous day').click()
  await expect(page.locator('.agendaTask .routineMark')).toHaveText('Routine')
  await button(page, 'Search').click()
  const search = finder(page)
  await button(search, 'Tasks').click()
  await search.getByRole('combobox').fill('Water')
  await expect(search.getByRole('option')).toContainText('Inbox · Today · Day list')
})

test('a projected deadline in Search keeps its date and completion warning until the suggestion changes', async ({
  page,
  planner,
}) => {
  const today = Math.floor(Date.now() / 86400000)
  const [{ id: list_id }] = (await planner.state()).lists
  const { id, revision } = await planner.op('create_task', {
    list_id,
    title: 'Return form',
    due: iso(today),
    due_repeat: { every: 'daily' },
  })
  await tab(page, 'Day').click()
  await button(page, 'Next day').click()
  await button(page, 'Due tomorrow (1)').click()
  await page.locator('.planningRow .listTitle').press('Control+k')
  const search = finder(page)
  await expect(search.getByRole('option', { name: /^Add to Tomorrow/ })).toBeVisible()
  await expect(search.getByRole('option', { name: /^Select tasks/ })).toHaveCount(0)
  await search.getByRole('option', { name: /^Complete task/ }).click()
  const warning = page.getByRole('dialog', { name: 'Complete the current deadline?' })
  await button(warning, 'Cancel').click()
  expect((await planner.state()).items[0].due).toBe(iso(today))
  await planner.op('set_due_date', { id, expected_revision: revision, due: iso(today + 2) })
  await expect(page.locator('.planningRow')).toHaveCount(0)
  await expect(search).toBeVisible()
  await expect(search.getByRole('option', { name: /^Complete task|^Add to Tomorrow/ })).toHaveCount(0)
})

test('Search moves only the suggested missed Day entry instead of adding another', async ({ page, planner }) => {
  const today = Math.floor(Date.now() / 86400000)
  const [{ id: list_id }] = (await planner.state()).lists
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Sweep' })
  const { id } = await planner.op('add_to_day_list', { task_id, day: iso(today - 1) })
  await planner.op('add_to_day_list', { task_id, day: iso(today - 3) })
  await tab(page, 'Day').click()
  await button(page, 'Missed (1)').click()
  await page.locator('.planningRow .listTitle').press('Control+k')
  const search = finder(page)
  await expect(search.getByRole('option', { name: /^Reschedule/ })).toBeVisible()
  await expect(search.getByRole('option', { name: /^Add to Today/ })).toHaveCount(0)
  await search.getByRole('option', { name: /^Move to Today/ }).click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText('Sweep')
  const plans = (await planner.state()).items[0].plans
  expect(plans).toHaveLength(2)
  expect(plans.find((p) => p.id === id)?.day).toBe(iso(today))
  expect(plans.find((p) => p.id !== id)?.day).toBe(iso(today - 3))
})

test('a past deadline suggests Today, while a checked routine leaves only the deadline to complete', async ({
  page,
  planner,
}) => {
  const today = Math.floor(Date.now() / 86400000)
  const [{ id: list_id }] = (await planner.state()).lists
  const due = iso(today - 1)
  const task = await planner.op('create_task', { list_id, title: 'Check mailbox', due })
  await tab(page, 'Day').click()
  await button(page, 'Previous day').click()
  await button(page, 'Due yesterday (1)').click()
  const row = page.locator('.planningRow .listTitle')
  const search = finder(page)
  await row.press('Control+k')
  await expect(search.getByRole('option', { name: /^Add to Today/ })).toBeVisible()
  await page.keyboard.press('Escape')
  const { id, revision } = await planner.op('add_to_day_list', {
    task_id: task.id,
    day: iso(today),
    repeat: 'daily',
    confirm_past_due: { task_id: task.id, revision: task.revision, due, day: iso(today), repeat: 'daily' },
  })
  await planner.op('finish_day_entry', { id, expected_revision: revision, occurrence: iso(today) })
  await button(page, 'Next day').click()
  await button(page, 'Overdue (1)').click()
  await row.press('Control+k')
  await expect(search.getByRole('option', { name: /^Complete task/ })).toBeVisible()
  await expect(
    search.getByRole('option', { name: /^(Add to Today|Remove from Today|Reopen Day entry)/ }),
  ).toHaveCount(0)
})
