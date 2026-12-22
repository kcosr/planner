import type { Page } from '@playwright/test'
import type { Snapshot } from '../src/store'
import { expect, type Planner } from './fixture'
import { test, type Phone } from './phone'

const day = 86400000
const date = (n: number) => new Date(Date.now() + n * day).toISOString().slice(0, 10)
const button = (p: Page, name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' })
const dialog = (p: Page) => p.getByRole('dialog').last()
// The phone numbers its own versions, so compare everything else.
const agree = async (phone: Phone, planner: Planner) => {
  const plain = (items: Snapshot['items']) =>
    items.map((i) => ({ ...i, revision: 0, plans: i.plans.map((p) => ({ ...p, revision: 0 })) }))
  expect(plain(phone.snapshot.items)).toEqual(plain((await planner.state()).items))
}
const only = async (planner: Planner) => (await planner.state()).items[0]
const filter = async (planner: Planner, due: string, days = 90) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', {
    title: 'Replace water filter',
    list_id,
    due,
    due_repeat: { every: 'after_completion', days },
  })
}
const complete = async (phone: Phone) => {
  await button(phone.page, 'Complete Replace water filter').click()
  await expect.poll(() => phone.snapshot.items[0].completions).toHaveLength(1)
}

test('an offline completion keeps the day the work was done through a late delivery', async ({
  phone,
  planner,
  page,
}) => {
  await filter(planner, date(-3))
  phone.now = Date.now() - 2 * day
  await phone.open(true)
  const p = phone.page
  await complete(phone)
  await expect(p.locator('.toast-region').last()).toContainText('Completed · Next due')
  const entry = { due: date(-3), completed_on: date(-2), next_due: date(88) }
  expect(phone.snapshot.items[0]).toMatchObject({ done: false, due: date(88), completions: [entry] })
  expect((await only(planner)).completions).toEqual([])

  // The phone restarts and reconnects two days later.
  await p.reload()
  await phone.tick(Date.now())
  await phone.settleLostReply()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
  const item = await only(planner)
  expect(item).toMatchObject({ done: false, due: date(88), completions: [entry] })
  await agree(phone, planner)
  await expect(page.locator('.dueText')).not.toHaveClass(/overdue/)
  await page.locator('.listTitle').click()
  await dialog(page).locator('.completionHistory summary').click()
  await expect(dialog(page).locator('.completionHistory li')).toContainText('1 day late')

  // Undo after delivery restores the deadline on both devices.
  await button(p, 'Undo last change').click()
  await expect.poll(() => phone.snapshot.items[0]).toMatchObject({ due: date(-3), completions: [] })
  await phone.settleLostReply()
  expect(await only(planner)).toMatchObject({ due: date(-3), completions: [] })
  expect(phone.network).toEqual([])
})

test('completing the same deadline on two devices counts once and other dates are reviewed', async ({
  phone,
  planner,
}, info) => {
  await filter(planner, date(-3))
  phone.now = Date.now() - 2 * day
  const p = phone.page
  await p.setViewportSize({ width: 360, height: 720 })
  await phone.open(true)
  await complete(phone)
  const { id, revision } = await only(planner)
  await planner.op('complete_task', { id, expected_revision: revision, completed_on: date(-1) })
  await phone.tick(Date.now())
  await phone.pull()
  expect(phone.status.conflicts).toHaveLength(1)
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  await expect(review).toContainText('Completion history')
  await expect(review.locator('.syncVersions')).toContainText('Completed ' + date(-2) + ' · Due ' + date(-3))
  await expect(review.locator('.syncVersions')).toContainText('Completed ' + date(-1) + ' · Due ' + date(-3))
  await p.screenshot({ path: info.outputPath('review-360.png'), animations: 'disabled' })
  await review.getByRole('radio', { name: /Use this phone/ }).check()
  await review.getByRole('button', { name: 'Apply choice' }).click()
  await expect(review).toHaveCount(0)
  await phone.settleLostReply()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
  const item = await only(planner)
  expect(item.due).toBe(date(88))
  expect(item.completions).toEqual([expect.objectContaining({ due: date(-3), completed_on: date(-2) })])
  await agree(phone, planner)

  // The same date on both devices is one completion with nothing to decide.
  await p.keyboard.press('Escape')
  await phone.tick(Date.now())
  await planner.op('set_due_date', { id, expected_revision: item.revision, due: date(0) })
  await phone.pull()
  await button(p, 'Complete Replace water filter').click()
  await expect.poll(() => phone.snapshot.items[0].completions).toHaveLength(2)
  await planner.op('complete_task', { id, expected_revision: (await only(planner)).revision })
  await phone.pull()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
  expect((await only(planner)).completions).toHaveLength(2)
  await agree(phone, planner)
  expect(phone.network).toEqual([])
})

