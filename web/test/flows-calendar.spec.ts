import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { test, expect, scheduleTask, type Planner } from './fixture'
import { pickerButton, pickOption } from './picker'
import { at, iso, fromISO, monday, nextMonth } from '../src/calendar'

const today = () => Math.floor(Date.now() / 86400000)
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const singleDay = (page: Page) =>
  page.getByRole('group', { name: 'Calendar range' }).getByRole('button', { name: 'Day', exact: true })
const dialog = (page: Page) => page.getByRole('dialog').last()
async function go(page: Page, dest: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: dest }).click()
}
async function create(planner: Planner, title: string, planDay?: number, due?: number) {
  const list_id = (await planner.state()).lists[0].id
  const id = randomUUID()
  await planner.op('create_task', { id, title, list_id, due: due == null ? undefined : iso(due) })
  if (planDay != null) await planner.op('add_to_day_list', { task_id: id, day: iso(planDay) })
  return id
}

test('Calendar fits short lists, caps long lists at half, and remembers the chosen pane per device', async ({
  page,
  planner,
  browser,
}, info) => {
  await page.setViewportSize({ width: 384, height: 730 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const date = today()
  const task_id = await create(planner, 'Dishes', date)
  await planner.op('schedule_session', { task_id, day: iso(date), start: '09:00', minutes: 30 })
  await go(page, 'Calendar')
  const list = page.locator('.listViewport')
  const grid = page.locator('.timeViewport')
  const rows = page.locator('.dayItems')
  const display = page.getByRole('group', { name: 'Calendar display' })
  const pane = (name: string) => display.getByRole('button', { name, exact: true })
  const fraction = () => list.evaluate((el) => el.getBoundingClientRect().height / el.parentElement!.clientHeight)
  await expect(pane('Both')).toHaveAttribute('aria-pressed', 'true')
  await expect(grid.locator('.blockItem')).toContainText('Dishes')
  await expect(rows.locator('.task')).toHaveCount(0)
  expect(await fraction()).toBeLessThan(0.2)
  for (const name of [
    'Breakfast',
    'Treadmill',
    'Empty litter boxes',
    'Take out recycling',
    'Replace cat water',
    'Make lunch',
    'Check mail',
    'Buy groceries',
    'Call dentist',
    'Pay bills',
    'Water plants',
  ]) {
    await create(planner, name, date)
  }
  await expect(rows.locator('.task')).toHaveCount(11)
  expect(await fraction()).toBeCloseTo(0.5, 2)
  const scroll = await grid.evaluate((el) => el.scrollTop)
  await page.screenshot({ path: info.outputPath('both-384.png'), animations: 'disabled' })
  await rows.locator('.task').last().scrollIntoViewIfNeeded()
  expect(await rows.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  expect(await grid.evaluate((el) => el.scrollTop)).toBe(scroll)
  await pane('Day list').click()
  await expect(grid).toBeHidden()
  await expect(rows.locator('.task')).toHaveCount(12)
  await expect(button(page, 'Hide empty hours')).toBeHidden()
  await expect(button(page, 'Week')).toBeVisible()
  expect(await fraction()).toBeCloseTo(1, 2)
  await expect(rows.locator('.task').last()).toBeInViewport()
  await page.screenshot({ path: info.outputPath('list-384.png'), animations: 'disabled' })
  await pane('Both').click()
  await grid.evaluate((el) => (el.scrollTop = 880))
  await pane('Day list').click()
  await pane('Both').click()
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBe(880)
  await pane('Day list').click()
  await expect.poll(async () => (await planner.state()).settings.calendarPane).toBe('Day list')
  await page.reload()
  await go(page, 'Calendar')
  await expect(pane('Day list')).toHaveAttribute('aria-pressed', 'true')
  await expect(grid).toBeHidden()
  const other = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  try {
    await planner.pair(other)
    await go(other, 'Calendar')
    await expect(
      other.getByRole('group', { name: 'Calendar display' }).getByRole('button', { name: 'Both' }),
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(other.locator('.timeViewport')).toBeVisible()
    await expect(other.locator('.dayTasks.today .task')).toHaveCount(11)
    await other.screenshot({ path: info.outputPath('both-desktop.png'), animations: 'disabled' })
  } finally {
    await other.close()
  }
  await go(page, 'Lists')
  await page.locator('.timedBadge button').first().click()
  await expect(pane('Both')).toHaveAttribute('aria-pressed', 'true')
  await expect(grid.locator('.blockItem')).toBeInViewport()
  await go(page, 'Lists')
  await go(page, 'Calendar')
  await expect(pane('Day list')).toHaveAttribute('aria-pressed', 'true')
  await pane('Schedule').click()
  await expect(list).toBeHidden()
  await expect(grid).toBeVisible()
  await expect.poll(async () => (await planner.state()).settings.calendarPane).toBe('Schedule')
  await page.screenshot({ path: info.outputPath('schedule-384.png'), animations: 'disabled' })
  await go(page, 'Lists')
  await page.locator('.dayBadge button').first().click()
  await expect(rows.locator('.task')).toHaveCount(11)
  await expect(pane('Both')).toHaveAttribute('aria-pressed', 'true')
  expect((await planner.state()).settings.calendarPane).toBe('Schedule')
})

test('Week keeps the date headings and the selected day in view with either pane hidden', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await create(planner, 'Dishes', today())
  await go(page, 'Calendar')
  await button(page, 'Day list').click()
  await button(page, 'Week').click()
  const active = page.locator('.dayHead.selected')
  await expect(active).toBeInViewport({ ratio: 0.99 })
  await expect(page.locator('.dayTasks.today .task')).toBeInViewport()
  await expect(page.locator('.timeViewport')).toBeHidden()
  await page.screenshot({ path: info.outputPath('list-week-320.png'), animations: 'disabled' })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await button(page, 'Schedule').click()
  await expect(active).toBeInViewport({ ratio: 0.99 })
  await expect(page.locator('.dayItems')).toHaveCount(0)
  const todayColumn = page.locator('.column.today')
  await expect(todayColumn).toBeInViewport()
  expect((await todayColumn.boundingBox())!.x).toBeCloseTo((await active.boundingBox())!.x, 0)
  await button(page, 'Both').click()
  await expect(page.locator('.dayTasks.today .task')).toBeInViewport()
  await expect(todayColumn).toBeInViewport()
  await expect(active).toBeInViewport({ ratio: 0.99 })
  await page.screenshot({ path: info.outputPath('both-week-320.png'), animations: 'disabled' })
  await active.click()
  await expect(singleDay(page)).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.timeViewport')).toBeVisible()
})

test('landscape keeps the first grip and Add reachable even with overdue and unfinished work', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 568, height: 320 })
  await create(planner, 'Unfinished', today() - 1)
  await create(planner, 'Overdue', undefined, today() - 1)
  for (const title of ['Breakfast', 'Dishes', 'Treadmill']) await create(planner, title, today())
  await go(page, 'Calendar')
  const day = page.locator('.dayTasks.today')
  const grip = day.locator('.handleGrip').first()
  await expect(button(page, 'Overdue (1)')).toBeInViewport()
  await expect(button(page, 'Missed (1)')).toBeInViewport()
  await expect(grip).toBeInViewport({ ratio: 0.99 })
  await button(page, 'Week').click()
  for (const [width, height] of [
    [568, 320],
    [480, 320],
    [844, 390],
  ] as const) {
    await page.setViewportSize({ width, height })
    await expect(grip).toBeInViewport({ ratio: 0.99 })
    await expect(page.locator('.column.today')).toBeInViewport()
    const add = day.locator('.addDaily')
    await expect(add).toBeInViewport({ ratio: 0.99 })
    for (const target of [button(page, 'Week'), grip, add]) {
      expect(
        await target.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
        }),
      ).toBe(true)
    }
    await page.screenshot({ path: info.outputPath('week-landscape-' + width + '.png'), animations: 'disabled' })
    await add.click()
    await expect(dialog(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
  }
})

