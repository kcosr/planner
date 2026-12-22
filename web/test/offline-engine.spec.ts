import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import type { Alarm, Snapshot } from '../src/store'
import { test as base, expect, scheduleTask, type Planner } from './fixture'

const executable =
  process.env.PLANNER_BRIDGE ??
  fileURLToPath(new URL('../../offline/target/debug/examples/bridge', import.meta.url))
const now = Date.parse('2030-02-01T08:00:00Z')
type Cursor = { epoch: string; after: number; format: number; pending: number; conflicts: unknown[] }

// One process per operation. The only state shared between calls is the
// opaque SQLite row. Keep server authentication entirely outside the page.
class Phone {
  private db = new DatabaseSync(':memory:')
  private token = ''
  readonly network: string[] = []
  readonly page: Page
  private readonly planner: Planner

  constructor(page: Page, planner: Planner) {
    this.page = page
    this.planner = planner
    this.db.exec('CREATE TABLE plan(id INTEGER PRIMARY KEY, state TEXT)')
    page.on('request', (r) => {
      if (new URL(r.url()).pathname.startsWith('/api/')) this.network.push(r.url())
    })
  }

  async close() {
    await this.page.close()
    this.db.close()
  }

  private frame(op: string, arg: unknown = {}) {
    const saved = this.db.prepare('SELECT state FROM plan WHERE id=1').get()
    const state = saved ? JSON.parse(String(saved.state)) : null
    const frames = execFileSync(executable, {
      input: JSON.stringify({ state, now, op, arg }),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    }).split('\n')
    const header = JSON.parse(frames[0])
    if (frames.length === 2) this.db.prepare('INSERT OR REPLACE INTO plan VALUES(1,?)').run(frames[1])
    return header
  }

  private run<T>(op: string, arg?: unknown): T {
    const { result, error } = this.frame(op, arg)
    if (error) throw Error(error.message)
    return result
  }

  get snapshot() {
    return this.run<Snapshot>('snapshot')
  }
  get status() {
    return this.run<Cursor>('status')
  }
  get alarms() {
    return this.run<{ alarms: Alarm[] }>('alarms').alarms
  }

  edit(name: string, args: Record<string, unknown>) {
    const steps = [{ name, arguments: args }]
    this.run('edit', { operation_id: randomUUID(), action: 'batch', body: { steps } })
  }

  async notify() {
    await this.page.evaluate(() => {
      const port = window.PlannerAndroid as unknown as { onmessage: (e: { data: string }) => void }
      port.onmessage({ data: JSON.stringify({ event: 'changed' }) })
    })
  }

  private async sync(path: string, body?: string) {
    const headers: Record<string, string> = { Authorization: 'Bearer ' + this.token }
    if (body) {
      headers['Content-Type'] = 'application/json'
      headers['X-Planner-Operation'] = JSON.parse(body).operation_id
      headers['X-Planner-SHA256'] = createHash('sha256').update(body).digest('hex')
    }
    const result = await fetch(this.planner.origin + '/api/sync/' + path, {
      headers,
      body,
      method: body ? 'POST' : 'GET',
    })
    if (!result.ok) throw Error(path + ' returned ' + result.status + ': ' + (await result.text()))
    return result.json()
  }

  async pull() {
    const { after, format, epoch } = this.status
    this.run(
      'pull',
      await this.sync('pull?' + new URLSearchParams({ after: String(after), format: String(format), epoch })),
    )
    await this.notify()
  }

  async settleLostReply() {
    const body = this.run<string>('attempt')
    const accepted = await this.sync('push', body)
    const retry = this.run<string>('attempt')
    expect(retry).toBe(body)
    const receipt = await this.sync('settle', retry)
    expect(receipt).toEqual(accepted)
    this.run('receipt', { operation_id: JSON.parse(body).operation_id, receipt })
    await this.pull()
  }

