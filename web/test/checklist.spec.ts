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
  // The empty row is not a step yet, so it does not count.
  await expect(dialog(page).locator('.step textarea')).toHaveCount(5)
  await expect(dialog(page).locator('.stepCount')).toHaveText('1/3')
  await expect(dialog(page).locator('.stepCount')).toHaveAccessibleName('1 of 3 done')
  await dialog(page).screenshot({ path: info.outputPath('editor.png'), animations: 'disabled' })
  await dialog(page).getByRole('button', { name: 'Fewer options' }).click()
  await expect(dialog(page).getByRole('button', { name: 'Show Checklist' })).toHaveText('Checklist · 1/3')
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

test('moving between steps leaves later typing where the user clicked', async ({ page, planner }) => {
  await seed(planner, ['Pack', 'Book', 'Leave'])
  await badge(page).click()
  await dialog(page).getByRole('button', { name: 'Edit checklist' }).click()
  const step = (n: number) => dialog(page).getByLabel('Step ' + n)
  async function typeAt(n: number) {
    await step(n).click()
    await page.keyboard.press('End')
    await page.keyboard.type('xy')
    await expect(step(n)).toBeFocused()
  }
  await step(1).focus()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowDown')
  await expect(step(2)).toBeFocused()
  await typeAt(3)
  expect(await texts(page)).toEqual(['Pack', 'Book', 'Leavexy'])
  await dialog(page).getByLabel('New step').click()
  await page.keyboard.press('Backspace')
  await expect(step(3)).toBeFocused()
  await typeAt(1)
  expect(await texts(page)).toEqual(['Packxy', 'Book', 'Leavexy'])
  // The caret lands at the end of the row that was entered.
  await dialog(page).getByLabel('New step').click()
  await page.keyboard.press('Backspace')
  await page.keyboard.type('!')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowUp')
  await page.keyboard.type('?')
  expect(await texts(page)).toEqual(['Packxy', 'Book?', 'Leavexy!'])
  // Escape closes only the menu and keeps the unsaved draft open.
  const grip = dialog(page).getByRole('button', { name: 'Move Packxy', exact: true })
  await grip.press('Enter')
  await expect(page.getByRole('menuitem', { name: 'Move down' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await expect(grip).toBeFocused()
  await grip.press('Enter')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  expect(await texts(page)).toEqual(['Book?', 'Leavexy!', 'Packxy'])
})

test('a rejected check keeps every choice until it is retried or discarded', async ({ page, planner }, info) => {
  const names = ['Pack', 'Book the train', 'Leave', ...Array.from({ length: 20 }, (_, n) => 'Extra ' + (n + 1))]
  await seed(planner, names)
  let requests = 0
  let reject = () => {}
  await page.route('**/api/batch', async (route) => {
    requests++
    await new Promise<void>((resolve) => (reject = resolve))
    await route.fulfill({
      status: 409,
      json: { error: { code: 'conflict', message: 'Check the latest changes.', retryable: false } },
    })
  })
  const step = (name: string) => dialog(page).getByLabel(name, { exact: true })
  const alert = dialog(page).locator('.checklistPanel').getByRole('alert')
  await badge(page).click()
  await step('Pack').check()
  await expect.poll(() => requests).toBe(1)
  await step('Book the train').check()
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  reject()
  await expect(alert).toHaveText('2 changes are not saved.')
  await expect(page.locator('.plannerFault')).toContainText('Check the latest changes.')
  const again = dialog(page).getByRole('button', { name: 'Try again' })
  await expect(again).toBeFocused()
  await step('Leave').focus()
  // Chromium stops asking the page and closes a dialog on a later Escape.
  for (let n = 0; n < 5; n++) {
    await page.keyboard.press('Escape')
    await expect(again).toBeFocused()
    await expect(page.getByRole('dialog')).toBeVisible()
  }
  await expect(step('Pack')).toBeChecked()
  await expect(step('Book the train')).toBeChecked()
  // Another change joins the others and is not sent on its own.
  await step('Leave').check()
  await expect(alert).toHaveText('3 changes are not saved.')
  expect(requests).toBe(1)
  expect(await steps(planner)).toEqual(names)
  // The reason and both decisions stay on screen together, however long the list.
  for (const [width, height] of [
    [1440, 960],
    [360, 330],
    [360, 640],
  ]) {
    await page.setViewportSize({ width, height })
    const reason = (await page.locator('.plannerFault').boundingBox())!
    for (const name of ['Discard changes', 'Try again']) {
      const box = (await dialog(page).getByRole('button', { name }).boundingBox())!
      expect(box.y).toBeGreaterThan(0)
      expect(box.y + box.height).toBeLessThanOrEqual(reason.y)
    }
    // The list scrolls behind the action bar and never shows below it.
    const bar = (await dialog(page).locator('.checklistPanel .actions').boundingBox())!
    expect(Math.abs(bar.y + bar.height - reason.y)).toBeLessThanOrEqual(1)
    expect(reason.y + reason.height).toBeLessThanOrEqual(height)
    expect(await overflow(page)).toBe(0)
    await page.screenshot({ path: info.outputPath('rejected-' + height + '.png') })
  }
  await again.click()
  await expect.poll(() => requests).toBe(2)
  reject()
  await expect(alert).toHaveText('3 changes are not saved.')
  await dialog(page).getByRole('button', { name: 'Discard changes' }).click()
  await expect(alert).toHaveCount(0)
  await expect(dialog(page).locator('.stepCount')).toHaveText('0/23')
  await expect(step('Pack')).not.toBeChecked()

  // Leaving waits for the decision, then finishes on its own.
  await step('Pack').check()
  await expect.poll(() => requests).toBe(3)
  await step('Leave').check()
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  reject()
  await expect(alert).toHaveText('2 changes are not saved.')
  await page.unroute('**/api/batch')
  await again.click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(badge(page)).toHaveText('2/23')
  expect(await steps(planner)).toEqual(['*Pack', 'Book the train', '*Leave', ...names.slice(3)])
})

test('saving another field leaves the exact text of untouched steps', async ({ page, planner }) => {
  const names = ['  Pack ', 'Book the train  ', ' Leave']
  await seed(planner, names)
  const before = (await planner.state()).items[0].checklist
  await page.locator('.listTitle').click()
  await dialog(page).getByLabel('Title', { exact: true }).fill('Plan the long trip')
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('.listTitle')).toHaveText('Plan the long trip')
  expect((await planner.state()).items[0].checklist).toEqual(before)
  await page.locator('.listTitle').click()
  await dialog(page).getByRole('button', { name: 'Show Checklist' }).click()
  await dialog(page).getByLabel('Step 2').fill(' Book the night train ')
  await dialog(page).getByRole('button', { name: 'Complete task' }).click()
  await expect(page.locator('.listTask')).toHaveCount(0)
  expect(await steps(planner)).toEqual(['  Pack ', 'Book the night train', ' Leave'])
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
    // Rest before letting go. Chromium treats a moving release as a fling and
    // ignores the next tap.
    await page.waitForTimeout(150)
    await touch('touchMove', x, to.y + 5)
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

test('Discard changes withdraws the failed checklist save', async ({ page, planner }) => {
  await seed(planner, ['Pack'])
  await badge(page).click()
  await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
  const step = dialog(page).getByLabel('Pack', { exact: true })
  await step.check()
  await expect(button(page, 'Retry')).toBeVisible()
  await button(page, 'Discard changes').click()
  await expect(step).not.toBeChecked()
  await expect(button(page, 'Retry')).toHaveCount(0)
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, 'Retry')).toHaveCount(0)
  expect(await steps(planner)).toEqual(['Pack'])
})

test('the checklist waits for an in-flight Retry before allowing discard', async ({ page, planner }) => {
  await seed(planner, ['Pack'])
  await badge(page).click()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  let requests = 0
  await page.route('**/api/batch', async (route) => {
    if (++requests > 2) await held
    await route.abort()
  })
  await dialog(page).getByLabel('Pack', { exact: true }).check()
  await button(page, 'Retry').click()
  const discard = button(page, 'Discard changes')
  try {
    await expect.poll(() => requests).toBe(3)
    await expect(discard).toBeDisabled()
    await expect(button(page, 'Try again')).toBeDisabled()
  } finally {
    release()
  }
  await expect(button(page, 'Retry')).toBeVisible()
  await discard.click()
  await expect(button(page, 'Retry')).toHaveCount(0)
  expect(await steps(planner)).toEqual(['Pack'])
})

test('checking independent steps commutes and Try again confirms the original check', async ({
  page,
  planner,
}) => {
  await seed(planner, ['Pack', 'Book'])
  await badge(page).click()
  const [pack, book] = (await planner.state()).items[0].checklist
  const sent: string[] = []
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postData()!)
    if (sent.length > 2) return route.continue()
    if (sent.length === 1) await planner.op('complete_step', { id: book.id, expected_revision: book.revision })
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort()
  })
  await dialog(page).getByLabel('Pack').check()
  await expect(dialog(page).getByLabel('Book')).toBeChecked()
  await button(page, 'Try again').click()
  await expect(button(page, 'Try again')).toHaveCount(0)
  expect(sent).toEqual([sent[0], sent[0], sent[0]])
  expect(JSON.parse(sent[0])).toMatchObject({
    guard: [],
    steps: [{ name: 'complete_step', arguments: { id: pack.id, expected_revision: pack.revision } }],
  })
  await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  await expect(dialog(page)).toHaveCount(0)
  await button(page, 'Undo last change').click()
  await expect.poll(() => steps(planner)).toEqual(['Pack', '*Book'])
})