test('phone grip opens compressed hours for touch drop, carries reminders and leaves Day list control independent', async ({
  page,
  planner,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  const id = await create(planner, 'Brief', today())
  for (let k = 1; k <= 13; k++) await create(planner, 'Idea ' + k, today())
  await go(page, 'Calendar')
  const first = page.locator('.dayItems .task').filter({ hasText: 'Brief' })
  await expect(page.locator('.dayItems .task')).toHaveCount(14)
  expect(await page.locator('.dayItems').evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await first.locator('.taskName').click()
  await dialog(page).getByLabel('Day list reminder').fill('08:45')
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  await button(page, 'Hide empty hours').click()
  await expect(page.locator('.gapReveal').first()).toBeVisible()
  await button(page, 'Schedule').click()
  await expect(page.locator('.dayItems')).toBeHidden()
  await expect(button(page, 'Show all hours')).toHaveAttribute('aria-pressed', 'true')
  await button(page, 'Both').click()
  const handle = first.locator('.handleGrip')
  await handle.scrollIntoViewIfNeeded()
  const r = (await handle.boundingBox())!
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
    client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  await touch('touchStart', x, y)
  await touch('touchMove', x - 30, y + 15)
  await expect(button(page, 'All hours open')).toBeVisible()
  const target = page.locator('.emptySlot[data-minute="600"]')
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const slot = (await target.boundingBox())!
  await touch('touchMove', slot.x + slot.width / 2, slot.y + slot.height / 4)
  await expect(page.locator('.dragGhost')).toContainText('10 AM')
  await touch('touchEnd')
  await expect(page.locator('.blockItem')).toContainText('Brief')
  await expect(first).toHaveCount(0)
  await expect(button(page, 'Show all hours')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.gapReveal').first()).toBeVisible()
  const data = await planner.state()
  const task = data.items.find((i) => i.id === id)!
  expect(task.list).toBe(data.lists[0].id)
  expect(task.plans).toHaveLength(1)
  expect(task.plans[0]).toMatchObject({ day: iso(today()), start: 600, carry: '08:45' })
  await page.setViewportSize({ width: 320, height: 640 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.locator('.blockItem').click()
  await dialog(page).getByLabel('Placement').selectOption('day')
  await expect(dialog(page).getByLabel('Day list reminder')).toHaveValue('08:45')
  await expect(dialog(page)).toContainText('Restores the original reminder at 08:45')
  await button(page, 'Save').click()
  await expect(first).toHaveCount(1)
  expect((await planner.state()).items.find((i) => i.id === id)?.plans[0]).toMatchObject({
    start: null,
    alert: '08:45',
  })
})

test('refolding empty hours after a drag keeps the time in view at drop', async ({ page, planner }) => {
  await page.setViewportSize({ width: 1024, height: 560 })
  const day = iso(today() + 1)
  const task_id = await create(planner, 'Review')
  for (const [start, minutes] of [
    ['08:00', 120],
    ['10:00', 30],
    ['11:00', 480],
  ] as const)
    await planner.op('schedule_session', { task_id, day, start, minutes })
  await go(page, 'Calendar')
  await singleDay(page).click()
  await button(page, 'Next').click()
  await button(page, 'Hide empty hours').click()
  const slot = (minute: number) => page.locator(`.emptySlot[data-minute="${minute}"]`)
  const scrollTo = (minute: number) => slot(minute).evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await scrollTo(540)
  await page.locator('.blockItem[data-minute="600"] .handleGrip').hover()
  await page.mouse.down()
  await slot(630).hover()
  await expect(button(page, 'All hours open')).toBeVisible()
  await scrollTo(570)
  const top = (await slot(570).boundingBox())!.y
  await slot(630).hover({ position: { x: 40, y: 6 } })
  await expect(page.locator('.dragGhost')).toContainText('10:30 AM')
  await page.mouse.up()
  await expect(page.locator('.blockItem[data-minute="630"]')).toBeVisible()
  await expect(button(page, 'Show all hours')).toBeVisible()
  expect((await slot(570).boundingBox())!.y).toBeCloseTo(top, 0)
})

test('320px Week keeps Add clear of grip and pans when dragging to the edge', async ({ page, planner }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  for (let n = 0; n < 5; n++) await create(planner, 'Design notes ' + n, today())
  await go(page, 'Calendar')
  await button(page, 'Week').click()
  const day = page.locator('.dayTasks.today')
  await expect(day.locator('.task')).toHaveCount(5)
  const grip = day.locator('.handleGrip').first()
  expect(
    await grip.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.handleGrip') === el
    }),
  ).toBe(true)
  const handle = (await grip.boundingBox())!
  expect((await day.locator('.addDaily').boundingBox())!.y).toBeGreaterThanOrEqual(handle.y + handle.height)
  const target = page.locator('.timeViewport')
  const r = (await target.boundingBox())!
  expect(r.height).toBeGreaterThan(132)
  const before = await target.evaluate((el) => el.scrollTop)
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
  // Auto-scroll begins after 180 ms at the edge. Control elapsed time so
  // a slow round trip to the browser can't turn a crossing into a hold.
  const now = Date.now()
  await page.clock.install({ time: new Date(now - 10000) })
  await page.clock.pauseAt(new Date(now))
  await page.mouse.down()
  try {
    await page.mouse.move(r.x + r.width - 60, r.y + 10)
    await page.clock.runFor(160)
    expect(await target.evaluate((el) => el.scrollTop)).toBe(before)
    await page.mouse.move(r.x + r.width - 60, r.y + r.height - 10, { steps: 4 })
    await page.clock.runFor(160)
    expect(await target.evaluate((el) => el.scrollTop)).toBe(before)
    await page.clock.runFor(96)
    expect(await target.evaluate((el) => el.scrollTop)).toBeGreaterThan(before)
    await page.keyboard.press('Escape')
  } finally {
    await page.clock.resume()
    await page.mouse.up()
  }
  await expect(page.locator('.dragGhost')).toHaveCount(0)
  await expect(day.locator('.task')).toHaveCount(5)
  await page.setViewportSize({ width: 1280, height: 900 })
  await button(page, 'Week').click()
  await grip.hover()
  await expect(day.locator('.addDaily')).toHaveCSS('opacity', '1')
  const desktop = (await grip.boundingBox())!
  expect((await day.locator('.addDaily').boundingBox())!.y).toBeGreaterThanOrEqual(desktop.y + desktop.height)
})

test('calendar keyboard books at an occupied time and keeps appointment, task and session distinct', async ({
  page,
  planner,
}) => {
  await go(page, 'Calendar')
  await singleDay(page).click()
  await page.locator('.emptySlot[data-minute="540"]').focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.emptySlot[data-minute="570"]')).toBeFocused()
  await page.keyboard.press('Enter')
  await dialog(page).getByLabel('Title').fill('Draft brief')
  await button(page, 'Add').click()
  const block = page.locator('.blockItem').filter({ hasText: 'Draft brief' })
  await expect(block).toBeVisible()
  await block.focus()
  await page.keyboard.press('ArrowDown')
  await expect(page.locator('.emptySlot[data-minute="630"]')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(block).toBeFocused()
  await page.keyboard.press('a')
  await button(page, 'Appointment').click()
  await dialog(page).getByLabel('Title').fill('Team sync')
  await expect(dialog(page)).toContainText('Overlaps Draft brief')
  await dialog(page).getByLabel('Appointment reminder').selectOption('5')
  await dialog(page).getByLabel('Notes').fill('Set agenda')
  await dialog(page).getByLabel('Repeat', { exact: true }).selectOption('weekly')
  await button(page, 'Add').click()
  const event = page.locator('.blockItem').filter({ hasText: 'Team sync' })
  await expect(event).toBeVisible()
  const a = (await block.boundingBox())!,
    b = (await event.boundingBox())!
  expect(Math.abs(a.y - b.y)).toBeLessThan(1)
  expect(Math.min(a.x + a.width, b.x + b.width)).toBeLessThanOrEqual(Math.max(a.x, b.x) + 1)
  await block.focus()
  await page.keyboard.press('Space')
  await expect.poll(async () => (await planner.state()).items.find((x) => !x.event)?.plans[0].finished).toBe(true)
  const state = await planner.state()
  expect(state.items.find((x) => !x.event)?.done).toBe(false)
  await block.click()
  await expect(dialog(page)).toContainText('Reopen this session and save')
  await expect(dialog(page).getByLabel('Placement')).toBeDisabled()
  await page.keyboard.press('Escape')
  expect(state.items.find((x) => x.event)).toMatchObject({
    title: 'Team sync',
    notes: 'Set agenda',
    done: false,
    plans: [{ start: 570, repeat: 'weekly', alert: '5' }],
  })
  await event.click()
  await expect(button(page, 'Complete task')).toHaveCount(0)
  await button(page, 'Show Appointment reminder').click()
  await dialog(page).getByLabel('Appointment reminder').selectOption('off')
  await button(page, 'Save').click()
  await button(page, 'This occurrence').click()
  await expect(dialog(page)).toHaveCount(0)
  const split = (await planner.state()).items.find((x) => x.event)!
  expect(split.plans).toHaveLength(2)
  expect(split.plans.find((x) => !x.repeat)?.alert).toBe('off')
  expect(split.plans.find((x) => x.repeat)?.alert).toBe('5')
  await event.click()
  await button(page, 'More options').click()
  await button(page, 'Delete appointment').click()
  await dialog(page).getByRole('button', { name: 'Delete appointment', exact: true }).click()
  await expect(event).toHaveCount(0)
  await button(page, 'Week').click()
  await button(page, 'Next').click()
  await expect(event).toBeVisible()
  expect((await planner.state()).items.find((x) => x.event)?.plans).toHaveLength(1)
})

test('move only one open occurrence to Day list, showing the timed reminder change', async ({ page, planner }) => {
  await create(planner, 'Review drawings')
  await scheduleTask(page, 'Review drawings')
  await dialog(page).getByLabel('Start time').fill('10:00')
  await dialog(page).getByLabel('Session reminder').selectOption('15')
  await dialog(page).getByLabel('Repeat', { exact: true }).selectOption('weekly')
  await button(page, 'Add to Calendar').click()
  await expect(dialog(page)).toHaveCount(0)
  await go(page, 'Calendar')
  await page.locator('.blockItem').click()
  await dialog(page).getByLabel('Placement').selectOption('day')
  await expect(dialog(page)).toContainText('removes session alerts')
  await expect(dialog(page).getByLabel('Day list reminder')).toHaveValue('09:45')
  await button(page, 'Save').click()
  await expect(button(page, 'This and future occurrences')).toHaveCount(0)
  await expect(button(page, 'Entire series')).toHaveCount(0)
  await expect(dialog(page)).toContainText('Day list reminder will be at 09:45')
  await button(page, 'This occurrence').click()
  await expect(page.locator('.dayTasks.today')).toContainText('Review drawings')
  const saved = (await planner.state()).items[0]!
  expect(saved.plans).toHaveLength(2)
  expect(saved.plans.find((x) => x.start === null)).toMatchObject({ alert: '09:45', day: iso(today()) })
  expect(saved.plans.find((x) => x.start !== null)).toMatchObject({
    alert: '15',
    repeat: 'weekly',
    skip: [iso(today())],
  })
  await button(page, 'Next').click()
  await expect(page.locator('.blockItem')).toContainText('Review drawings')
})

test('booking an appointment and a conflicting session from Lists keeps each list open', async ({
  page,
  planner,
}) => {
  const date = iso(today() + 1)
  await button(page, 'New task').click()
  await button(page, 'Appointment').click()
  await dialog(page).getByLabel('Title', { exact: true }).fill('Dentist')
  await dialog(page).getByLabel('Planned date').fill(date)
  await dialog(page).getByLabel('Starts').fill('11:30')
  await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'All tasks', exact: true })).toBeVisible()
  await button(page, 'Create list').click()
  await dialog(page).getByLabel('List name').fill('Office')
  await dialog(page).getByRole('button', { name: 'Create list' }).click()
  await expect(page.getByRole('heading', { name: 'Office', exact: true })).toBeVisible()
  const input = page.getByLabel('New task', { exact: true })
  await input.fill('Read proposals')
  await input.press('Enter')
  await scheduleTask(page, 'Read proposals')
  await dialog(page).getByLabel('Date', { exact: true }).fill(date)
  await dialog(page).getByLabel('Start time').fill('12:00')
  await expect(dialog(page)).toContainText('Overlaps Dentist')
  await button(page, 'Add to Calendar').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Office', exact: true })).toBeVisible()
  await page.locator('.timedBadge button').first().click()
  await expect(page.locator('.blockItem')).toHaveText([/Read proposals/])
  await button(page, 'Clear list filter · Office').click()
  await expect(page.locator('.blockItem')).toHaveCount(2)
  expect((await planner.state()).items).toHaveLength(2)
})

test('deadline and plans stay independent through defer, explicit due changes and global pause', async ({
  page,
  planner,
}) => {
  const id = await create(planner, 'Electric bill', today() - 3, today() - 1)
  await go(page, 'Day')
  // A task with a missed entry and an overdue deadline appears once, under Missed.
  await expect(page.locator('.planningToggle')).toHaveCount(1)
  await button(page, 'Missed (1)').click()
  await expect(page.locator('.planningRow .dueText.overdue')).toBeVisible()
  await button(page, 'Actions for Electric bill').click()
  await page.getByRole('menuitem', { name: 'Reschedule…' }).click()
  await expect(dialog(page)).toContainText('Move Day entry')
  await dialog(page).getByRole('button', { name: 'Tomorrow', exact: false }).first().click()
  await expect(dialog(page)).toContainText('Work falls after the deadline')
  await button(page, 'Keep deadline and continue').click()
  await expect(dialog(page)).toHaveCount(0)
  const deferred = (await planner.state()).items.find((x) => x.id === id)!
  expect(deferred.due).toBe(iso(today() - 1))
  expect(fromISO(deferred.plans[0].day)).toBe(today() + 1)
  await go(page, 'Lists')
  await page.locator('.listTitle').click()
  const deadline = nextMonth(today(), 2)
  await dialog(page).getByLabel('Due date').fill(iso(deadline))
  await dialog(page).getByLabel('Due reminder').selectOption('before')
  await dialog(page).getByLabel('Repeat deadline').selectOption('monthly')
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  await button(page, 'Reminders').click()
  await button(page, 'Pause all').click()
  await expect.poll(async () => (await planner.state()).settings.enabled).toBe(false)
  expect((await planner.state()).items[0]).toMatchObject({
    due: iso(deadline),
    due_alert: 'before',
    due_repeat: { every: 'monthly', day: at(deadline).getUTCDate() },
  })
  await button(page, 'Resume').click()
  await expect.poll(async () => (await planner.state()).settings.enabled).toBe(true)
  await page.keyboard.press('Escape')
  await page.locator('.listTitle').focus()
  await page.keyboard.press('Space')
  await expect.poll(async () => (await planner.state()).items[0].due).toBe(iso(nextMonth(deadline)))
  const next = (await planner.state()).items[0]
  expect(next.done).toBe(false)
  expect(next.plans).toEqual(deferred.plans)
})

test('live update preserves unsaved notes, stale editor cannot overwrite, Back can keep edits', async ({
  page,
  planner,
}) => {
  const id = await create(planner, 'Review')
  await page.locator('.listTitle').click()
  await dialog(page).getByLabel('Notes').fill('My current edits')
  await planner.op('update_task', {
    id,
    expected_revision: (await planner.state()).items[0].revision,
    title: 'Renamed by agent',
  })
  await expect(page.locator('.listTitle')).toHaveText('Renamed by agent')
  await button(page, 'Save').click()
  await expect(dialog(page)).toContainText('changed elsewhere')
  await expect(dialog(page).getByLabel('Notes')).toHaveValue('My current edits')
  await page.evaluate(() => window.plannerBack?.())
  await expect(dialog(page)).toContainText('Discard changes?')
  await page.evaluate(() => window.plannerBack?.())
  await expect(dialog(page).getByLabel('Notes')).toHaveValue('My current edits')
  await page.keyboard.press('Escape')
  await button(page, 'Discard changes').click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await planner.state()).items[0]).toMatchObject({ id, title: 'Renamed by agent', notes: '' })
})

