import type { APIRequestContext, Page } from '@playwright/test'
import { iso } from '../src/calendar'
import { expect, test, type Planner } from './fixture'
import { test as phoneTest } from './phone'

const day = () => Math.floor(Date.now() / 86400000)
const rows = (p: Page) => p.locator('.entries .listTitle')
const filter = (p: Page) => p.getByRole('searchbox', { name: 'Filter tasks' })
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const blur = (p: Page) => p.evaluate(() => window.dispatchEvent(new Event('blur')))
const focus = (p: Page) => p.evaluate(() => window.dispatchEvent(new Event('focus')))
const visibility = (page: Page, hidden: boolean) =>
  page.evaluate((hidden) => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
const selection = (url: string) => url.endsWith('/api/selection')
const watch = (p: Page, action: string) =>
  p.waitForResponse((r) => selection(r.url()) && r.request().postDataJSON().action === action)

async function observeStream(page: Page) {
  await page.addInitScript(() => {
    window.EventSource = class extends EventSource {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options)
        this.addEventListener('selection_read', () => {
          document.body.dataset.probed = 'true'
        })
        this.addEventListener('error', () => {
          const { dataset } = document.body
          dataset.drops = String(Number(dataset.drops ?? 0) + 1)
        })
        document.addEventListener('drop-stream', () => this.dispatchEvent(new Event('error')), { once: true })
      }
    }
  })
  await page.reload()
}

function hold() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
async function delayDeparture(page: Page) {
  const gate = hold()
  await page.route('**/api/selection', async (route) => {
    if (route.request().postDataJSON().action === 'leave') await gate.promise
    await route.continue()
  })
  const sent = page.waitForRequest((r) => selection(r.url()) && r.postDataJSON().action === 'leave')
  await blur(page)
  await sent
  return gate.resolve
}

async function reader(page: Page, request: APIRequestContext, planner: Planner) {
  const res = await page.request.post(planner.origin + '/api/agents', {
    data: { name: 'Selection reader', preset: 'custom', tools: ['get_selection', 'list_tasks', 'get_day_list'] },
    headers: { 'X-Planner': '1' },
    failOnStatusCode: true,
  })
  const { token } = await res.json()
  return async () => {
    const reply = await request.post(planner.origin + '/api/ops/get_selection', {
      data: {},
      headers: { Authorization: 'Bearer ' + token },
      failOnStatusCode: true,
    })
    return reply.json()
  }
}

async function seed(planner: Planner) {
  const list_id = (await planner.state()).lists[0].id
  const first = await planner.op('create_task', { list_id, title: 'Pack bags' })
  const second = await planner.op('create_task', { list_id, title: 'Water plants' })
  return { first, second }
}

test('Lists shares just the visible selected rows in display order, and only on request', async ({
  page,
  planner,
  request,
}) => {
  const { first, second } = await seed(planner)
  let reports = 0
  page.on('request', (r) => {
    if (selection(r.url())) reports++
  })
  await rows(page)
    .nth(1)
    .click({ modifiers: ['Control'] })
  await blur(page)
  await focus(page)
  expect(reports).toBe(0)
  // An existing window can start sharing without a reload.
  const read = await reader(page, request, planner)
  await Promise.all([watch(page, 'reply'), expect.poll(async () => (await read()).status).toBe('live')])
  const before = reports
  await rows(page).first().click()
  await rows(page).last().click()
  await rows(page).last().click()
  await expect(page.getByText('2 selected')).toBeVisible()
  expect(reports).toBe(before)
  expect(await read()).toMatchObject({
    status: 'live',
    day: null,
    hidden_count: 0,
    tasks: [
      { task_id: first.id, title: 'Pack bags' },
      { task_id: second.id, title: 'Water plants' },
    ],
  })
  await filter(page).fill('Pack')
  await expect(page.getByText('1 not shown here')).toBeVisible()
  expect(await read()).toMatchObject({ status: 'live', hidden_count: 1, tasks: [{ task_id: first.id }] })
  await button(page, 'Stop selecting').click()
  expect(await read()).toMatchObject({ status: 'empty', tasks: [] })
  await expect.poll(() => reports).toBe(before + 3)
})

test('an estimate-only filter scopes both selection sharing and batch changes', async ({
  page,
  planner,
  request,
}) => {
  const { first, second } = await seed(planner)
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Call home', estimate_minutes: 10 })
  const read = await reader(page, request, planner)
  await expect(rows(page)).toHaveCount(3)
  await button(page, 'Custom filter…').click()
  const form = page.getByRole('dialog', { name: 'Custom filter' })
  await form.getByRole('combobox', { name: 'Estimate', exact: true }).selectOption('No estimate')
  await form.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(rows(page)).toHaveText(['Pack bags', 'Water plants'])
  await rows(page)
    .first()
    .click({ modifiers: ['Control'] })
  await button(page, 'Select all').click()
  await expect.poll(read).toMatchObject({
    status: 'live',
    hidden_count: 0,
    tasks: [{ task_id: first.id }, { task_id: second.id }],
  })
  await button(page, 'Complete').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks completed')
  await button(page, 'Clear custom filter').click()
  await expect(rows(page)).toHaveText(['Call home'])
})

