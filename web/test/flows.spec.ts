import type { Page } from '@playwright/test'
import { test, expect, scheduleTask, chooseView } from './fixture'
import { pickOption } from './picker'
import { iso } from '../src/calendar'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const title = (page: Page, label: string) => page.locator('.entries .listTitle').filter({ hasText: label })
const dialog = (page: Page) => page.getByRole('dialog').last()
const days = (delta = 0) => iso(Math.floor(Date.now() / 86400000) + delta)
async function add(page: Page, name: string) {
  const input = page.getByRole('textbox', { name: 'New task', exact: true })
  await input.fill(name)
  await input.press('Enter')
  await expect(title(page, name)).toBeVisible()
  await expect(input).toHaveValue('')
}
async function list(page: Page, name: string) {
  await button(page, 'Create list').click()
  await dialog(page).getByLabel('List name').fill(name)
  await dialog(page).getByRole('button', { name: 'Create list', exact: true }).click()
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
}
async function back(page: Page) {
  expect(await page.evaluate(() => window.plannerBack?.())).toBe(true)
}
async function openCalendar(page: Page) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Calendar' }).click()
  await expect(page.locator('.schedule')).toBeVisible()
}
test('list identities survive scheduling, removing from Today and unscheduling, with Undo', async ({
  page,
  planner,
}) => {
  await list(page, 'Atlas')
  await add(page, 'Draft FAQ')
  const id = (await planner.state()).items[0].id
  await button(page, 'Add to Today · Draft FAQ').click()
  await expect(button(page, 'Remove from Today · Draft FAQ')).toBeVisible()
  await scheduleTask(page, 'Draft FAQ')
  await dialog(page).getByLabel('Start time').fill('11:30')
  await button(page, 'Add to Calendar').click()
  await expect(page.locator('.blockItem')).toContainText('Draft FAQ')
  await expect(page.locator('.dayItems .task')).toHaveCount(0)
  await page.getByRole('navigation').getByRole('button', { name: 'Day' }).click()
  await expect(page.locator('.activeList')).toHaveText('Atlas')
  await expect(page.locator('.agendaRow .sourceLink')).toHaveCount(0)
  await button(page, 'Clear list filter · Atlas').click()
  await expect(page.locator('.agendaRow .sourceLink')).toContainText('Atlas')
  await expect(page.locator('.agendaTask')).toHaveCount(0)
  await button(page, 'Actions for Draft FAQ · 11:30 AM').click()
  await page.getByRole('menuitem', { name: 'Remove from Today' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.agendaTask')).toHaveCount(0)
  await expect(page.locator('.agendaTitle')).toContainText('Draft FAQ')
  await button(page, 'Unschedule').click()
  await expect(page.locator('.agendaTitle')).toHaveCount(0)
  const state = await planner.state()
  expect(state.items).toHaveLength(1)
  expect(state.items[0]).toMatchObject({
    id,
    title: 'Draft FAQ',
    plans: [],
    list: state.lists.find((l) => l.name === 'Atlas')!.id,
  })
  await button(page, 'Undo last change').click()
  await expect(page.locator('.agendaTitle')).toContainText('Draft FAQ')
  await page.reload()
  await button(page, 'Atlas').click()
  await expect(button(page, 'Atlas')).toHaveAttribute('aria-current', 'page')
  await button(page, 'Actions for Draft FAQ · 11:30 AM').click()
  await page.getByRole('menuitem', { name: 'Show in Atlas' }).click()
  await expect(title(page, 'Draft FAQ')).toBeVisible()
  await expect(page.locator('.placements')).toContainText('11:30')
  await expect(button(page, 'Add to Today · Draft FAQ')).toBeVisible()
})

test('independent task, session and due reminders, recurrence and stale deadline warning', async ({
  page,
  planner,
}) => {
  await add(page, 'Monthly statement')
  await title(page, 'Monthly statement').click()
  await dialog(page).getByLabel('Due date').fill(days(1))
  await dialog(page).getByLabel('Due reminder').selectOption('before')
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await scheduleTask(page, 'Monthly statement')
  await dialog(page).getByLabel('Start time').fill('09:15')
  await dialog(page).getByLabel('Session reminder').selectOption('15')
  await dialog(page).getByLabel('Repeat', { exact: true }).selectOption('weekly')
  await button(page, 'Add to Calendar').click()
  await expect(dialog(page)).toContainText('Work falls after the deadline')
  await expect(dialog(page)).toContainText('The due date and its reminder will stay the same.')
  await button(page, 'Keep deadline and continue').click()
  await expect(page.locator('.blockItem')).toContainText('Monthly statement')
  await page.locator('.blockItem').click()
  await dialog(page).getByLabel('Starts').fill('10:30')
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click()
  await button(page, 'This occurrence').click()
  await expect(page.locator('.blockItem')).toHaveAttribute('aria-label', /10:30/)
  const [i] = (await planner.state()).items
  expect(i.due).toBe(days(1))
  expect(i.due_alert).toBe('before')
  expect(i.plans).toHaveLength(2)
  expect(i.plans.find((p) => p.repeat)).toMatchObject({
    start: 555,
    repeat: 'weekly',
    skip: [days()],
    alert: '15',
  })
  expect(i.plans.find((p) => !p.repeat)).toMatchObject({ start: 630, alert: '15' })
  await button(page, 'Next').click()
  await expect(page.locator('.blockItem')).toHaveAttribute('aria-label', /9:15/)
})

test('rename, reorder and delete empty lists and saved views, guarding lists with work', async ({
  page,
  planner,
}) => {
  await list(page, 'Project')
  const { lists } = await planner.state()
  const id = lists.find((l) => l.name === 'Project')!.id
  await button(page, 'Edit list').click()
  await button(page, 'Move up').click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await planner.state()).lists[0].id).toBe(id)
  await button(page, 'Edit list').click()
  await dialog(page).getByLabel('List name').fill('Atlas')
  await button(page, 'Save').click()
  await expect(button(page, 'Atlas')).toBeVisible()
  await button(page, 'Save a view').click()
  await dialog(page).getByLabel('View name').fill('Work')
  await dialog(page).getByRole('button', { name: 'Save view', exact: true }).click()
  await expect(page.locator('.activeView')).toHaveText('Work')
  const view = (await planner.state()).views[0]
  await button(page, 'Edit Work view').click()
  await dialog(page).getByLabel('View name').fill('Focus time')
  await button(page, 'Save view').click()
  await expect(page.locator('.activeView')).toHaveText('Focus time')
  expect((await planner.state()).views[0].id).toBe(view.id)
  await button(page, 'Atlas').click()
  await button(page, 'Edit list').click()
  await expect(dialog(page)).toContainText('remove it from these saved views — Focus time.')
  await expect(button(page, 'Delete list')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Focus time/ }).click()
  await button(page, 'Edit Focus time view').click()
  await button(page, 'Delete view').click()
  await dialog(page).getByRole('button', { name: 'Delete view', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Focus time/ })).toHaveCount(0)
  await button(page, 'Atlas').click()
  await button(page, 'Edit list').click()
  await button(page, 'Delete list').click()
  await dialog(page).getByRole('button', { name: 'Delete list', exact: true }).click()
  await expect(button(page, 'Atlas')).toHaveCount(0)
  expect((await planner.state()).lists).toHaveLength(1)
  await add(page, 'Proofread')
  await button(page, 'Inbox').click()
  await button(page, 'Edit list').click()
  await expect(button(page, 'Delete list')).toHaveCount(0)
})