test('calendar follows Today across a zone change, preserving a different chosen date', async ({
  page,
  planner,
}) => {
  await go(page, 'Calendar')
  await singleDay(page).click()
  const zone = new Date().getUTCHours() >= 10 ? 'Pacific/Kiritimati' : 'Pacific/Honolulu'
  const changed = today() + (zone === 'Pacific/Kiritimati' ? 1 : -1)
  async function change(zone: string) {
    await button(page, 'Settings').click()
    await pickOption(dialog(page), 'Calendar time zone', zone)
    await expect.poll(async () => (await planner.state()).settings.zone).toBe(zone)
    await page.keyboard.press('Escape')
  }
  await change(zone)
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(changed))
  await button(page, 'Next').click()
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(changed + 1))
  await change('UTC')
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(changed + 1))
  await button(page, 'Jump to today').click()
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(today()))
})

test('Day and Calendar keyboard actions preserve one identity when reordered and moved', async ({
  page,
  planner,
}) => {
  await button(page, 'Create list').click()
  await dialog(page).getByLabel('List name').fill('Atlas')
  await dialog(page).getByRole('button', { name: 'Create list' }).click()
  await expect(page.getByRole('heading', { name: 'Atlas', exact: true })).toBeVisible()
  await button(page, 'All tasks').click()
  const id = await create(planner, 'Book train', today())
  await create(planner, 'Pack bag', today())
  await create(planner, 'Print tickets', today())
  await go(page, 'Day')
  const rows = page.locator('.agendaTask .listTitle')
  await expect(rows).toHaveText(['Book train', 'Pack bag', 'Print tickets'])
  const task = rows.filter({ hasText: 'Book train' })
  await task.focus()
  await page.keyboard.press('End')
  await expect(rows.nth(2)).toBeFocused()
  await page.keyboard.press('Home')
  await expect(task).toBeFocused()
  await page.keyboard.press('Alt+ArrowDown')
  await expect(rows.nth(1)).toHaveText('Book train')
  await expect(task).toBeFocused()
  await page.keyboard.press('m')
  await expect(pickerButton(dialog(page), 'Move to list')).toBeFocused()
  await pickOption(dialog(page), 'Move to list', 'Atlas')
  await button(page, 'Move').click()
  await expect(dialog(page)).toHaveCount(0)
  const data = await planner.state()
  expect(data.items.find((i) => i.id === id)?.list).toBe(data.lists.find((x) => x.name === 'Atlas')!.id)
  await go(page, 'Calendar')
  await singleDay(page).click()
  const titles = page.locator('.dayItems .taskName')
  await expect(titles).toHaveCount(3)
  await titles.nth(0).focus()
  await page.keyboard.press('ArrowDown')
  await expect(titles.nth(1)).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(titles.nth(0)).toContainText('Book train')
  await expect(titles.nth(0)).toBeFocused()
  await page.keyboard.press('t')
  await page.keyboard.press('d')
  await expect(dialog(page)).toContainText('Later today')
  await expect(dialog(page)).toContainText('Next week')
  expect((await planner.state()).items.find((i) => i.id === id)?.plans).toHaveLength(1)
})

