import type { Page, Locator } from '@playwright/test'
import { expect, test, chooseView, chooseScheduleList, type Planner } from './fixture'
import { iso } from '../src/calendar'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 384, height: 730 } })

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const editor = (page: Page) => page.getByRole('dialog', { name: 'Add shared task' })
const url = 'https://reading.example.test/story?q=one%20two&part=2#top'

type Share = { text: string; subject?: string }
async function android(page: Page, planner: Planner, first?: Share) {
  await page.addInitScript((first) => {
    const queue = first ? [first] : []
    let requested = false
    function deliver() {
      if (!requested || !queue.length) return
      requested = false
      const data = JSON.stringify({ type: 'planner.share', subject: '', ...queue.shift() })
      window.dispatchEvent(new MessageEvent('message', { data }))
    }
    window.addEventListener('test:share', (e) => {
      queue.push((e as CustomEvent<Share>).detail)
      deliver()
    })
    window.PlannerAndroid = {
      refresh() {},
      requestShare() {
        requested = true
        deliver()
      },
    }
  }, first)
  await page.goto(planner.origin)
  await expect(page.locator('main')).toBeVisible()
}

const share = (page: Page, content: Share) =>
  page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('test:share', { detail }))
  }, content)

test('cold share opens an editable Inbox draft, then creates exactly one linked task with Undo', async ({
  page,
  planner,
}, info) => {
  const reading = await planner.op('create_list', { name: 'Reading' })
  const requests: string[] = []
  await page.route('https://reading.example.test/**', (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  await android(page, planner, { subject: 'Article', text: url + '\nRemember to follow up' })
  const dialog = editor(page)
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Article')
  await expect(dialog.getByLabel('List', { exact: true })).toHaveValue('Inbox')
  await expect(dialog.getByLabel('URL', { exact: true })).toHaveValue(url)
  await expect(dialog.getByLabel('Notes', { exact: true })).toHaveValue('Remember to follow up')
  expect((await planner.state()).items).toHaveLength(0)
  await page.screenshot({ path: info.outputPath('share.png'), animations: 'disabled' })
  await dialog.getByLabel('List', { exact: true }).selectOption('Reading')
  await dialog.getByLabel('Title', { exact: true }).fill('Review article')
  await button(dialog, 'Add').tap()
  await expect(dialog).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([
    { title: 'Review article', url, list: reading.id, notes: 'Remember to follow up', plans: [] },
  ])
  expect(requests).toEqual([])
  expect(page.url()).toBe(planner.origin + '/')
  await button(page, 'Undo last change').tap()
  await expect.poll(async () => (await planner.state()).items.length).toBe(0)
})

test('a share ignores the last view, list and Day date without changing them', async ({ page, planner }, info) => {
  const inbox = (await planner.state()).lists[0]
  const work = await planner.op('create_list', { name: 'Office' })
  await planner.op('create_view', { name: 'Work', lists: [work.id], focus: true })
  await android(page, planner)
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').tap()
  await button(page, 'Next day').tap()
  await chooseView(page, 'Work')
  await chooseScheduleList(page, 'Office')
  await button(page, 'Done').tap()
  const date = page.getByRole('button', { name: /^Choose date/ })
  const before = await date.innerText()
  await share(page, { text: url })
  const dialog = editor(page)
  await expect(dialog.getByLabel('List', { exact: true })).toHaveValue('Inbox')
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('reading.example.test')
  await button(dialog, 'Add').tap()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/Added to Inbox · Hidden by Work/)).toBeVisible()
  await expect(page.locator('.activeView')).toHaveText('Work')
  await expect(button(page, 'Done')).toHaveAttribute('aria-pressed', 'true')
  await expect(date).toHaveText(before)
  expect((await planner.state()).items).toMatchObject([{ list: inbox.id, plans: [], focus: false, tags: [], url }])
  await page.setViewportSize({ width: 320, height: 640 })
  await share(page, { text: 'Read the article\n' + url })
  await expect(dialog).toBeVisible()
  await page.screenshot({ path: info.outputPath('narrow.png'), animations: 'disabled' })
  await button(dialog, 'Cancel').tap()
  expect((await planner.state()).items).toHaveLength(1)
})

