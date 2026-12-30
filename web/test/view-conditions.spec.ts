import type { Locator, Page } from '@playwright/test'
import { expect, test, chooseView, type Planner } from './fixture'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name)
const titles = (page: Page) => page.locator('.entries .listTitle')
const editor = (page: Page) => page.locator('.viewEditor')
const date = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)

async function seed(planner: Planner) {
  const list_id = (await planner.state()).lists[0].id
  const { id: tag } = await planner.op('create_tag', { name: 'home' })
  const add = async (title: string, args: Record<string, unknown> = {}) =>
    (await planner.op('create_task', { title, list_id, ...args })).id as string
  await add('Late report', { due: date(-2) })
  await add('Renew pass', { due: date(7) })
  await add('Far away', { due: date(8) })
  const rent = await add('Pay rent', { tags: [tag] })
  const { revision } = (await planner.state()).items.find((i) => i.id === rent)!
  await planner.op('set_due_date', {
    id: rent,
    expected_revision: revision,
    due: date(3),
    due_repeat: { every: 'monthly', day: Number(date(3).slice(8)) },
  })
  await add('Idle thought')
  const planned = await add('Planned today')
  await planner.op('add_to_day_list', { task_id: planned, day: date(0) })
  const stale = await add('Slipped')
  await planner.op('add_to_day_list', { task_id: stale, day: date(-1) })
  await planner.op('create_event', {
    title: 'Standup',
    list_id,
    day: date(-1),
    start: '09:00',
    repeat: 'daily',
  })
}

/** The rows on screen and the rows an agent reads through the same view. */
async function agree(page: Page, planner: Planner, view: string, expected: string[]) {
  await expect(titles(page)).toHaveText(expected)
  const { rows } = await planner.op('query_view', { view })
  expect(rows.map((r: { title: string }) => r.title)).toEqual(expected)
}

test('conditions combine with other filters, preview live and match agent queries', async ({
  page,
  planner,
}, info) => {
  await seed(planner)
  await button(page, 'Save a view').click()
  const form = editor(page)
  const count = form.getByRole('status')
  const days = form.getByLabel('Days until due')
  await form.getByLabel('View name').fill('Deadlines')
  await button(form, 'Everything except').click()
  await expect(count).toContainText('7 tasks · 1 event')
  await expect(days).toBeDisabled()
  await form.getByLabel('Due within', { exact: true }).check()
  await expect(days).toHaveValue('7')
  await expect(count).toContainText('2 tasks · 0 events')
  await form.getByLabel('Overdue').check()
  await expect(count).toContainText('3 tasks · 0 events')
  await expect(form.getByText('Either deadline matches.')).toBeVisible()
  await days.fill('8')
  await expect(count).toContainText('4 tasks · 0 events')
  for (const invalid of ['', '367', '-1', '1.5']) {
    await days.fill(invalid)
    await expect(form.getByText('Enter 0 to 366 days.')).toBeVisible()
    await expect(button(form, 'Save view')).toBeDisabled()
  }
  await days.fill('7')
  await form.getByText('Preview matches').click()
  await expect(form.locator('.viewPreview li')).toHaveText(['Late report', 'Renew pass', 'Pay rent'])
  await page.screenshot({ path: info.outputPath('conditions-desktop.png'), animations: 'disabled' })
  await button(form, 'Save view').click()
  await expect(page.locator('.activeView')).toHaveText('Deadlines')
  await agree(page, planner, 'Deadlines', ['Late report', 'Renew pass', 'Pay rent'])
  expect((await planner.state()).views[0]).toMatchObject({ overdue: true, due_within_days: 7, no_upcoming: false })

  await button(page, 'Edit Deadlines view').click()
  await expect(days).toHaveValue('7')
  await form.getByLabel('Untagged').check()
  await expect(button(form, 'Add tag to All of')).toBeDisabled()
  await expect(button(form, 'Add tag to None of')).toBeEnabled()
  await expect(count).toContainText('2 tasks · 0 events')
  await form.getByLabel('Untagged').uncheck()
  await button(form, 'Add tag to All of').click()
  await button(form, '#home').click()
  await expect(form.getByLabel('Untagged')).toBeDisabled()
  await form.getByLabel('Recurring').check()
  await button(form, 'Save view').click()
  await agree(page, planner, 'Deadlines', ['Pay rent'])
  await expect(button(page, 'Deadlines')).toHaveAttribute(
    'title',
    'All lists · #home · Overdue or due within 7 days · Recurring',
  )
  await button(page, 'Undo last change').click()
  await agree(page, planner, 'Deadlines', ['Late report', 'Renew pass', 'Pay rent'])
})

