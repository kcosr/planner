import type { Locator, Page } from '@playwright/test'
import { iso, monday } from '../src/calendar'
import { expect, test } from './fixture'

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name)
const action = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true })

test('Week moves a routine in the chosen column and Day can undo that move', async ({ page, planner }) => {
  const today = Math.floor(Date.now() / 86400000)
  // Pick an adjacent column in this week, including when today is Sunday.
  const other = today === monday(today) + 6 ? today - 1 : today + 1
  const list_id = (await planner.state()).lists[0].id
  const usual = ['Breakfast', 'Laundry', 'Dishes']
  for (const title of usual) {
    const { id } = await planner.op('create_task', { list_id, title })
    await planner.op('add_to_day_list', { task_id: id, day: iso(monday(today)), repeat: 'daily' })
  }

  await tab(page, 'Calendar').click()
  await button(page, 'Week').click()
  await expect(page.locator('.dayHead.selected')).toHaveAttribute('data-day', String(today))
  const column = page.locator(`.dayTasks[data-day="${other}"]`)
  const titles = column.locator('.taskName .clip')
  await expect(titles).toHaveText(usual)
  await button(column, 'Actions for Dishes').click()
  await expect(action(page, 'Move to bottom')).toBeDisabled()
  await action(page, 'Move to top').click()

  const moved = ['Dishes', 'Breakfast', 'Laundry']
  await expect(titles).toHaveText(moved)
  await expect(page.locator('.dayTasks.today .taskName .clip')).toHaveText(usual)
  await tab(page, 'Day').click()
  await button(page, other > today ? 'Next day' : 'Previous day').click()
  const rows = page.locator('.agendaTask .listTitle')
  await expect(rows).toHaveText(moved)
  await button(page, 'Undo last change').click()
  await expect(rows).toHaveText(usual)
})

test('Calendar only orders open Day entries and omits moves on a session or lone row', async ({
  page,
  planner,
}) => {
  const day = iso(Math.floor(Date.now() / 86400000))
  const list_id = (await planner.state()).lists[0].id
  const first = await planner.op('create_task', { list_id, title: 'Prepare lunch' })
  await planner.op('add_to_day_list', { task_id: first.id, day })
  const routine = await planner.op('create_task', { list_id, title: 'Water plants' })
  const entry = await planner.op('add_to_day_list', { task_id: routine.id, day, repeat: 'daily' })
  await planner.op('finish_day_entry', { id: entry.id, expected_revision: entry.revision, occurrence: day })
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Read report' })
  await planner.op('add_to_day_list', { task_id, day })
  await planner.op('schedule_session', { task_id, day, start: '10:00', minutes: 60 })

  await tab(page, 'Calendar').click()
  await button(page.getByRole('group', { name: 'Calendar range' }), 'Day').click()
  await button(page, 'Day list').click()
  const titles = page.locator('.dayItems .taskName .clip')
  await expect(titles).toHaveText(['Prepare lunch', 'Read report'])
  await expect(page.locator('.planTools .count')).toHaveText('2 open')
  // An already checked routine between these two must not consume an arrow press.
  await page.locator('.dayItems .taskName').last().press('Alt+ArrowUp')
  await expect(titles).toHaveText(['Read report', 'Prepare lunch'])
  await button(page, 'Actions for Read report').click()
  await expect(action(page, 'Move to top')).toBeDisabled()
  await action(page, 'Move to bottom').click()
  await expect(titles).toHaveText(['Prepare lunch', 'Read report'])
  await button(page, 'Complete Prepare lunch').click()
  await expect(titles).toHaveText(['Read report'])
  await expect(page.locator('.dayItems .taskName')).toBeFocused()
  await expect(page.locator('.planTools .count')).toHaveText('1 open')

  const moves = page.getByRole('menuitem', { name: /^Move to (top|bottom)$/ })
  await button(page, 'Actions for Read report').click()
  await expect(action(page, 'Edit task and tags')).toBeVisible()
  await expect(moves).toHaveCount(0)
  await page.keyboard.press('Escape')
  await button(page, 'Both').click()
  await expect(titles).toHaveCount(0)
  await button(page, 'Actions for Read report · 10 AM').click()
  await expect(action(page, 'Edit session')).toBeVisible()
  await expect(moves).toHaveCount(0)
  await page.keyboard.press('Escape')
  await button(page, 'Day list').click()
  await expect(titles).toHaveText(['Read report'])
  await page.locator('.dayItems .taskName').press('Space')
  await expect(titles).toHaveCount(0)
  await expect(page.locator('.dayItems button')).toBeFocused()
  await button(page, 'Both').click()
  await expect(page.locator('.blockItem')).toHaveClass(/finished/)
  await button(page, 'Undo last change').click()
  await expect(page.locator('.blockItem')).not.toHaveClass(/finished/)
  await expect(titles).toHaveCount(0)
  await button(page, 'Next').click()
  await expect(titles).toHaveText(['Water plants'])
  await button(page, 'Actions for Water plants').click()
  await expect(action(page, 'Edit task and tags')).toBeVisible()
  await expect(moves).toHaveCount(0)
})