test('leaving sends one complete Day snapshot even when blur precedes hiding; reopening withdraws it', async ({
  page,
  planner,
  request,
}) => {
  const { first, second } = await seed(planner)
  const today = iso(day())
  const entry = await planner.op('add_to_day_list', { task_id: first.id, day: iso(day() - 1), repeat: 'daily' })
  await planner.op('add_to_day_list', { task_id: second.id, day: today })
  const read = await reader(page, request, planner)
  await expect.poll(async () => (await read()).status).toBe('empty')
  const reports: unknown[] = []
  page.on('request', (r) => {
    if (selection(r.url())) reports.push(r.postDataJSON())
  })
  await button(page, 'Day').click()
  await page.locator('.agendaTask .listTitle').first().press('x')
  await button(page, 'Select all').click()
  await expect(page.getByText('2 selected')).toBeVisible()
  expect(reports).toEqual([])
  const departure = watch(page, 'leave')
  await blur(page)
  await visibility(page, true)
  expect((await departure).ok()).toBeTruthy()
  expect(await read()).toMatchObject({
    status: 'departed',
    day: today,
    tasks: [
      { task_id: first.id, plan_id: entry.id, occurrence_id: entry.id + '@' + today, routine: true },
      { task_id: second.id },
    ],
  })
  expect(reports).toEqual([expect.objectContaining({ day: today, tasks: [first.id, second.id], action: 'leave' })])
  // Background sync may update the screen but must not replace the Day
  // snapshot the owner actually saw with the new task revision.
  const task = (await planner.state()).items.find((i) => i.id === first.id)!
  await planner.op('update_task', { id: first.id, expected_revision: task.revision, title: 'Renamed elsewhere' })
  await expect(page.locator('.agendaTask .listTitle').first()).toHaveText('Renamed elsewhere')
  expect(await read()).toMatchObject({ status: 'stale', tasks: [] })
  expect(reports).toHaveLength(1)
  await visibility(page, false)
  await expect.poll(async () => (await read()).status).toBe('live')
  await button(page, 'Stop selecting').click()
  expect(await read()).toMatchObject({ status: 'empty', tasks: [] })
})

test('returning while opening a plan establishes a focused selection stream', async ({
  page,
  planner,
  request,
}) => {
  const { first } = await seed(planner)
  const read = await reader(page, request, planner)
  const initial = '**/api/sync/pull'
  const gate = hold()
  await page.route(initial, async (route) => {
    await gate.promise
    await route.continue()
  })
  await Promise.all([page.waitForRequest(initial), page.reload()])
  await blur(page)
  await focus(page)
  gate.resolve()
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
})

test('granting selection access after blur cannot make the window claim an empty selection', async ({
  page,
  planner,
  request,
}) => {
  const { first } = await seed(planner)
  await rows(page).first().press('x')
  await blur(page)
  const read = await reader(page, request, planner)
  expect((await read()).status).toBe('unavailable')
  await focus(page)
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
})

test('a quick departure can replace or clear a selection while the next stream is still connecting', async ({
  page,
  planner,
  request,
}) => {
  const { first, second } = await seed(planner)
  const read = await reader(page, request, planner)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
  await Promise.all([watch(page, 'leave'), visibility(page, true)])
  const gate = hold()
  const claim = '**/api/sync/events?display=5&selection=1'
  await page.route(claim, async (route) => {
    await gate.promise
    await route.abort()
  })
  try {
    for (const replace of [true, false]) {
      await Promise.all([page.waitForRequest(claim), watch(page, 'return'), visibility(page, false)])
      await focus(page)
      await button(page, 'Stop selecting').click()
      if (replace) {
        await rows(page).last().press('x')
        await Promise.all([watch(page, 'leave'), visibility(page, true)])
        expect(await read()).toMatchObject({ status: 'departed', tasks: [{ task_id: second.id }] })
      } else {
        await visibility(page, true)
        expect((await read()).tasks).toEqual([])
      }
    }
  } finally {
    gate.resolve()
  }
})

test('returning focus withdraws an in-flight departure before its delayed request arrives', async ({
  page,
  planner,
  request,
}) => {
  await seed(planner)
  const read = await reader(page, request, planner)
  await expect.poll(async () => (await read()).status).toBe('empty')
  await rows(page).first().press('x')
  const delayed = watch(page, 'leave')
  const release = await delayDeparture(page)
  const returned = watch(page, 'return')
  await focus(page)
  expect((await returned).ok()).toBeTruthy()
  await button(page, 'Stop selecting').click()
  release()
  expect((await delayed).ok()).toBeTruthy()
  expect(await read()).toMatchObject({ status: 'empty', tasks: [] })
})

