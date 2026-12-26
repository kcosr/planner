import type { Locator, Page } from '@playwright/test'
import { test, expect, type Planner, chooseScheduleList, sidebarButton } from './fixture'

async function seed(planner: Planner, titles: string[]) {
  const list_id = (await planner.state()).lists[0].id
  for (const title of titles) await planner.op('create_task', { title, list_id })
}

async function center(el: Locator) {
  const box = (await el.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function finger(page: Page) {
  const client = await page.context().newCDPSession(page)
  return (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', point?: { x: number; y: number }) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] })
}

test('mouse drag still reorders tasks and moves them to a sidebar list', async ({ page, planner }) => {
  await planner.op('create_list', { name: 'Work' })
  await (await sidebarButton(page, 'Inbox')).click()
  await seed(planner, ['Draft', 'Review'])
  const titles = page.locator('.entries .listTitle')
  const grip = page.locator('.entries .reorder').first()
  await expect(titles).toHaveText(['Draft', 'Review'])
  await page.getByRole('button', { name: 'Actions for Draft' }).click()
  await expect(page.getByRole('menuitem', { name: 'Move to list' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /^Move (up|down)$/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await grip.dragTo(titles.last())
  await expect(titles).toHaveText(['Review', 'Draft'])
  const grips = page.locator('.entries .reorder')
  await grips.last().hover()
  await page.mouse.down()
  // Chromium needs a second mouse move over the target to deliver dragover.
  await titles.first().hover()
  await titles.first().hover()
  await expect(page.locator('[data-insert="before"] .listTitle')).toHaveText('Review')
  await page.mouse.up()
  await expect(titles).toHaveText(['Draft', 'Review'])
  await expect(page.locator('[data-native-drag], [data-insert]')).toHaveCount(0)
  await grips.last().dragTo(page.getByRole('button', { name: 'Work', exact: true }))
  await expect(page.locator('.toast')).toHaveText('Moved to Work · Outside Inbox')
  await expect(page.locator('.activeList')).toHaveText('Inbox')
  await expect(titles).toHaveText(['Draft'])
  await (await sidebarButton(page, 'Work')).click()
  await expect(titles).toHaveText(['Review'])
})

test('Day uses the grip and keyboard to reorder visible peers on the selected date', async ({
  page,
  planner,
}, info) => {
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const names = ['First', 'Hidden', 'Second', 'Third', 'Completed']
  await seed(planner, names)
  const { items } = await planner.state()
  for (const title of names) {
    const task_id = items.find((i) => i.title === title)!.id
    await planner.op('add_to_day_list', { task_id, day })
    if (title === 'Hidden') await planner.op('schedule_session', { task_id, day, start: '10:00', minutes: 45 })
  }
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
  await page.getByRole('button', { name: 'Next day', exact: true }).click()
  const titles = page.locator('.agendaTask .listTitle')
  const grips = page.locator('.agendaTask .reorder')
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await page.getByRole('button', { name: 'Complete Completed', exact: true }).click()
  await expect(titles).toHaveText(['First', 'Second', 'Third', 'Completed'])
  await expect(grips).toHaveCount(3)
  await grips.first().dragTo(titles.last())
  await grips.first().dragTo(page.locator('.agendaTitle'))
  await expect(titles).toHaveText(['First', 'Second', 'Third', 'Completed'])
  await grips.first().dragTo(titles.nth(1))
  await expect(titles).toHaveText(['Second', 'First', 'Third', 'Completed'])
  await titles.nth(1).press('Alt+ArrowDown')
  await expect(titles).toHaveText(['Second', 'Third', 'First', 'Completed'])
  await page.getByRole('button', { name: 'Actions for First' }).click()
  await expect(page.getByRole('menuitem', { name: 'Move to list' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /^Move (up|down)$/ })).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('day-menu.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await titles.nth(2).press('Alt+ArrowUp')
  await expect(titles).toHaveText(['Second', 'First', 'Third', 'Completed'])
  await page.getByRole('button', { name: 'Unschedule', exact: true }).click()
  await expect(titles).toHaveText(['Hidden', 'Second', 'First', 'Third', 'Completed'])
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Lists' }).click()
  await expect(page.locator('.entries .listTitle')).toHaveText(names.slice(0, -1))
})

test.describe('Touch task order', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('Day grip shares the date order with Calendar, cancels safely and keeps other dates intact', async ({
    page,
    planner,
  }, info) => {
    const names = ['Dishes', 'Breakfast', 'Treadmill', 'Read']
    const today = new Date().toISOString().slice(0, 10)
    const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10)
    await seed(planner, names)
    const { items } = await planner.state()
    for (const title of names) {
      const task_id = items.find((i) => i.title === title)!.id
      if (title === 'Read') await planner.op('add_to_day_list', { task_id, day: today, repeat: 'daily' })
      else for (const day of [today, tomorrow]) await planner.op('add_to_day_list', { task_id, day })
    }
    const nav = (name: string) =>
      page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).tap()
    await nav('Day')
    const titles = page.locator('.agendaTask .listTitle')
    const grips = page.locator('.agendaTask .reorder')
    const touch = await finger(page)
    await expect(titles).toHaveText(names)
    await page.getByRole('button', { name: 'Next day', exact: true }).tap()
    await chooseScheduleList(page, 'Inbox')
    await expect(page.locator('.agendaSummary .source')).toHaveCount(0)
    for (const end of ['touchCancel', 'touchEnd'] as const) {
      await touch('touchStart', await center(grips.last()))
      await touch('touchMove', await center(titles.first()))
      await expect(page.locator('[data-insert=before] .listTitle')).toHaveText('Dishes')
      if (end === 'touchEnd') await page.screenshot({ path: info.outputPath('day-drag.png') })
      await touch(end)
      await expect(page.locator('.dragGhost,[data-insert],.dragging,dialog')).toHaveCount(0)
      await expect(titles).toHaveText(end === 'touchCancel' ? names : ['Read', ...names.slice(0, 3)])
      await expect(page.locator('.agendaTask .routineMark')).toHaveText('Daily')
    }
    await nav('Calendar')
    await expect(page.locator('.dayItems .taskName .clip')).toHaveText(['Read', ...names.slice(0, 3)])
    await nav('Day')
    await page.getByRole('button', { name: 'Jump to today' }).tap()
    await expect(titles).toHaveText(names)
    await page.getByRole('button', { name: 'Next day', exact: true }).tap()
    await page.getByRole('button', { name: 'Undo last change' }).tap()
    await expect(titles).toHaveText(names)
    const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
    await filter.fill('rea')
    await expect(titles).toHaveText(['Breakfast', 'Treadmill', 'Read'])
    await touch('touchStart', await center(grips.last()))
    await touch('touchMove', await center(titles.first()))
    await touch('touchEnd')
    await expect(titles).toHaveText(['Read', 'Breakfast', 'Treadmill'])
    await filter.clear()
    await expect(titles).toHaveText(['Dishes', 'Read', 'Breakfast', 'Treadmill'])
    await expect(page.locator('.agendaTask .routineMark')).toHaveText('Daily')
    await page.getByRole('button', { name: 'Undo last change' }).tap()
    await expect(titles).toHaveText(names)
    await touch('touchStart', await center(grips.first()))
    await touch('touchMove', await center(titles.last()))
    await expect(page.locator('.dragGhost')).toBeVisible()
    await planner.op('schedule_session', { task_id: items[0].id, day: tomorrow, start: '11:00', minutes: 30 })
    await expect(page.locator('.dragGhost,[data-insert],.dragging')).toHaveCount(0)
    await touch('touchEnd')
    await expect(titles).toHaveText(names.filter((title) => title !== items[0].title))
    await nav('Lists')
    await expect(page.locator('.entries .listTitle')).toHaveText(names)
  })

  const sunday = '2027-01-17'
  async function openCalendar(page: Page) {
    await page.clock.setFixedTime(new Date(sunday + 'T12:00:00Z'))
    await page.reload()
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Calendar' }).tap()
  }

  for (const pane of ['Day list', 'Schedule']) {
    test(`Calendar keeps the selected date when swiping the ${pane}`, async ({ page, planner }) => {
      const today = Date.parse(sunday) / 86400000
      const list = pane === 'Day list'
      if (list) {
        const list_id = (await planner.state()).lists[0].id
        for (let n = 1; n <= 12; n++) {
          const { id: task_id } = await planner.op('create_task', { list_id, title: 'Task ' + n })
          await planner.op('add_to_day_list', { task_id, day: sunday })
        }
      }
      await openCalendar(page)
      const selected = page.locator('.weekStrip .selected')
      await expect(selected).toHaveAttribute('data-day', String(today))
      const viewport = page.locator(list ? '.dayItems' : '.timeViewport')
      if (list) await expect(viewport.locator('.task')).toHaveCount(12)
      const touch = await finger(page)
      const { x, y } = await center(viewport)
      // Start away from the grip. Neither a sideways swipe nor a slight
      // diagonal should change the date or open the task or time slot.
      const offset = list ? 70 : -70
      await touch('touchStart', { x: x + offset, y })
      await touch('touchMove', { x: x - offset, y: list ? y : y - 20 })
      await touch('touchEnd')
      await expect(selected).toHaveAttribute('data-day', String(today))
      await expect(page.getByRole('dialog')).toHaveCount(0)

      const scroll = () => viewport.evaluate((el) => el.scrollTop)
      const before = await scroll()
      await touch('touchStart', { x, y: y + 50 })
      await touch('touchMove', { x: x + 25, y: y - 50 })
      await touch('touchEnd')
      await expect.poll(scroll).toBeGreaterThan(before)
      await expect(selected).toHaveAttribute('data-day', String(today))
    })
  }

  test('Calendar Week still scrolls sideways across columns', async ({ page, planner: _planner }) => {
    await openCalendar(page)
    await page.getByRole('group', { name: 'Calendar range' }).getByRole('button', { name: 'Week' }).tap()
    const viewport = page.locator('.manyDays .timeViewport')
    await viewport.evaluate((el) => (el.scrollLeft = 0))
    const touch = await finger(page)
    const { x, y } = await center(viewport)
    await touch('touchStart', { x: x + 80, y })
    await touch('touchMove', { x: x - 80, y })
    await touch('touchEnd')
    await expect.poll(() => viewport.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  })

  test('Calendar drag orders a single date, leaving tomorrow and the home list alone', async ({
    page,
    planner,
  }, info) => {
    const names = ['Dishes', 'Breakfast', 'Replace cat water']
    const monday = '2027-01-18'
    await seed(planner, names)
    const { items } = await planner.state()
    for (const title of names) {
      const task_id = items.find((item) => item.title === title)!.id
      for (const day of [sunday, monday]) await planner.op('add_to_day_list', { task_id, day })
    }
    const nav = (name: string) =>
      page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).tap()
    await openCalendar(page)
    const titles = page.locator('.dayItems .taskName .clip')
    const grips = page.locator('.dayItems .handleGrip')
    await expect(titles).toHaveText(names)
    await expect(grips.last()).toBeInViewport({ ratio: 1 })
    const display = page.getByRole('group', { name: 'Calendar display' })
    await display.getByRole('button', { name: 'Day list' }).tap()
    await expect(page.locator('.timeViewport')).toBeHidden()
    await page.screenshot({ path: info.outputPath('calendar-grips.png'), animations: 'disabled' })
    const touch = await finger(page)
    await touch('touchStart', await center(grips.last()))
    await touch('touchMove', await center(titles.first()))
    await expect(page.locator('.dragGhost')).toContainText('Day list')
    await expect(page.locator('.dayItems .dragging .clip')).toHaveText(names[2])
    await touch('touchEnd')
    const reordered = [names[2], names[0], names[1]]
    await expect(titles).toHaveText(reordered)
    await display.getByRole('button', { name: 'Both' }).tap()
    await expect(page.locator('.timeViewport')).toBeVisible()
    await expect(titles).toHaveText(reordered)
    await page.getByRole('button', { name: 'Next week', exact: true }).tap()
    await page.locator(`.weekStrip [data-day="${Date.parse(monday) / 86400000}"]`).tap()
    await expect(titles).toHaveText(names)
    await page.getByRole('button', { name: 'Jump to today' }).tap()
    await expect(titles).toHaveText(reordered)
    await nav('Day')
    await expect(page.locator('.agendaTask .listTitle')).toHaveText(reordered)
    await nav('Lists')
    await expect(page.locator('.entries .listTitle')).toHaveText(names)
    const check = page.getByRole('button', { name: 'Complete Dishes', exact: true })
    await check.tap()
    await expect(page.locator('.entries .listTitle')).toHaveText(names.slice(1))
    await page.getByRole('button', { name: 'Done', exact: true }).tap()
    await expect(page.locator('.entries .listTitle')).toHaveText(['Dishes'])
    await page.getByRole('button', { name: 'Reopen Dishes', exact: true }).tap()
    await page.getByRole('button', { name: 'Open', exact: true }).tap()
    await expect(page.locator('.entries .listTitle')).toHaveText(names)
    expect((await planner.state()).items.find((item) => item.title === 'Dishes')!.plans).toHaveLength(2)
  })

  test('a live update during a drag cancels the drop', async ({ page, planner }) => {
    await (await sidebarButton(page, 'Inbox')).tap()
    await seed(planner, ['First', 'Second'])
    const grips = page.locator('.entries .reorder')
    await expect(grips).toHaveCount(2)
    const touch = await finger(page)
    await touch('touchStart', await center(grips.first()))
    await touch('touchMove', await center(grips.last()))
    await expect(page.locator('.dragGhost')).toBeVisible()
    await seed(planner, ['Third'])
    await expect(grips).toHaveCount(3)
    await expect(page.locator('.dragGhost, [data-insert], .dragging')).toHaveCount(0)
    await touch('touchEnd')
    await expect(page.locator('.entries .listTitle')).toHaveText(['First', 'Second', 'Third'])
    await expect(page.getByRole('button', { name: 'Undo last change' })).toHaveCount(0)
  })

  test('filtered drops use visible neighbors and leave hidden tasks in order', async ({ page, planner }) => {
    const names = ['Keep 1', 'Hidden 1', 'Keep 2', 'Hidden 2', 'Keep 3']
    await (await sidebarButton(page, 'Inbox')).tap()
    await seed(planner, names)
    const titles = page.locator('.entries .listTitle')
    await expect(titles).toHaveText(names)
    const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
    await filter.fill('Keep')
    const grips = page.locator('.entries .reorder')
    await expect(grips).toHaveCount(3)
    await filter.blur()
    const touch = await finger(page)
    await touch('touchStart', await center(grips.first()))
    await touch('touchMove', await center(grips.nth(1)))
    await expect(page.locator('[data-insert="after"] .listTitle')).toHaveText('Keep 2')
    await touch('touchEnd')
    await expect(titles).toHaveText(['Keep 2', 'Keep 1', 'Keep 3'])
    await filter.clear()
    await expect(titles).toHaveText(['Hidden 1', 'Keep 2', 'Keep 1', 'Hidden 2', 'Keep 3'])
    await page.getByRole('button', { name: 'Undo last change' }).tap()
    await expect(titles).toHaveText(names)
  })

  test('drag either way, cancel and undo without changing the task or its plans', async ({
    page,
    planner,
  }, info) => {
    const names = ['Draft brief', 'Call Sam', 'Send notes']
    await (await sidebarButton(page, 'Inbox')).tap()
    await seed(planner, names)
    const titles = page.locator('.entries .listTitle')
    const grips = page.locator('.entries .reorder')
    await expect(titles).toHaveText(names)
    await page.getByRole('button', { name: 'Add to Today · Draft brief' }).tap()
    await expect(page.getByRole('button', { name: 'Remove from Today · Draft brief' })).toBeVisible()
    const first = (await planner.state()).items.find((i) => i.title === names[0])!
    const touch = await finger(page)
    await touch('touchStart', await center(grips.first()))
    await touch('touchMove', await center(grips.last()))
    await expect(page.locator('[data-insert="after"] .listTitle')).toHaveText(names[2])
    await expect(page.locator('.dragGhost')).toHaveText(names[0])
    await page.screenshot({ path: info.outputPath('drag.png') })
    await touch('touchEnd')
    await expect(titles).toHaveText([names[1], names[2], names[0]])
    await expect(page.locator('.dragGhost, [data-insert], .dragging, dialog')).toHaveCount(0)
    await page.reload()
    await expect(titles).toHaveText([names[1], names[2], names[0]])
    expect((await planner.state()).items.find((i) => i.id === first.id)).toMatchObject({
      plans: first.plans,
      list: first.list,
      done: false,
    })
    for (const end of ['touchCancel', 'touchEnd'] as const) {
      await touch('touchStart', await center(grips.last()))
      await touch('touchMove', await center(grips.first()))
      await expect(page.locator('[data-insert="before"] .listTitle')).toHaveText(names[1])
      await touch(end)
      await expect(page.locator('.dragGhost, [data-insert], .dragging')).toHaveCount(0)
      await expect(titles).toHaveText(end === 'touchCancel' ? [names[1], names[2], names[0]] : names)
    }
    await page.getByRole('button', { name: 'Undo last change' }).tap()
    await expect(titles).toHaveText([names[1], names[2], names[0]])
    await page.getByRole('button', { name: 'Toggle sidebar', exact: true }).tap()
    await page.getByRole('button', { name: 'All tasks', exact: true }).tap()
    await expect(grips.first()).toBeHidden()
  })

  test('a swipe scrolls normally and holding the grip near an edge reaches offscreen rows', async ({
    page,
    planner,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const names = Array.from({ length: 12 }, (_, n) => 'Idea ' + (n + 1))
    await (await sidebarButton(page, 'Inbox')).tap()
    await seed(planner, names)
    const titles = page.locator('.entries .listTitle')
    await expect(titles).toHaveText(names)
    const scroll = page.locator('.scroll.catalog')
    expect(await scroll.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(320)
    await page.screenshot({ path: info.outputPath('list-320.png') })
    const touch = await finger(page)
    const start = await center(titles.nth(1))
    await touch('touchStart', start)
    await touch('touchMove', { x: start.x, y: start.y - 100 })
    await touch('touchEnd')
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    await expect(titles).toHaveText(names)
    await expect(page.locator('.dragGhost')).toHaveCount(0)
    await page.reload()
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    await scroll.evaluate((el) => el.scrollTo(0, 0))
    const grip = page.locator('.entries .reorder').first()
    await expect(grip).toBeInViewport()
    const box = (await scroll.boundingBox())!
    await touch('touchStart', await center(grip))
    await touch('touchMove', { x: 40, y: box.y + box.height - 8 })
    await expect(titles.last()).toBeInViewport({ ratio: 1 })
    await expect(page.locator('[data-insert="after"] .listTitle')).toHaveText(names.at(-1)!)
    await touch('touchEnd')
    await expect(titles).toHaveText([...names.slice(1), names[0]])
    const { items } = await planner.state()
    const day = new Date().toISOString().slice(0, 10)
    for (const title of names) {
      const task_id = items.find((task) => task.title === title)!.id
      await planner.op('add_to_day_list', { task_id, day })
    }
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).tap()
    const dayRows = page.locator('.agendaTask .listTitle')
    await expect(dayRows).toHaveText(names)
    await touch('touchStart', await center(page.locator('.dayEntries .reorder').first()))
    const pane = (await scroll.boundingBox())!
    await touch('touchMove', { x: 40, y: pane.y + pane.height - 8 })
    await expect(dayRows.last()).toBeInViewport({ ratio: 1 })
    await expect(page.locator('[data-insert="after"] .listTitle')).toHaveText(names.at(-1)!)
    await touch('touchEnd')
    await expect(dayRows).toHaveText([...names.slice(1), names[0]])
  })
})