  async open(paired = false) {
    if (paired) {
      const registration = await fetch(this.planner.origin + '/api/pair', {
        method: 'POST',
        headers: { 'X-Planner': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Phone', native: true, code: await this.planner.code() }),
      })
      expect(registration.ok).toBe(true)
      this.token = (await registration.json()).token
      this.run('pull', await this.sync('pull'))
    } else this.run('init', { zone: 'UTC' })
    await this.page.clock.setFixedTime(now)
    await this.page.exposeFunction('phoneRequest', (method: string, arg: unknown) => {
      if (method === 'requestShare') return { result: true }
      if (!['status', 'snapshot', 'alarms', 'edit', 'resolve'].includes(method))
        throw Error('Unexpected method ' + method)
      const { result, error } = this.frame(method, arg)
      if (error) return { status: error.code === 'conflict' ? 409 : 400, error }
      if (method === 'status')
        return {
          result: {
            ...result,
            lastSync: paired ? now : 0,
            problem: '',
            syncing: false,
            enabled: true,
            through: now + 30 * 86400000,
          },
        }
      return { result }
    })
    await this.page.addInitScript(() => {
      const port = {
        onmessage(_: { data: string }) {},
        async postMessage(message: string) {
          const { id, method, body } = JSON.parse(message)
          const { phoneRequest } = window as unknown as {
            phoneRequest: (method: string, arg: unknown) => Promise<{ result?: unknown; error?: unknown }>
          }
          const response = await phoneRequest(method, body)
          port.onmessage({ data: JSON.stringify({ id, ...response }) })
          if (!response.error && (method === 'edit' || method === 'resolve'))
            port.onmessage({ data: JSON.stringify({ event: 'changed' }) })
        },
      }
      Object.assign(window, { PlannerAndroid: port })
    })
    await this.page.goto(this.planner.origin)
    await this.page.locator('main').first().waitFor()
  }
}

const test = base.extend<{ phone: Phone }>({
  phone: async ({ planner, browser }, use) => {
    const phone = new Phone(await browser.newPage({ timezoneId: 'UTC' }), planner)
    try {
      await use(phone)
    } finally {
      await phone.close()
    }
  },
})
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const dialog = (p: Page) => p.getByRole('dialog').last()

async function capture(p: Page, title: string) {
  const entry = p.getByRole('textbox', { name: 'New task', exact: true })
  await entry.fill(title)
  await entry.press('Enter')
  await expect(entry).toHaveValue('')
}

async function rename(p: Page, title: string) {
  await p.locator('.listTitle').click()
  await dialog(p).getByLabel('Title', { exact: true }).fill(title)
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog(p)).toHaveCount(0)
  await expect(p.locator('.listTitle')).toHaveText(title)
}

test('phone-only editor, Day placement, scheduling, preferences and Undo survive Rust engine restarts', async ({
  phone,
  planner,
}) => {
  await phone.open()
  const p = phone.page
  await capture(p, 'Call')
  await p.locator('.listTitle').click()
  await dialog(p).getByLabel('Title', { exact: true }).fill('Call the studio')
  await dialog(p).getByLabel('Notes', { exact: true }).fill('First line\n東京 📎')
  await dialog(p).getByLabel('Due date').fill('2030-02-07')
  await dialog(p).getByLabel('Due reminder').selectOption('before')
  await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(p.locator('.listTitle')).toHaveText('Call the studio')
  await button(p, 'Appearance').click()
  await button(p, 'Paper').click()
  await expect.poll(() => phone.snapshot.settings.themes).toEqual({ selected: 'paper', custom: [] })
  await p.keyboard.press('Escape')
  await p.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
  await button(p, 'Next day').click()
  await capture(p, 'Collect print')
  await expect(p.locator('.agendaTask .listTitle')).toHaveText('Collect print')
  await scheduleTask(p, 'Collect print')
  await expect(dialog(p).getByLabel('Date', { exact: true })).toHaveValue('2030-02-02')
  await dialog(p).getByLabel('Start time').fill('10:00')
  await dialog(p).getByLabel('Session reminder').selectOption('15')
  await button(p, 'Add to Calendar').click()
  await expect(p.locator('.blockItem')).toContainText('Collect print')
  const [call, print] = phone.snapshot.items
  expect(call).toMatchObject({ notes: 'First line\n東京 📎', due: '2030-02-07', due_alert: 'before' })
  expect(print.plans.map((x) => x.start)).toEqual([null, 600])
  expect(phone.alarms).toContainEqual(
    expect.objectContaining({ item_id: print.id, at: Date.parse('2030-02-02T09:45:00Z') }),
  )
  await p.reload()
  await button(p, 'Undo last change').click()
  await expect(p.locator('.blockItem')).toHaveCount(0)
  expect(phone.snapshot.items[1].plans).toEqual([expect.objectContaining({ start: null, day: '2030-02-02' })])
  expect(phone.alarms.map((a) => a.item_id)).toEqual([call.id])
  expect(phone.status.pending).toBe(0)
  expect(phone.network).toEqual([])
  expect((await planner.state()).items).toEqual([])
})

