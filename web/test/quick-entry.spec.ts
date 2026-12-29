import type { Page } from '@playwright/test'
import { expect, test, type Planner, chooseView } from './fixture'
import { expectChoices, pickerButton, pickOption } from './picker'
import { iso, name } from '../src/calendar'

const today = () => Math.floor(Date.now() / 86400000)
const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page) => page.getByRole('textbox', { name: 'New task', exact: true })
const destination = (page: Page) => pickerButton(page, 'Save in list')
const add = (page: Page) => page.getByRole('main').getByRole('button', { name: 'Add', exact: true })
const rows = (page: Page) => page.locator('.agendaTask .listTitle')

async function typeAfterAdd(page: Page, planner: Planner, mobile: boolean) {
  const open = async (name: string, text: string) => {
    const trigger = button(page, name)
    if (mobile) await trigger.tap()
    else await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'New item' })
    const title = dialog.getByRole('textbox', { name: 'Title', exact: true })
    await expect(title).toBeFocused()
    // Type through the active element. Clicking or filling the input would hide a focus bug.
    await page.keyboard.type(text)
    await expect(title).toHaveValue(text)
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog).toHaveCount(0)
  }
  await open(mobile ? 'New item' : 'New task', 'Make a list')
  await expect(page.locator('.entries .listTitle')).toHaveText('Make a list')
  await tab(page, 'Day').click()
  await open(mobile ? 'Add task to Today' : 'New task', 'Review plans')
  await expect(rows(page)).toHaveText('Review plans')
  const { items } = await planner.state()
  expect(items.find((i) => i.title === 'Make a list')?.plans).toEqual([])
  expect(items.find((i) => i.title === 'Review plans')?.plans).toMatchObject([{ day: iso(today()), start: null }])
}

test('the Lists and Day add buttons focus the new title on desktop', async ({ page, planner }) => {
  await typeAfterAdd(page, planner, false)
})

test('the task stripe follows keyboard focus after an editor save', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0].id
  await planner.op('create_task', { title: 'First', list_id: inbox })
  await button(page, 'New task').click()
  const editor = page.getByRole('dialog', { name: 'New item' })
  await editor.getByLabel('Title', { exact: true }).fill('Second')
  await editor.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(editor).toHaveCount(0)
  const tasks = page.locator('.entries .listTask')
  await expect(tasks).toHaveCount(2)
  await expect(tasks.last()).toHaveCSS('box-shadow', 'none')
  await field(page).focus()
  await page.keyboard.press('Tab')
  await tasks.first().locator('.listTitle').focus()
  await page.keyboard.press('ArrowDown')
  await expect(tasks.last().locator('.listTitle')).toBeFocused()
  await expect(tasks.last()).not.toHaveCSS('box-shadow', 'none')
  await page.keyboard.press('ArrowUp')
  await expect(tasks.first().locator('.listTitle')).toBeFocused()
  await expect(tasks.first()).not.toHaveCSS('box-shadow', 'none')
  await expect(tasks.last()).toHaveCSS('box-shadow', 'none')
})

test('Add to top follows quick entry and the editor, keeping Day and list order independent', async ({
  page,
  planner,
}, info) => {
  const list = page.locator('.entries .listTitle')
  const editor = page.getByRole('dialog', { name: 'New item' })
  const top = editor.getByRole('checkbox', { name: 'Add to top' })
  const quick = async (title: string) => {
    await field(page).fill(title)
    await field(page).press('Enter')
    await expect(field(page)).toHaveValue('')
    await expect(field(page)).toBeFocused()
  }
  const submit = async (title: string) => {
    await editor.getByLabel('Title', { exact: true }).fill(title)
    await editor.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(editor).toHaveCount(0)
  }
  await quick('First')
  await quick('Second')
  await expect(list).toHaveText(['First', 'Second'])
  await button(page, 'New task').click()
  await expect(top).not.toBeChecked()
  await top.check()
  await editor.screenshot({ path: info.outputPath('add-to-top.png') })
  await submit('Third')
  await expect(list).toHaveText(['Third', 'First', 'Second'])
  await expect.poll(async () => (await planner.state()).settings.addToTop).toBe(true)
  await page.reload()
  await quick('Fourth')
  await expect(list).toHaveText(['Fourth', 'Third', 'First', 'Second'])
  await button(page, 'Add to Today · First').click()
  await expect(button(page, 'Remove from Today · First')).toBeVisible()
  await button(page, 'Add to Today · Second').click()
  await expect(button(page, 'Remove from Today · Second')).toBeVisible()
  await tab(page, 'Day').click()
  await expect(rows(page)).toHaveText(['Second', 'First'])
  await button(page, 'New task').click()
  await expect(top).toBeChecked()
  await submit('Day editor')
  await quick('Day quick')
  await expect(rows(page)).toHaveText(['Day quick', 'Day editor', 'Second', 'First'])
  await button(page, 'Undo last change').click()
  await expect(rows(page)).toHaveText(['Day editor', 'Second', 'First'])
  await button(page, 'Next day').click()
  await quick('Tomorrow')
  await quick('Before tomorrow')
  await expect(rows(page)).toHaveText(['Before tomorrow', 'Tomorrow'])
  await tab(page, 'Lists').click()
  await expect(list).toHaveText([
    'Fourth',
    'Third',
    'First',
    'Second',
    'Day editor',
    'Tomorrow',
    'Before tomorrow',
  ])
  await button(page, 'Settings').click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const choice = settings.getByRole('checkbox', { name: 'Add to top' })
  await expect(choice).toBeChecked()
  await choice.uncheck()
  await page.keyboard.press('Escape')
  await quick('Last')
  await expect(list.last()).toHaveText('Last')
  await button(page, 'New task').click()
  await expect(top).not.toBeChecked()
  await top.check()
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect.poll(async () => (await planner.state()).settings.addToTop).toBe(true)
  await button(page, 'New task').click()
  await expect(top).toBeChecked()
  await top.uncheck()
  await submit('Append this one')
  await expect(list.last()).toHaveText('Append this one')
  await quick('Append the next one')
  await expect(list.last()).toHaveText('Append the next one')
})

test('Add to top in Calendar and the existing-task picker only orders that date', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Read' })
  const planned = await planner.op('create_task', { list_id, title: 'Walk' })
  await planner.op('add_to_day_list', { task_id: planned.id })
  await tab(page, 'Day').click()
  await button(page, 'New task').click()
  await button(page, 'Existing task').click()
  await pickOption(page, 'Existing task', 'Read · Inbox')
  const editor = page.getByRole('dialog')
  const top = editor.getByRole('checkbox', { name: 'Add to top' })
  const save = editor.getByRole('button', { name: 'Add', exact: true })
  await expect(editor.getByRole('button', { name: 'More options' })).toHaveCount(0)
  await editor.getByLabel('Placement').selectOption('slot')
  await expect(top).toHaveCount(0)
  await editor.getByLabel('Placement').selectOption('day')
  await top.check()
  await save.click()
  await expect(rows(page)).toHaveText(['Read', 'Walk'])
  await tab(page, 'Calendar').click()
  await button(page, 'New').click()
  await expect(top).toBeChecked()
  await editor.getByLabel('Title', { exact: true }).fill('Write')
  await save.click()
  await expect(page.locator('.dayTasks.today .taskName .clip')).toHaveText(['Write', 'Read', 'Walk'])
  await button(page, 'New').click()
  await editor.getByLabel('Placement').selectOption('slot')
  await expect(top).toHaveCount(0)
  await editor.getByLabel('Title', { exact: true }).fill('Timed task')
  await save.click()
  await expect(page.locator('.blockItem')).toContainText('Timed task')
  await button(page, 'Add unscheduled task').click()
  await expect(top).toBeChecked()
  await editor.getByLabel('Title', { exact: true }).fill('Unscheduled task')
  await save.click()
  await tab(page, 'Lists').click()
  await expect(page.locator('.entries .listTitle')).toHaveText([
    'Unscheduled task',
    'Read',
    'Walk',
    'Write',
    'Timed task',
  ])
})

