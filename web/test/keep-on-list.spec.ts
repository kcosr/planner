import type { Locator, Page } from '@playwright/test'
import { expect, test, sidebarButton } from './fixture'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name)
const item = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true })
const backlog = (page: Page) => page.getByRole('button', { name: /^Unscheduled \d+$/ })
const unscheduled = { status: 'open', placement: 'none', keep_on_list: false }

test('a kept task leaves only Unscheduled and its count, and stays easy to find and plan', async ({
  page,
  planner,
}, info) => {
  const list_id = (await planner.state()).lists[0].id
  for (const title of ['Buy paint', 'Learn sailing', 'Call dentist'])
    await planner.op('create_task', { title, list_id })
  await tab(page, 'Calendar').click()
  await expect(backlog(page)).toHaveText('Unscheduled3')
  await backlog(page).click()
  const rows = page.locator('#unscheduled .taskName')
  await expect(rows).toHaveText(['Buy paint', 'Learn sailing', 'Call dentist'])
  await rows.nth(1).press('.')
  await item(page, 'Keep on list').click()
  await expect(page.locator('.toast')).toHaveText('Kept on list · Not in Unscheduled')
  await expect(rows).toHaveText(['Buy paint', 'Call dentist'])
  await expect(backlog(page)).toHaveText('Unscheduled2')

  // The interface and an agent describe the same backlog.
  const agent = await planner.op('list_tasks', unscheduled)
  expect(agent.rows.map((r: { title: string }) => r.title)).toEqual(['Buy paint', 'Call dentist'])
  await button(page, 'Undo last change').click()
  await expect(rows).toHaveText(['Buy paint', 'Learn sailing', 'Call dentist'])
  await rows.nth(1).press('.')
  await item(page, 'Keep on list').click()
  await expect(rows).toHaveCount(2)

  // Lists, the literal Unscheduled shortcut and search still include it.
  await tab(page, 'Lists').click()
  await button(page.getByRole('complementary'), 'Unscheduled').click()
  const listed = page.locator('.entries .listTask')
  await expect(listed).toHaveCount(3)
  await expect(listed.nth(1).locator('.idle')).toHaveText('Kept on list')
  await expect(listed.first().locator('.idle')).toHaveText('Unscheduled')
  await page.screenshot({ path: info.outputPath('kept-row.png'), animations: 'disabled' })
  await button(page, 'Search').click()
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('kept on list')
  await expect(page.getByRole('option', { name: /^Learn sailing/ })).toContainText('Kept on list')
  await page.keyboard.press('Escape')

  // Scheduling works as usual. Removing the plan leaves the choice in place.
  await button(page, 'Add to Today · Learn sailing').click()
  await expect(button(page, 'Add to Today · Learn sailing')).toHaveCount(0)
  await tab(page, 'Calendar').click()
  await expect(page.locator('.dayItems .task')).toContainText('Learn sailing')
  await tab(page, 'Lists').click()
  await expect(button(page, 'Unscheduled')).toHaveAttribute('aria-current', 'page')
  await button(page, 'All tasks').click()
  await button(page, 'Remove from Today · Learn sailing').click()
  await tab(page, 'Calendar').click()
  await expect(backlog(page)).toHaveText('Unscheduled2')
})

