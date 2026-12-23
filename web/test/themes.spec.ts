import type { Page } from '@playwright/test'
import type { Shelf } from '../src/themes/presets'
import { test, expect, type Planner } from './fixture'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Appearance' })
const shelf = async (planner: Planner) => (await planner.state()).settings.themes as Shelf | undefined

async function addTask(page: Page) {
  const input = page.getByRole('textbox', { name: 'New task', exact: true })
  await input.fill('Launch brief')
  await input.press('Enter')
  await expect(page.locator('.listTitle').filter({ hasText: 'Launch brief' })).toBeVisible()
  await expect(input).toHaveValue('')
}

async function color(page: Page, token: string, value: string) {
  const field = panel(page).getByRole('textbox', { name: token + ' hex', exact: true })
  await field.fill(value)
  await field.press('Enter')
}

async function dragTask(page: Page, touch: boolean) {
  const grip = page.locator('.dayItems .task .handleGrip')
  const slot = page.locator('.column.today .emptySlot[data-minute="600"]')
  await expect(grip).toBeInViewport()
  await expect(slot).toBeInViewport()
  const from = (await grip.boundingBox())!
  const to = (await slot.boundingBox())!
  const a = { x: from.x + from.width / 2, y: from.y + from.height / 2 }
  const b = { x: to.x + to.width / 2, y: to.y + 6 }
  if (touch) {
    const session = await page.context().newCDPSession(page)
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [b] })
    await expect(page.locator('.dragGhost')).toBeVisible()
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await session.detach()
  } else {
    await page.mouse.move(a.x, a.y)
    await page.mouse.down()
    await page.mouse.move(b.x, b.y, { steps: 8 })
    await page.mouse.up()
  }
}

