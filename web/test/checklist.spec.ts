import type { Page } from '@playwright/test'
import { test, expect, type Planner } from './fixture'

const title = 'Plan the trip'
const dialog = (page: Page) => page.getByRole('dialog').last()
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const texts = (page: Page) =>
  dialog(page)
    .locator('.step textarea')
    .evaluateAll((rows) => rows.map((row) => (row as HTMLTextAreaElement).value).filter(Boolean))
const badge = (page: Page) => page.locator('.stepsLink')
async function steps(planner: Planner) {
  const [task] = (await planner.state()).items
  return task.checklist.map((s) => (s.done ? '*' : '') + s.title)
}
async function seed(planner: Planner, names: string[], extra: Record<string, unknown> = {}) {
  const list_id = (await planner.state()).lists[0].id
  return planner.op('create_task', { title, list_id, checklist: names.map((title) => ({ title })), ...extra })
}
const overflow = (page: Page) =>
  dialog(page).evaluate((el) => Math.max(el.scrollWidth - el.clientWidth, document.body.scrollWidth - innerWidth))

test('the keyboard adds, edits, reorders and removes steps in the task draft', async ({ page, planner }, info) => {
  await button(page, 'New task').click()
  await dialog(page).getByLabel('Title', { exact: true }).fill(title)
  await dialog(page).getByRole('button', { name: 'More options' }).click()
  await dialog(page).getByLabel('New step').click()
  for (const text of ['Pack', 'Book the train', 'Leave']) {
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).getByLabel('New step')).toBeFocused()
  await page.keyboard.press('Backspace')
  await expect(dialog(page).getByLabel('Step 3')).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(dialog(page).getByLabel('Step 2')).toBeFocused()
  expect(await texts(page)).toEqual(['Pack', 'Leave', 'Book the train'])
  // Split in the middle, then open an empty row that is never saved.
  await page.keyboard.press('Home')
  await page.keyboard.press('Enter')
  expect(await texts(page)).toEqual(['Pack', 'Leave', 'Book the train'])
  await dialog(page).getByLabel('Done · Pack').press('Space')
  await expect(dialog(page).locator('.stepCount')).toHaveAccessibleName(/^1 of \d done$/)
  await dialog(page).screenshot({ path: info.outputPath('editor.png'), animations: 'disabled' })
  await dialog(page).getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await steps(planner)).toEqual(['*Pack', 'Leave', 'Book the train'])
  await expect(badge(page)).toHaveText('1/3')
  await expect(badge(page)).toHaveAccessibleName('Checklist for ' + title + ' · 1 of 3 done')

  // Clearing a saved step blocks Save until it has text or is removed.
  await page.locator('.listTitle').click()
  await expect(dialog(page).locator('.checklist')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'Show Checklist' }).click()
  const before = (await planner.state()).items[0].checklist
  await dialog(page).getByLabel('Step 2').fill('')
  await expect(dialog(page).getByText('Enter text or remove this step.')).toBeVisible()
  await expect(dialog(page).getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
  await dialog(page).getByRole('button', { name: 'Remove step 2' }).click()
  await expect(dialog(page).getByRole('button', { name: 'Remove Book the train' })).toBeFocused()
  await dialog(page).getByLabel('Step 2').fill('Book the night train')
  await dialog(page).getByRole('button', { name: 'Move Book the night train', exact: true }).press('ArrowUp')
  expect(await texts(page)).toEqual(['Book the night train', 'Pack'])
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await steps(planner)).toEqual(['Book the night train', '*Pack'])
  const after = (await planner.state()).items[0].checklist
  expect(after.map((s) => s.id)).toEqual([before[2].id, before[0].id])
  await button(page, 'Undo last change').click()
  await expect(badge(page)).toHaveText('1/3')
  expect(await steps(planner)).toEqual(['*Pack', 'Leave', 'Book the train'])
})

test('steps are checked off from the row without completing the task or losing another edit', async ({
  page,
  planner,
}, info) => {
  await seed(planner, ['Pack', 'Book the train', 'Leave'])
  await badge(page).click()
  await expect(dialog(page)).toHaveAccessibleName('Checklist')
  const [, book] = (await planner.state()).items[0].checklist
  await planner.op('rename_step', { id: book.id, expected_revision: book.revision, title: 'Book the night train' })
  await expect(dialog(page)).toContainText('Book the night train')
  // Faster than one save at a time. Leaving still sends the last tap.
  await dialog(page).evaluate((el) => {
    for (const box of el.querySelectorAll<HTMLInputElement>('input[type=checkbox]')) box.click()
    ;[...el.querySelectorAll('button')].find((b) => b.textContent === 'Done')!.click()
  })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(badge(page)).toHaveText('3/3')
  expect(await steps(planner)).toEqual(['*Pack', '*Book the night train', '*Leave'])
  expect((await planner.state()).items[0].done).toBe(false)
  await page.locator('.listTask').screenshot({ path: info.outputPath('row.png') })
  await badge(page).click()
  await dialog(page).getByLabel('Leave').uncheck()
  await expect(dialog(page).locator('.stepCount')).toHaveText('2/3')
  await dialog(page).screenshot({ path: info.outputPath('panel.png'), animations: 'disabled' })
  await dialog(page).getByRole('button', { name: 'Edit checklist' }).click()
  await expect(dialog(page).getByRole('group', { name: 'Checklist' })).toBeFocused()
  await page.keyboard.press('Escape')
  await button(page, 'Complete ' + title).click()
  await expect(page.locator('.listTask')).toHaveCount(0)
  expect(await steps(planner)).toEqual(['*Pack', '*Book the night train', 'Leave'])
})