test('a phone-only plan completes, corrects and undoes a repeating deadline across restarts', async ({
  phone,
}) => {
  phone.now = Date.now()
  await phone.open()
  const p = phone.page
  const entry = p.getByRole('textbox', { name: 'New task', exact: true })
  await entry.fill('Replace water filter')
  await entry.press('Enter')
  await p.locator('.listTitle').click()
  await dialog(p).getByLabel('Due date').fill(date(0))
  await dialog(p).getByLabel('Repeat deadline').selectOption('after_completion')
  await dialog(p).getByLabel('Days after completion').fill('90')
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(p)).toHaveCount(0)
  await complete(phone)
  expect(phone.snapshot.items[0]).toMatchObject({ done: false, due: date(90) })
  await p.reload()
  await p.locator('.listTitle').click()
  await dialog(p).locator('.completionHistory summary').click()
  await button(p, /^Change completion date/).click()
  await dialog(p).getByLabel('Completed on').fill(date(-4))
  await button(p, 'Change date').click()
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect
    .poll(() => phone.snapshot.items[0])
    .toMatchObject({
      due: date(86),
      completions: [{ due: date(0), completed_on: date(-4), next_due: date(86) }],
    })
  await p.reload()
  await button(p, 'Undo last change').click()
  await expect
    .poll(() => phone.snapshot.items[0])
    .toMatchObject({
      due: date(90),
      completions: [{ completed_on: date(0) }],
    })
  expect(phone.network).toEqual([])
})

test('correcting a completion the desktop removed offers only choices that work', async ({
  phone,
  planner,
}, info) => {
  await filter(planner, date(-3))
  const { id, revision } = await only(planner)
  await planner.op('complete_task', { id, expected_revision: revision, completed_on: date(-3) })
  const p = phone.page
  await p.setViewportSize({ width: 360, height: 720 })
  phone.now = Date.now()
  await phone.open(true)
  await p.locator('.listTitle').click()
  await dialog(p).locator('.completionHistory summary').click()
  await button(p, /^Change completion date/).click()
  await dialog(p).getByLabel('Completed on').fill(date(-5))
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(p)).toHaveCount(0)
  const item = await only(planner)
  const [{ id: completion_id }] = item.completions
  await planner.op('delete_completion', { id, expected_revision: item.revision, completion_id })
  await phone.pull()
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  await expect(review).toContainText('The server removed a completion that this change corrects.')
  await expect(review.getByRole('radio')).toHaveCount(2)
  await review.getByRole('radio', { name: /Save a copy/ }).check()
  await review.getByRole('button', { name: 'Apply choice' }).scrollIntoViewIfNeeded()
  await p.screenshot({ path: info.outputPath('removed-360.png'), animations: 'disabled' })
  await review.getByRole('button', { name: 'Apply choice' }).click()
  await expect(review).toHaveCount(0)
  await phone.settleLostReply()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
  const { items } = await planner.state()
  expect(items).toHaveLength(2)
  expect(items.find((i: { id: string }) => i.id === id)).toMatchObject({ due: date(87), completions: [] })
  expect(items.find((i: { id: string }) => i.id !== id)).toMatchObject({
    due: date(85),
    completions: [{ due: date(-3), completed_on: date(-5) }],
  })
  await agree(phone, planner)
})

test('the same dates reached in a different order are compared by the deadline they led to', async ({
  phone,
  planner,
}, info) => {
  await filter(planner, date(-10), 7)
  const { id, revision } = await only(planner)
  await planner.op('complete_task', { id, expected_revision: revision, completed_on: date(-10) })
  const p = phone.page
  await p.setViewportSize({ width: 360, height: 720 })
  phone.now = Date.now()
  await phone.open(true)
  // The phone moves the deadline first, so the completion no longer decides it.
  await p.locator('.listTitle').click()
  await dialog(p).getByLabel('Due date').fill(date(10))
  await dialog(p).locator('.completionHistory summary').click()
  await button(p, /^Change completion date/).click()
  await dialog(p).getByLabel('Completed on').fill(date(-19))
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(p)).toHaveCount(0)
  expect(phone.snapshot.items[0].completions[0].next_due).toBe(date(-3))
  // The desktop corrects it first, which counts the deadline again.
  const start = await only(planner)
  const [{ id: completion_id }] = start.completions
  await planner.op('update_completion', {
    id,
    expected_revision: start.revision,
    completion_id,
    completed_on: date(-19),
  })
  const corrected = await only(planner)
  await planner.op('set_due_date', { id, expected_revision: corrected.revision, due: date(10) })
  expect((await only(planner)).completions[0].next_due).toBe(date(-12))

  await phone.pull()
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  for (const next of [date(-3), date(-12)])
    await expect(review.locator('.syncVersions')).toContainText(
      'Completed ' + date(-19) + ' · Due ' + date(-10) + ' · Then due ' + next,
    )
  await expect(review.getByRole('radio')).toHaveCount(4)
  await review.getByText('Then due ' + date(-12)).scrollIntoViewIfNeeded()
  await p.screenshot({ path: info.outputPath('order-360.png'), animations: 'disabled' })
  await review.getByRole('radio', { name: /Use this phone/ }).check()
  await review.getByRole('button', { name: 'Apply choice' }).click()
  await expect(review).toHaveCount(0)
  await phone.settleLostReply()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
  expect(await only(planner)).toMatchObject({
    due: date(10),
    due_repeat: { every: 'after_completion', days: 7 },
    completions: [{ id: completion_id, completed_on: date(-19), next_due: date(-3) }],
  })
  await agree(phone, planner)
})