test('a view of unplanned work follows planning, filters the Day sections and says what it hides', async ({
  page,
  planner,
}, info) => {
  await seed(planner)
  await planner.op('create_view', { name: 'To plan', all_lists: true, no_upcoming: true })
  await chooseView(page, 'To plan')
  const idle = ['Late report', 'Renew pass', 'Far away', 'Pay rent', 'Idle thought', 'Slipped']
  await agree(page, planner, 'To plan', idle)
  await button(page, 'Add to Today · Idle thought').click()
  await expect(page.locator('.toast')).toHaveText(
    'Added to Today · Still in Inbox · Hidden by To plan because it has a plan',
  )
  await agree(
    page,
    planner,
    'To plan',
    idle.filter((t) => t !== 'Idle thought'),
  )
  // Completing work is no surprise, so the notice stays short.
  await button(page, 'Complete Far away').click()
  await expect(page.locator('.toast')).toHaveText('Task completed')
  await tab(page, 'Day').click()
  await expect(page.locator('.entryHint')).toHaveText('Will be hidden by To plan because it has a plan.')
  await button(page, 'Overdue (1)').click()
  await expect(page.locator('.planningRow .listTitle')).toHaveText(['Late report'])
  await button(page, 'Missed (1)').click()
  await expect(page.locator('.planningRow .listTitle')).toHaveText(['Late report', 'Slipped'])
  await tab(page, 'Calendar').click()
  await expect(page.getByRole('button', { name: /^Unscheduled \d+$/ })).toHaveText('Unscheduled3')
  await page.screenshot({ path: info.outputPath('to-plan-calendar.png'), animations: 'disabled' })
})

test('adding through a deadline view warns before saving and never invents a date', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 360, height: 760 })
  await planner.op('create_view', { name: 'This week', all_lists: true, due_within_days: 7 })
  await chooseView(page, 'This week')
  await page.keyboard.press('Escape')
  const hint = 'Will be hidden by This week because it isn’t due within 7 days.'
  await expect(page.locator('.entryHint')).toHaveText(hint)
  const quick = page.getByLabel('New task', { exact: true })
  await quick.fill('Buy milk')
  await quick.press('Enter')
  await expect(page.locator('.toast')).toHaveText('Added to Inbox · Unscheduled · Hidden by This week')
  await expect(titles(page)).toHaveCount(0)
  await expect(page.locator('.quietState')).toContainText('No tasks match This week.')
  await page.screenshot({ path: info.outputPath('hidden-phone.png'), animations: 'disabled' })
  const saved = (await planner.state()).items[0]
  expect(saved).toMatchObject({ title: 'Buy milk', due: null })
  await button(page, 'New item').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Post parcel')
  await expect(dialog.getByRole('status').filter({ hasText: hint })).toBeVisible()
  await dialog.getByLabel('Due date').fill(date(2))
  await expect(dialog.getByText(hint)).toHaveCount(0)
  await button(dialog, 'Add').click()
  await expect(titles(page)).toHaveText(['Post parcel'])
})

test('a due view changes at midnight in the Planner zone without a save', async ({ page, planner }, info) => {
  await seed(planner)
  await planner.op('create_view', { name: 'Week ahead', all_lists: true, due_within_days: 7 })
  await chooseView(page, 'Week ahead')
  await expect(titles(page)).toHaveText(['Renew pass', 'Pay rent'])
  await page.clock.install({ time: new Date(date(0) + 'T23:58:30Z') })
  await page.reload()
  await expect(titles(page)).toHaveText(['Renew pass', 'Pay rent'])
  await page.clock.runFor(2 * 60000)
  await expect(titles(page)).toHaveText(['Renew pass', 'Far away', 'Pay rent'])
  await page.setViewportSize({ width: 320, height: 640 })
  await button(page, 'Toggle sidebar').click()
  await button(page, 'Edit Week ahead view').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Days until due').scrollIntoViewIfNeeded()
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
  // The label stays on one line beside its number.
  const label = (await dialog.locator('.dueWithin label').boundingBox())!
  const input = (await dialog.getByLabel('Days until due').boundingBox())!
  expect(label.x + label.width).toBeLessThanOrEqual(input.x)
  await dialog.locator('.viewConditions').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.screenshot({ path: info.outputPath('conditions-phone.png'), animations: 'disabled' })
})