for (const phone of [false, true]) {
  test.describe(phone ? 'Phone' : 'Desktop', () => {
    test.use({
      hasTouch: phone,
      viewport: phone ? { width: 320, height: 640 } : { width: 1440, height: 960 },
    })
    test('browse all built-ins horizontally without selecting until activation', async ({
      page,
      planner,
    }, info) => {
      await page.emulateMedia({ colorScheme: 'light' })
      await button(page, 'Appearance').click()
      const rail = panel(page).getByRole('group', { name: 'Built-in themes' })
      const next = button(page, 'Next themes')
      const prev = button(page, 'Previous themes')
      const first = button(page, 'Classic')
      const last = button(page, 'Dune')
      await expect(rail.getByRole('button')).toHaveCount(34)
      await expect(prev).toBeDisabled()
      await expect(first).toBeInViewport({ ratio: 1 })
      await expect(last).not.toBeInViewport()
      await next.click()
      await expect(button(page, 'Silverpoint')).toBeInViewport({ ratio: 1 })
      await expect(first).not.toBeInViewport()
      await prev.click()
      await expect(first).toBeInViewport({ ratio: 1 })
      if (phone) {
        const session = await page.context().newCDPSession(page)
        const rect = (await rail.boundingBox())!
        const y = rect.y + 24
        const touch = (x: number) => [{ x: rect.x + rect.width * x, y }]
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch(0.9) })
        for (const x of [0.7, 0.5, 0.3, 0.1])
          await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touch(x) })
        // Wait for the swipe and its snap to finish before sending the keyboard sequence.
        const swipe = await rail.evaluateHandle((el) => ({
          done: new Promise<void>((resolve) => el.addEventListener('scrollend', () => resolve(), { once: true })),
        }))
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await swipe.evaluate(({ done }) => done)
        await swipe.dispose()
        await session.detach()
        await expect(first).not.toBeInViewport()
        await expect(prev).toBeEnabled()
      }
      await rail.locator('button[tabindex="0"]').press('Home')
      await expect(first).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect(button(page, 'Twilight')).toBeFocused()
      await page.keyboard.press('ArrowDown')
      await expect(button(page, 'Paper')).toBeFocused()
      await page.keyboard.press('End')
      await expect(last).toBeFocused()
      await expect(last).toBeInViewport({ ratio: 1 })
      await expect(next).toBeDisabled()
      expect(await shelf(planner)).toBeUndefined()
      await page.keyboard.press('Enter')
      await expect.poll(() => shelf(planner)).toEqual({ selected: 'dune', custom: [] })
      await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(246, 241, 231)')
      await button(page, 'Dark').click()
      await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(27, 25, 21)')
      await expect(last.locator('i').first()).toHaveCSS('background-color', 'rgb(27, 25, 21)')
      await page.keyboard.press('Escape')
      await button(page, 'Appearance').click()
      await expect(last).toBeInViewport({ ratio: 1 })
      await expect(last).toHaveAttribute('aria-pressed', 'true')
      await expect(panel(page).locator('.themeBody')).toHaveJSProperty('scrollLeft', 0)
      await page.screenshot({ path: info.outputPath('picker.png'), animations: 'disabled' })
      await button(page, 'Make a copy').click()
      await expect.poll(async () => (await shelf(planner))?.custom[0]?.base).toBe('dune')
      await button(page, 'Undo theme change').click()
      await expect.poll(() => shelf(planner)).toEqual({ selected: 'dune', custom: [] })
    })
    test('live colors, font and hour height persist as one named copy and preserve the 10 AM drop', async ({
      page,
      planner,
    }) => {
      // Keep 10 AM in the future so the session uses the chosen color, not the missed cue.
      const morning = new Date()
      morning.setUTCHours(9, 15, 0, 0)
      await page.clock.setFixedTime(morning)
      await addTask(page)
      await button(page, 'Add to Today · Launch brief').click()
      await expect(button(page, 'Remove from Today · Launch brief')).toBeVisible()
      await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Calendar' }).click()
      const viewport = page.locator('.timeViewport')
      await expect(page.locator('.dayItems .task')).toContainText('Launch brief')
      await viewport.evaluate((el) => {
        el.scrollTop = 9 * 72
      })
      await button(page, 'Appearance').click()
      await button(page, 'Cedar').click()
      await button(page, 'Twilight').click()
      await expect.poll(() => shelf(planner)).toEqual({ selected: 'twilight', custom: [] })
      await button(page, 'Light').click()
      await button(page, 'Type').click()
      const family = panel(page).getByRole('combobox', { name: 'Font family' })
      await family.selectOption('Mono')
      await expect(page.locator('.dayItems .taskName')).toHaveCSS('font-family', /monospace/)
      await button(page, 'Colors').click()
      await panel(page).getByRole('combobox', { name: 'Colors' }).selectOption({ label: 'Calendar' })
      await color(page, 'Work sessions', '#c1ebe4')
      const sample = panel(page).getByText('Work session', { exact: true })
      await expect(sample).toHaveCSS('background-color', 'rgb(193, 235, 228)')
      await button(page, 'Dark colors').click()
      await color(page, 'Work sessions', '#305057')
      await expect(sample).toHaveCSS('background-color', 'rgb(48, 80, 87)')
      await expect(button(page, 'Light')).toHaveAttribute('aria-pressed', 'true')
      await button(page, 'Dark').click()
      await button(page, 'Layout').click()
      await panel(page).getByRole('slider', { name: 'Calendar hour height' }).press('End')
      await expect(page.locator('.timeGrid')).toHaveCSS('height', '3168px')
      await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(9 * 132)
      await button(page, 'Themes').click()
      const name = panel(page).getByRole('textbox', { name: 'Theme name' })
      await expect(name).toHaveValue('My Twilight')
      await name.fill('Paper')
      await name.press('Enter')
      await expect(panel(page).getByRole('alert')).toContainText('already has this name')
      await name.fill('Lakeside')
      await name.press('Enter')
      await expect.poll(async () => (await shelf(planner))?.custom.map((t) => t.name)).toEqual(['Lakeside'])
      if (phone) {
        await button(page, 'Collapse appearance').tap()
        await expect(name).toBeHidden()
        await button(page, 'Expand appearance').tap()
        expect(await page.evaluate(() => window.plannerBack?.())).toBe(true)
      } else await page.keyboard.press('Escape')
      await expect(panel(page)).toHaveCount(0)
      await dragTask(page, phone)
      await expect.poll(async () => (await planner.state()).items[0].plans[0]?.start).toBe(600)
      const block = page.locator('.blockItem.session')
      await expect(block).toContainText('Launch brief')
      await expect(block).toHaveCSS('background-color', 'rgb(48, 80, 87)')
      await planner.restart()
      await expect(page.locator('.listTitle').filter({ hasText: 'Launch brief' })).toBeVisible()
      await button(page, 'Appearance').click()
      await expect(name).toHaveValue('Lakeside')
      await expect(button(page, 'Dark')).toHaveAttribute('aria-pressed', 'true')
      await button(page, 'Twilight').click()
      await button(page, 'Layout').click()
      await expect(panel(page).getByRole('slider', { name: 'Calendar hour height' })).toHaveValue('84')
      await button(page, 'Themes').click()
      await panel(page).getByRole('combobox', { name: 'Saved theme' }).selectOption({ label: 'Lakeside' })
      await button(page, 'Layout').click()
      await expect(panel(page).getByRole('slider', { name: 'Calendar hour height' })).toHaveValue('132')
      const all = await shelf(planner)
      expect(all?.custom).toHaveLength(1)
      expect(all?.custom[0].colors.dark['session-bg']).toBe('#305057')
      expect(all?.custom[0].colors.light['session-bg']).toBe('#c1ebe4')
    })

    test('an unfinished edit survives palette changes, poor contrast, reset and Undo', async ({
      page,
      planner,
    }) => {
      await page.emulateMedia({ colorScheme: 'light' })
      await addTask(page)
      // Leave a task open in another tab while using the main toolbar to change themes.
      const editor = await page.context().newPage()
      await editor.emulateMedia({ colorScheme: 'light' })
      await editor.goto(planner.origin)
      await editor.locator('.listTitle').filter({ hasText: 'Launch brief' }).click()
      const title = editor.getByLabel('Title', { exact: true })
      await title.fill('Unfinished')
      await expect(editor.getByRole('dialog').getByRole('button', { name: /appearance/i })).toHaveCount(0)
      await button(page, 'Appearance').click()
      await expect(button(page, 'System')).toHaveAttribute('aria-pressed', 'true')
      await button(page, 'Colors').click()
      await color(page, 'Text', '#wrong')
      await expect(panel(page).getByRole('alert')).toContainText('Use a color')
      await color(page, 'Text', '#ffffff')
      await expect(title).toHaveCSS('color', 'rgb(255, 255, 255)')
      const undo = button(page, 'Undo theme change')
      await undo.focus()
      await page.keyboard.press('Shift+Tab')
      await page.keyboard.press('Tab')
      await expect(undo).toBeFocused()
      await expect(undo).toHaveCSS('outline-style', 'solid')
      await expect(panel(page)).toHaveCSS('color', 'rgb(36, 40, 45)')
      await undo.press('Enter')
      await expect(title).toHaveCSS('color', 'rgb(36, 40, 45)')
      await color(page, 'Text', '#445566')
      await button(page, 'Reset theme').click()
      await expect(title).toHaveCSS('color', 'rgb(36, 40, 45)')
      await undo.click()
      await expect(title).toHaveCSS('color', 'rgb(68, 85, 102)')
      await page.emulateMedia({ colorScheme: 'dark' })
      await editor.emulateMedia({ colorScheme: 'dark' })
      await expect(title).toHaveCSS('color', 'rgb(242, 243, 244)')
      await expect(panel(page).locator('.themeSample')).toHaveCSS('color', 'rgb(242, 243, 244)')
      await button(page, 'Themes').click()
      await button(page, 'Delete theme').click()
      await page.getByRole('dialog', { name: 'Delete theme?' }).getByRole('button', { name: 'Cancel' }).click()
      await button(page, 'Delete theme').click()
      await page
        .getByRole('dialog', { name: 'Delete theme?' })
        .getByRole('button', { name: 'Delete theme' })
        .click()
      await expect.poll(() => shelf(planner)).toEqual({ selected: 'classic', custom: [] })
      if (phone) expect(await page.evaluate(() => window.plannerBack?.())).toBe(true)
      else await page.keyboard.press('Escape')
      await expect(title).toHaveValue('Unfinished')
      expect((await planner.state()).items[0].title).toBe('Launch brief')
    })
  })
}