test('a disconnected title edit reconciles with a real desktop edit, preserving the desktop star across a lost receipt', async ({
  page,
  phone,
  planner,
}) => {
  await capture(page, 'Original')
  await phone.open(true)
  const p = phone.page
  await rename(p, 'Phone title')
  expect(phone.status.pending).toBe(1)
  await rename(page, 'Desktop title')
  await button(page, 'Actions for Desktop title').click()
  await page.getByRole('menuitem', { name: 'Star task' }).click()
  await expect(page.locator('.listTitle .star')).toBeVisible()
  await phone.pull()
  expect(phone.status.conflicts).toHaveLength(1)
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  for (const label of ['Original', 'Phone title', 'Desktop title'])
    await expect(review.locator('.syncVersions')).toContainText(label)
  await review.getByRole('radio', { name: /Edit a combined version/ }).check()
  await review.getByLabel('Title', { exact: true }).fill('Combined title')
  await review.getByRole('button', { name: 'Apply choice' }).click()
  await expect(review).toHaveCount(0)
  await p.keyboard.press('Escape')
  await expect(p.locator('.listTitle')).toHaveText('Combined title')
  await phone.settleLostReply()
  await expect(page.locator('.listTitle')).toHaveText('Combined title')
  await expect(page.locator('.listTitle .star')).toBeVisible()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [], in_flight: false, awaiting_pull: false })
  expect(phone.snapshot.items).toEqual((await planner.state()).items)
  expect(phone.network).toEqual([])
})

test('offline Day list review rechecks changed deadlines across additions, moves and converted sessions', async ({
  phone,
  planner,
}, info) => {
  const list_id = (await planner.state()).lists[0].id
  for (const [title, due] of [
    ['Check tickets', '2030-01-28'],
    ['Pack bags', '2030-01-29'],
    ['Order taxi', '2030-01-30'],
  ]) {
    const { id: task_id } = await planner.op('create_task', { title, due, list_id })
    if (title === 'Pack bags') await planner.op('add_to_day_list', { task_id, day: '2030-01-28' })
    if (title === 'Order taxi')
      await planner.op('schedule_session', { task_id, day: '2030-01-29', start: '08:00', minutes: 30 })
  }
  const p = phone.page
  await p.setViewportSize({ width: 360, height: 720 })
  await phone.open(true)
  await p.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
  await p.locator('.attentionButton').click()
  await button(p, 'Plan multiple tasks').click()
  await expect(dialog(p)).toContainText('after its deadline')
  await p.screenshot({ path: info.outputPath('bring-offline.png'), animations: 'disabled' })
  await button(p, 'Bring 3 to Today').click()
  await expect(dialog(p)).toHaveCount(0)
  await p.reload()
  await expect(p.locator('.agendaTask .listTitle')).toHaveText(['Check tickets', 'Pack bags', 'Order taxi'])
  expect(phone.status.pending).toBe(1)
  for (const i of (await planner.state()).items) {
    expect(i.plans).toHaveLength(i.title === 'Check tickets' ? 0 : 1)
    await planner.op('set_due_date', { id: i.id, expected_revision: i.revision, due: '2030-01-31' })
  }
  await phone.pull()
  expect(phone.status.conflicts).toHaveLength(1)
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  await review.getByRole('radio', { name: /Use this phone/ }).check()
  await review.getByRole('button', { name: 'Apply choice' }).click()
  const warning = p.getByRole('dialog', { name: 'Work past the deadline' })
  for (const title of ['Check tickets', 'Pack bags', 'Order taxi']) {
    await expect(warning).toContainText(title)
    await expect(warning).toContainText('2030-01-31')
    await warning.getByRole('button', { name: 'Schedule anyway' }).click()
  }
  await expect(review).toHaveCount(0)
  await phone.settleLostReply()
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
  for (const i of (await planner.state()).items) {
    expect(i.due).toBe('2030-01-31')
    expect(i.plans).toMatchObject([{ day: '2030-02-01', start: null }])
  }
  expect(phone.network).toEqual([])
})