test('the first task action toggles the same star from Lists and Day without changing plans', async ({
  page,
  planner,
}) => {
  await add(page, 'Review agenda')
  await button(page, 'Add to Today · Review agenda').click()
  await expect(button(page, 'Remove from Today · Review agenda')).toBeVisible()
  const original = (await planner.state()).items[0]
  const trigger = button(page, 'Actions for Review agenda')
  const menu = page.getByRole('menu', { name: 'Task actions' })
  const first = menu.getByRole('menuitem').first()
  await trigger.click()
  await expect(first).toHaveText('Star task')
  await expect(first).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(menu).toHaveCount(0)
  await button(page, 'Starred').click()
  await expect(title(page, 'Review agenda').locator('.star')).toBeVisible()
  await page.setViewportSize({ width: 360, height: 720 })
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
  const dayStar = page.locator('.agendaTask .listTitle .star')
  await expect(dayStar).toBeVisible()
  await chooseView(page, 'Focus')
  await trigger.click()
  await expect(first).toHaveText('Unstar task')
  await first.click()
  await expect(menu).toHaveCount(0)
  await expect(page.locator('.agendaTask')).toHaveCount(0)
  expect((await planner.state()).items[0]).toMatchObject({
    id: original.id,
    focus: false,
    list: original.list,
    plans: original.plans,
  })
  await button(page, 'Undo last change').click()
  await expect(trigger).toBeVisible()
  await expect(dayStar).toBeVisible()
})

