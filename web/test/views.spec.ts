import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'
import { expect, test, type Planner, chooseView, scheduleTask, sidebarButton } from './fixture'
import { expectChoices, openPicker, pickerButton, pickOption } from './picker'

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
  await button(page, 'Inbox').click()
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
  await expect(page.locator('.activeView')).toHaveText('Follow up')
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible()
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
  await expect(button(page, 'All tasks')).toHaveAttribute('title', 'All tasks · 2 open tasks')
  await expect(rows(page)).toHaveText(['Send brief'])
  await button(page, 'All tasks').click()
  await expect(rows(page)).toHaveText(['Send brief', 'Call Sam'])
  const result = await planner.op('query_view', { view: 'Follow up' })
  expect(result.rows.map((r: { id: string }) => r.id)).toEqual([send, call])
  const destinations = await openPicker(page, 'Save in list')
  await expect(destinations.getByRole('option')).toHaveText(['Inbox', 'Studio'])
  await destinations.getByRole('option', { name: 'Studio', exact: true }).click()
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
  await expect(page.locator('.activeView')).toHaveText('Follow up')
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Send brief', 'Call Sam'])
  await expect(page.locator('.agendaTitle')).toHaveText(['Project sync'])
  await nav(page, 'Calendar')
  await expect(page.locator('.activeView')).toContainText('Follow up')
  await expect(page.locator('.dayItems .task')).toHaveCount(2)
  await expect(page.locator('.blockItem')).toHaveCount(1)
  await expect(page.locator('.blockItem')).toContainText('Project sync')
  await expect(button(page, 'Follow up')).toHaveAttribute(
    'title',
    'All except Personal · #project · #email or #calls · Exclude #waiting',
  )
  await planner.restart()
  await chooseView(page, 'Follow up')
  await button(page, 'All tasks').click()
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
  await chooseView(page, 'Contact')
  await button(page, 'Add task to Today').click()
  await button(dialog(page), 'Existing task').click()
  await expect(dialog(page).getByText('Choose a tag for this view')).toHaveCount(0)
  await expect(pickerButton(dialog(page), 'Existing task')).toHaveText('Choose a task…')
  const picker = await openPicker(dialog(page), 'Existing task')
  await expect(picker.getByRole('option')).toHaveCount(1)
  await picker.getByRole('option', { name: 'Call Sam · Inbox', exact: true }).click()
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

test('a list and a saved view with the same name stay independent in search, selection and edits', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const street = await label(planner, 'list', 'Straße')
  await planner.op('create_task', { title: 'Mail', list_id: inbox })
  await planner.op('create_task', { title: 'Deliver', list_id: street })
  const lists = page.getByRole('region', { name: 'My lists' })
  const views = page.getByRole('region', { name: 'Views' })
  const editor = dialog(page)
  await button(lists, 'Straße').click()
  await button(views, 'Save a view').click()
  await editor.getByLabel('View name').fill('Straße')
  await button(editor, 'Save view').click()
  await expect(button(views, 'Straße')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(lists, 'Straße')).toHaveAttribute('aria-current', 'page')
  await expect(button(page, 'Clear saved view · Straße').locator('.lucide-layers')).toBeVisible()
  await expect(button(page, 'Clear list filter · Straße').locator('.dot')).toBeVisible()
  const saved = (await planner.state()).views[0]
  await button(views, 'Everything').click()
  await button(page, 'All tasks').click()

  async function search(kind: 'Lists' | 'Views') {
    await button(page, 'Search').click()
    await editor.getByRole('combobox').fill('STRASSE')
    const group = (name: string) =>
      editor.getByRole('group', { name, exact: true }).getByRole('option', { name: /^Straße / })
    await expect(group('Views')).toContainText('Straße')
    await expect(group('Lists')).toContainText('Straße')
    await group(kind).click()
  }
  await search('Views')
  await expect(page.locator('.activeView')).toHaveText('Straße')
  await expect(rows(page)).toHaveText(['Mail', 'Deliver'])
  await search('Lists')
  await expect(rows(page)).toHaveText(['Deliver'])
  await expect(button(views, 'Straße')).toHaveAttribute('aria-pressed', 'true')

  await button(page, 'Edit list').click()
  await editor.getByLabel('List name').fill('STRASSE')
  await button(editor, 'Save').click()
  await expect(button(lists, 'STRASSE')).toHaveAttribute('aria-current', 'page')
  expect((await planner.state()).views[0]).toEqual(saved)
  await button(views, 'Edit Straße view').click()
  await editor.getByLabel('View name').fill('STRASSE')
  await button(editor, 'Inbox').click()
  await button(editor, 'Save view').click()
  await expect(page.locator('.activeView')).toHaveText('STRASSE')
  await page.reload()
  await expect(button(views, 'STRASSE')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(lists, 'STRASSE')).toHaveAttribute('aria-current', 'page')
  await expect(rows(page)).toHaveText(['Deliver'])
  const state = await planner.state()
  expect(state.views[0]).toMatchObject({ id: saved.id, name: 'STRASSE', lists: [street] })
  expect(state.lists.find((l) => l.id === street)?.name).toBe('STRASSE')
  expect(state.items.find((i) => i.title === 'Deliver')?.list).toBe(street)
})