test('an untagged view stays on through Lists shortcuts and saves', async ({ page, planner }) => {
  await seed(planner)
  await planner.op('create_view', { name: 'Loose ends', all_lists: true, untagged: true })
  await chooseView(page, 'Loose ends')
  const active = page.locator('.activeView')
  const side = page.getByRole('complementary')
  const rent = titles(page).filter({ hasText: 'Pay rent' })
  for (const [name, count] of [
    ['Unscheduled', 4],
    ['All tasks', 6],
    ['Inbox', 6],
  ] as const) {
    await button(side, name).click()
    await expect(active).toHaveText('Loose ends')
    await expect(titles(page)).toHaveCount(count)
    await expect(rent).toHaveCount(0)
  }
  await button(side, 'All tasks').click()
  await page.getByLabel('New task', { exact: true }).fill('Buy stamps')
  await page.keyboard.press('Enter')
  await expect(titles(page)).toHaveCount(7)
  await button(page, 'New task').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Post letter')
  await button(dialog, 'Add').click()
  await expect(titles(page).filter({ hasText: 'Post letter' })).toBeVisible()
  await titles(page).filter({ hasText: 'Buy stamps' }).click()
  await dialog.getByLabel('Title', { exact: true }).fill('Buy more stamps')
  await button(dialog, 'Save').click()
  await expect(titles(page).filter({ hasText: 'Buy more stamps' })).toBeVisible()
  await expect(active).toHaveText('Loose ends')
  await expect(rent).toHaveCount(0)
  // A tag this view can never show still opens in Everything.
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('#home')
  await page.getByRole('option', { name: /^#home/ }).click()
  await expect(active).toHaveCount(0)
  await expect(titles(page)).toHaveText(['Pay rent'])
})

test('turning on Untagged closes a picker for required tags', async ({ page, planner }) => {
  await seed(planner)
  await button(page, 'Save a view').click()
  const form = editor(page)
  await form.getByLabel('View name').fill('Loose ends')
  const untagged = form.getByLabel('Untagged')
  for (const group of ['All of', 'Any of']) {
    await button(form, 'Add tag to ' + group).click()
    const find = form.getByLabel('Find tag for ' + group)
    await find.fill('ho')
    await expect(button(form, '#home')).toBeVisible()
    await untagged.check()
    await expect(untagged).toBeFocused()
    await expect(find).toHaveCount(0)
    await expect(button(form, '#home')).toHaveCount(0)
    await expect(button(form, 'Save view')).toBeEnabled()
    await untagged.uncheck()
  }
  // Excluding a tag is compatible, so that picker stays open.
  await button(form, 'Add tag to None of').click()
  await untagged.check()
  await button(form, '#home').click()
  await button(form, 'Save view').click()
  await expect(page.locator('.activeView')).toHaveText('Loose ends')
  const [view] = (await planner.state()).views
  expect(view).toMatchObject({ untagged: true, tags_all: [], tags_any: [] })
})

test('a draft that drops a star or tag is warned before it leaves the view', async ({ page, planner }) => {
  const op = async (name: string) => (await planner.op('create_tag', { name })).id as string
  const [project, waiting] = [await op('Project'), await op('waiting')]
  await planner.op('create_view', { name: 'Replies', all_lists: true, tags_all: [project], tags_none: [waiting] })
  await planner.op('create_view', { name: 'Loose ends', all_lists: true, untagged: true })
  const dialog = page.getByRole('dialog')
  const hint = dialog.getByRole('status').filter({ hasText: 'Will be hidden' })
  const tags = dialog.getByRole('group', { name: 'Tags', exact: true })
  const search = tags.getByRole('searchbox')
  async function draft(view: string, title: string) {
    await chooseView(page, view)
    await button(page, 'New task').click()
    await dialog.getByLabel('Title', { exact: true }).fill(title)
    await expect(hint).toHaveCount(0)
  }
  await button(page, 'Focus').click()
  await draft('Everything', 'Plain')
  await button(dialog, 'Remove from Focus').click()
  await expect(hint).toHaveText('Will be hidden by Focus because it isn’t starred.')
  await button(dialog, 'Add to Focus').click()
  await expect(hint).toHaveCount(0)
  await button(dialog, 'Remove from Focus').click()
  await button(dialog, 'Add').click()
  await expect(page.locator('.toast')).toContainText('Hidden by Focus')

  await draft('Replies', 'Answer Sam')
  if (!(await tags.isVisible())) await button(dialog, 'More options').click()
  await button(tags, 'Remove #Project').click()
  await expect(hint).toHaveText('Will be hidden by Replies because it doesn’t have #Project.')
  await button(tags, 'Add tag').click()
  await search.fill('project, WAITING')
  await search.press('Enter')
  await expect(hint).toHaveText('Will be hidden by Replies because it has #waiting.')
  await button(tags, '#waiting').click()
  await expect(hint).toHaveCount(0)
  await button(dialog, 'Add').click()
  await expect(titles(page)).toHaveText(['Answer Sam'])

  await draft('Loose ends', 'Sort mail')
  if (!(await tags.isVisible())) await button(dialog, 'More options').click()
  await button(tags, 'Add tag').click()
  await search.fill('home')
  await search.press('Enter')
  await expect(hint).toHaveText('Will be hidden by Loose ends because it has a tag.')
  await button(tags, '#home').click()
  await expect(hint).toHaveCount(0)
  await button(dialog, 'Add').click()
  await expect(titles(page)).toHaveText(['Sort mail'])
  await button(page, 'Focus').click()
  await expect(titles(page)).toHaveText(['Plain', 'Sort mail'])
})

test('estimate conditions validate and switching to No estimate clears both saved bounds', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Call', estimate_minutes: 10 })
  await planner.op('create_task', { list_id, title: 'Plan', estimate_minutes: 30 })
  await planner.op('create_task', { list_id, title: 'Outline' })
  await planner.op('create_event', { list_id, title: 'Meeting', day: date(0), start: '10:00' })
  await button(page, 'Save a view').click()
  const form = editor(page)
  await form.getByLabel('View name').fill('Estimate check')
  await button(form, 'Everything except').click()
  const mode = form.getByRole('combobox', { name: 'Estimate', exact: true })
  const count = form.getByRole('status')
  await expect(count).toContainText('3 tasks · 1 event')
  await mode.selectOption('Has estimate')
  await expect(count).toContainText('2 tasks · 0 events')
  await mode.selectOption('At least')
  const minutes = form.getByLabel('Estimate in minutes', { exact: true })
  await minutes.fill('30')
  await expect(count).toContainText('1 task · 0 events')
  await mode.selectOption('Between')
  const min = form.getByLabel('Minimum estimate in minutes')
  const max = form.getByLabel('Maximum estimate in minutes')
  for (const value of ['', '0', '1.5', '1441']) {
    await min.fill(value)
    await expect(button(form, 'Save view')).toBeDisabled()
    await expect(form.getByRole('alert')).toContainText('1 to 1,440')
  }
  await min.fill('30')
  await max.fill('10')
  await expect(form.getByRole('alert')).toContainText('smaller estimate first')
  await expect(button(form, 'Save view')).toBeDisabled()
  await mode.selectOption('Exactly')
  await minutes.fill('10')
  await button(form, 'Save view').click()
  await agree(page, planner, 'Estimate check', ['Call'])
  await button(page, 'Edit Estimate check view').click()
  await expect(mode).toHaveValue('Exactly')
  await expect(minutes).toHaveValue('10')
  await mode.selectOption('No estimate')
  await expect(count).toContainText('1 task · 0 events')
  await button(form, 'Save view').click()
  await agree(page, planner, 'Estimate check', ['Outline'])
  expect((await planner.state()).views[0]).toMatchObject({
    no_estimate: true,
    min_estimate_minutes: null,
    max_estimate_minutes: null,
  })
  await button(page, 'Undo last change').click()
  await agree(page, planner, 'Estimate check', ['Call'])
})

test('switching estimate modes uses the matching bound and keeps the range', async ({ page, planner }) => {
  await planner.op('create_view', {
    name: 'Quick',
    all_lists: true,
    min_estimate_minutes: 5,
    max_estimate_minutes: 10,
  })
  await planner.op('create_view', { name: 'Estimated', all_lists: true, min_estimate_minutes: 1 })
  const form = editor(page)
  const mode = form.getByRole('combobox', { name: 'Estimate', exact: true })
  const minutes = form.getByLabel('Estimate in minutes', { exact: true })
  await button(page, 'Edit Quick view').click()
  await expect(mode).toHaveValue('Between')
  await mode.selectOption('At most')
  await expect(minutes).toHaveValue('10')
  await minutes.fill('12')
  await mode.selectOption('At least')
  await expect(minutes).toHaveValue('5')
  await mode.selectOption('Between')
  await expect(form.getByLabel('Maximum estimate in minutes')).toHaveValue('12')
  await button(form, 'Cancel').click()

  await button(page, 'Edit Estimated view').click()
  await expect(mode).toHaveValue('Has estimate')
  await mode.selectOption('At most')
  await expect(minutes).toHaveValue('15')
  await button(form, 'Save view').click()
  await expect
    .poll(async () => (await planner.state()).views.find((view) => view.name === 'Estimated'))
    .toMatchObject({
      min_estimate_minutes: null,
      max_estimate_minutes: 15,
    })
})

test('renaming a due suggestion checks the displayed date even with a future booking', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const { id } = await planner.op('create_task', { list_id, title: 'Call studio' })
  const { revision } = await planner.op('schedule_session', { task_id: id, day: date(2), start: '10:00' })
  await planner.op('set_due_date', { id, expected_revision: revision, due: date(0) })
  await planner.op('create_view', { name: 'No booking', all_lists: true, has_time_slot: false })
  await chooseView(page, 'No booking')
  await tab(page, 'Day').click()
  await button(page, 'Due today (1)').click()
  await button(page, 'Call studio').click()
  await page.getByLabel('Title', { exact: true }).fill('Call office')
  await button(page.getByRole('dialog'), 'Save').click()
  await expect(page.locator('.planningRow .listTitle')).toHaveText('Call office')
  await expect(page.locator('.toast')).toHaveText('Changes saved')
})

