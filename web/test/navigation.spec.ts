import type { Locator, Page } from '@playwright/test'
import { test, expect, chooseView, chooseScheduleList, sidebarButton } from './fixture'
import { pickerButton, pickOption } from './picker'
import { iso, name } from '../src/calendar'

const today = () => Math.floor(Date.now() / 86400000)
const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true })
const mode = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Calendar range' }).getByRole('button', { name, exact: true })
const filter = (page: Page) => page.getByRole('searchbox', { name: 'Filter tasks' })
const back = (page: Page) => page.evaluate(() => window.plannerBack?.())

test('the desktop sidebar remembers a drag and fits the window without overwriting its saved width', async ({
  page,
  planner,
}, info) => {
  const original = (await planner.state()).seq
  const sidebar = page.locator('#library')
  const grip = page.getByRole('separator', { name: 'Resize sidebar' })
  const width = (pixels: number) => expect(sidebar).toHaveCSS('width', pixels + 'px')
  const drag = async (delta: number) => {
    const rect = (await grip.boundingBox())!
    const x = rect.x + rect.width / 2
    await page.mouse.move(x, 200)
    await page.mouse.down()
    await page.mouse.move(x + delta, 200, { steps: 5 })
  }
  await width(242)
  await expect(grip).toBeVisible()
  await drag(132)
  await width(374)
  await page.mouse.up()
  await expect(grip).toHaveAttribute('aria-valuenow', '374')
  await tab(page, 'Day').click()
  await width(374)
  await button(page, 'Toggle sidebar').click()
  await expect(grip).toHaveCount(0)
  await button(page, 'Toggle sidebar').click()
  await tab(page, 'Calendar').click()
  await page.reload()
  await width(374)
  await expect(mode(page, 'Week')).toBeVisible()
  await page.screenshot({ path: info.outputPath('calendar-wide-sidebar.png'), animations: 'disabled' })
  await page.setViewportSize({ width: 1140, height: 800 })
  await expect.poll(async () => (await sidebar.boundingBox())!.width).toBeLessThan(374)
  await expect(mode(page, 'Week')).toBeInViewport()
  await page.setViewportSize({ width: 1440, height: 900 })
  await width(374)
  await drag(-80)
  await width(294)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await width(374)
  await grip.press('ArrowRight')
  await width(384)
  await page.reload()
  await width(384)
  const other = await page.context().newPage()
  await other.goto(planner.origin)
  await expect(other.locator('#library')).toHaveCSS('width', '384px')
  await other.close()
  await grip.dblclick()
  await width(242)
  await page.reload()
  await width(242)
  expect((await planner.state()).seq).toBe(original)
})

