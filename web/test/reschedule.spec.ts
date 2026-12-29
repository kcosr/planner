import type { Locator, Page } from '@playwright/test'
import { test, expect, planMultipleTasks, type Planner } from './fixture'
import { iso, fromISO } from '../src/calendar'

const day = (offset = 0) => iso(fromISO('2030-02-01') + offset) // Friday
const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const dialog = (page: Page) => page.getByRole('dialog').last()
const row = (page: Page, title: string) => page.getByRole('group', { name: title, exact: true })
async function reschedule(page: Page, title: string) {
  await page.getByRole('button', { name: 'Actions for ' + title }).click()
  await page.getByRole('menuitem', { name: 'Reschedule…' }).click()
  await expect(dialog(page)).toHaveAccessibleName('Reschedule')
}
const dayChoice = (page: Page, label: 'Today' | 'Tomorrow') =>
  dialog(page)
    .locator('.dayOptions')
    .getByRole('button', { name: new RegExp('^' + label) })
const plan = async (planner: Planner, id: string) => (await planner.state()).items.find((i) => i.id === id)!.plans
async function task(planner: Planner, title: string, due?: string) {
  const list_id = (await planner.state()).lists[0].id
  return (await planner.op('create_task', { list_id, title, due })).id as string
}
async function showDay(page: Page, at = '10:01') {
  await page.clock.setFixedTime(new Date(day() + 'T' + at + ':00Z'))
  await page.reload()
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
}
async function openMissed(page: Page, at?: string) {
  await showDay(page, at)
  await button(page, 'Missed (1)').click()
}
test('an overdue task can go to a Day list without borrowing its future session or changing its deadline', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Call studio', day(-1))
  await planner.op('schedule_session', {
    task_id: id,
    day: day(5),
    start: '13:00',
    confirm_past_due: {
      task_id: id,
      revision: (await planner.state()).items[0].revision,
      due: day(-1),
      day: day(5),
      start: '13:00',
      minutes: 60,
    },
  })
  const [future] = await plan(planner, id)
  await showDay(page)
  await button(page, 'All').click()
  const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
  await filter.fill('studio')
  await button(page, 'Overdue (1)').click()
  await reschedule(page, 'Call studio')
  await dayChoice(page, 'Today').click()
  await expect(dialog(page)).toContainText('Work falls after the deadline')
  await button(dialog(page), 'Cancel').click()
  expect(await plan(planner, id)).toEqual([future])
  await dayChoice(page, 'Tomorrow').click()
  await button(dialog(page), 'Keep deadline and continue').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'Jump to today')).toHaveAttribute('aria-current', 'date')
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await expect(filter).toHaveValue('studio')
  await button(page, 'Next day').click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText('Call studio')
  expect(await plan(planner, id)).toEqual(
    expect.arrayContaining([future, expect.objectContaining({ day: day(1), start: null, alert: '' })]),
  )
  expect((await planner.state()).items[0].due).toBe(day(-1))
})

test('a missed session from this morning can become an untimed entry without creating a clock reminder', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Write brief')
  const block = await planner.op('schedule_session', { task_id: id, day: day(), start: '08:00', minutes: 45 })
  await planner.op('set_reminder', {
    id: block.id,
    expected_revision: block.revision,
    source: 'plan',
    minutes_before: [15],
  })
  await showDay(page)
  // The session is already visible in today's agenda. Its own menu can move it.
  const slot = page.locator('.agendaRow').filter({ hasText: 'Write brief' })
  await expect(slot).toContainText('Missed')
  await expect(page.locator('.planningToggle')).toHaveCount(0)
  await reschedule(page, 'Write brief')
  await expect(dialog(page).getByText('Move to Day list · Remove session alerts')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toMatchObject([{ day: day(), start: 480, alert: '15' }])
  await reschedule(page, 'Write brief')
  await dayChoice(page, 'Today').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.agendaTask .listTitle')).toHaveText('Write brief')
  await expect(slot).toHaveCount(0)
  await expect(page.locator('.planningToggle')).toHaveCount(0)
  expect(await plan(planner, id)).toMatchObject([{ day: day(), start: null, alert: '' }])
  await button(page, 'Undo last change').click()
  await expect(slot).toContainText('Missed')
  expect(await plan(planner, id)).toMatchObject([{ day: day(), start: 480, alert: '15' }])
})

