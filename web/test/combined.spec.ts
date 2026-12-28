import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'
import { android } from './androidShare'
import { test, expect, chooseView, remindNow, sidebarButton, type Planner } from './fixture'
import { pickOption } from './picker'
import { test as phoneTest } from './phone'
import { dateLabel, datedLabel, fromISO, name } from '../src/calendar'

// Repeating deadlines, checklists, links, alerts, views, sorting and groups on the same tasks.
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
  // Only the new page's schedule counts. The one being left can still request its own.
  await page.reload({ waitUntil: 'commit' })
  await page.waitForResponse((r) => new URL(r.url()).pathname === '/api/alarms' && r.ok())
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

test('completing a repeating deadline from its alert needs that alert and records one entry', async ({
  page,
  planner,
}) => {
  const { id, revision } = await repeating(planner, day(0), { every: 'weekly' })
  const early = await planner.op('complete_task', { id, expected_revision: revision, completed_on: day(-1) })
  const back = await planner.op('set_due_date', { id, expected_revision: early.revision, due: day(0) })
  const when = await remindNow(page, planner)
  await planner.op('set_reminder', {
    id,
    expected_revision: back.revision,
    source: 'deadline',
    when_due: 'on_date',
  })
  await ring(page, when)
  const read = async () => (await items(planner)).find((i) => i.id === id)!
  const before = await read()
  const complete = card(page).getByRole('button', { name: 'Complete', exact: true })

  // Another device snoozes the reminder after this window checked it. The
  // task's revision stays the same, so only the alert itself can tell.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/batch', async (route) => {
    await held
    await route.continue()
  })
  const request = page.waitForRequest('**/api/batch')
  await complete.click()
  const body = (await request).postDataJSON()
  expect(body).toMatchObject({
    alert: { at: when },
    steps: [{ name: 'complete_task', arguments: { occurrence: day(0), completed_on: day(0) } }],
  })
  const soon = when + 2 * 60000
  await planner.op('snooze_reminder', { id: body.alert.id, expected_revision: before.revision, until: soon })
  release()
  await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
  await expect(card(page)).toHaveCount(0)
  expect(await read()).toEqual(before)
  await page.unroute('**/api/batch')

  // The snoozed alert completes it. Its first reply is lost.
  let sent = 0
  await page.route('**/api/batch', async (route) => {
    if (sent++) return route.continue()
    await route.fetch()
    await route.abort()
  })
  await page.clock.fastForward(soon - when + 1000)
  await complete.click()
  await expect(toast(page)).toHaveText('Completed · Next due ' + datedLabel(fromISO(day(7))))
  await expect(card(page)).toHaveCount(0)
  expect(sent).toBe(2)
  const after = await read()
  expect(after).toMatchObject({ done: false, due: day(7), due_repeat: { every: 'weekly' } })
  expect(after.completions).toHaveLength(2)
  expect(after.completions[0]).toEqual(before.completions[0])
  expect(after.completions[1]).toMatchObject({ due: day(0), completed_on: day(0) })
  expect(after.checklist).toEqual(before.checklist)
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

const button = (p: Page | Locator, name: string | RegExp) =>
  p.getByRole('button', { name, exact: typeof name === 'string' })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name)
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selected tasks' })
const rows = (page: Page) => page.locator(':is(.listTask, .agendaTask) .listTitle')
const named = async (planner: Planner, title: string) => (await items(planner)).find((i) => i.title === title)!
async function create(planner: Planner, title: string, args: object = {}) {
  const list_id = (await planner.state()).lists[0].id
  return (await planner.op('create_task', { list_id, title, ...args })).id as string
}
/** Work past the deadline needs a decision. Echo the one the service asks for. */
async function planned(page: Page, planner: Planner, name: string, args: object) {
  const send = (extra: object) =>
    page.request.post(planner.origin + '/api/ops/' + name, {
      data: { ...args, operation_id: randomUUID(), ...extra },
      headers: { 'X-Planner': '1' },
    })
  const first = await send({})
  if (first.ok()) return first.json()
  const second = await send((await first.json()).error.details)
  expect(second.ok(), await second.text()).toBe(true)
  return second.json()
}
async function sortBy(page: Page, name: string) {
  await button(page, 'Sort tasks').click()
  await page.getByRole('menuitemradio', { name, exact: true }).click()
}