test('sidebar limits leave room for the toolbar and calendar and only apply to this pairing', async ({
  page,
  planner,
}, info) => {
  const view = 'Household projects and errands'
  await planner.op('create_view', { name: view, all_lists: true })
  await chooseView(page, view)
  const add = page.getByRole('textbox', { name: 'New task', exact: true })
  await add.fill('Collect receipts')
  await add.press('Enter')
  await expect(button(page, 'Undo last change')).toBeVisible()
  const sidebar = page.locator('#library')
  const grip = page.getByRole('separator', { name: 'Resize sidebar' })
  await grip.press('End')
  await expect(sidebar).toHaveCSS('width', '480px')
  for (const width of [1440, 1280, 1132]) {
    await page.setViewportSize({ width, height: 800 })
    await expect.poll(async () => (await page.locator('main').boundingBox())!.width).toBeGreaterThanOrEqual(860)
    await expect(button(page, 'New task')).toBeInViewport({ ratio: 1 })
    expect((await button(page, 'New task').boundingBox())!.height).toBeLessThan(40)
    await expect(page.locator('.activeView')).toBeInViewport({ ratio: 1 })
    expect(await page.locator('.topbar').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  }
  await page.screenshot({ path: info.outputPath('sidebar-limit.png'), animations: 'disabled' })
  // A drawer opened on a tablet can stay open after the window grows to desktop width.
  await page.setViewportSize({ width: 900, height: 800 })
  await expect(sidebar).toHaveCount(0)
  await button(page, 'Toggle sidebar').click()
  await expect(sidebar).toHaveCSS('width', '480px')
  await page.setViewportSize({ width: 1132, height: 800 })
  await expect(button(page, 'New task')).toBeInViewport({ ratio: 1 })
  await expect(sidebar).toHaveCSS('width', '272px')
  await page.screenshot({ path: info.outputPath('sidebar-expanded.png'), animations: 'disabled' })
  await button(page, 'Dismiss sidebar').click()
  await page.setViewportSize({ width: 1440, height: 800 })
  await expect(sidebar).toHaveCSS('width', '480px')
  await page.setViewportSize({ width: 1132, height: 800 })
  await tab(page, 'Calendar').click()
  await grip.press('Home')
  await expect(sidebar).toHaveCSS('width', '224px')
  await expect(button(sidebar, 'Settings')).toBeInViewport({ ratio: 1 })
  await expect(button(sidebar, 'Settings').locator('span')).toBeHidden()
  await expect(mode(page, 'Week')).toBeInViewport({ ratio: 1 })
  expect(await sidebar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await planner.pair(page)
  await expect(sidebar).toHaveCSS('width', '242px')
})

test('Calendar reveals unscheduled tasks in list order and keeps its footer in reach', async ({
  page,
  planner,
}, info) => {
  const inbox = (await planner.state()).lists[0].id
  const work = await planner.op('create_list', { name: 'Work' })
  await planner.op('create_task', { list_id: work.id, title: 'Review brief' })
  const titles = Array.from({ length: 21 }, (_, i) => 'Errand ' + (i + 1))
  for (const title of titles) await planner.op('create_task', { list_id: inbox, title })
  const scheduled = await planner.op('create_task', { list_id: inbox, title: 'Already planned' })
  await planner.op('add_to_day_list', { task_id: scheduled.id, day: iso(today()) })
  const seq = (await planner.state()).seq
  await page.setViewportSize({ width: 1440, height: 710 })
  await tab(page, 'Calendar').click()
  const side = page.getByRole('complementary')
  const toggle = side.getByRole('button', { name: /^Unscheduled / })
  const rows = side.locator('.taskName')
  const settings = button(side, 'Settings')
  const more = button(side, 'Show more')
  await expect(toggle).toHaveAccessibleName('Unscheduled 22')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(rows).toHaveCount(0)
  await expect(settings).toBeInViewport({ ratio: 1 })
  await expect(settings.locator('span')).toBeVisible()
  const footer = await settings.boundingBox()
  await toggle.press('Enter')
  await expect(rows).toHaveText(titles.slice(0, 10))
  await expect(rows.first()).toBeInViewport({ ratio: 1 })
  await expect(side).toContainText('10 of 22')
  await side.screenshot({ path: info.outputPath('unscheduled.png') })
  await more.press('Enter')
  await expect(rows).toHaveText(titles.slice(0, 20))
  await expect(rows.nth(10)).toBeFocused()
  await expect(rows.nth(10)).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('ArrowDown')
  await expect(rows.nth(11)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(more).toBeFocused()
  await more.press('Enter')
  await expect(rows).toHaveText([...titles, 'Review brief'])
  await expect(rows.last()).toBeInViewport({ ratio: 1 })
  await expect(more).toHaveCount(0)
  await expect(toggle).toBeInViewport({ ratio: 1 })
  expect(await settings.boundingBox()).toEqual(footer)
  await button(side, 'Work').click()
  await expect(rows).toHaveText(['Review brief'])
  await button(side, 'All lists').click()
  await expect(rows).toHaveCount(10)
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(rows).toHaveCount(10)
  const pane = side.locator('.sidebarScroll')
  await expect(pane).toHaveJSProperty('scrollTop', 0)
  await button(side, 'Inbox').click()
  await expect(toggle).toHaveAccessibleName('Unscheduled 21')
  await expect(pane).toHaveJSProperty('scrollTop', 0)
  await toggle.click()
  await expect(rows).toHaveCount(0)
  await page.reload()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await toggle.click()
  expect((await planner.state()).seq).toBe(seq)
  await planner.pair(page)
  await tab(page, 'Calendar').click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
})

test('keyboard focus follows remaining unscheduled tasks and returns to the empty section', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  for (const title of ['Collect books', 'Call library']) await planner.op('create_task', { title, list_id })
  await tab(page, 'Calendar').click()
  const side = page.getByRole('complementary')
  await button(side, 'Unscheduled 2').click()
  await button(side, 'Collect books').press('Space')
  await expect(button(side, 'Call library')).toBeFocused()
  await page.keyboard.press('t')
  await expect(button(side, 'Unscheduled 0')).toBeFocused()
})

test.describe('Phone', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 384, height: 730 } })

  async function keepSidebarOpen(page: Page) {
    await (await sidebarButton(page, 'Settings')).tap()
    const option = page.getByRole('checkbox', { name: 'Keep sidebar open after selections' })
    await expect(option).not.toBeChecked()
    await option.check()
    await expect(option).toBeChecked()
    await page.keyboard.press('Escape')
  }

  test('the drawer can stay open across view, list, shortcut and tag taps until dismissed', async ({
    page,
    planner,
  }) => {
    const list = await planner.op('create_list', { name: 'Travel' })
    const tag = await planner.op('create_tag', { name: 'errands' })
    await planner.op('create_task', { list_id: list.id, title: 'Buy tickets', tags: [tag.id] })
    await planner.op('create_view', { name: 'Holidays', all_lists: true })
    for (let i = 0; i < 14; i++) await planner.op('create_list', { name: 'Project ' + i })
    const side = page.getByRole('complementary')
    const row = (name: string) => button(side, name)
    await (await sidebarButton(page, 'Travel')).tap()
    await expect(side).toHaveCount(0)
    await keepSidebarOpen(page)
    await tab(page, 'Day').tap()
    await (await sidebarButton(page, 'All lists')).tap()
    const focus = side.getByRole('switch', { name: 'Focus' })
    await focus.tap()
    await expect(focus).toHaveAttribute('aria-checked', 'true')
    await row('Holidays').tap()
    await expect(focus).toHaveAttribute('aria-checked', 'true')
    await focus.tap()
    await expect(row('Holidays')).toHaveAttribute('aria-pressed', 'true')
    const travel = row('Travel')
    await travel.scrollIntoViewIfNeeded()
    const before = (await travel.boundingBox())!
    await travel.tap()
    await expect(page.locator('.activeList')).toHaveText('Travel')
    await expect(travel).toBeFocused()
    expect(Math.abs((await travel.boundingBox())!.y - before.y)).toBeLessThan(2)
    await page.touchscreen.tap(before.x + 20, before.y + before.height * 1.5)
    await expect(page.locator('.activeList')).toHaveText('Project 0')
    await row('Unscheduled').tap()
    await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
    await expect(row('Unscheduled')).toBeFocused()
    await row('All tasks').tap()
    const errands = side.locator('.tagShelf button').filter({ hasText: 'errands' })
    await errands.tap()
    await expect(errands).toHaveAttribute('aria-current', 'page')
    await page.touchscreen.tap(372, 300)
    await expect(side).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.locator('.entries .listTitle')).toHaveText(['Buy tickets'])
    await page.setViewportSize({ width: 900, height: 500 })
    await (await sidebarButton(page, 'Everything')).tap()
    await row('Dismiss sidebar').tap()
    await expect(side).toHaveCount(0)
  })

  test('view rows stay in place when badges wrap or clear at the top of a short sidebar', async ({
    page,
    planner,
  }) => {
    await planner.op('create_view', { name: 'Holidays', all_lists: true })
    await page.setViewportSize({ width: 384, height: 900 })
    await keepSidebarOpen(page)
    await (await sidebarButton(page, 'Holidays')).tap()
    const side = page.getByRole('complementary')
    const inbox = button(side, 'Inbox')
    const before = (await inbox.boundingBox())!
    await inbox.tap()
    await expect(page.locator('.activeList')).toHaveText('Inbox')
    expect(Math.abs((await inbox.boundingBox())!.y - before.y)).toBeLessThan(2)
    await button(side, 'Dismiss sidebar').tap()
    const everything = await sidebarButton(page, 'Everything')
    await expect(side.locator('.sidebarScroll')).toHaveJSProperty('scrollTop', 0)
    const position = (await everything.boundingBox())!
    await everything.tap()
    await expect(everything).toHaveAttribute('aria-pressed', 'true')
    await page.touchscreen.tap(position.x + 40, position.y + position.height / 2)
    await expect(everything).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.activeList')).toHaveText('Inbox')
  })

  test('returning from Day to the same shortcut keeps focus in the open sidebar', async ({ page, planner }) => {
    const list_id = (await planner.state()).lists[0].id
    await planner.op('create_task', { list_id, title: 'Book train' })
    await keepSidebarOpen(page)
    await page.locator('.entries .listTitle').focus()
    await tab(page, 'Day').tap()
    const shortcut = await sidebarButton(page, 'All tasks')
    await shortcut.tap()
    await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
    await expect(shortcut).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })

  test('tapping the current list again does not undo later scrolling on sync', async ({ page, planner }) => {
    for (let i = 0; i < 16; i++) await planner.op('create_list', { name: 'Project ' + i })
    await keepSidebarOpen(page)
    const selected = await sidebarButton(page, 'Project 9')
    await selected.tap()
    await expect(selected).toHaveAttribute('aria-current', 'page')
    await selected.tap()
    const pane = page.locator('.sidebarScroll')
    await pane.evaluate((el) => el.scrollTo(0, 0))
    await planner.op('create_list', { name: 'Weekend' })
    await expect(button(pane, 'Weekend')).toBeVisible()
    await expect(pane).toHaveJSProperty('scrollTop', 0)
  })

  test('only a custom filter started in the drawer returns there on Apply or Save as view', async ({
    page,
    planner,
  }) => {
    await planner.op('create_list', { name: 'Work' })
    for (let i = 0; i < 14; i++) await planner.op('create_list', { name: 'Project ' + i })
    await keepSidebarOpen(page)
    const side = page.getByRole('complementary')
    const editor = page.getByRole('dialog', { name: 'Custom filter', exact: true })
    await (await sidebarButton(page, 'Custom filter…')).tap()
    await button(editor, 'Everything except').tap()
    await button(editor, 'Work').tap()
    await button(editor, 'Apply').tap()
    await expect(button(side, 'Work')).toHaveCount(0)
    const hidden = button(side, '1 list hidden')
    await hidden.tap()
    await button(editor, 'Apply').tap()
    await expect(hidden).toBeInViewport()
    await button(page, 'Edit custom filter · Except Work').tap()
    await button(editor, 'Apply').tap()
    await expect(side).toHaveCount(0)
    await (await sidebarButton(page, '1 list hidden')).tap()
    await button(editor, 'Save as view').tap()
    const name = page.getByRole('dialog', { name: 'Save as view', exact: true })
    await name.getByLabel('View name').fill('Weekend')
    await button(name, 'Save view').tap()
    await expect(button(side, 'Weekend')).toHaveAttribute('aria-pressed', 'true')
    await hidden.tap()
    await button(editor, 'Reset').tap()
    await button(editor, 'Apply').tap()
    await expect(button(side, 'Everything')).toBeFocused()
    await button(side, 'Custom filter…').tap()
    await expect(editor).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(side).toHaveCount(0)
  })

  test('the phone toolbar leaves tab names to the bottom navigation', async ({ page, planner }) => {
    await planner.op('create_list', { name: 'Travel' })
    const header = page.locator('.topbar')
    for (const dest of ['Lists', 'Day', 'Calendar']) {
      await tab(page, dest).tap()
      await expect(tab(page, dest)).toHaveAttribute('aria-current', 'page')
      await expect(button(header, dest)).toHaveCount(0)
      await button(header, 'Toggle sidebar').tap()
      await expect(button(page.getByRole('complementary'), 'Travel')).toBeVisible()
      await button(page, 'Dismiss sidebar').tap()
    }
  })

  test('Calendar can add a task while collapsed and keep Settings above the bottom bar', async ({
    page,
    planner,
  }, info) => {
    for (let i = 0; i < 12; i++) await planner.op('create_list', { name: 'Project ' + i })
    await tab(page, 'Calendar').tap()
    await button(page, 'Toggle sidebar').tap()
    const side = page.getByRole('complementary')
    const settings = button(side, 'Settings')
    await expect(settings).toBeInViewport({ ratio: 1 })
    await expect(button(side, 'Unscheduled 0')).toBeInViewport({ ratio: 1 })
    await button(side, 'Add unscheduled task').tap()
    const editor = page.getByRole('dialog')
    await editor.getByLabel('Title', { exact: true }).fill('Return books')
    await button(editor, 'Add').tap()
    await expect(editor).toHaveCount(0)
    await button(page, 'Toggle sidebar').tap()
    const toggle = button(side, 'Unscheduled 1')
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.tap()
    await expect(button(side, 'Return books')).toBeInViewport({ ratio: 1 })
    await expect(settings).toBeInViewport({ ratio: 1 })
    await side.screenshot({ path: info.outputPath('phone-unscheduled.png'), animations: 'disabled' })
    await page.setViewportSize({ width: 900, height: 500 })
    const grip = (await side.locator('.handleGrip').boundingBox())!
    expect(grip.width).toBeGreaterThanOrEqual(36)
    const padding = await button(side, 'Return books').evaluate((el) =>
      parseFloat(getComputedStyle(el).paddingRight),
    )
    expect(padding).toBeGreaterThanOrEqual(grip.width)
    await page.setViewportSize({ width: 384, height: 730 })
    await button(side, 'Complete Return books').tap()
    await expect(side).toHaveCount(0)
    await button(page, 'Toggle sidebar').tap()
    await expect(button(side, 'Unscheduled 0')).toHaveAttribute('aria-expanded', 'true')
    await expect(side).toContainText('No unscheduled tasks')
    await settings.tap()
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  })
  test('Lists and Day keep footer controls visible while scrolling many lists', async ({ page, planner }) => {
    for (let i = 0; i < 14; i++) await planner.op('create_list', { name: 'List ' + i })
    const side = page.getByRole('complementary')
    for (const dest of ['Lists', 'Day']) {
      await tab(page, dest).tap()
      await button(page, 'Toggle sidebar').tap()
      await expect(side.locator('.backlogHeader')).toHaveCount(0)
      const settings = button(side, 'Settings')
      await expect(settings).toBeInViewport({ ratio: 1 })
      const before = await settings.boundingBox()
      await button(side, 'List 13').scrollIntoViewIfNeeded()
      await expect(button(side, 'List 13')).toBeInViewport()
      expect((await settings.boundingBox())!.y).toBe(before!.y)
      await button(page, 'Dismiss sidebar').tap()
    }
  })
  test('the wider phone sidebar leaves room to dismiss it without changing the desktop width', async ({
    page,
    planner,
  }, info) => {
    const name = 'Household errands and groceries'
    await planner.op('create_list', { name })
    await page.setViewportSize({ width: 1440, height: 800 })
    const grip = page.getByRole('separator', { name: 'Resize sidebar' })
    await grip.press('End')
    const sidebar = page.locator('#library')
    await expect(sidebar).toHaveCSS('width', '480px')
    for (const width of [320, 384, 430]) {
      await page.setViewportSize({ width, height: 730 })
      await button(page, 'Toggle sidebar').tap()
      await expect(button(page, 'Dismiss sidebar')).toBeVisible()
      await expect(button(sidebar, name)).toBeVisible()
      await expect(grip).toHaveCount(0)
      const drawerWidth = Math.round((await sidebar.boundingBox())!.width)
      expect(drawerWidth).toBeGreaterThanOrEqual(Math.min(width - 44, 340))
      expect(drawerWidth).toBeLessThanOrEqual(width - 36)
      if (width === 384)
        await page.screenshot({ path: info.outputPath('phone-sidebar.png'), animations: 'disabled' })
      await page.touchscreen.tap(width - 12, 300)
      await expect(sidebar).toHaveCount(0)
    }
    await page.setViewportSize({ width: 1440, height: 800 })
    await expect(sidebar).toHaveCSS('width', '480px')
  })

  test('Day and Lists keep independent status and text through tab switches, Back and reload', async ({
    page,
    planner,
  }) => {
    await button(page, 'All').tap()
    await filter(page).fill('Travel')
    await tab(page, 'Day').tap()
    await expect(filter(page)).toHaveValue('')
    const length = await page.evaluate(() => history.length)
    await button(page, 'Done').tap()
    await filter(page).fill('report')
    expect(await page.evaluate(() => history.length)).toBe(length)
    await page.reload()
    await expect(filter(page)).toHaveValue('report')
    await expect(button(page, 'Done')).toHaveAttribute('aria-pressed', 'true')
    await tab(page, 'Lists').tap()
    await expect(filter(page)).toHaveValue('Travel')
    await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
    await back(page)
    await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
    await expect(filter(page)).toHaveValue('report')
    await expect(button(page, 'Done')).toHaveAttribute('aria-pressed', 'true')
    const other = await page.context().newPage()
    await other.goto(planner.origin)
    await expect(tab(other, 'Day')).toHaveAttribute('aria-current', 'page')
    await expect(filter(other)).toHaveValue('')
    await expect(button(other, 'Open')).toHaveAttribute('aria-pressed', 'true')
    await other.close()
  })

  test('reload restores each tab, the Day filter, Calendar week and scroll, with a working Back stack', async ({
    page,
    planner,
  }) => {
    await planner.op('create_list', { name: 'Errands' })
    await tab(page, 'Day').tap()
    await chooseScheduleList(page, 'Errands')
    await button(page, 'Next day').tap()
    await page.reload()
    await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByPlaceholder('Add a task to Errands')).toBeVisible()
    const heading = page.getByRole('button', { name: /^Choose date/ })
    await expect(heading).toContainText(name(today() + 1))
    await tab(page, 'Calendar').tap()
    await mode(page, 'Week').tap()
    await button(page, 'Next week').tap()
    const grid = page.locator('.timeViewport')
    const active = page.locator('.dayHead.selected')
    await expect(active).toHaveAttribute('data-day', String(today() + 8))
    await grid.evaluate((el) => el.scrollTo(80, 640))
    const length = await page.evaluate(() => history.length)
    await page.reload()
    await expect(tab(page, 'Calendar')).toHaveAttribute('aria-current', 'page')
    await expect(mode(page, 'Week')).toHaveAttribute('aria-pressed', 'true')
    await expect(active).toHaveAttribute('data-day', String(today() + 8))
    await expect(await sidebarButton(page, 'Errands')).toHaveAttribute('aria-current', 'page')
    await button(page, 'Dismiss sidebar').tap()
    await expect.poll(() => grid.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([80, 640])
    expect(await page.evaluate(() => history.length)).toEqual(length)
    expect(await back(page)).toBe(true)
    await expect(active).toHaveAttribute('data-day', String(today() + 1))
    await back(page)
    await expect(mode(page, 'Day')).toHaveAttribute('aria-pressed', 'true')
    await back(page)
    await expect(heading).toContainText(name(today() + 1))
    await expect(page.getByPlaceholder('Add a task to Errands')).toBeVisible()
  })

  test('the sidebar signals a selected list on Day and Calendar and labels shortcuts to Lists', async ({
    page,
    planner,
  }, info) => {
    await planner.op('create_list', { name: 'Travel' })
    const toggle = button(page, 'Toggle sidebar')
    await tab(page, 'Day').tap()
    await expect(toggle).not.toHaveClass(/filtered/)
    await chooseScheduleList(page, 'Travel')
    await expect(toggle).toHaveClass(/filtered/)
    await expect(toggle).toHaveAccessibleDescription('Showing Travel on all tabs')
    await tab(page, 'Calendar').tap()
    await page.reload()
    await expect(toggle).toHaveClass(/filtered/)
    await expect(page.locator('.activeView')).toHaveCount(0)
    await chooseScheduleList(page, 'All lists')
    await expect(toggle).not.toHaveClass(/filtered/)
    await tab(page, 'Day').tap()
    await toggle.tap()
    await expect(page.locator('.overview .sectionLabel')).toHaveText('Open in Lists')
    await page.screenshot({ path: info.outputPath('day-shortcuts.png'), animations: 'disabled' })
    await button(page, 'All tasks').tap()
    await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
  })

  test('reopening a Week on Monday keeps the new day in view after Sunday', async ({ page, planner }) => {
    await page.clock.setFixedTime(new Date('2026-12-20T12:00:00Z'))
    await page.goto(planner.origin)
    await tab(page, 'Calendar').tap()
    await mode(page, 'Week').tap()
    const selected = page.locator('.dayHead.selected')
    await expect(selected).toContainText('20')
    await expect(selected).toBeInViewport({ ratio: 1 })
    // Advance the clock while Planner is closed so the old page can't handle midnight.
    await page.goto('about:blank')
    await page.clock.setFixedTime(new Date('2026-12-21T12:00:00Z'))
    await page.goBack()
    await expect(selected).toContainText('21')
    await expect(selected).toBeInViewport({ ratio: 1 })
  })

  test('floating add on Day uses the chosen date, scope and tags, preferring Inbox within eligible lists', async ({
    page,
    planner,
  }, info) => {
    const inbox = (await planner.state()).lists[0]
    const other = await planner.op('create_list', { name: 'Travel' })
    await planner.op('reorder_list', { id: other.id, expected_revision: other.revision, before: inbox.id })
    const tag = await planner.op('create_tag', { name: 'packing' })
    await planner.op('create_view', {
      name: 'Suitcase',
      all_lists: true,
      exclude_lists: [inbox.id],
      tags_all: [tag.id],
    })
    await tab(page, 'Day').tap()
    await button(page, 'Next day').tap()
    const add = page.locator('button.fab')
    await expect(add).toHaveAccessibleName('Add task to ' + name(today() + 1))
    const list = pickerButton(page, 'List')
    await expect(pickerButton(page, 'Save in list')).toHaveText('Inbox')
    await add.tap()
    await expect(list).toHaveText('Inbox')
    await button(page, 'Show Planned work').tap()
    await expect(page.getByLabel('Move to date')).toHaveValue(iso(today() + 1))
    await pickOption(page, 'List', 'Travel')
    await page.getByLabel('Title', { exact: true }).fill('Print tickets')
    await button(page.getByRole('dialog'), 'Add').tap()
    await expect(page.locator('.agendaTask')).toHaveCount(1)
    expect((await planner.state()).items[0]).toMatchObject({
      list: other.id,
      plans: [{ day: iso(today() + 1), start: null }],
    })
    await chooseScheduleList(page, 'Travel')
    await expect(button(page, 'Pick tasks from Lists')).toHaveCount(0)
    await expect(add).toHaveCSS('position', 'absolute')
    await page.screenshot({ path: info.outputPath('day-plus.png'), animations: 'disabled' })
    await add.tap()
    await expect(list).toHaveText('Travel')
    await page.keyboard.press('Escape')
    await chooseView(page, 'Suitcase')
    await add.tap()
    await expect(list).toHaveText('Travel')
    await page.getByLabel('Title', { exact: true }).fill('Pack socks')
    await button(page.getByRole('dialog'), 'Add').tap()
    await expect(page.locator('.agendaTask .listTitle')).toHaveText('Pack socks')
    await chooseView(page, 'Everything')
    await planner.op('rename_list', {
      id: inbox.id,
      expected_revision: (await planner.state()).lists.find((l) => l.id === inbox.id)!.revision,
      name: 'Personal',
    })
    await expect(await sidebarButton(page, 'Personal')).toBeVisible()
    await button(page, 'Dismiss sidebar').tap()
    await add.tap()
    await expect(list).toHaveText('Travel')
    await page.keyboard.press('Escape')
    await tab(page, 'Calendar').tap()
    await expect(add).toHaveCount(0)
  })

  test('a long confirmation leaves the only Day add button clear on a narrow phone', async ({
    page,
    planner,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const name = 'Personal errands and household projects'
    await planner.op('create_list', { name })
    await tab(page, 'Day').tap()
    await chooseScheduleList(page, name)
    const add = button(page, 'Add task to Today')
    await add.tap()
    await page.getByLabel('Title', { exact: true }).fill('Pick up groceries')
    await button(page.getByRole('dialog'), 'Add').tap()
    const toast = page.locator('.app > .toast-region .toast')
    await expect(toast).toContainText(name)
    const message = (await toast.boundingBox())!
    const control = (await add.boundingBox())!
    expect(message.x).toBeGreaterThanOrEqual(0)
    expect(message.x + message.width).toBeLessThan(control.x)
    await page.screenshot({ path: info.outputPath('day-toast.png') })
    await add.tap()
    await expect(page.getByRole('dialog', { name: 'New item' })).toBeVisible()
  })
})