test('a list can keep every task, including new ones, without changing individual choices', async ({
  page,
  planner,
}, info) => {
  const inbox = (await planner.state()).lists[0].id
  await planner.op('create_task', { title: 'Pay invoice', list_id: inbox })
  await button(page, 'New list').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('List name').fill('Someday')
  await dialog.getByLabel('Keep tasks on this list').check()
  await page.screenshot({ path: info.outputPath('list-editor.png'), animations: 'disabled' })
  await button(dialog, 'Create list').click()
  await expect(page.locator('.catalogHead small')).toHaveText('0 open · 0 unscheduled · Kept on list')
  await page.getByLabel('New task', { exact: true }).fill('Learn piano')
  await page.keyboard.press('Enter')
  await expect(page.locator('.listTask .idle')).toHaveText('Kept on list')
  // The list already covers this task, so its menu doesn't offer the choice.
  await button(page, 'Actions for Learn piano').click()
  await expect(item(page, 'Move to list')).toBeVisible()
  await expect(item(page, 'Keep on list')).toHaveCount(0)
  await page.keyboard.press('Escape')

  await tab(page, 'Calendar').click()
  await backlog(page).click()
  await expect(page.locator('#unscheduled .taskName')).toHaveCount(0)
  await expect(page.locator('#unscheduled')).toHaveText('No unscheduled tasks · 1 kept on lists')
  await button(page, 'Add unscheduled task').click()
  await dialog.getByLabel('Title', { exact: true }).fill('Visit Lisbon')
  await button(dialog, 'Add').click()
  await expect(page.locator('.toast')).toHaveText('Added to Someday · Kept on list')

  const someday = (await planner.state()).lists[1]
  expect(someday).toMatchObject({ name: 'Someday', keep_on_list: true })
  const { rows } = await planner.op('list_tasks', { keep_on_list: true })
  expect(rows.map((r: { title: string; keep_on_list: boolean }) => [r.title, r.keep_on_list])).toEqual([
    ['Learn piano', false],
    ['Visit Lisbon', false],
  ])
  await tab(page, 'Lists').click()
  await button(page, 'Edit list').click()
  await expect(button(dialog, 'Save')).toBeDisabled()
  await dialog.getByLabel('Keep tasks on this list').uncheck()
  await button(dialog, 'Save').click()
  await expect(page.locator('.listTask .idle').first()).toHaveText('Unscheduled')
  await button(page, 'Undo last change').click()
  await expect(page.locator('.listTask .idle').first()).toHaveText('Kept on list')
})

test('the phone editor offers the choice under More options and explains the list setting', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 360, height: 760 })
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { title: 'Sort photos', list_id })
  await page.locator('.listTitle', { hasText: 'Sort photos' }).click()
  const dialog = page.getByRole('dialog')
  const keep = dialog.getByLabel('Keep on list')
  await expect(keep).toHaveCount(0)
  await button(dialog, 'More options').click()
  await keep.check()
  await keep.scrollIntoViewIfNeeded()
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.screenshot({ path: info.outputPath('editor-phone.png'), animations: 'disabled' })
  await button(dialog, 'Save').click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await planner.state()).items[0].keep_on_list).toBe(true)
  await page.locator('.listTitle', { hasText: 'Sort photos' }).click()
  await expect(keep).toBeChecked()
  await page.keyboard.press('Escape')
})

test('a list that keeps every task leaves no individual action that would do nothing', async ({
  page,
  planner,
}) => {
  const [{ id: list_id, revision }] = (await planner.state()).lists
  const { id, revision: first } = await planner.op('create_task', { title: 'Learn chess', list_id })
  await planner.op('set_keep_on_list', { id, expected_revision: first, keep_on_list: true })
  const actions = button(page, 'Actions for Learn chess')
  const search = page.getByRole('combobox', { name: 'Search everywhere' })
  const command = page.getByRole('option', { name: /^(Keep|Don’t keep) on list/ })
  // Search offers commands for the task that has focus.
  async function find(text: string) {
    await page.locator('.listTitle', { hasText: 'Learn chess' }).focus()
    await page.keyboard.press('Control+k')
    await search.fill(text)
  }
  await actions.click()
  await expect(item(page, 'Don’t keep on list')).toBeVisible()
  await page.keyboard.press('Escape')
  await find('keep on list')
  await expect(command).toHaveCount(1)
  await page.keyboard.press('Escape')

  await planner.op('set_list_keep_on_list', { id: list_id, expected_revision: revision, keep_on_list: true })
  await (await sidebarButton(page, 'Inbox')).click()
  await expect(page.locator('.catalogHead small')).toContainText('Kept on list')
  await actions.click()
  await expect(item(page, 'Move to list')).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /keep on list/i })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await find('keep on list')
  await expect(command).toHaveCount(0)
  await search.fill('move to list')
  await expect(page.getByRole('option', { name: /^Move to list/ })).toHaveCount(1)
  await page.keyboard.press('Escape')
  // The editor still shows the task's own choice and what the list does.
  await page.locator('.listTitle', { hasText: 'Learn chess' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Keep on list')).toBeChecked()
  await expect(dialog).toContainText('Inbox keeps all of its tasks out of Unscheduled in Calendar.')
})