test('a queued uncheck survives a failed refresh after the check was saved', async ({ page, planner }) => {
  await seed(planner, ['Pack'])
  await badge(page).click()
  let offline = true
  await page.route('**/api/sync/pull*', (route) => (offline ? route.abort() : route.continue()))
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const commands: string[] = []
  await page.route('**/api/batch', async (route) => {
    commands.push(route.request().postDataJSON().steps[0].name)
    await held
    await route.continue()
  })
  const box = dialog(page).getByLabel('Pack')
  try {
    await box.check()
    await expect.poll(() => commands.length).toBe(1)
    await box.uncheck()
    await dialog(page).getByRole('button', { name: 'Done', exact: true }).click()
  } finally {
    release()
  }
  await expect(dialog(page)).toContainText('Refresh to finish')
  await expect(box).not.toBeChecked()
  expect(await steps(planner)).toEqual(['*Pack'])
  offline = false
  await button(page, 'Try again').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(commands).toEqual(['complete_step', 'reopen_step'])
  expect(await steps(planner)).toEqual(['Pack'])
})

test('typing in a saved multiline step preserves the checked row and its identity', async ({ page, planner }) => {
  await seed(planner, ['Buy\nmilk'])
  const [first] = (await planner.state()).items[0].checklist
  await planner.op('complete_step', { id: first.id, expected_revision: first.revision })
  await expect(badge(page)).toHaveText('1/1')
  await badge(page).click()
  await button(page, 'Edit checklist').click()
  const text = dialog(page).getByLabel('Step 1')
  await text.press('Control+End')
  await page.keyboard.type('!')
  await expect(text).toHaveValue('Buy\nmilk!')
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  expect((await planner.state()).items[0].checklist).toMatchObject([
    { id: first.id, done: true, title: 'Buy\nmilk!' },
  ])
})
