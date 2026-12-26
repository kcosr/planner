import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixture'
import { iso } from '../src/calendar'

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const nav = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name).click()
const taskUrl = 'https://docs.example.test/brief?q=one%20two&v=2#start'

test('the browser icon is an embedded SVG available before pairing', async ({ page, planner, browser }) => {
  const icon = page.locator('head link[rel=icon]')
  await expect(icon).toHaveAttribute('type', 'image/svg+xml')
  const href = await icon.evaluate((el: HTMLLinkElement) => el.href)
  expect(href).toBe(planner.origin + '/favicon.svg')
  const guest = await browser.newPage()
  try {
    const response = await guest.goto(href)
    expect(response?.status()).toBe(200)
    expect(response?.headers()['content-type']).toContain('image/svg+xml')
    await expect(guest.locator('svg')).toHaveAttribute('viewBox', '0 0 48 48')
    await page.evaluate(async (src) => {
      const img = new Image()
      img.src = src
      await img.decode()
    }, href)
  } finally {
    await guest.close()
  }
})

test('the optional URL is editable, searchable and opens separately from the task title', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 1366, height: 900 })
  const dialog = page.getByRole('dialog')
  const url = dialog.getByLabel('URL', { exact: true })
  const link = page.getByRole('link', { name: 'Open link for Read the brief' })
  await button(page, 'New task').click()
  await dialog.getByLabel('Title', { exact: true }).fill('Read the brief')
  await expect(url).toHaveCount(0)
  await button(dialog, 'More options').click()
  await url.fill('javascript:alert(1)')
  await expect(button(dialog, 'Add')).toBeDisabled()
  await expect(dialog.getByText(/Enter a web address/)).toBeVisible()
  await expect(link).toHaveCount(0)
  await button(dialog, 'Fewer options').click()
  await expect(url).toBeVisible()
  await url.fill(taskUrl)
  await expect(link).toHaveAttribute('href', taskUrl)
  await button(dialog, 'Add').click()
  await expect(dialog).toHaveCount(0)
  await expect(link).toBeVisible()
  await planner.restart()
  await expect(link).toHaveAttribute('href', taskUrl)
  await page.screenshot({ path: info.outputPath('list.png') })
  await page
    .context()
    .route('https://docs.example.test/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<h1>Brief</h1>' }),
    )
  const newTab = page.waitForEvent('popup')
  await link.click()
  const opened = await newTab
  await expect(opened.getByRole('heading')).toHaveText('Brief')
  expect(opened.url()).toBe(taskUrl)
  expect(await opened.evaluate(() => window.opener === null)).toBe(true)
  await opened.close()
  await expect(dialog).toHaveCount(0)
  const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
  await filter.fill('DOCS.EXAMPLE')
  await expect(link).toBeVisible()
  await filter.clear()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('docs.example')
  await expect(page.getByRole('option').filter({ hasText: 'Read the brief' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.locator('.listTitle').click()
  await expect(button(dialog, 'Show URL')).toContainText('docs.example.test')
  await page.screenshot({ path: info.outputPath('editor.png'), animations: 'disabled' })
  await button(dialog, 'Show URL').click()
  await expect(url).toHaveValue(taskUrl)
  await url.clear()
  await button(dialog, 'Save').click()
  await expect(dialog).toHaveCount(0)
  await expect(link).toHaveCount(0)
  await button(page, 'Undo last change').click()
  await expect(link).toHaveAttribute('href', taskUrl)
})

test('editing a title preserves URL path characters accepted by the server', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const url = 'https://example.test/report\uFEFFpart\uFEFF'
  const item = await planner.op('create_task', { list_id, title: 'Read', url })
  const link = page.locator('.listTask .itemLink')
  await expect(link).toHaveAttribute('href', new URL(url).href)
  await page.locator('.listTitle').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title', { exact: true }).fill('Read report')
  await button(dialog, 'Save').click()
  await expect(dialog).toHaveCount(0)
  expect((await planner.op('get_task', { id: item.id })).url).toBe(url)
  await page.locator('.listTitle').click()
  await button(dialog, 'Show URL').click()
  await dialog.getByLabel('URL', { exact: true }).fill('\u0085' + taskUrl + '\u00a0')
  await button(dialog, 'Save').click()
  await expect(link).toHaveAttribute('href', taskUrl)
})

