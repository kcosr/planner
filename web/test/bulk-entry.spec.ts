import type { Locator, Page } from '@playwright/test'
import { iso, name } from '../src/calendar'
import { chooseView, expect, test } from './fixture'
import { openPicker, pickOption } from './picker'

const today = () => Math.floor(Date.now() / 86400000)
const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const tab = (p: Page, name: string) =>
  p.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true })
const field = (p: Page) => p.getByRole('textbox', { name: 'New task', exact: true })
const several = (p: Page) => p.getByRole('dialog', { name: 'Add several tasks', exact: true })
const lines = (p: Page) => several(p).getByRole('textbox', { name: 'One task per line' })
const preview = (p: Page) => several(p).getByRole('listitem')
const listRows = (p: Page) => p.locator('.entries .listTitle')
const dayRows = (p: Page) => p.locator('.agendaTask .listTitle')

// Deliver a paste as the browser does, without needing clipboard permission.
async function paste(page: Page, text: string) {
  return field(page).evaluate((el, text) => {
    const data = new DataTransfer()
    data.setData('text/plain', text)
    el.focus()
    return el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
}
// The server saves both sends of the next request, but neither reply arrives.
async function loseReplies(page: Page) {
  await page.route(
    '**/api/batch',
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 2 },
  )
}

test('pasted lines are reviewed, edited, added in order and undone together', async ({ page, planner }, info) => {
  await field(page).fill('Existing')
  await field(page).press('Enter')
  await expect(listRows(page)).toHaveText(['Existing'])
  // One line, even with a trailing break, stays an ordinary paste.
  expect(await paste(page, 'Buy milk\n')).toBe(true)
  await expect(several(page)).toHaveCount(0)
  await field(page).fill('')
  expect(await paste(page, '- Buy milk\r\n- Buy eggs\r\n\r\n- Call the garage\r\n')).toBe(false)
  await expect(preview(page)).toHaveText(['Buy milk', 'Buy eggs', 'Call the garage'])
  await expect(lines(page)).toBeFocused()
  await several(page).getByRole('checkbox', { name: 'Remove bullets and numbering' }).uncheck()
  await expect(preview(page).first()).toHaveText('- Buy milk')
  await several(page).getByRole('checkbox', { name: 'Remove bullets and numbering' }).check()
  await lines(page).press('Control+End')
  await page.keyboard.type('- Water plants')
  await expect(preview(page)).toHaveCount(4)
  await page.screenshot({ path: info.outputPath('desktop.png'), animations: 'disabled' })
  // An edited draft needs a decision before it closes.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Discard these tasks?' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(preview(page)).toHaveCount(4)
  await lines(page).press('Control+Enter')
  await expect(several(page)).toHaveCount(0)
  await expect(page.locator('.toast')).toHaveText('4 tasks added to Inbox · Unscheduled')
  const titles = ['Buy milk', 'Buy eggs', 'Call the garage', 'Water plants']
  await expect(listRows(page)).toHaveText(['Existing', ...titles])
  await expect(field(page)).toHaveValue('')
  await button(page, 'Undo last change').click()
  await expect(listRows(page)).toHaveText(['Existing'])
  expect((await planner.state()).items).toHaveLength(1)
})

test('Day entry respects the date, view tags, star and Add to top', async ({ page, planner }, info) => {
  const work = await planner.op('create_list', { name: 'Work' })
  const tag = async (name: string) => (await planner.op('create_tag', { name })).id
  const [must, one, two] = [await tag('must'), await tag('one'), await tag('two')]
  await planner.op('create_view', {
    name: 'Project',
    all_lists: true,
    tags_all: [must],
    tags_any: [one, two],
    focus_on_open: 'on',
  })
  await page.reload()
  await button(page, 'Settings').click()
  await page.getByRole('checkbox', { name: 'Add to top', exact: true }).check()
  await page.keyboard.press('Escape')
  await tab(page, 'Day').click()
  await button(page, 'Next day').click()
  await chooseView(page, 'Project')
  const tomorrow = today() + 1
  const existing = await planner.op('create_task', { list_id: work.id, title: 'Earlier', tags: [must, one] })
  await planner.op('set_starred', { id: existing.id, expected_revision: existing.revision, starred: true })
  await planner.op('add_to_day_list', { task_id: existing.id, day: iso(tomorrow) })
  await expect(dayRows(page)).toHaveText(['Earlier'])

  // Text typed before the paste joins the first line.
  await field(page).fill('Prepare ')
  await page.keyboard.press('End')
  await paste(page, 'slides\nBook room')
  await expect(preview(page)).toHaveText(['Prepare slides', 'Book room'])
  await expect(several(page)).toContainText(name(tomorrow) + ' · Add to top')
  await expect(button(page, 'Choose a tag')).toBeDisabled()
  const picker = await openPicker(several(page), 'Tag for this view')
  await expect(picker.getByRole('option')).toHaveText(['#one', '#two'])
  await picker.getByRole('combobox').fill('#TW')
  await expect(picker.locator('mark')).toHaveText('tw')
  await picker.getByRole('combobox').press('Enter')
  await pickOption(several(page), 'List', 'Work')
  await page.screenshot({ path: info.outputPath('desktop-view.png'), animations: 'disabled' })
  await button(page, 'Add 2 tasks').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks added to Work · ' + name(tomorrow))
  await expect(dayRows(page)).toHaveText(['Prepare slides', 'Book room', 'Earlier'])
  await expect(field(page)).toHaveValue('')
  const added = (await planner.state()).items.filter((i) => i.title !== 'Earlier')
  expect(added).toHaveLength(2)
  for (const i of added)
    expect(i).toMatchObject({ list: work.id, focus: true, tags: [must, two], plans: [{ day: iso(tomorrow) }] })
  await button(page, 'Undo last change').click()
  await expect(dayRows(page)).toHaveText(['Earlier'])
})

test('lines started from search leave an unrelated quick entry draft alone', async ({ page, planner }) => {
  async function open() {
    await page.keyboard.press('Control+k')
    await page.getByRole('combobox', { name: 'Search everywhere' }).fill('several')
    await page.keyboard.press('Enter')
    await expect(lines(page)).toHaveValue('')
  }
  for (const [view, rows] of [
    ['Lists', listRows],
    ['Day', dayRows],
  ] as const) {
    await tab(page, view).click()
    await field(page).fill('Call the dentist')
    await open()
    await page.keyboard.type(view + ' one\n' + view + ' two')
    await button(page, 'Add 2 tasks').click()
    await expect(several(page)).toHaveCount(0)
    await expect(rows(page)).toHaveText([view + ' one', view + ' two'])
    await expect(field(page)).toHaveValue('Call the dentist')
    await field(page).fill('')
  }
  // Text pasted into a draft takes that draft with it.
  await field(page).fill('Buy ')
  await field(page).press('End')
  await paste(page, 'milk\nWater plants')
  await expect(preview(page)).toHaveText(['Buy milk', 'Water plants'])
  await button(page, 'Add 2 tasks').click()
  await expect(dayRows(page)).toHaveText(['Day one', 'Day two', 'Buy milk', 'Water plants'])
  await expect(field(page)).toHaveValue('')
  expect((await planner.state()).items).toHaveLength(6)
})

test('edited lines survive a renamed or deleted list and go where the dialog says', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0]
  const work = await planner.op('create_list', { name: 'Work' })
  await button(page, 'Work').click()
  await field(page).fill('Draft')
  await field(page).press('End')
  await paste(page, ' memo\nBook room')
  await lines(page).press('Control+End')
  await page.keyboard.type('\nSend invites')
  const renamed = await planner.op('rename_list', {
    id: work.id,
    expected_revision: work.revision,
    name: 'Office',
  })
  await expect(several(page)).toContainText('Office · Unscheduled')
  await expect(preview(page)).toHaveText(['Draft memo', 'Book room', 'Send invites'])
  await expect(lines(page)).toBeFocused()
  await page.keyboard.type(' today')
  await button(page, 'Add 3 tasks').click()
  await expect(page.locator('.toast')).toHaveText('3 tasks added to Office · Unscheduled')
  await expect(listRows(page)).toHaveText(['Draft memo', 'Book room', 'Send invites today'])
  await expect(field(page)).toHaveValue('')

  // A list chosen in the dialog keeps its place under a new name.
  await button(page, 'All tasks').click()
  await paste(page, 'First\nSecond')
  await pickOption(several(page), 'List', 'Office')
  const latest = await planner.op('rename_list', {
    id: work.id,
    expected_revision: renamed.revision,
    name: 'Studio',
  })
  await expect(several(page)).toContainText('Studio · Unscheduled')
  await button(page, 'Add 2 tasks').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks added to Studio · Unscheduled')
  const { items } = await planner.state()
  expect(items.filter((i) => i.list === work.id)).toHaveLength(5)

  // Deleting the list on screen leaves the text to add somewhere else.
  for (const i of items) await planner.op('delete_task', { id: i.id, expected_revision: i.revision })
  await button(page, 'Studio').click()
  await expect(listRows(page)).toHaveCount(0)
  await paste(page, 'Third\nFourth')
  await lines(page).press('Control+End')
  await page.keyboard.type('\nFifth')
  await planner.op('delete_list', { id: work.id, expected_revision: latest.revision })
  await expect(several(page)).toContainText('Inbox · Unscheduled')
  await expect(preview(page)).toHaveText(['Third', 'Fourth', 'Fifth'])
  await button(page, 'Add 3 tasks').click()
  await expect(listRows(page)).toHaveText(['Third', 'Fourth', 'Fifth'])
  expect((await planner.state()).items.every((i) => i.list === inbox.id)).toBe(true)
})