test('search finds a view by a source list in its description', async ({ page, planner }) => {
  const street = await label(planner, 'list', 'Straße')
  await planner.op('create_view', { name: 'Deliveries', lists: [street] })
  await expect(button(page, 'Edit Deliveries view')).toBeVisible()
  await button(page, 'Search').click()
  const search = dialog(page)
  for (const query of ['Straße', 'STRASSE']) {
    await search.getByRole('combobox').fill(query)
    const views = search.getByRole('group', { name: 'Views', exact: true })
    await expect(views.getByRole('option')).toContainText('Deliveries')
  }
})

test('both editors reserve built-ins and reject duplicates only within the same kind', async ({
  page,
  planner,
}) => {
  await planner.op('create_view', { name: 'Straße', all_lists: true })
  await expect(button(page, 'Edit Straße view')).toBeVisible()
  const editor = dialog(page)
  async function reserved(field: string, save: string) {
    for (const name of [' Everything ', 'fOCus', 'ALL TASKS', 'unscheduled', 'starred']) {
      await editor.getByLabel(field).fill(name)
      await expect(button(editor, save)).toBeDisabled()
      await expect(editor).toContainText('Planner reserves this name')
    }
  }
  await button(page, 'New list').click()
  await reserved('List name', 'Create list')
  await editor.getByLabel('List name').fill('INBOX')
  await expect(button(editor, 'Create list')).toBeDisabled()
  await expect(editor).toContainText('A list already has this name.')
  await editor.getByLabel('List name').fill('STRASSE')
  await button(editor, 'Create list').click()
  await expect(page.getByRole('heading', { name: 'STRASSE', exact: true })).toBeVisible()
  await button(page, 'Save a view').click()
  await reserved('View name', 'Save view')
  await editor.getByLabel('View name').fill('STRASSE')
  await expect(button(editor, 'Save view')).toBeDisabled()
  await expect(editor).toContainText('A saved view already has this name.')
  await editor.getByLabel('View name').fill('inbox')
  await button(editor, 'Save view').click()
  await expect(page.locator('.activeView')).toHaveText('inbox')
  await button(page, 'Edit list').click()
  await editor.getByLabel('List name').fill('Inbox')
  await expect(button(editor, 'Save')).toBeDisabled()
  await button(editor, 'Cancel').click()
  await button(page, 'Edit inbox view').click()
  await editor.getByLabel('View name').fill('straße')
  await expect(button(editor, 'Save view')).toBeDisabled()
})

