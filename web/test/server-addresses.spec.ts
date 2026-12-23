import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'
import { expect, sidebarButton } from './fixture'
import { test } from './phone'

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
const cloud = (page: Page) => page.getByRole('button', { name: /^Sync details/ })
const entry = (page: Page) => page.getByRole('textbox', { name: 'New task', exact: true })
const local = 'http://192.168.1.25:4180'
const tailscale = 'https://planner.example.net'
const offline = (name: string) => name + ' unavailable. Changes are saved on this phone.'

async function details(page: Page) {
  await cloud(page).click()
  const dialog = page.getByRole('dialog', { name: 'Sync details' })
  await expect(dialog).toBeVisible()
  return dialog
}

test('browser and phone-only plans have no saved address controls', async ({ page, phone, planner }) => {
  await expect(cloud(page)).toHaveCount(0)
  await (await sidebarButton(page, 'Devices and agents')).click()
  await expect(page.getByLabel('MCP endpoint', { exact: true })).toHaveValue(planner.origin + '/mcp')
  await phone.open()
  const p = phone.page
  const dialog = await details(p)
  await expect(dialog.locator('.syncDetails').getByRole('status')).toHaveText('Phone only')
  await expect(dialog.getByRole('group', { name: 'Connection' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /address/ })).toHaveCount(0)
  await p.keyboard.press('Escape')
  await (await sidebarButton(p, 'Settings')).click()
  await expect(p.getByRole('heading', { name: 'This phone' })).toBeVisible()
  await expect(button(p, 'Server addresses')).toHaveCount(0)
})

test('adding and removing the second address updates the open dialog and keeps the editor in Android', async ({
  phone,
}) => {
  const p = phone.page
  await p.setViewportSize({ width: 320, height: 568 })
  Object.assign(phone.server, { origin: local, problem: offline('Home') })
  const calls: unknown[] = []
  await phone.open(true, {
    addresses(body) {
      calls.push(body)
      return { result: true }
    },
  })
  await expect(cloud(p)).toHaveAccessibleName(/Offline/)
  const dialog = await details(p)
  const group = dialog.getByRole('group', { name: 'Connection' })
  await expect(dialog.getByText('Using Home')).toBeVisible()
  await expect(dialog.getByText(local)).toBeVisible()
  await expect(group).toHaveCount(0)
  await button(dialog, 'Server addresses').click()
  await expect.poll(() => calls).toEqual([{}])
  phone.server.twoAddresses = true
  await phone.notify()
  await expect(button(group, 'Home')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(group, 'Tailscale')).toHaveAttribute('aria-pressed', 'false')
  await expect(dialog.getByRole('textbox')).toHaveCount(0)
  await button(dialog, 'Server addresses').click()
  Object.assign(phone.server, { origin: tailscale, connection: 'tailscale', twoAddresses: false, problem: '' })
  await phone.notify()
  await expect(group).toHaveCount(0)
  await expect(dialog.getByText('Using Tailscale')).toBeVisible()
  await expect(dialog.getByText(tailscale)).toBeVisible()
  await expect(dialog).not.toContainText(local)
  await expect(button(dialog, 'Server addresses')).toBeVisible()
  expect(await p.evaluate(() => window.plannerBack?.())).toBe(true)
  await (await sidebarButton(p, 'Settings')).click()
  const settings = p.getByRole('dialog', { name: 'Settings' })
  await button(settings, 'Server addresses').click()
  await expect.poll(() => calls).toEqual([{}, {}, {}])
  await settings.getByRole('button', { name: /^Sync details/ }).click()
  await expect(dialog.getByText(tailscale)).toBeVisible()
  expect(await p.evaluate(() => window.plannerBack?.())).toBe(true)
  await expect(settings).toBeVisible()
  Object.assign(phone.server, {
    origin: '',
    problem: 'Couldn’t read server addresses. Your copy is still on this phone.',
  })
  await phone.notify()
  await settings.getByRole('button', { name: /^Sync details/ }).click()
  await expect(dialog.getByRole('alert')).toHaveText(phone.server.problem)
  await expect(dialog).not.toContainText(tailscale)
  await expect(dialog).toContainText('0 pending · 0 blocked · 0 to review')
  expect(phone.network).toEqual([])
})

