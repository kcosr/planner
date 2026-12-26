import type { Locator, Page } from '@playwright/test'
import { iso } from '../src/calendar'
import { test, expect, chooseView, type Planner } from './fixture'

const day = (offset = 0) => iso(Math.floor(Date.now() / 86400000) + offset)
const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const menu = (p: Page, name: string) => p.getByRole('menuitem', { name, exact: true })
const dialog = (p: Page) => p.getByRole('dialog').last()
async function calendar(page: Page) {
  await button(page.getByRole('navigation', { name: 'Main' }), 'Calendar').click()
  const dayTab = button(page.getByRole('group', { name: 'Calendar range' }), 'Day')
  await dayTab.click()
}
async function sample(planner: Planner, repeat = false) {
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { title: 'Send report', list_id })
  const block = await planner.op('schedule_session', {
    task_id,
    day: day(),
    start: '10:00',
    minutes: 60,
    repeat: repeat ? 'weekly' : undefined,
  })
  await planner.op('set_reminder', {
    id: block.id,
    expected_revision: block.revision,
    source: 'plan',
    minutes_before: [15],
    ...(repeat ? { scope: 'all', occurrence: day() } : {}),
  })
  return { list_id, task_id }
}

test('Calendar keyboard and right-click actions distinguish this session from its whole task', async ({
  page,
  planner,
}) => {
  const { task_id } = await sample(planner)
  await planner.op('add_to_day_list', { task_id, day: day() })
  await planner.op('schedule_session', { task_id, day: day(), start: '12:00' })
  await calendar(page)
  const block = page.locator('.blockItem').first()
  await block.press('Shift+F10')
  await expect(menu(page, 'Edit session')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(block).toBeFocused()
  await block.click({ button: 'right' })
  await menu(page, 'Unschedule').click()
  await expect(page.locator('.blockItem')).toHaveCount(1)
  const remaining = (await planner.state()).items[0].plans
  expect(remaining).toHaveLength(2)
  expect(remaining).toContainEqual(expect.objectContaining({ start: 720 }))
  expect(remaining).toContainEqual(expect.objectContaining({ start: null }))
  await button(page, 'Undo last change').click()
  await expect(page.locator('.blockItem')).toHaveCount(2)
  await block.press('.')
  await menu(page, 'Delete task').click()
  await expect(dialog(page)).toContainText('all of its sessions, Day list entries and reminders')
  await button(dialog(page), 'Cancel').click()
  await expect(page.locator('.blockItem')).toHaveCount(2)
  await menu(page, 'Delete task').click()
  await button(dialog(page), 'Delete task').click()
  await expect(page.locator('.blockItem')).toHaveCount(0)
  expect((await planner.state()).items).toHaveLength(0)
  await button(page, 'Undo last change').click()
  await expect(page.locator('.blockItem')).toHaveCount(2)
  await page.locator('.dayItems .calendarMore').click()
  await expect(menu(page, 'Delete task')).toBeVisible()
})

test('Calendar edits show compact summaries and keep field choices, draft values and recurrence scope', async ({
  page,
  planner,
}, info) => {
  await sample(planner, true)
  await calendar(page)
  const block = page.locator('.blockItem')
  await block.click()
  const editor = page.getByRole('dialog', { name: 'Work session' })
  const repeat = editor.getByLabel('Repeat', { exact: true })
  const alert = editor.getByLabel('Session reminder', { exact: true })
  await expect(repeat).toHaveCount(0)
  await expect(alert).toHaveCount(0)
  await expect(button(editor, 'Show Repeat')).toContainText('Weekly')
  await expect(button(editor, 'Show Session reminder')).toContainText('15 min before')
  await editor.screenshot({ animations: 'disabled', path: info.outputPath('session.png') })
  await button(editor, 'Show Session reminder').click()
  await alert.selectOption('30')
  await button(editor, 'Show Repeat').click()
  await expect(repeat).toHaveValue('weekly')
  await button(editor, 'Customize').click()
  await button(dialog(page), 'Pin Repeat').click()
  await button(dialog(page), 'Unpin Placement').click()
  await button(dialog(page), 'Done').click()
  await expect(repeat).toHaveValue('weekly')
  await expect(alert).toHaveCount(0)
  await expect(button(editor, 'Show Session reminder')).toContainText('30 min before')
  await expect(editor.getByLabel('Placement')).toHaveCount(0)
  await button(editor, 'More options').click()
  await expect(editor.getByLabel('Placement')).toBeVisible()
  await expect(alert).toHaveValue('30')
  await expect(button(editor, 'Find free time')).toBeVisible()
  await expect(button(editor, 'Add session')).toBeVisible()
  await expect(editor.getByLabel('Session finished')).toBeVisible()
  await button(editor, 'Save').click()
  await button(dialog(page), 'Entire series').click()
  await expect(editor).toHaveCount(0)
  await page.reload()
  await block.click()
  await expect(repeat).toHaveValue('weekly')
  await expect(button(editor, 'Show Session reminder')).toContainText('30 min before')
  await button(editor, 'Actions for Send report').click()
  await menu(page, 'Unschedule').click()
  await button(dialog(page), 'This occurrence').click()
  await expect(block).toHaveCount(0)
  expect((await planner.state()).items[0].plans[0]).toMatchObject({ repeat: 'weekly', alert: '30', skip: [day()] })
})

test.describe('Phone Calendar', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 720 }, colorScheme: 'dark' })
  test('short and tall time slots keep the grip and menu aligned', async ({ page, planner }, info) => {
    await page.setViewportSize({ width: 384, height: 840 })
    const list_id = (await planner.state()).lists[0].id
    for (const [title, start, minutes] of [
      ['Replace cat water', '09:34', 1],
      ['Empty litter boxes', '09:35', 10],
      ['Breakfast', '09:45', 30],
      ['Dishes', '10:15', 20],
      ['Review notes', '10:35', 90],
    ] as const) {
      const { id: task_id } = await planner.op('create_task', { list_id, title })
      await planner.op('schedule_session', { task_id, day: day(), start, minutes })
    }
    await calendar(page)
    await button(page, 'Schedule').tap()
    const cards = page.locator('.linkedBlock')
    await expect(cards).toHaveCount(5)
    for (const mode of ['Hide empty hours', 'Show all hours']) {
      await button(page, mode).tap()
      const boxes = await cards.evaluateAll((blocks) =>
        blocks.map((block) => {
          const rect = block.getBoundingClientRect()
          const center = rect.top + rect.height / 2
          const grip = block.querySelector('.handleGrip')!.getBoundingClientRect()
          const menu = block.querySelector('.calendarMore')!.getBoundingClientRect()
          const duration = block.querySelector('.blockDuration')?.getBoundingClientRect()
          return {
            height: rect.height,
            gripX: grip.x,
            gripY: grip.y + grip.height / 2 - center,
            menuX: menu.x,
            menuY: menu.y + menu.height / 2 - center,
            separate: grip.right <= menu.left && menu.right <= rect.right,
            duration: duration?.right,
            durationY: duration && duration.top + duration.height / 2 - center,
          }
        }),
      )
      expect(boxes[0].height).toBeLessThan(64)
      expect(boxes.at(-1)!.height).toBeGreaterThan(64)
      for (const box of boxes) {
        expect(box.gripX).toBe(boxes[0].gripX)
        expect(box.menuX).toBe(boxes[0].menuX)
        expect(box.gripY).toBeCloseTo(0, 0)
        expect(box.menuY).toBeCloseTo(0, 0)
        expect(box.separate).toBe(true)
        if (box.duration !== undefined) {
          expect(box.duration).toBe(boxes[0].duration)
          expect(box.durationY).toBeCloseTo(0, 0)
          expect(box.duration).toBeLessThan(box.gripX)
        }
      }
    }
    await cards.first().scrollIntoViewIfNeeded()
    await page.screenshot({ animations: 'disabled', path: info.outputPath('aligned.png') })
    await button(page, 'Actions for Breakfast · 9:45 AM').tap()
    await expect(menu(page, 'Edit session')).toBeVisible()
  })

  test('touch actions stay separate from drag and phone pins survive a restart', async ({
    page,
    planner,
  }, info) => {
    await sample(planner)
    await calendar(page)
    const block = page.locator('.blockItem')
    const actions = button(page, 'Actions for Send report · 10 AM')
    await expect(actions).toBeVisible()
    for (const target of [actions, block.locator('.handleGrip')]) {
      await expect(target).toBeInViewport()
      expect(
        await target.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        }),
      ).toBe(true)
    }
    await block.locator('.handleGrip').dispatchEvent('contextmenu')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await page.screenshot({ animations: 'disabled', path: info.outputPath('grid.png') })
    await actions.tap()
    await page.screenshot({ animations: 'disabled', path: info.outputPath('menu.png') })
    await menu(page, 'Unschedule').tap()
    await expect(dialog(page)).toHaveAccessibleName('Unschedule session?')
    await button(dialog(page), 'Cancel').tap()
    await menu(page, 'Edit session').tap()
    const editor = page.getByRole('dialog', { name: 'Work session' })
    await page.screenshot({ animations: 'disabled', path: info.outputPath('phone-editor.png') })
    await button(editor, 'Customize').tap()
    await button(dialog(page), 'This phone only').tap()
    await button(dialog(page), 'Pin Session or appointment reminder').tap()
    await page.screenshot({ animations: 'disabled', path: info.outputPath('customize.png') })
    await button(dialog(page), 'Done').tap()
    await expect(editor.getByLabel('Session reminder', { exact: true })).toHaveValue('15')
    await expect
      .poll(async () => (await planner.state()).settings.phone)
      .toMatchObject({ schedulePins: ['placement', 'reminder'] })
    expect((await planner.state()).settings.shared).toBeUndefined()
    await page.reload()
    await block.tap()
    await expect(editor.getByLabel('Session reminder', { exact: true })).toHaveValue('15')
    await button(editor, 'Customize').tap()
    await button(dialog(page), 'Reset layout').tap()
    await button(dialog(page), 'Done').tap()
    await expect(button(editor, 'Show Session reminder')).toBeVisible()
  })
  test('appointment menu omits task commands and removes only the chosen repeat occurrence', async ({
    page,
    planner,
  }) => {
    const list_id = (await planner.state()).lists[0].id
    await planner.op('create_event', { list_id, title: 'Dentist', day: day(-7), start: '09:00', repeat: 'weekly' })
    await calendar(page)
    const actions = button(page, 'Actions for Dentist · 9 AM')
    await actions.tap()
    await expect(page.getByRole('menuitem')).toHaveText([
      'Edit appointment',
      'Next week',
      'Show in Inbox',
      'Delete appointment',
    ])
    await menu(page, 'Delete appointment').tap()
    await expect(dialog(page)).toContainText('Which occurrences')
    await button(dialog(page), 'This occurrence').tap()
    await expect(page.locator('.blockItem')).toHaveCount(0)
    expect((await planner.state()).items[0].plans[0]).toMatchObject({ day: day(-7), skip: [day()] })
  })
})