test('an existing view named Day stays editable and independent of the Day tab', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0].id
  await planner.op('create_view', { name: 'Day', lists: [inbox] })
  await page
    .locator('.contextShelf')
    .getByRole('button', { name: /^Day\b/ })
    .click()
  await button(page, 'Edit Day view').click()
  await button(dialog(page), 'Turn on').click()
  await button(dialog(page), 'Save view').click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await planner.state()).views[0]).toMatchObject({ name: 'Day', focus_on_open: 'on' })
  await nav(page, 'Day')
  await expect(page.locator('.activeView')).toHaveText('Day')
  await expect(page.getByRole('heading', { name: 'Day list' })).toBeVisible()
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
  await (await sidebarButton(page, 'Edit Occasional view')).click()
  await button(editor, 'Remove #daily from None of').click()
  await expect(editor.locator('.viewEditor').getByRole('status')).toContainText('2 tasks · 0 events')
  await button(editor, 'Save view').click()
  await expect(rows(page)).toHaveText(['Dishes', 'Call dentist'])
  await button(page, 'Undo last change').click()
  await expect(rows(page)).toHaveText(['Call dentist'])
  expect((await planner.state()).items).toEqual(original.items)
  await button(page, 'Complete Call dentist').click()
  await expect(rows(page)).toHaveCount(0)
  await (await sidebarButton(page, 'Edit Occasional view')).click()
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
  await expect(page.locator('.activeView')).toHaveText('Next')
  await expect(page.getByText(/This view excludes every list/)).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'New task' })).toHaveCount(0)
  await label(planner, 'list', 'New list')
  await expect(page.getByRole('textbox', { name: 'New task' })).toHaveAttribute(
    'placeholder',
    'Add a task to New list',
  )
  await expect(pickerButton(page, 'Save in list')).toHaveCount(0)
  await nav(page, 'Lists')
  await expect(page.getByPlaceholder('Add a task to New list')).toBeVisible()
  await expect(pickerButton(page, 'Save in list')).toHaveCount(0)
})

test('a saved view applies in place across tabs, keeps eligible browsing and clears in one step', async ({
  page,
  planner,
}, info) => {
  const inbox = (await planner.state()).lists[0].id
  const business = await label(planner, 'list', 'Business')
  const travel = await label(planner, 'list', 'Travel')
  const day = new Date().toISOString().slice(0, 10)
  for (const [title, list_id] of [
    ['Dishes', inbox],
    ['Train', travel],
    ['Proposal', business],
  ]) {
    const { id } = await planner.op('create_task', { title, list_id })
    await planner.op('add_to_day_list', { task_id: id, day })
    await planner.op('create_event', { title: title + ' meeting', list_id, day, start: '11:00' })
  }
  await planner.op('create_view', { name: 'Personal', all_lists: true, exclude_lists: [business] })
  await button(page, 'Business').click()
  await nav(page, 'Day')
  const before = await planner.state()
  const history = await page.evaluate(() => window.history.length)
  await chooseView(page, 'Personal')
  expect(await page.evaluate(() => window.history.length)).toBe(history)
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Dishes', 'Train'])
  await expect(page.locator('.agendaTitle')).toHaveCount(2)
  await expect(page.locator('.agendaTitle').filter({ hasText: 'Proposal' })).toHaveCount(0)
  await expect(button(page, 'Personal')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Business')).toHaveCount(0)
  await expect(button(page, 'All tasks')).toHaveAttribute('title', 'All tasks · 2 open tasks')
  await nav(page, 'Lists')
  await expect(page.getByRole('heading', { name: 'All tasks' })).toBeVisible()
  await expect(rows(page)).toHaveText(['Dishes', 'Train'])
  await button(page, 'Travel').click()
  await expect(rows(page)).toHaveText(['Train'])
  await nav(page, 'Calendar')
  await expect(page.locator('.dayItems .task')).toHaveText([/Train/])
  await expect(page.locator('.blockItem')).toHaveText([/Train meeting/])
  await expect(button(page, 'Travel')).toHaveAttribute('aria-current', 'page')
  await page.screenshot({ path: info.outputPath('shared-calendar.png'), animations: 'disabled' })
  await button(page, 'Clear saved view · Personal').click()
  await expect(page.locator('.activeList')).toHaveText('Travel')
  await expect(page.locator('.blockItem')).toHaveCount(1)
  await chooseView(page, 'Personal')
  await button(page, 'Clear list filter · Travel').click()
  await expect(button(page, 'All lists')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.activeView')).toHaveText('Personal')
  await expect(page.locator('.dayItems .task')).toHaveCount(2)
  await expect(page.locator('.blockItem')).toHaveCount(2)
  await chooseView(page, 'Everything')
  await expect(page.locator('.blockItem')).toHaveCount(3)
  await expect(page.locator('.dayItems .task')).toHaveCount(3)
  await chooseView(page, 'Personal')
  await page.reload()
  await expect(page.locator('.blockItem')).toHaveCount(2)
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Travel', exact: true })).toBeVisible()
  await expect(page.locator('.activeView')).toHaveText('Personal')
  await button(page, 'Clear saved view · Personal').click()
  await expect(button(page, 'Everything')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: 'Travel', exact: true })).toBeVisible()
  await expect(button(page, 'Business')).toBeVisible()
  expect(await planner.state()).toEqual(before)
})