test('a group on a date completes each deadline once and reopens only what settled that date', async ({
  page,
  planner,
}, info) => {
  const plants = await create(planner, 'Water plants', { due: day(0), due_repeat: { every: 'weekly' } })
  const filter = await create(planner, 'Replace filter', {
    due: day(-2),
    due_repeat: { every: 'after_completion', days: 90 },
    checklist: [{ title: 'Buy filter' }],
  })
  const bins = await create(planner, 'Empty bins', { due: day(-2), due_repeat: { every: 'daily' } })
  const milk = await create(planner, 'Buy milk')
  for (const task_id of [plants, filter, bins, milk])
    await planned(page, planner, 'add_to_day_list', { task_id, day: day(0) })
  await tab(page, 'Day').click()
  await expect(rows(page)).toHaveText(['Water plants', 'Replace filter', 'Empty bins', 'Buy milk'])
  await button(page, 'Complete Water plants').click()
  await expect(rows(page)).toHaveText(['Replace filter', 'Empty bins', 'Buy milk'])
  const watered = await named(planner, 'Water plants')
  expect(watered).toMatchObject({ done: false, due: day(7), completions: [{ due: day(0) }] })

  await button(page, 'All').click()
  // Open entries come first, then the one whose date is already settled.
  await expect(rows(page)).toHaveText(['Replace filter', 'Empty bins', 'Buy milk', 'Water plants'])
  await rows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await expect(bar(page)).toContainText('4 selected')
  await button(bar(page), 'Complete').click()
  const review = page.getByRole('dialog', { name: 'Complete tasks', exact: true })
  const choice = (title: string) => review.locator('label').filter({ hasText: title })
  const date = (n: number) => datedLabel(fromISO(day(n)))
  await expect(choice('Water plants')).toContainText('Already completed for ' + dateLabel(fromISO(day(0))))
  await expect(choice('Water plants').getByRole('checkbox')).toBeDisabled()
  await expect(choice('Replace filter')).toContainText('Complete ' + date(-2) + ' · Next due ' + date(90))
  await expect(choice('Empty bins')).toContainText('Complete ' + date(-2) + ' · Still due ' + date(-1))
  await page.screenshot({ path: info.outputPath('complete.png'), animations: 'disabled' })
  await button(review, 'Complete 3').click()
  await expect(toast(page)).toHaveText('3 tasks completed')
  expect(await named(planner, 'Water plants')).toEqual(watered)
  const filtered = await named(planner, 'Replace filter')
  expect(filtered).toMatchObject({
    done: false,
    due: day(90),
    completions: [{ due: day(-2), completed_on: day(0) }],
    checklist: [{ title: 'Buy filter', done: false }],
  })
  // One late completion leaves today open for work that is still behind.
  expect(await named(planner, 'Empty bins')).toMatchObject({ done: false, due: day(-1) })
  await expect(rows(page).first()).toHaveText('Empty bins')

  const select = async (titles: string[]) => {
    for (const name of titles)
      await rows(page)
        .getByText(name, { exact: true })
        .click({ modifiers: ['Control'] })
  }
  await select(['Buy milk', 'Water plants', 'Replace filter'])
  await button(bar(page), 'Reopen').click()
  const reopen = page.getByRole('dialog', { name: 'Reopen tasks', exact: true })
  const back = (title: string) => reopen.locator('label').filter({ hasText: title })
  await expect(back('Water plants')).toContainText('Remove the completion from ' + date(0) + ' · Due ' + date(0))
  await back('Replace filter').getByRole('checkbox').uncheck()
  await page.screenshot({ path: info.outputPath('reopen.png'), animations: 'disabled' })
  await button(reopen, 'Reopen 2').click()
  await expect(toast(page)).toHaveText('2 tasks reopened')
  expect(await named(planner, 'Water plants')).toMatchObject({ done: false, due: day(0), completions: [] })
  expect((await named(planner, 'Buy milk')).done).toBe(false)
  expect(await named(planner, 'Replace filter')).toEqual(filtered)
  await button(page, 'Undo last change').click()
  await expect.poll(async () => (await named(planner, 'Water plants')).due).toBe(day(7))
  expect((await named(planner, 'Water plants')).completions).toEqual(watered.completions)
})