test('moving a session in Calendar keeps the selected day through Save and Undo', async ({ page, planner }) => {
  const date = today() + 1
  const task_id = await create(planner, 'Prepare slides')
  await planner.op('schedule_session', { task_id, day: iso(date), start: '10:00' })
  await go(page, 'Calendar')
  await singleDay(page).click()
  await button(page, 'Next').click()
  const column = page.locator('.column')
  await column.locator('.blockItem').click()
  const grid = page.locator('.timeViewport')
  const top = await grid.evaluate((el) => el.scrollTop)
  await dialog(page)
    .getByLabel('Planned date')
    .fill(iso(date + 7))
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(column).toHaveAttribute('data-day', String(date))
  await expect(grid).toHaveJSProperty('scrollTop', top)
  await expect(column.locator('.blockItem')).toHaveCount(0)
  expect((await planner.state()).items[0].plans).toMatchObject([{ day: iso(date + 7), start: 600 }])
  await button(page, 'Undo last change').click()
  await expect(column.locator('.blockItem')).toContainText('Prepare slides')
  await expect(column).toHaveAttribute('data-day', String(date))
})

test('edit a future occurrence and preserve history, sibling session, notes and deadline', async ({
  page,
  planner,
}) => {
  const id = await create(planner, 'Read report', undefined, today() + 40)
  await go(page, 'Calendar')
  await singleDay(page).click()
  await page.locator('.emptySlot[data-minute="480"]').click()
  await button(page, 'Existing task').click()
  await pickOption(dialog(page), 'Existing task', 'Read report · Inbox')
  await dialog(page).getByLabel('Repeat', { exact: true }).selectOption('weekly')
  await dialog(page)
    .getByLabel('Until')
    .fill(iso(today() + 28))
  await button(page, 'Add').click()
  await expect(page.locator('.blockItem')).toHaveCount(1)
  await page.locator('.blockItem').click()
  await dialog(page).getByLabel('Notes').fill('Keep this after unscheduling')
  await button(page, 'More options').click()
  await button(page, 'Add session').click()
  await dialog(page)
    .getByLabel('Planned date')
    .fill(iso(today() + 3))
  await dialog(page).getByLabel('Starts').fill('14:30')
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(today()))
  const original = (await planner.state()).items[0]
  const weekly = original.plans.find((p) => p.repeat)!
  const extra = original.plans.find((p) => !p.repeat)!
  expect(original.plans).toHaveLength(2)
  await page.locator('.blockItem').focus()
  await page.keyboard.press('Space')
  await expect.poll(async () => (await planner.state()).items[0].plans.some((p) => p.finished)).toBe(true)
  for (let n = 0; n < 7; n++) await button(page, 'Next').click()
  await page.locator('.blockItem').click()
  await dialog(page).getByLabel('Starts').fill('09:15')
  await dialog(page).getByLabel('Title').fill('Read updated report')
  await button(page, 'Save').click()
  await button(page, 'This and future occurrences').click()
  await expect(dialog(page)).toHaveCount(0)
  const revised = (await planner.state()).items[0]
  expect(revised).toMatchObject({
    id,
    title: 'Read updated report',
    notes: 'Keep this after unscheduling',
    done: false,
    due: iso(today() + 40),
  })
  expect(revised.plans).toContainEqual(extra)
  expect(revised.plans.find((p) => p.finished)).toMatchObject({ day: iso(today()), repeat: null, start: 480 })
  const future = revised.plans.find((p) => p.repeat)!
  expect(future).toMatchObject({ day: iso(today() + 7), until: iso(today() + 28), start: 555 })
  expect(future.id).not.toBe(weekly.id)
  await page.locator('.blockItem').click()
  await button(page, 'More options').click()
  await button(page, 'Unschedule').click()
  await button(page, 'Entire series').click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await planner.state()).items[0].plans).toHaveLength(2)
  await go(page, 'Lists')
  await expect(page.locator('.listTitle')).toHaveText('Read updated report')
})