test('a saved time slot rule counts missed work and switches to each date in Day and Calendar', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const add = async (title: string) => (await planner.op('create_task', { title, list_id })).id
  const missed = await add('Missed call')
  await planner.op('schedule_session', { task_id: missed, day: date(-1), start: '09:00' })
  const later = await add('Booked tomorrow')
  await planner.op('add_to_day_list', { task_id: later, day: date(0) })
  await planner.op('schedule_session', { task_id: later, day: date(1), start: '08:00' })
  const both = await add('Lunch prep')
  await planner.op('add_to_day_list', { task_id: both, day: date(0) })
  await planner.op('schedule_session', { task_id: both, day: date(0), start: '12:00' })
  await planner.op('add_to_day_list', { task_id: await add('Missed errand'), day: date(-1) })
  await button(page, 'Save a view').click()
  const form = editor(page)
  await form.getByLabel('View name').fill('Bookings')
  await button(form, 'Everything except').click()
  const mode = form.getByRole('combobox', { name: 'Time slot', exact: true })
  await expect(mode).toHaveValue('any')
  await mode.selectOption({ label: 'Has time slot' })
  await expect(form.getByRole('status')).toContainText('3 tasks')
  await button(form, 'Save view').click()
  await agree(page, planner, 'Bookings', ['Missed call', 'Booked tomorrow', 'Lunch prep'])
  await tab(page, 'Day').click()
  await expect(mode).toHaveCount(0)
  await expect(page.locator('.agendaRow .agendaTitle')).toHaveText(['Lunch prep'])
  await expect(page.locator('.agendaTask')).toHaveCount(0)
  await button(page, 'Lunch prep').click()
  await page.getByLabel('Planned date').fill(date(1))
  await button(page.getByRole('dialog'), 'Save').click()
  await expect(page.locator('.toast')).toHaveText('Changes saved')
  await expect(button(page, 'Jump to today')).toHaveAttribute('aria-current', 'date')
  await expect(page.locator('.agendaRow')).toHaveCount(0)
  await button(page, 'Undo last change').click()
  await expect(page.locator('.agendaTitle')).toHaveText('Lunch prep')
  await button(page, 'Missed (1)').click()
  await expect(page.locator('.planningRow .listTitle')).toHaveText(['Missed call'])
  await tab(page, 'Calendar').click()
  await expect(page.locator('.blockItem').filter({ hasText: 'Lunch prep' })).toHaveCount(1)
  await button(page, 'Edit Bookings view').click()
  await expect(mode).toHaveValue('timed')
  await mode.selectOption({ label: 'No time slot' })
  await button(form, 'Save view').click()
  await expect(page.locator('.blockItem')).toHaveCount(0)
  await tab(page, 'Day').click()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Booked tomorrow'])
  await expect(page.locator('.agendaRow')).toHaveCount(0)
  await expect(page.locator('.planningRow .listTitle')).toHaveText(['Missed errand'])
  await tab(page, 'Lists').click()
  await agree(page, planner, 'Bookings', ['Missed errand'])
  await page.reload()
  await agree(page, planner, 'Bookings', ['Missed errand'])
  await button(page, 'Edit Bookings view').click()
  await expect(mode).toHaveValue('untimed')
  await mode.selectOption({ label: 'Any' })
  await button(form, 'Save view').click()
  await agree(page, planner, 'Bookings', ['Missed call', 'Booked tomorrow', 'Lunch prep', 'Missed errand'])
  expect((await planner.state()).views[0]).toMatchObject({ has_time_slot: null })
})
