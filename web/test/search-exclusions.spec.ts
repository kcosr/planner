import type { Locator, Page } from '@playwright/test'
import { expect, sidebarButton } from './fixture'
import { test } from './phone'

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
const finder = (page: Page) => page.getByRole('dialog', { name: 'Search everywhere' })
const include = (page: Page) => finder(page).getByRole('checkbox', { name: 'Include excluded lists' })
const exclude = (page: Page) => page.getByRole('checkbox', { name: 'Exclude items from global search by default' })
async function editList(page: Page, name: string) {
  await (await sidebarButton(page, name)).click()
  await button(page, 'Edit list').click()
}

test('only global search skips excluded contents, including checklist, calendar and reminder matches', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const travel = await planner.op('create_list', { name: 'Packing' })
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const task = await planner.op('create_task', {
    list_id: travel.id,
    title: 'Toiletries',
    checklist: [{ title: 'Toothbrush' }],
    session: { day, start: '10:00' },
  })
  await planner.op('add_to_day_list', { task_id: task.id, day })
  await planner.op('create_event', { list_id: travel.id, title: 'Toothpaste pickup', day, start: '12:00' })
  await planner.op('create_task', { list_id: inbox, title: 'Buy toothpaste' })
  await editList(page, 'Packing')
  await exclude(page).check()
  await button(page, 'Save').click()
  await expect.poll(async () => (await planner.state()).lists[1].exclude_from_search).toBe(true)
  await page.reload()
  await expect(button(page, 'Packing')).toBeVisible()
  await page.keyboard.press('Control+k')
  const dialog = finder(page)
  const query = dialog.getByRole('combobox')
  const hits = dialog.getByRole('option')
  await query.fill('tooth')
  await expect(hits).toHaveCount(1)
  await expect(hits).toContainText('Buy toothpaste')
  await query.fill('toothbrush')
  await expect(dialog).toContainText('No matches')
  await include(page).check()
  await expect(query).toBeFocused()
  await expect(query).toHaveValue('toothbrush')
  await expect(dialog.getByRole('group', { name: 'Tasks' }).getByRole('option')).toHaveCount(1)
  await expect(dialog.getByRole('group', { name: 'Calendar' }).getByRole('option')).toHaveCount(2)
  await expect(dialog.getByRole('group', { name: 'Reminders' }).getByRole('option')).toHaveCount(1)
  await button(dialog, 'Calendar').click()
  await query.fill('toothpaste')
  await expect(hits).toContainText('Toothpaste pickup')
  await include(page).uncheck()
  await expect(hits).toHaveCount(0)
  await include(page).check()
  await expect(hits).toHaveCount(1)
  await expect(button(dialog, 'Calendar')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await button(page, 'Search').click()
  await expect(include(page)).not.toBeChecked()
  await query.fill('Packing')
  await expect(hits).toHaveCount(1)
  await query.press('Enter')
  await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('toothbrush')
  const row = page.locator('.listTask .listTitle')
  await expect(row).toHaveText('Toiletries')
  await row.press('Control+k')
  await query.fill('Edit task')
  await expect(dialog.getByRole('option', { name: 'Edit task Toiletries' })).toBeVisible()
})

