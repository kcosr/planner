import type { Page } from '@playwright/test'
import { expect, scheduleTask } from './fixture'
import { test } from './phone'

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