test('a filtered list inherits the saved view, appointments use the same tags and star, conflicts stay global', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const work = await label(planner, 'list', 'Work')
  const other = await label(planner, 'list', 'Other')
  const project = await label(planner, 'tag', 'Project')
  const day = new Date().toISOString().slice(0, 10)
  const starred = async (id: string) => {
    const item = (await planner.state()).items.find((i) => i.id === id)!
    await planner.op('set_starred', { id, expected_revision: item.revision, starred: true })
  }
  const noTags = await planner.op('create_event', {
    list_id: work,
    title: 'Untagged meeting',
    day,
    start: '11:00',
  })
  await starred(noTags.id)
  await planner.op('create_event', { title: 'No star', day, start: '12:00', list_id: work, tags: [project] })
  const outside = await planner.op('create_event', {
    title: 'Private meeting',
    day,
    start: '09:00',
    list_id: inbox,
    tags: [project],
  })
  await starred(outside.id)
  await planner.op('create_view', {
    name: 'Projects',
    lists: [work, other],
    tags_all: [project],
    focus_on_open: 'on',
  })
  await button(page, 'Work').click()
  await chooseView(page, 'Projects')
  await expect(page.getByRole('heading', { name: 'Work', exact: true })).toBeVisible()
  const quick = page.getByPlaceholder('Add a task to Work')
  await quick.fill('Release')
  await quick.press('Enter')
  await expect(rows(page)).toHaveText(['Release'])
  await expect(button(page, 'Work')).toHaveAttribute('title', 'Work · 1 open tasks')
  await expect(button(page, 'All tasks')).toHaveAttribute('title', 'All tasks · 1 open tasks')
  await nav(page, 'Day')
  await expect(page.locator('.agendaTitle')).toHaveCount(0)
  await button(page, 'New task').click()
  const editor = dialog(page)
  await button(editor, 'Appointment').click()
  await editor.getByLabel('Title', { exact: true }).fill('Planning meeting')
  await expectChoices(editor, 'List', ['Work'])
  await editor.getByLabel('Starts', { exact: true }).fill('09:00')
  await expect(editor.locator('.overlapNote')).toContainText('Private meeting')
  await button(editor, 'Add').click()
  await expect(page.locator('.agendaTitle')).toHaveText(['Planning meeting'])
  const items = (await planner.state()).items
  for (const title of ['Release', 'Planning meeting']) {
    expect(items.find((i) => i.title === title)).toMatchObject({ list: work, tags: [project], focus: true })
  }
  await nav(page, 'Calendar')
  await expect(page.locator('.blockItem')).toHaveCount(1)
  await expect(page.locator('.blockItem')).toContainText('Planning meeting')
  await button(page, 'Unscheduled 1').click()
  await expect(page.locator('aside .backlog .task')).toHaveCount(1)
  await button(page, 'Clear saved view · Projects').click()
  await expect(page.locator('.blockItem')).toHaveCount(2)
  await button(page, 'Focus').click()
  await expect(page.locator('.blockItem')).toHaveCount(3)
  await button(page, 'Clear list filter · Work').click()
  await expect(page.locator('.blockItem')).toHaveCount(4)
})

