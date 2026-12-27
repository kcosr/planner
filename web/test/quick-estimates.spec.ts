import type { Locator, Page } from '@playwright/test'
import { chooseView, expect, type Planner } from './fixture'
import { test } from './phone'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const editor = (page: Page) => page.getByRole('region', { name: 'Edit estimates' })
const field = (page: Page, title: string) =>
  editor(page).getByRole('textbox', { name: title + ', minutes', exact: true })
const star = (page: Page, title: string) => button(editor(page), 'Focus · ' + title)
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

test('Focus saves immediately without sending draft minutes or moving the active field', async ({
  page,
  planner,
}) => {
  const [read] = await seed(planner, [['Read', 30], ['Call']])
  await expect(page.locator('.listTask')).toHaveCount(2)
  await button(page, 'Edit estimates').click()
  const call = field(page, 'Call')
  await field(page, 'Read').fill('45')
  await call.fill('17')
  await call.selectText()
  const focus = star(page, 'Read')
  await expect(focus).toHaveAttribute('aria-pressed', 'false')
  let resume!: () => void
  const held = new Promise<void>((resolve) => (resume = resolve))
  await page.route(
    '**/api/batch',
    async (route) => {
      await held
      await route.continue()
    },
    { times: 1 },
  )
  const request = page.waitForRequest('**/api/batch')
  await focus.click()
  try {
    expect((await request).postDataJSON().steps).toEqual([
      { name: 'set_starred', arguments: { id: read.id, expected_revision: read.revision, starred: true } },
    ])
    await expect(focus).toHaveAttribute('aria-pressed', 'true')
    await expect(call).toBeFocused()
    await page.keyboard.type('12')
    await expect(call).toHaveValue('12')
    await expect(button(editor(page), 'Save')).toBeDisabled()
  } finally {
    resume()
  }
  await expect(page.locator('.estimateNotice')).toHaveText('Read added to Focus')
  await expect(call).toBeFocused()
  expect((await planner.state()).items[0]).toMatchObject({ focus: true, estimate_minutes: 30 })
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  expect(await estimates(planner)).toEqual([45, 12])
  await button(page, 'Undo last change').click()
  await expect.poll(() => estimates(planner)).toEqual([30, undefined])
  expect((await planner.state()).items[0].focus).toBe(true)
})

