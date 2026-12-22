import { test, expect, scheduleTask, sidebarButton } from './fixture'
import { randomUUID } from 'node:crypto'
import type { Locator } from '@playwright/test'

test('Day and Lists leave the same space around quick entry and the task filters', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const day = new Date().toISOString().slice(0, 10)
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Buy milk' })
  await planner.op('add_to_day_list', { task_id, day })
  const title = 'Discuss the upcoming launch with the marketing and design teams'
  await planner.op('create_event', { title, day, list_id, start: '10:00', minutes: 30 })
  const nav = page.getByRole('navigation', { name: 'Main' })
  async function gaps(tab: string) {
    await nav.getByRole('button', { name: tab, exact: true }).click()
    await expect(page.locator('.listTitle')).toHaveText('Buy milk')
    return page.locator('.entryInput').evaluate((field) => {
      const above = field.previousElementSibling!.getBoundingClientRect()
      const input = field.getBoundingClientRect()
      const filters = field.nextElementSibling!
      const bar = filters.getBoundingClientRect()
      const below = filters.nextElementSibling!
      const start = below.getClientRects().length ? below : below.nextElementSibling!
      return [input.top - above.bottom, bar.top - input.bottom, start.getBoundingClientRect().top - bar.bottom]
    })
  }
  for (const width of [320, 384, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const lists = await gaps('Lists')
    expect(lists).toEqual(width <= 760 ? [16, 16, 12] : [24, 24, 19])
    expect(await gaps('Day')).toEqual(lists)
    await expect(page.locator('.groupTitle:has(+ .entryInput)')).toHaveCSS('border-bottom-width', '0px')
    if (width === 1280) {
      const headings = await page
        .locator('.groupTitle h2')
        .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
      expect(headings[0]).toBeCloseTo(headings[1])
    }
    await expect(page.locator('.agendaTitle')).toHaveText(title)
    expect(await page.locator('.catalog').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await page.getByRole('button', { name: 'Show ' + title + ' on calendar' }).click({ trial: true })
  }
})

test('wide Lists and Day put metadata below the task, label actions and follow theme density', async ({
  page,
  planner,
}) => {
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Send mockups' })
  await button('All tasks').click()
  await page.evaluate(() => document.fonts.ready)
  const lists = page.locator('.entries .listTask')
  const day = page.locator('.agendaTask')
  const nav = page.getByRole('navigation', { name: 'Main' })
  async function checkRow(row: Locator, height: number, labels: string[]) {
    await expect(row.locator('.rowTools span:visible')).toHaveText(labels)
    const title = (await row.locator('.listTitle').boundingBox())!
    const source = (await row.locator('.sourceLink').boundingBox())!
    const tools = (await row.locator('.rowTools').boundingBox())!
    expect(source.y).toBeGreaterThanOrEqual(title.y + title.height)
    expect(tools.x).toBeGreaterThan(title.x + title.width)
    expect(tools.y).toBeLessThan(title.y + title.height)
    expect(Math.abs((await row.boundingBox())!.height - height)).toBeLessThan(2)
  }
  await checkRow(lists, 66, ['Add to Today'])
  await button('Add to Today · Send mockups').click()
  await checkRow(lists, 66, [])
  await expect(lists.getByRole('button', { name: /^Remove from Today/ })).toHaveCount(1)
  await expect(lists.locator('.dayBadge').getByRole('button', { name: /^Remove from Today/ })).toBeVisible()
  await nav.getByRole('button', { name: 'Day' }).click()
  await checkRow(day, 66, ['Remove from Today'])
  await button('Appearance').click()
  await button('Layout').click()
  await page.getByRole('slider', { name: 'Row density' }).press('End')
  await expect(page.locator('html')).toHaveCSS('--row-padding', '20px')
  await page.keyboard.press('Escape')
  await checkRow(day, 90, ['Remove from Today'])
  await nav.getByRole('button', { name: 'Lists' }).click()
  await checkRow(lists, 90, [])
})

test('Lists and Day use the same task spacing at each theme density on phones and desktop', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const day = new Date().toISOString().slice(0, 10)
  for (const title of ['Milk', 'Bread']) {
    const { id } = await planner.op('create_task', { title, list_id })
    await planner.op('add_to_day_list', { task_id: id, day })
  }
  const nav = page.getByRole('navigation', { name: 'Main' })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const measure = async (tab: string, selector: string) => {
    await nav.getByRole('button', { name: tab, exact: true }).click()
    const rows = page.locator(selector)
    await expect(rows.locator('.listTitle')).toHaveText(['Milk', 'Bread'])
    return rows.evaluateAll(([row, next]) => {
      const style = getComputedStyle(row)
      const rect = row.getBoundingClientRect()
      return {
        height: rect.height,
        stride: next.getBoundingClientRect().top - rect.top,
        padding: [style.paddingTop, style.paddingBottom],
      }
    })
  }
  await page.evaluate(() => document.fonts.ready)
  for (const [key, padding] of [
    ['', 8],
    ['Home', 4],
    ['End', 20],
  ] as const) {
    if (key) {
      await button('Appearance').click()
      await button('Layout').click()
      await page.getByRole('slider', { name: 'Row density' }).press(key)
      await expect(page.locator('html')).toHaveCSS('--row-padding', padding + 'px')
      await page.keyboard.press('Escape')
    }
    for (const width of [320, 384, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      const lists = await measure('Lists', '.entries .listTask')
      const agenda = await measure('Day', '.agendaTask')
      expect(agenda).toEqual(lists)
      expect(agenda.padding).toEqual([padding + 'px', padding + 'px'])
      expect(agenda.height).toBe((width === 1280 ? 50 : 41) + 2 * padding)
    }
  }
})

test.describe('Phone Day list', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 384, height: 780 } })

  test('tasks scroll behind the floating Add button and the last menu clears it', async ({
    page,
    planner,
  }, info) => {
    const tasks = Array.from({ length: 20 }, (_, n) => ({ title: 'Task ' + (n + 1) }))
    await planner.op('create_tasks', {
      list_id: (await planner.state()).lists[0].id,
      day: new Date().toISOString().slice(0, 10),
      tasks,
    })
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).tap()
    const rows = page.locator('.agendaTask')
    await expect(rows).toHaveCount(tasks.length)
    await page.evaluate(() => document.fonts.ready)
    const add = page.locator('button.fab')
    const position = (await add.boundingBox())!
    await page.screenshot({ path: info.outputPath('day-floating-add.png'), animations: 'disabled' })
    const covered = await add.evaluate((button) => {
      const box = button.getBoundingClientRect()
      const stack = document.elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return button.contains(stack[0]) && stack.some((el) => el.matches('.agendaTask'))
    })
    expect(covered).toBe(true)
    const menu = rows.nth(14).getByRole('button', { name: 'Actions for Task 15' })
    await menu.evaluate((el) => el.scrollIntoView({ block: 'end' }))
    const button = (await menu.boundingBox())!
    expect(button.y + button.height).toBeLessThanOrEqual(position.y)
    await page.locator('.catalog').evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expect(rows.last()).toBeInViewport({ ratio: 1 })
    expect(await add.boundingBox()).toEqual(position)
    const last = (await rows.last().boundingBox())!
    expect(last.y + last.height).toBeLessThanOrEqual(position.y)
    await page.getByRole('button', { name: 'Actions for Task 20', exact: true }).tap()
    await expect(page.getByRole('menuitem', { name: 'Delete task' })).toBeVisible()
  })
})

