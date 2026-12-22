import type { Page, Locator } from '@playwright/test'
import { android, share } from './androidShare'
import { expect, test, chooseView, chooseScheduleList, type Planner } from './fixture'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 384, height: 730 } })

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const editor = (page: Page) => page.getByRole('dialog', { name: 'Add shared task' })
const noteDialog = (page: Page) => page.getByRole('dialog', { name: 'Add note to existing task' })
const panel = (page: Page) => page.getByRole('region', { name: /^You already saved this link/ })
const back = (page: Page) => page.evaluate(() => window.plannerBack!())
const url = 'https://reading.example.test/story?q=one%20two&part=2#top'

async function save(planner: Planner, title: string, fields: Record<string, unknown> = {}) {
  const list_id = (await planner.state()).lists[0].id
  return planner.op('create_task', { title, list_id, url, ...fields })
}
const find = async (planner: Planner, id: string) => (await planner.state()).items.find((i) => i.id === id)!

test('a note goes below the newest text on the saved task, leaves the rest alone and can be undone', async ({
  page,
  planner,
}, info) => {
  const requests: string[] = []
  await page.route('https://reading.example.test/**', (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  const saved = await save(planner, 'Article', { notes: 'Original', due: '2030-02-07' })
  const before = await find(planner, saved.id)
  await android(page, planner, { subject: 'New headline', text: url + '\nA quote' })
  const dialog = editor(page)
  await expect(panel(page)).toBeVisible()
  // The choice stays in view instead of the keyboard opening on the title.
  await expect(dialog.getByLabel('Title', { exact: true })).not.toBeFocused()
  await expect(button(dialog, 'Add separate task')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('duplicate.png'), animations: 'disabled' })
  await button(dialog, 'Add note to Article').tap()
  const note = noteDialog(page).getByLabel('Note to add')
  await expect(note).toHaveValue('New headline\n\nA quote')
  await noteDialog(page).getByText('Current notes', { exact: true }).tap()
  await expect(noteDialog(page).getByText('Original', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('note.png'), animations: 'disabled' })
  // Going back keeps both unfinished texts.
  await note.fill('A quote\n- [ ] Check it')
  expect(await back(page)).toBe(true)
  await expect(noteDialog(page)).toHaveCount(0)
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('New headline')
  await button(dialog, 'Add note to Article').tap()
  await expect(note).toHaveValue('A quote\n- [ ] Check it')
  // Another device edits the note before this one is saved.
  await planner.op('update_task', { id: saved.id, expected_revision: saved.revision, notes: 'Edited' })
  await button(noteDialog(page), 'Add note').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Note added to Article')).toBeVisible()
  const after = await find(planner, saved.id)
  expect(after).toEqual({ ...before, revision: after.revision, notes: 'Edited\n\nA quote\n- [ ] Check it' })
  expect((await planner.state()).items).toHaveLength(1)
  await button(page, 'Undo last change').tap()
  await expect.poll(async () => (await find(planner, saved.id)).notes).toBe('Edited')
  expect(requests).toEqual([])
})

test('a completed task outside the view opens in place without changing the view, list or tab', async ({
  page,
  planner,
}, info) => {
  const office = await planner.op('create_list', { name: 'Office' })
  await planner.op('create_view', { name: 'Work', lists: [office.id] })
  const saved = await save(planner, 'Finished reading', { notes: 'Done with it' })
  await planner.op('complete_task', { id: saved.id, expected_revision: saved.revision })
  await android(page, planner)
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').tap()
  await chooseView(page, 'Work')
  await chooseScheduleList(page, 'Office')
  await share(page, { text: url })
  await expect(panel(page)).toContainText('Completed')
  await expect(panel(page)).toContainText('Inbox')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: info.outputPath('completed-dark.png'), animations: 'disabled' })

  await button(panel(page), 'Add note to Finished reading').tap()
  await expect(noteDialog(page).getByLabel('Note to add')).toHaveValue('')
  await expect(button(noteDialog(page), 'Add note')).toBeDisabled()
  await noteDialog(page).getByLabel('Note to add').fill('Seen again')
  await button(noteDialog(page), 'Add note').tap()
  await expect(page.getByText('Still completed · Hidden by Work')).toBeVisible()
  expect(await find(planner, saved.id)).toMatchObject({ done: true, notes: 'Done with it\n\nSeen again' })

  await share(page, { text: url })
  await button(panel(page), 'Open Finished reading').tap()
  const existing = page.getByRole('dialog', { name: 'Unscheduled task' })
  await expect(existing.getByLabel('Title', { exact: true })).toHaveValue('Finished reading')
  await expect(editor(page)).toHaveCount(0)
  await button(existing, 'Reopen task').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await find(planner, saved.id)).done).toBe(false)
  await expect(page.locator('.activeView')).toHaveText('Work')
  await expect(page.locator('.activeList')).toHaveText('Office')
  await expect(button(page.getByRole('navigation', { name: 'Main' }), 'Day')).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect((await planner.state()).items).toHaveLength(1)
})

