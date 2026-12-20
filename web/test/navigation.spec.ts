import type { Locator, Page } from '@playwright/test'
import { test, expect, chooseView, chooseScheduleList, sidebarButton } from './fixture'
import { iso, name } from '../src/calendar'

const today = () => Math.floor(Date.now() / 86400000)
const button = (page: Page | Locator, name: string) => page.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true })
const mode = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Calendar range' }).getByRole('button', { name, exact: true })
const filter = (page: Page) => page.getByRole('searchbox', { name: 'Filter tasks' })
const back = (page: Page) => page.evaluate(() => window.plannerBack?.())

test.describe('Phone', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 384, height: 730 } })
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
    await expect(toggle).toHaveAccessibleDescription('Showing Travel on Day and Calendar')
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
    const list = page.getByRole('combobox', { name: 'List', exact: true })
    await expect(page.getByLabel('Save in list')).toHaveValue('Inbox')
    await add.tap()
    await expect(list).toHaveValue('Inbox')
    await button(page, 'Show Planned work').tap()
    await expect(page.getByLabel('Move to date')).toHaveValue(iso(today() + 1))
    await list.selectOption('Travel')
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
    await expect(list).toHaveValue('Travel')
    await page.keyboard.press('Escape')
    await chooseView(page, 'Suitcase')
    await add.tap()
    await expect(list).toHaveValue('Travel')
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
    await expect(list).toHaveValue('Travel')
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
  await expect(button(page, 'Add task to ' + name(today() + 1))).toBeVisible()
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