test('a tiny appointment can be deferred from its header, then deleted with confirmation', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_event', { list_id, title: 'Check in', day: day(), start: '10:00', minutes: 15 })
  await calendar(page)
  const block = page.locator('.blockItem')
  await expect(page.locator('.linkedBlock .calendarMore')).toBeVisible()
  for (const delta of [7, 14]) {
    await block.click()
    await button(dialog(page), 'Actions for Check in').click()
    await menu(page, 'Next week').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect((await planner.state()).items[0].plans).toMatchObject([{ day: day(delta), start: 600, minutes: 15 }])
  }
  await block.click({ button: 'right' })
  await menu(page, 'Delete appointment').click()
  await expect(dialog(page)).toHaveAccessibleName('Delete appointment?')
  await button(dialog(page), 'Delete appointment').click()
  await expect(block).toHaveCount(0)
  expect((await planner.state()).items).toHaveLength(0)
})

test('Show in list opens the appointment in Calendar from Day and from outside a saved view', async ({
  page,
  planner,
}) => {
  const { id: list_id } = await planner.op('create_list', { name: 'Travel' })
  await planner.op('create_event', { list_id, title: 'Dentist', day: day(), start: '10:00' })
  await sample(planner)
  const main = page.getByRole('navigation', { name: 'Main' })
  async function showAppointment() {
    await button(dialog(page), 'Actions for Dentist').click()
    await menu(page, 'Show in Travel').click()
    await expect(button(main, 'Calendar')).toHaveAttribute('aria-current', 'page')
    await expect(page.locator('.blockItem')).toHaveText([/Dentist/])
    await expect(button(page, 'Travel')).toHaveAttribute('aria-current', 'page')
  }
  await button(main, 'Day').click()
  await button(page, 'Dentist').click()
  await showAppointment()
  await button(main, 'Lists').click()
  await planner.op('create_view', { name: 'At home', all_lists: true, exclude_lists: [list_id] })
  await chooseView(page, 'At home')
  await button(page, 'Search').click()
  await dialog(page).getByRole('combobox').fill('Dentist')
  await dialog(page).getByRole('group', { name: 'Calendar' }).getByRole('option').click()
  await showAppointment()
  await expect(button(page, 'Everything')).toHaveAttribute('aria-pressed', 'true')
})