test('global search and edits outside the view preserve the active filter and Undo', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0].id
  const external = await label(planner, 'list', 'Business')
  await planner.op('create_task', { title: 'Meeting notes', list_id: external })
  await planner.op('create_task', { title: 'Buy milk', list_id: inbox })
  await planner.op('create_view', { name: 'Personal', lists: [inbox] })
  await chooseView(page, 'Personal')
  await button(page, 'Search').click()
  await dialog(page).getByRole('combobox').fill('Meeting notes')
  await dialog(page)
    .getByRole('option', { name: /Meeting notes/ })
    .click()
  await expect(dialog(page).getByLabel('Title', { exact: true })).toHaveValue('Meeting notes')
  await page.keyboard.press('Escape')
  await expect(rows(page)).toHaveText(['Buy milk'])
  await button(page, 'Actions for Buy milk').click()
  await page.getByRole('menuitem', { name: 'Move to list' }).click()
  await pickOption(dialog(page), 'Move to list', 'Business')
  await button(dialog(page), 'Move').click()
  await expect(page.locator('.toast')).toHaveText('Moved to Business · Hidden by Personal')
  await expect(rows(page)).toHaveCount(0)
  await button(page, 'Undo last change').click()
  await expect(rows(page)).toHaveText('Buy milk')
  await expect(page.locator('.activeView')).toHaveText('Personal')
})

test('phone header shows both filters and stays in sync with the sidebar', async ({ page, planner }, info) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const inbox = (await planner.state()).lists[0].id
  const travel = await label(planner, 'list', 'Travel')
  const view = await planner.op('create_view', { name: 'Personal', lists: [inbox, travel] })
  await nav(page, 'Day')
  await button(page, 'Next day').click()
  const date = page.getByRole('button', { name: /^Choose date/ })
  const chosen = await date.innerText()
  await chooseView(page, 'Personal')
  await expect(date).toHaveText(chosen)
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await expect(await sidebarButton(page, 'Personal')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'All lists')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: /^Filter Day and Calendar/ })).toHaveCount(0)
  await button(page, 'Travel').click()
  await expect(page.getByPlaceholder('Add a task to Travel')).toBeVisible()
  await nav(page, 'Calendar')
  await expect(page.locator('.activeView')).toHaveText('Personal')
  await expect(page.locator('.activeList')).toHaveText('Travel')
  await expect(page.locator('.topbar')).toBeInViewport({ ratio: 1 })
  expect((await page.locator('.topbar').boundingBox())!.height).toBeLessThan(100)
  await expect(page.locator('.activeFilters')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('one-view.png'), animations: 'disabled' })
  await expect(await sidebarButton(page, 'Travel')).toHaveAttribute('aria-current', 'page')
  await expect(button(page, 'Personal')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Travel')).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('sidebar.png'), animations: 'disabled' })
  await button(page, 'All lists').click()
  await expect(page.locator('.activeView')).toHaveText('Personal')
  await nav(page, 'Day')
  await expectChoices(page, 'Save in list', ['Inbox', 'Travel'])
  await nav(page, 'Lists')
  await (await sidebarButton(page, 'Travel')).click()
  await expect(page.getByRole('heading', { name: 'Travel', exact: true })).toBeVisible()
  await planner.op('update_view', {
    focus_on_open: 'keep',
    id: view.id,
    expected_revision: view.revision,
    lists: [inbox],
  })
  await expect(page.getByRole('heading', { name: 'All tasks' })).toBeVisible()
  await expect(page.getByPlaceholder('Add a task to Inbox')).toBeVisible()
  await nav(page, 'Day')
  await expect(date).toHaveText(chosen)
  await button(page, 'Clear saved view · Personal').click()
  await expectChoices(page, 'Save in list', ['Inbox', 'Travel'])
})