test('the Lists heading has a pencil and timer, and New task uses the selected list', async ({
  page,
  planner,
}, info) => {
  const errands = await planner.op('create_list', { name: 'Errands' })
  await button(page, 'Errands').click()
  const newTask = page.locator('.topbar').getByRole('button', { name: 'New task', exact: true })
  const pencil = button(page, 'Edit list')
  const header = page.locator('.catalogHead')
  const checkPencil = async () => {
    const title = (await header.getByRole('heading', { name: 'Errands', exact: true }).boundingBox())!
    const edit = (await pencil.boundingBox())!
    const gap = edit.x - (title.x + title.width)
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThanOrEqual(12)
    expect(Math.abs(edit.y + edit.height / 2 - (title.y + title.height / 2))).toBeLessThan(1)
  }
  await expect(newTask).toBeVisible()
  await expect(header.getByRole('button')).toHaveCount(2)
  await expect(button(page, 'Edit estimates')).toBeDisabled()
  await checkPencil()
  await page.screenshot({ path: info.outputPath('lists-toolbar.png'), animations: 'disabled' })
  await newTask.click()
  const modal = page.getByRole('dialog', { name: 'New item' })
  await expect(pickerButton(modal, 'List')).toHaveText('Errands')
  await expect(modal.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused()
  expect((await planner.state()).items).toHaveLength(0)
  await page.keyboard.type('Buy milk')
  await modal.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('.entries .listTitle')).toHaveText('Buy milk')
  expect((await planner.state()).items).toMatchObject([{ title: 'Buy milk', list: errands.id, plans: [] }])
  await page.setViewportSize({ width: 384, height: 730 })
  await expect(button(page, 'New item')).toHaveClass(/fab/)
  await expect(header.getByRole('button')).toHaveCount(2)
  await expect(button(page, 'Edit estimates')).toBeEnabled()
  await checkPencil()
  await page.screenshot({ path: info.outputPath('lists-phone.png'), animations: 'disabled' })
})

test('quick entry and the editor agree on Inbox even after reordering lists, and only Day plans the task', async ({
  page,
  planner,
}, info) => {
  const inbox = (await planner.state()).lists[0]
  const errands = await planner.op('create_list', { name: 'Errands' })
  await planner.op('reorder_list', { id: errands.id, expected_revision: errands.revision, before: inbox.id })
  await button(page, 'All tasks').click()
  const input = field(page)
  const target = destination(page)
  await expectChoices(page, 'Save in list', ['Errands', 'Inbox'])
  await expect(target).toHaveText('Inbox')
  await button(page, 'New task').click()
  await expect(pickerButton(page.getByRole('dialog'), 'List')).toHaveText('Inbox')
  await page.keyboard.press('Escape')
  await input.fill('Read the news')
  await input.press('Enter')
  await expect(input).toHaveValue('')
  await expect(input).toBeFocused()
  expect((await planner.state()).items).toMatchObject([{ title: 'Read the news', list: inbox.id, plans: [] }])
  await tab(page, 'Day').click()
  await button(page, 'Next day').click()
  const tomorrow = today() + 1
  await expect(target).toHaveText('Inbox')
  await input.fill('Breakfast')
  await add(page).click()
  await expect(rows(page)).toHaveText(['Breakfast'])
  await expect(input).toBeFocused()
  await expect(page.locator('.toast')).toHaveText('Added to Inbox · ' + name(tomorrow))
  await pickOption(page, 'Save in list', 'Errands')
  await input.fill('Groceries')
  await input.press('Enter')
  await expect(rows(page)).toHaveText(['Breakfast', 'Groceries'])
  await expect(target).toHaveText('Errands')
  await expect(input).toBeFocused()
  const scheduled = (await planner.state()).items.filter((i) => i.plans.length)
  expect(scheduled).toHaveLength(2)
  expect(scheduled.find((i) => i.title === 'Breakfast')).toMatchObject({
    list: inbox.id,
    plans: [{ day: iso(tomorrow), start: null }],
  })
  expect(scheduled.find((i) => i.title === 'Groceries')).toMatchObject({
    list: errands.id,
    plans: [{ day: iso(tomorrow), start: null }],
  })
  await page.screenshot({ path: info.outputPath('day-desktop.png') })
  await button(page, 'Undo last change').click()
  await expect(rows(page)).toHaveText(['Breakfast'])
  expect((await planner.state()).items.map((x) => x.title)).not.toContain('Groceries')
  await button(page, 'Jump to today').click()
  await expect(rows(page)).toHaveCount(0)
  await tab(page, 'Lists').click()
  await button(page, 'Inbox').click()
  await expect(page.locator('.entries .listTitle')).toHaveText(['Read the news', 'Breakfast'])
})

const listRows = (page: Page) => page.locator('.entries .listTitle')
async function duplicate(page: Page, title: string, copy: string) {
  await button(page, 'Actions for ' + title).click()
  await page.getByRole('menuitem', { name: 'Duplicate task' }).click()
  const dialog = page.getByRole('dialog', { name: 'Duplicate task' })
  await dialog.getByRole('textbox', { name: 'Title' }).fill(copy)
  await dialog.getByRole('button', { name: 'Duplicate', exact: true }).click()
  await expect(dialog).toHaveCount(0)
}
async function locate(page: Page, title: string) {
  await button(page, 'Search').click()
  await page.getByRole('combobox').fill(title)
  await page.getByRole('option', { name: new RegExp('^' + title) }).click()
}

test('a draft and its list stay while other tasks are added, copied and found in the same list', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const errands = await planner.op('create_list', { name: 'Errands' })
  await planner.op('create_task', { list_id: inbox, title: 'Read' })
  await planner.op('create_view', { name: 'Work', all_lists: true })
  const search = page.getByRole('searchbox', { name: 'Filter tasks' })
  const draft = async (text: string, list?: string) => {
    await expect(field(page)).toHaveValue(text)
    if (list) await expect(destination(page)).toHaveText(list)
  }
  await button(page, 'All tasks').click()
  await pickOption(page, 'Save in list', 'Errands')
  await field(page).fill('Buy stamps')

  // Showing the copy still clears a filter that would hide it.
  await search.fill('Read')
  await duplicate(page, 'Read', 'Walk')
  await expect(search).toHaveValue('')
  await expect(listRows(page)).toHaveText(['Read', 'Walk'])
  await draft('Buy stamps', 'Errands')

  await search.fill('Read')
  await button(page, 'New task').click()
  const editor = page.getByRole('dialog', { name: 'New item' })
  await editor.getByLabel('Title', { exact: true }).fill('Write')
  await editor.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(editor).toHaveCount(0)
  await expect(search).toHaveValue('')
  await expect(listRows(page)).toHaveText(['Read', 'Walk', 'Write'])
  await draft('Buy stamps', 'Errands')

  // Adding the draft clears it, and showing another task doesn't bring it back.
  await field(page).press('Enter')
  await draft('', 'Errands')
  await expect(listRows(page)).toHaveText(['Read', 'Walk', 'Write', 'Buy stamps'])
  await duplicate(page, 'Read', 'Run')
  await draft('')
  const { items } = await planner.state()
  expect(items.filter((i) => i.title === 'Buy stamps')).toMatchObject([{ list: errands.id }])
  expect(items).toHaveLength(5)

  // A draft belongs to the list and saved view it was typed in.
  await field(page).fill('Call home')
  await button(page, 'Inbox').click()
  await draft('')
  await field(page).fill('Water plants')
  await locate(page, 'Walk')
  await expect(page.getByRole('heading', { name: 'Inbox', exact: true })).toBeVisible()
  await draft('Water plants')
  await button(page, 'All tasks').click()
  await draft('')
  await pickOption(page, 'Save in list', 'Errands')
  await field(page).fill('Call home')
  await chooseView(page, 'Work')
  await draft('', 'Inbox')
  await chooseView(page, 'Everything')
  await draft('', 'Inbox')
})

