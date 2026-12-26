import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { test, expect, type Planner } from './fixture'
import { fromISO, iso, updateClock, type Item } from '../src/calendar'
import { complete, correct, recorded, revert, type DueRepeat } from '../src/deadlines'
import { library } from '../src/records'

const today = () => Math.floor(Date.now() / 86400000)
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' })
const dialog = (page: Page) => page.getByRole('dialog').last()
const toast = (page: Page, text: string) => expect(page.locator('.toast-region').last()).toContainText(text)
async function go(page: Page, dest: string) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: dest }).click()
}
async function create(planner: Planner, title: string, due: number, due_repeat: object, day?: number) {
  const list_id = (await planner.state()).lists[0].id
  const id = randomUUID()
  await planner.op('create_task', { id, title, list_id, due: iso(due), due_repeat })
  if (day != null) await planner.op('add_to_day_list', { task_id: id, day: iso(day) })
  return id
}
// Work past the current deadline needs an explicit decision. Echo the server's.
async function past(planner: Planner, page: Page, name: string, args: Record<string, unknown>) {
  const res = await page.request.post(planner.origin + '/api/ops/' + name, {
    data: { ...args, operation_id: randomUUID() },
    headers: { 'X-Planner': '1' },
  })
  const { error } = await res.json()
  expect(error.code).toBe('deadline_warning')
  await planner.op(name, { ...args, ...error.details })
}
const only = async (planner: Planner) => (await planner.state()).items[0]
async function finish(planner: Planner, on: number) {
  const { id, revision } = await only(planner)
  await planner.op('complete_task', { id, expected_revision: revision, completed_on: iso(on) })
}

test('a repeating deadline is set up, completed, reviewed, corrected and stopped in the editor', async ({
  page,
  planner,
}, info) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { title: 'Replace water filter', list_id })
  await page.locator('.listTitle').click()
  const form = dialog(page)
  await expect(form.getByLabel('Due date')).toHaveAttribute('min', '0001-01-01')
  await expect(form.getByLabel('Due date')).toHaveAttribute('max', '9999-12-31')
  await form.getByLabel('Due date').fill('2029-02-28')
  const repeat = form.getByLabel('Repeat deadline')
  await repeat.selectOption('monthly')
  await form.getByLabel('Repeat day').selectOption({ label: 'Last day of the month' })
  await expect(form).toContainText('Then Mar 31, 2029, Apr 30, 2029, May 31, 2029.')
  await page.screenshot({ path: info.outputPath('rule.png'), animations: 'disabled' })
  await repeat.selectOption('yearly')
  await form.getByLabel('Repeat day').selectOption({ label: 'February 29 in leap years' })
  await expect(form).toContainText('Then Feb 28, 2030, Feb 28, 2031, Feb 29, 2032.')
  await repeat.selectOption('after_completion')
  const days = form.getByLabel('Days after completion', { exact: true })
  await days.fill('')
  await expect(button(page, 'Save')).toBeDisabled()
  await days.fill('90')
  await form.getByLabel('Due date').fill(iso(today() - 2))
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await only(planner)).toMatchObject({
    due: iso(today() - 2),
    due_repeat: { every: 'after_completion', days: 90 },
    completions: [],
  })
  const row = page.locator('.listTask')
  await expect(row.getByRole('img', { name: 'Repeats 90 days after completion' })).toBeVisible()

  // One task stays in the list and its deadline moves.
  await button(page, 'Complete Replace water filter').click()
  await toast(page, 'Completed · Next due')
  await expect.poll(async () => (await only(planner)).due).toBe(iso(today() + 90))
  await expect(row).toHaveCount(1)
  await expect(row).not.toHaveClass(/checked/)
  expect((await only(planner)).completions).toEqual([
    expect.objectContaining({
      due: iso(today() - 2),
      completed_on: iso(today()),
      next_due: iso(today() + 90),
    }),
  ])
  await button(page, 'Undo last change').click()
  await expect.poll(async () => (await only(planner)).due).toBe(iso(today() - 2))
  expect((await only(planner)).completions).toEqual([])
  await button(page, 'Complete Replace water filter').click()
  await expect.poll(async () => (await only(planner)).completions.length).toBe(1)
  const [first] = (await only(planner)).completions

  // Correcting the date moves the deadline counted from it.
  await button(page, 'Actions for Replace water filter').click()
  await page.getByRole('menuitem', { name: 'Completion history (1)' }).click()
  const history = page.locator('.completionHistory')
  await expect(history).toHaveAttribute('open', '')
  await expect(history).toContainText('2 days late')
  await history.getByRole('button', { name: /^Change completion date/ }).click()
  await expect(history.getByLabel('Completed on')).toHaveAttribute('min', '0001-01-01')
  await history.getByLabel('Completed on').fill(iso(today() + 1))
  await expect(form).toContainText('Choose a completion date of today or earlier.')
  await expect(button(page, 'Save')).toBeDisabled()
  await history.getByLabel('Completed on').fill(iso(today() - 3))
  await history.getByLabel('Completed on').press('Enter')
  await expect(history).toContainText('1 day early')
  await expect(history).toContainText('Save to apply.')
  await expect(form.getByLabel('Due date')).toHaveValue(iso(today() + 87))
  await page.screenshot({ path: info.outputPath('history.png'), animations: 'disabled' })
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await only(planner)).toMatchObject({
    due: iso(today() + 87),
    completions: [{ id: first.id, completed_on: iso(today() - 3), next_due: iso(today() + 87) }],
  })

  // Stopping keeps the date and the history. Completing is then final.
  await page.locator('.listTitle').click()
  await repeat.selectOption('')
  await expect(form.getByRole('button', { name: 'Complete task' })).toBeVisible()
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await only(planner)).toMatchObject({ due: iso(today() + 87), due_repeat: null, done: false })
  expect((await only(planner)).completions).toHaveLength(1)
  await button(page, 'Complete Replace water filter').click()
  await expect.poll(async () => (await only(planner)).done).toBe(true)
})