test('themes travel across devices, light or dark mode stays local, and retries restore a failed selection', async ({
  page,
  planner,
  browser,
}) => {
  const second = await browser.newPage()
  try {
    await planner.pair(second)
    await button(second, 'Appearance').click()
    await button(second, 'Light').click()
    await button(page, 'Appearance').click()
    await button(page, 'Dark').click()
    await button(page, 'Paper').click()
    await expect(button(second, 'Paper')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(second, 'Light')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Dark')).toHaveAttribute('aria-pressed', 'true')
    await button(second, 'Classic').click()
    await expect(button(page, 'Classic')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Undo theme change')).toBeDisabled()
    await page.route('**/api/preference', async (route) => {
      await route.fulfill({
        status: 409,
        json: { error: { code: 'conflict', message: 'Theme changed on another device.' } },
      })
    })
    await button(page, 'Twilight').click()
    await expect(panel(page).getByRole('alert')).toContainText('Theme could not be saved. Theme changed')
    await expect(button(page, 'Classic')).toHaveAttribute('aria-pressed', 'true')
    await page.unroute('**/api/preference')
    await button(page, 'Retry').click()
    await expect(button(second, 'Twilight')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => shelf(planner)).toEqual({ selected: 'twilight', custom: [] })
  } finally {
    await second.close()
  }
})

test('a slider previews continuously, writes only at release and supports keyboard reset', async ({
  page,
  planner,
}) => {
  await button(page, 'Appearance').click()
  await button(page, 'Make a copy').click()
  await expect.poll(async () => (await shelf(planner))?.custom[0]?.name).toBe('My Classic')
  await button(page, 'Layout').click()
  const slider = panel(page).getByRole('slider', { name: 'Calendar hour height' })
  await slider.scrollIntoViewIfNeeded()
  let writes = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/preference')) writes++
  })
  const box = (await slider.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2, { steps: 10 })
  const height = Number(await slider.inputValue())
  expect(height).toBeGreaterThan(100)
  await expect(page.locator('html')).toHaveCSS('--hour-height', height + 'px')
  expect(writes).toBe(0)
  // Other devices' edits refresh the underlying snapshot during a local drag.
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Independent edit' })
  await expect(page.locator('.listTitle')).toContainText('Independent edit')
  await expect(page.locator('html')).toHaveCSS('--hour-height', height + 'px')
  await page.mouse.up()
  await expect.poll(async () => (await shelf(planner))?.custom[0]?.layout['hour-height']).toBe(height)
  expect(writes).toBe(1)
  await button(page, 'Reset Calendar hour height').press('Enter')
  await expect.poll(async () => (await shelf(planner))?.custom[0]?.layout['hour-height']).toBe(72)
})

test('a newer theme selection in another browser withdraws an older Retry', async ({ page, planner, browser }) => {
  const other = await browser.newPage()
  try {
    await planner.pair(other)
    await button(other, 'Appearance').click()
    await button(page, 'Appearance').click()
    await page.route('**/api/preference', (route) => route.abort())
    await button(page, 'Paper').click()
    await expect(button(page, 'Retry')).toBeVisible()
    await button(other, 'Twilight').click()
    await expect(button(page, 'Twilight')).toHaveAttribute('aria-pressed', 'true')
    await expect(button(page, 'Retry')).toHaveCount(0)
  } finally {
    await other.close()
  }
})
