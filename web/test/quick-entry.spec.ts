import type { Page } from '@playwright/test'
import { expect, test, type Planner, chooseView } from './fixture'
import { iso, name } from '../src/calendar'

const today = () => Math.floor(Date.now() / 86400000)
const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page) => page.getByRole('textbox', { name: 'New task', exact: true })
const destination = (page: Page) => page.getByLabel('Save in list')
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
  const existing = await planner.op('create_task', { list_id, title: 'Read' })
  const planned = await planner.op('create_task', { list_id, title: 'Walk' })
  await planner.op('add_to_day_list', { task_id: planned.id })
  await tab(page, 'Day').click()
  await button(page, 'New task').click()
  await button(page, 'Existing task').click()
  await page.getByRole('combobox', { name: 'Existing task' }).selectOption(existing.id)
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

test('the Lists heading keeps only the pencil and New task uses the selected list', async ({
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
  await expect(header.getByRole('button')).toHaveCount(1)
  await checkPencil()
  await page.screenshot({ path: info.outputPath('lists-toolbar.png'), animations: 'disabled' })
  await newTask.click()
  const modal = page.getByRole('dialog', { name: 'New item' })
  await expect(modal.getByLabel('List', { exact: true })).toHaveValue('Errands')
  await expect(modal.getByRole('textbox', { name: 'Title', exact: true })).toBeFocused()
  expect((await planner.state()).items).toHaveLength(0)
  await page.keyboard.type('Buy milk')
  await modal.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('.entries .listTitle')).toHaveText('Buy milk')
  expect((await planner.state()).items).toMatchObject([{ title: 'Buy milk', list: errands.id, plans: [] }])
  await page.setViewportSize({ width: 384, height: 730 })
  await expect(button(page, 'New item')).toHaveClass(/fab/)
  await expect(header.getByRole('button')).toHaveCount(1)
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
  await expect(target.locator('option')).toHaveText(['Errands', 'Inbox'])
  await expect(target).toHaveValue('Inbox')
  await button(page, 'New task').click()
  await expect(page.getByRole('dialog').getByLabel('List', { exact: true })).toHaveValue('Inbox')
  await page.keyboard.press('Escape')
  await input.fill('Read the news')
  await input.press('Enter')
  await expect(input).toHaveValue('')
  await expect(input).toBeFocused()
  expect((await planner.state()).items).toMatchObject([{ title: 'Read the news', list: inbox.id, plans: [] }])
  await tab(page, 'Day').click()
  await button(page, 'Next day').click()
  const tomorrow = today() + 1
  await expect(target).toHaveValue('Inbox')
  await input.fill('Breakfast')
  await add(page).click()
  await expect(rows(page)).toHaveText(['Breakfast'])
  await expect(input).toBeFocused()
  await expect(page.locator('.toast')).toHaveText('Added to Inbox · ' + name(tomorrow))
  await target.selectOption('Errands')
  await input.fill('Groceries')
  await input.press('Enter')
  await expect(rows(page)).toHaveText(['Breakfast', 'Groceries'])
  await expect(target).toHaveValue('Errands')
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
    if (list) await expect(destination(page)).toHaveValue(list)
  }
  await button(page, 'All tasks').click()
  await destination(page).selectOption('Errands')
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
  await destination(page).selectOption('Errands')
  await field(page).fill('Call home')
  await chooseView(page, 'Work')
  await draft('', 'Inbox')
  await chooseView(page, 'Everything')
  await draft('', 'Inbox')
})

test('finding a task during a slow save still clears the added title and nothing typed since', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Read' })
  await button(page, 'Inbox').click()
  for (const [title, later] of [
    ['First', ''],
    ['Second', 'Typed since'],
  ]) {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    await page.route('**/api/batch', async (route) => {
      await held
      await route.continue()
    })
    await field(page).fill(title)
    await field(page).press('Enter')
    await expect(add(page)).toBeDisabled()
    await locate(page, 'Read')
    await expect(field(page)).toHaveValue(title)
    await expect(add(page)).toBeDisabled()
    if (later) await field(page).fill(later)
    release()
    await expect(listRows(page).filter({ hasText: title })).toHaveCount(1)
    await expect(field(page)).toHaveValue(later)
    await page.unroute('**/api/batch')
  }
  expect((await planner.state()).items.map((i) => i.title)).toEqual(['Read', 'First', 'Second'])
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
  await destination(page).selectOption('Work')
  await field(page).fill('Review proposal')
  await page.route(
    '**/api/batch',
    (route) =>
      route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'Check the latest changes.' } } }),
    { times: 1 },
  )
  await add(page).click()
  await expect(page.getByRole('alert')).toContainText('Check the latest changes.')
  await expect(field(page)).toHaveValue('Review proposal')
  await expect(destination(page)).toHaveValue('Work')
  expect((await planner.state()).items).toHaveLength(0)
  await field(page).press('Enter')
  await expect(rows(page)).toHaveText('Review proposal')
  await expect(field(page)).toHaveValue('')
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
      focus: true,
    })
    await tab(page, 'Day').tap()
    const input = field(page)
    await expect(destination(page)).toHaveValue('Inbox')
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
    await expect(destination(page)).toHaveValue('Inbox')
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