test('offline Calendar keeps scheduling pins and can undo a task deletion after a restart', async ({ phone }) => {
  await phone.open()
  const p = phone.page
  await capture(p, 'Collect supplies')
  await scheduleTask(p, 'Collect supplies')
  await dialog(p).getByLabel('Start time').fill('10:00')
  await dialog(p).getByLabel('Session reminder').selectOption('15')
  await button(p, 'Add to Calendar').click()
  const block = p.locator('.blockItem')
  await block.click()
  await button(p, 'Customize').click()
  await button(p, 'Pin Session or appointment reminder').click()
  await button(p, 'Done').click()
  await expect(dialog(p).getByLabel('Session reminder', { exact: true })).toHaveValue('15')
  await expect
    .poll(() => phone.snapshot.settings.shared)
    .toMatchObject({ schedulePins: ['placement', 'reminder'] })
  await p.reload()
  await block.click()
  await expect(dialog(p).getByLabel('Session reminder', { exact: true })).toHaveValue('15')
  await button(p, 'Actions for Collect supplies').click()
  await p.getByRole('menuitem', { name: 'Delete task' }).click()
  await dialog(p).getByRole('button', { name: 'Delete task' }).click()
  await expect(block).toHaveCount(0)
  expect(phone.snapshot.items).toHaveLength(0)
  expect(phone.alarms).toHaveLength(0)
  await p.reload()
  await button(p, 'Undo last change').click()
  await expect(block).toContainText('Collect supplies')
  expect(phone.alarms).toHaveLength(1)
  expect(phone.network).toEqual([])
})

test('a step moved offline keeps its place when a step renamed on the phone and removed on desktop is restored', async ({
  phone,
  planner,
}, info) => {
  const list_id = (await planner.state()).lists[0].id
  const checklist = ['Pack', 'Book', 'Print', 'Leave'].map((title) => ({ title }))
  await planner.op('create_task', { title: 'Trip', list_id, checklist })
  const p = phone.page
  await p.setViewportSize({ width: 360, height: 720 })
  await phone.open(true)
  const edit = async (change: () => Promise<void>) => {
    await p.locator('.stepsLink').click()
    await dialog(p).getByRole('button', { name: 'Edit checklist' }).click()
    await change()
    await dialog(p).getByRole('button', { name: 'Save', exact: true }).click()
    await expect(p.getByRole('dialog')).toHaveCount(0)
  }
  await edit(() => dialog(p).getByLabel('Step 2').fill('Book the night train'))
  await edit(async () => {
    const grip = dialog(p).getByRole('button', { name: 'Move Leave', exact: true })
    await grip.press('ArrowUp')
    await grip.press('ArrowUp')
  })
  await p.locator('.stepsLink').click()
  await dialog(p).getByLabel('Print').check()
  await dialog(p).getByRole('button', { name: 'Done', exact: true }).click()
  await expect(p.locator('.stepsLink')).toHaveText('1/4')
  expect(phone.status.pending).toBe(3)
  const titles = (items: Snapshot['items']) => items[0].checklist.map((s) => (s.done ? '*' : '') + s.title)
  const shown = ['Pack', 'Leave', 'Book the night train', '*Print']
  expect(titles(phone.snapshot.items)).toEqual(shown)

  const book = (await planner.state()).items[0].checklist[1]
  await planner.op('delete_step', { id: book.id, expected_revision: book.revision })
  await phone.pull()
  // The unrelated check is delivered. The move waits with the restored step.
  await phone.settleLostReply()
  expect(titles((await planner.state()).items)).toEqual(['Pack', '*Print', 'Leave'])
  expect(phone.status).toMatchObject({ pending: 2, conflicts: [expect.anything()] })
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  await expect(review).toContainText('Checklist steps')
  await expect(review.locator('.syncVersion.phone .savedSteps')).toContainText('Book the night train')
  await expect(review.locator('.syncVersion.server .savedSteps')).not.toContainText('Book')
  await p.screenshot({ path: info.outputPath('review.png') })
  await review.getByRole('radio', { name: /Use this phone/ }).check()
  await review.getByRole('button', { name: 'Apply choice' }).click()
  await expect(review).toHaveCount(0)
  expect(titles(phone.snapshot.items)).toEqual(shown)
  while (phone.status.pending) await phone.settleLostReply()
  expect(titles((await planner.state()).items)).toEqual(shown)
  // Local revisions count the phone's own edits. Everything else matches.
  const content = (items: Snapshot['items']) => items[0].checklist.map(({ revision: _, ...step }) => step)
  expect(content(phone.snapshot.items)).toEqual(content((await planner.state()).items))
  expect(phone.network).toEqual([])
})

