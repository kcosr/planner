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

test('a view of unplanned work follows planning, drives attention and says what it hides', async ({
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
  await button(page, '1 overdue 1 unfinished').click()
  await expect(page.getByRole('dialog')).toContainText('Late report')
  await expect(page.getByRole('dialog')).toContainText('Slipped')
  await page.keyboard.press('Escape')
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