test('Day fits six tasks on a phone and keeps the calendar reachable by scrolling', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 384, height: 730 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const day = new Date().toISOString().slice(0, 10)
  const list_id = (await planner.state()).lists[0].id
  const titles = [
    'Dishes',
    'Breakfast',
    'Treadmill',
    'Empty litter boxes',
    'Pick up cigarette butts',
    'Replace cat water',
  ]
  for (const title of titles) {
    const id = randomUUID()
    await planner.op('create_task', { id, list_id, title })
    await planner.op('add_to_day_list', { task_id: id, day })
  }
  await planner.op('create_event', { title: 'Grocery pickup', day, list_id, start: '15:00', minutes: 30 })
  await button('Appearance').click()
  await button('Paper').click()
  await expect(button('Paper')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
  await page.mouse.move(1, 1)
  const rows = page.locator('.agendaTask')
  await expect(rows.locator('.listTitle')).toHaveText(titles)
  await expect(rows.locator('.sourceLink')).toHaveCount(6)
  await expect(page.locator('.dayLayout')).toHaveCSS('row-gap', '16px')
  await expect(rows.getByText(/Schedule|Remove from Today/).filter({ visible: true })).toHaveCount(0)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: info.outputPath('compact-day-384.png'), animations: 'disabled' })
  expect(await rows.evaluateAll((els) => Math.max(...els.map((el) => el.clientHeight)))).toBeLessThan(60)
  await expect(rows.last()).toBeInViewport({ ratio: 1 })
  await button('Show Grocery pickup on calendar').scrollIntoViewIfNeeded()
  await expect(page.locator('.agendaTitle')).toBeInViewport({ ratio: 1 })
  await expect(button('Show Grocery pickup on calendar')).toBeInViewport({ ratio: 1 })
  await button('Show Grocery pickup on calendar').click({ trial: true })
  await expect(button('Add task to Today')).toHaveClass(/fab/)
  await button('Add task to Today').click()
  await expect(page.getByRole('dialog', { name: 'New item' })).toBeVisible()
  await page.keyboard.press('Escape')
  const actions = rows.locator('.rowTools button')
  await expect(actions).toHaveCount(12)
  expect(
    await actions.evaluateAll((els) => els.every((el) => el.clientWidth >= 36 && el.clientHeight >= 40)),
  ).toBe(true)
  await scheduleTask(page, 'Dishes')
  await expect(page.getByRole('dialog', { name: 'Schedule a work session' })).toContainText('Dishes')
  await page.keyboard.press('Escape')
  await button('Remove from Today · Dishes').click()
  await expect(rows).toHaveCount(5)
  expect((await planner.state()).items.find((i) => i.title === 'Dishes')).toMatchObject({
    done: false,
    list: list_id,
    plans: [],
  })
  await button('Undo last change').click()
  await expect(rows).toHaveCount(6)
  await page.setViewportSize({ width: 320, height: 640 })
  await button('Complete Breakfast').click()
  await expect(rows).toHaveCount(5)
  await button('All').click()
  await expect(rows.last().locator('.listTitle')).toHaveText('Breakfast')
  await expect(button('Schedule · Breakfast')).toHaveCount(0)
  await expect(button('Remove from Today · Breakfast')).toBeVisible()
  await expect(button('Reopen Breakfast')).toBeVisible()
  expect(await page.locator('.catalog').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.screenshot({ path: info.outputPath('compact-day-320.png'), animations: 'disabled' })
  await button('Show Dishes in Inbox').click()
  await expect(page.locator('.entries .listTitle').first()).toHaveText('Dishes')
})

