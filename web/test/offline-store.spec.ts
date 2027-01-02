import { randomUUID } from 'node:crypto'
import { test, expect } from './fixture'
import type { Snapshot, Alarm } from '../src/store'

// Drive the real bundled repository through a simulated native message port.
// Only static assets may be requested over HTTP in this mode.
test('phone-only capture, Undo after restart, preferences and foreground alerts all use the local plan', async ({
  page,
  planner,
}) => {
  const list = {
    id: randomUUID(),
    name: 'Offline',
    color: '',
    revision: 1,
    order: 1,
    keep_on_list: false,
    exclude_from_search: false,
  }
  const first = {
    id: randomUUID(),
    list: list.id,
    title: 'Local reminder',
    revision: 1,
    order: 1,
    tags: [],
    plans: [],
    event: false,
    focus: false,
    done: false,
    due: null,
    due_alert: '',
    due_repeat: null,
    completions: [],
    notes: '',
    url: '',
    timing: '',
    checklist: [],
    keep_on_list: false,
    created_at: null,
  }
  const local: Snapshot & { undo_id: string | null } = {
    device_id: randomUUID(),
    epoch: randomUUID(),
    seq: 1,
    settings: { zone: 'UTC' },
    lists: [list],
    tags: [],
    views: [],
    items: [first],
    undo_id: null,
  }
  const alarm: Alarm = {
    id: 'active',
    item_id: first.id,
    revision: 1,
    title: first.title,
    at: Date.now(),
    body: 'Time for work',
    plan_id: null,
    day: '2027-01-14',
    kind: 'due',
  }
  let dismissed = false
  const actions: string[] = []
  const web: string[] = []
  let checks = 0
  await page.exposeFunction('phoneCall', (method: string, data: Record<string, unknown>) => {
    switch (method) {
      case 'snapshot':
        if (data.after === local.seq && data.device_id === local.device_id && data.epoch === local.epoch) {
          checks++
          return { unchanged: true, seq: local.seq }
        }
        return { ...local, alarm_seq: local.seq }
      case 'status':
        return {
          mode: 'local',
          pending: 0,
          blocked: 0,
          conflicts: [],
          lastSync: 0,
          problem: '',
          syncing: false,
          enabled: true,
          through: Date.now() + 86400000,
        }
      case 'alarms':
        return {
          alarm_seq: local.seq,
          alarms: dismissed ? [] : [alarm],
          enabled: true,
          through: Date.now() + 30 * 86400000,
        }
      case 'requestShare':
        return true
      case 'edit': {
        const { operation_id, action, body } = data as {
          operation_id: string
          action: string
          body: Record<string, unknown>
        }
        expect(operation_id).toBeTruthy()
        expect(body).not.toHaveProperty('operation_id')
        actions.push(action)
        local.seq++
        if (action === 'batch') {
          const [capture] = body.steps as {
            name: string
            arguments: { id: string; title: string; list_id: string }
          }[]
          expect(capture.name).toBe('create_task')
          expect(capture.arguments.list_id).toBe(list.id)
          local.items.push({
            ...first,
            id: capture.arguments.id,
            title: capture.arguments.title,
            order: 2,
            revision: local.seq,
          })
          local.undo_id = operation_id
        } else if (action === 'undo') {
          expect(body.undo_id).toBe(local.undo_id)
          local.items.pop()
          local.undo_id = null
        } else if (action === 'preference') {
          local.settings[String(body.key)] = body.value
        } else if (action === 'dismiss_reminder') {
          expect(body.id).toBe(alarm.id)
          expect(body.expected_revision).toBe(1)
          dismissed = true
        } else throw Error('Unexpected action ' + action)
        return { seq: local.seq, undoable: action === 'batch' }
      }
      default:
        throw Error('Unexpected request ' + method)
    }
  })
  await page.addInitScript(() => {
    const port = {
      onmessage(_: { data: string }) {},
      async postMessage(message: string) {
        const { id, method, body } = JSON.parse(message)
        const { phoneCall } = window as unknown as {
          phoneCall: (method: string, data: unknown) => Promise<unknown>
        }
        const result = await phoneCall(method, body)
        if (method === 'edit') port.onmessage({ data: JSON.stringify({ event: 'changed' }) })
        port.onmessage({ data: JSON.stringify({ id, result }) })
      },
    }
    Object.assign(window, { PlannerAndroid: port })
  })
  page.on('request', (r) => {
    if (new URL(r.url()).pathname.startsWith('/api/')) web.push(r.url())
  })
  await page.goto(planner.origin)
  const titles = page.locator('.listTitle')
  await expect(titles).toHaveText([first.title])
  await expect(page.locator('.withBell i')).toHaveCount(0)
  const alerts = page.locator('.plannerAlerts article')
  await expect(alerts).toHaveCount(0)
  // Native delivery consumed the alert just before the WebView became hidden.
  await page.evaluate((alarm) => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    const bridge = window.PlannerAndroid as unknown as { onmessage: (r: { data: string }) => void }
    for (let n = 0; n < 2; n++) bridge.onmessage({ data: JSON.stringify({ event: 'alarm', alarm }) })
  }, alarm)
  await expect(alerts).toHaveCount(1)
  // A different alert time arrived by background sync. Android may deliver
  // the tap before onResume, when the WebView still ignores changed events.
  local.seq++
  alarm.at += 3600000
  await page.evaluate(({ id, at }) => {
    window.dispatchEvent(new CustomEvent('planner:alert', { detail: { id, at, view: 'snooze' } }))
  }, alarm)
  const choices = page.getByRole('dialog', { name: 'Reminder', exact: true })
  await expect(choices.getByLabel('Date')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(choices).toHaveCount(0)
  await expect(alerts).toHaveCount(0)
  local.seq++
  first.title = alarm.title = 'Fresh on phone'
  await page.evaluate((detail) => window.dispatchEvent(new CustomEvent('planner:open', { detail })), first.id)
  await expect(page.getByRole('dialog').getByLabel('Title', { exact: true })).toHaveValue(first.title)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.evaluate((alarm) => {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    const bridge = window.PlannerAndroid as unknown as { onmessage: (r: { data: string }) => void }
    bridge.onmessage({ data: JSON.stringify({ event: 'alarm', alarm }) })
  }, alarm)
  await expect(alerts).toHaveCount(1)
  await alerts.getByRole('button', { name: 'Dismiss' }).click()
  await expect(alerts).toHaveCount(0)
  await expect.poll(() => dismissed).toBe(true)
  const input = page.getByRole('textbox', { name: 'New task', exact: true })
  await input.fill('Saved on phone')
  await input.press('Enter')
  await expect(titles).toHaveText([first.title, 'Saved on phone'])
  await page.reload()
  await page.getByRole('button', { name: 'Undo last change' }).click()
  await expect(titles).toHaveText([first.title])
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await page.getByRole('button', { name: 'Paper', exact: true }).click()
  await expect.poll(() => local.settings.themes).toEqual({ selected: 'paper', custom: [] })
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => checks).toBeGreaterThan(0)
  expect(actions).toEqual(['dismiss_reminder', 'batch', 'undo', 'preference'])
  expect(web).toEqual([])
})