test('search opens an empty entry and a failed save keeps the lines without adding them twice', async ({
  page,
  planner,
}) => {
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('several')
  await page.keyboard.press('Enter')
  await expect(lines(page)).toBeFocused()
  await expect(button(page, 'Add tasks')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(several(page)).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('several')
  await page.keyboard.press('Enter')
  await page.keyboard.type('First\nSecond')
  // The server saves both attempts of the request, but neither reply arrives.
  await page.route(
    '**/api/batch',
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 2 },
  )
  await button(page, 'Add 2 tasks').click()
  await expect(several(page).getByRole('alert')).toBeVisible()
  await expect(lines(page)).toHaveValue('First\nSecond')
  await button(several(page), 'Cancel').click()
  await expect(page.getByRole('dialog', { name: 'Discard these tasks?' })).toContainText('unconfirmed')
  await page.keyboard.press('Escape')
  await button(page, 'Add 2 tasks').click()
  await expect(several(page)).toHaveCount(0)
  await expect(listRows(page)).toHaveText(['First', 'Second'])
  expect((await planner.state()).items).toHaveLength(2)
})

test('Retry finishes the entry it confirms and leaves edited or newer text alone', async ({ page, planner }) => {
  const retry = page.locator('.plannerFault').getByRole('button', { name: 'Retry' })
  await button(page, 'Done').click()
  await field(page).fill('Buy ')
  await field(page).press('End')
  await paste(page, 'milk\nBuy eggs')
  await loseReplies(page)
  await button(page, 'Add 2 tasks').click()
  await retry.click()
  await expect(several(page)).toHaveCount(0)
  await expect(page.locator('.toast')).toHaveText('2 tasks added to Inbox · Unscheduled')
  await expect(field(page)).toHaveValue('')
  await expect(listRows(page)).toHaveText(['Buy milk', 'Buy eggs'])

  // Edited after sending: the first version is saved and the new text stays.
  await paste(page, 'Pack\nDrive')
  await loseReplies(page)
  await button(page, 'Add 2 tasks').click()
  await expect(retry).toBeVisible()
  await lines(page).press('Control+End')
  await page.keyboard.type('\nUnpack')
  await retry.click()
  await expect(page.locator('.toast')).toHaveText('2 tasks added to Inbox · Unscheduled')
  await expect(lines(page)).toHaveValue('Pack\nDrive\nUnpack')
  await expect(listRows(page)).toHaveText(['Buy milk', 'Buy eggs', 'Pack', 'Drive'])
  await lines(page).fill('Unpack\nRest')
  await button(page, 'Add 2 tasks').click()
  await expect(several(page)).toHaveCount(0)

  // Cancel withdraws Retry, even if the same text is pasted again.
  await paste(page, 'One\nTwo')
  await loseReplies(page)
  await button(page, 'Add 2 tasks').click()
  await expect(retry).toBeVisible()
  await button(several(page), 'Cancel').click()
  await field(page).fill('')
  await paste(page, 'One\nTwo')
  await expect(retry).toHaveCount(0)
  await expect(lines(page)).toHaveValue('One\nTwo')
  expect((await planner.state()).items.map((i) => i.title)).toEqual([
    'Buy milk',
    'Buy eggs',
    'Pack',
    'Drive',
    'Unpack',
    'Rest',
    'One',
    'Two',
  ])
})