test('step text is found in every search and progress follows the task to Day and Calendar', async ({
  page,
  planner,
}) => {
  const { id: task_id } = await seed(planner, ['Renew the passport'])
  const day = new Date().toISOString().slice(0, 10)
  await planner.op('add_to_day_list', { task_id, day })
  const filter = page.getByRole('searchbox', { name: 'Filter tasks' })
  await filter.fill('passport')
  await expect(page.locator('.listTitle')).toHaveText(title)
  await filter.fill('visa')
  await expect(page.locator('.listTitle')).toHaveCount(0)
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox').fill('passport')
  await expect(dialog(page).locator('.hits')).toContainText(title)
  await page.keyboard.press('Escape')
  const main = page.getByRole('navigation', { name: 'Main' })
  await main.getByRole('button', { name: 'Day' }).click()
  await expect(page.locator('.agendaTask .stepsLink')).toHaveText('0/1')
  await planner.op('schedule_session', { task_id, day, start: '10:00', minutes: 90 })
  await expect(page.locator('.agendaRow .stepsLink')).toHaveText('0/1')
  await main.getByRole('button', { name: 'Calendar' }).click()
  await button(page, 'Day').last().click()
  await expect(page.locator('.blockItem')).toContainText('0/1')
  await page.locator('.blockItem').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /^Checklist/ }).click()
  await dialog(page).getByLabel('Renew the passport').check()
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  await expect(page.locator('.blockItem')).toContainText('1/1')
})

test('Checklist can be pinned and an appointment never offers it', async ({ page, planner }) => {
  await seed(planner, [])
  await page.locator('.listTitle').click()
  await dialog(page).getByRole('button', { name: 'Customize' }).click()
  await dialog(page).getByRole('button', { name: 'Pin Checklist' }).click()
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog(page).getByLabel('New step')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.reload()
  await button(page, 'New task').click()
  await expect(dialog(page).getByLabel('Title', { exact: true })).toBeFocused()
  await dialog(page).getByLabel('New step').fill('Ask for dates')
  await dialog(page).getByRole('button', { name: 'Appointment' }).click()
  await expect(dialog(page).locator('.checklist')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'Task', exact: true }).click()
  expect(await texts(page)).toEqual(['Ask for dates'])
})

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 720 }, colorScheme: 'dark' })

  test('touch adds a pasted list, drags a step into place and uses the move menu', async ({
    page,
    planner,
  }, info) => {
    await seed(planner, [])
    await button(page, 'Actions for ' + title).tap()
    await page.getByRole('menuitem', { name: 'Add checklist' }).tap()
    const next = dialog(page).getByLabel('New step')
    await expect(next).toBeFocused()
    await next.fill(
      'Pack\nBook\nLeave the spare keys with the neighbors and ask them to water the plants\nLock up',
    )
    expect(await texts(page)).toHaveLength(4)
    const wrapped = dialog(page).getByLabel('Step 3')
    expect(await wrapped.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    expect((await wrapped.boundingBox())!.height).toBeGreaterThan(60)
    expect((await dialog(page).getByLabel('Step 2').boundingBox())!.height).toBeCloseTo(42, 1)
    expect(await overflow(page)).toBe(0)
    for (const control of ['Move Pack', 'Remove Pack']) {
      const box = (await dialog(page).getByRole('button', { name: control, exact: true }).boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(40)
      expect(box.width).toBeGreaterThanOrEqual(34)
    }

    const client = await page.context().newCDPSession(page)
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
    const grip = dialog(page).getByRole('button', { name: 'Move Lock up', exact: true })
    await grip.scrollIntoViewIfNeeded()
    const from = (await grip.boundingBox())!
    const to = (await dialog(page).getByLabel('Step 2').boundingBox())!
    const x = from.x + from.width / 2
    await touch('touchStart', x, from.y + from.height / 2)
    await touch('touchMove', x, from.y)
    await touch('touchMove', x, to.y + 4)
    await expect(dialog(page).locator('.step[data-insert]')).toHaveAttribute('data-insert', 'before')
    await page.screenshot({ path: info.outputPath('drag.png') })
    await touch('touchEnd')
    await expect.poll(async () => (await texts(page))[1]).toBe('Lock up')
    await expect(page.getByRole('menu')).toHaveCount(0)

    await dialog(page).getByRole('button', { name: 'Move Pack', exact: true }).tap()
    await page.getByRole('menuitem', { name: 'Move to bottom', exact: true }).tap()
    await dialog(page).getByLabel('Done · Pack').tap()
    await page.screenshot({ path: info.outputPath('editor.png') })
    await dialog(page).getByRole('button', { name: 'Save', exact: true }).tap()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const [first, second, third, last] = await steps(planner)
    expect([first, second, last]).toEqual(['Lock up', 'Book', '*Pack'])
    expect(third).toContain('water the plants')
    await expect(badge(page)).toHaveText('1/4')
    expect((await badge(page).boundingBox())!.height).toBeGreaterThanOrEqual(32)
    await page.screenshot({ path: info.outputPath('list.png') })
    await badge(page).tap()
    await dialog(page).getByLabel('Lock up').tap()
    await expect(dialog(page).locator('.stepCount')).toHaveText('2/4')
    expect(await overflow(page)).toBe(0)
    await page.screenshot({ path: info.outputPath('panel.png') })
  })
})