/** Undo is unavailable while a change is being saved. */
const settled = (page: Page) => expect(button(page, 'Undo last change')).toBeEnabled()
const filterText = (page: Page) => page.getByRole('searchbox', { name: 'Filter tasks' })
const status = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Task status' }).getByRole('button', { name, exact: true })

test('a slow save clears only its own title and leaves a task found or filtered since on screen', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Read' })
  const { id, revision } = await planner.op('create_task', { list_id, title: 'Paid' })
  await planner.op('complete_task', { id, expected_revision: revision })
  await button(page, 'Inbox').click()
  let held: Promise<void> | undefined
  await page.route('**/api/batch', async (route) => {
    await held
    await route.continue()
  })
  const slowly = async (title: string, during: () => Promise<void>) => {
    let release = () => {}
    held = new Promise<void>((resolve) => (release = resolve))
    await field(page).fill(title)
    await field(page).press('Enter')
    await expect(add(page)).toBeDisabled()
    await during()
    await expect(add(page)).toBeDisabled()
    release()
    await settled(page)
    expect((await planner.state()).items.map((i) => i.title)).toContain(title)
  }
  await slowly('First', async () => {
    await locate(page, 'Read')
    await expect(field(page)).toHaveValue('First')
  })
  await expect(field(page)).toHaveValue('')
  await expect(listRows(page)).toHaveText(['Read', 'First'])

  await slowly('Second', async () => {
    await locate(page, 'Read')
    await field(page).fill('Typed since')
    await expect(field(page)).toHaveValue('Typed since')
  })
  await expect(listRows(page)).toHaveText(['Read', 'First', 'Second'])
  await expect(field(page)).toHaveValue('Typed since')

  // Finding a completed task shows every status. The added task fits there too.
  await slowly('Third', async () => {
    await locate(page, 'Paid')
    await expect(status(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  })
  await expect(field(page)).toHaveValue('')
  await expect(listRows(page)).toHaveText(['Read', 'Paid', 'First', 'Second', 'Third'])
  await expect(status(page, 'All')).toHaveAttribute('aria-pressed', 'true')

  await slowly('Fourth', async () => {
    await status(page, 'Done').click()
    await filterText(page).fill('Pa')
  })
  await expect(field(page)).toHaveValue('')
  await expect(filterText(page)).toHaveValue('Pa')
  await expect(listRows(page)).toHaveText(['Paid'])

  // A filter that was already there gives way to the new task.
  await slowly('Fifth', async () => {})
  await expect(filterText(page)).toHaveValue('')
  await expect(listRows(page)).toHaveText(['Read', 'First', 'Second', 'Third', 'Fourth', 'Fifth'])
})

/** Lose, hold or refuse the next saves. `sent` has the body of every request. */
async function losses(page: Page) {
  const fault = page.locator('.plannerFault')
  const sent: string[] = []
  let losing = 0
  let refusing = false
  let held: Promise<void> | undefined
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postData()!)
    await held
    if (refusing) {
      refusing = false
      const error = { code: 'conflict', message: 'Check the latest changes.' }
      return route.fulfill({ status: 409, json: { error } })
    }
    if (!losing) return route.continue()
    losing--
    await route.fetch()
    await route.abort()
  })
  // The server saves both sends of the next request, but neither reply arrives.
  const lose = async (title: string, submit = () => field(page).press('Enter')) => {
    losing = 2
    await field(page).fill(title)
    await submit()
    await expect.poll(() => losing).toBe(0)
    await expect(fault).toBeVisible()
    await expect(field(page)).toHaveValue(title)
  }
  const refuse = () => (refusing = true)
  const hold = () => {
    let release = () => {}
    held = new Promise<void>((resolve) => (release = resolve))
    return () => release()
  }
  return { fault, sent, lose, refuse, hold }
}

test('Retry after lost replies adds a title once and clears only that draft', async ({ page, planner }) => {
  await planner.op('create_list', { name: 'Errands' })
  await planner.op('create_view', { name: 'Work', all_lists: true })
  const { fault, lose } = await losses(page)
  const retry = async (title: string) => {
    const reply = page.waitForResponse('**/api/batch')
    await fault.getByRole('button', { name: 'Retry' }).click()
    expect((await reply).ok()).toBe(true)
    await settled(page)
    await expect(fault).toHaveCount(0)
    expect((await planner.state()).items.filter((i) => i.title === title)).toHaveLength(1)
  }
  for (const view of ['Lists', 'Day']) {
    await tab(page, view).click()
    await status(page, 'Done').click()
    await lose(view + ' once')
    await retry(view + ' once')
    await expect(page.locator('.toast')).toHaveText(/^Added to Inbox/)
    await expect(field(page)).toHaveValue('')
    await expect(status(page, 'Open')).toHaveAttribute('aria-pressed', 'true')
    // Enter on the empty field has nothing left to add again.
    await field(page).press('Enter')

    await lose(view + ' edited')
    await field(page).fill(view + ' newer')
    await status(page, 'Done').click()
    await retry(view + ' edited')
    await expect(page.locator('.toast')).toHaveText(/^Added to Inbox/)
    await expect(field(page)).toHaveValue(view + ' newer')
    await expect(status(page, 'Done')).toHaveAttribute('aria-pressed', 'true')
    await status(page, 'Open').click()
  }
  // Another list or saved view has its own draft and filters, even with the same title.
  await tab(page, 'Lists').click()
  for (const [title, leave] of [
    ['Elsewhere', () => button(page, 'Errands').click()],
    ['Other view', () => chooseView(page, 'Work')],
  ] as const) {
    await chooseView(page, 'Everything')
    await button(page, 'All tasks').click()
    await status(page, 'Done').click()
    await lose(title)
    await leave()
    if (title === 'Elsewhere') await status(page, 'Done').click()
    await expect(field(page)).toHaveValue('')
    await field(page).fill(title)
    await retry(title)
    await expect(field(page)).toHaveValue(title)
    await expect(status(page, 'Done')).toHaveAttribute('aria-pressed', 'true')
  }
  expect((await planner.state()).items).toHaveLength(6)
})