test('both shared filters fit beside offline controls and survive a phone restart', async ({
  phone,
  planner,
}, info) => {
  const p = phone.page
  const list = 'Atlas conference planning'
  const view = 'Work and volunteering'
  const { id } = await planner.op('create_list', { name: list })
  await planner.op('create_view', { name: view, lists: [id] })
  await p.emulateMedia({ colorScheme: 'dark' })
  await phone.open(true)
  await button(p, view).click()
  await button(p, list).click()
  await capture(p, 'Offline agenda')
  await p.reload()
  const header = p.locator('.topbar')
  const clearView = button(p, 'Clear saved view · ' + view)
  const clearList = button(p, 'Clear list filter · ' + list)
  await expect(clearView).toBeVisible()
  await expect(clearList).toBeVisible()
  await p.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Calendar' }).click()
  await expect(button(p, 'Undo last change')).toBeVisible()
  await expect(header.locator('.syncControl')).toBeVisible()
  for (const width of [1440, 1132, 820, 761, 480, 390, 360, 320]) {
    await p.setViewportSize({ width, height: 710 })
    await expect(button(p, width > 760 ? 'New' : 'New item')).toBeInViewport({ ratio: 1 })
    await header.screenshot({ path: info.outputPath('badges-' + width + '.png') })
    for (const badge of [clearView, clearList]) {
      await expect(badge.locator('.lucide-x')).toBeInViewport({ ratio: 1 })
      expect.soft(await badge.locator('.clip').evaluate((el) => el.clientWidth), String(width)).toBeGreaterThan(24)
    }
    expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth), String(width)).toBe(0)
    expect((await header.boundingBox())!.height).toBeLessThan(width <= 510 ? 100 : 62)
  }
  await clearView.click()
  await expect(clearList).toBeVisible()
  for (const width of [401, 400, 384, 361, 320]) {
    await p.setViewportSize({ width, height: 710 })
    await expect(clearList.locator('.lucide-x')).toBeInViewport({ ratio: 1 })
    expect((await header.boundingBox())!.height).toBeLessThan(width <= 400 ? 100 : 62)
    expect(await clearList.locator('.clip').evaluate((el) => el.clientWidth)).toBeGreaterThan(
      width <= 400 ? 90 : 60,
    )
    if (width === 320 || width === 361)
      await header.screenshot({ path: info.outputPath('list-' + width + '.png') })
  }
  await clearList.click()
  await expect(header.locator('.activeFilters')).toHaveCount(0)
  await button(p, 'Toggle sidebar').click()
  await expect(button(p, 'All lists')).toHaveAttribute('aria-current', 'page')
  await expect(button(p, 'Everything')).toHaveAttribute('aria-pressed', 'true')
  expect(phone.network).toEqual([])
})