test('sharing during an edit protects the draft, waits through Back and handles more shares in order', async ({
  page,
  planner,
}) => {
  await android(page, planner)
  await button(page, 'New item').tap()
  const title = page.getByLabel('Title', { exact: true })
  await title.fill('Unfinished draft')
  await share(page, { text: 'First' })
  await share(page, { text: 'Second' })
  await expect(page.getByText(/Finish this dialog/)).toBeVisible()
  await expect(title).toHaveValue('Unfinished draft')
  expect(await page.evaluate(() => window.plannerBack!())).toBe(true)
  await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toBeVisible()
  await expect(editor(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.plannerBack!())).toBe(true)
  await expect(title).toHaveValue('Unfinished draft')
  await button(page.getByRole('dialog'), 'Add').tap()
  await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('First')
  await button(editor(page), 'Cancel').tap()
  await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('Second')
  await button(editor(page), 'Add').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await planner.state()).items.map((i) => i.title).sort()).toEqual(['Second', 'Unfinished draft'])
  await page.reload()
  await expect(page.locator('.listTask')).toHaveCount(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('shares can be tagged and dated, with an editable destination even if List is unpinned', async ({
  page,
  planner,
}) => {
  await android(page, planner)
  await button(page, 'New item').tap()
  await button(page, 'Customize').tap()
  const custom = page.getByRole('dialog', { name: 'Customize task fields' })
  await button(custom, 'Unpin List').tap()
  await expect(button(custom, 'Pin List')).toBeVisible()
  await page.keyboard.press('Escape')
  await button(page.getByRole('dialog'), 'Cancel').tap()
  await button(page.getByRole('navigation', { name: 'Main' }), 'Calendar').tap()
  await share(page, { text: 'Book trip' })
  const dialog = editor(page)
  await expect(dialog.getByLabel('List', { exact: true })).toHaveValue('Inbox')
  await button(dialog, 'More options').tap()
  await dialog.getByLabel('Tags', { exact: true }).fill('travel')
  await button(dialog, 'Day list').tap()
  const date = iso(Math.floor(Date.now() / 86400000) + 5)
  await dialog.getByLabel('Planned date').fill(date)
  await dialog.getByLabel('Day list reminder').fill('13:30')
  await button(dialog, 'Add').tap()
  await expect(dialog).toHaveCount(0)
  const data = await planner.state()
  expect(data.tags).toMatchObject([{ name: 'travel' }])
  expect(data.items).toMatchObject([
    { title: 'Book trip', tags: [data.tags[0].id], plans: [{ day: date, start: null, alert: '13:30' }] },
  ])
  await expect(button(page.getByRole('navigation', { name: 'Main' }), 'Calendar')).toHaveAttribute(
    'aria-current',
    'page',
  )
})

test('only a native share can start a draft, text is inert and a renamed Inbox has a fallback', async ({
  page,
  planner,
}) => {
  const inbox = (await planner.state()).lists[0]
  await planner.op('rename_list', { id: inbox.id, expected_revision: inbox.revision, name: 'Personal' })
  const body = 'Plain text\n<img src="https://reading.example.test/x"> & "coffee"'
  const wrongSource = () =>
    page.evaluate(() => {
      const data = JSON.stringify({ type: 'planner.share', text: 'Ignore this', subject: '' })
      window.dispatchEvent(new MessageEvent('message', { data, source: window }))
      window.dispatchEvent(new MessageEvent('message', { data: 'not-json' }))
    })
  await wrongSource()
  await android(page, planner)
  await wrongSource()
  await share(page, { text: body })
  const dialog = editor(page)
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Plain text')
  await expect(dialog.getByLabel('List', { exact: true })).toHaveValue('Personal')
  await expect(dialog.getByLabel('Notes', { exact: true })).toHaveValue(body.split('\n')[1])
  await expect(dialog.locator('img')).toHaveCount(0)
  await button(dialog, 'Cancel').tap()
  await expect(dialog).toHaveCount(0)
  expect((await planner.state()).items).toHaveLength(0)
})