test('reopening a group leaves a date alone when an earlier completion settled it', async ({ page, planner }) => {
  const id = await create(planner, 'Water plants', { due: day(-7), due_repeat: { every: 'weekly' } })
  await planned(page, planner, 'add_to_day_list', { task_id: id, day: day(-7) })
  for (const completed_on of [day(-7), day(0)]) {
    const { revision } = await named(planner, 'Water plants')
    await planner.op('complete_task', { id, expected_revision: revision, completed_on })
  }
  const before = await named(planner, 'Water plants')
  expect(before.due).toBe(day(7))
  await tab(page, 'Day').click()
  for (let n = 0; n < 7; n++) await button(page, 'Previous day').click()
  await button(page, 'All').click()
  await rows(page).first().focus()
  await page.keyboard.press('x')
  await button(bar(page), 'Reopen').click()
  const reopen = page.getByRole('dialog', { name: 'Reopen tasks', exact: true })
  await expect(reopen).toContainText('Completed earlier · Change it in its completion history')
  await expect(button(reopen, 'Reopen 0')).toBeDisabled()
  expect(await named(planner, 'Water plants')).toEqual(before)
})

test('a copy of repeating work leaves out settled dates, history and check marks', async ({
  page,
  planner,
}, info) => {
  const id = await create(planner, 'Back up photos', {
    due: day(3),
    due_repeat: { every: 'weekly' },
    checklist: [{ title: 'Plug in disk' }, { title: 'Check the log' }],
  })
  await planned(page, planner, 'schedule_session', { task_id: id, day: day(0), start: '23:00', repeat: 'daily' })
  const step = (await named(planner, 'Back up photos')).checklist[0]
  await planner.op('complete_step', { id: step.id, expected_revision: step.revision })
  const { revision } = await named(planner, 'Back up photos')
  await planner.op('set_keep_on_list', { id, expected_revision: revision, keep_on_list: true })
  await planner.op('complete_task', { id, expected_revision: (await named(planner, 'Back up photos')).revision })
  await create(planner, 'Archive')
  await planner.op('create_view', { name: 'Repeats', recurring: true, all_lists: true })
  await page.reload()
  const before = await named(planner, 'Back up photos')
  await (await sidebarButton(page, 'Inbox')).click()
  await chooseView(page, 'Repeats')
  await sortBy(page, 'Title')
  await button(page, 'Actions for Back up photos').click()
  await page.getByRole('menuitem', { name: 'Duplicate task' }).click()
  const copy = page.getByRole('dialog', { name: 'Duplicate task', exact: true })
  await expect(copy).toContainText(
    'in Inbox with the same checklist and Keep on list setting. Every checklist step starts unchecked. ' +
      'Finished work, past plans and completion history aren’t copied.',
  )
  await expect(copy.locator('small[role=status]')).toHaveText(
    'Will be hidden by Repeats because it doesn’t repeat.',
  )
  await copy.getByLabel('Title').fill('Another backup')
  await copy.getByRole('checkbox', { name: 'Include schedule details' }).check()
  await expect(copy.locator('small[role=status]')).toHaveCount(0)
  const details = copy.getByRole('list', { name: 'Schedule details' })
  await expect(details).toContainText('Repeats weekly on')
  // Today and the deadline finished early are done, so the copy starts tomorrow.
  await expect(details).toContainText('Without ' + dateLabel(fromISO(day(3))) + ', already completed')
  await page.screenshot({ path: info.outputPath('copy.png'), animations: 'disabled' })
  await button(copy, 'Duplicate').click()
  await expect(toast(page)).toHaveText('Duplicated in Inbox')
  await expect(rows(page)).toHaveText(['Another backup', 'Back up photos'])
  const added = await named(planner, 'Another backup')
  expect(await named(planner, 'Back up photos')).toEqual(before)
  expect(added).toMatchObject({
    done: false,
    due: day(10),
    due_repeat: { every: 'weekly' },
    completions: [],
    keep_on_list: true,
    checklist: [
      { title: 'Plug in disk', done: false },
      { title: 'Check the log', done: false },
    ],
    plans: [{ day: day(1), start: 1380, repeat: 'daily', skip: [day(3)], finished: false }],
  })
  const ids = new Set([...before.checklist, ...before.plans].map((x) => x.id))
  expect([...added.checklist, ...added.plans].some((x) => ids.has(x.id))).toBe(false)
  expect(Date.now() - Date.parse(added.created_at!)).toBeLessThan(60000)
})