test('saved response from a prior task must not close the next editor', async ({ page, planner }) => {
  await create(planner, 'First')
  await create(planner, 'Second')
  await expect(page.locator('.listTitle')).toHaveCount(2)
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/batch', async (route) => {
    const result = await route.fetch()
    await held
    await route.fulfill({ response: result })
  })
  try {
    await page.locator('.listTitle').filter({ hasText: 'First' }).click()
    await dialog(page).getByLabel('Title').fill('Saved first')
    await button(page, 'Save').click()
    await expect(dialog(page).locator('form')).toHaveAttribute('aria-busy', 'true')
    await page.keyboard.press('Escape')
    await button(page, 'Leave editor').click()
    await page.locator('.listTitle').filter({ hasText: 'Second' }).click()
    await expect(dialog(page).getByLabel('Title')).toHaveValue('Second')
    release()
    await expect(dialog(page).locator('form')).toHaveAttribute('aria-busy', 'false')
    await dialog(page).getByLabel('Notes').fill('Keep editing')
    await expect(dialog(page).getByLabel('Title')).toHaveValue('Second')
    await expect(dialog(page).getByLabel('Notes')).toHaveValue('Keep editing')
    await expect(page.locator('.listTitle').filter({ hasText: 'Saved first' })).toBeVisible()
  } finally {
    release()
  }
})