test('correcting the fields updates status while the same address stays in use', async ({ phone }) => {
  const p = phone.page
  Object.assign(phone.server, { origin: tailscale, twoAddresses: true, problem: offline('Home') })
  await phone.open(true)
  const dialog = await details(p)
  const group = dialog.getByRole('group', { name: 'Connection' })
  await expect(button(group, 'Home')).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.getByText(tailscale)).toBeVisible()
  Object.assign(phone.server, { connection: 'tailscale', problem: offline('Tailscale') })
  await phone.notify()
  await expect(button(group, 'Tailscale')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(group, 'Home')).toHaveAttribute('aria-pressed', 'false')
  await expect(dialog.getByText('Using Tailscale')).toBeVisible()
  await expect(dialog.getByText(tailscale)).toBeVisible()
  await expect(dialog.getByRole('alert')).toHaveText(offline('Tailscale'))
  await expect(dialog).toContainText('Switch to Home')
})

test('an offline switch keeps the selected address, draft, filter and pending edit through retry', async ({
  phone,
}) => {
  const p = phone.page
  await p.setViewportSize({ width: 360, height: 740 })
  Object.assign(phone.server, { origin: local, twoAddresses: true, problem: offline('Home') })
  const sent: unknown[] = []
  await phone.open(true, {
    selectAddress(body) {
      sent.push(body)
      const origin = body.connection === 'tailscale' ? tailscale : local
      Object.assign(phone.server, { origin, connection: body.connection, switching: true, problem: '' })
      return { result: true }
    },
    refresh(body) {
      sent.push(body)
      phone.server.problem = 'Couldn’t verify this Planner server. Check the address and server version.'
      return { result: true }
    },
  })
  const draft = entry(p)
  await draft.fill('Saved locally')
  await draft.press('Enter')
  await expect(p.locator('.listTitle')).toHaveText('Saved locally')
  const filter = p.getByRole('searchbox', { name: 'Filter tasks' })
  await filter.fill('locally')
  await draft.fill('Keep typing')
  const before = phone.snapshot
  const dialog = await details(p)
  await expect(dialog.getByRole('alert')).toHaveText(offline('Home'))
  const remote = button(dialog, 'Tailscale')
  await remote.focus()
  await remote.press('Enter')
  await expect(dialog.locator('.syncDetails').getByRole('status')).toHaveText('Switching to Tailscale…')
  await expect(remote).toHaveAttribute('aria-pressed', 'true')
  await expect(remote).toBeFocused()
  await expect(dialog.getByText(tailscale)).toBeVisible()
  await expect(dialog).not.toContainText(local)
  await expect(button(dialog, 'Sync now')).toBeDisabled()
  expect(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true)
  Object.assign(phone.server, { switching: false, problem: offline('Tailscale') })
  await phone.notify()
  await expect(dialog.getByRole('alert')).toHaveText(offline('Tailscale'))
  await expect(dialog).toContainText('1 pending · 0 blocked · 0 to review')
  await expect(dialog).toContainText('Last successful sync')
  await remote.click()
  await button(dialog, 'Sync now').click()
  await expect(dialog.getByRole('alert')).toContainText('Couldn’t verify this Planner server')
  await expect(remote).toHaveAttribute('aria-pressed', 'true')
  expect(sent).toEqual([{ connection: 'tailscale' }, {}])
  expect(await p.evaluate(() => window.plannerBack?.())).toBe(true)
  await expect(cloud(p)).toHaveAccessibleName(/Offline.*1 pending/)
  await expect(draft).toHaveValue('Keep typing')
  await expect(filter).toHaveValue('locally')
  expect(phone.snapshot).toEqual(before)
  await p.reload()
  await details(p)
  await expect(remote).toHaveAttribute('aria-pressed', 'true')
  await button(dialog, 'Home').click()
  await expect(dialog.getByText(local)).toBeVisible()
  expect(sent.at(-1)).toEqual({ connection: 'local' })
  expect(phone.network).toEqual([])
})

test('a fast switch back supersedes a delayed bridge error', async ({ phone }) => {
  const p = phone.page
  Object.assign(phone.server, { origin: local, twoAddresses: true, syncing: true })
  let release!: () => void
  const waiting = new Promise<void>((resolve) => (release = resolve))
  const choices: unknown[] = []
  await phone.open(true, {
    async selectAddress({ connection }) {
      choices.push(connection)
      if (connection === 'tailscale') {
        await waiting
        return { status: 409, error: { code: 'cancelled', message: 'Old request failed' } }
      }
      phone.server.syncing = false
      return { result: true }
    },
  })
  const dialog = await details(p)
  await button(dialog, 'Tailscale').click()
  await expect(dialog.locator('.syncDetails').getByRole('status')).toHaveText('Switching to Tailscale…')
  await button(dialog, 'Home').click()
  await expect(dialog.locator('.syncDetails').getByRole('status')).toHaveText('Up to date')
  release()
  phone.server.problem = offline('Home')
  await phone.notify()
  await expect(dialog.getByRole('alert')).toHaveText(offline('Home'))
  await expect(button(dialog, 'Home')).toHaveAttribute('aria-pressed', 'true')
  expect(choices).toEqual(['tailscale', 'local'])
})

