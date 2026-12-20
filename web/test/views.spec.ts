import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'
import { expect, test, type Planner } from './fixture'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog').last()
const nav = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name).click()
const rows = (page: Page) => page.locator('.entries .listTitle')

async function label(planner: Planner, kind: 'list' | 'tag', name: string) {
  const id = randomUUID()
  await planner.op('create_' + kind, { name, id })
  return id
}

async function addTag(page: Page, group: string, tag: string) {
  await button(dialog(page), 'Add tag to ' + group).click()
  await button(dialog(page), '#' + tag).click()
}

test('a grouped view follows new lists, narrows Day and Calendar, and captures into one eligible list', async ({
  page,
  planner,
}, info) => {
  const inbox = (await planner.state()).lists[0].id
  const personal = await label(planner, 'list', 'Personal')
  const project = await label(planner, 'tag', 'project')
  const email = await label(planner, 'tag', 'email')
  const calls = await label(planner, 'tag', 'calls')
  const waiting = await label(planner, 'tag', 'waiting')
  const day = new Date().toISOString().slice(0, 10)
  async function task(title: string, list_id: string, tags: string[]) {
    const id = randomUUID()
    await planner.op('create_task', { id, title, list_id, tags })
    await planner.op('add_to_day_list', { task_id: id, day })
    return id
  }
  const send = await task('Send brief', inbox, [project, email])
  await task('Waiting on quote', inbox, [project, calls, waiting])
  await task('No medium', inbox, [project])
  await task('No project', inbox, [email])
  await task('Call home', personal, [project, calls])
  await planner.op('create_event', {
    title: 'Project sync',
    list_id: inbox,
    day,
    start: '12:00',
    tags: [project, calls],
  })
  await planner.op('create_event', {
    title: 'Dentist',
    list_id: personal,
    day,
    start: '14:00',
    tags: [project, calls],
  })
  await button(page, 'Save a view').click()
  const editor = dialog(page)
  await editor.getByLabel('View name').fill('Follow up')
  await button(editor, 'Everything except').click()
  await button(editor, 'Personal').click()
  await addTag(page, 'All of', 'project')
  await addTag(page, 'Any of', 'email')
  await addTag(page, 'Any of', 'calls')
  await addTag(page, 'None of', 'waiting')
  await expect(editor.locator('.viewEditor').getByRole('status')).toContainText('1 task · 1 event')
  await page.screenshot({ path: info.outputPath('view-editor.png'), animations: 'disabled' })
  await button(editor, 'Save view').click()
  await expect(page.getByRole('heading', { name: 'Follow up' })).toBeVisible()
  await expect(rows(page)).toHaveText(['Send brief'])
  const saved = (await planner.state()).views[0]
  expect(saved).toMatchObject({
    name: 'Follow up',
    lists: [],
    exclude_lists: [personal],
    tags_all: [project],
    tags_any: [email, calls],
    tags_none: [waiting],
  })
  const studio = await label(planner, 'list', 'Studio')
  const call = await task('Call Sam', studio, [project, calls])
  await expect(rows(page)).toHaveText(['Send brief', 'Call Sam'])
  const result = await planner.op('query_view', { view: 'Follow up' })
  expect(result.rows.map((r: { id: string }) => r.id)).toEqual([send, call])
  await expect(page.getByLabel('Save in list').locator('option')).toHaveText(['Inbox', 'Studio'])
  await page.getByLabel('Save in list').selectOption('Studio')
  const quick = page.getByLabel('New task', { exact: true })
  await quick.fill('Book room')
  await quick.press('Enter')
  await button(dialog(page), 'Cancel').click()
  await expect(quick).toHaveValue('Book room')
  await quick.press('Enter')
  await button(dialog(page), '#calls').click()
  await expect(rows(page)).toHaveText(['Send brief', 'Call Sam', 'Book room'])
  const item = (await planner.state()).items.find((i) => i.title === 'Book room')!
  expect(item.list).toBe(studio)
  expect(item.tags.sort()).toEqual([project, calls].sort())
  await nav(page, 'Day')
  await page.getByLabel('Day view').selectOption('Follow up')
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Send brief', 'Call Sam'])
  await expect(page.locator('.agendaTitle')).toHaveText(['Project sync'])
  await nav(page, 'Calendar')
  await expect(page.locator('.currentView')).toContainText('Follow up')
  await expect(page.locator('.dayItems .task')).toHaveCount(2)
  await expect(page.locator('.blockItem')).toHaveCount(1)
  await expect(page.locator('.blockItem')).toContainText('Project sync')
  await page.locator('.currentView').click()
  await expect(dialog(page)).toContainText('All except Personal · #project · #email or #calls · Exclude #waiting')
  await page.keyboard.press('Escape')
  await planner.restart()
  await page
    .locator('.contextShelf')
    .getByRole('button', { name: /^Follow up/ })
    .click()
  await expect(rows(page)).toHaveText(['Send brief', 'Call Sam', 'Book room'])
  expect((await planner.state()).views[0]).toEqual(saved)
})