test('a second Day list needs another date and preserves the first reminder and timed sessions', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 384, height: 790 })
  const date = today() + 1
  const id = await create(planner, 'Replace cat water', date)
  await expect(page.getByRole('button', { name: /^Remove from .* · Replace cat water$/ })).toBeVisible()
  await button(page, 'Replace cat water').click()
  await button(page, 'Show Planned work').click()
  await dialog(page).getByLabel('Day list reminder').fill('08:30')
  const another = page.getByRole('dialog', { name: 'Add to another Day list' })
  await expect(dialog(page).getByLabel('Move to date')).toHaveValue(iso(date))
  await page.screenshot({ path: info.outputPath('edit-day.png') })
  await button(page, 'Another day').click()
  await expect(another.getByLabel('Another date')).toHaveValue(iso(date + 1))
  await another.getByLabel('Another date').fill(iso(date))
  await expect(button(page, 'Add day')).toBeDisabled()
  await page.screenshot({ path: info.outputPath('second-day.png') })
  await another.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog(page).getByLabel('Day list reminder')).toHaveValue('08:30')
  await expect(button(page, 'Save')).toBeEnabled()
  await button(page, 'Another day').click()
  await another.getByLabel('Another date').fill(iso(date + 3))
  await page.screenshot({ path: info.outputPath('choose-day.png') })
  await button(page, 'Add day').click()
  const chips = page.locator('dialog .sessions button')
  await expect(chips).toHaveCount(2)
  await dialog(page).getByLabel('Move to date').fill(iso(date))
  await expect(dialog(page).getByLabel('Move to date')).toHaveValue(iso(date + 3))
  await expect(dialog(page)).toContainText('Already on the')
  await button(page, 'Another day').click()
  await expect(another.getByLabel('Another date')).toHaveValue(iso(date + 4))
  await page.keyboard.press('Escape')
  await button(page, 'Add session').click()
  await dialog(page).getByLabel('Planned date').fill(iso(date))
  await expect(dialog(page).locator('option[value="day"]')).toHaveJSProperty('disabled', true)
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  const plans = (await planner.state()).items.find((i) => i.id === id)!.plans
  expect(plans).toHaveLength(3)
  expect(plans).toContainEqual(expect.objectContaining({ day: iso(date), start: null, alert: '08:30' }))
  expect(plans).toContainEqual(expect.objectContaining({ day: iso(date + 3), start: null }))
  expect(plans).toContainEqual(expect.objectContaining({ day: iso(date), start: 540 }))
})