test('a group of repeating work whose replies were lost records each completion once', async ({
  page,
  planner,
}) => {
  await create(planner, 'Replace filter', { due: day(-2), due_repeat: { every: 'after_completion', days: 90 } })
  await create(planner, 'Empty bins', { due: day(-2), due_repeat: { every: 'daily' } })
  await create(planner, 'Buy milk')
  await page.reload()
  await tab(page, 'Lists').click()
  await rows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await button(bar(page), 'Complete').click()
  const complete = page.getByRole('dialog', { name: 'Complete tasks', exact: true })
  // The service saves the first request. This window hears nothing until it asks again.
  const sent: { steps: { arguments: Record<string, unknown> }[] }[] = []
  await page.route('**/api/sync/pull*', (route) => (sent.length < 3 ? route.abort() : route.continue()))
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postDataJSON())
    const response = await route.fetch()
    if (sent.length < 3) await route.abort()
    else await route.fulfill({ response })
  })
  await button(complete, 'Complete 3').click()
  await expect(complete.getByRole('alert')).toBeVisible()
  const saved = (await planner.state()).items
  await button(complete, 'Complete 3').click()
  await expect(toast(page)).toHaveText('3 tasks completed')
  expect(sent).toHaveLength(3)
  expect(sent[2]).toEqual(sent[0])
  expect(sent[0].steps[0].arguments).toMatchObject({ occurrence: day(-2), completed_on: day(0) })
  expect((await planner.state()).items).toEqual(saved)
  expect(await named(planner, 'Replace filter')).toMatchObject({ due: day(90), completions: [{ due: day(-2) }] })
  expect(await named(planner, 'Empty bins')).toMatchObject({ due: day(-1), completions: [{ due: day(-2) }] })
  await button(page, 'Undo last change').click()
  await expect.poll(async () => (await named(planner, 'Empty bins')).due).toBe(day(-2))
  expect(await named(planner, 'Replace filter')).toMatchObject({ due: day(-2), completions: [] })
})

test('completing repeating work in a deadline view moves it out without calling it hidden', async ({
  page,
  planner,
}) => {
  await create(planner, 'Replace filter', { due: day(-1), due_repeat: { every: 'after_completion', days: 90 } })
  await create(planner, 'Pay rent', {
    due: day(0),
    due_repeat: { every: 'monthly', day: Number(day(0).slice(8)) },
  })
  await planner.op('create_view', { name: 'Due now', overdue: true, due_within_days: 0, all_lists: true })
  await page.reload()
  await tab(page, 'Lists').click()
  await chooseView(page, 'Due now')
  await expect(rows(page)).toHaveText(['Replace filter', 'Pay rent'])
  await button(page, 'Complete Replace filter').click()
  await expect(toast(page)).toHaveText('Completed · Next due ' + datedLabel(fromISO(day(90))))
  await expect(rows(page)).toHaveText(['Pay rent'])
  await rows(page).first().focus()
  await page.keyboard.press('x')
  await button(bar(page), 'Complete').click()
  await button(page.getByRole('dialog', { name: 'Complete tasks' }), 'Complete 1').click()
  await expect(toast(page)).toHaveText('1 task completed')
  await expect(rows(page)).toHaveCount(0)
  await expect(bar(page)).toHaveCount(0)
})

