import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import type { Page } from '@playwright/test'
import type { Alarm, Snapshot } from '../src/store'
import { test as base, expect, type Planner } from './fixture'

const executable =
  process.env.PLANNER_BRIDGE ??
  fileURLToPath(new URL('../../offline/target/debug/examples/bridge', import.meta.url))
type Cursor = { epoch: string; after: number; format: number; pending: number; conflicts: unknown[] }

// One process per operation. The only state shared between calls is the
// opaque SQLite row. Keep server authentication entirely outside the page.
export class Phone {
  private db = new DatabaseSync(':memory:')
  private token = ''
  readonly network: string[] = []
  readonly displayActions: string[] = []
  readonly server = {
    origin: '',
    connection: 'local',
    twoAddresses: false,
    switching: false,
    problem: '',
    syncing: false,
  }
  refreshes = 0
  private displayStream?: AbortController
  now = Date.parse('2030-02-01T08:00:00Z')
  readonly page: Page
  private readonly planner: Planner

  constructor(page: Page, planner: Planner) {
    this.page = page
    this.planner = planner
    this.server.origin = planner.origin
    this.db.exec('CREATE TABLE plan(id INTEGER PRIMARY KEY, state TEXT)')
    page.on('request', (r) => {
      if (new URL(r.url()).pathname.startsWith('/api/')) this.network.push(r.url())
    })
  }

  async close() {
    this.displayStream?.abort()
    await this.page.close()
    this.db.close()
  }

  private frame(op: string, arg: unknown = {}) {
    const saved = this.db.prepare('SELECT state FROM plan WHERE id=1').get()
    const state = saved ? JSON.parse(String(saved.state)) : null
    const frames = execFileSync(executable, {
      input: JSON.stringify({ state, now: this.now, op, arg }),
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
    this.editGroup([{ name, arguments: args }])
  }

  editGroup(steps: { name: string; arguments: Record<string, unknown> }[]) {
    this.run('edit', { operation_id: randomUUID(), action: 'batch', body: { steps } })
  }

  async notify(
    event:
      | { event: 'changed' | 'display_clear' }
      | { display: string }
      | { event: 'selection_status'; enabled: boolean; failed: boolean } = { event: 'changed' },
  ) {
    await this.page.evaluate((event) => {
      const port = window.PlannerAndroid as unknown as { onmessage: (e: { data: string }) => void }
      port.onmessage({ data: JSON.stringify(event) })
    }, event)
  }

  // Forward only display hints. Deliberately hold change signals until the
  // test calls pull(), so the request can outrun replication.
  async watchDisplay() {
    this.displayStream = new AbortController()
    const response = await fetch(this.planner.origin + '/api/sync/events?display=4', {
      signal: this.displayStream.signal,
      headers: { Authorization: 'Bearer ' + this.token },
    })
    expect(response.ok).toBeTruthy()
    const reader = response.body!.getReader()
    return async () => {
      let buffer = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) throw Error('Display stream disconnected')
        buffer += Buffer.from(value).toString()
        const id = buffer.match(/event: display\ndata: ([-a-f0-9]+)\n/)?.[1]
        if (!id) continue
        await this.notify({ display: id })
        return
      }
    }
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

  async tick(now: number) {
    this.now = now
    await this.page.clock.setFixedTime(now)
    await this.notify()
  }

  async open(paired = false, methods: Record<string, (body: Record<string, unknown>) => object> = {}) {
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
    await this.page.clock.setFixedTime(this.now)
    await this.page.exposeFunction('phoneRequest', async (method: string, arg: Record<string, unknown>) => {
      if (Object.hasOwn(methods, method)) return methods[method](arg)
      if (method === 'requestShare') return { result: true }
      if (method === 'refresh' && this.displayStream) {
        this.refreshes++
        return { result: true }
      }
      if (method === 'display' && this.displayStream) {
        const response = await fetch(this.planner.origin + '/api/display', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' },
          body: JSON.stringify(arg),
        })
        expect(response.ok).toBeTruthy()
        this.displayActions.push((arg as { action: string }).action)
        return { result: await response.json() }
      }
      if (!['status', 'snapshot', 'alarms', 'edit', 'resolve'].includes(method))
        throw Error('Unexpected method ' + method)
      const { result, error } = this.frame(method, arg)
      if (error) return { status: error.code === 'conflict' ? 409 : 400, error }
      if (method === 'status')
        return {
          result: {
            ...result,
            lastSync: paired ? this.now : 0,
            problem: '',
            syncing: false,
            ...(paired && this.server),
            enabled: true,
            through: this.now + 30 * 86400000,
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

export const test = base.extend<{ phone: Phone }>({
  phone: async ({ planner, browser }, use) => {
    const phone = new Phone(await browser.newPage({ timezoneId: 'UTC' }), planner)
    try {
      await use(phone)
    } finally {
      await phone.close()
    }
  },
})
