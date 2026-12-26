import type { Locator, Page } from '@playwright/test'
import { expect, type Planner } from './fixture'
import { test } from './phone'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const editor = (page: Page) => page.getByRole('region', { name: 'Edit estimates' })
const field = (page: Page, title: string) =>
  editor(page).getByRole('textbox', { name: title + ', minutes', exact: true })
const total = (page: Page) => editor(page).getByLabel('Total estimated time')
const estimates = async (planner: Planner) => (await planner.state()).items.map((i) => i.estimate_minutes)

async function seed(planner: Planner, tasks: [string, number?][]) {
  const list_id = (await planner.state()).lists[0].id
  for (const [title, estimate_minutes] of tasks)
    await planner.op('create_task', { list_id, title, estimate_minutes })
  return (await planner.state()).items
}

test('Lists keeps the filtered order and saves only changed estimates in one undoable batch', async ({
  page,
  planner,
}, info) => {
  const tasks = await seed(planner, [['Stage notes', 45], ['Pack', 20], ['Audit notes', 30], ['Post notes']])
  await button(page, 'Inbox').click()
  await button(page, 'Sort tasks').click()
  await page.getByRole('menuitemradio', { name: 'Title', exact: true }).click()
  const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
  await filter.fill('unmatched')
  await expect(button(page, 'Edit estimates')).toBeDisabled()
  await filter.fill('notes')
  const rows = page.locator('.entries .listTitle')
  const order = ['Audit notes', 'Post notes', 'Stage notes']
  await expect(rows).toHaveText(order)
  await button(page, 'Edit estimates').click()
  const [audit, post, stage] = order.map((title) => field(page, title))
  await expect(editor(page).getByRole('textbox')).toHaveCount(3)
  await expect(editor(page).getByText('Inbox', { exact: true })).toHaveCount(1)
  await expect(post).toBeFocused()
  await editor(page).getByText('Stage notes', { exact: true }).click()
  await expect(stage).toBeFocused()
  await expect(button(editor(page), 'Next task')).toBeDisabled()
  await expect(total(page)).toHaveText('1h 15m')
  for (const value of ['0', '2.5', '1441']) {
    await post.fill(value)
    await expect(button(editor(page), 'Save')).toBeDisabled()
  }
  await post.fill('33')
  await page.keyboard.press('Enter')
  await expect(stage).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(stage).toBeFocused()
  await page.keyboard.press('Shift+Enter')
  await expect(post).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(audit).toBeFocused()
  await page.keyboard.press('Backspace')
  await expect(audit).toHaveValue('')
  await page.keyboard.press('Tab')
  await expect(post).toBeFocused()
  await expect(total(page)).toHaveText('1h 18m')
  await page.screenshot({ path: info.outputPath('estimates-desktop.png'), animations: 'disabled' })
  const request = page.waitForRequest('**/api/batch')
  await page.keyboard.press('Control+Enter')
  expect((await request).postDataJSON().steps).toHaveLength(2)
  await expect(editor(page)).toHaveCount(0)
  await expect(rows).toHaveText(order)
  expect(await estimates(planner)).toEqual([45, 20, undefined, 33])

  // Undo from a control outside the fields must not revert the previous save.
  await button(page, 'Edit estimates').click()
  await button(editor(page), '15 minutes').click()
  await button(editor(page), 'Cancel').focus()
  await page.keyboard.press('Control+z')
  await page.goBack()
  await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard changes').click()
  await expect(rows).toHaveText(order)
  expect(await estimates(planner)).toEqual([45, 20, undefined, 33])
  await button(page, 'Undo last change').click()
  await expect.poll(() => estimates(planner)).toEqual(tasks.map((i) => i.estimate_minutes))
})

test('Day keeps its scope across midnight and counts each task once without changing sessions', async ({
  page,
  planner,
}) => {
  const day = new Date().toISOString().slice(0, 10)
  const [read, review] = await seed(planner, [['Read'], ['Review', 30]])
  const list_id = read.list
  await planner.op('add_to_day_list', { task_id: read.id, day })
  for (const start of ['09:00', '13:00'])
    await planner.op('schedule_session', { task_id: review.id, day, start, minutes: 45 })
  await planner.op('create_event', { list_id, title: 'Dentist', day, start: '11:00' })
  await planner.op('create_task', { list_id, title: 'Due only', due: day, estimate_minutes: 5 })
  await page.clock.install({ time: new Date(day + 'T23:58:30Z') })
  await page.reload()
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  await button(page, 'Due today (1)').click()
  await expect(page.locator('.planningRow')).toContainText('Due only')
  await button(page, 'Edit estimates').click()
  await expect(page.locator('.planningRow')).toBeHidden()
  await expect(editor(page)).toContainText('Dentist')
  await expect(editor(page).getByRole('textbox')).toHaveCount(2)
  await expect(total(page)).toHaveText('30m')
  await field(page, 'Read').fill('15')
  const repeat = button(editor(page), 'Jump to estimate for Review')
  await field(page, 'Review').fill('1.5')
  await expect(repeat).toContainText('Invalid estimate')
  await repeat.click()
  await expect(field(page, 'Review')).toBeFocused()
  await field(page, 'Review').fill('90')
  await page.clock.runFor(2 * 60000)
  await expect(repeat).toContainText('90 min')
  await expect(total(page)).toHaveText('1h 45m')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  await expect(button(page, 'Edit estimates')).toBeDisabled()
  const saved = (await planner.state()).items.find((i) => i.id === review.id)!
  expect(saved.estimate_minutes).toBe(90)
  expect(saved.plans.map((p) => p.minutes)).toEqual([45, 45])
})

