import type { Locator, Page } from '@playwright/test'
import { expect, test, chooseView } from './fixture'
import { iso, name } from '../src/calendar'

test.use({ isMobile: true, hasTouch: true, viewport: { width: 384, height: 730 } })
test.beforeEach(async ({ page, planner }) => {
  // Use the WebView's bridge and Back callback with the real Planner UI.
  await page.addInitScript(() => {
    window.PlannerAndroid = { refresh() {} }
  })
  await page.goto(planner.origin)
  await expect(page.getByRole('heading', { name: 'All tasks', exact: true })).toBeVisible()
})

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name)
const filter = (page: Page) => page.getByRole('searchbox', { name: 'Filter tasks' })
const back = async (page: Page) => expect(await page.evaluate(() => window.plannerBack?.())).toBe(true)
const date = (page: Page) => page.getByRole('button', { name: /^Choose date/ })
const today = () => Math.floor(Date.now() / 86400000)

async function leaveFromSidebar(page: Page) {
  // Check in the same call, before Android can suspend the WebView.
  const result = await page.evaluate(() => {
    const handled = window.plannerBack?.()
    return { handled, overlay: !!document.querySelector('#library.overlay') }
  })
  expect(result).toEqual({ handled: false, overlay: false })
}

async function backToSidebar(page: Page, current: string) {
  await back(page)
  await expect(button(page, 'Dismiss sidebar')).toBeVisible()
  await expect(tab(page, current)).toHaveAttribute('aria-current', 'page')
  await leaveFromSidebar(page)
}

async function browse(page: Page, title: string) {
  await button(page, 'Toggle sidebar').tap()
  await page.locator('aside .sourceRow').filter({ hasText: title }).tap()
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
}

async function offset(el: Locator, y: number, x = 0) {
  await expect.poll(() => el.evaluate((node) => [node.scrollLeft, node.scrollTop])).toEqual([x, y])
}

test('Back opens the sidebar directly on every tab, including after reload', async ({ page }) => {
  const length = await page.evaluate(() => history.length)
  await browse(page, 'Inbox')
  await tab(page, 'Day').tap()
  await button(page, 'Next day').tap()
  await button(page, 'Done').tap()
  await filter(page).fill('Trip')
  await backToSidebar(page, 'Day')
  await tab(page, 'Lists').tap()
  await button(page, 'All').tap()
  await filter(page).fill('Travel')
  await tab(page, 'Calendar').tap()
  await button(page.getByRole('group', { name: 'Calendar range' }), 'Week').tap()
  await button(page, 'Next week').tap()
  await page.reload()
  await expect(page.locator('.dayHead.selected')).toHaveAttribute('data-day', String(today() + 7))
  await button(page, 'New item').tap()
  await back(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'Dismiss sidebar')).toHaveCount(0)
  await backToSidebar(page, 'Calendar')
  await tab(page, 'Lists').tap()
  await expect(filter(page)).toHaveValue('Travel')
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await backToSidebar(page, 'Lists')
  await tab(page, 'Day').tap()
  await expect(date(page)).toContainText(name(today() + 1))
  await expect(filter(page)).toHaveValue('Trip')
  await expect(button(page, 'Done')).toHaveAttribute('aria-pressed', 'true')
  await tab(page, 'Calendar').tap()
  await expect(page.locator('.dayHead.selected')).toHaveAttribute('data-day', String(today() + 7))
  expect(await page.evaluate(() => history.length)).toBe(length)
})

test('Back protects a draft and a manually opened sidebar also hands Back to Android', async ({ page }) => {
  await tab(page, 'Day').tap()
  await tab(page, 'Lists').tap()
  await button(page, 'New item').tap()
  await page.getByLabel('Title', { exact: true }).fill('Unsaved task')
  await back(page)
  await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toBeVisible()
  await back(page)
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Unsaved task')
  await back(page)
  await button(page.getByRole('dialog'), 'Discard changes').tap()
  await button(page, 'Toggle sidebar').tap()
  await expect(button(page, 'Dismiss sidebar')).toBeVisible()
  await leaveFromSidebar(page)
})