test('phone actions open plans, move a task and confirm deletion separately from the editor', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 360, height: 720 })
  const { id: work } = await planner.op('create_list', { name: 'Work' })
  await add(page, 'Send the brief')
  await button(page, 'Add to Today · Send the brief').click()
  await expect(button(page, 'Remove from Today · Send the brief')).toBeVisible()
  const task = (await planner.state()).items[0]
  const trigger = button(page, 'Actions for Send the brief')
  const menu = page.getByRole('menu', { name: 'Task actions' })
  await trigger.click()
  await expect(menu).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: info.outputPath('phone-actions.png'), animations: 'disabled' })
  await page.mouse.click(2, 2)
  await expect(menu).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await menu.getByRole('menuitem', { name: 'Planned work (1)' }).click()
  await expect(dialog(page)).toContainText('Today · Day list')
  await page.mouse.click(2, 2)
  await expect(dialog(page)).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await menu.getByRole('menuitem', { name: 'Planned work (1)' }).click()
  await back(page)
  await menu.getByRole('menuitem', { name: 'Move to list' }).click()
  await pickOption(dialog(page), 'Move to list', 'Work')
  await button(page, 'Move').click()
  await expect(page.getByRole('heading', { name: 'All tasks', exact: true })).toBeVisible()
  await expect(page.locator('.activeList')).toHaveCount(0)
  await expect(page.locator('.sourceLink')).toHaveText('Work')
  await trigger.click()
  await menu.getByRole('menuitem', { name: 'Delete task' }).click()
  await expect(dialog(page)).toContainText('Delete task?')
  await back(page)
  await expect(menu).toBeVisible()
  await back(page)
  await expect(dialog(page)).toHaveCount(0)
  expect((await planner.state()).items[0]).toMatchObject({ id: task.id, list: work, plans: task.plans })
})

test('phone actions and search omit keyboard hints while desktop keeps them', async ({
  page,
  planner: _planner,
}) => {
  await add(page, 'Plan the week')
  await button(page, 'Actions for Plan the week').click()
  const actions = dialog(page)
  await expect(actions.locator('kbd')).toHaveText(['T', 'S', 'M', 'X'])
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(actions.getByRole('menuitem', { name: 'Add to Today' })).toHaveText('Add to Today')
  await expect(actions.getByRole('menuitem', { name: 'Schedule' })).toHaveText('Schedule')
  await expect(actions.getByRole('menuitem', { name: 'Move to list' })).toBeVisible()
  await expect(actions.locator('kbd')).toHaveCount(0)
  await actions.getByRole('menuitem', { name: 'Schedule' }).click()
  await expect(dialog(page)).toContainText('Schedule a work session')
  await page.keyboard.press('Escape')

  await page.setViewportSize({ width: 760, height: 900 })
  const search = button(page, 'Search')
  await expect(search).toHaveAttribute('title', 'Search everywhere')
  await search.click()
  await dialog(page).getByRole('combobox', { name: 'Search everywhere' }).fill('New task')
  const newTask = dialog(page).getByRole('option').filter({ hasText: 'New task' }).first()
  await expect(newTask).toContainText('Create a task')
  await expect(dialog(page).locator('.keyHints')).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 960 })
  await expect(newTask.locator('small')).toHaveText('N')
  await expect(dialog(page).locator('.keyHints')).toBeVisible()
})