test('adding an unchanged title again after lost replies repeats that request until it is confirmed', async ({
  page,
  planner,
}) => {
  const { fault, sent, lose } = await losses(page)
  const titled = async (title: string) => (await planner.state()).items.filter((i) => i.title === title)
  const submits = { Enter: () => field(page).press('Enter'), Add: () => add(page).click() }
  for (const view of ['Lists', 'Day'])
    for (const [key, submit] of Object.entries(submits)) {
      const title = view + ' ' + key
      await tab(page, view).click()
      await status(page, 'Done').click()
      sent.length = 0
      await lose(title, submit)
      // Still unconfirmed after a second try. Changing the text and back is no new draft either.
      await lose(title, submit)
      await field(page).fill(title + ' tomorrow')
      await field(page).fill(title)
      await submit()
      await settled(page)
      await expect(field(page)).toHaveValue('')
      await expect(fault).toHaveCount(0)
      await expect(page.locator('.toast')).toHaveText(/^Added to Inbox/)
      await expect(status(page, 'Open')).toHaveAttribute('aria-pressed', 'true')
      expect(sent).toHaveLength(5)
      expect(new Set(sent).size).toBe(1)
      expect(await titled(title)).toHaveLength(1)

      // The same title after a confirmed save is another task.
      await field(page).fill(title)
      await submit()
      await settled(page)
      await expect(field(page)).toHaveValue('')
      expect(await titled(title)).toHaveLength(2)
      expect(new Set(sent).size).toBe(2)
    }
})

test('a changed or confirmed draft after lost replies is a new task', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0]
  const errands = await planner.op('create_list', { name: 'Errands' })
  const tags = [
    await planner.op('create_tag', { name: 'call' }),
    await planner.op('create_tag', { name: 'email' }),
  ]
  await planner.op('create_view', { name: 'Contact', all_lists: true, tags_any: tags.map((t) => t.id) })
  const { fault, sent, lose } = await losses(page)
  const titled = async (title: string) => (await planner.state()).items.filter((i) => i.title === title)
  const submit = async () => {
    await field(page).press('Enter')
    await settled(page)
    await expect(field(page)).toHaveValue('')
    await expect(fault).toHaveCount(0)
  }

  await lose('Buy stamps')
  await field(page).fill('Buy envelopes')
  await submit()
  expect(await titled('Buy stamps')).toHaveLength(1)
  expect(await titled('Buy envelopes')).toHaveLength(1)

  // Retry confirms the first one while the field holds newer text.
  await lose('Water plants')
  await field(page).fill('Newer')
  await fault.getByRole('button', { name: 'Retry' }).click()
  await settled(page)
  await expect(field(page)).toHaveValue('Newer')
  await field(page).fill('Water plants')
  await submit()
  expect(await titled('Water plants')).toHaveLength(2)

  await lose('Post letter')
  await pickOption(page, 'Save in list', 'Errands')
  await submit()
  expect((await titled('Post letter')).map((i) => i.list).sort()).toEqual([inbox.id, errands.id].sort())

  await tab(page, 'Day').click()
  await lose('Stretch')
  await button(page, 'Next day').click()
  await submit()
  expect((await titled('Stretch')).map((i) => i.plans[0].day).sort()).toEqual([iso(today()), iso(today() + 1)])
  await button(page, 'Jump to today').click()

  await chooseView(page, 'Contact')
  const tagged = (tag: string) => async () => {
    await field(page).press('Enter')
    await page
      .getByRole('dialog', { name: 'Choose a tag' })
      .getByRole('button', { name: '#' + tag })
      .click()
  }
  sent.length = 0
  await lose('Ask Sam', tagged('call'))
  await tagged('call')()
  await settled(page)
  await expect(field(page)).toHaveValue('')
  expect(new Set(sent).size).toBe(1)
  expect((await titled('Ask Sam')).map((i) => i.tags)).toEqual([[tags[0].id]])
  await lose('Ask Kim', tagged('call'))
  await tagged('email')()
  await settled(page)
  await expect(field(page)).toHaveValue('')
  expect((await titled('Ask Kim')).flatMap((i) => i.tags).sort()).toEqual(tags.map((t) => t.id).sort())
})

for (const variant of ['tag', 'list'])
  test(`switching back to the first ${variant} repeats the matching unanswered quick entry`, async ({
    page,
    planner,
  }) => {
    const byTag = variant === 'tag'
    if (byTag) {
      const call = await planner.op('create_tag', { name: 'call' })
      const email = await planner.op('create_tag', { name: 'email' })
      await planner.op('create_view', { name: 'Contact', all_lists: true, tags_any: [call.id, email.id] })
      await chooseView(page, 'Contact')
    } else await planner.op('create_list', { name: 'Errands' })
    const submit = async (second = false) => {
      const target = second ? 'Errands' : 'Inbox'
      if (!byTag && (await destination(page).textContent()) !== target)
        await pickOption(page, 'Save in list', target)
      await field(page).press('Enter')
      if (byTag)
        await page
          .getByRole('dialog', { name: 'Choose a tag' })
          .getByRole('button', { name: second ? '#email' : '#call' })
          .click()
    }
    const { sent, lose } = await losses(page)
    await lose('Ask Sam', () => submit())
    await lose('Ask Sam', () => submit(true))
    await submit()
    await expect(field(page)).toHaveValue('')
    expect(sent).toHaveLength(5)
    expect(sent[2]).not.toBe(sent[0])
    expect(sent[4]).toBe(sent[0])
    expect((await planner.state()).items).toHaveLength(2)

    // A successful save empties the field and releases both arrived attempts.
    await field(page).fill('Ask Sam')
    await submit(true)
    await expect(field(page)).toHaveValue('')
    expect(sent[5]).not.toBe(sent[2])
    expect((await planner.state()).items).toHaveLength(3)
  })

for (const [before, after] of [
  ['call', undefined],
  [undefined, 'call'],
  [undefined, 'email'],
] as const)
  test(`a remote tag chooser change from ${before ?? 'automatic'} to ${after ?? 'automatic'} keeps only the intended tasks`, async ({
    page,
    planner,
  }) => {
    const list_id = (await planner.state()).lists[0].id
    const call = (await planner.op('create_tag', { name: 'call' })).id
    const email = (await planner.op('create_tag', { name: 'email' })).id
    await planner.op('create_task', { list_id, title: 'Email only', tags: [email] })
    const matching = (chooser?: string) => ({ all_lists: true, tags_any: chooser ? [call, email] : [call] })
    const view = await planner.op('create_view', { name: 'Contact', ...matching(before) })
    await chooseView(page, 'Contact')
    const marker = listRows(page).filter({ hasText: 'Email only' })
    await expect(marker).toHaveCount(before ? 1 : 0)
    const submit = async (choice?: string) => {
      await field(page).press('Enter')
      if (choice)
        await page
          .getByRole('dialog', { name: 'Choose a tag' })
          .getByRole('button', { name: '#' + choice })
          .click()
    }
    const { sent, lose } = await losses(page)
    await lose('Ask Sam', () => submit(before))
    await planner.op('update_view', {
      focus_on_open: 'keep',
      id: view.id,
      expected_revision: view.revision,
      ...matching(after),
    })
    await expect(marker).toHaveCount(after ? 1 : 0)
    await submit(after)
    await expect(field(page)).toHaveValue('')
    const tasks = (await planner.state()).items.filter((i) => i.title === 'Ask Sam')
    expect(sent).toHaveLength(3)
    expect(new Set(sent).size).toBe(after === 'email' ? 2 : 1)
    expect(tasks.map((i) => i.tags)).toEqual(after === 'email' ? [[call], [email]] : [[call]])
  })

