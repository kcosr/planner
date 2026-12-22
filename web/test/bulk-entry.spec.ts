import type { Page } from '@playwright/test'
import { iso, name } from '../src/calendar'
import { chooseView, expect, test } from './fixture'

const today = () => Math.floor(Date.now() / 86400000)
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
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
    focus: true,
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
  await several(page).getByLabel('Tag for this view').selectOption('two')
  await several(page).getByLabel('List', { exact: true }).selectOption('Work')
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
  await button(page, 'Add 2 tasks').click()
  await expect(several(page)).toHaveCount(0)
  await expect(listRows(page)).toHaveText(['First', 'Second'])
  expect((await planner.state()).items).toHaveLength(2)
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