test('list eligibility is independent of tag and star matches and applies to future lists', async ({
  page,
  planner,
}, info) => {
  const inbox = (await planner.state()).lists[0].id
  const travel = await label(planner, 'list', 'Travel')
  const work = await label(planner, 'list', 'Business')
  const weekend = await label(planner, 'tag', 'weekend')
  await planner.op('create_task', { list_id: travel, title: 'Book flight', tags: [weekend] })
  await planner.op('create_view', {
    name: 'Personal',
    all_lists: true,
    exclude_lists: [work],
    tags_all: [weekend],
    focus_on_open: 'on',
  })
  await planner.op('create_view', { name: 'Trips', lists: [inbox, travel], tags_all: [weekend] })
  await chooseView(page, 'Personal')
  await label(planner, 'list', 'Groceries')
  await expect(button(page, 'Groceries')).toBeVisible()
  await expect(button(page, 'Business')).toHaveCount(0)
  await expect(button(page, 'Travel')).toHaveAttribute('title', 'Travel · 0 open tasks')
  await button(page, 'Travel').click()
  await expect(button(page, 'Travel')).toHaveAttribute('aria-current', 'page')
  await expect(button(page, 'Personal')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('heading', { name: 'No starred tasks in Travel' })).toBeVisible()
  await page.screenshot({ path: info.outputPath('empty-eligible-list.png'), animations: 'disabled' })
  await button(page, 'Turn off Focus').click()
  await expect(button(page, 'Personal')).toHaveAttribute('aria-pressed', 'true')
  await chooseView(page, 'Trips')
  await expect(button(page, 'Groceries')).toHaveCount(0)
  await expect(button(page, 'Business')).toHaveCount(0)
  await expect(button(page, 'Travel')).toHaveAttribute('aria-current', 'page')
  await expect(rows(page)).toHaveText(['Book flight'])
  await page.reload()
  await expect(button(page, 'Travel')).toHaveAttribute('aria-current', 'page')
  await expect(button(page, 'Trips')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Personal')).toHaveAttribute('aria-pressed', 'false')
  await chooseView(page, 'Everything')
  await expect(button(page, 'Business')).toBeVisible()
  await expect(button(page, 'Groceries')).toBeVisible()
  await expect(button(page, 'Travel')).toHaveAttribute('aria-current', 'page')
})

test('an active view changing elsewhere cannot redirect a new draft to an excluded list', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const home = await label(planner, 'list', 'Home')
  const view = await planner.op('create_view', { name: 'Personal', lists: [inbox, home] })
  await chooseView(page, 'Personal')
  await button(page, 'New task').click()
  const editor = dialog(page)
  const title = editor.getByLabel('Title', { exact: true })
  await title.fill('Water plants')
  const list = pickerButton(editor, 'List')
  await expect(list).toHaveText('Inbox')
  await planner.op('update_view', {
    focus_on_open: 'keep',
    id: view.id,
    expected_revision: view.revision,
    lists: [home],
  })
  await expect(editor.getByRole('alert')).toContainText('Choose another list.')
  await expect(list).toHaveText('Choose a list')
  await expect(button(editor, 'Add')).toBeDisabled()
  await expect(title).toHaveValue('Water plants')
  await pickOption(editor, 'List', 'Home')
  await button(editor, 'Add').click()
  await expect(rows(page)).toHaveText(['Water plants'])
  expect((await planner.state()).items).toMatchObject([{ title: 'Water plants', list: home }])
})

test('explicit global search jumps name the context change and preserve the previous list on Back', async ({
  page,
  planner,
}) => {
  await button(page, 'Inbox').click()
  const work = await label(planner, 'list', 'Business')
  const tag = await label(planner, 'tag', 'client')
  await planner.op('create_task', { list_id: work, title: 'Proposal', tags: [tag] })
  await planner.op('create_view', { name: 'Personal', all_lists: true, exclude_lists: [work], tags_none: [tag] })
  await chooseView(page, 'Personal')
  await button(page, 'Search').click()
  const search = dialog(page).getByRole('combobox')
  await search.fill('client')
  await expect(dialog(page).getByRole('group', { name: 'Tags' }).getByRole('option')).toContainText(
    'Open in Everything',
  )
  await search.fill('Business')
  await dialog(page)
    .getByRole('group', { name: 'Lists' })
    .getByRole('option', { name: /Open in Everything/ })
    .click()
  await expect(rows(page)).toHaveText(['Proposal'])
  await expect(button(page, 'Everything')).toHaveAttribute('aria-pressed', 'true')
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible()
  await expect(button(page, 'Everything')).toHaveAttribute('aria-pressed', 'true')
})