test('an unconfirmed title is added once after its list or tag is renamed elsewhere', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0]
  const errands = await planner.op('create_list', { name: 'Errands' })
  const call = await planner.op('create_tag', { name: 'call' })
  const work = await planner.op('create_tag', { name: 'work' })
  await planner.op('create_view', { name: 'Calls', all_lists: true, tags_all: [call.id, work.id] })
  const { sent, lose } = await losses(page)
  const addAgain = async (title: string) => {
    await field(page).press('Enter')
    await settled(page)
    await expect(field(page)).toHaveValue('')
    expect(new Set(sent).size).toBe(1)
    const added = (await planner.state()).items.filter((i) => i.title === title)
    expect(added).toHaveLength(1)
    sent.length = 0
    return added[0]
  }

  // The default list also stays, even when another one would now be the default.
  await expect(destination(page)).toHaveText('Inbox')
  await lose('Read mail')
  const home = await planner.op('rename_list', { id: inbox.id, expected_revision: inbox.revision, name: 'Home' })
  await planner.op('reorder_list', { id: inbox.id, expected_revision: home.revision, after: errands.id })
  await expectChoices(page, 'Save in list', ['Errands', 'Home'])
  await expect(destination(page)).toHaveText('Home')
  expect((await addAgain('Read mail')).list).toBe(inbox.id)

  await pickOption(page, 'Save in list', 'Errands')
  await lose('Buy soap')
  const { revision } = (await planner.state()).lists.find((l) => l.id === errands.id)!
  await planner.op('rename_list', { id: errands.id, expected_revision: revision, name: 'Shops' })
  await expect(destination(page)).toHaveText('Shops')
  expect((await addAgain('Buy soap')).list).toBe(errands.id)
  await pickOption(page, 'Save in list', 'Home')
  await expect(destination(page)).toHaveText('Home')

  await chooseView(page, 'Calls')
  await tab(page, 'Day').click()
  await lose('Ring Sam')
  // Its new name also sorts after the other tag.
  await planner.op('rename_tag', { id: call.id, expected_revision: call.revision, name: 'zoom' })
  await expect(page.getByRole('button', { name: /^zoom/ })).toBeVisible()
  expect((await addAgain('Ring Sam')).tags.sort()).toEqual([call.id, work.id].sort())
})

for (const view of ['Lists', 'Day'])
  test(`an unconfirmed title in ${view} stays in the only list when an Inbox is added elsewhere`, async ({
    page,
    planner,
  }) => {
    const only = (await planner.state()).lists[0]
    await planner.op('rename_list', { id: only.id, expected_revision: only.revision, name: 'Home' })
    await tab(page, view).click()
    await expect(field(page)).toHaveAttribute('placeholder', 'Add a task to Home')
    await expect(destination(page)).toHaveCount(0)
    const { sent, lose } = await losses(page)
    await lose('Buy soap')
    // A new draft would now default to Inbox.
    await planner.op('create_list', { name: 'Inbox' })
    await expectChoices(page, 'Save in list', ['Home', 'Inbox'])
    await expect(destination(page)).toHaveText('Home')
    await field(page).press('Enter')
    await settled(page)
    await expect(field(page)).toHaveValue('')
    expect(new Set(sent).size).toBe(1)
    expect((await planner.state()).items).toMatchObject([{ title: 'Buy soap', list: only.id }])

    // Another list is still one choice away.
    await pickOption(page, 'Save in list', 'Inbox')
    await field(page).fill('Buy soap')
    await field(page).press('Enter')
    await settled(page)
    const { items, lists } = await planner.state()
    const inbox = lists.find((l) => l.name === 'Inbox')!
    expect(items.map((i) => i.list).sort()).toEqual([only.id, inbox.id].sort())
  })

test('Retry leaves with the draft or the task it belongs to', async ({ page, planner }) => {
  await planner.op('create_list', { name: 'Errands' })
  await planner.op('create_task', { title: 'Read', list_id: (await planner.state()).lists[0].id })
  const { fault, lose, refuse, hold } = await losses(page)
  const titled = async (title: string) => (await planner.state()).items.filter((i) => i.title === title)
  const row = (title: string) => listRows(page).filter({ hasText: title })
  const remove = async (title: string) => {
    const [{ id, revision }] = await titled(title)
    await planner.op('delete_task', { id, expected_revision: revision })
  }
  const submit = async (title: string, count: number) => {
    await field(page).press('Enter')
    await settled(page)
    await expect(field(page)).toHaveValue('')
    await expect(row(title)).toHaveCount(count)
    expect(await titled(title)).toHaveLength(count)
  }
  const retry = fault.getByRole('button', { name: 'Retry' })

  // The task is in the list, so an emptied field starts over.
  await lose('Sweep')
  await expect(row('Sweep')).toHaveCount(1)
  await field(page).fill('')
  await expect(fault).toHaveCount(0)
  await field(page).fill('Sweep')
  await submit('Sweep', 2)

  // The same while Retry is still waiting for its reply.
  await lose('Iron')
  await expect(row('Iron')).toHaveCount(1)
  const release = hold()
  await retry.click()
  await expect(button(page, 'Undo last change')).toBeDisabled()
  await field(page).fill('')
  await field(page).fill('Iron')
  release()
  await settled(page)
  await expect(field(page)).toHaveValue('Iron')
  await submit('Iron', 2)

  // Repeating the request for a deleted task would add nothing.
  await lose('Dust')
  await expect(row('Dust')).toHaveCount(1)
  await remove('Dust')
  await expect(row('Dust')).toHaveCount(0)
  await expect(fault).toHaveCount(0)
  await expect(field(page)).toHaveValue('Dust')
  await submit('Dust', 1)

  // Quick entry for this list is gone by the time the task is deleted.
  await button(page, 'Inbox').click()
  await lose('Mop')
  await expect(row('Mop')).toHaveCount(1)
  await button(page, 'Errands').click()
  await expect(retry).toBeVisible()
  await remove('Mop')
  await expect(fault).toHaveCount(0)
  await button(page, 'Inbox').click()
  await expect(row('Mop')).toHaveCount(0)

  // An error from something else stays.
  await lose('Vacuum')
  await expect(row('Vacuum')).toHaveCount(1)
  refuse()
  await button(page, 'Complete Read').click()
  await expect(fault).toContainText('Check the latest changes.')
  await field(page).fill('')
  await field(page).fill('Vacuum')
  await submit('Vacuum', 2)

  // Deleted before this page could show it.
  let cut = true
  await page.route('**/api/sync/pull*', (route) => (cut ? route.abort() : route.continue()))
  await lose('Polish')
  await remove('Polish')
  await expect(row('Polish')).toHaveCount(0)
  cut = false
  await retry.click()
  await expect(page.locator('.toast')).toHaveText(/^This task was added, then deleted elsewhere/)
  await expect(field(page)).toHaveValue('Polish')
  await expect(fault).toHaveCount(0)
  await submit('Polish', 1)
})

test('changing dates during a save preserves newly typed text without carrying the old task or toast forward', async ({
  page,
  planner,
}) => {
  await tab(page, 'Day').click()
  const input = field(page)
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/batch', async (route) => {
    const result = await route.fetch()
    await held
    await route.fulfill({ response: result })
  })
  try {
    await input.fill('Today only')
    await input.press('Enter')
    await expect(rows(page)).toHaveText('Today only')
    await button(page, 'Next day').click()
    await input.fill('Next draft')
    await expect(add(page)).toBeDisabled()
    release()
    await expect(add(page)).toBeEnabled()
    await expect(input).toHaveValue('Next draft')
    await expect(rows(page)).toHaveCount(0)
    expect(await page.locator('.toast').count()).toBe(0)
    await input.press('Enter')
    await expect(rows(page)).toHaveText('Next draft')
    const { items } = await planner.state()
    expect(items.map((i) => i.plans[0].day)).toEqual([iso(today()), iso(today() + 1)])
  } finally {
    release()
  }
})