test('both MCP copy controls track the selected address and its replacement', async ({ phone }) => {
  const p = phone.page
  await p.setViewportSize({ width: 390, height: 844 })
  Object.assign(phone.server, { origin: local, twoAddresses: true })
  await phone.open(true, {
    admin({ path }) {
      if (path === '/api/access') return { result: { current: 'phone', clients: [], tools: [] } }
      if (path === '/api/agents') return { result: { id: 'test-agent', token: 'sample' } }
      throw Error('Unexpected admin operation')
    },
    selectAddress({ connection }) {
      Object.assign(phone.server, { origin: tailscale, connection })
      return { result: true }
    },
  })
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => (document.body.dataset.copied = text) },
    })
  })
  const dialog = await details(p)
  await button(dialog, 'Tailscale').click()
  await expect(dialog.getByText(tailscale)).toBeVisible()
  await p.keyboard.press('Escape')
  await (await sidebarButton(p, 'Devices and agents')).click()
  const endpoint = p.getByLabel('MCP endpoint · Tailscale', { exact: true })
  await expect(endpoint).toHaveValue(tailscale + '/mcp')
  const copy = button(p, 'Copy MCP endpoint · Tailscale')
  await copy.click()
  await expect(p.locator('body')).toHaveAttribute('data-copied', tailscale + '/mcp')
  await button(p, 'Add agent').click()
  await p.getByLabel('Agent name').fill('Reader')
  await button(p, 'Create agent').click()
  await expect(p.getByLabel('Agent credential', { exact: true })).toBeVisible()
  await expect(endpoint).toHaveValue(tailscale + '/mcp')
  phone.server.origin = 'https://new.example.net'
  await phone.notify()
  await expect(endpoint).toHaveValue(phone.server.origin + '/mcp')
  await copy.click()
  await expect(p.locator('body')).toHaveAttribute('data-copied', phone.server.origin + '/mcp')
  Object.assign(phone.server, { origin: local, connection: 'local' })
  await phone.notify()
  await expect(p.getByLabel('MCP endpoint · Home', { exact: true })).toHaveValue(local + '/mcp')
  await button(p, 'Copy MCP endpoint · Home').click()
  await expect(p.locator('body')).toHaveAttribute('data-copied', local + '/mcp')
  phone.server.origin = 'https://invalid.example.net/path'
  await phone.notify()
  await expect(p.getByLabel(/^MCP endpoint · /)).toHaveCount(0)
  await expect(p.getByText(/MCP endpoint unavailable/)).toBeVisible()
  expect(phone.network).toEqual([])
})

test('retiring a phone stream clears its offer and rejects a delayed open without replay', async ({ phone }) => {
  const p = phone.page
  Object.assign(phone.server, { origin: local, twoAddresses: true })
  const calls: unknown[] = []
  let release!: () => void
  const waiting = new Promise<void>((resolve) => (release = resolve))
  const delayed = randomUUID()
  await phone.open(true, {
    async display({ action, request_id }) {
      calls.push(action)
      if (request_id === delayed) await waiting
      return { result: { target: { screen: 'day', seq: 0 } } }
    },
    async selectAddress({ connection }) {
      await phone.notify({ event: 'display_clear' })
      Object.assign(phone.server, { origin: tailscale, connection })
      return { result: true }
    },
  })
  await entry(p).fill('Keep this draft')
  await phone.notify({ display: randomUUID() })
  const offer = p.getByRole('region', { name: 'Show on my device' })
  await expect(offer).toBeVisible()
  const dialog = await details(p)
  await button(dialog, 'Tailscale').click()
  await expect(dialog.getByText(tailscale)).toBeVisible()
  await expect(offer).toHaveCount(0)
  await p.keyboard.press('Escape')
  await expect(entry(p)).toHaveValue('Keep this draft')
  await entry(p).clear()
  await entry(p).blur()
  await phone.notify({ display: delayed })
  await expect.poll(() => calls).toEqual(['offer', 'open'])
  await phone.notify({ event: 'display_clear' })
  release()
  await entry(p).fill('New draft')
  await phone.notify({ display: randomUUID() })
  await expect(offer).toBeVisible()
  await button(offer, 'Dismiss').click()
  await expect.poll(() => calls).toEqual(['offer', 'open', 'offer', 'dismiss'])
  await expect(button(p.getByRole('navigation', { name: 'Main' }), 'Lists')).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(entry(p)).toHaveValue('New draft')
  expect(phone.network).toEqual([])
})