test('short sessions stay legible on a phone and use the same ruler for dragging and folded hours', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 384, height: 840 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const day = iso(today())
  for (const [title, start, minutes] of [
    ['Find headset', '09:15', 1],
    ['Update registration sticker', '09:16', 1],
    ['Water plants', '09:17', 5],
    ['Clean bathroom', '09:22', 10],
    ['Dishes', '09:32', 15],
    ['Book oil change', '09:47', 1],
    ['Laundry', '10:00', 5],
  ] as const) {
    const task_id = await create(planner, title)
    await planner.op('schedule_session', { task_id, day, start, minutes })
  }
  await go(page, 'Calendar')
  await button(page, 'Schedule').click()
  const blocks = page.locator('.linkedBlock')
  await expect(blocks).toHaveCount(7)
  async function check() {
    const boxes = await blocks.evaluateAll((els) =>
      els.map((el) => {
        const { top, bottom, height } = el.getBoundingClientRect()
        const text = el.querySelector('.eventTitle')!.getBoundingClientRect()
        return { top, bottom, height, fits: text.top >= top && text.bottom <= bottom }
      }),
    )
    for (const [index, b] of boxes.entries()) {
      expect(b.height).toBeGreaterThanOrEqual(43.9)
      expect(b.fits).toBe(true)
      if (index) expect(b.top - boxes[index - 1].bottom).toBeGreaterThanOrEqual(3.9)
    }
    expect(boxes[4].height).toBeGreaterThan(boxes[0].height)
    const ten = await page.locator('.emptySlot[data-minute="600"]').boundingBox()
    expect(boxes.at(-1)!.top).toBeCloseTo(ten!.y + 2, 0)
  }
  await check()
  await page.screenshot({ path: info.outputPath('fit-day.png') })
  // The 10:00–10:05 block consumes most of this half hour. Aim at
  // 10:10 in the unstretched part, which still snaps down to 10:00.
  const source = (await blocks.first().boundingBox())!
  const last = (await blocks.last().boundingBox())!
  await page.mouse.move(source.x + 70, source.y + 20)
  await page.mouse.down()
  await page.mouse.move(last.x + 60, last.y + last.height + 8, { steps: 4 })
  await expect(page.locator('.dragGhost')).toContainText('10 AM')
  await page.mouse.move(last.x + 60, last.y + last.height + 20)
  await expect(page.locator('.dragGhost')).toContainText('10:15 AM')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await button(page, 'Hide empty hours').click()
  await expect(page.locator('.gapReveal').first()).toBeVisible()
  await check()
  await page.screenshot({ path: info.outputPath('fit-folded.png') })
})