test('a late replacement stream gets the departure snapshot before any background edits', async ({
  page,
  planner,
  request,
}) => {
  const { first } = await seed(planner)
  const read = await reader(page, request, planner)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
  await Promise.all([watch(page, 'leave'), visibility(page, true)])
  const gate = hold()
  const claim = '**/api/sync/events?display=5&selection=1'
  await page.route(claim, async (route) => {
    await gate.promise
    await route.continue()
  })
  await Promise.all([page.waitForRequest(claim), watch(page, 'return'), visibility(page, false)])
  const [original] = await Promise.all([watch(page, 'leave'), blur(page)])
  const task = (await planner.state()).items.find((i) => i.id === first.id)!
  await planner.op('update_task', { id: first.id, expected_revision: task.revision, title: 'Changed elsewhere' })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(rows(page).first()).toHaveText('Changed elsewhere')
  const next = watch(page, 'leave')
  gate.resolve()
  const before = original.request().postDataJSON()
  const after = (await next).request().postDataJSON()
  expect(after.source).not.toBe(before.source)
  expect(after.after).toBe(before.after)
  expect(await read()).toMatchObject({ status: 'stale', tasks: [] })
})

test('a probe during a pending departure waits for those rows instead of replacing them with an empty answer', async ({
  page,
  planner,
  request,
}) => {
  const { first } = await seed(planner)
  const read = await reader(page, request, planner)
  await observeStream(page)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).status).toBe('live')
  await page.evaluate(() => delete document.body.dataset.probed)
  const release = await delayDeparture(page)
  const probe = read()
  await expect(page.locator('body')).toHaveAttribute('data-probed', 'true')
  release()
  expect(await probe).toMatchObject({ status: 'departed', tasks: [{ task_id: first.id }] })
})

test('a failed withdrawal replaces the stream so the old departure cannot outlive the selection', async ({
  page,
  planner,
  request,
}) => {
  await seed(planner)
  const read = await reader(page, request, planner)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).status).toBe('live')
  const departure = watch(page, 'leave')
  await blur(page)
  expect((await departure).ok()).toBeTruthy()
  expect((await read()).status).toBe('departed')
  await page.route('**/api/selection', (route) =>
    route.request().postDataJSON().action === 'return' ? route.abort() : route.continue(),
  )
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/sync/events?display=5&selection=1')),
    focus(page),
  ])
  await button(page, 'Stop selecting').click()
  expect(await read()).toMatchObject({ status: 'empty', tasks: [] })
})

test('a transport failure while offline retries the focused stream without waiting for an online signal', async ({
  page,
  planner,
  request,
}) => {
  const { first } = await seed(planner)
  const read = await reader(page, request, planner)
  const now = Date.now()
  await page.clock.install({ time: new Date(now - 30000) })
  await observeStream(page)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).status).toBe('live')
  await page.clock.pauseAt(new Date(now))
  // No event on window announces a Planner server restart. Even a longer
  // outage must not push the retry beyond three seconds.
  let offline = true
  await page.route('**/api/sync/events*', (route) => (offline ? route.abort() : route.continue()))
  await page.evaluate(() => document.dispatchEvent(new Event('drop-stream')))
  for (const expected of ['2', '3', '4', '5']) {
    await page.clock.fastForward(3000)
    await expect(page.locator('body')).toHaveAttribute('data-drops', expected)
  }
  offline = false
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/sync/events?display=5&selection=1')),
    page.clock.fastForward(3000),
  ])
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
})

test('a successful refresh replaces a lost stream immediately and clears an expired source warning', async ({
  page,
  planner,
  request,
}) => {
  const { first } = await seed(planner)
  const read = await reader(page, request, planner)
  const now = Date.now()
  await page.clock.install({ time: new Date(now - 30000) })
  await observeStream(page)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).status).toBe('live')
  await page.clock.pauseAt(new Date(now))
  await page.evaluate(() => document.dispatchEvent(new Event('drop-stream')))
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/sync/events?display=5&selection=1')),
    page.evaluate(() => window.dispatchEvent(new Event('online'))),
  ])
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
  await page.route('**/api/selection', (route) =>
    route.request().postDataJSON().action === 'reply'
      ? route.continue()
      : route.fulfill({ status: 409, json: { error: { code: 'selection_expired', message: 'Expired' } } }),
  )
  await page.evaluate(() => document.dispatchEvent(new Event('drop-stream')))
  await blur(page)
  await expect(page.getByText(/Agents may see an earlier selection/)).toBeVisible()
  // The replacement stream must open while the retry timer is paused.
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/sync/events?display=5&selection=1')),
    focus(page),
  ])
  await expect(page.getByText(/Agents may see an earlier selection/)).toHaveCount(0)
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
})