test('a date typed in the history is saved with the form and never lost on closing', async ({ page, planner }) => {
  await create(planner, 'Replace water filter', today() - 3, { every: 'after_completion', days: 90 })
  await finish(planner, today() - 3)
  const saved = await only(planner)
  const form = dialog(page)
  const typed = form.getByLabel('Completed on')
  const open = async () => {
    await page.locator('.listTitle').click()
    await page.locator('.completionHistory summary').click()
    await button(page, /^Change completion date/).click()
  }
  // Opening a row changes nothing, so closing asks nothing.
  await open()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)

  // A typed date is an edit. Escape and Cancel both ask before discarding it.
  await open()
  for (const value of [iso(today() - 5), '']) {
    await typed.fill(value)
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toContainText('Discard changes?')
    await dialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(typed).toHaveValue(value)
  }
  await expect(button(page, 'Save')).toBeDisabled()
  await expect(button(page, /^Complete · /)).toBeDisabled()
  await form.locator('.completionHistory').getByRole('button', { name: 'Cancel' }).click()
  await expect(form.getByLabel('Due date')).toHaveValue(iso(today() + 87))
  expect(await only(planner)).toEqual(saved)

  // Save without pressing Change date.
  await button(page, /^Change completion date/).click()
  await typed.fill(iso(today() - 5))
  await expect(form.getByLabel('Due date')).toHaveValue(iso(today() + 85))
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await only(planner)).toMatchObject({
    due: iso(today() + 85),
    completions: [{ due: iso(today() - 3), completed_on: iso(today() - 5), next_due: iso(today() + 85) }],
  })

  // Moving the deadline keeps the typed date, and completing includes both.
  await open()
  await typed.fill(iso(today() - 4))
  await form.getByLabel('Due date').fill(iso(today()))
  await expect(typed).toHaveCount(0)
  await button(page, /^Complete · /).click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await only(planner)).toMatchObject({
    due: iso(today() + 90),
    completions: [
      { completed_on: iso(today() - 4), next_due: iso(today() + 86) },
      { due: iso(today()), completed_on: iso(today()), next_due: iso(today() + 90) },
    ],
  })
})

test('moving a deadline and correcting its completion together keeps the settled date done', async ({
  page,
  planner,
}) => {
  await create(planner, 'Water plants', today() - 4, { every: 'after_completion', days: 7 }, today() - 4)
  await finish(planner, today() - 4)
  await page.locator('.listTitle').click()
  await dialog(page)
    .getByLabel('Due date')
    .fill(iso(today() + 6))
  await page.locator('.completionHistory summary').click()
  await button(page, /^Change completion date/).click()
  await dialog(page)
    .getByLabel('Completed on')
    .fill(iso(today() - 13))
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  // The same result as two separate saves.
  expect(await only(planner)).toMatchObject({
    due: iso(today() + 6),
    completions: [{ completed_on: iso(today() - 13), next_due: iso(today() + 3) }],
  })
  await go(page, 'Day')
  await expect(page.locator('.planningToggle')).toHaveCount(0)
})