test('every match is reachable, open work comes first and a separate task is still one tap', async ({
  page,
  planner,
}, info) => {
  const long = 'A very long saved title that wraps over a few lines on a narrow phone screen'
  const done = await save(planner, 'Finished copy')
  for (const title of [long, 'Second', 'Third']) await save(planner, title)
  await planner.op('complete_task', { id: done.id, expected_revision: done.revision })
  await save(planner, 'Different fragment', { url: url + '2' })
  const { lists } = await planner.state()
  await planner.op('create_event', { list_id: lists[0].id, title: 'Call', url, day: '2030-02-07', start: '09:00' })
  await page.setViewportSize({ width: 320, height: 640 })
  await android(page, planner, { subject: 'Separate', text: url })
  const rows = panel(page).getByRole('listitem')
  await expect(panel(page).getByRole('heading')).toHaveText('You already saved this link in 4 tasks')
  await expect(rows.locator('.duplicateTask > b')).toHaveText(['Third', 'Second', long])
  await button(panel(page), 'Show 1 more').tap()
  await expect(rows.last()).toContainText('Finished copy')
  await expect(rows).toHaveCount(4)
  await page.screenshot({ path: info.outputPath('narrow.png'), animations: 'disabled' })
  expect(await page.evaluate(() => document.querySelector('dialog')!.scrollWidth)).toBeLessThanOrEqual(320)
  await button(editor(page), 'Add separate task').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const items = (await planner.state()).items.filter((i) => i.url === url && !i.event)
  expect(items.map((i) => i.title).sort()).toEqual([long, 'Finished copy', 'Second', 'Separate', 'Third'].sort())
})

test('queued shares see earlier additions, wait behind an opened task and follow URL corrections', async ({
  page,
  planner,
}) => {
  await android(page, planner)
  await share(page, { subject: 'First', text: url })
  await share(page, { subject: 'Again', text: url })
  await share(page, { subject: 'Last', text: 'https://other.example.test/' })
  const dialog = editor(page)
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('First')
  await expect(dialog.getByLabel('Title', { exact: true })).toBeFocused()
  await expect(panel(page)).toHaveCount(0)
  await button(dialog, 'Add').tap()
  // The second share of the same link now has a saved task.
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Again')
  await expect(panel(page)).toContainText('First')
  await dialog.getByLabel('URL', { exact: true }).fill(url + '-other')
  await expect(panel(page)).toHaveCount(0)
  await expect(button(dialog, 'Add')).toBeEnabled()
  await dialog.getByLabel('URL', { exact: true }).fill(url)
  await dialog.getByLabel('Title', { exact: true }).fill('Changed draft')
  await button(panel(page), 'Open First').tap()
  const discard = page.getByRole('dialog', { name: 'Discard changes?' })
  await button(discard, 'Cancel').tap()
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Changed draft')
  await button(panel(page), 'Open First').tap()
  await button(discard, 'Discard changes').tap()
  const existing = page.getByRole('dialog', { name: 'Unscheduled task' })
  await expect(existing.getByLabel('Title', { exact: true })).toHaveValue('First')
  await expect(dialog).toHaveCount(0)
  await button(existing, 'Cancel').tap()
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Last')
  expect(await back(page)).toBe(true)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await planner.state()).items.map((i) => i.title)).toEqual(['First'])
})

test('a task deleted on another device keeps the typed note and the share', async ({ page, planner }) => {
  const saved = await save(planner, 'Temporary')
  await android(page, planner, { subject: 'Keep me', text: url })
  await button(panel(page), 'Add note to Temporary').tap()
  const note = noteDialog(page).getByLabel('Note to add')
  await note.fill('Important detail')
  await planner.op('delete_task', { id: saved.id, expected_revision: saved.revision })
  await expect(noteDialog(page).getByRole('alert')).toContainText('deleted or its link changed')
  await expect(note).toHaveValue('Important detail')
  await expect(button(noteDialog(page), 'Add note')).toBeDisabled()
  await button(noteDialog(page), 'Back').tap()
  await expect(panel(page)).toHaveCount(0)
  // The typed note is unsaved work, so leaving asks first.
  await button(editor(page), 'Cancel').tap()
  await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Cancel').tap()
  await button(editor(page), 'Add').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([{ title: 'Keep me', url }])
})

test('a failed save keeps the note, and a retry adds it once', async ({ page, planner }) => {
  const saved = await save(planner, 'Article')
  await android(page, planner, { text: url })
  await button(panel(page), 'Add note to Article').tap()
  await noteDialog(page).getByLabel('Note to add').fill('Only once')
  // Commit the change but lose the reply, including the automatic retry.
  let sent = 0
  await page.route('**/api/batch', async (route) => {
    if (sent++ === 0) await route.fetch()
    await route.abort()
  })
  await button(noteDialog(page), 'Add note').tap()
  await expect(noteDialog(page).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
  await expect(noteDialog(page).getByLabel('Note to add')).toHaveValue('Only once')
  await page.unroute('**/api/batch')
  await button(noteDialog(page), 'Retry').tap()
  await expect(noteDialog(page).getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0)
  expect((await find(planner, saved.id)).notes).toBe('Only once')
  await button(noteDialog(page), 'Add note').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Note added to Article')).toBeVisible()
  expect((await find(planner, saved.id)).notes).toBe('Only once')
})