test('a list reload keeps the status, query and scroll in this window only', async ({ page, planner }) => {
  const { id: list_id } = await planner.op('create_list', { name: 'Office' })
  for (let i = 0; i < 18; i++) await planner.op('create_task', { list_id, title: 'Meeting ' + i })
  await button(page, 'Office').click()
  await button(page, 'All').click()
  await filter(page).fill('Meet')
  await expect(page.locator('.listTitle')).toHaveCount(18)
  const scroll = page.locator('.catalog')
  await scroll.evaluate((el) => (el.scrollTop = 232))
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(232)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Office' })).toBeVisible()
  await expect(filter(page)).toHaveValue('Meet')
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBe(232)
  const other = await page.context().newPage()
  await other.goto(planner.origin)
  await expect(other.getByRole('heading', { name: 'Office' })).toBeVisible()
  await expect(filter(other)).toHaveValue('')
  await tab(other, 'Calendar').click()
  await mode(other, '5 days').click()
  await button(other, 'Toggle sidebar').click()
  await other.reload()
  await expect(mode(other, '5 days')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(other, 'Toggle sidebar')).toHaveAttribute('aria-expanded', 'false')
  await page.reload()
  await expect(filter(page)).toHaveValue('Meet')
  await other.close()
})

test('reopening follows a renamed view by ID, drops a deleted one and starts fresh after pairing again', async ({
  page,
  planner,
}) => {
  const { id: list } = (await planner.state()).lists[0]
  const v = await planner.op('create_view', { name: 'Work', lists: [list] })
  await tab(page, 'Day').click()
  await chooseView(page, 'Work')
  await button(page, 'Next day').click()
  const seq = (await planner.state()).seq
  await tab(page, 'Calendar').click()
  await mode(page, 'Day').click()
  expect((await planner.state()).seq).toBe(seq)
  await page.goto('about:blank')
  const renamed = await planner.op('rename_view', {
    id: v.id,
    expected_revision: v.revision,
    name: 'Office hours',
  })
  await planner.op('create_view', { name: 'Work', lists: [list] })
  await page.goto(planner.origin)
  await expect(mode(page, 'Day')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.activeView')).toHaveText('Office hours')
  await page.goto('about:blank')
  await planner.op('delete_view', { id: v.id, expected_revision: renamed.revision })
  await page.goto(planner.origin + '/#day')
  await expect(button(page, 'Everything')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.activeView')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Choose date/ })).toContainText(name(today() + 1))
  await page.goto('about:blank')
  await planner.pair(page)
  await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
  await tab(page, 'Calendar').click()
  await expect(mode(page, 'Week')).toHaveAttribute('aria-pressed', 'true')
})

test('a fresh day advances on reload, a chosen date remains fixed and Today resumes following', async ({
  page,
  planner,
}) => {
  const day = today()
  const setDay = async (n: number) => {
    await page.clock.setFixedTime(new Date((day + n + 0.5) * 86400000))
    await page.reload()
  }
  await tab(page, 'Day').click()
  const heading = page.getByRole('button', { name: /^Choose date/ })
  await setDay(1)
  await expect(heading).toContainText(name(day + 1))
  await button(page, 'Next day').click()
  await setDay(3)
  await expect(heading).toContainText(name(day + 2))
  await button(page, 'Jump to today').click()
  await setDay(4)
  await expect(heading).toContainText(name(day + 4))
  await tab(page, 'Calendar').click()
  await setDay(5)
  await expect(page.locator('.dayHead.selected')).toHaveAttribute('data-day', String(day + 5))
  expect((await planner.state()).items).toHaveLength(0)
})

test('a notification link opens the item without restoring an editor, even when storage is unavailable', async ({
  page,
  planner,
}) => {
  const { id } = await planner.op('create_task', {
    title: 'Check-in',
    list_id: (await planner.state()).lists[0].id,
  })
  await page.addInitScript(() => {
    for (const key of ['localStorage', 'sessionStorage'])
      Object.defineProperty(window, key, {
        get() {
          throw new Error('Unavailable')
        },
      })
  })
  await page.goto(planner.origin + '/?item=' + id + '#calendar')
  await expect(page.getByRole('dialog').getByLabel('Title', { exact: true })).toHaveValue('Check-in')
  await page.reload()
  await expect(tab(page, 'Calendar')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await tab(page, 'Day').click()
  await page.reload()
  await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
  await back(page)
  await expect(tab(page, 'Calendar')).toHaveAttribute('aria-current', 'page')
})

test('upgrading preserves the view and date without applying a former tab selection to the agenda', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const { id } = await planner.op('create_list', { name: 'Travel' })
  await planner.op('create_view', { name: 'Projects', all_lists: true })
  await chooseView(page, 'Projects')
  await tab(page, 'Day').click()
  await button(page, 'Next day').click()
  await expect(page.getByRole('button', { name: /^Choose date/ })).toContainText(name(today() + 1))
  await page.evaluate(
    ({ inbox, id }) => {
      const state = history.state
      const saved = { ...state.saved, selected: inbox, planListId: id }
      delete saved.listFilter
      history.replaceState({ ...state, saved }, '')
      localStorage.setItem('planner-place', JSON.stringify(saved))
    },
    { inbox, id },
  )
  const other = await page.context().newPage()
  await other.goto(planner.origin)
  await page.reload()
  for (const p of [page, other]) {
    await expect(tab(p, 'Day')).toHaveAttribute('aria-current', 'page')
    await expect(p.locator('.activeView')).toHaveText('Projects')
    await expect(p.locator('.activeList')).toHaveCount(0)
    await expect(button(p, 'All lists')).toHaveAttribute('aria-current', 'page')
    await expect(p.getByRole('button', { name: /^Choose date/ })).toContainText(name(today() + 1))
  }
  await other.close()
})