test('a failed Day addition keeps the title and chosen list for resubmission', async ({ page, planner }) => {
  const work = await planner.op('create_list', { name: 'Work' })
  await tab(page, 'Day').click()
  await pickOption(page, 'Save in list', 'Work')
  await field(page).fill('Review proposal')
  // Removing a route can strand the refresh that follows the refusal, so this one stays.
  const operations: string[] = []
  await page.route('**/api/batch', (route) => {
    operations.push(route.request().postDataJSON().operation_id)
    if (operations.length > 1) return route.continue()
    return route.fulfill({
      status: 409,
      json: { error: { code: 'conflict', message: 'Check the latest changes.' } },
    })
  })
  await add(page).click()
  await expect(page.getByRole('alert')).toContainText('Check the latest changes.')
  await expect(field(page)).toHaveValue('Review proposal')
  await expect(destination(page)).toHaveText('Work')
  expect((await planner.state()).items).toHaveLength(0)
  await field(page).press('Enter')
  await expect(rows(page)).toHaveText('Review proposal')
  await expect(field(page)).toHaveValue('')
  // A refusal is an answer, so the next try is a new request.
  expect(new Set(operations).size).toBe(2)
  expect((await planner.state()).items).toMatchObject([
    { list: work.id, plans: [{ day: iso(today()), start: null }] },
  ])
})

test('only a deliberate outside click dismisses the date picker and leaves the page behind it alone', async ({
  page,
  planner,
}) => {
  await page.goto(planner.origin)
  await tab(page, 'Day').click()
  const switcher = page.getByRole('button', { name: /^Choose date ·/ })
  const modal = page.getByRole('dialog')
  const label = await switcher.innerText()
  await switcher.click()
  await expect(modal).toBeVisible()
  const { x, y } = (await modal.boundingBox())!
  await page.mouse.click(x + 4, y + 115)
  await expect(modal).toBeVisible()
  await page.mouse.move(x + 46, y + 24)
  await page.mouse.down()
  await page.mouse.move(8, 8, { steps: 5 })
  await page.mouse.up()
  await expect(modal).toBeVisible()
  const calendar = (await tab(page, 'Calendar').boundingBox())!
  await page.mouse.click(calendar.x + calendar.width / 2, calendar.y + calendar.height / 2)
  await expect(modal).toHaveCount(0)
  await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
  await expect(switcher).toHaveText(label)
  await expect(switcher).toBeFocused()
  await switcher.click()
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
})

test.describe('Phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 640 } })
  test('the Lists and Day add buttons focus the new title on a phone', async ({ page, planner }) => {
    await typeAfterAdd(page, planner, true)
  })

  test('a new task scrolls into view once, then looks like its neighbors on touch', async ({
    page,
    planner,
  }, info) => {
    const inbox = (await planner.state()).lists[0].id
    for (let n = 1; n <= 12; n++) await planner.op('create_task', { title: 'Task ' + n, list_id: inbox })
    const list = page.locator('.entries .listTask')
    const pane = page.locator('.catalog')
    const addFromEditor = async (name: string) => {
      await button(page, 'New item').tap()
      const editor = page.getByRole('dialog', { name: 'New item' })
      await editor.getByLabel('Title', { exact: true }).fill(name)
      await editor.getByRole('button', { name: 'Add', exact: true }).tap()
      await expect(editor).toHaveCount(0)
      const row = list.filter({ has: page.getByRole('button', { name, exact: true }) })
      await expect(row).toBeInViewport({ ratio: 0.99 })
      await expect(row).toHaveCSS('box-shadow', 'none')
      return row
    }
    const added = await addFromEditor('Book tickets')
    const savedRow = (await added.boundingBox())!
    expect(savedRow.y + savedRow.height).toBeLessThan((await button(page, 'New item').boundingBox())!.y)
    await added.evaluate(async (el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    const background = await list.first().evaluate((el) => getComputedStyle(el).backgroundColor)
    await expect(added).toHaveCSS('background-color', background)
    await page.screenshot({ path: info.outputPath('after-add.png') })
    await pane.evaluate((el) => el.scrollTo(0, 0))
    await expect(pane).toHaveJSProperty('scrollTop', 0)
    await tab(page, 'Day').tap()
    await tab(page, 'Lists').tap()
    await expect(pane).toHaveJSProperty('scrollTop', 0)
    await expect(added).not.toBeInViewport()
    for (let jump = 0; jump < 2; jump++) {
      await button(page, 'Search').tap()
      await page.getByRole('combobox').fill('Book tickets')
      await page.getByRole('option', { name: /^Book tickets/ }).tap()
      await expect(added).toBeInViewport({ ratio: 0.99 })
      await pane.evaluate((el) => el.scrollTo(0, 0))
      await expect(added).not.toBeInViewport()
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const reduced = await addFromEditor('Check train times')
    expect(await reduced.evaluate((el) => el.getAnimations().length)).toBe(0)
    await expect(reduced).toHaveCSS('background-color', background)
  })

  test('Day quick entry respects a saved view, keeps the title on outside dismissal and supports another tap to add', async ({
    page,
    planner,
  }, info) => {
    const inbox = (await planner.state()).lists[0]
    const work = await planner.op('create_list', { name: 'Work' })
    const required = await planner.op('create_tag', { name: 'project' })
    const call = await planner.op('create_tag', { name: 'call' })
    const email = await planner.op('create_tag', { name: 'email' })
    await planner.op('create_view', {
      name: 'Contact',
      all_lists: true,
      exclude_lists: [inbox.id],
      tags_all: [required.id],
      tags_any: [call.id, email.id],
      focus_on_open: 'on',
    })
    await tab(page, 'Day').tap()
    const input = field(page)
    await expect(destination(page)).toHaveText('Inbox')
    await chooseView(page, 'Contact')
    await expect(destination(page)).toHaveCount(0)
    await expect(input).toHaveAttribute('placeholder', 'Add a task to Work')
    await input.fill('Call Sam')
    await add(page).tap()
    const tag = page.getByRole('dialog', { name: 'Choose a tag' })
    await expect(tag).toBeVisible()
    await page.touchscreen.tap(3, 55)
    await expect(tag).toHaveCount(0)
    await expect(input).toHaveValue('Call Sam')
    await expect(input).toBeFocused()
    expect((await planner.state()).items).toHaveLength(0)
    await add(page).tap()
    await button(page, '#call').tap()
    await expect(rows(page)).toHaveText('Call Sam')
    await expect(input).toHaveValue('')
    await expect(input).toBeFocused()
    const item = (await planner.state()).items[0]
    expect(item).toMatchObject({ list: work.id, focus: true, plans: [{ start: null, day: iso(today()) }] })
    expect(item.tags.sort()).toEqual([call.id, required.id].sort())
    await chooseView(page, 'Everything')
    await input.fill('Housework')
    await expect(destination(page)).toHaveText('Inbox')
    await expect(add(page)).toBeInViewport({ ratio: 1 })
    await add(page).tap()
    await expect(rows(page)).toHaveText(['Call Sam', 'Housework'])
    await expect(input).toBeFocused()
    expect(await page.locator('.entryInput').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: info.outputPath('quick-phone.png') })
  })

  test('outside taps close lightweight panels and leave a draft and confirmation alone', async ({
    page,
    planner,
  }) => {
    await planner.op('create_list', { name: 'Work' })
    await tab(page, 'Calendar').tap()
    const modal = page.getByRole('dialog')
    await button(page, 'Toggle sidebar').tap()
    await expect(button(page, 'Everything')).toBeVisible()
    await page.touchscreen.tap(315, 77)
    await expect(page.getByRole('complementary')).toHaveCount(0)
    await tab(page, 'Day').tap()
    for (const opener of [
      page.getByRole('button', { name: /^Choose date ·/ }),
      button(page, 'Reminders'),
      button(page, 'Search'),
    ]) {
      await opener.tap()
      await expect(modal).toBeVisible()
      await page.touchscreen.tap(3, 77)
      await expect(modal).toHaveCount(0)
    }
    await button(page, 'Add task to Today').tap()
    await modal.getByLabel('Title', { exact: true }).fill('Still editing')
    await page.touchscreen.tap(3, 77)
    await expect(modal.getByLabel('Title', { exact: true })).toHaveValue('Still editing')
    await modal.getByRole('button', { name: 'Cancel', exact: true }).tap()
    const confirm = page.getByRole('dialog', { name: 'Discard changes?' })
    await expect(confirm).toBeVisible()
    await page.touchscreen.tap(3, 77)
    await expect(confirm).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal.getByLabel('Title', { exact: true })).toHaveValue('Still editing')
  })
})