test('exclusions follow list IDs and reset per search, including across pages on a phone', async ({
  page,
  planner,
}, info) => {
  const inbox = (await planner.state()).lists[0].id
  await page.setViewportSize({ width: 320, height: 640 })
  await (await sidebarButton(page, 'New list')).click()
  const editor = page.getByRole('dialog', { name: 'New list' })
  await editor.getByLabel('List name').fill('Travel')
  await expect(exclude(page)).not.toBeChecked()
  await exclude(page).check()
  await page.screenshot({ path: info.outputPath('new-list.png'), animations: 'disabled' })
  await button(editor, 'Create list').click()
  await expect(editor).toHaveCount(0)
  const list = (await planner.state()).lists[1]
  expect(list.exclude_from_search).toBe(true)
  await planner.op('rename_list', { id: list.id, expected_revision: list.revision, name: 'Suitcase' })
  await planner.op('create_tasks', {
    list_id: list.id,
    tasks: Array.from({ length: 51 }, (_, n) => ({ title: 'Pack item ' + n })),
  })
  await planner.op('create_task', { list_id: inbox, title: 'Pack lunch' })
  await (await sidebarButton(page, 'Inbox')).click()
  await expect(page.locator('.listTitle', { hasText: 'Pack lunch' })).toBeVisible()
  await button(page, 'Search').click()
  const dialog = finder(page)
  const query = dialog.getByRole('combobox')
  await query.fill('Pack')
  await button(dialog, 'Tasks').click()
  await expect(dialog.getByRole('option')).toHaveCount(1)
  await expect(dialog.getByRole('option')).toHaveAttribute('aria-setsize', '1')
  await include(page).check()
  await expect(dialog.getByRole('group', { name: 'Search pages' }).getByRole('status')).toHaveText('1–50 of 52')
  await query.press('End')
  await expect(dialog.getByRole('group', { name: 'Search pages' }).getByRole('status')).toHaveText('51–52 of 52')
  await page.screenshot({ path: info.outputPath('search.png') })
  await include(page).uncheck()
  await expect(dialog.getByRole('option')).toContainText('Pack lunch')
  await expect(query).toHaveAttribute('aria-activedescendant', 'result0')
  await expect(dialog.getByRole('group', { name: 'Search pages' }).getByRole('status')).toHaveCount(0)
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('a list edit saves and undoes the name, color and search choice together', async ({
  page,
  planner,
}, info) => {
  const current = async () => (await planner.state()).lists[0]
  const original = await current()
  await editList(page, 'Inbox')
  await exclude(page).check()
  await page.getByLabel('List name').fill('Packing')
  await page.getByLabel('List color', { exact: true }).fill('#1a7cd5')
  await page.screenshot({ path: info.outputPath('edit-list.png'), animations: 'disabled' })
  await button(page, 'Save').click()
  await expect.poll(current).toMatchObject({ name: 'Packing', color: '#1a7cd5', exclude_from_search: true })
  await button(page, 'Undo last change').click()
  await expect
    .poll(current)
    .toMatchObject({ id: original.id, name: 'Inbox', color: original.color, exclude_from_search: false })
  await button(page, 'Search').click()
  await expect(finder(page)).toBeVisible()
  await expect(include(page)).toHaveCount(0)
})

test('paired phone receives the exclusion and merges an offline toggle with a desktop rename', async ({
  phone,
  planner,
}) => {
  const list = await planner.op('create_list', { name: 'Travel' })
  await planner.op('create_task', { title: 'Pack bags', list_id: list.id })
  const saved = await planner.op('set_list_exclude_from_search', {
    id: list.id,
    expected_revision: list.revision,
    exclude_from_search: true,
  })
  await phone.open(true)
  const p = phone.page
  await button(p, 'Search').click()
  await finder(p).getByRole('combobox').fill('Pack bags')
  await expect(finder(p)).toContainText('No matches')
  await include(p).check()
  await expect(finder(p).getByRole('option')).toContainText('Pack bags')
  await p.keyboard.press('Escape')
  await editList(p, 'Travel')
  await expect(exclude(p)).toBeChecked()
  await exclude(p).uncheck()
  await button(p, 'Save').click()
  await expect.poll(() => phone.status.pending).toBe(1)
  await planner.op('rename_list', { id: list.id, expected_revision: saved.revision, name: 'Packing' })
  await phone.pull()
  const merged = { id: list.id, name: 'Packing', exclude_from_search: false }
  expect(phone.snapshot.lists[1]).toMatchObject(merged)
  await phone.settleLostReply()
  expect((await planner.state()).lists[1]).toMatchObject(merged)
  await button(p, 'Search').click()
  await finder(p).getByRole('combobox').fill('Pack bags')
  await expect(finder(p).getByRole('option')).toContainText('Pack bags')
  await expect(include(p)).toHaveCount(0)
})
