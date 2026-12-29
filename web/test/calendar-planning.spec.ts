import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'
import { expect, test, type Planner } from './fixture'
import { iso, monday, name } from '../src/calendar'

const today = () => Math.floor(Date.now() / 86400000)
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const go = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name }).click()
const row = (page: Page, title: string) => page.locator('.planningRow').filter({ hasText: title })
const toggle = (page: Page, day: number) => button(page, '1 task to plan for ' + name(day))

async function task(planner: Planner, title: string, options: { day?: number; due?: number; daily?: boolean }) {
  const id = randomUUID()
  const list_id = (await planner.state()).lists[0].id
  const { day, due, daily } = options
  await planner.op('create_task', { id, title, list_id, due: due == null ? undefined : iso(due) })
  if (day != null)
    await planner.op('add_to_day_list', { task_id: id, day: iso(day), repeat: daily ? 'daily' : undefined })
  return id
}

async function point(target: Locator, fraction = 0.5) {
  const r = (await target.boundingBox())!
  return { x: r.x + r.width / 2, y: r.y + r.height * fraction }
}

test('Week and 5 days offer one dated panel, with keyboard access and no stale counts', async ({
  page,
  planner,
}) => {
  const day = monday(today()) + 7
  const id = await task(planner, 'Renew permit', { due: day })
  await task(planner, 'Submit claim', { due: day + 1 })
  await task(planner, 'Already planned', { day, due: day })
  await go(page, 'Calendar')
  await button(page, 'Week').click()
  await button(page, 'Next').click()
  const panel = page.locator('.weekPlanning')
  const first = toggle(page, day)
  const second = toggle(page, day + 1)
  await expect(page.locator('.weekPlanToggle')).toHaveCount(2)
  await expect(first).toHaveAttribute('aria-expanded', 'false')
  await first.press('Enter')
  await expect(panel).toBeFocused()
  await expect(panel.locator('.listTitle')).toHaveText(['Renew permit'])
  await page.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)
  await expect(first).toBeFocused()
  await first.click()
  await second.click()
  await expect(panel).toHaveCount(1)
  await expect(panel.locator('.listTitle')).toHaveText(['Submit claim'])
  await expect(first).toHaveAttribute('aria-expanded', 'false')
  await button(page, 'Previous').click()
  await expect(panel).toHaveCount(0)
  await button(page, 'Next').click()
  await button(page, '5 days').click()
  await expect(panel).toHaveCount(0)
  await first.click()
  await expect(row(page, 'Renew permit')).toBeVisible()
  await planner.op('schedule_session', { task_id: id, day: iso(day), start: '10:00' })
  await expect(first).toHaveCount(0)
  await expect(panel).toHaveCount(0)
  await expect(second).toBeVisible()
  await button(page, 'Open ' + name(day)).click()
  await expect(page.locator('.oneDay .blockItem')).toContainText('Renew permit')
})

test('Week inserts a deadline between two Day entries without changing the deadline', async ({
  page,
  planner,
}) => {
  const day = today()
  const id = await task(planner, 'Renew permit', { due: day })
  await task(planner, 'First', { day })
  await task(planner, 'Last', { day })
  await go(page, 'Calendar')
  await button(page, 'Week').click()
  await toggle(page, day).click()
  const first = page.locator('.dayTasks.today .task').first()
  const titles = page.locator('.dayTasks.today .taskName .clip')
  await expect(titles).toHaveText(['First', 'Last'])
  await row(page, 'Renew permit').locator('.planningGrip').hover()
  await page.mouse.down()
  const { x, y } = await point(first, 0.8)
  await page.mouse.move(x, y)
  await expect(first).toHaveAttribute('data-insert', 'after')
  await page.mouse.up()
  await expect(titles).toHaveText(['First', 'Renew permit', 'Last'])
  await expect(page.locator('.weekPlanning,.weekPlanToggle,[data-insert]')).toHaveCount(0)
  expect((await planner.state()).items.find((i) => i.id === id)).toMatchObject({
    due: iso(day),
    plans: [{ day: iso(day), start: null }],
  })
  await button(page, 'Undo last change').click()
  await expect(titles).toHaveText(['First', 'Last'])
  await expect(toggle(page, day)).toHaveAttribute('aria-expanded', 'false')
})

test('Week offers the panel date for Schedule by keyboard and through Reschedule', async ({ page, planner }) => {
  // A different day from both today and the date selected by Next week.
  const first = monday(today())
  const day = first + (today() === first ? 8 : 7)
  const id = await task(planner, 'Renew permit', { due: day })
  await go(page, 'Calendar')
  await button(page, 'Week').click()
  await button(page, 'Next').click()
  await toggle(page, day).click()
  const taskRow = row(page, 'Renew permit')
  const editor = page.getByRole('dialog', { name: 'Schedule a work session' })
  await taskRow.locator('.listTitle').press('s')
  await expect(editor.getByLabel('Date', { exact: true })).toHaveValue(iso(day))
  await editor.getByRole('button', { name: 'Cancel' }).click()
  await taskRow.getByRole('button', { name: 'Actions for Renew permit' }).click()
  await page.getByRole('menuitem', { name: 'Reschedule…' }).click()
  await page.getByRole('dialog', { name: 'Reschedule' }).getByRole('button', { name: 'Schedule…' }).click()
  await expect(editor.getByLabel('Date', { exact: true })).toHaveValue(iso(day))
  await editor.getByRole('button', { name: 'Add to Calendar' }).click()
  await expect(page.locator('.weekPlanning')).toHaveCount(0)
  await expect(page.locator('.dayHead.selected')).toHaveAttribute('data-day', String(today() + 7))
  expect((await planner.state()).items.find((i) => i.id === id)).toMatchObject({
    due: iso(day),
    plans: [{ day: iso(day), start: expect.any(Number) }],
  })
})

