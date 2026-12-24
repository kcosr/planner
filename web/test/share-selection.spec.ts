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
        document.addEventListener('drop-stream', () => this.dispatchEvent(new Event('error')), { once: true })
      }
    }
  })
  await page.reload()
}

async function delayDeparture(page: Page) {
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/selection', async (route) => {
    if (route.request().postDataJSON().action === 'leave') await held
    await route.continue()
  })
  const sent = page.waitForRequest((r) => selection(r.url()) && r.postDataJSON().action === 'leave')
  await blur(page)
  await sent
  return release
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
  const visibility = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  const departure = watch(page, 'leave')
  await blur(page)
  await visibility(true)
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
  await visibility(false)
  await expect.poll(async () => (await read()).status).toBe('live')
  await button(page, 'Stop selecting').click()
  expect(await read()).toMatchObject({ status: 'empty', tasks: [] })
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
    page.waitForResponse((r) => r.url().endsWith('/api/sync/events?display=2&selection=1')),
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
  await observeStream(page)
  await rows(page).first().press('x')
  await expect.poll(async () => (await read()).status).toBe('live')
  // The first retry fails before the connection comes back. No event on
  // window announces a Planner server restart.
  let offline = true
  await page.route('**/api/sync/events*', (route) => {
    if (!offline) return route.continue()
    offline = false
    return route.abort()
  })
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/sync/events?display=2&selection=1')),
    page.evaluate(() => document.dispatchEvent(new Event('drop-stream'))),
  ])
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
    page.waitForResponse((r) => r.url().endsWith('/api/sync/events?display=2')),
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
