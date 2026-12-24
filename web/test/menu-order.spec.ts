import type { Page } from '@playwright/test'
import { expect, sidebarButton, test, type Planner } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const action = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true })
const titles = (page: Page) => page.locator('.entries .listTitle')
const menu = (page: Page, title: string) => button(page, 'Actions for ' + title).click()

async function seed(planner: Planner, names: string[]) {
  const list_id = (await planner.state()).lists[0].id
  for (const title of names) await planner.op('create_task', { list_id, title })
}
async function expectNoMoves(page: Page) {
  await expect(action(page, 'Move to list')).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /^Move to (top|bottom)$/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
}

test('manual order uses visible ends, including completed rows under All, with one Undo', async ({
  page,
  planner,
}) => {
  const names = ['Before', 'Call Lee', 'Break', 'Call Mae', 'Call Jim', 'After']
  await seed(planner, names)
  await (await sidebarButton(page, 'Inbox')).click()
  await button(page, 'All').click()
  await button(page, 'Complete Call Jim').click()
  await expect(button(page, 'Reopen Call Jim')).toBeVisible()
  const search = page.getByRole('searchbox', { name: 'Filter tasks' })
  await search.fill('Call')
  const jim = titles(page).filter({ hasText: 'Call Jim' })
  await jim.press('Shift+F10')
  await expect(action(page, 'Move to bottom')).toBeDisabled()
  // Arrow navigation skips the disabled Move to bottom.
  await action(page, 'Move to list').press('ArrowUp')
  await expect(action(page, 'Move to top')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(titles(page)).toHaveText(['Call Jim', 'Call Lee', 'Call Mae'])
  await expect(jim).toBeFocused()
  await expect(page.locator('.toast')).toHaveText('Moved to top')
  await search.clear()
  await expect(titles(page)).toHaveText(['Before', 'Call Jim', 'Call Lee', 'Break', 'Call Mae', 'After'])
  await button(page, 'Undo last change').click()
  await expect(titles(page)).toHaveText(names)

  await search.fill('Call')
  await menu(page, 'Call Lee')
  await expect(action(page, 'Move to top')).toBeDisabled()
  await action(page, 'Move to bottom').click()
  await expect(titles(page)).toHaveText(['Call Mae', 'Call Jim', 'Call Lee'])
  await search.clear()
  await expect(titles(page)).toHaveText(['Before', 'Break', 'Call Mae', 'Call Jim', 'Call Lee', 'After'])
  await button(page, 'Undo last change').click()
  await expect(titles(page)).toHaveText(names)
})

test('a list menu follows changes from another device while it is open', async ({ page, planner }) => {
  await seed(planner, ['First', 'Last'])
  await (await sidebarButton(page, 'Inbox')).click()
  await menu(page, 'Last')
  await expect(action(page, 'Move to bottom')).toBeDisabled()
  await seed(planner, ['New last'])
  await expect(action(page, 'Move to bottom')).toBeEnabled()
  await action(page, 'Move to bottom').click()
  await expect(titles(page)).toHaveText(['First', 'New last', 'Last'])
  await button(page, 'Undo last change').click()
  await expect(titles(page)).toHaveText(['First', 'Last', 'New last'])

  await menu(page, 'Last')
  const task = (await planner.state()).items.find((i) => i.title === 'Last')!
  await planner.op('update_task', { id: task.id, expected_revision: task.revision, title: 'Renamed' })
  await expect(titles(page)).toHaveText(['First', 'Renamed', 'New last'])
  await expectNoMoves(page)
  await menu(page, 'Renamed')
  await expect(action(page, 'Move to top')).toBeEnabled()
})

test('both moves are disabled while the first one saves', async ({ page, planner }) => {
  await seed(planner, ['First', 'Middle', 'Last'])
  await (await sidebarButton(page, 'Inbox')).click()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/batch', async (route) => {
    await held
    await route.continue()
  })
  await menu(page, 'Middle')
  try {
    await action(page, 'Move to top').click()
    await expect(action(page, 'Move to top')).toBeDisabled()
    await expect(action(page, 'Move to bottom')).toBeDisabled()
  } finally {
    release()
  }
  await expect(titles(page)).toHaveText(['Middle', 'First', 'Last'])
})