test.describe('phone', () => {
  test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true })
  test('links follow placements and appointments and URL can be pinned', async ({ page, planner }, info) => {
    const list_id = (await planner.state()).lists[0].id
    const day = iso(Math.floor(Date.now() / 86400000))
    const dialog = page.getByRole('dialog')
    const url = dialog.getByLabel('URL', { exact: true })
    const title = 'Read the project proposal for January and check the details'
    const meeting = 'Project sync'
    const eventUrl = 'https://meet.example.test/team'
    const task = await planner.op('create_task', { list_id, title, url: taskUrl })
    await planner.op('add_to_day_list', { task_id: task.id, day })
    await planner.op('create_task', { list_id, title: 'Unlinked task' })
    const session = await planner.op('create_task', { list_id, title: 'Write the report', url: taskUrl })
    await planner.op('schedule_session', { task_id: session.id, day, start: '09:00', minutes: 60 })
    const event = await planner.op('create_event', { list_id, title: meeting, day, start: '10:00', minutes: 60 })
    await expect(page.locator('.listTask .itemLink')).toHaveCount(2)
    await page.screenshot({ path: info.outputPath('phone-list.png') })
    await nav(page, 'Day')
    await expect(page.locator('.agendaTask .itemLink')).toHaveAttribute('href', taskUrl)
    await expect(
      page.locator('.agendaRow').getByRole('link', { name: 'Open link for Write the report' }),
    ).toHaveAttribute('href', taskUrl)
    await button(page, meeting).tap()
    await button(dialog, 'More options').tap()
    await url.fill(eventUrl)
    await button(dialog, 'Pin URL').tap()
    await button(dialog, 'Save').tap()
    await expect(dialog).toHaveCount(0)
    const eventLink = page.getByRole('link', { name: 'Open link for ' + meeting })
    await expect(eventLink).toHaveAttribute('href', eventUrl)
    expect((await planner.op('get_event', { id: event.id })).url).toBe(eventUrl)
    await page.screenshot({ path: info.outputPath('phone-day.png') })
    await page.reload()
    await button(page, title).tap()
    await expect(url).toHaveValue(taskUrl)
    await page.screenshot({ path: info.outputPath('phone-editor.png'), animations: 'disabled' })
    await button(dialog, 'Cancel').tap()
    await nav(page, 'Calendar')
    await expect(page.locator('.dayItems .itemLink')).toHaveAttribute('href', taskUrl)
    await expect(eventLink).toBeVisible()
    await expect(eventLink).toHaveAttribute('href', eventUrl)
    await page.screenshot({ path: info.outputPath('phone-calendar.png') })
    await page.locator('.blockItem.meeting').tap()
    await expect(url).toHaveValue(eventUrl)
    await button(dialog, 'Cancel').tap()
    await page.setViewportSize({ width: 320, height: 640 })
    await nav(page, 'Day')
    await expect(eventLink).toBeVisible()
    const row = page.locator('.agendaTask')
    const text = (await row.locator('.listTitle').boundingBox())!
    const icon = (await row.locator('.itemLink').boundingBox())!
    expect(text.height).toBeGreaterThan(icon.height)
    expect(icon.y).toBeCloseTo(text.y, 0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
    await page.screenshot({ path: info.outputPath('narrow-day.png') })
  })
})

test('Calendar keeps drag and edit separate from links and leaves tiny blocks usable', async ({
  page,
  planner,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const list_id = (await planner.state()).lists[0].id
  const day = iso(Math.floor(Date.now() / 86400000))
  const create = (title: string, start: string, minutes: number) =>
    planner.op('create_event', { list_id, title, day, start, minutes, url: taskUrl })
  await create('Project meeting', '09:00', 60)
  await create('Check in', '10:00', 15)
  const events = page.locator('.linkedBlock')
  await nav(page, 'Calendar')
  const range = page.getByRole('group', { name: 'Calendar range' })
  await button(range, 'Day').click()
  const meeting = events.filter({ hasText: 'Project meeting' })
  const link = meeting.getByRole('link')
  const block = meeting.locator('.blockItem')
  const small = events.filter({ hasText: 'Check in' })
  const checkHit = async () => {
    await expect(block).toBeFocused()
    expect(
      await link.evaluate((a) => {
        const rect = a.getBoundingClientRect()
        return a.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
      }),
    ).toBe(true)
  }
  await expect(link).toHaveAttribute('href', taskUrl)
  await expect(block).toBeInViewport()
  await block.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await checkHit()
  await page.keyboard.press('Tab')
  await expect(link).toBeFocused()
  await link.click({ trial: true })
  await page.keyboard.press('ArrowDown')
  await expect(small.locator('.blockItem')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await checkHit()
  await meeting.locator('.handleGrip').hover()
  const target = (await small.boundingBox())!
  await page.mouse.down()
  await page.mouse.move(target.x + 50, target.y + 2, { steps: 3 })
  await expect(block).toHaveClass(/dragging/)
  await expect(link).toHaveCSS('pointer-events', 'none')
  await expect(page.locator('.dragGhost')).toContainText('Overlaps Check in')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(page.locator('.dragGhost')).toHaveCount(0)
  await checkHit()
  await page.screenshot({ path: info.outputPath('calendar.png'), animations: 'disabled' })
  await expect(small.locator('.itemLink')).toBeVisible()
  await small.locator('.blockItem').click()
  await expect(page.getByRole('dialog').getByRole('link')).toHaveAttribute('href', taskUrl)
  await page.keyboard.press('Escape')
  await button(range, 'Week').click()
  await expect(block).toBeInViewport()
  await page.screenshot({ path: info.outputPath('week.png'), animations: 'disabled' })
})