test('an offline share finds the saved task, and its note joins a later desktop edit after sync', async ({
  phone,
  planner,
}) => {
  const url = 'https://example.test/article'
  const list = (await planner.state()).lists[0]
  const saved = await planner.op('create_task', { list_id: list.id, title: 'Article', url, notes: 'Original' })
  await phone.open(true)
  const p = phone.page
  await p.evaluate((text) => {
    const data = JSON.stringify({ type: 'planner.share', subject: 'Headline', text })
    window.dispatchEvent(new MessageEvent('message', { data }))
  }, url)
  await button(p, 'Add note to Article').click()
  await dialog(p).getByLabel('Note to add').fill('From the train')
  await dialog(p).getByRole('button', { name: 'Add note', exact: true }).click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  expect(phone.snapshot.items).toMatchObject([{ title: 'Article', notes: 'Original\n\nFrom the train' }])
  expect(phone.status.pending).toBe(1)
  expect(phone.network).toEqual([])

  await planner.op('update_task', {
    id: saved.id,
    expected_revision: saved.revision,
    title: 'Renamed',
    notes: 'Edited on desktop',
  })
  await phone.pull()
  expect(phone.status.conflicts).toEqual([])
  await phone.settleLostReply()
  const [item] = (await planner.state()).items
  expect(item).toMatchObject({ title: 'Renamed', url, notes: 'Edited on desktop\n\nFrom the train' })
  expect(phone.snapshot.items).toMatchObject([{ title: 'Renamed', notes: item.notes }])
  expect(phone.status.pending).toBe(0)
})

test('an offline note waits for review when its task moved to another link, then keeps both notes', async ({
  phone,
  planner,
}) => {
  const url = 'https://example.test/article'
  const list = (await planner.state()).lists[0]
  const saved = await planner.op('create_task', { list_id: list.id, title: 'Article', url, notes: 'Original' })
  await phone.open(true)
  const p = phone.page
  await p.evaluate((text) => {
    const data = JSON.stringify({ type: 'planner.share', subject: 'Headline', text })
    window.dispatchEvent(new MessageEvent('message', { data }))
  }, url)
  await button(p, 'Add note to Article').click()
  await dialog(p).getByLabel('Note to add').fill('From the train')
  await dialog(p).getByRole('button', { name: 'Add note', exact: true }).click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  const other = 'https://example.test/other'
  await planner.op('update_task', {
    id: saved.id,
    expected_revision: saved.revision,
    url: other,
    notes: 'About the other page',
  })
  await phone.pull()
  expect(phone.status.conflicts).toHaveLength(1)
  expect(phone.snapshot.items).toMatchObject([{ url: other, notes: 'About the other page' }])
  await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await p.locator('.syncDifference').click()
  const review = p.getByRole('dialog', { name: 'Resolve differences' })
  await expect(review).toContainText('The link on this item changed')
  await expect(review.locator('.syncVersion.phone')).toContainText(url)
  await expect(review.locator('.syncVersion.server')).toContainText(other)
  await review.getByRole('radio', { name: /Use this phone/ }).check()
  await review.getByRole('button', { name: 'Apply choice' }).click()
  await expect(review).toHaveCount(0)
  await phone.settleLostReply()
  const [item] = (await planner.state()).items
  expect(item).toMatchObject({ url: other, notes: 'About the other page\n\nFrom the train' })
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
})