test('compact task rows use one Today chip and keep Schedule and the home list accessible', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 384, height: 790 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const day = new Date().toISOString().slice(0, 10)
  const list_id = (await planner.state()).lists[0].id
  await (await sidebarButton(page, 'Inbox')).click()
  const daily = randomUUID()
  await planner.op('create_tag', { name: 'daily', id: daily })
  for (const title of ['Dishes', 'Breakfast', 'Treadmill', 'Empty litter boxes', 'Walk the dog', 'Read']) {
    const id = randomUUID()
    const tags = ['Breakfast', 'Treadmill'].includes(title) ? [daily] : []
    await planner.op('create_task', { id, list_id, title, tags })
    await planner.op('add_to_day_list', { task_id: id, day })
  }
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Appearance').click()
  await button('Paper').click()
  await expect(button('Paper')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await button('Appearance').blur()
  await page.mouse.move(1, 1)
  const rows = page.locator('.entries .listTask')
  await expect(rows).toHaveCount(6)
  await expect(rows.last()).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => document.fonts.ready)
  expect(await rows.evaluateAll((els) => Math.max(...els.map((el) => el.clientHeight)))).toBeLessThan(60)
  await expect(rows.locator('.sourceLink')).toHaveCount(0)
  await expect(rows.getByRole('button', { name: /^Remove from Today/ })).toHaveCount(6)
  await expect(rows.getByRole('button', { name: 'Add to Today' })).toHaveCount(0)
  await expect(rows.getByRole('button', { name: /^Schedule · / })).toHaveCount(0)
  await expect(rows.getByRole('button', { name: /^Actions for / })).toHaveCount(6)
  await expect(rows.getByText(/Schedule|Remove from Today/).filter({ visible: true })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('compact-384.png') })
  await button('Remove from Today · Breakfast').click()
  await expect(button('Add to Today · Breakfast')).toBeVisible()
  await expect(button('Add to Today · Breakfast').getByText('Add to Today')).toBeHidden()
  expect(await rows.nth(1).ariaSnapshot()).toContain('Unscheduled')
  await expect(button('Breakfast')).toBeVisible()
  await button('Add to Today · Breakfast').click()
  await expect(button('Remove from Today · Breakfast')).toBeVisible()
  await scheduleTask(page, 'Dishes')
  await expect(page.getByRole('dialog', { name: 'Schedule a work session' })).toContainText('Dishes')
  await page.keyboard.press('Escape')
  const id = randomUUID()
  await planner.op('create_task', {
    id,
    list_id,
    title: 'Write up notes from the meeting',
    tags: [daily],
    due: day,
  })
  await planner.op('schedule_session', { task_id: id, day, start: '10:20', minutes: 20 })
  await page.setViewportSize({ width: 320, height: 640 })
  const breakfast = (await planner.state()).items.find((i) => i.title === 'Breakfast')!
  const tomorrow = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
  await planner.op('add_to_day_list', { task_id: breakfast.id, day: tomorrow })
  const chips = rows.nth(1).locator('.dayBadge')
  await expect(chips).toHaveCount(2)
  const tops = await chips.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top))
  expect(tops[0]).toBe(tops[1])
  await expect(rows.last().locator('.timedBadge')).toBeVisible()
  await expect(rows.last().locator('.dueText')).toBeVisible()
  await rows.last().scrollIntoViewIfNeeded()
  expect(await page.locator('.catalog').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.screenshot({ path: info.outputPath('compact-320.png') })
  await expect(button('Browse')).toHaveCount(0)
  await button('Toggle sidebar').click()
  await button('All tasks').click()
  await expect(button('Show Breakfast in Inbox')).toBeVisible()
})

