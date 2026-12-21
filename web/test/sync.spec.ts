import type { Page } from '@playwright/test'
import { test, expect } from './fixture'
import type { Pull } from '../src/feed'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const pulls = '**/api/sync/pull?*'
const focus = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')))
const idle = async (page: Page) => {
  const response = page.waitForResponse(pulls)
  await focus(page)
  return (await (await response).json()) as Pull
}

test('a star reaches two paired browsers with one item each, no schedule refresh and no full reads', async ({
  page,
  planner,
  browser,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', {
    list_id,
    title: 'Feedback',
    session: { day: new Date(Date.now() + 86400000).toISOString().slice(0, 10), start: '09:00', minutes: 30 },
  })
  await expect(button(page, 'Actions for Feedback')).toBeVisible()
  const observer = await browser.newPage()
  try {
    await planner.pair(observer)
    for (const p of [page, observer]) await idle(p)
    const reads: string[] = []
    const changed = [page, observer].map((p) => {
      p.on('request', (r) => {
        const path = new URL(r.url()).pathname
        if (['/api/sync/pull', '/api/alarms', '/api/state'].includes(path)) reads.push(path)
      })
      return p.waitForResponse(pulls)
    })
    await button(page, 'Actions for Feedback').click()
    await page.getByRole('menuitem', { name: 'Star task' }).click()
    for (const p of [page, observer]) await expect(p.locator('.listTitle .star')).toBeVisible()
    const snapshot = await planner.state()
    for (const res of await Promise.all(changed)) {
      const delta = (await res.json()) as Pull
      expect(delta.after).toEqual(snapshot.seq - 1)
      expect(delta.items).toEqual(snapshot.items)
    }
    expect(reads).toEqual(['/api/sync/pull', '/api/sync/pull'])
    const same = await idle(observer)
    expect(same.seq).toBe(snapshot.seq)
    expect(same.after).toBe(snapshot.seq)
    expect(same.items).toEqual([])
    expect(same.settings).toEqual({})
    expect(reads).toHaveLength(3)
  } finally {
    await observer.close()
  }
})

test('the editor keeps its draft through a concurrent create and never submits an unrelated deletion', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'First' })
  await page.locator('.listTitle').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Edited')
  const response = page.waitForResponse(pulls)
  await planner.op('create_task', { list_id, title: 'Concurrent' })
  await response
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Edited')
  const batch = page.waitForRequest('**/api/batch')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.listTitle')).toHaveText(['Edited', 'Concurrent'])
  expect((await batch).postDataJSON().steps.map((s: { name: string }) => s.name)).toEqual(['update_task'])
  expect((await planner.state()).items.map((i) => i.title)).toEqual(['Edited', 'Concurrent'])
})

test('a committed quick entry clears once despite failed catch-up and the next check closes the gap', async ({
  page,
  planner,
}) => {
  const input = page.getByRole('textbox', { name: 'New task', exact: true })
  await page.route(pulls, (route) => route.abort())
  await input.fill('Save once')
  await input.press('Enter')
  await expect(input).toHaveValue('')
  await expect(page.locator('.plannerFault')).toContainText('Reconnecting')
  expect((await planner.state()).items.map((i) => i.title)).toEqual(['Save once'])
  await page.unroute(pulls)
  await focus(page)
  await expect(page.locator('.listTitle')).toHaveText(['Save once'])
  await expect(page.locator('.plannerFault')).toHaveCount(0)
})

test('the newest appearance choice stays visible during an older pull and simultaneous item edit', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await button(page, 'Appearance').click()
  const first = button(page, 'Twilight'),
    latest = button(page, 'Paper')
  let release!: () => void, notify!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  const requested = new Promise<void>((resolve) => {
    notify = resolve
  })
  await page.route(
    pulls,
    async (route) => {
      const response = await route.fetch()
      notify()
      await blocked
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  await first.click()
  await requested
  await latest.click()
  await expect(latest).toHaveAttribute('aria-pressed', 'true')
  await latest.evaluate((element) => {
    new MutationObserver(() => {
      if (element.getAttribute('aria-pressed') !== 'true') element.setAttribute('data-reverted', 'true')
    }).observe(element, { attributes: true, attributeFilter: ['aria-pressed'] })
  })
  await planner.op('create_task', { list_id, title: 'New item' })
  release()
  await expect.poll(async () => (await planner.state()).settings.themes).toEqual({ selected: 'paper', custom: [] })
  await expect(latest).toHaveAttribute('aria-pressed', 'true')
  await expect(latest).not.toHaveAttribute('data-reverted', 'true')
  await page.keyboard.press('Escape')
  await expect(page.locator('.listTitle')).toHaveText('New item')
})