test('a retained Calendar sidebar closes on Back or a date tap', async ({ page, planner }) => {
  await planner.op('create_list', { name: 'Weekend' })
  await button(page, 'Toggle sidebar').tap()
  await button(page, 'Settings').tap()
  await page.getByRole('checkbox', { name: 'Keep sidebar open after selections' }).check()
  await expect.poll(async () => (await planner.state()).settings.keepSidebarOpen).toBe(true)
  await back(page)
  await tab(page, 'Calendar').tap()
  await back(page)
  const side = page.getByRole('complementary')
  await button(side, 'Weekend').tap()
  await expect(page.locator('.activeList')).toHaveText('Weekend')
  await expect(button(side, 'Weekend')).toBeFocused()
  await leaveFromSidebar(page)
  await expect(page.locator('.activeList')).toHaveText('Weekend')
  await back(page)
  await button(side, 'All lists').tap()
  await expect(page.locator('.activeList')).toHaveCount(0)
  await side.locator('.monthGrid button.today').tap()
  await expect(side).toHaveCount(0)
})

test('Back ends a task selection before it opens the sidebar', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Water plants' })
  await button(page, 'Actions for Water plants').tap()
  await page.getByRole('menuitem', { name: 'Select tasks' }).tap()
  const actions = page.getByRole('toolbar', { name: 'Selected tasks' })
  await expect(actions).toContainText('1 selected')
  await button(actions, 'Move').tap()
  await back(page)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(actions).toContainText('1 selected')
  await back(page)
  await expect(actions).toHaveCount(0)
  await expect(button(page, 'Dismiss sidebar')).toHaveCount(0)
  await backToSidebar(page, 'Lists')
})

test('a deleted view is skipped even if its old name is reused', async ({ page, planner }) => {
  const lists = [(await planner.state()).lists[0].id]
  const view = await planner.op('create_view', { name: 'Weekend', lists })
  await chooseView(page, 'Weekend')
  await tab(page, 'Day').tap()
  await planner.op('delete_view', { id: view.id, expected_revision: view.revision })
  await planner.op('create_view', { name: 'Weekend', lists })
  await page.reload()
  await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.activeView')).toHaveCount(0)
  await backToSidebar(page, 'Day')
})

test('tab switches preserve Lists filters and scroll while the active view follows its ID', async ({
  page,
  planner,
}) => {
  const list = await planner.op('create_list', { name: 'Travel' })
  const view = await planner.op('create_view', { name: 'Packing', all_lists: true })
  for (let k = 0; k < 20; k++) await planner.op('create_task', { title: 'Bag ' + k, list_id: list.id })
  await browse(page, 'Travel')
  await button(page, 'All').tap()
  await filter(page).fill('Bag')
  const scroll = page.locator('.catalog')
  await scroll.evaluate((el) => el.scrollTo(0, 283))
  await offset(scroll, 283)
  await tab(page, 'Day').tap()
  await chooseView(page, 'Packing')
  await planner.op('rename_view', { id: view.id, expected_revision: view.revision, name: 'Suitcase' })
  await page.reload()
  await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.activeView')).toHaveText('Suitcase')
  await backToSidebar(page, 'Day')
  await tab(page, 'Lists').tap()
  await expect(page.getByRole('heading', { name: 'Travel', exact: true })).toBeVisible()
  await expect(page.locator('.activeView')).toHaveText('Suitcase')
  await expect(filter(page)).toHaveValue('Bag')
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await offset(scroll, 283)
  await backToSidebar(page, 'Lists')
})