test('a group follows the sorted order on screen and leaves the manual order behind it', async ({
  browser,
  planner,
}, info) => {
  const manual = ['Cherry', 'Apple', 'Date', 'Banana']
  for (const title of manual) await create(planner, title)
  await planner.op('create_list', { name: 'Work' })
  const context = await browser.newContext({
    viewport: { width: 320, height: 568 },
    hasTouch: true,
    isMobile: true,
  })
  const page = await context.newPage()
  try {
    await planner.pair(page)
    await (await sidebarButton(page, 'Inbox')).click()
    await sortBy(page, 'Title')
    await expect(rows(page)).toHaveText(['Apple', 'Banana', 'Cherry', 'Date'])
    await button(page, 'Actions for Apple').click()
    await page.getByRole('menuitem', { name: 'Select tasks' }).click()
    await rows(page).nth(2).tap()
    await rows(page).nth(1).tap()
    await expect(bar(page).getByRole('status')).toHaveText('3 selected')
    // One place shows the order and one the count. Nothing offers a drag.
    await expect(page.locator('.sortStatus')).toContainText('Title · A to Z')
    await expect(page.locator('.entries .reorder').first()).toBeHidden()
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    const boxes = await Promise.all(
      [page.locator('.taskFilters'), page.locator('.sortStatus'), page.locator('.entries')].map((l) =>
        l.boundingBox(),
      ),
    )
    for (const [k, box] of boxes.slice(1).entries())
      expect(box!.y, 'parts of the list do not overlap').toBeGreaterThanOrEqual(boxes[k]!.y + boxes[k]!.height)
    // The bar takes its own space below the list instead of covering a row.
    const [list, actions] = await Promise.all([page.locator('.catalog').boundingBox(), bar(page).boundingBox()])
    expect(list!.y + list!.height).toBeLessThanOrEqual(actions!.y)
    await page.screenshot({ path: info.outputPath('sorted-selection.png'), animations: 'disabled' })
    // Reversing the sort keeps the choice and changes the order it moves in.
    await page
      .locator('.sortStatus')
      .getByRole('button', { name: /Reverse$/ })
      .tap()
    await expect(rows(page)).toHaveText(['Date', 'Cherry', 'Banana', 'Apple'])
    await expect(bar(page).getByRole('status')).toHaveText('3 selected')
    await button(bar(page), 'Move').tap()
    const move = page.getByRole('dialog', { name: 'Move tasks' })
    await pickOption(move, 'Move to list', 'Work')
    await button(move, 'Move 3 to Work').tap()
    await expect(rows(page)).toHaveText(['Date'])
    await (await sidebarButton(page, 'Work')).click()
    await expect(page.locator('.sortStatus')).toHaveCount(0)
    await expect(rows(page)).toHaveText(['Cherry', 'Banana', 'Apple'])
    await button(page, 'Undo last change').tap()
    await expect(rows(page)).toHaveCount(0)
    await (await sidebarButton(page, 'Inbox')).click()
    await expect(rows(page)).toHaveText(manual)
  } finally {
    await context.close()
  }
})

phoneTest('the phone engine completes and copies repeating work by the same rules', async ({ phone, planner }) => {
  const at = (n: number) => new Date(phone.now + n * 86400000).toISOString().slice(0, 10)
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', {
    title: 'Back up photos',
    list_id,
    due: at(0),
    due_repeat: { every: 'weekly' },
    checklist: [{ title: 'Plug in disk' }],
    created_at: '2029-01-01T00:00:00Z',
  })
  await planner.op('create_task', { title: 'Buy milk', list_id })
  await phone.open(true)
  const p = phone.page
  await rows(p).first().focus()
  await p.keyboard.press('x')
  await p.keyboard.press('Control+a')
  await button(bar(p), 'Complete').click()
  await expect(p.getByRole('dialog')).toContainText(
    'Next due ' + name(fromISO(at(7)), { month: 'short', day: 'numeric' }),
  )
  await button(p, 'Complete 2').click()
  await expect(toast(p)).toHaveText('2 tasks completed')
  const read = (title: string) => phone.snapshot.items.find((i) => i.title === title)!
  expect(read('Back up photos')).toMatchObject({ done: false, due: at(7), completions: [{ due: at(0) }] })
  expect(read('Buy milk').done).toBe(true)
  await button(p, 'Actions for Back up photos').click()
  await p.getByRole('menuitem', { name: 'Duplicate task' }).click()
  await p.getByLabel('Title').fill('Copy')
  await p.getByRole('checkbox', { name: 'Include schedule details' }).check()
  await button(p, 'Duplicate').click()
  await expect(toast(p)).toHaveText('Duplicated in Inbox')
  const copy = read('Copy')
  expect(copy).toMatchObject({ due: at(7), due_repeat: { every: 'weekly' }, completions: [], done: false })
  expect(copy.checklist).toMatchObject([{ title: 'Plug in disk', done: false }])
  expect(copy.checklist[0].id).not.toBe(read('Back up photos').checklist[0].id)
  expect(Date.parse(copy.created_at!)).toBe(phone.now)
  await button(p, 'Undo last change').click()
  await expect(rows(p)).toHaveText(['Back up photos'])
  expect(read('Back up photos').completions).toHaveLength(1)
})