test('concurrent estimate edits need an explicit choice while other task edits survive', async ({
  page,
  planner,
}) => {
  const [a, b, c] = await seed(planner, [['Read', 10], ['Call'], ['Write']])
  await expect(page.locator('.listTask')).toHaveCount(3)
  await button(page, 'Edit estimates').click()
  for (const task of [a, b, c]) await field(page, task.title).fill('25')
  await planner.op('update_task', { id: c.id, expected_revision: c.revision, notes: 'Added elsewhere' })
  for (const task of [a, b])
    await planner.op('update_task', { id: task.id, expected_revision: task.revision, estimate_minutes: 45 })
  await expect(button(editor(page), 'Review Call')).toBeVisible()
  await expect(button(editor(page), 'Save')).toBeDisabled()
  await expect(field(page, 'Read')).toHaveValue('25')
  await button(editor(page), 'Review Read').click()
  await button(page, 'Keep mine').click()
  await button(editor(page), 'Review Call').click()
  await button(page, 'Use saved').click()
  await expect(field(page, 'Call')).toHaveValue('45')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([
    { estimate_minutes: 25 },
    { estimate_minutes: 45 },
    { estimate_minutes: 25, notes: 'Added elsewhere' },
  ])
})

test('removing a deleted task from the draft leaves the other edits intact', async ({ page, planner }) => {
  const [a] = await seed(planner, [['Read'], ['Call']])
  await button(page, 'Edit estimates').click()
  await field(page, 'Read').fill('25')
  await field(page, 'Call').fill('30')
  await planner.op('delete_task', { id: a.id, expected_revision: a.revision })
  await button(editor(page), 'Review Read').click()
  await button(page, 'Remove from draft').click()
  await expect(field(page, 'Read')).toHaveCount(0)
  await expect(total(page)).toHaveText('30m')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  expect(await estimates(planner)).toEqual([30])
})

test('Retry after lost replies confirms the original batch exactly once', async ({ page, planner }) => {
  await seed(planner, [['Read'], ['Call']])
  await expect(page.locator('.listTask')).toHaveCount(2)
  await button(page, 'Edit estimates').click()
  await field(page, 'Read').fill('15')
  await field(page, 'Call').fill('60')
  const sent: string[] = []
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postData()!)
    if (sent.length > 2) return route.continue()
    await route.fetch()
    await route.abort()
  })
  await button(editor(page), 'Save').click()
  const retry = button(editor(page), 'Retry save')
  await expect(field(page, 'Call')).toBeDisabled()
  await expect(retry).toBeVisible()
  const saved = await planner.state()
  await retry.click()
  await expect(editor(page)).toHaveCount(0)
  expect(sent).toEqual([sent[0], sent[0], sent[0]])
  expect((await planner.state()).seq).toBe(saved.seq)
  expect(await estimates(planner)).toEqual([15, 60])
})

test.describe('Phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 384, height: 760 } })

  test('presets and Clear advance without reopening the keyboard, Back guards the offline draft', async ({
    phone,
    planner,
  }, info) => {
    await seed(planner, [['Read'], ['Call', 60], ['Write', 30], ['Pack']])
    await phone.open(true)
    const page = phone.page
    const selected = editor(page).locator('.estimateRow[data-selected="true"]')
    const focused = editor(page).locator('input:focus')
    await button(page, 'Edit estimates').tap()
    await expect(selected).toContainText('Read')
    await expect(focused).toHaveCount(0)
    const choices = editor(page).getByRole('group', { name: 'Quick estimates in minutes' })
    await expect(choices.getByRole('button')).toHaveText(['1m', '5m', '10m', '15m', '30m', '60m'])
    await button(choices, '1 minute').tap()
    await expect(field(page, 'Read')).toHaveValue('1')
    await expect(selected).toContainText('Call')
    await expect(focused).toHaveCount(0)
    const call = field(page, 'Call')
    await call.tap()
    await expect(call).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(field(page, 'Write')).toBeFocused()
    await editor(page).getByText('Call', { exact: true }).tap()
    await expect(focused).toHaveCount(0)
    // Hiding a software keyboard can leave its field focused in the WebView.
    await call.tap()
    await page.setViewportSize({ width: 384, height: 405 })
    await expect(call).toBeFocused()
    await expect(call).toBeInViewport({ ratio: 1 })
    await expect(button(editor(page), 'Clear estimate')).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 384, height: 760 })
    await button(editor(page), 'Next task').tap()
    await expect(selected).toContainText('Write')
    await expect(focused).toHaveCount(0)
    await button(editor(page), 'Previous task').tap()
    await expect(selected).toContainText('Call')
    await expect(focused).toHaveCount(0)
    await call.tap()
    await button(editor(page), 'Clear estimate').tap()
    await expect(call).toHaveValue('')
    await expect(selected).toContainText('Write')
    await expect(focused).toHaveCount(0)
    await button(choices, '10 minutes').tap()
    await expect(field(page, 'Write')).toHaveValue('10')
    await expect(selected).toContainText('Pack')
    await expect(focused).toHaveCount(0)
    await button(editor(page), 'Jump to next missing estimate').tap()
    await expect(selected).toContainText('Call')
    await page.screenshot({ path: info.outputPath('estimates-phone.png'), animations: 'disabled' })
    await page.keyboard.press('Control+k')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await page.evaluate(() => window.plannerBack?.())).toBe(true)
    const discard = page.getByRole('dialog', { name: 'Discard changes?' })
    await button(discard, 'Cancel').tap()
    await expect(call).toHaveValue('')
    expect(phone.status.pending).toBe(0)
    await button(editor(page), 'Save').tap()
    await expect(editor(page)).toHaveCount(0)
    expect(phone.status.pending).toBe(1)
    await phone.settleLostReply()
    expect(await estimates(planner)).toEqual([1, undefined, 10, undefined])
  })
})