test('phone choices preview openings, retain duration, and change only the selected repeating occurrence', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.emulateMedia({ colorScheme: 'dark' })
  const id = await task(planner, 'Book train')
  await planner.op('schedule_session', {
    task_id: id,
    day: day(-8),
    start: '08:00',
    minutes: 45,
    repeat: 'weekly',
  })
  const list_id = (await planner.op('create_list', { name: 'Hidden' })).id
  await planner.op('create_event', {
    list_id,
    title: 'Other appointment',
    day: day(),
    start: '10:00',
    minutes: 45,
  })
  await openMissed(page)
  const work = row(page, 'Book train')
  await expect(work).toContainText('1 older plan')
  await page.screenshot({ animations: 'disabled', path: info.outputPath('missed.png') })
  await reschedule(page, 'Book train')
  const panel = dialog(page)
  await expect(panel).toContainText('10:45 – 11:30 AM')
  await expect(panel).toContainText('Tomorrow at 8 AM')
  await expect(panel).toContainText('Next Thursday at 8 AM')
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  await page.screenshot({ animations: 'disabled', path: info.outputPath('options.png') })
  await panel.getByRole('button', { name: /Later today/ }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const plans = await plan(planner, id)
  expect(plans).toHaveLength(2)
  expect(plans.find((p) => p.repeat)).toMatchObject({ day: day(-8), skip: [day(-1)] })
  expect(plans.find((p) => !p.repeat)).toMatchObject({ day: day(), start: 645, minutes: 45 })
  // With a session now on today's calendar, the task leaves the suggestions.
  // Its older missed date can still be rescheduled from the original day.
  await expect(work).toHaveCount(0)
  await page.getByRole('button', { name: /^Choose date/ }).click()
  await dialog(page).getByLabel('Go to date').fill(day(-8))
  await button(dialog(page), 'Go').click()
  await reschedule(page, 'Book train')
  await expect(dayChoice(page, 'Today')).toBeDisabled()
  await dialog(page)
    .getByRole('button', { name: /Tomorrow at 8 AM/ })
    .click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toContainEqual(expect.objectContaining({ day: day(1), start: 480, minutes: 45 }))
})

test('date picks refuse past and occupied days, and a converted session recovers only its original Day reminder', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Purchase order')
  const entry = await planner.op('add_to_day_list', { task_id: id, day: day(-1) })
  await planner.op('set_reminder', {
    source: 'plan',
    id: entry.id,
    expected_revision: entry.revision,
    clock: '15:20',
  })
  await planner.op('schedule_day_entry', {
    id: entry.id,
    expected_revision: (await plan(planner, id))[0].revision,
    start: '09:00',
    minutes: 60,
  })
  await planner.op('add_to_day_list', { task_id: id, day: day(1) })
  await openMissed(page, '18:01')
  await button(row(page, 'Purchase order'), 'Purchase order').click()
  await button(dialog(page), 'More options').click()
  await expect(button(dialog(page), 'Tomorrow')).toBeDisabled()
  await expect(button(dialog(page), 'Today')).toHaveAccessibleDescription(/3:20 PM reminder already passed today/)
  await expect(dialog(page)).toContainText('3:20 PM reminder already passed today')
  await button(dialog(page), 'More').click()
  await expect(dialog(page).getByText('Move to Day list · Remove session alerts')).toBeVisible()
  await expect(dialog(page).getByRole('button', { name: /Later today/ })).toBeDisabled()
  const date = dialog(page).getByLabel('Pick a date')
  await date.fill(day(-2))
  await expect(button(dialog(page), 'Use date')).toBeDisabled()
  await date.fill(day(1))
  await expect(button(dialog(page), 'Already planned')).toBeDisabled()
  await date.fill(day(9))
  await button(dialog(page), 'Use date').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'Jump to today')).toHaveAttribute('aria-current', 'date')
  expect((await plan(planner, id)).find((p) => p.id === entry.id)).toMatchObject({
    day: day(9),
    start: null,
    alert: '15:20',
    carry: null,
  })
})