test('short landscape keeps the expanded week date and both drop targets in sight', async ({ page, planner }) => {
  await page.setViewportSize({ width: 480, height: 320 })
  // Pick a distant column that opening a narrower grid could scroll away from.
  const start = monday(today())
  const day = start + 7 + (today() - start < 3 ? 6 : 0)
  const id = await task(planner, 'Renew permit', { due: day })
  await go(page, 'Calendar')
  await button(page, 'Week').click()
  await button(page, 'Next week').click()
  await toggle(page, day).click()
  const grip = row(page, 'Renew permit').locator('.planningGrip')
  const list = page.locator(`.dayTasks[data-day="${day}"]`)
  await expect(grip).toBeInViewport({ ratio: 0.99 })
  await expect(toggle(page, day)).toBeInViewport({ ratio: 0.99 })
  await expect(list).toBeInViewport({ ratio: 0.99 })
  await expect(page.locator(`.column[data-day="${day}"]`)).toBeInViewport()
  await grip.dragTo(list)
  await expect(list.locator('.taskName')).toContainText('Renew permit')
  await expect(page.locator('.dayHead.selected')).toHaveAttribute('data-day', String(today() + 7))
  expect((await planner.state()).items.find((i) => i.id === id)?.plans).toMatchObject([
    { day: iso(day), start: null },
  ])
})

test('Day shows the insertion line, cancels a drag and scrolls to reach later rows', async ({ page, planner }) => {
  await page.setViewportSize({ width: 390, height: 700 })
  const day = today()
  const id = await task(planner, 'Renew permit', { due: day })
  const titles = Array.from({ length: 12 }, (_, n) => 'Errand ' + (n + 1))
  for (const title of titles) await task(planner, title, { day })
  await go(page, 'Day')
  await button(page, 'Due today (1)').click()
  const grip = row(page, 'Renew permit').locator('.planningGrip')
  const tasks = page.locator('.dayEntries .agendaTask')
  const list = page.locator('.scroll.catalog')
  await expect(tasks).toHaveCount(12)
  await grip.hover()
  await page.mouse.down()
  const start = await point(tasks.first(), 0.25)
  await page.mouse.move(start.x, start.y)
  await expect(tasks.first()).toHaveAttribute('data-insert', 'before')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('[data-insert],.dragGhost,.dragTarget')).toHaveCount(0)
  expect((await planner.state()).items.find((i) => i.id === id)?.plans).toHaveLength(0)
  await grip.hover()
  await page.mouse.down()
  const edge = await point(list, 0.98)
  await page.mouse.move(edge.x, edge.y)
  await expect
    .poll(() => list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight), { timeout: 10000 })
    .toBeLessThan(1)
  await expect(tasks.last()).toBeInViewport({ ratio: 0.99 })
  const end = await point(tasks.last(), 0.25)
  await page.mouse.move(end.x, end.y)
  await expect(tasks.last()).toHaveAttribute('data-insert', 'before')
  await page.mouse.up()
  await expect(tasks.locator('.listTitle')).toHaveText([...titles.slice(0, -1), 'Renew permit', titles.at(-1)!])
})

test('phone Calendar drops a due task on a time without leaving an untimed entry', async ({ page, planner }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const id = await task(planner, 'File receipt', { due: today() })
  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await go(page, 'Calendar')
  await button(page, 'Due today (1)').click()
  await button(page, 'Hide empty hours').click()
  const grip = row(page, 'File receipt').locator('.planningGrip')
  await expect(grip).toBeInViewport()
  const start = await point(grip)
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: start.x + 24, y: start.y + 20 }],
  })
  await expect(button(page, 'All hours open')).toBeVisible()
  const slot = page.locator('.emptySlot[data-minute="600"]')
  await slot.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [await point(slot, 0.25)] })
  await expect(page.locator('.dragGhost')).toContainText('10 AM')
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  const block = page.locator('.blockItem')
  await expect(block).toContainText('File receipt')
  await expect(block).toHaveAccessibleDescription('Due today')
  await expect(page.locator('.planningRow,.dayItems .task')).toHaveCount(0)
  await expect(button(page, 'Show all hours')).toBeVisible()
  expect((await planner.state()).items.find((i) => i.id === id)).toMatchObject({
    due: iso(today()),
    plans: [{ day: iso(today()), start: 600 }],
  })
})

test('Calendar completes just one daily Day entry and keeps tomorrow open', async ({ page, planner }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const id = await task(planner, 'Replace cat water', { day: today() - 1, daily: true })
  await go(page, 'Calendar')
  const taskRow = page.locator('.dayItems .task')
  await expect(taskRow.locator('.lucide-repeat')).toBeVisible()
  await taskRow.getByRole('button', { name: 'Complete Replace cat water' }).click()
  await expect(taskRow).toHaveCount(0)
  await expect(page.locator('.dayItems button')).toContainText('Add a task')
  expect((await planner.state()).items.find((i) => i.id === id)?.done).toBe(false)
  await go(page, 'Day')
  await button(page, 'Done').click()
  await expect(button(page, 'Reopen Replace cat water')).toBeVisible()
  await button(page, 'Open').click()
  await button(page, 'Next day').click()
  await expect(button(page, 'Complete Replace cat water')).toBeVisible()
})