test('undoing or removing a completion in the form are different choices', async ({ page, planner }) => {
  await create(planner, 'Rent', today() - 10, { every: 'weekly' })
  await finish(planner, today() - 9)
  await finish(planner, today() - 3)
  const before = await only(planner)
  expect(before.due).toBe(iso(today() + 4))
  await page.locator('.listTitle').click()
  const history = page.locator('.completionHistory')
  await history.locator('summary').click()
  await expect(history.locator('li')).toHaveCount(2)
  // Newest first. Only the latest can restore its deadline.
  await expect(history.getByRole('button', { name: /^Undo completion/ })).toHaveCount(1)
  await history.getByRole('button', { name: /^Undo completion/ }).click()
  await expect(dialog(page).getByLabel('Due date')).toHaveValue(iso(today() - 3))
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await only(planner)).toMatchObject({ due: iso(today() - 3), completions: [before.completions[0]] })
  await page.locator('.listTitle').click()
  await history.locator('summary').click()
  await history.getByRole('button', { name: /^Remove from history/ }).click()
  await button(page, 'Save').click()
  await expect(dialog(page)).toHaveCount(0)
  expect(await only(planner)).toMatchObject({ due: iso(today() - 3), completions: [] })
})

test('a dated entry is done for its date and can be reopened without losing the next one', async ({
  page,
  planner,
}) => {
  const id = await create(planner, 'Water plants', today(), { every: 'daily' }, today())
  await past(planner, page, 'add_to_day_list', { task_id: id, day: iso(today() + 1) })
  await go(page, 'Day')
  await page.locator('.agendaTask .listTitle').focus()
  await page.keyboard.press('Space')
  await expect.poll(async () => (await only(planner)).due).toBe(iso(today() + 1))
  await expect(page.locator('.agendaTask')).toHaveCount(0)
  await expect(page.locator('.groupTitle .count').first()).toHaveText('0 open · 1 done')
  await button(page, 'Done').click()
  await expect(page.locator('.agendaTask')).toHaveClass(/checked/)
  // Tomorrow's entry belongs to the next deadline.
  await button(page, 'Next day').click()
  await button(page, 'Open').click()
  await expect(page.locator('.agendaTask')).not.toHaveClass(/checked/)
  await button(page, 'Previous day').click()
  await button(page, 'All').click()
  await button(page, 'Reopen Water plants').click()
  await toast(page, 'Completion removed')
  await expect(page.locator('.agendaTask')).not.toHaveClass(/checked/)
  expect(await only(planner)).toMatchObject({ due: iso(today()), completions: [], done: false })

  // Once a later date is also completed, an earlier entry opens its history.
  await finish(planner, today())
  await finish(planner, today())
  await expect(page.locator('.agendaTask')).toHaveClass(/checked/)
  await button(page, 'Reopen Water plants').click()
  await expect(page.locator('.completionHistory')).toHaveAttribute('open', '')
  expect((await only(planner)).completions).toHaveLength(2)
  await page.keyboard.press('Escape')
  await go(page, 'Calendar')
  await expect(page.locator('.dayTasks.today')).toBeVisible()
  await expect(page.locator('.dayItems .taskName')).toHaveCount(0)
})