test('a correction the desktop has moved past keeps the server version or a copy', async ({
  phone,
  planner,
}, info) => {
  await filter(planner, date(-10), 7)
  const { id, revision } = await only(planner)
  await planner.op('complete_task', { id, expected_revision: revision, completed_on: date(-10) })
  const p = phone.page
  await p.setViewportSize({ width: 360, height: 720 })
  phone.now = Date.now()
  await phone.open(true)
  await p.locator('.listTitle').click()
  await dialog(p).locator('.completionHistory summary').click()
  await button(p, /^Change completion date/).click()
  await dialog(p).getByLabel('Completed on').fill(date(-19))
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(p)).toHaveCount(0)
  expect(phone.snapshot.items[0]).toMatchObject({
    due: date(-12),
    completions: [{ completed_on: date(-19), next_due: date(-12) }],
  })
  // The desktop chooses another date, then completes the task again.
  const start = await only(planner)
  const [{ id: completion_id }] = start.completions
  await planner.op('update_completion', {
    id,
    expected_revision: start.revision,
    completion_id,
    completed_on: date(-12),
  })
  const corrected = await only(planner)
  await planner.op('complete_task', { id, expected_revision: corrected.revision, completed_on: date(-5) })
  const server = await only(planner)
  expect(server).toMatchObject({
    due: date(2),
    completions: [
      { id: completion_id, completed_on: date(-12), next_due: date(-5) },
      { due: date(-5), completed_on: date(-5), next_due: date(2) },
    ],
  })

  await phone.pull()
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  await expect(review).toContainText(
    'This task was completed again after the completion that this change corrects.',
  )
  await expect(review.getByRole('radio')).toHaveCount(2)
  await expect(review.getByRole('radio', { name: /Use server/ })).toBeVisible()
  await review.getByRole('radio', { name: /Save a copy/ }).check()
  await review.getByRole('button', { name: 'Apply choice' }).scrollIntoViewIfNeeded()
  await p.screenshot({ path: info.outputPath('superseded-360.png'), animations: 'disabled' })
  await review.getByRole('button', { name: 'Apply choice' }).click()
  await expect(review).toHaveCount(0)
  await phone.settleLostReply()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
  const { items } = await planner.state()
  expect(items).toHaveLength(2)
  expect(items.find((i: { id: string }) => i.id === id)).toMatchObject({
    due: server.due,
    completions: server.completions,
  })
  expect(items.find((i: { id: string }) => i.id !== id)).toMatchObject({
    due: date(-12),
    completions: [{ due: date(-10), completed_on: date(-19), next_due: date(-12) }],
  })
  await agree(phone, planner)
})

test('keeping a rule both devices chose never reopens the date the desktop completed', async ({
  phone,
  planner,
}) => {
  await filter(planner, date(-10), 7)
  const { id, revision } = await only(planner)
  await planner.op('complete_task', { id, expected_revision: revision, completed_on: date(-10) })
  const p = phone.page
  phone.now = Date.now()
  await phone.open(true)
  await p.locator('.listTitle').click()
  await dialog(p).getByLabel('Due date').fill(date(0))
  await dialog(p).getByLabel('Repeat deadline').selectOption('weekly')
  await dialog(p).locator('.completionHistory summary').click()
  await button(p, /^Change completion date/).click()
  await dialog(p).getByLabel('Completed on').fill(date(-19))
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(p)).toHaveCount(0)
  expect(phone.snapshot.items[0]).toMatchObject({
    due: date(0),
    due_repeat: { every: 'weekly' },
    completions: [{ completed_on: date(-19), next_due: date(-3) }],
  })
  const start = await only(planner)
  await planner.op('set_due_date', {
    id,
    expected_revision: start.revision,
    due: date(0),
    due_repeat: { every: 'weekly' },
  })
  const weekly = await only(planner)
  await planner.op('complete_task', { id, expected_revision: weekly.revision, completed_on: date(0) })
  expect((await only(planner)).due).toBe(date(7))

  await phone.pull()
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  await expect(review.getByRole('radio')).toHaveCount(4)
  await review.getByRole('radio', { name: /Use this phone/ }).check()
  await review.getByRole('button', { name: 'Apply choice' }).click()
  await expect(review).toHaveCount(0)
  await phone.settleLostReply()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
  const { due, due_repeat, completions } = await only(planner)
  expect({ due, due_repeat }).toEqual({ due: date(7), due_repeat: { every: 'weekly' } })
  expect(completions).toHaveLength(2)
  expect(completions).toMatchObject([
    { completed_on: date(-19), next_due: date(-3) },
    { due: date(0), completed_on: date(0), next_due: date(7) },
  ])
  await agree(phone, planner)
})