test.describe('Phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 640 } })
  test('a long paste scrolls its preview and leaves the actions in reach, even with a keyboard', async ({
    page,
    planner,
  }, info) => {
    const titles = Array.from(
      { length: 40 },
      (_, n) => 'Idea ' + (n + 1) + ' with enough words to wrap on a phone',
    )
    await paste(page, titles.map((t, n) => n + 1 + '. ' + t).join('\n'))
    await expect(preview(page)).toHaveText(titles)
    const add = button(page, 'Add 40 tasks')
    await expect(add).toBeInViewport({ ratio: 1 })
    expect(await several(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await page.screenshot({ path: info.outputPath('phone.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 360, height: 340 })
    await expect(lines(page)).toBeInViewport()
    await add.scrollIntoViewIfNeeded()
    await expect(add).toBeInViewport({ ratio: 1 })
    await page.screenshot({ path: info.outputPath('phone-keyboard.png'), animations: 'disabled' })
    await add.tap()
    await expect(page.locator('.toast')).toHaveText('40 tasks added to Inbox · Unscheduled')
    await expect(listRows(page)).toHaveText(titles)
    await button(page, 'Undo last change').tap()
    await expect(listRows(page)).toHaveCount(0)
    expect((await planner.state()).items).toHaveLength(0)
  })
})

test('a renamed tag leaves an unconfirmed paste bound to its original request', async ({ page, planner }) => {
  const tag = await planner.op('create_tag', { name: 'work' })
  await planner.op('create_view', { name: 'Project', all_lists: true, tags_all: [tag.id] })
  await chooseView(page, 'Project')
  await paste(page, 'First\nSecond')
  await loseReplies(page)
  await button(page, 'Add 2 tasks').click()
  await expect(several(page).getByRole('alert')).toBeVisible()
  await planner.op('rename_tag', { id: tag.id, expected_revision: tag.revision, name: 'Renamed' })
  await expect(page.locator('.tagShelf')).toContainText('Renamed')
  await button(page, 'Add 2 tasks').click()
  await expect(several(page)).toHaveCount(0)
  expect((await planner.state()).items.map((i) => i.title)).toEqual(['First', 'Second'])
})

test('a paste excludes a quick entry still waiting for confirmation', async ({ page, planner }) => {
  await loseReplies(page)
  await field(page).fill('Milk')
  await field(page).press('Enter')
  await expect(page.locator('.plannerFault')).toBeVisible()
  await field(page).press('End')
  await paste(page, '\nEggs\nBread')
  await expect(preview(page)).toHaveText(['Eggs', 'Bread'])
  await button(page, 'Add 2 tasks').click()
  await expect(listRows(page)).toHaveText(['Milk', 'Eggs', 'Bread'])
  expect((await planner.state()).items).toHaveLength(3)
})

test('an unchanged paste retries the original batch when the view defaults change', async ({ page, planner }) => {
  await planner.op('create_list', { name: 'Office' })
  const work = await planner.op('create_tag', { name: 'work' })
  const home = await planner.op('create_tag', { name: 'personal' })
  const view = await planner.op('create_view', { name: 'Project', all_lists: true, tags_all: [work.id] })
  await chooseView(page, 'Project')
  await paste(page, 'First\nSecond')
  await loseReplies(page)
  const add = button(page, 'Add 2 tasks')
  const original = page.waitForRequest('**/api/batch')
  await add.click()
  await expect(several(page).getByRole('alert')).toBeVisible()
  await pickOption(several(page), 'List', 'Inbox')
  await expect(listRows(page)).toHaveText(['First', 'Second'])
  await planner.op('update_view', {
    id: view.id,
    expected_revision: view.revision,
    all_lists: true,
    tags_all: [home.id],
    focus_on_open: 'on',
  })
  await expect(listRows(page)).toHaveCount(0)
  const next = page.waitForRequest('**/api/batch')
  await add.click()
  await expect(several(page)).toHaveCount(0)
  const items = (await planner.state()).items
  expect(items.map(({ title, tags, focus }) => ({ title, tags, focus }))).toEqual([
    { title: 'First', tags: [work.id], focus: false },
    { title: 'Second', tags: [work.id], focus: false },
  ])
  expect((await next).postData()).toBe((await original).postData())
})