test('missed fixed dates are skipped only on request and stay out of the history', async ({ page, planner }) => {
  await create(planner, 'Back up photos', today() - 20, { every: 'weekly' })
  await create(planner, 'Change filter', today() - 20, { every: 'after_completion', days: 30 })
  const photos = async () => (await planner.state()).items.find((i) => i.title === 'Back up photos')!
  // A late completion settles one week. The rest are still due.
  await button(page, 'Complete Back up photos').click()
  await toast(page, 'Completed · Still due')
  await expect.poll(async () => (await photos()).due).toBe(iso(today() - 13))
  await go(page, 'Day')
  await button(page, 'Overdue (2)').click()
  await button(page, 'Actions for Change filter').click()
  await expect(page.getByRole('menu', { name: 'Task actions' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /^Skip to/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await button(page, 'Actions for Back up photos').click()
  await page.getByRole('menuitem', { name: /^Skip to/ }).click()
  await toast(page, 'Skipped missed dates')
  expect((await photos()).due).toBe(iso(today() + 1))
  expect((await photos()).completions).toHaveLength(1)
  await button(page, 'Undo last change').click()
  await expect.poll(async () => (await photos()).due).toBe(iso(today() - 13))
  await go(page, 'Lists')
  await button(page, 'Actions for Back up photos').click()
  await page.getByRole('menuitem', { name: /^Skip to/ }).click()
  await expect.poll(async () => (await photos()).due).toBe(iso(today() + 1))
})

test('a repeating session keeps its own schedule around the deadline', async ({ page, planner }) => {
  const id = await create(planner, 'Payroll', today(), { every: 'weekly' })
  await past(planner, page, 'schedule_session', {
    task_id: id,
    day: iso(today()),
    start: '23:00',
    minutes: 30,
    repeat: 'weekly',
  })
  const { plans } = await only(planner)
  await expect(page.locator('.timedBadge')).toContainText('Today')
  await button(page, 'Complete Payroll').click()
  await expect.poll(async () => (await only(planner)).completions.length).toBe(1)
  await expect(page.locator('.timedBadge')).not.toContainText('Today')
  expect((await only(planner)).plans).toEqual(plans)
  await page.locator('.listTitle').click()
  await expect(dialog(page).getByLabel('Repeat deadline')).toHaveValue('weekly')
})

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 740 }, colorScheme: 'dark' })
  test('the phone layout fits rules and a long history', async ({ page, planner }, info) => {
    await create(planner, 'Clean the coffee machine before it scales up', today() - 40, { every: 'daily' })
    for (let n = 40; n > 28; n--) await finish(planner, today() - n)
    await expect(page.locator('.dueText.overdue')).toBeVisible()
    await page.screenshot({ path: info.outputPath('list-360.png'), animations: 'disabled' })
    await button(page, 'Actions for Clean the coffee machine before it scales up').click()
    await page.screenshot({ path: info.outputPath('menu-360.png'), animations: 'disabled' })
    await page.getByRole('menuitem', { name: 'Completion history (12)' }).click()
    const history = page.locator('.completionHistory')
    await expect(history.locator('li')).toHaveCount(5)
    await button(page, 'Show earlier completions').click()
    await expect(history.locator('li')).toHaveCount(12)
    // A long title scrolls inside its own input.
    const overflow = await dialog(page).evaluate((el) =>
      [el, ...el.querySelectorAll(':not(input)')]
        .filter((x) => x.scrollWidth > x.clientWidth + 1 && x.clientWidth > 0)
        .map((x) => x.outerHTML.slice(0, 90)),
    )
    await dialog(page).getByLabel('Repeat deadline').scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('editor-360.png'), animations: 'disabled' })
    await history.locator('li').nth(9).scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('history-360.png'), animations: 'disabled' })
    expect(overflow).toEqual([])
    for (const target of await history.locator('li .icon').all()) {
      const box = (await target.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(40)
    }
  })
})

test('the browser and the server agree on every rule', async ({ page, planner }) => {
  void page
  updateClock('UTC')
  const list_id = (await planner.state()).lists[0].id
  const cases: [string, DueRepeat][] = [
    ['2024-01-31', { every: 'monthly', day: 31 }],
    ['2024-02-29', { every: 'monthly', day: 30 }],
    ['2024-02-29', { every: 'yearly', day: 29 }],
    ['2023-12-31', { every: 'yearly', day: 31 }],
    ['2024-02-27', { every: 'daily' }],
    ['2024-12-28', { every: 'weekly' }],
    ['2024-02-10', { every: 'after_completion', days: 90 }],
    ['2024-02-10', { every: 'after_completion', days: 3 }],
  ]
  for (const [due, due_repeat] of cases) {
    const id = randomUUID()
    await planner.op('create_task', { id, title: due + due_repeat.every, list_id, due, due_repeat })
    const read = async () => {
      const state = await planner.state()
      const raw = state.items.find((i) => i.id === id)!
      return library({ ...state, items: [raw] }).items[0]!
    }
    let mine: Item = await read()
    const op = async (name: string, args: object = {}) => {
      await planner.op(name, { id, expected_revision: mine.revision, ...args })
      const theirs = await read()
      expect({ ...mine, revision: 0 }, due + ' ' + due_repeat.every + ' ' + name).toEqual({
        ...theirs,
        revision: 0,
      })
      mine = theirs
    }
    for (const on of ['2024-02-07', '2024-02-29', '2024-03-31']) {
      const completion_id = randomUUID()
      if (!recorded(mine, fromISO(on))) mine = complete(mine, completion_id, fromISO(on))!
      await op('complete_task', { completed_on: on, completion_id })
    }
    const last = mine.completions.at(-1)!
    mine = correct(mine, last.id, fromISO('2024-03-15'))
    await op('update_completion', { completion_id: last.id, completed_on: '2024-03-15' })
    mine = revert(mine)
    await op('reopen_task')
  }
})