test('lists, week view, Day and phone schedules fit and keep their source tasks', async ({
  page,
  planner,
}, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.clock.setFixedTime(new Date('2027-01-13T10:22:00Z'))
  const origin = planner.origin
  const lists: Record<string, string> = {}
  for (const name of ['Atlas', 'Studio', 'Personal', 'Reading']) {
    const id = randomUUID()
    lists[name] = id
    await planner.op('create_list', { name, id })
  }
  await planner.op('create_view', { name: 'Work', lists: [lists.Atlas, lists.Studio] })
  const design = randomUUID()
  await planner.op('create_tag', { id: design, name: 'design' })
  const dates = (d: number) => '2027-01-' + (13 + d)
  async function task(list: string, title: string, day?: number, start?: string, minutes = 60) {
    const id = randomUUID()
    await planner.op('create_task', {
      id,
      title,
      list_id: lists[list],
      ...(title === 'Launch brief'
        ? { tags: [design], notes: '## Launch\nShare the proposed **timeline** with the team.', due: dates(2) }
        : {}),
    })
    if (day != null) {
      if (start) await planner.op('schedule_session', { task_id: id, day: dates(day), start, minutes })
      else await planner.op('add_to_day_list', { task_id: id, day: dates(day) })
    }
    return id
  }
  const brief = await task('Atlas', 'Launch brief', 0, '11:30', 75)
  await planner.op('schedule_session', { task_id: brief, day: dates(1), start: '14:00', minutes: 90 })
  await task('Atlas', 'Send mockups', 0)
  await task('Atlas', 'Check release notes', 1)
  await task('Atlas', 'Write onboarding guide')
  await task('Studio', 'Approve estimates', 0)
  await task('Studio', 'Prepare demo', 1, '09:30', 90)
  await task('Studio', 'Review contracts', 2, '10:00', 90)
  await task('Personal', 'Book train tickets', 0)
  await task('Personal', 'Collect prints', 0, '15:00')
  await task('Reading', 'Order the next book')
  for (const [title, delta, at] of [
    ['Planning', -2, '09:30'],
    ['Team sync', -1, '13:30'],
    ['Weekly design review', 0, '10:00'],
    ['Project check-in', 1, '11:30'],
    ['Demo', 2, '14:00'],
  ] as const) {
    await planner.op('create_event', { title, day: dates(delta), start: at, minutes: 60, list_id: lists.Atlas })
  }
  await page.goto(origin)
  await page.getByRole('button', { name: 'All tasks', exact: true }).click()
  await expect(page.locator('.entries .listTitle')).toHaveCount(10)
  async function check(name: string) {
    await page.evaluate(async () => {
      await document.fonts.ready
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    })
    const size = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      innerWidth,
      document.documentElement.scrollHeight,
      innerHeight,
    ])
    expect(size[0]).toBeLessThanOrEqual(size[1])
    expect(size[2]).toBeLessThanOrEqual(size[3] + 1)
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
  }
  const nav = page.getByRole('navigation', { name: 'Main' })
  await check('lists')
  await nav.getByRole('button', { name: 'Calendar' }).click()
  await expect(page.locator('.schedule')).toBeVisible()
  await expect(page.locator('.blockItem').filter({ hasText: 'Launch brief' })).toHaveCount(2)
  await check('week')
  for (const [width, height] of [
    [768, 1024],
    [390, 844],
    [320, 640],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.blockItem').filter({ hasText: 'Launch brief' }).first()).toBeVisible()
    await check('calendar-' + width)
  }
  await nav.getByRole('button', { name: 'Day' }).click()
  await expect(page.locator('.agendaTask')).toHaveCount(3)
  await expect(page.locator('.dayLayout .groupTitle .icon')).toHaveCount(0)
  await expect(page.locator('button.fab')).toBeVisible()
  const scroll = page.locator('.catalog')
  const content = (await scroll.boundingBox())!
  const add = (await page.locator('button.fab').boundingBox())!
  expect(content.y + content.height).toBeCloseTo((await nav.boundingBox())!.y, 0)
  await check('today-320')
  const lastAction = page.getByRole('button', { name: 'Show Collect prints on calendar' })
  await page.locator('.catalog').evaluate((el) => el.scrollTo(0, el.scrollHeight))
  await expect(lastAction).toBeInViewport({ ratio: 1 })
  const action = (await lastAction.boundingBox())!
  expect(action.y + action.height).toBeLessThanOrEqual(add.y)
  await lastAction.click({ trial: true })
  await page.locator('.catalog').evaluate((el) => el.scrollTo(0, 0))
  await page.setViewportSize({ width: 390, height: 844 })
  await check('day-390')
  const jump = (await page.getByRole('button', { name: 'Jump to today' }).boundingBox())!
  await expect(page.locator('.dayPage .catalogHead select')).toHaveCount(0)
  const date = (await page.getByRole('button', { name: /^Choose date/ }).boundingBox())!
  expect(Math.abs(date.y - jump.y)).toBeLessThan(2)
  expect(jump.height).toBeGreaterThanOrEqual(40)
  for (const width of [320, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const status = await page.getByRole('group', { name: 'Task status' }).boundingBox()
    const filter = await page.getByRole('searchbox', { name: 'Filter tasks' }).boundingBox()
    expect(status!.x + status!.width).toBeLessThan(filter!.x)
    expect(filter!.width).toBeGreaterThanOrEqual(80)
    expect(await scroll.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  }
  await expect(page.locator('button.fab')).toHaveCount(0)
  const dayHeader = page.locator('.groupTitle').filter({ hasText: 'Day list' })
  await expect(dayHeader).toBeVisible()
  await expect(dayHeader.getByRole('button')).toHaveCount(0)
  await expect(page.locator('.topbar').getByRole('button', { name: 'New task' })).toBeVisible()
  await check('today')
  await nav.getByRole('button', { name: 'Lists' }).click()
  await expect(page.locator('.entries .listTitle')).toHaveCount(10)
  expect(errors).toEqual([])
})

test('phone save errors leave Retry, the add button, navigation and editor actions reachable', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 390, height: 780 })
  await planner.op('create_task', { list_id: (await planner.state()).lists[0].id, title: 'Book train tickets' })
  await expect(page.locator('.listTitle')).toHaveText('Book train tickets')
  const error = {
    code: 'unavailable',
    message: 'Could not read or save the planner. Check free space and keep this copy.',
    retryable: true,
  }
  await page.route('**/api/batch', (route) => route.fulfill({ status: 503, json: { error } }))
  const input = page.getByRole('textbox', { name: 'New task', exact: true })
  await input.fill('Pick up dry cleaning')
  await input.press('Enter')
  const notice = page.locator('.plannerFault')
  const retry = notice.getByRole('button', { name: 'Retry' })
  const dismiss = notice.getByRole('button', { name: 'Dismiss error' })
  const nav = page.getByRole('navigation', { name: 'Main' })
  const add = page.locator('button.fab')
  const sizes = [
    { width: 390, height: 780 },
    { width: 320, height: 568 },
    { width: 360, height: 330 },
    { width: 640, height: 320 },
  ]
  async function checkNotice() {
    await expect(notice).toContainText(error.message)
    await expect(notice).toBeInViewport({ ratio: 1 })
    expect(await notice.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    expect(
      await retry.evaluate((el) => {
        const range = document.createRange()
        range.selectNodeContents(el)
        return range.getClientRects().length
      }),
    ).toBe(1)
    await retry.click({ trial: true })
    await dismiss.click({ trial: true })
    return (await notice.boundingBox())!
  }
  for (const size of sizes) {
    await page.setViewportSize(size)
    const box = await checkNotice()
    const fab = (await add.boundingBox())!
    expect(fab.y + fab.height).toBeLessThanOrEqual(box.y)
    expect(box.y + box.height).toBeLessThanOrEqual((await nav.boundingBox())!.y)
    await add.click({ trial: true })
    await page
      .getByRole('main')
      .getByRole('button', { name: 'Add', exact: true })
      .click({ trial: true, timeout: 2000 })
    await nav.getByRole('button', { name: 'Day' }).click({ trial: true })
    await page.mouse.move(0, 0)
    await page.screenshot({ path: info.outputPath('error-' + size.width + '.png') })
  }
  await dismiss.click()
  await expect(input).toHaveValue('Pick up dry cleaning')
  await input.clear()
  await add.click()
  const editor = page.getByRole('dialog', { name: 'New item' })
  const save = editor.getByRole('button', { name: 'Add', exact: true })
  await editor.getByRole('textbox', { name: 'Title', exact: true }).fill('Check the tickets')
  await save.click()
  for (const size of sizes) {
    await page.setViewportSize(size)
    await expect(editor.locator('.plannerFault')).toBeVisible()
    const box = await checkNotice()
    const action = (await save.boundingBox())!
    expect(action.y + action.height).toBeLessThanOrEqual(box.y)
    await save.click({ trial: true })
    await page.screenshot({ path: info.outputPath('editor-' + size.width + '.png') })
  }
  await dismiss.click()
  await expect(notice).toHaveCount(0)
  await expect(editor.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Check the tickets')
})
