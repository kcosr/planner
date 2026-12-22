import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { android } from './androidShare'
import { test, expect, remindNow, type Planner } from './fixture'

// Shared links, repeating deadlines, checklists and alerts on one task.
const url = 'https://reading.example.test/filter'
const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
const items = async (planner: Planner) => (await planner.state()).items
const toast = (page: Page) => page.locator('.toast').last()

test('a separate task from a saved link keeps its repeat and steps while their fields are hidden', async ({
  page,
  planner,
}) => {
  await page.setViewportSize({ width: 384, height: 730 })
  const list_id = (await planner.state()).lists[0].id
  const saved = await planner.op('create_task', { title: 'Filter guide', list_id, url })
  const before = (await items(planner)).find((i) => i.id === saved.id)
  await android(page, planner, { subject: 'Replace filter', text: url + '\nModel 12' })
  const form = page.getByRole('dialog', { name: 'Add shared task' })
  const separate = form.getByRole('button', { name: 'Add separate task' })
  const toggle = (name: string) => form.getByRole('button', { name, exact: true }).click()
  await toggle('More options')
  await form.getByLabel('Due date').fill(day(-1))
  await form.getByLabel('Repeat deadline').selectOption('after_completion')
  await form.getByLabel('Days after completion', { exact: true }).fill('')
  await form.getByLabel('New step').click()
  for (const text of ['Buy filter', 'Turn off water']) {
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }
  // An unfinished rule stays in view with the reason Add is unavailable.
  await toggle('Fewer options')
  await expect(form.getByLabel('New step')).toHaveCount(0)
  await expect(form.getByLabel('Days after completion', { exact: true })).toBeVisible()
  await expect(separate).toBeDisabled()
  await form.getByLabel('Days after completion', { exact: true }).fill('90')
  await toggle('More options')
  await toggle('Fewer options')
  await separate.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const added = (await items(planner)).find((i) => i.id !== saved.id)!
  expect(added).toMatchObject({
    title: 'Replace filter',
    url,
    due: day(-1),
    due_repeat: { every: 'after_completion', days: 90 },
    completions: [],
    checklist: [
      { title: 'Buy filter', done: false },
      { title: 'Turn off water', done: false },
    ],
  })
  expect(added.notes).toContain('Model 12')
  expect((await items(planner)).find((i) => i.id === saved.id)).toEqual(before)

  // Steps and completions are separate records of the same task.
  const row = page.locator('.listTask').filter({ hasText: 'Replace filter' })
  await row.locator('.stepsLink').click()
  await page.getByRole('dialog').getByLabel('Buy filter').check()
  await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click()
  await row.getByRole('button', { name: 'Complete Replace filter' }).click()
  await expect(toast(page)).toContainText('Completed · Next due')
  const done = (await items(planner)).find((i) => i.id === added.id)!
  expect(done).toMatchObject({ done: false, due: day(90), completions: [{ due: day(-1), completed_on: day(0) }] })
  expect(done.checklist.map((s) => s.done)).toEqual([true, false])
  await page.getByRole('button', { name: 'Undo last change' }).click()
  await expect.poll(async () => (await items(planner)).find((i) => i.id === added.id)!.due).toBe(day(-1))
  const undone = (await items(planner)).find((i) => i.id === added.id)!
  expect(undone.completions).toEqual([])
  expect(undone.checklist.map((s) => s.done)).toEqual([true, false])
})

const card = (page: Page) => page.locator('.plannerAlerts article')
/** Open Planner just before this reminder. */
async function ring(page: Page, when: number) {
  await page.clock.install({ time: new Date(when - 60000) })
  await page.clock.pauseAt(new Date(when - 2000))
  const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/alarms' && r.ok())
  await page.reload()
  await loaded
  await page.clock.fastForward(3000)
  await expect(card(page)).toHaveCount(1)
}
async function repeating(planner: Planner, due: string, due_repeat: object) {
  const id = randomUUID()
  const list_id = (await planner.state()).lists[0].id
  const { revision } = await planner.op('create_task', {
    id,
    list_id,
    title: 'Water plants',
    due,
    due_repeat,
    checklist: [{ title: 'Fern' }],
  })
  return { id, revision }
}

test('an alert cannot complete work again after another device finished it onto the same date', async ({
  page,
  planner,
}) => {
  const { id, revision } = await repeating(planner, day(0), { every: 'after_completion', days: 1 })
  const when = await remindNow(page, planner)
  await planner.op('set_reminder', { id, expected_revision: revision, source: 'deadline', when_due: 'on_date' })
  await ring(page, when)
  // Any change to reminders makes the button wait for the current schedule.
  const other = await planner.op('create_task', {
    title: 'Other',
    list_id: (await planner.state()).lists[0].id,
    due: day(3),
  })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/alarms?*', async (route) => {
    await held
    await route.continue()
  })
  const checking = page.waitForRequest((r) => new URL(r.url()).pathname === '/api/alarms')
  await planner.op('set_reminder', {
    id: other.id,
    expected_revision: other.revision,
    source: 'deadline',
    when_due: 'on_date',
  })
  await checking
  await card(page).getByRole('button', { name: 'Complete', exact: true }).click()
  // One day after yesterday gives the same deadline, rule and alert again.
  const read = async () => (await items(planner)).find((i) => i.id === id)!
  const updated = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/sync/pull' && r.ok())
  await planner.op('complete_task', { id, expected_revision: (await read()).revision, completed_on: day(-1) })
  expect((await read()).due).toBe(day(0))
  await updated
  release()
  await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
  expect((await read()).completions).toMatchObject([{ due: day(0), completed_on: day(-1) }])
})

test('a Day list alert completes a repeating task only if that settles its day', async ({ page, planner }) => {
  const { id } = await repeating(planner, day(-3), { every: 'daily' })
  const add = (args: object) =>
    page.request.post(planner.origin + '/api/ops/add_to_day_list', {
      data: { task_id: id, day: day(0), operation_id: randomUUID(), ...args },
      headers: { 'X-Planner': '1' },
    })
  const { error } = await (await add({})).json()
  const entry = await (await add(error.details)).json()
  const when = Math.floor(Date.now() / 60000) * 60000
  await planner.op('set_reminder', {
    id: entry.id,
    expected_revision: entry.revision,
    source: 'plan',
    clock: new Date(when).toISOString().slice(11, 16),
  })
  await ring(page, when)
  // Two more days would still be open, so the details come first.
  await expect(card(page).getByRole('button', { name: 'Complete', exact: true })).toHaveCount(0)
  await card(page).getByRole('button', { name: 'More…' }).click()
  const complete = page
    .getByRole('dialog', { name: 'Reminder', exact: true })
    .getByRole('button', { name: /^Complete task/ })
  await expect(complete).toContainText('Next due')
  await complete.click()
  await expect(toast(page)).toContainText('Completed · Still due')
  expect((await items(planner))[0]).toMatchObject({
    due: day(-2),
    completions: [{ due: day(-3), completed_on: day(0) }],
    checklist: [{ title: 'Fern', done: false }],
  })
})
