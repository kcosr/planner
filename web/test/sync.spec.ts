import type { Page } from '@playwright/test'
import { test, expect } from './fixture'
import { openPicker, pickerButton } from './picker'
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

test('a terminal stream error checks authority, reconnects once with backoff and receives later edits', async ({
  page,
  planner,
}) => {
  await page.addInitScript(() => {
    const Real = window.EventSource
    let connected = 0
    window.EventSource = class extends Real {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options)
        this.addEventListener('open', () => {
          document.body.dataset.streamCount = String(++connected)
        })
        document.addEventListener(
          'drop-stream',
          () => {
            this.close()
            this.dispatchEvent(new Event('error'))
            this.dispatchEvent(new Event('error'))
          },
          { once: true },
        )
      }
    }
  })
  await page.reload()
  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-stream-count', '1')
  const checks: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/api/sync/pull')) checks.push(r.url())
  })
  await page.evaluate(() => document.dispatchEvent(new Event('drop-stream')))
  await expect(body).toHaveAttribute('data-stream-count', '2')
  expect(checks).toHaveLength(1)
  await planner.op('create_task', { list_id: (await planner.state()).lists[0].id, title: 'After reconnect' })
  await expect(page.locator('.listTitle')).toHaveText('After reconnect')
})

test('a capitalization-only tag rename keeps an open draft savable', async ({ page, planner }) => {
  const tag = await planner.op('create_tag', { name: 'work' })
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Report', tags: [tag.id] })
  await page.locator('.listTitle').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Edited')
  await planner.op('rename_tag', { id: tag.id, expected_revision: tag.revision, name: 'Work' })
  await expect(page.locator('.entries .tagLink')).toHaveText('#Work')
  await button(page, 'Save').click()
  await expect(dialog).toHaveCount(0)
  const state = await planner.state()
  expect(state.tags).toMatchObject([{ id: tag.id, name: 'Work' }])
  expect(state.items[0]).toMatchObject({ title: 'Edited', tags: [tag.id] })
})

test('saving a task after a remote tag rename never recreates the old tag', async ({ page, planner }) => {
  const label = await planner.op('create_tag', { name: 'followup' })
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'First', tags: [label.id] })
  await page.locator('.listTitle').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Edited')
  const response = page.waitForResponse(pulls)
  const tag = (await planner.state()).tags[0]
  await planner.op('rename_tag', { id: tag.id, expected_revision: tag.revision, name: 'Important' })
  await response
  await expect(page.locator('.entries')).toContainText('Important')
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  await expect(dialog.getByRole('alert')).toContainText('Remove #followup')
  await expect(save).toBeDisabled()
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Edited')
  await button(page, 'Remove #followup').click()
  await button(page, 'Add tag').click()
  await dialog.getByRole('button', { name: '#Important', exact: true }).click()
  await save.click()
  await expect(dialog).toHaveCount(0)
  const state = await planner.state()
  expect(state.tags.map((t) => t.name)).toEqual(['Important'])
  expect(state.items[0]).toMatchObject({ title: 'Edited', tags: [label.id] })
})

test('an open task can be saved to its renamed list even if the old name was reused', async ({
  page,
  planner,
}) => {
  const list = (await planner.state()).lists[0]
  await planner.op('create_task', { list_id: list.id, title: 'First' })
  await page.locator('.listTitle').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Edited')
  await planner.op('rename_list', { id: list.id, expected_revision: list.revision, name: 'Errands' })
  await planner.op('create_list', { name: list.name })
  const save = dialog.getByRole('button', { name: 'Save', exact: true })
  await expect(pickerButton(dialog, 'List')).toHaveText('Choose a list')
  await expect(save).toBeDisabled()
  const picker = await openPicker(dialog, 'List')
  await expect(picker.getByRole('option')).toHaveText(['Errands', list.name])
  await picker.getByRole('option', { name: 'Errands', exact: true }).click()
  await save.click()
  await expect(dialog).toHaveCount(0)
  expect((await planner.state()).items[0]).toMatchObject({ title: 'Edited', list: list.id })
})

test('a valid cookie bootstraps again on rollback and a protocol change asks for an explicit reload', async ({
  page,
  planner,
}) => {
  await planner.op('create_task', { list_id: (await planner.state()).lists[0].id, title: 'Existing' })
  await expect(page.locator('.listTitle')).toHaveText('Existing')
  await page.route(
    pulls,
    (r) => r.fulfill({ status: 409, json: { error: { code: 'rollback', message: 'Rolled back.' } } }),
    { times: 1 },
  )
  const full = page.waitForResponse('**/api/sync/pull')
  await focus(page)
  expect((await full).ok()).toBe(true)
  await expect(page.locator('.listTitle')).toHaveText('Existing')
  await page.locator('.listTitle').click()
  const field = page.getByRole('dialog').getByLabel('Title', { exact: true })
  await field.fill('Draft')
  await page.route(
    pulls,
    async (r) => {
      const res = await r.fetch()
      await r.fulfill({ json: { ...(await res.json()), protocol: 1 } })
    },
    { times: 1 },
  )
  await focus(page)
  await expect(page.locator('.plannerFault')).toContainText('Planner was updated')
  await expect(field).toHaveValue('Draft')
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await expect(page.locator('.plannerFault')).toHaveCount(0)
  await expect(page.locator('.listTitle')).toHaveText('Existing')
})

test('a revision conflict with an empty delta repairs once in full and keeps the editor draft', async ({
  page,
  planner,
}) => {
  await planner.op('create_task', { list_id: (await planner.state()).lists[0].id, title: 'Existing' })
  await page.locator('.listTitle').click()
  const field = page.getByRole('dialog').getByLabel('Title', { exact: true })
  await field.fill('Draft')
  const seen: boolean[] = []
  page.on('request', (r) => {
    if (r.url().includes('/api/sync/pull')) seen.push(r.url().includes('?after='))
  })
  // Keep interception installed while the 409 triggers its immediate
  // recovery pull. Removing a one-shot route can stall that request in Chromium.
  let attempts = 0
  await page.route('**/api/batch', (route) => {
    attempts++
    return route.fulfill({ status: 409, json: { error: { code: 'conflict', message: 'Conflict' } } })
  })
  const refused = page.waitForResponse('**/api/batch')
  const delta = page.waitForResponse(pulls)
  const full = page.waitForResponse('**/api/sync/pull')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  expect((await refused).status()).toBe(409)
  const empty = (await (await delta).json()) as Pull
  expect(empty.after).toBe(empty.seq)
  expect(empty.items).toEqual([])
  expect(await (await full).json()).toMatchObject({ after: null, seq: empty.seq, items: [{ title: 'Existing' }] })
  await expect(field).toHaveValue('Draft')
  expect(attempts).toBe(1)
  expect(seen).toEqual([true, false])
})

test('a tag filter follows a renamed tag by ID across live pulls and reload', async ({ page, planner }) => {
  const tag = await planner.op('create_tag', { name: 'Followup' })
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Tagged item', tags: [tag.id] })
  await planner.op('create_task', { list_id, title: 'Other item' })
  await page.locator('.tagLink').click()
  await expect(page.locator('.listTitle')).toHaveText('Tagged item')
  await planner.op('rename_tag', {
    id: tag.id,
    name: 'Important',
    expected_revision: (await planner.state()).tags[0].revision,
  })
  await expect(page.getByRole('heading', { name: 'Important', exact: true })).toBeVisible()
  await expect(page.locator('.listTitle')).toHaveText('Tagged item')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Important', exact: true })).toBeVisible()
  await expect(page.locator('.listTitle')).toHaveText('Tagged item')
})