test('Enter queues several titles and keeps the next draft during a slow save', async ({ page, planner }) => {
  const { hold } = await losses(page)
  const release = hold()
  const input = field(page)
  try {
    await input.fill('Milk')
    await input.press('Enter')
    await page.keyboard.type('Eggs')
    await input.press('Enter')
    await input.press('Enter')
    await page.keyboard.type('Bread')
    await expect(input).toHaveValue('Bread')
    await input.press('Enter')
    await page.keyboard.type('Tea')
  } finally {
    release()
  }
  await expect(listRows(page)).toHaveText(['Milk', 'Eggs', 'Bread'])
  await expect(input).toHaveValue('Tea')
  await expect(input).toBeFocused()
  expect((await planner.state()).items).toHaveLength(3)
})

test('submitted titles stay in their original list when the view and tab change', async ({ page, planner }) => {
  const home = await planner.op('create_list', { name: 'Home' })
  await planner.op('create_view', { name: 'Outside', all_lists: true })
  const { hold, sent } = await losses(page)
  const release = hold()
  try {
    await pickOption(page, 'Save in list', 'Home')
    await field(page).fill('Milk')
    await field(page).press('Enter')
    await expect.poll(() => sent.length).toBe(1)
    await page.keyboard.type('Eggs')
    await field(page).press('Enter')
    await chooseView(page, 'Outside')
    await tab(page, 'Day').click()
    await field(page).fill('Tea')
  } finally {
    release()
  }
  await expect
    .poll(async () => (await planner.state()).items)
    .toMatchObject([
      { title: 'Milk', list: home.id, plans: [] },
      { title: 'Eggs', list: home.id, plans: [] },
    ])
  await expect(field(page)).toHaveValue('Tea')
})

test('an unreached first title still has its own Retry after the next submission', async ({ page, planner }) => {
  const sent: string[] = []
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postData()!)
    if (sent.length > 2) return route.continue()
    await held
    await route.abort()
  })
  try {
    await field(page).fill('Milk')
    await field(page).press('Enter')
    await page.keyboard.type('Eggs')
    await field(page).press('Enter')
  } finally {
    release()
  }
  await expect(listRows(page)).toHaveText(['Eggs'])
  await button(page, 'Retry adding Milk').click()
  await expect(listRows(page)).toHaveText(['Eggs', 'Milk'])
  expect(sent).toHaveLength(4)
  expect(sent[1]).toBe(sent[0])
  expect(sent[3]).toBe(sent[0])
  expect((await planner.state()).items).toHaveLength(2)
})

test('a changed list and required tag in a saved view do not rewrite an unanswered request', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0]
  const home = await planner.op('create_list', { name: 'Home' })
  const work = await planner.op('create_tag', { name: 'work' })
  const personal = await planner.op('create_tag', { name: 'personal' })
  const view = await planner.op('create_view', { name: 'Current', lists: [inbox.id], tags_all: [work.id] })
  await chooseView(page, 'Current')
  const { sent, lose } = await losses(page)
  await lose('Milk')
  await planner.op('update_view', {
    focus_on_open: 'keep',
    id: view.id,
    expected_revision: view.revision,
    lists: [home.id],
    tags_all: [personal.id],
  })
  await expect(field(page)).toHaveAttribute('placeholder', 'Add a task to Home')
  await field(page).press('Enter')
  await expect(field(page)).toHaveValue('')
  await expect(page.locator('.toast')).toHaveText(/^Added to Inbox/)
  expect(sent).toHaveLength(3)
  expect(new Set(sent).size).toBe(1)
  expect((await planner.state()).items).toMatchObject([{ title: 'Milk', list: inbox.id, tags: [work.id] }])
})

test('a refused quick entry stays available before the next queued save', async ({ page, planner }) => {
  const { hold, refuse, fault, sent } = await losses(page)
  const release = hold()
  refuse()
  try {
    await field(page).fill('Milk')
    await field(page).press('Enter')
    await page.keyboard.type('Eggs')
    await field(page).press('Enter')
  } finally {
    release()
  }
  await expect(fault).toContainText('Check the latest changes.')
  await expect(field(page)).toHaveValue('Eggs')
  const retry = button(page, 'Retry adding Milk')
  await expect(retry).toBeVisible()
  expect(sent).toHaveLength(1)
  await retry.click()
  await expect(listRows(page)).toHaveText(['Milk', 'Eggs'])
  await expect(field(page)).toHaveValue('')
  expect((await planner.state()).items).toHaveLength(2)
})

test('a completion button keeps keyboard focus while saving, on refusal and when the row stays', async ({
  page,
  planner,
}) => {
  await planner.op('create_task', { list_id: (await planner.state()).lists[0].id, title: 'Milk' })
  await status(page, 'All').click()
  const circle = button(page, 'Complete Milk')
  const { hold, refuse, fault, sent } = await losses(page)
  const release = hold()
  refuse()
  try {
    await circle.press('Enter')
    await expect(circle).toBeDisabled()
    await expect(circle).toBeFocused()
    await page.keyboard.press('Enter')
    expect(sent).toHaveLength(1)
  } finally {
    release()
  }
  await expect(fault).toContainText('Check the latest changes.')
  await expect(circle).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Reopen Milk')).toBeFocused()
  expect(sent).toHaveLength(2)
})

