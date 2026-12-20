import type { Locator, Page } from '@playwright/test'
import { test, expect, type Planner } from './fixture'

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
  await seed(planner, ['Draft', 'Review'])
  const titles = page.locator('.entries .listTitle')
  const grip = page.locator('.entries .reorder').first()
  await expect(titles).toHaveText(['Draft', 'Review'])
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
  await expect(page.getByRole('heading', { name: 'Work', exact: true })).toBeVisible()
  await expect(titles).toHaveText(['Review'])
  await page.getByRole('button', { name: 'Inbox', exact: true }).click()
  await expect(titles).toHaveText(['Draft'])
})

test.describe('Touch task order', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('Calendar drag orders a single date, leaving tomorrow and the home list alone', async ({
    page,
    planner,
  }, info) => {
    const names = ['Dishes', 'Breakfast', 'Replace cat water']
    const day = new Date().toISOString().slice(0, 10)
    const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)
    await seed(planner, names)
    const { items } = await planner.state()
    for (const title of names) {
      const task_id = items.find((item) => item.title === title)!.id
      for (const date of [day, next]) await planner.op('add_to_day_list', { task_id, day: date })
    }
    const nav = (name: string) =>
      page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).tap()
    await nav('Calendar')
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
    const { x, y } = await center(page.locator('.timeViewport'))
    await touch('touchStart', { x: x + 80, y })
    await touch('touchMove', { x: x - 80, y })
    await touch('touchEnd')
    await expect(titles).toHaveText(names)
    await nav('Today')
    await expect(page.locator('.todayItem .listTitle')).toHaveText(reordered)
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
    await page.getByRole('button', { name: 'Browse', exact: true }).tap()
    await page.getByRole('button', { name: 'All tasks', exact: true }).tap()
    await expect(grips.first()).toBeHidden()
  })

  test('a swipe scrolls normally and holding the grip near an edge reaches offscreen rows', async ({
    page,
    planner,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 640 })
    const names = Array.from({ length: 12 }, (_, n) => 'Idea ' + (n + 1))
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
    const grip = page.locator('.entries .reorder').first()
    await expect(grip).toBeInViewport()
    const box = (await scroll.boundingBox())!
    await touch('touchStart', await center(grip))
    await touch('touchMove', { x: 40, y: box.y + box.height - 8 })
    await expect(titles.last()).toBeInViewport({ ratio: 1 })
    await expect(page.locator('[data-insert="after"] .listTitle')).toHaveText(names.at(-1)!)
    await touch('touchEnd')
    await expect(titles).toHaveText([...names.slice(1), names[0]])
  })
})