test('bulk review changes destination, keeps exclusions and moves a recurring session once at the top', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 360, height: 700 })
  const work = await task(planner, 'Train')
  await planner.op('schedule_session', { task_id: work, day: day(-2), start: '08:00', repeat: 'weekly' })
  const email = await task(planner, 'Email', day(-2))
  const listed = await task(planner, 'Listed')
  for (const offset of [-1, 1]) await planner.op('add_to_day_list', { task_id: listed, day: day(offset) })
  await page.clock.setFixedTime(new Date(day() + 'T10:00:00Z'))
  await page.reload()
  await button(page, 'Toggle sidebar').click()
  await button(page, 'Settings').click()
  await page.getByLabel('Add to top', { exact: true }).check()
  await page.keyboard.press('Escape')
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  const picker = await planMultipleTasks(page, 'Overdue (1)')
  const destination = picker.getByLabel('Day list destination')
  await destination.selectOption('custom')
  await picker.getByLabel('Day list date').fill(day(-1))
  await expect(button(picker, 'Choose a date')).toBeDisabled()
  await picker.getByLabel('Day list date').fill(day(9))
  await expect(button(picker, 'Bring 3 to Sun, Feb 10')).toBeEnabled()
  await destination.selectOption(day(1))
  await expect(picker.getByRole('checkbox', { name: 'Listed' })).toBeDisabled()
  await page.screenshot({ animations: 'disabled', path: info.outputPath('bulk.png') })
  await button(picker, 'Bring 2 to Tomorrow').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(button(page, 'Jump to today')).toHaveAttribute('aria-current', 'date')
  await button(page, 'Next day').click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Email', 'Train', 'Listed'])
  const plans = await plan(planner, work)
  expect(plans.find((p) => p.repeat)).toMatchObject({ skip: [day(-2)] })
  expect(plans.find((p) => !p.repeat)).toMatchObject({ day: day(1), start: null, alert: '' })
  expect(await plan(planner, email)).toHaveLength(1)
  expect(await plan(planner, listed)).toHaveLength(2)
  await button(page, 'Undo last change').click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Listed'])
  expect(await plan(planner, email)).toHaveLength(0)
  expect(await plan(planner, work)).toMatchObject([{ day: day(-2), repeat: 'weekly', skip: [] }])
})

test('an older missed Day entry can be scheduled manually and keeps its original clock', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Packing')
  const old = await planner.op('add_to_day_list', { task_id: id, day: day(-4) })
  await planner.op('set_reminder', { id: old.id, expected_revision: old.revision, source: 'plan', clock: '15:00' })
  const latest = await planner.op('add_to_day_list', { task_id: id, day: day(-1) })
  await openMissed(page)
  const work = row(page, 'Packing')
  await work.getByText('1 older plan').click()
  await work.getByRole('button', { name: /Jan 28/ }).click()
  await dialog(page)
    .getByRole('button', { name: /Schedule…/ })
    .click()
  await dialog(page).getByLabel('Planned date').fill(day(4))
  await dialog(page).getByLabel('Starts').fill('13:30')
  await button(dialog(page), 'Save').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: old.id, day: day(4), start: 810, carry: '15:00' }),
      expect.objectContaining({ id: latest.id, day: day(-1), start: null }),
    ]),
  )
})

test('a preview rechecks its opening at the quarter hour and shows the replacement before moving', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Print tickets')
  await planner.op('schedule_session', { task_id: id, day: day(-1), start: '07:00', minutes: 30 })
  await openMissed(page, '10:14')
  await reschedule(page, 'Print tickets')
  const later = dialog(page).getByRole('button', { name: /Later today/ })
  await expect(later).toContainText('10:15')
  await page.clock.setFixedTime(new Date(day() + 'T10:15:00Z'))
  await later.click()
  await expect(later).toContainText('10:30')
  expect(await plan(planner, id)).toMatchObject([{ day: day(-1), start: 420 }])
  await later.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toMatchObject([{ day: day(), start: 630 }])
})

test('the missed editor moves an untimed entry to next Monday and sets a reminder only when requested', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Expenses')
  await planner.op('add_to_day_list', { task_id: id, day: day(-2) })
  await openMissed(page)
  await button(row(page, 'Expenses'), 'Expenses').click()
  await button(dialog(page), 'More').click()
  await dialog(page)
    .getByRole('button', { name: /Next Monday/ })
    .click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toMatchObject([{ day: day(3), start: null, alert: '' }])
  await expect(button(page, 'Jump to today')).toHaveAttribute('aria-current', 'date')
  await button(page, 'Undo last change').click()
  await expect(button(page, 'Missed (1)')).toHaveAttribute('aria-expanded', 'true')
  await reschedule(page, 'Expenses')
  await dialog(page)
    .getByRole('button', { name: /Remind me today/ })
    .click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toMatchObject([{ day: day(), start: null, alert: '12:01' }])
})

