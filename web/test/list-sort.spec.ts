import type { Locator, Page } from '@playwright/test'
import { expect, test, sidebarButton, type Planner } from './fixture'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name)
const titles = (page: Page) => page.locator('.entries .listTitle')
const status = (page: Page) => page.locator('.sortStatus')
const date = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)

async function sortBy(page: Page, name: string) {
  await button(page, 'Sort tasks').click()
  await page.getByRole('menuitemradio', { name, exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}
async function seed(planner: Planner) {
  const list_id = (await planner.state()).lists[0].id
  const add = (title: string, args: Record<string, unknown> = {}) =>
    planner.op('create_task', { title, list_id, ...args })
  await add('Draft', { due: date(9), created_at: date(-3) + 'T12:00:00Z' })
  await add('call home', { created_at: null })
  await add('Budget', { due: date(2), created_at: date(-9) + 'T12:00:00Z' })
  await add('Archive', { due: date(9), created_at: date(-5) + 'T12:00:00Z' })
  const starred = (await planner.state()).items.find((i) => i.title === 'Archive')!
  await planner.op('set_starred', { id: starred.id, expected_revision: starred.revision, starred: true })
  return list_id
}
const manual = ['Draft', 'call home', 'Budget', 'Archive']

test('each temporary order matches the agent query and leaves the manual order alone', async ({
  page,
  planner,
}, info) => {
  const list = await seed(planner)
  await (await sidebarButton(page, 'Inbox')).click()
  await expect(titles(page)).toHaveText(manual)
  await expect(status(page)).toHaveCount(0)
  const before = (await planner.state()).seq
  const cases = [
    ['Due date', 'due', false, ['Budget', 'Draft', 'Archive', 'call home']],
    ['Title', 'title', false, ['Archive', 'Budget', 'call home', 'Draft']],
    ['Starred', 'starred', false, ['Archive', 'Draft', 'call home', 'Budget']],
    ['Created', 'created', true, ['Draft', 'Archive', 'Budget', 'call home']],
  ] as const
  for (const [name, sort, first, expected] of cases) {
    await sortBy(page, name)
    await expect(titles(page)).toHaveText([...expected])
    for (const descending of [first, !first]) {
      const { rows } = await planner.op('list_tasks', { list, sort, descending })
      await expect(titles(page)).toHaveText(rows.map((r: { title: string }) => r.title))
      await status(page)
        .getByRole('button', { name: /Reverse$/ })
        .click()
    }
  }
  await expect(page.locator('.listTask .itemMeta').last()).toContainText('Created date unknown')
  await page.screenshot({ path: info.outputPath('sorted-desktop.png'), animations: 'disabled' })
  await button(page, 'Return to manual order').click()
  await expect(titles(page)).toHaveText(manual)
  expect((await planner.state()).seq).toBe(before)
})

test('titles with leading spaces and other scripts sort the same for an agent', async ({ page, planner }) => {
  const list = (await planner.state()).lists[0].id
  for (const title of [
    'Apple',
    '\u{1f600} party',
    '\uff21 wide',
    'σασα',
    'ΣΑΣ',
    ' Zebra',
    'Straße 2',
    'STRASSE 1',
  ])
    await planner.op('create_task', { title, list_id: list })
  await (await sidebarButton(page, 'Inbox')).click()
  await sortBy(page, 'Title')
  const { rows } = await planner.op('list_tasks', { list, sort: 'title' })
  expect(rows[0].title).toBe(' Zebra')
  await expect(titles(page)).toHaveText(rows.map((r: { title: string }) => r.title.trim()))
})

test('a sorted list refuses to reorder, still moves tasks to another list, and survives a visit elsewhere', async ({
  page,
  planner,
}) => {
  await seed(planner)
  await planner.op('create_list', { name: 'Work' })
  await (await sidebarButton(page, 'Inbox')).click()
  await sortBy(page, 'Title')
  const sorted = ['Archive', 'Budget', 'call home', 'Draft']
  await expect(titles(page)).toHaveText(sorted)
  const before = (await planner.state()).seq
  const grips = page.locator('.entries .reorder')
  await grips.first().dragTo(titles(page).last())
  await titles(page).first().press('Alt+ArrowDown')
  await expect(page.locator('.toast')).toHaveText('Return to manual order to move tasks up or down.')
  await expect(titles(page)).toHaveText(sorted)
  await expect(page.locator('[data-insert], [data-native-drag]')).toHaveCount(0)
  expect((await planner.state()).seq).toBe(before)

  await grips.first().dragTo(button(page, 'Work'))
  await expect(titles(page)).toHaveText(['Budget', 'call home', 'Draft'])
  await tab(page, 'Day').click()
  await tab(page, 'Lists').click()
  await expect(titles(page)).toHaveText(['Budget', 'call home', 'Draft'])
  await page.reload()
  await expect(status(page)).toContainText('Title · A to Z')
  await expect(titles(page)).toHaveText(['Budget', 'call home', 'Draft'])
  // Adding through the editor reveals the task in the order being browsed.
  await button(page, 'New task').click()
  await page.getByRole('dialog').getByLabel('Title', { exact: true }).fill('Clean desk')
  await button(page.getByRole('dialog'), 'Add').click()
  await expect(titles(page)).toHaveText(['Budget', 'call home', 'Clean desk', 'Draft'])

  // The order belongs to this visit to this list.
  await button(page, 'Work').click()
  await expect(status(page)).toHaveCount(0)
  await button(page, 'Inbox').click()
  await expect(status(page)).toHaveCount(0)
  await expect(titles(page)).toHaveText(['Draft', 'call home', 'Budget', 'Clean desk'])
  await titles(page).first().press('Alt+ArrowDown')
  await expect(titles(page)).toHaveText(['call home', 'Draft', 'Budget', 'Clean desk'])
})

test('the phone keeps the sort control compact and hides grips that cannot reorder', async ({
  browser,
  planner,
}, info) => {
  await seed(planner)
  const context = await browser.newContext({
    viewport: { width: 320, height: 640 },
    hasTouch: true,
    isMobile: true,
  })
  const page = await context.newPage()
  try {
    await planner.pair(page)
    await (await sidebarButton(page, 'Inbox')).click()
    await expect(page.locator('.entries .reorder').first()).toBeVisible()
    await button(page, 'Sort tasks').click()
    const choices = page.getByRole('menuitemradio')
    await expect(choices).toHaveText(['Manual order', 'Due date', 'Title', 'Starred', 'Created'])
    await expect(choices.first()).toHaveAttribute('aria-checked', 'true')
    await expect(choices.first()).toBeFocused()
    const menu = page.getByRole('dialog', { name: 'Sort tasks' })
    await expect(menu.getByRole('heading', { name: 'Sort tasks' })).toBeVisible()
    const [panel, close] = await Promise.all([
      menu.boundingBox(),
      menu.getByRole('button', { name: 'Close' }).boundingBox(),
    ])
    expect(panel!.x + panel!.width - close!.x - close!.width, 'Close sits at the right edge').toBeLessThan(16)
    await page.keyboard.press('ArrowDown')
    await page.screenshot({ path: info.outputPath('sort-menu-phone.png'), animations: 'disabled' })
    await page.keyboard.press('Enter')
    await expect(titles(page)).toHaveText(['Budget', 'Draft', 'Archive', 'call home'])
    await expect(page.locator('.entries .reorder').first()).toBeHidden()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    const [segment, control] = await Promise.all([
      page.getByRole('group', { name: 'Task status' }).boundingBox(),
      button(page, 'Sort tasks').boundingBox(),
    ])
    expect(Math.abs(segment!.y + segment!.height / 2 - control!.y - control!.height / 2)).toBeLessThan(3)
    const spare = await page.getByRole('searchbox', { name: 'Filter tasks' }).evaluate((el: HTMLInputElement) => {
      const { font, letterSpacing, paddingLeft, paddingRight } = getComputedStyle(el)
      const text = Object.assign(document.createElement('canvas').getContext('2d')!, { font, letterSpacing })
      const width = el.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
      return width - text.measureText(el.placeholder).width
    })
    expect(spare, 'the filter hint is cut off').toBeGreaterThanOrEqual(0)
    await page.screenshot({ path: info.outputPath('sorted-phone.png'), animations: 'disabled' })
    await button(page, 'Return to manual order').click()
    await expect(titles(page)).toHaveText(manual)
    await expect(page.locator('.entries .reorder').first()).toBeVisible()
  } finally {
    await context.close()
  }
})

test('a renamed list keeps its sort and filter when returning from Day', async ({ page, planner }) => {
  await seed(planner)
  const inbox = (await planner.state()).lists[0]
  await button(page, 'Inbox').click()
  await sortBy(page, 'Title')
  await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('a')
  await expect(titles(page)).toHaveText(['Archive', 'call home', 'Draft'])
  await tab(page, 'Day').click()
  await planner.op('rename_list', { id: inbox.id, expected_revision: inbox.revision, name: 'Project' })
  await expect(button(page, 'Project')).toBeVisible()
  await tab(page, 'Lists').click()
  await expect(status(page)).toContainText('Title · A to Z')
  await expect(titles(page)).toHaveText(['Archive', 'call home', 'Draft'])
})

test('search pages and filters use the same folded text without hiding the last task', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const tasks = Array.from({ length: 55 }, (_, n) => ({ title: 'Straße e\u0301cole ' + (n + 1) }))
  await planner.op('create_tasks', { list_id, tasks })
  await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('STRASSE ÉCOLE')
  await expect(titles(page)).toHaveCount(55)
  await page.keyboard.press('Control+k')
  const search = page.getByRole('combobox', { name: 'Search everywhere' })
  await search.fill('STRASSE ÉCOLE')
  const matches = page.locator('#searchHits [role=option]')
  await expect(matches).toHaveCount(50)
  await button(page, 'Next').click()
  await expect(matches).toHaveCount(5)
  await search.press('Home')
  await expect(matches).toHaveCount(50)
  await search.press('End')
  await expect(matches.last()).toHaveAttribute('aria-selected', 'true')
  await expect(matches.last()).toContainText('55')
})