test('triaging Unscheduled and creating a starred task leave the whole agenda visible', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const work = await label(planner, 'list', 'Work')
  const day = new Date().toISOString().slice(0, 10)
  await planner.op('create_task', { title: 'Call Sam', list_id: inbox })
  await planner.op('create_task', { title: 'Call Alex', list_id: inbox })
  await planner.op('create_event', { list_id: work, title: 'Office hours', day, start: '10:00' })
  await button(page, 'Unscheduled').click()
  const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
  await filter.fill('call')
  await scheduleTask(page, 'Call Alex')
  await dialog(page).getByLabel('Date', { exact: true }).fill(day)
  await dialog(page).getByLabel('Start time').fill('13:00')
  await button(dialog(page), 'Add to Calendar').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(rows(page)).toHaveText(['Call Sam'])
  await button(page, 'Add to Today · Call Sam').click()
  await expect(rows(page)).toHaveCount(0)
  await expect(button(page, 'Unscheduled')).toHaveAttribute('aria-current', 'page')
  await expect(filter).toHaveValue('call')
  await expect(page.locator('.activeList')).toHaveCount(0)
  await nav(page, 'Day')
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Call Sam'])
  await expect(page.locator('.agendaTitle')).toHaveText(['Office hours', 'Call Alex'])
  await nav(page, 'Lists')
  await button(page, 'All tasks').click()
  await button(page, 'Focus').click()
  await button(page, 'New task').click()
  await dialog(page).getByLabel('Title', { exact: true }).fill('Prepare slides')
  await button(dialog(page), 'Add').click()
  await expect(rows(page)).toHaveText(['Prepare slides'])
  await expect(button(page, 'Focus')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.activeList')).toHaveCount(0)
  await nav(page, 'Calendar')
  await expect(page.locator('.blockItem').filter({ hasText: 'Office hours' })).toHaveCount(0)
  await button(page, 'Focus').click()
  await expect(page.locator('.blockItem').filter({ hasText: 'Office hours' })).toHaveCount(1)
})

test('schedule follows the selected list by ID and clears it permanently if deleted', async ({
  page,
  planner,
}) => {
  const { id, revision } = await planner.op('create_list', { name: 'Atlas' })
  await planner.op('create_view', { name: 'Projects', all_lists: true })
  await chooseView(page, 'Projects')
  await button(page, 'Atlas').click()
  await nav(page, 'Day')
  const renamed = await planner.op('rename_list', { id, expected_revision: revision, name: 'North' })
  await expect(page.locator('.activeList')).toHaveText('North')
  await expect(button(page, 'North')).toHaveAttribute('aria-current', 'page')
  await nav(page, 'Calendar')
  await planner.op('delete_list', { id, expected_revision: renamed.revision })
  await expect(page.locator('.activeList')).toHaveCount(0)
  await expect(button(page, 'All lists')).toHaveAttribute('aria-current', 'page')
  await planner.op('create_list', { name: 'North' })
  await page.reload()
  await expect(page.locator('.activeView')).toHaveText('Projects')
  await expect(page.locator('.activeList')).toHaveCount(0)
  await nav(page, 'Lists')
  await expect(button(page, 'All tasks')).toHaveAttribute('aria-current', 'page')
})

test('unstarring tasks keeps Focus on for the next item', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0].id
  for (const title of ['First', 'Second']) {
    const { id, revision } = await planner.op('create_task', { title, list_id: inbox })
    await planner.op('set_starred', { id, expected_revision: revision, starred: true })
  }
  await button(page, 'Focus').click()
  await expect(rows(page)).toHaveText(['First', 'Second'])
  for (const title of ['First', 'Second']) {
    await button(page, 'Actions for ' + title).click()
    await page.getByRole('menuitem', { name: 'Unstar task' }).click()
    await expect(rows(page)).toHaveText(title === 'First' ? ['Second'] : [])
    await expect(button(page, 'Focus')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.activeList')).toHaveCount(0)
  }
})