test('narrow mouse layouts keep the Day list menu and short session title clear of drag grips', async ({
  page,
  planner,
}) => {
  await page.setViewportSize({ width: 540, height: 800 })
  const { task_id } = await sample(planner)
  await planner.op('add_to_day_list', { task_id, day: day() })
  await planner.op('schedule_session', { task_id, day: day(), start: '12:00', minutes: 30 })
  await calendar(page)
  const row = page.locator('.dayItems .task')
  const block = page.locator('.blockItem.short')
  for (const [parent, selector] of [
    [row, '.taskName'],
    [block.locator('..'), '.eventTitle'],
  ] as const) {
    const target = parent.locator(selector)
    await expect(target).toBeVisible()
    const bounds = (await target.boundingBox())!
    const grip = (await parent.locator('.handleGrip').boundingBox())!
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(grip.x)
    const more = (await parent.locator('.calendarMore').boundingBox())!
    expect(grip.x + grip.width).toBeLessThanOrEqual(more.x)
  }
  await block.click()
  await button(dialog(page), 'Actions for Send report').click()
  await menu(page, 'Finish this session').click()
  await expect(block).toHaveClass(/finished/)
  await block.click()
  await button(dialog(page), 'Customize').click()
  await button(dialog(page), 'Unpin Placement').click()
  await button(dialog(page), 'Done').click()
  await expect(dialog(page)).not.toContainText('Reopen this session and save')
  await button(dialog(page), 'More options').click()
  await expect(dialog(page)).toContainText('Reopen this session and save')
})
