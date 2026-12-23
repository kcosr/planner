import type { Locator, Page } from '@playwright/test'
import { iso } from '../src/calendar'
import { chooseScheduleList, chooseView, expect, planMultipleTasks, test } from './fixture'

const day = (offset = 0) => iso(Math.floor(Date.now() / 86400000) + offset)
const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const tab = (p: Page, name: string) => button(p.getByRole('navigation', { name: 'Main' }), name)
const task = (picker: Locator, name: string) => picker.getByRole('checkbox', { name, exact: true })

test('Day brings each eligible task once, converts missed sessions and keeps future plans, and undoes the whole group', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const create = (title: string, due?: string) => planner.op('create_task', { title, list_id, due })
  const entry = (task_id: string, offset: number) => planner.op('add_to_day_list', { task_id, day: day(offset) })
  const session = (task_id: string, offset: number, repeat?: string) =>
    planner.op('schedule_session', { task_id, day: day(offset), start: '09:00', repeat })

  const report = await create('Send report', day(-1))
  const older = await entry(report.id, -3)
  const latest = await entry(report.id, -2)
  await planner.op('set_reminder', {
    id: latest.id,
    expected_revision: latest.revision,
    source: 'plan',
    clock: '08:15',
  })
  const bill = await create('Pay bill', day(-4))
  const call = await create('Call Alex')
  await session(call.id, -1)
  await session(call.id, 2)

  const listed = await create('Already listed')
  await entry(listed.id, -1)
  await entry(listed.id, 0)
  const timed = await create('Already scheduled')
  await entry(timed.id, -1)
  await session(timed.id, 0)
  await session((await create('Daily work')).id, -1, 'daily')
  const done = await create('Completed', day(-1))
  await planner.op('complete_task', { id: done.id, expected_revision: done.revision })
  await planner.op('create_event', { title: 'Meeting', list_id, day: day(-1), start: '11:00' })
  const before = (await planner.state()).items
  // The two sessions at 09:00 still cover Today. After they end unfinished
  // they become missed work and are eligible to move themselves.
  await page.clock.setFixedTime(new Date(day() + 'T07:00:00Z'))
  await page.reload()
  await button(page, 'Settings').click()
  await page.getByRole('checkbox', { name: 'Add to top', exact: true }).check()
  await page.keyboard.press('Escape')
  await tab(page, 'Day').click()
  await button(page, 'Next day').click()
  await expect(page.locator('.planningToggle')).toHaveCount(0)
  await button(page, 'Jump to today').click()
  await expect(button(page, 'Missed (2)')).toBeVisible()
  const picker = await planMultipleTasks(page, 'Overdue (1)')
  await expect(picker.getByRole('checkbox', { disabled: false })).toHaveCount(3)
  for (const title of ['Already listed', 'Already scheduled', 'Daily work'])
    await expect(task(picker, title)).toBeDisabled()
  for (const name of ['Send report', 'Pay bill', 'Call Alex']) await expect(task(picker, name)).toBeChecked()
  await button(picker, 'Clear all').click()
  await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await button(picker, 'Select all').click()
  await button(picker, 'Bring 3 to Today').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
  await expect(button(page, 'Jump to today')).toHaveAttribute('aria-current', 'date')

  await expect(page.locator('.agendaTask .listTitle')).toHaveText([
    'Pay bill',
    'Send report',
    'Call Alex',
    'Already listed',
  ])
  const after = (await planner.state()).items
  const item = (id: string) => after.find((i) => i.id === id)!
  const original = (id: string) => before.find((i) => i.id === id)!
  expect(item(report.id).due).toBe(day(-1))
  expect(item(report.id).plans).toHaveLength(2)
  expect(item(report.id).plans.find((p) => p.id === older.id)).toEqual(
    original(report.id).plans.find((p) => p.id === older.id),
  )
  expect(item(report.id).plans.find((p) => p.id === latest.id)).toMatchObject({
    day: day(),
    start: null,
    alert: '08:15',
  })
  expect(item(bill.id)).toMatchObject({ due: day(-4), plans: [{ day: day(), start: null }] })
  expect(item(call.id).plans.filter((p) => p.start !== null)).toEqual(
    original(call.id).plans.filter((p) => p.day === day(2)),
  )
  expect(item(call.id).plans.filter((p) => p.start === null)).toMatchObject([{ day: day() }])
  for (const row of before) if (![report.id, bill.id, call.id].includes(row.id)) expect(item(row.id)).toEqual(row)

  await button(page, 'Undo last change').click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Already listed'])
  const content = (items: typeof before) =>
    items.map(({ revision, plans, ...row }) => ({ ...row, plans: plans.map(({ revision, ...p }) => p) }))
  expect(content((await planner.state()).items)).toEqual(content(before))
})