test('Week shares one ruler across dates, keeps the clock aligned and shows folded labels after panning', async ({
  page,
  planner,
}) => {
  await page.setViewportSize({ width: 384, height: 800 })
  const day = today()
  const other = day === monday(day) + 6 ? day - 1 : day + 1
  await page.clock.setFixedTime(new Date(iso(day) + 'T09:16:00Z'))
  async function book(d: number, start: string, minutes: number) {
    const task_id = await create(planner, 'Task ' + d + ' ' + start)
    await planner.op('schedule_session', { task_id, day: iso(d), start, minutes })
  }
  await book(day, '09:15', 1)
  await book(day, '09:16', 1)
  await book(other, '09:16', 30)
  await page.reload()
  await go(page, 'Calendar')
  await button(page, 'Schedule').click()
  await button(page, 'Week').click()
  const clock = page.locator('.nowLine')
  await expect(page.locator('.hourLabels b')).toHaveText('9:16 AM')
  const blocks = page.locator('.blockItem[data-minute="556"]')
  async function aligned() {
    const y = (await clock.boundingBox())!.y
    for (const b of await blocks.all()) expect((await b.boundingBox())!.y).toBeCloseTo(y + 2, 0)
    return y
  }
  await expect(blocks).toHaveCount(2)
  const y = await aligned()
  // A sync can add a short block above the viewport on another date.
  await book(other, '07:00', 1)
  await expect(page.locator('.blockItem')).toHaveCount(4)
  expect(Math.abs((await aligned()) - y)).toBeLessThanOrEqual(1)
  await button(page, 'Hide empty hours').click()
  const viewport = page.locator('.timeViewport')
  await viewport.evaluate((el) => {
    el.scrollLeft = el.scrollWidth
  })
  await expect(page.locator('.gapReveal span').first()).toBeInViewport({ ratio: 0.99 })
  await aligned()
})