test('Schedule from an open Day entry editor starts a timed draft and leaves the task unchanged until Save', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Post letters')
  await planner.op('add_to_day_list', { task_id: id, day: day(-1) })
  await openMissed(page)
  await button(row(page, 'Post letters'), 'Post letters').click()
  await button(dialog(page), 'More').click()
  await dialog(page)
    .getByRole('button', { name: /Schedule…/ })
    .click()
  await expect(dialog(page).getByLabel('Planned date')).toHaveValue(day())
  await expect(dialog(page).getByLabel('Starts')).toHaveValue('10:15')
  await expect(button(dialog(page), 'Find free time')).toBeVisible()
  await expect(dialog(page).getByLabel('Repeat', { exact: true })).toBeVisible()
  await expect(dialog(page).getByLabel('Session reminder')).toBeVisible()
  expect(await plan(planner, id)).toMatchObject([{ day: day(-1), start: null }])
  await button(dialog(page), 'Cancel').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await reschedule(page, 'Post letters')
  await dialog(page)
    .getByRole('button', { name: /Schedule…/ })
    .click()
  await button(dialog(page), 'Save').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toMatchObject([{ day: day(), start: 615, minutes: 30 }])
})

test('Calendar reschedules a missed session from the menu to the same weekday next week', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Recycle')
  await planner.op('schedule_session', { task_id: id, day: day(), start: '08:00', minutes: 60 })
  await page.clock.setFixedTime(new Date(day() + 'T11:00:00Z'))
  await page.reload()
  await button(page.getByRole('navigation', { name: 'Main' }), 'Calendar').click()
  await button(page.getByRole('group', { name: 'Calendar range' }), 'Day').click()
  await page.locator('.linkedBlock .calendarMore').click()
  await page.getByRole('menuitem', { name: 'Reschedule…' }).click()
  await dialog(page)
    .getByRole('button', { name: /Next Friday at 8 AM/ })
    .click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.column')).toHaveAttribute('data-day', String(fromISO(day())))
  expect(await plan(planner, id)).toMatchObject([{ day: day(7), start: 480, minutes: 60 }])
})

test('a reminder from an open editor leaves an unrelated weekly series untouched', async ({ page, planner }) => {
  const id = await task(planner, 'Learn French')
  await planner.op('schedule_session', { task_id: id, day: day(-10), start: '14:00', repeat: 'weekly' })
  await planner.op('add_to_day_list', { task_id: id, day: day(-1) })
  const series = (await plan(planner, id)).find((p) => p.repeat)
  await openMissed(page)
  await button(row(page, 'Learn French'), 'Learn French').click()
  await button(dialog(page), 'More').click()
  await dialog(page)
    .getByRole('button', { name: /Remind me today/ })
    .click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toEqual(
    expect.arrayContaining([series, expect.objectContaining({ day: day(), start: null, alert: '12:01' })]),
  )
})

test('Retry of a missed work shortcut preserves newer edits in the task editor', async ({ page, planner }) => {
  const id = await task(planner, 'Expenses')
  await planner.op('add_to_day_list', { task_id: id, day: day(-2) })
  await openMissed(page)
  await button(row(page, 'Expenses'), 'Expenses').click()
  const title = dialog(page).getByLabel('Title', { exact: true })
  await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
  await button(dialog(page), 'Tomorrow').click()
  await expect(button(dialog(page), 'Retry')).toBeVisible()
  await title.fill('Expenses for January')
  await button(dialog(page), 'Retry').click()
  await expect.poll(() => plan(planner, id)).toMatchObject([{ day: day(1) }])
  await expect(dialog(page).locator('form')).toHaveAttribute('aria-busy', 'false')
  await expect(title).toHaveValue('Expenses for January')
  await button(dialog(page), 'Save').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await planner.state()).items.find((i) => i.id === id)).toMatchObject({
    title: 'Expenses for January',
    plans: [{ day: day(1) }],
  })
})

test('Retry preserves an overlapping schedule draft without applying it to the moved entry', async ({
  page,
  planner,
}) => {
  const id = await task(planner, 'Expenses')
  await planner.op('add_to_day_list', { task_id: id, day: day(-2) })
  await openMissed(page)
  await button(row(page, 'Expenses'), 'Expenses').click()
  let attempts = 0
  await page.route('**/api/batch', (route) => (++attempts <= 2 ? route.abort() : route.continue()))
  await button(dialog(page), 'Tomorrow').click()
  const retry = button(dialog(page), 'Retry')
  await expect(retry).toBeVisible()
  const date = dialog(page).getByLabel('Move to date')
  await date.fill(day(3))
  await retry.click()
  await expect(page.getByText(/Copy your new edits/)).toBeVisible()
  await expect(date).toHaveValue(day(3))
  await button(dialog(page), 'Save').click()
  await expect(page.getByText(/changed elsewhere/)).toBeVisible()
  expect(attempts).toBe(3)
  expect(await plan(planner, id)).toMatchObject([{ day: day(1) }])
})

