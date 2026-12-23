import { test as base, expect, type Page } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import type { Snapshot } from '../src/store'

const root = fileURLToPath(new URL('../../', import.meta.url))
const binary = process.env.PLANNER_BINARY ?? path.join(root, 'target/debug/planner')
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PLANNER_')))
export type Planner = {
  readonly origin: string
  restart: () => Promise<void>
  code: () => Promise<string>
  pair: (page: Page) => Promise<void>
  op: (name: string, args: Record<string, unknown>) => Promise<any>
  state: () => Promise<Snapshot>
}
export const test = base.extend<{ planner: Planner }>({
  planner: async ({ page }, use) => {
    const temp = await mkdtemp(path.join(tmpdir(), 'planner-web-'))
    const db = path.join(temp, 'planner.db')
    const launch = () =>
      spawn(binary, ['serve', '--database', db, '--listen', '127.0.0.1:0', '--zone', 'UTC'], {
        stdio: ['ignore', 'pipe', 'inherit'],
        cwd: root,
        env,
      })
    let proc = launch()
    const stop = async () => {
      if (proc.exitCode !== null || proc.signalCode !== null) return
      const exit = once(proc, 'exit')
      proc.kill()
      await exit
    }
    const ready = async () => {
      let origin = ''
      const line = createInterface({ input: proc.stdout })
      for await (const text of line) {
        if (text.startsWith('Listening on ')) {
          origin = text.slice(13).trim()
          break
        }
      }
      line.close()
      if (!origin) throw Error('Planner exited before readiness')
      return origin
    }
    try {
      let origin = await ready()
      const code = async () =>
        execFileSync(binary, ['pair', '--database', db], { env, encoding: 'utf8' }).match(/\b\d{6}\b/)![0]
      const pair = async (p: Page) => {
        const res = await p.request.post(origin + '/api/pair', {
          data: { code: await code(), name: 'Test browser' },
          headers: { 'X-Planner': '1' },
        })
        expect(res.ok(), await res.text()).toBeTruthy()
        await p.goto(origin)
        await p.locator('main').first().waitFor()
      }
      await pair(page)
      await use({
        get origin() {
          return origin
        },
        restart: async () => {
          await page.goto('about:blank')
          await stop()
          proc = launch()
          origin = await ready()
          // The browser retains its cookie for the same IP. A new process and
          // a fresh HTTP origin ensure no state comes from a prior document.
          await page.goto(origin)
          await page.locator('main').first().waitFor()
        },
        code,
        pair,
        state: async () => (await page.request.get(origin + '/api/sync/pull')).json(),
        op: async (name, args) => {
          const data = { ...args }
          if (!/^(get_|list_|query_|find_|search)/.test(name)) data.operation_id ??= randomUUID()
          const res = await page.request.post(origin + '/api/ops/' + name, { data, headers: { 'X-Planner': '1' } })
          expect(res.ok(), await res.text()).toBeTruthy()
          return res.json()
        },
      })
    } finally {
      await stop()
      await rm(temp, { recursive: true, force: true })
    }
  },
})
export { expect }

/**
 * Ring deadlines in the current minute and return that time. The service keeps
 * its real clock and refuses a completion on a later date.
 */
export async function remindNow(page: Page, planner: Planner) {
  const when = Math.floor(Date.now() / 60000) * 60000
  const { settings } = await planner.state()
  const value = new Date(when).toISOString().slice(11, 16)
  const res = await page.request.post(planner.origin + '/api/preference', {
    headers: { 'X-Planner': '1' },
    data: { operation_id: randomUUID(), key: 'due_time', previous: settings.due_time ?? null, value },
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  return when
}

export async function scheduleTask(page: Page, title: string) {
  await page.getByRole('button', { name: 'Actions for ' + title, exact: true }).click()
  await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click()
}

export async function planMultipleTasks(page: Page, section: string) {
  await page.getByRole('button', { name: section, exact: true }).click()
  await page.getByRole('button', { name: 'Plan multiple tasks', exact: true }).click()
  const review = page.getByRole('dialog', { name: 'Plan multiple tasks', exact: true })
  await expect(review).toBeVisible()
  return review
}

export async function sidebarButton(page: Page, name: string) {
  const side = page.getByRole('complementary')
  const toggle = page.getByRole('button', { name: 'Toggle sidebar', exact: true })
  await toggle.waitFor()
  if (!(await side.isVisible())) await toggle.click()
  return side.getByRole('button', { name, exact: true })
}

export async function chooseView(page: Page, name: string) {
  await (await sidebarButton(page, name)).click()
  if (name === 'Everything') await expect(page.locator('.activeView')).toHaveCount(0)
  else await expect(page.locator('.activeView')).toHaveText(name)
}

export async function chooseScheduleList(page: Page, name: string) {
  await (await sidebarButton(page, name)).click()
  await expect(page.getByRole('complementary')).toHaveCount(0)
}