test('unstarring in Focus keeps the rows and discard only drops estimate changes', async ({ page, planner }) => {
  const tasks = await seed(planner, [['First'], ['Second']])
  for (const { id, revision } of tasks)
    await planner.op('set_starred', { id, expected_revision: revision, starred: true })
  await chooseView(page, 'Focus')
  await expect(page.locator('.entries .listTitle')).toHaveText(['First', 'Second'])
  await button(page, 'Edit estimates').click()
  const first = field(page, 'First')
  await expect(first).toBeFocused()
  await first.press('Alt+Enter')
  await expect(star(page, 'First')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.estimateNotice')).toHaveText('First removed from Focus')
  await expect(first).toBeFocused()
  await expect(button(editor(page), 'Save')).toBeDisabled()
  await expect(editor(page).locator('.estimateName')).toHaveText(['First', 'Second'])
  await first.fill('15')
  await button(editor(page), 'Cancel').click()
  await button(page, 'Discard changes').click()
  await expect(page.locator('.entries .listTitle')).toHaveText(['Second'])
  const saved = await planner.state()
  expect(saved.items.map((i) => i.focus)).toEqual([false, true])
  expect(saved.items[0].estimate_minutes).toBeUndefined()
})

test('a refused star restores the saved state and preserves the draft', async ({ page, planner }) => {
  await seed(planner, [['Write']])
  await expect(page.locator('.listTask')).toHaveCount(1)
  await button(page, 'Edit estimates').click()
  await field(page, 'Write').fill('12')
  await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
  const focus = star(page, 'Write')
  await focus.click()
  await expect(page.locator('.plannerFault')).toBeVisible()
  await expect(focus).toHaveAttribute('aria-pressed', 'false')
  await expect(field(page, 'Write')).toHaveValue('12')
  let resume!: () => void
  const held = new Promise<void>((resolve) => (resume = resolve))
  await page.route(
    '**/api/batch',
    async (route) => {
      await held
      await route.continue()
    },
    { times: 1 },
  )
  await button(page.locator('.plannerFault'), 'Retry').click()
  try {
    await expect(focus).toHaveAttribute('aria-pressed', 'true')
    await field(page, 'Write').fill('25')
    await expect(field(page, 'Write')).toBeFocused()
  } finally {
    resume()
  }
  await expect(field(page, 'Write')).toHaveValue('25')
  await expect(button(editor(page), 'Save')).toBeEnabled()
  expect((await planner.state()).items[0].estimate_minutes).toBeUndefined()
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
  const stars = star(page, 'Review')
  await expect(stars).toHaveCount(2)
  await expect(star(page, 'Dentist')).toHaveCount(0)
  await stars.last().click()
  for (const row of [stars.first(), stars.last()]) await expect(row).toHaveAttribute('aria-pressed', 'true')
  await expect(field(page, 'Review')).toBeFocused()
  await expect(stars.first()).toBeEnabled()
  await page.clock.runFor(2 * 60000)
  await expect(repeat).toContainText('90 min')
  await expect(total(page)).toHaveText('1h 45m')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  await expect(button(page, 'Edit estimates')).toBeDisabled()
  const saved = (await planner.state()).items.find((i) => i.id === review.id)!
  expect(saved.estimate_minutes).toBe(90)
  expect(saved.focus).toBe(true)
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
  await expect(star(page, 'Call')).toBeDisabled()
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

  test('a live star change and a tap keep the phone selection and do not dirty minutes', async ({
    page,
    planner,
  }) => {
    const [task] = await seed(planner, [
      ['Read', 30],
      ['Call', 15],
    ])
    await expect(page.locator('.listTask')).toHaveCount(2)
    await button(page, 'Edit estimates').tap()
    const call = field(page, 'Call')
    await call.tap()
    const focus = star(page, 'Read')
    await planner.op('set_starred', { id: task.id, expected_revision: task.revision, starred: true })
    await expect(focus).toHaveAttribute('aria-pressed', 'true')
    await focus.tap()
    await expect(focus).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.estimateNotice')).toHaveText('Read removed from Focus')
    await expect(call).toBeFocused()
    expect(await call.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([
      0, 2,
    ])
    await expect(button(editor(page), 'Save')).toBeDisabled()
    await button(editor(page), 'Cancel').tap()
    await expect(editor(page)).toHaveCount(0)
    expect((await planner.state()).items[0]).toMatchObject({ focus: false, estimate_minutes: 30 })
  })

  test('offline stars save locally, stay left of minutes and leave the next preset ready', async ({
    phone,
    planner,
  }, info) => {
    await seed(planner, [['Read'], ['Call'], ['Write']])
    await phone.open(true)
    const page = phone.page
    await button(page, 'Edit estimates').tap()
    const selected = editor(page).locator('.estimateRow[data-selected="true"]')
    const read = star(page, 'Read')
    const call = field(page, 'Call')
    await button(editor(page), '10 minutes').tap()
    await expect(selected).toContainText('Call')
    const box = (await read.boundingBox())!
    const minutes = (await field(page, 'Read').boundingBox())!
    expect(box.x + box.width).toBeLessThan(minutes.x)
    expect(box.width).toBeGreaterThanOrEqual(40)
    const before = await call.boundingBox()
    await read.tap()
    await expect(read).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.estimateNotice')).toHaveText('Read added to Focus')
    expect(phone.status.pending).toBe(1)
    await expect(selected).toContainText('Call')
    await expect(editor(page).locator('input:focus')).toHaveCount(0)
    expect(await call.boundingBox()).toEqual(before)
    await page.screenshot({ path: info.outputPath('focus-phone.png'), animations: 'disabled' })
    await button(editor(page), '15 minutes').tap()
    await expect(call).toHaveValue('15')
    await expect(selected).toContainText('Write')
    await button(editor(page), 'Cancel').tap()
    await button(page, 'Discard changes').tap()
    await phone.settleLostReply()
    const saved = await planner.state()
    expect(saved.items.map((i) => i.focus)).toEqual([true, false, false])
    expect(saved.items.every((i) => i.estimate_minutes === undefined)).toBe(true)
  })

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

test('rapid stars finish in order before a quick add after Cancel', async ({ page, planner }) => {
  await seed(planner, [['Read'], ['Call'], ['Write']])
  await expect(page.locator('.listTask')).toHaveCount(3)
  await button(page, 'Edit estimates').click()
  const read = star(page, 'Read')
  const call = star(page, 'Call')
  let resume!: () => void
  const held = new Promise<void>((resolve) => (resume = resolve))
  const requests: (boolean | string)[] = []
  await page.route('**/api/batch', async (route) => {
    const [step] = route.request().postDataJSON().steps
    requests.push(step.name === 'set_starred' ? step.arguments.starred : step.name)
    await held
    await route.continue()
  })
  try {
    await read.click()
    await call.click()
    await read.click()
    await expect(read).toHaveAttribute('aria-pressed', 'false')
    await expect(call).toHaveAttribute('aria-pressed', 'true')
    await button(editor(page), 'Cancel').click()
    await expect(editor(page)).toHaveCount(0)
    const quick = page.getByRole('textbox', { name: 'New task', exact: true })
    await quick.fill('Quick add')
    await quick.press('Enter')
  } finally {
    resume()
  }
  await expect
    .poll(async () => (await planner.state()).items.map((i) => i.focus))
    .toEqual([false, true, false, false])
  expect(requests).toEqual([true, true, false, 'create_task'])
})

test('a committed star survives lost replies and saving the estimate', async ({ page, planner }) => {
  await seed(planner, [['Read']])
  await expect(page.locator('.listTask')).toHaveCount(1)
  await button(page, 'Edit estimates').click()
  await field(page, 'Read').fill('15')
  const sent: string[] = []
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postData()!)
    if (sent.length > 2) return route.continue()
    await route.fetch()
    await route.abort()
  })
  await star(page, 'Read').click()
  await expect(page.locator('.plannerFault')).toBeVisible()
  await expect(star(page, 'Read')).toHaveAttribute('aria-pressed', 'true')
  await button(editor(page), 'Save').click()
  await expect(editor(page)).toHaveCount(0)
  expect(sent).toHaveLength(3)
  expect(sent[0]).toEqual(sent[1])
  expect((await planner.state()).items[0]).toMatchObject({ focus: true, estimate_minutes: 15 })
})

test('Retry confirms the lost star response before sending later taps', async ({ page, planner }) => {
  await seed(planner, [['Read'], ['Call']])
  await expect(page.locator('.listTask')).toHaveCount(2)
  await button(page, 'Edit estimates').click()
  let resume!: () => void
  const held = new Promise<void>((resolve) => (resume = resolve))
  const sent: string[] = []
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postData()!)
    if (sent.length > 2) return route.continue()
    await held
    await route.fetch()
    await route.abort()
  })
  try {
    await star(page, 'Read').click()
    await star(page, 'Call').click()
  } finally {
    resume()
  }
  await button(page.locator('.plannerFault'), 'Retry').click()
  await expect(page.locator('.estimateNotice')).toHaveText('Call added to Focus')
  expect(sent).toHaveLength(4)
  expect(sent.slice(0, 3)).toEqual([sent[0], sent[0], sent[0]])
  expect((await planner.state()).items.map((i) => i.focus)).toEqual([true, true])
})