test('no reorder actions for a shortcut, sorted list or single match', async ({ page, planner }) => {
  await seed(planner, ['One', 'Two'])
  await (await sidebarButton(page, 'All tasks')).click()
  await menu(page, 'One')
  await expectNoMoves(page)
  await (await sidebarButton(page, 'Inbox')).click()
  const search = page.getByRole('searchbox', { name: 'Filter tasks' })
  await search.fill('One')
  await menu(page, 'One')
  await expectNoMoves(page)
  await search.clear()
  await button(page, 'Sort tasks').click()
  await page.getByRole('menuitemradio', { name: 'Title', exact: true }).click()
  await menu(page, 'One')
  await expectNoMoves(page)
  await button(page, 'Return to manual order').click()
  await menu(page, 'One')
  await expect(action(page, 'Move to bottom')).toBeEnabled()
})

test('Search, planning suggestions and the Calendar backlog never offer manual moves', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const due = new Date().toISOString().slice(0, 10)
  for (const title of ['Post letter', 'Send card']) await planner.op('create_task', { list_id, title, due })
  await (await sidebarButton(page, 'Inbox')).click()
  await titles(page).first().press('Control+k')
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('Task actions')
  await page.getByRole('option', { name: /^Task actions/ }).click()
  await expectNoMoves(page)

  const tabs = page.getByRole('navigation', { name: 'Main' })
  await tabs.getByRole('button', { name: 'Day', exact: true }).click()
  await button(page, 'Due today (2)').click()
  await menu(page, 'Post letter')
  await expectNoMoves(page)
  await tabs.getByRole('button', { name: 'Calendar', exact: true }).click()
  await button(page, 'Unscheduled 2').click()
  await page.locator('#unscheduled .taskName').first().press('Shift+F10')
  await expectNoMoves(page)
})

test('Day limits moves to the visible completion group and excludes timed work', async ({ page, planner }) => {
  const day = new Date().toISOString().slice(0, 10)
  const names = ['Call', 'First open', 'Read', 'Last open', 'Done first', 'Done last']
  const list_id = (await planner.state()).lists[0].id
  for (const title of names) {
    const { id: task_id } = await planner.op('create_task', { title, list_id })
    await planner.op('add_to_day_list', { task_id, day })
    if (title === 'Call') await planner.op('schedule_session', { task_id, day, start: '10:00', minutes: 30 })
  }
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day', exact: true }).click()
  await button(page, 'All').click()
  for (const title of names.slice(-2)) {
    await button(page, 'Complete ' + title).click()
    await expect(button(page, 'Reopen ' + title)).toBeVisible()
  }
  const rows = page.locator('.agendaTask .listTitle')
  await expect(rows).toHaveText(names.slice(1))
  await menu(page, 'Call · 10 AM')
  await expectNoMoves(page)
  await menu(page, 'Last open')
  await expect(action(page, 'Move to bottom')).toBeDisabled()
  await action(page, 'Move to top').click()
  await expect(rows).toHaveText(['Last open', 'First open', 'Read', 'Done first', 'Done last'])
  await button(page, 'Undo last change').click()
  await expect(rows).toHaveText(names.slice(1))
  await rows.nth(3).press('Shift+F10')
  await expect(action(page, 'Move to top')).toBeDisabled()
  await action(page, 'Move to bottom').click()
  await expect(rows).toHaveText(['First open', 'Read', 'Last open', 'Done last', 'Done first'])
  await button(page, 'Undo last change').click()
  await expect(rows).toHaveText(names.slice(1))
})

test.describe('Touch task menu', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 740 } })
  test('moving a task out of sight retains its focus without following it down the list', async ({
    page,
    planner,
  }) => {
    const names = Array.from({ length: 24 }, (_, i) => 'Task ' + (i + 1))
    await seed(planner, names)
    await (await sidebarButton(page, 'Inbox')).tap()
    const trigger = button(page, 'Actions for Task 10')
    await trigger.tap()
    const pos = () => page.locator('main .catalog').evaluate((el) => el.scrollTop)
    const before = await pos()
    expect(before).toBeGreaterThan(0)
    await action(page, 'Move to bottom').tap()
    await expect(titles(page).last()).toHaveText('Task 10')
    await expect(trigger).toBeFocused()
    await expect(trigger).not.toBeInViewport()
    await expect(page.locator('.toast')).toHaveText('Moved to bottom')
    expect(await pos()).toEqual(before)
  })
})