test('Later today sets a reminder on an existing Day entry without reordering it', async ({ page, planner }) => {
  const id = await task(planner, 'Call studio')
  await planner.op('add_to_day_list', { task_id: id, day: day() })
  await planner.op('add_to_day_list', { task_id: await task(planner, 'Pay invoice'), day: day() })
  await showDay(page)
  const titles = page.locator('.agendaTask .listTitle')
  await expect(titles).toHaveText(['Call studio', 'Pay invoice'])
  await titles.first().click()
  await button(dialog(page), 'More options').click()
  await button(dialog(page), 'Later today').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(titles).toHaveText(['Call studio', 'Pay invoice'])
  expect(await plan(planner, id)).toMatchObject([{ day: day(), start: null, alert: '12:01' }])
})

test('confirming Next week cannot resend a failed Later today on the same draft', async ({ page, planner }) => {
  const id = await task(planner, 'Expenses', day(2))
  await planner.op('add_to_day_list', { task_id: id, day: day() })
  await page.clock.setFixedTime(new Date(day() + 'T10:00:00Z'))
  await page.reload()
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  await page.locator('.agendaTask .listTitle').click()
  await button(dialog(page), 'More options').click()
  let attempts = 0
  await page.route('**/api/batch', (route) => (++attempts <= 2 ? route.abort() : route.continue()))
  await button(dialog(page), 'Later today').click()
  await expect(button(dialog(page), 'Retry')).toBeVisible()
  await button(dialog(page), 'Next week').click()
  await button(dialog(page), 'Keep deadline and continue').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await plan(planner, id)).toMatchObject([{ day: day(7), start: null, alert: '' }])
  expect((await planner.state()).items[0].due).toBe(day(2))
})

test('missed work excludes settled Day dates but keeps session times and Edit available', async ({
  page,
  planner,
}) => {
  const today = Math.floor(Date.now() / 86400000)
  const tomorrow = iso(today + 1)
  const list_id = (await planner.state()).lists[0].id
  for (const title of ['Walk', 'Run']) {
    const { id } = await planner.op('create_task', {
      list_id,
      title,
      due: tomorrow,
      due_repeat: { every: 'weekly' },
    })
    const source = { task_id: id, day: iso(today - 1) }
    if (title === 'Walk') {
      const entry = await planner.op('add_to_day_list', source)
      await planner.op('set_reminder', {
        id: entry.id,
        expected_revision: entry.revision,
        source: 'plan',
        clock: '17:00',
      })
    } else await planner.op('schedule_session', { ...source, start: '08:00' })
    const item = (await planner.state()).items.find((i) => i.id === id)!
    await planner.op('complete_task', {
      id,
      expected_revision: item.revision,
      occurrence: tomorrow,
      completed_on: iso(today - 3),
    })
  }
  await page.reload()
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  await button(page, 'Missed (2)').click()
  for (const title of ['Walk', 'Run']) {
    await button(row(page, title), title).click()
    if (title === 'Run') await button(dialog(page), 'More options').click()
    const choice = button(dialog(page), 'Tomorrow')
    await expect(choice).toBeDisabled()
    await expect(choice).toHaveAccessibleDescription(/Already completed/)
    await expect(button(dialog(page), 'Today')).toBeEnabled()
    await button(dialog(page), 'Cancel').click()
  }
  await button(page, 'Plan multiple tasks').click()
  await dialog(page).getByLabel('Day list destination').selectOption(tomorrow)
  await expect(dialog(page).getByRole('checkbox', { name: 'Walk' })).toBeDisabled()
  await expect(dialog(page).getByRole('checkbox', { name: 'Run' })).toBeDisabled()
  await expect(button(dialog(page), 'Bring 0 to Tomorrow')).toBeDisabled()
  await button(dialog(page), 'Cancel').click()
  await reschedule(page, 'Run')
  const panel = dialog(page)
  await panel.getByLabel('Pick a date').fill(tomorrow)
  await expect(button(panel, 'Already completed')).toBeDisabled()
  await expect(button(panel, 'Edit')).toBeEnabled()
  await expect(panel.getByRole('button', { name: /Tomorrow at 8 AM/ })).toBeEnabled()
  await panel.getByLabel('Pick a date').fill(iso(today + 2))
  await expect(button(panel, 'Use date')).toBeEnabled()
})