test('keyboard-only ordering, completion, menus, scheduling, shortcut search and disabling', async ({
  page,
  planner,
}) => {
  await button(page, 'Inbox').click()
  await add(page, 'Morning plan')
  await add(page, 'Reading')
  await add(page, 'Finish report')
  await title(page, 'Morning plan').focus()
  await page.keyboard.press('ArrowDown')
  await expect(title(page, 'Reading')).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(page.locator('.listTitle').first()).toHaveText('Reading')
  await page.keyboard.press('Space')
  await expect(title(page, 'Reading')).toHaveCount(0)
  await expect(title(page, 'Morning plan')).toBeFocused()
  await page.keyboard.press('Shift+F10')
  const actions = page.getByRole('menu', { name: 'Task actions' })
  await expect(actions.getByRole('menuitem', { name: 'Star task' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(actions.getByRole('menuitem', { name: 'Edit task and tags' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(actions.getByRole('menuitem', { name: 'Add checklist' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(actions.getByRole('menuitem', { name: 'Add to Today' })).toBeFocused()
  await page.keyboard.press('End')
  await expect(actions.getByRole('menuitem', { name: 'Delete task' })).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('t')
  await expect(button(page, 'Remove from Today · Morning plan')).toBeVisible()
  await page.keyboard.press('s')
  await expect(dialog(page)).toContainText('Schedule a work session')
  await page.keyboard.press('Escape')
  await page.keyboard.press('?')
  await dialog(page).getByLabel('Search shortcuts').fill('occupied')
  await expect(dialog(page).locator('kbd')).toHaveText('A')
  await dialog(page).getByRole('checkbox', { name: 'Single-character shortcuts' }).uncheck()
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await planner.state()).settings.singleKeys).toBe(false)
  await page.keyboard.press('n')
  await expect(dialog(page)).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await expect(dialog(page)).toContainText('Search everywhere')
})

test('task notes and tags support global search and preserve a persistent list', async ({ page, planner }) => {
  await list(page, 'Atlas')
  await add(page, 'Task with notes')
  await title(page, 'Task with notes').click()
  const notes = '## Things to do\n\n- **Check** the report\n\n' + 'detail '.repeat(5000) + 'rarephrase'
  await dialog(page).getByLabel('Notes').fill(notes)
  await button(page, 'Preview').click()
  await expect(dialog(page).getByRole('heading', { name: 'Things to do' })).toBeVisible()
  await button(page, 'More options').click()
  await button(page, 'Add tag').click()
  const search = dialog(page).getByRole('searchbox', { name: 'Find or create a tag' })
  await search.fill('design, travel')
  await search.press('Enter')
  await button(page, 'Pin Tags').click()
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('main')).toBeVisible()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('rarephrase')
  await page.keyboard.press('Enter')
  await expect(title(page, 'Task with notes')).toBeVisible()
  await page.locator('.tagLink').first().click()
  await expect(page.getByRole('heading', { name: 'design' })).toBeVisible()
  await title(page, 'Task with notes').click()
  await expect(button(page, 'Remove #travel')).toBeVisible()
  await button(page, 'Remove #design').click()
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  const state = await planner.state()
  expect(state.items[0].list).toBe(state.lists.find((l) => l.name === 'Atlas')!.id)
  expect(state.items[0].notes).toBe(notes)
  expect(state.items[0].tags).toHaveLength(1)
})

test('mobile browser navigation returns to the exact list and filters, then opens the sidebar at root', async ({
  page,
  planner,
}) => {
  await list(page, 'Travel')
  await add(page, 'Visit museum')
  await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('museum')
  await page.setViewportSize({ width: 390, height: 844 })
  await openCalendar(page)
  await button(page, 'New item').click()
  await back(page)
  await expect(dialog(page)).toHaveCount(0)
  await back(page)
  await expect(page.getByRole('heading', { name: 'Travel' })).toBeVisible()
  await expect(page.getByRole('searchbox', { name: 'Filter tasks' })).toHaveValue('museum')
  await back(page)
  await expect(page.getByRole('heading', { name: 'All tasks' })).toBeVisible()
  await back(page)
  await expect(button(page, 'Dismiss sidebar')).toBeVisible()
  expect(await page.evaluate(() => window.plannerBack?.())).toBe(false)
  await expect(button(page, 'Dismiss sidebar')).toBeVisible()
  expect((await planner.state()).items[0].title).toBe('Visit museum')
})

test('Command-K offers actions for the focused task, keyboard navigation and date jumps', async ({
  page,
  planner,
}) => {
  await add(page, 'Dress rehearsal')
  const task = title(page, 'Dress rehearsal')
  await task.focus()
  await page.keyboard.press('Control+k')
  const search = page.getByRole('combobox', { name: 'Search everywhere' })
  await search.fill('Add to Today')
  await expect(dialog(page).getByRole('option').first()).toContainText('Dress rehearsal')
  await search.press('Enter')
  await expect(button(page, 'Remove from Today · Dress rehearsal')).toBeVisible()
  await task.focus()
  await page.keyboard.press('Control+k')
  await search.fill('Remove from Today')
  await search.press('Enter')
  await expect(button(page, 'Add to Today · Dress rehearsal')).toBeVisible()
  expect((await planner.state()).items[0].plans).toHaveLength(0)
  await page.keyboard.press('g')
  await search.fill(days(20))
  await search.press('End')
  await search.press('Home')
  await search.press('Enter')
  await expect(page.locator('.schedule')).toBeVisible()
  await expect(page.locator('.dayHead.selected')).toHaveAttribute(
    'data-day',
    String(Math.floor(Date.now() / 86400000) + 20),
  )
})

test('preferences autosave valid numbers, keep invalid edits out, and reset independently', async ({
  page,
  planner,
}) => {
  await button(page, 'Settings').click()
  const due = dialog(page).getByLabel('Due reminder time', { exact: true })
  await due.fill('07:30')
  await due.press('Enter')
  await expect.poll(async () => (await planner.state()).settings.due_time).toBe('07:30')
  await due.fill('')
  await due.press('Enter')
  await expect(dialog(page)).toContainText('Enter a valid reminder time')
  await expect(due).toHaveValue('07:30')
  await dialog(page).getByLabel('Hide empty hours', { exact: true }).check()
  await dialog(page).getByRole('combobox', { name: 'Calendar display', exact: true }).selectOption('Schedule')
  await button(page, 'Reset Hide empty hours').click()
  await expect.poll(async () => (await planner.state()).settings.compact).toBe(false)
  await expect.poll(async () => (await planner.state()).settings.calendarPane).toBe('Schedule')
  await back(page)
  await button(page, 'Reminders').click()
  const defaults = dialog(page).getByLabel('Default for sessions and events')
  await defaults.selectOption('custom')
  const lead = dialog(page).getByLabel('Minutes before')
  await lead.fill('17')
  await lead.press('Enter')
  await expect.poll(async () => (await planner.state()).settings.defaults).toBe('17,0')
  await lead.fill('-5')
  await lead.press('Enter')
  await expect(dialog(page)).toContainText('Enter a whole number')
  await expect(lead).toHaveValue('17')
  await defaults.selectOption('5')
  await defaults.selectOption('15')
  await defaults.selectOption('10')
  await expect.poll(async () => (await planner.state()).settings.defaults).toBe('10')
  await page.keyboard.press('Escape')
  await page.reload()
  await button(page, 'Reminders').click()
  await expect(defaults).toHaveValue('10')
  await button(page, 'Reset lead time').click()
  await expect(defaults).toHaveValue('0')
  await expect.poll(async () => (await planner.state()).settings.defaults).toBe('0')
  await button(page, 'Undo reset').click()
  await expect.poll(async () => (await planner.state()).settings.defaults).toBe('10')
  const settings = (await planner.state()).settings
  expect(settings).toMatchObject({ due_time: '07:30', compact: false, calendarPane: 'Schedule' })
})

test('a failed formatted preview never loses the editable Markdown source', async ({ page, planner }) => {
  await add(page, 'Notes')
  await page.route('**/assets/markdown-*.js', (route) => route.abort())
  await title(page, 'Notes').click()
  const note = 'Keep this *important* note.'
  await dialog(page).getByLabel('Notes').fill(note)
  await button(page, 'Preview').click()
  await expect(dialog(page)).toContainText('Formatted preview unavailable')
  await expect(dialog(page).locator('pre')).toHaveText(note)
  await button(page, 'Edit').click()
  await expect(dialog(page).getByLabel('Notes')).toHaveValue(note)
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await planner.state()).items[0].notes).toBe(note)
})