test('the most recently focused of two windows takes ownership of the same pairing', async ({
  page,
  planner,
  request,
}) => {
  const { first, second } = await seed(planner)
  const read = await reader(page, request, planner)
  await observeStream(page)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
  await blur(page)
  const other = await page.context().newPage()
  await other.goto(planner.origin)
  await rows(other).last().press('x')
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(second.id)
  // The older but still visible window may reconnect for display and sync,
  // without silently taking selection ownership away from the focused one.
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/sync/events?display=5')),
    page.evaluate(() => document.dispatchEvent(new Event('drop-stream'))),
  ])
  expect((await read()).tasks[0]?.task_id).toBe(second.id)
  await blur(other)
  await focus(page)
  await expect.poll(async () => (await read()).tasks[0]?.task_id).toBe(first.id)
  await other.close()
  expect((await read()).tasks[0]?.task_id).toBe(first.id)
})

phoneTest(
  'the paired WebView mirrors visible rows and clears locally only while enabled',
  async ({ planner, phone }) => {
    const { first } = await seed(planner)
    const reports: Record<string, unknown>[] = []
    await phone.open(true, {
      selection(body) {
        reports.push(body)
        return { result: true }
      },
    })
    const page = phone.page
    await rows(page).first().press('x')
    await button(page, 'Select all').click()
    expect(reports).toEqual([])
    await phone.notify({ event: 'selection_status', enabled: true, failed: false })
    await expect.poll(() => reports.at(-1)?.tasks).toHaveLength(2)
    await filter(page).fill('Pack')
    await expect
      .poll(() => reports.at(-1))
      .toEqual({ tasks: [first.id], hidden_count: 1, generation: phone.snapshot.seq })
    await button(page, 'Stop selecting').click()
    await expect.poll(() => reports.at(-1)?.tasks).toEqual([])
    await phone.notify({ event: 'selection_status', enabled: true, failed: true })
    await expect(page.getByText(/Agents may see an earlier selection/)).toBeVisible()
    await phone.notify({ event: 'selection_status', enabled: false, failed: false })
    await expect(page.getByText(/Agents may see an earlier selection/)).toHaveCount(0)
    const before = reports.length
    await rows(page).first().press('x')
    await expect(page.getByText('1 selected')).toBeVisible()
    expect(reports).toHaveLength(before)
    expect(phone.network).toEqual([])
  },
)

test('an expired withdrawal reconnects without warning about already-withdrawn rows', async ({
  page,
  planner,
  request,
}) => {
  await seed(planner)
  const read = await reader(page, request, planner)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).status).toBe('live')
  await Promise.all([watch(page, 'leave'), blur(page)])
  await page.route('**/api/selection', (route) =>
    route.request().postDataJSON().action === 'return'
      ? route.fulfill({ status: 409, json: { error: { code: 'selection_expired', message: 'Expired' } } })
      : route.continue(),
  )
  const claim = '**/api/sync/events?display=5&selection=1'
  const gate = hold()
  await page.route(claim, async (route) => {
    await gate.promise
    await route.continue()
  })
  try {
    await Promise.all([page.waitForRequest(claim), focus(page)])
    await expect(page.getByText(/Agents may see an earlier selection/)).toHaveCount(0, { timeout: 1500 })
  } finally {
    gate.resolve()
  }
  await expect.poll(async () => (await read()).status).toBe('live')
})

test('a failed second pull leaves the dropped stream retry scheduled', async ({ page, planner, request }) => {
  const read = await reader(page, request, planner)
  const now = Date.now()
  await page.clock.install({ time: new Date(now - 30000) })
  await observeStream(page)
  await expect.poll(async () => (await read()).status).toBe('empty')
  await page.clock.pauseAt(new Date(now))
  const gate = hold()
  let pulls = 0
  const path = '**/api/sync/pull?*'
  await page.route(path, async (route) => {
    if (++pulls === 1) await gate.promise
    if (pulls === 2) await route.abort()
    else await route.continue()
  })
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.evaluate(() => document.dispatchEvent(new Event('drop-stream')))
  await Promise.all([page.waitForRequest(path), refresh()])
  await refresh()
  const failed = page.waitForEvent('requestfailed', (r) => r.url().includes('/api/sync/pull?'))
  gate.resolve()
  await failed
  await expect(page.getByText('Reconnecting to Planner…')).toBeVisible()
  await Promise.all([
    page.waitForRequest('**/api/sync/events?display=5&selection=1', { timeout: 2500 }),
    page.clock.fastForward(3001),
  ])
  await expect.poll(async () => (await read()).status).toBe('empty')
})