test('a note accepted for a task without a link is reviewed again if another device adds one first', async ({
  phone,
  planner,
}) => {
  const url = 'https://example.test/article'
  const list = (await planner.state()).lists[0]
  let saved = await planner.op('create_task', { list_id: list.id, title: 'Article', url, notes: 'Original' })
  await phone.open(true)
  const p = phone.page
  await p.evaluate((text) => {
    const data = JSON.stringify({ type: 'planner.share', subject: 'Headline', text })
    window.dispatchEvent(new MessageEvent('message', { data }))
  }, url)
  await button(p, 'Add note to Article').click()
  await dialog(p).getByLabel('Note to add').fill('From the train')
  await dialog(p).getByRole('button', { name: 'Add note', exact: true }).click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  const change = async (url: string) => {
    saved = await planner.op('update_task', { id: saved.id, expected_revision: saved.revision, url })
    await phone.pull()
  }
  const accept = async () => {
    expect(phone.status.conflicts).toHaveLength(1)
    await p.getByRole('button', { name: /Sync details.*needs review/ }).click()
    await p.locator('.syncDifference').click()
    const review = p.getByRole('dialog', { name: 'Resolve differences' })
    await review.getByRole('radio', { name: /Use this phone/ }).check()
    await review.getByRole('button', { name: 'Apply choice' }).click()
    await expect(review).toHaveCount(0)
    await p.keyboard.press('Escape')
    await expect(p.getByRole('dialog')).toHaveCount(0)
    expect(phone.status.conflicts).toEqual([])
  }
  await change('')
  await accept()
  await change('https://example.test/unrelated')
  expect(phone.snapshot.items).toMatchObject([{ notes: 'Original' }])
  expect((await planner.state()).items).toMatchObject([{ notes: 'Original' }])
  await change('')
  await accept()
  await phone.settleLostReply()
  expect((await planner.state()).items).toMatchObject([{ url: '', notes: 'Original\n\nFrom the train' }])
  expect(phone.status).toMatchObject({ pending: 0, conflicts: [] })
})

test('a notification left open for hours still opens its choices and finishes work on the phone', async ({
  phone,
}) => {
  await phone.open()
  const p = phone.page
  const task = randomUUID()
  phone.edit('create_task', {
    id: task,
    list_id: phone.snapshot.lists[0].id,
    title: 'Practice',
    due: '2030-02-20',
    session: {
      id: randomUUID(),
      day: '2030-02-01',
      start: '05:00',
      minutes: 30,
      repeat: 'daily',
      until: '2030-02-10',
    },
  })
  await phone.notify()
  await expect(p.locator('.listTitle')).toHaveText('Practice')
  // Three hours old, so the ordinary schedule no longer lists it.
  const rang = Date.parse('2030-02-01T05:00:00Z')
  const next = phone.alarms[0]
  expect(next.at).toBe(rang + 86400000)
  const id = next.id.replace('2030-02-02', '2030-02-01').replace(String(next.at), String(rang))
  const send = (view?: string) =>
    p.evaluate((detail) => window.dispatchEvent(new CustomEvent('planner:alert', { detail })), {
      id,
      at: rang,
      view,
    })
  const options = p.getByRole('dialog', { name: 'Reminder', exact: true })
  await send('snooze')
  await expect(options).toContainText('5 – 5:30 AM')
  await expect(options.getByLabel('Date')).toBeFocused()
  await options.getByRole('button', { name: /^Tomorrow morning/ }).click()
  await expect(p.locator('.toast').last()).toContainText('Snoozed until Tomorrow, 9 AM')
  expect(phone.alarms.find((a) => a.id === id)?.at).toBe(Date.parse('2030-02-02T09:00:00Z'))
  // The notification has the earlier time. It cannot act on the moved alert.
  await send()
  await expect(p.locator('.plannerFault')).toContainText('This reminder changed')
  await expect(options).toHaveCount(0)

  await p.evaluate((detail) => window.dispatchEvent(new CustomEvent('planner:alert', { detail })), {
    id,
    at: Date.parse('2030-02-02T09:00:00Z'),
  })
  await options.getByRole('button', { name: /^Finish session/ }).click()
  await expect(p.locator('.toast').last()).toContainText('Session finished')
  const saved = phone.snapshot.items.find((i) => i.id === task)!
  expect(saved.due).toBe('2030-02-20')
  expect(saved.plans.find((x) => x.repeat)).toMatchObject({ skip: ['2030-02-01'] })
  expect(phone.alarms[0].at).toBe(rang + 86400000)
  expect(phone.network).toEqual([])
})