test('phone Calendar brings one checked task from the active saved view and list', async ({ page, planner }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  const inbox = (await planner.state()).lists[0].id
  const office = (await planner.op('create_list', { name: 'Office' })).id
  const tags = [(await planner.op('create_tag', { name: 'urgent' })).id]
  await planner.op('create_view', { name: 'Priority', all_lists: true, tags_all: tags })
  for (const title of ['Print tickets', 'Read notes', 'Other list', 'Outside view'])
    await planner.op('create_task', {
      title,
      list_id: title === 'Other list' ? office : inbox,
      tags: title === 'Outside view' ? [] : tags,
      due: day(-1),
    })
  await page.reload()
  await tab(page, 'Calendar').click()
  await chooseView(page, 'Priority')
  await chooseScheduleList(page, 'Inbox')
  await button(page, 'Next week').click()
  await expect(page.locator('.planningToggle')).toHaveCount(0)
  await button(page, 'Jump to today').click()
  const picker = await planMultipleTasks(page, 'Overdue (2)')
  await expect(picker.getByRole('checkbox')).toHaveCount(2)
  await expect(task(picker, 'Print tickets')).toBeChecked()
  await task(picker, 'Read notes').uncheck()
  expect(await picker.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await button(picker, 'Bring 1 to Today').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(tab(page, 'Calendar')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.dayTasks.today .taskName')).toContainText('Print tickets')
  expect((await planner.state()).items.filter((i) => i.plans.length).map((i) => i.title)).toEqual([
    'Print tickets',
  ])
})

test('an edit elsewhere blocks the stale selection and Cancel leaves both tasks untouched', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const { id } = await planner.op('create_task', { title: 'Review', list_id })
  await planner.op('add_to_day_list', { task_id: id, day: day(-1) })
  await planner.op('create_task', { title: 'Email', list_id, due: day(-1) })
  await page.reload()
  await tab(page, 'Day').click()
  const picker = await planMultipleTasks(page, 'Overdue (1)')
  const save = button(picker, 'Bring 2 to Today')
  await expect(save).toBeEnabled()
  await planner.op('add_to_day_list', { task_id: id, day: day() })
  const latest = await planner.state()
  await expect(picker.getByRole('alert')).toHaveText('These tasks changed. Go back and review the latest list.')
  await expect(save).toBeDisabled()
  await button(picker, 'Cancel').click()
  await expect(picker).toHaveCount(0)
  expect(await planner.state()).toEqual(latest)
})

test('a confirmation just after midnight cannot schedule work on yesterday', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { title: 'Review', list_id, due: day(-1) })
  await page.clock.setFixedTime(new Date(day() + 'T23:59:45Z'))
  await page.reload()
  await tab(page, 'Day').click()
  const picker = await planMultipleTasks(page, 'Overdue (1)')
  const save = button(picker, 'Bring 1 to Today')
  await expect(save).toBeEnabled()
  await page.clock.setFixedTime(new Date(day(1) + 'T00:00:01Z'))
  await save.click()
  await expect(picker.getByRole('alert')).toContainText('The day changed.')
  await expect(save).toBeDisabled()
  expect((await planner.state()).items[0].plans).toEqual([])
})