test('Day can pick an existing task before choosing a tag for a new item', async ({ page, planner }, info) => {
  await page.setViewportSize({ width: 384, height: 830 })
  const list_id = (await planner.state()).lists[0].id
  const email = await label(planner, 'tag', 'Email')
  const calls = await label(planner, 'tag', 'Calls')
  await planner.op('create_view', { name: 'Contact', all_lists: true, tags_any: [email, calls] })
  const { id } = await planner.op('create_task', { list_id, title: 'Call Sam', tags: [calls] })
  await planner.op('create_task', { list_id, title: 'Out of scope' })
  await nav(page, 'Day')
  await page.getByLabel('Day view').selectOption('Contact')
  await button(page, 'Add task to Today').click()
  await button(dialog(page), 'Existing task').click()
  await expect(dialog(page).getByText('Choose a tag for this view')).toHaveCount(0)
  const picker = dialog(page).getByRole('combobox', { name: 'Existing task' })
  await expect(picker.locator('option')).toHaveText(['Choose a task…', 'Call Sam · Inbox'])
  await picker.selectOption(id)
  await button(dialog(page), 'Add').click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText('Call Sam')
  await button(page, 'Add task to Today').click()
  await dialog(page).getByLabel('Title', { exact: true }).fill('Send update')
  await expect(button(dialog(page), 'Add')).toBeDisabled()
  await button(dialog(page), '#Email').click()
  await button(dialog(page), 'Add').click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Call Sam', 'Send update'])
  const items = (await planner.state()).items
  expect(items.find((i) => i.id === id)).toMatchObject({ list: list_id, tags: [calls] })
  expect(items.find((i) => i.title === 'Send update')).toMatchObject({ list: list_id, tags: [email] })
  await expect(page.getByRole('heading', { name: 'On the calendar' })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('day-open.png'), animations: 'disabled' })
})

test('an existing view named Day stays editable and independent of the Day tab', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0].id
  await planner.op('create_view', { name: 'Day', lists: [inbox] })
  await page
    .locator('.contextShelf')
    .getByRole('button', { name: /^Day\b/ })
    .click()
  await button(page, 'Edit view').click()
  await dialog(page).getByLabel('Starred only').check()
  await button(dialog(page), 'Save view').click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await planner.state()).views[0]).toMatchObject({ name: 'Day', focus: true })
  await nav(page, 'Day')
  await page.getByLabel('Day view').selectOption('Day')
  await expect(page.getByLabel('Day view')).toHaveValue('Day')
})

test('phone view editor excludes a tag, creates a new tag, and can edit and undo without touching the source', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 384, height: 760 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const list_id = (await planner.state()).lists[0].id
  const daily = await label(planner, 'tag', 'daily')
  await planner.op('create_task', { title: 'Dishes', list_id, tags: [daily] })
  await planner.op('create_task', { title: 'Call dentist', list_id })
  await button(page, 'Toggle sidebar').click()
  await button(page, 'Save a view').click()
  const editor = dialog(page)
  await editor.getByLabel('View name').fill('Occasional')
  await button(editor, 'Inbox').click()
  await expect(button(editor, 'Save view')).toBeDisabled()
  await button(editor, 'Inbox').click()
  await addTag(page, 'None of', 'daily')
  await button(editor, 'Add tag to None of').click()
  const input = editor.getByLabel('Find tag for None of')
  await input.fill('#someday')
  await expect(button(editor, 'Save view')).toBeDisabled()
  await input.press('Enter')
  await expect(button(editor, 'Remove #someday from None of')).toBeVisible()
  await expect(editor.locator('.viewEditor').getByRole('status')).toContainText('1 task · 0 events')
  await page.screenshot({ path: info.outputPath('view-384.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 320, height: 640 })
  expect(await editor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await button(editor, 'Save view').click()
  await expect(rows(page)).toHaveText(['Call dentist'])
  const original = await planner.state()
  expect(original.views[0].tags_none).toEqual([daily, original.tags.find((t) => t.name === 'someday')!.id])
  await button(page, 'Edit view').click()
  await button(editor, 'Remove #daily from None of').click()
  await expect(editor.locator('.viewEditor').getByRole('status')).toContainText('2 tasks · 0 events')
  await button(editor, 'Save view').click()
  await expect(rows(page)).toHaveText(['Dishes', 'Call dentist'])
  await button(page, 'Undo last change').click()
  await expect(rows(page)).toHaveText(['Call dentist'])
  expect((await planner.state()).items).toEqual(original.items)
  await button(page, 'Complete Call dentist').click()
  await expect(rows(page)).toHaveCount(0)
  await button(page, 'Edit view').click()
  await expect(editor.locator('.viewEditor').getByRole('status')).toContainText('1 task (1 completed) · 0 events')
})

test('a live tag rename protects an open filter and excluding all current lists never writes to a hidden list', async ({
  page,
  planner,
}) => {
  const id = await label(planner, 'tag', 'work')
  await button(page, 'Save a view').click()
  const editor = dialog(page)
  await editor.getByLabel('View name').fill('Next')
  await addTag(page, 'All of', 'work')
  await planner.op('rename_tag', {
    id,
    name: 'priority',
    expected_revision: (await planner.state()).tags[0].revision,
  })
  await expect(editor.getByRole('alert')).toContainText('changed elsewhere')
  await expect(button(editor, 'Save view')).toBeDisabled()
  await button(editor, 'Cancel').click()
  await button(page, 'Save a view').click()
  await editor.getByLabel('View name').fill('Next')
  await button(editor, 'Everything except').click()
  await button(editor, 'Inbox').click()
  await button(editor, 'Save view').click()
  await expect(page.getByText(/This view excludes every list/)).toBeVisible()
  await expect(page.getByLabel('New task', { exact: true })).toHaveCount(0)
  await nav(page, 'Day')
  await page.getByLabel('Day view').selectOption('Next')
  await expect(page.getByText(/This view excludes every list/)).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'New task' })).toHaveCount(0)
  await label(planner, 'list', 'New list')
  await expect(page.getByRole('textbox', { name: 'New task' })).toHaveAttribute(
    'placeholder',
    'Add a task to New list',
  )
  await expect(page.getByLabel('Save in list')).toHaveCount(0)
  await nav(page, 'Lists')
  await expect(page.getByPlaceholder('Add a task to New list')).toBeVisible()
  await expect(page.getByLabel('Save in list')).toHaveCount(0)
})