test('tab buttons restore Day and Calendar dates, filters and scroll without changing the current saved view', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_view', { name: 'Work', lists: [list_id] })
  const tomorrow = today() + 1
  for (let k = 0; k < 20; k++) {
    const { id } = await planner.op('create_task', { title: 'Plan ' + k, list_id })
    await planner.op('add_to_day_list', { task_id: id, day: iso(tomorrow) })
  }
  await tab(page, 'Day').tap()
  await chooseView(page, 'Work')
  await button(page, 'Next day').tap()
  await filter(page).fill('Plan')
  await button(page, 'All').tap()
  const agenda = page.locator('.catalog')
  await agenda.evaluate((el) => el.scrollTo(0, 327))
  await offset(agenda, 327)
  await tab(page, 'Calendar').tap()
  const nextDay = page.locator('.weekStrip [data-day="' + tomorrow + '"]')
  if (!(await nextDay.count())) await button(page, 'Next week').tap()
  await nextDay.tap()
  const range = page.getByRole('group', { name: 'Calendar range' })
  await button(range, 'Week').tap()
  const grid = page.locator('.timeViewport')
  const entries = page.locator('[data-day="' + tomorrow + '"] .dayItems')
  await grid.evaluate((el) => el.scrollTo(80, 620))
  await entries.evaluate((el) => el.scrollTo(0, 173))
  await offset(grid, 620, 80)
  await offset(entries, 173)
  await tab(page, 'Lists').tap()
  await chooseView(page, 'Everything')
  await page.reload()
  await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
  await tab(page, 'Calendar').tap()
  await expect(page.locator('.activeView')).toHaveCount(0)
  await expect(button(range, 'Week')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.dayHead.selected')).toHaveAttribute('data-day', String(tomorrow))
  await offset(grid, 620, 80)
  await offset(entries, 173)
  await tab(page, 'Day').tap()
  await expect(page.locator('.activeView')).toHaveCount(0)
  await expect(date(page)).toContainText(name(tomorrow))
  await expect(filter(page)).toHaveValue('Plan')
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await offset(agenda, 327)
  await backToSidebar(page, 'Day')
})

test('switching views and narrowing to a list take no Back steps and excluded lists are skipped', async ({
  page,
  planner,
}) => {
  const { id } = await planner.op('create_list', { name: 'Business' })
  await planner.op('create_view', { name: 'Personal', all_lists: true, exclude_lists: [id] })
  await browse(page, 'Business')
  await tab(page, 'Day').tap()
  await expect(page.locator('.activeList')).toHaveText('Business')
  await chooseView(page, 'Personal')
  await expect(page.getByPlaceholder('Add a task to Inbox')).toBeVisible()
  await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
  await backToSidebar(page, 'Day')
  await expect(page.locator('.activeView')).toHaveText('Personal')
  await expect(page.locator('.activeList')).toHaveCount(0)
  await tab(page, 'Lists').tap()
  await expect(page.getByRole('heading', { name: 'All tasks', exact: true })).toBeVisible()
})

test('choosing a different list on Day resets the former list search across reloads', async ({
  page,
  planner,
}) => {
  await planner.op('create_list', { name: 'Work' })
  await browse(page, 'Inbox')
  await filter(page).fill('Old query')
  await tab(page, 'Day').tap()
  await button(page, 'Toggle sidebar').tap()
  await button(page.getByRole('complementary'), 'Work').tap()
  await expect(page.locator('.activeList')).toHaveText('Work')
  await page.reload()
  await tab(page, 'Lists').tap()
  await expect(page.getByRole('heading', { name: 'Work', exact: true })).toBeVisible()
  await expect(filter(page)).toHaveValue('')
})

test('Back after a search jump keeps the destination selected in the sidebar', async ({ page, planner }) => {
  const { id } = await planner.op('create_list', { name: 'Business' })
  await planner.op('create_view', { name: 'Personal', all_lists: true, exclude_lists: [id] })
  await chooseView(page, 'Personal')
  await button(page, 'Search').tap()
  await page.getByRole('dialog').getByRole('combobox').fill('Business')
  await page.getByRole('option', { name: /Open in Everything/ }).tap()
  await expect(page.getByRole('heading', { name: 'Business', exact: true })).toBeVisible()
  await back(page)
  await expect(button(page.getByRole('complementary'), 'Business')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.activeView')).toHaveCount(0)
  await leaveFromSidebar(page)
})

test('Android Back with the wide sidebar already visible hands control to Android', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 })
  await tab(page, 'Calendar').tap()
  await expect(page.getByRole('complementary')).toBeVisible()
  expect(await page.evaluate(() => window.plannerBack?.())).toBe(false)
  await expect(page.getByRole('complementary')).toBeVisible()
  await expect(button(page, 'Dismiss sidebar')).toHaveCount(0)
  await button(page, 'Toggle sidebar').tap()
  await expect(page.getByRole('complementary')).toHaveCount(0)
  await backToSidebar(page, 'Calendar')
})