test('a late quick-entry Retry preserves a revised list or Day destination', async ({ page, planner }) => {
  await planner.op('create_list', { name: 'Work' })
  await planner.op('create_view', { name: 'My work', all_lists: true })
  const { fault, lose } = await losses(page)
  await lose('Call')
  await pickOption(page, 'Save in list', 'Work')
  await fault.getByRole('button', { name: 'Retry' }).click()
  await expect(fault).toHaveCount(0)
  await expect(field(page)).toHaveValue('Call')
  await expect(destination(page)).toHaveText('Work')
  await tab(page, 'Day').click()
  await lose('File')
  await button(page, 'Next day').click()
  await fault.getByRole('button', { name: 'Retry' }).click()
  await expect(fault).toHaveCount(0)
  await expect(field(page)).toHaveValue('File')
  await chooseView(page, 'My work')
  await expect(field(page)).toHaveValue('')
  await field(page).fill('Another task')
  await button(page, 'Work').click()
  await expect(field(page)).toHaveValue('')
})

test('returning to a list can retry an undelivered title after another save', async ({ page, planner }) => {
  const errands = await planner.op('create_list', { name: 'Errands' })
  await planner.op('create_task', { list_id: errands.id, title: 'Shop' })
  await button(page, 'Inbox').click()
  await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
  await field(page).fill('Call dentist')
  await field(page).press('Enter')
  await expect(button(page, 'Retry')).toBeVisible()
  await button(page, 'Errands').click()
  await button(page, 'Complete Shop').click()
  await expect(listRows(page)).toHaveCount(0)
  await button(page, 'Inbox').click()
  await button(page, 'Retry adding Call dentist').click()
  await expect(listRows(page)).toHaveText(['Call dentist'])
  await expect(page.locator('.toast')).toHaveText('Added to Inbox · Unscheduled')
  await expect(button(page, 'Retry adding Call dentist')).toHaveCount(0)
})

test('a delayed quick entry still offers retry after leaving the list', async ({ page, planner }) => {
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let attempts = 0
  await page.route('**/api/batch', async (route) => {
    if (++attempts > 2) return route.continue()
    await held
    await route.abort()
  })
  try {
    await field(page).fill('Milk')
    await field(page).press('Enter')
    await page.keyboard.type('Eggs')
    await field(page).press('Enter')
    await tab(page, 'Day').click()
    await field(page).fill('Tea')
  } finally {
    release()
  }
  await expect.poll(async () => (await planner.state()).items.map((i) => i.title)).toEqual(['Eggs'])
  const retry = button(page, 'Retry adding Milk')
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(retry).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([
    { title: 'Eggs', plans: [] },
    { title: 'Milk', plans: [] },
  ])
  await expect(field(page)).toHaveValue('Tea')
})

test('holding Enter on a completion circle only changes the task once', async ({ page, planner }) => {
  await planner.op('create_task', { list_id: (await planner.state()).lists[0].id, title: 'Milk' })
  await status(page, 'All').click()
  await button(page, 'Complete Milk').focus()
  const requests: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/api/batch')) requests.push(r.postData()!)
  })
  await page.keyboard.down('Enter')
  try {
    const reopen = button(page, 'Reopen Milk')
    await expect(reopen).toBeFocused()
    await expect(reopen).toBeEnabled()
    await page.keyboard.down('Enter')
    await page.keyboard.down('Enter')
  } finally {
    await page.keyboard.up('Enter')
  }
  expect(requests).toHaveLength(1)
  await expect(button(page, 'Reopen Milk')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(button(page, 'Complete Milk')).toBeFocused()
  expect(requests).toHaveLength(2)
})

test('holding Enter when a completed row leaves Open does not edit the next task', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  for (const title of ['Milk', 'Eggs']) await planner.op('create_task', { list_id, title })
  await button(page, 'Complete Milk').focus()
  await page.keyboard.down('Enter')
  try {
    await expect(button(page, 'Eggs')).toBeFocused()
    await page.keyboard.down('Enter')
  } finally {
    await page.keyboard.up('Enter')
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog').getByLabel('Title', { exact: true })).toHaveValue('Eggs')
})

for (const view of ['Lists', 'Day']) {
  test(`retyping an undelivered title after returning to ${view} finishes the original save`, async ({
    page,
    planner,
  }) => {
    await tab(page, view).click()
    const sent: string[] = []
    await page.route('**/api/batch', (route) => {
      sent.push(route.request().postData()!)
      return sent.length <= 2 ? route.abort() : route.continue()
    })
    await field(page).fill('Milk')
    await field(page).press('Enter')
    await expect(button(page, 'Retry')).toBeVisible()
    await tab(page, view === 'Lists' ? 'Day' : 'Lists').click()
    await tab(page, view).click()
    await expect(field(page)).toHaveValue('')
    await field(page).fill('Milk')
    await field(page).press('Enter')
    await expect(view === 'Lists' ? listRows(page) : rows(page)).toHaveText(['Milk'])
    await expect(field(page)).toHaveValue('')
    await expect(page.locator('.toast')).toHaveText(/^Added to Inbox/)
    await expect(button(page, 'Retry')).toHaveCount(0)
    expect(sent).toEqual([sent[0], sent[0], sent[0]])
    expect((await planner.state()).items).toHaveLength(1)
  })
}

test('retrying an undelivered title from the row confirms the save with an empty field', async ({
  page,
  planner,
}) => {
  await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
  await field(page).fill('Milk')
  await field(page).press('Enter')
  await expect(button(page, 'Retry')).toBeVisible()
  await field(page).fill('Eggs')
  await field(page).press('Enter')
  await expect(field(page)).toHaveValue('')
  await expect(listRows(page)).toHaveText(['Eggs'])
  await page.locator('.toast').click()
  await button(page, 'Retry adding Milk').click()
  await expect(listRows(page)).toHaveText(['Eggs', 'Milk'])
  await expect(page.locator('.toast')).toHaveText(/^Added to Inbox/)
  await expect(field(page)).toHaveValue('')
  await expect(button(page, 'Retry adding Milk')).toHaveCount(0)
  expect((await planner.state()).items).toHaveLength(2)
})

test('a retry started on another screen confirms the renamed destination and leaves its new draft alone', async ({
  page,
  planner,
}) => {
  const work = await planner.op('create_list', { name: 'Work' })
  await pickOption(page, 'Save in list', 'Work')
  await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
  await field(page).fill('Call dentist')
  await field(page).press('Enter')
  await expect(button(page, 'Retry')).toBeVisible()
  await tab(page, 'Day').click()
  await field(page).fill('Tea')
  await planner.op('rename_list', { id: work.id, expected_revision: work.revision, name: 'Desk' })
  await expectChoices(page, 'Save in list', ['Inbox', 'Desk'])
  await button(page, 'Retry').click()
  await expect(page.locator('.toast')).toHaveText('Added to Desk · Unscheduled')
  await expect(rows(page)).toHaveCount(0)
  await expect(field(page)).toHaveValue('Tea')
  expect((await planner.state()).items).toMatchObject([{ title: 'Call dentist', list: work.id, plans: [] }])
})

test('a save error arriving during list search remains usable without losing the retry', async ({
  page,
  planner,
}) => {
  await planner.op('create_list', { name: 'Books' })
  const { lose, hold, sent } = await losses(page)
  const release = hold()
  const requested = page.waitForRequest('**/api/batch')
  const lost = lose('Read')
  await requested
  await destination(page).click()
  const popup = page.getByRole('dialog', { name: 'Save in list' })
  await popup.getByRole('combobox').fill('in')
  release()
  await lost
  await expect(popup.getByRole('alert')).toBeVisible()
  await popup.getByRole('option', { selected: true }).click()
  await field(page).press('Enter')
  await expect(field(page)).toHaveValue('')
  expect(sent).toEqual([sent[0], sent[0], sent[0]])
  expect((await planner.state()).items).toHaveLength(1)
})
