import type { Locator, Page } from '@playwright/test'
import { iso, name } from '../src/calendar'
import { chooseView, expect, sidebarButton, test, type Planner } from './fixture'

const today = () => Math.floor(Date.now() / 86400000)
const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const tab = (p: Page, name: string) => button(p.getByRole('navigation', { name: 'Main' }), name)
const bar = (p: Page) => p.getByRole('toolbar', { name: 'Selected tasks' })
const listRows = (p: Page) => p.locator('.entries .listTitle')
const dayRows = (p: Page) => p.locator('.agendaTask .listTitle')
const row = (p: Page, name: string) => p.getByRole('main').getByRole('checkbox', { name, exact: true })
const dialog = (p: Page, name: string) => p.getByRole('dialog', { name, exact: true })

async function seed(planner: Planner, titles: string[], options: Record<string, unknown> = {}) {
  const list_id = (await planner.state()).lists[0].id
  const tasks: { id: string; revision: number }[] = []
  for (const title of titles) tasks.push(await planner.op('create_task', { list_id, title, ...options }))
  return tasks
}
const content = (items: Awaited<ReturnType<Planner['state']>>['items']) =>
  items.map(({ revision, plans, ...task }) => ({ ...task, plans: plans.map(({ revision, ...p }) => p) }))
const named = async (planner: Planner, title: string) =>
  (await planner.state()).items.find((i) => i.title === title)!
// The server saves both sends of the next request, but neither reply arrives.
async function loseReplies(page: Page) {
  await page.route(
    '**/api/batch',
    async (route) => {
      await route.fetch()
      await route.abort()
    },
    { times: 2 },
  )
}

test('keyboard selection moves a group in order, keeps every plan and undoes in one step', async ({
  page,
  planner,
}, info) => {
  const tasks = await seed(planner, ['Outline', 'Draft', 'Review', 'Publish'])
  const work = await planner.op('create_list', { name: 'Work' })
  await planner.op('create_task', { list_id: work.id, title: 'Existing' })
  await planner.op('add_to_day_list', { task_id: tasks[1].id, day: iso(today() + 3) })
  await planner.op('schedule_session', { task_id: tasks[1].id, day: iso(today() + 4), start: '10:00' })
  await button(page, 'Inbox').click()
  const before = (await planner.state()).items
  await expect(listRows(page)).toHaveText(['Outline', 'Draft', 'Review', 'Publish'])
  await expect(bar(page)).toHaveCount(0)

  await listRows(page).first().focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('x')
  await expect(bar(page)).toContainText('1 selected')
  await expect(row(page, 'Draft')).toBeChecked()
  await expect(row(page, 'Draft')).toBeFocused()
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  await expect(bar(page)).toContainText('3 selected')
  await expect(row(page, 'Publish')).toBeFocused()
  await page.keyboard.press('Shift+ArrowUp')
  await expect(bar(page)).toContainText('2 selected')
  await expect(row(page, 'Publish')).not.toBeChecked()
  // Single-task keys do nothing to the focused task while selecting.
  await page.keyboard.press('s')
  await page.keyboard.press('.')
  await page.keyboard.press('Alt+ArrowUp')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.screenshot({ path: info.outputPath('desktop-selection.png'), animations: 'disabled' })

  await page.keyboard.press('m')
  const move = dialog(page, 'Move tasks')
  await expect(move.getByRole('checkbox', { checked: true })).toHaveCount(2)
  await expect(button(move, 'Choose a list')).toBeDisabled()
  await move.getByLabel('Move to list').selectOption('Work')
  await page.screenshot({ path: info.outputPath('desktop-move.png'), animations: 'disabled' })
  await button(move, 'Move 2 to Work').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks moved to Work')
  await expect(bar(page)).toHaveCount(0)
  await expect(listRows(page)).toHaveText(['Outline', 'Publish'])
  await expect(listRows(page).first()).toBeFocused()
  await button(page, 'Work').click()
  await expect(listRows(page)).toHaveText(['Existing', 'Draft', 'Review'])
  const draft = await named(planner, 'Draft')
  expect(draft.plans.map(({ revision, ...p }) => p)).toEqual(
    before.find((i) => i.id === draft.id)!.plans.map(({ revision, ...p }) => p),
  )
  await button(page, 'Undo last change').click()
  await expect(listRows(page)).toHaveText(['Existing'])
  expect(content((await planner.state()).items)).toEqual(content(before))
})

test('selection tags, completes and reopens several tasks with mouse ranges', async ({ page, planner }, info) => {
  const tags = [(await planner.op('create_tag', { name: 'home' })).id]
  await seed(planner, ['Sweep', 'Wash'], { tags })
  await seed(planner, ['Cook', 'Shop'])
  await button(page, 'All tasks').click()
  await expect(listRows(page)).toHaveCount(4)
  await listRows(page)
    .nth(1)
    .click({ modifiers: ['Control'] })
  await listRows(page)
    .nth(3)
    .click({ modifiers: ['Shift'] })
  await expect(bar(page)).toContainText('3 selected')
  // A plain click anywhere on a row toggles it, including over its other controls.
  await page.locator('.listTask').nth(3).locator('.idle').click()
  await expect(bar(page)).toContainText('2 selected')
  await button(bar(page), 'Tags').click()
  const picker = dialog(page, 'Change tags')
  const home = picker.getByRole('checkbox', { name: '#home', exact: true })
  await expect(home).toHaveJSProperty('indeterminate', true)
  await expect(button(picker, 'Choose tags')).toBeDisabled()
  await home.click()
  await expect(picker).toContainText('Add to 1 task')
  await picker.getByRole('textbox', { name: 'Find or create a tag' }).fill('#Weekend plans')
  await button(picker, 'Create #Weekend plans').click()
  await page.screenshot({ path: info.outputPath('desktop-tags.png'), animations: 'disabled' })
  await button(picker, 'Update 2 tasks').click()
  await expect(page.locator('.toast')).toHaveText('Tags updated on 2 tasks')
  const labels = async (title: string) => {
    const { items, tags } = await planner.state()
    const ids = items.find((i) => i.title === title)!.tags
    return ids.map((id) => tags.find((t) => t.id === id)!.name).sort()
  }
  expect(await labels('Wash')).toEqual(['Weekend plans', 'home'])
  expect(await labels('Cook')).toEqual(['Weekend plans', 'home'])
  expect(await labels('Sweep')).toEqual(['home'])
  await button(page, 'Undo last change').click()
  await expect.poll(() => labels('Cook')).toEqual([])
  expect((await planner.state()).tags.map((t) => t.name)).toEqual(['home'])

  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await expect(bar(page)).toContainText('4 selected')
  await row(page, 'Shop').click()
  await button(bar(page), 'Complete').click()
  await expect(page.locator('.toast')).toHaveText('3 tasks completed')
  await expect(listRows(page)).toHaveText(['Shop'])
  await button(page, 'All').click()
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await button(bar(page), 'Select all').click()
  // Completing a mixed group only changes the open task.
  await button(bar(page), 'Complete').click()
  await expect(page.locator('.toast')).toHaveText('1 task completed')
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await button(bar(page), 'Select all').click()
  await button(bar(page), 'Reopen').click()
  await expect(page.locator('.toast')).toHaveText('4 tasks reopened')
  expect((await planner.state()).items.some((i) => i.done)).toBe(false)
})

test('Day selection adds to or moves to a chosen date with deadlines in view', async ({ page, planner }, info) => {
  const tasks = await seed(planner, ['Call', 'Email', 'Print'])
  for (const { id } of tasks) await planner.op('add_to_day_list', { task_id: id, day: iso(today()) })
  await planner.op('add_to_day_list', { task_id: tasks[2].id, day: iso(today() + 1) })
  const { revision } = await named(planner, 'Email')
  await planner.op('set_due_date', { id: tasks[1].id, expected_revision: revision, due: iso(today()) })
  await planner.op('create_event', {
    title: 'Meeting',
    list_id: (await planner.state()).lists[0].id,
    day: iso(today()),
    start: '11:00',
  })
  await tab(page, 'Day').click()
  await expect(dayRows(page)).toHaveText(['Call', 'Email', 'Print'])
  await button(page, 'Actions for Call').click()
  await page.getByRole('menuitem', { name: 'Select tasks' }).click()
  await expect(row(page, 'Call')).toBeChecked()
  await expect(row(page, 'Call')).toBeFocused()
  await button(bar(page), 'Select all').click()
  await page.screenshot({ path: info.outputPath('desktop-day.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  await expect(bar(page)).toHaveCount(0)
  await dayRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await page.keyboard.press('t')
  const plan = dialog(page, 'Add to day')
  await expect(plan.getByLabel('Day list destination')).toHaveValue(iso(today() + 1))
  await expect(plan.getByRole('checkbox', { name: 'Print', exact: true })).toBeDisabled()
  await expect(plan).toContainText('Already planned · No changes')
  await expect(plan).toContainText('After its deadline')
  await plan.getByRole('checkbox', { name: 'Remove from Today' }).check()
  await expect(plan).toContainText('Move Day entry')
  await page.screenshot({ path: info.outputPath('desktop-day-review.png'), animations: 'disabled' })
  await button(plan, 'Move 2 to Tomorrow').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks moved to Tomorrow')
  await expect(dayRows(page)).toHaveText(['Print'])
  await button(page, 'Next day').click()
  await expect(dayRows(page)).toHaveText(['Print', 'Call', 'Email'])
  expect((await named(planner, 'Email')).due).toBe(iso(today()))
  await button(page, 'Undo last change').click()
  await expect(dayRows(page)).toHaveText(['Print'])

  await button(page, 'Jump to today').click()
  await expect(dayRows(page)).toHaveText(['Call', 'Email', 'Print'])
  await dayRows(page)
    .first()
    .click({ modifiers: ['Control'] })
  await button(bar(page), 'Add to day').click()
  await plan.getByLabel('Day list destination').selectOption('custom')
  await expect(button(plan, 'Choose a date')).toBeDisabled()
  await plan.getByLabel('Day list date').fill(iso(today() + 9))
  await button(plan, 'Add 1 to ' + name(today() + 9)).click()
  await expect(page.locator('.toast')).toHaveText('1 task added to ' + name(today() + 9))
  expect((await named(planner, 'Call')).plans.map((p) => p.day)).toEqual([iso(today()), iso(today() + 9)])
})

test('an edit elsewhere is reviewed before anything in the group is saved', async ({ page, planner }, info) => {
  const tasks = await seed(planner, ['Alpha', 'Beta', 'Gamma'])
  await planner.op('create_list', { name: 'Work' })
  await button(page, 'All tasks').click()
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await button(bar(page), 'Move').click()
  const move = dialog(page, 'Move tasks')
  await move.getByLabel('Move to list').selectOption('Work')
  const [a, b] = tasks
  await planner.op('update_task', { id: a.id, expected_revision: a.revision, title: 'Alpha revised' })
  await planner.op('delete_task', { id: b.id, expected_revision: b.revision })
  const latest = await planner.state()
  await expect(move.getByRole('alert')).toContainText('Some of these tasks changed or are no longer shown here.')
  await expect(button(move, 'Move 3 to Work')).toBeDisabled()
  await page.screenshot({ path: info.outputPath('desktop-conflict.png'), animations: 'disabled' })
  expect(await planner.state()).toEqual(latest)
  await button(move, 'Review latest').click()
  await expect(move).toContainText('1 task no longer shown here.')
  await expect(move.getByRole('checkbox')).toHaveCount(2)
  await expect(move.getByRole('checkbox', { name: 'Alpha revised' })).toBeChecked()
  await move.getByRole('checkbox', { name: 'Gamma' }).uncheck()
  await button(move, 'Move 1 to Work').click()
  await expect(page.locator('.toast')).toHaveText('1 task moved to Work')

  // A change that hasn't reached this window yet is refused by the server.
  const gamma = await named(planner, 'Gamma')
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  // Keep routing installed through recovery. Removing a one-shot handler
  // while Chromium starts the pull after the conflict can stall that pull.
  let first = true
  await page.route('**/api/batch', async (route) => {
    if (first) {
      first = false
      await planner.op('set_starred', { id: gamma.id, expected_revision: gamma.revision, starred: true })
    }
    await route.continue()
  })
  const conflict = page.waitForResponse('**/api/batch')
  await button(bar(page), 'Complete').click()
  expect((await conflict).status()).toBe(409)
  const review = dialog(page, 'Complete tasks')
  await expect(review.getByRole('alert')).toContainText('nothing was saved')
  expect((await planner.state()).items.some((i) => i.done)).toBe(false)
  await button(review, 'Complete 2').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks completed')
  expect((await planner.state()).items.every((i) => i.done)).toBe(true)
})

test('chosen tags and lists follow a rename on another device', async ({ page, planner }) => {
  await seed(planner, ['Alpha', 'Beta'])
  const errands = await planner.op('create_tag', { name: 'errands' })
  const work = await planner.op('create_list', { name: 'Work' })
  await button(page, 'Inbox').click()
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await button(bar(page), 'Tags').click()
  const tags = dialog(page, 'Change tags')
  await tags.getByRole('checkbox', { name: '#errands' }).check()
  const { lists } = await planner.state()
  const shopping = await planner.op('rename_tag', {
    id: errands.id,
    expected_revision: errands.revision,
    name: 'shopping',
  })
  // Renaming the list on screen keeps this review open too.
  await planner.op('rename_list', { id: lists[0].id, expected_revision: lists[0].revision, name: 'Personal' })
  await expect(page.getByRole('heading', { name: 'Personal' })).toBeAttached()
  await expect(tags.getByRole('checkbox', { name: '#shopping' })).toBeChecked()
  await expect(tags.getByRole('checkbox', { name: /^#/ })).toHaveCount(1)
  // A second rename reaches the server just before this change does.
  await page.route(
    '**/api/batch',
    async (route) => {
      await planner.op('rename_tag', { id: errands.id, expected_revision: shopping.revision, name: 'shops' })
      await route.continue()
    },
    { times: 1 },
  )
  await button(tags, 'Update 2 tasks').click()
  await expect(bar(page)).toHaveCount(0)
  let state = await planner.state()
  expect(state.tags.map((t) => [t.id, t.name])).toEqual([[errands.id, 'shops']])
  expect(state.items.map((i) => i.tags)).toEqual([[errands.id], [errands.id]])

  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('m')
  const move = dialog(page, 'Move tasks')
  await move.getByLabel('Move to list').selectOption('Work')
  await planner.op('rename_list', { id: work.id, expected_revision: work.revision, name: 'Office' })
  await button(move, 'Move 1 to Office').click()
  await expect(page.locator('.toast')).toHaveText('1 task moved to Office')
  state = await planner.state()
  expect(state.items.find((i) => i.title === 'Alpha')!.list).toBe(work.id)
})

test('a group whose replies were lost is applied once and never reported as unsaved', async ({
  page,
  planner,
}) => {
  await seed(planner, ['Alpha', 'Beta'])
  await planner.op('create_list', { name: 'Work' })
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await page.keyboard.press('t')
  const plan = dialog(page, 'Add to day')
  // The server saves the first request, both of its replies are lost, and this
  // window sees no update until the same request is sent again.
  const sent: unknown[] = []
  await page.route('**/api/sync/pull*', (route) => (sent.length < 3 ? route.abort() : route.continue()))
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postDataJSON())
    const response = await route.fetch()
    if (sent.length < 3) await route.abort()
    else await route.fulfill({ response })
  })
  await button(plan, 'Add 2 to Today').click()
  await expect(plan.getByRole('alert')).toBeVisible()
  await expect(plan).not.toContainText('othing was saved')
  const saved = (await planner.state()).items
  expect(saved.map((i) => i.plans.length)).toEqual([1, 1])
  await button(plan, 'Add 2 to Today').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks added to Today')
  await expect(bar(page)).toHaveCount(0)
  expect(sent).toHaveLength(3)
  expect(sent[2]).toEqual(sent[0])
  expect((await planner.state()).items).toEqual(saved)
  await button(page, 'Undo last change').click()
  await expect(page.locator('.dayBadge')).toHaveCount(0)
})

test('Retry ends the selection it confirms and leaves newer choices alone', async ({ page, planner }) => {
  const retry = page.locator('.plannerFault').getByRole('button', { name: 'Retry' })
  await seed(planner, ['Alpha', 'Beta', 'Gamma', 'Delta'])
  await planner.op('create_list', { name: 'Work' })
  await planner.op('create_list', { name: 'Home' })
  const homes = async () => {
    const { items, lists } = await planner.state()
    const home = (title: string) => items.find((i) => i.title === title)!.list
    return ['Alpha', 'Beta', 'Gamma', 'Delta'].map((t) => lists.find((l) => l.id === home(t))!.name)
  }
  await button(page, 'All tasks').click()
  async function pick(...names: string[]) {
    await listRows(page).filter({ hasText: names[0] }).focus()
    await page.keyboard.press('x')
    for (const name of names.slice(1)) await row(page, name).click()
    await expect(bar(page)).toContainText(names.length + ' selected')
  }
  async function moveTo(list: string, n: number) {
    await button(bar(page), 'Move').click()
    await dialog(page, 'Move tasks').getByLabel('Move to list').selectOption(list)
    await loseReplies(page)
    await button(dialog(page, 'Move tasks'), 'Move ' + n + ' to ' + list).click()
    await expect(retry).toBeVisible()
  }
  await pick('Alpha', 'Beta')
  await moveTo('Work', 2)
  await retry.click()
  await expect(page.locator('.toast')).toHaveText('2 tasks moved to Work')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(bar(page)).toHaveCount(0)
  expect(await homes()).toEqual(['Work', 'Work', 'Inbox', 'Inbox'])

  // Another destination chosen since then is a newer draft.
  await pick('Alpha', 'Beta')
  await moveTo('Home', 2)
  await dialog(page, 'Move tasks').getByLabel('Move to list').selectOption('Inbox')
  await retry.click()
  await expect(page.locator('.toast')).toHaveText('2 tasks moved to Home')
  await expect(dialog(page, 'Move tasks').getByLabel('Move to list').locator(':checked')).toHaveText('Inbox')
  await expect(bar(page)).toContainText('2 selected')
  expect(await homes()).toEqual(['Home', 'Home', 'Inbox', 'Inbox'])
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(bar(page)).toHaveCount(0)

  // So is a selection with one more task.
  await pick('Alpha')
  await moveTo('Work', 1)
  await button(dialog(page, 'Move tasks'), 'Cancel').click()
  await row(page, 'Gamma').click()
  await retry.click()
  await expect(page.locator('.toast')).toHaveText('1 task moved to Work')
  await expect(bar(page)).toContainText('2 selected')
  await page.keyboard.press('Escape')
  expect(await homes()).toEqual(['Work', 'Home', 'Inbox', 'Inbox'])

  // Completing has no review. A task being written since then stays open.
  await pick('Gamma', 'Delta')
  await loseReplies(page)
  await button(bar(page), 'Complete').click()
  await expect(retry).toBeVisible()
  await button(page, 'New task').click()
  const editor = page.getByRole('dialog')
  await editor.getByLabel('Title', { exact: true }).fill('Written meanwhile')
  await retry.click()
  await expect(page.locator('.toast')).toHaveText('2 tasks completed')
  await expect(editor.getByLabel('Title', { exact: true })).toHaveValue('Written meanwhile')
  await expect(bar(page)).toHaveCount(0)
  const done = (await planner.state()).items.filter((i) => i.done).map((i) => i.title)
  expect(done.sort()).toEqual(['Delta', 'Gamma'])
})

test('a conflict found by Retry is reported without replacing a newer review', async ({ page, planner }) => {
  const retry = page.locator('.plannerFault').getByRole('button', { name: 'Retry' })
  const [alpha] = await seed(planner, ['Alpha', 'Beta'])
  await planner.op('create_tag', { name: 'home' })
  // The request never reaches the server, where a task then changes.
  async function fail() {
    await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
    await button(bar(page), 'Complete').click()
    await expect(retry).toBeVisible()
  }
  let { revision } = alpha
  // This window hears of the change only from the refused Retry.
  async function star(starred: boolean) {
    await page.route(
      '**/api/batch',
      async (route) => {
        revision = (await planner.op('set_starred', { id: alpha.id, expected_revision: revision, starred }))
          .revision
        await route.continue()
      },
      { times: 1 },
    )
  }
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await fail()
  await button(bar(page), 'Tags').click()
  const tags = dialog(page, 'Change tags')
  await tags.getByRole('checkbox', { name: '#home' }).check()
  // The existing notice must follow the top dialog without a server update.
  await expect(tags.locator('.plannerFault')).toBeVisible()
  await star(true)
  await retry.click()
  await expect(page.locator('.toast')).toHaveText(
    'Something changed elsewhere, so the earlier change wasn’t saved.',
  )
  await expect(tags.getByRole('checkbox', { name: '#home' })).toBeChecked()
  await expect(dialog(page, 'Complete tasks')).toHaveCount(0)
  await page.keyboard.press('Escape')

  // With nothing newer on screen, the review opens as it does the first time.
  await fail()
  await star(false)
  await retry.click()
  const review = dialog(page, 'Complete tasks')
  await expect(review.getByRole('alert')).toContainText('nothing was saved')
  await button(review, 'Complete 2').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks completed')
  await expect(bar(page)).toHaveCount(0)
})

test('an open review follows a view that stops showing a task', async ({ page, planner }) => {
  const retry = page.locator('.plannerFault').getByRole('button', { name: 'Retry' })
  const later = await planner.op('create_tag', { name: 'later' })
  await planner.op('create_tag', { name: 'home' })
  await seed(planner, ['Alpha', 'Beta'])
  await seed(planner, ['Gamma'], { tags: [later.id] })
  const view = await planner.op('create_view', { name: 'Current', all_lists: true })
  const tagged = async () => {
    const { items, tags } = await planner.state()
    const home = tags.find((t) => t.name === 'home')!.id
    return items.filter((i) => i.tags.includes(home)).map((i) => i.title)
  }
  async function chooseHome() {
    await listRows(page).first().focus()
    await page.keyboard.press('x')
    await page.keyboard.press('Control+a')
    await button(bar(page), 'Tags').click()
    await dialog(page, 'Change tags').getByRole('checkbox', { name: '#home' }).click()
  }
  const tags = dialog(page, 'Change tags')
  await chooseView(page, 'Current')
  await expect(listRows(page)).toHaveText(['Alpha', 'Beta', 'Gamma'])
  await chooseHome()
  // Neither send reaches the server. A manual Retry must check the view
  // transactionally even though the tasks themselves don't change.
  await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
  await button(tags, 'Update 3 tasks').click()
  await expect(retry).toBeVisible()
  const narrowed = await planner.op('update_view', {
    id: view.id,
    all_lists: true,
    expected_revision: view.revision,
    tags_none: [later.id],
  })
  await expect(button(tags, 'Review latest')).toBeVisible()
  const response = page.waitForResponse('**/api/batch')
  await retry.click()
  expect((await response).status()).toBe(409)
  expect(await tagged()).toEqual([])
  await expect(button(tags, 'Update 3 tasks')).toBeDisabled()
  await button(tags, 'Review latest').click()
  await expect(tags).toContainText('1 task no longer shown here.')
  await button(tags, 'Update 2 tasks').click()
  await expect(page.locator('.toast')).toHaveText('#home added to 2 tasks')
  expect(await tagged()).toEqual(['Alpha', 'Beta'])
  await button(page, 'Undo last change').click()
  await expect.poll(tagged).toEqual([])

  // The saved change itself hides these tasks. Retry still finishes it.
  await planner.op('update_view', {
    id: view.id,
    all_lists: true,
    expected_revision: narrowed.revision,
    untagged: true,
  })
  await expect(listRows(page)).toHaveText(['Alpha', 'Beta'])
  await chooseHome()
  await loseReplies(page)
  await button(tags, 'Update 2 tasks').click()
  await expect(tags.getByRole('alert').filter({ hasText: 'no longer shown here' })).toBeVisible()
  await expect(listRows(page)).toHaveCount(0)
  const updated = (await planner.state()).views.find((v) => v.id === view.id)!
  await planner.op('update_view', {
    id: view.id,
    all_lists: true,
    expected_revision: updated.revision,
    tags_none: [later.id],
  })
  await expect(listRows(page)).toHaveText(['Alpha', 'Beta'])
  await retry.click()
  await expect(page.locator('.toast')).toHaveText('#home added to 2 tasks')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(bar(page)).toHaveCount(0)
  expect(await tagged()).toEqual(['Alpha', 'Beta'])
})

test('midnight takes yesterday’s tasks out of an open review', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_list', { name: 'Work' })
  for (const [title, due_repeat] of [
    ['File report', undefined],
    ['Stretch', { every: 'daily' }],
  ] as const) {
    const task = await planner.op('create_task', { list_id, title })
    await planner.op('set_due_date', {
      id: task.id,
      expected_revision: task.revision,
      due: iso(today()),
      ...(due_repeat && { due_repeat }),
    })
  }
  await planner.op('create_view', { name: 'Due today', all_lists: true, due_within_days: 0 })
  await chooseView(page, 'Due today')
  await page.clock.install({ time: new Date(iso(today()) + 'T23:58:30Z') })
  await page.reload()
  await expect(listRows(page)).toHaveText(['File report', 'Stretch'])
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await button(bar(page), 'Move').click()
  const move = dialog(page, 'Move tasks')
  await move.getByLabel('Move to list').selectOption('Work')
  await expect(button(move, 'Move 2 to Work')).toBeEnabled()
  await page.clock.runFor(2 * 60000)
  await expect(listRows(page)).toHaveText(['Stretch'])
  await expect(button(move, 'Move 2 to Work')).toBeDisabled()
  await button(move, 'Review latest').click()
  await expect(move.getByRole('checkbox')).toHaveCount(1)
  await button(move, 'Move 1 to Work').click()
  await expect(page.locator('.toast')).toHaveText('1 task moved to Work')
  const { items, lists } = await planner.state()
  const home = (title: string) => lists.find((l) => l.id === items.find((i) => i.title === title)!.list)!.name
  expect([home('File report'), home('Stretch')]).toEqual(['Inbox', 'Work'])
})

test('reorder keys do nothing while selecting and movement keys still work', async ({ page, planner }) => {
  await seed(planner, ['Alpha', 'Beta', 'Gamma'])
  await button(page, 'Inbox').click()
  const order = async () => (await planner.state()).items.map((i) => i.title)
  await listRows(page).nth(1).focus()
  await page.keyboard.press('x')
  const { seq } = await planner.state()
  for (const key of ['Home', 'End', 'ArrowUp', 'ArrowDown']) {
    // Alt+Home opens the browser's home page unless the page handles it.
    const handled = await listRows(page)
      .nth(1)
      .evaluate(
        (el, key) =>
          !el.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true })),
        key,
      )
    expect(handled).toBe(true)
  }
  await expect(row(page, 'Beta')).toBeFocused()
  await page.keyboard.press('End')
  await expect(row(page, 'Gamma')).toBeFocused()
  await page.keyboard.press('Home')
  await expect(row(page, 'Alpha')).toBeFocused()
  await expect(bar(page)).toContainText('1 selected')
  await expect(listRows(page)).toHaveText(['Alpha', 'Beta', 'Gamma'])
  expect((await planner.state()).seq).toBe(seq)

  // Only Alt+arrow reorders once the selection ends.
  await page.keyboard.press('Escape')
  await listRows(page).nth(1).focus()
  await page.keyboard.press('Alt+End')
  expect(await order()).toEqual(['Alpha', 'Beta', 'Gamma'])
  await page.keyboard.press('Alt+ArrowDown')
  await expect(listRows(page)).toHaveText(['Alpha', 'Gamma', 'Beta'])
  await expect.poll(order).toEqual(['Alpha', 'Gamma', 'Beta'])
})

test('repeating deadlines are reviewed before a group is completed', async ({ page, planner }) => {
  const [bill] = await seed(planner, ['Pay rent', 'File receipt'])
  await planner.op('set_due_date', {
    id: bill.id,
    expected_revision: bill.revision,
    due: '2031-01-31',
    due_repeat: { every: 'monthly', day: 31 },
  })
  await button(page, 'All tasks').click()
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await button(bar(page), 'Complete').click()
  const review = dialog(page, 'Complete tasks')
  await expect(review).toContainText('Complete Jan 31, 2031 · Next due Feb 28, 2031')
  await button(review, 'Complete 2').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks completed')
  expect(await named(planner, 'Pay rent')).toMatchObject({ done: false, due: '2031-02-28' })
  expect((await named(planner, 'File receipt')).done).toBe(true)
})

test('a filter hides selected tasks from the action and leaving the view ends the selection', async ({
  page,
  planner,
}) => {
  await seed(planner, ['Paint fence', 'Paint door', 'Fix gate'])
  await button(page, 'All tasks').click()
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('paint')
  await expect(bar(page)).toContainText('2 selected')
  await expect(bar(page)).toContainText('1 not shown here')
  await button(bar(page), 'Complete').click()
  await expect(page.locator('.toast')).toHaveText('2 tasks completed')
  expect((await named(planner, 'Fix gate')).done).toBe(false)
  await page.getByRole('searchbox', { name: 'Filter tasks' }).clear()
  await listRows(page)
    .first()
    .click({ modifiers: ['Control'] })
  await expect(bar(page)).toBeVisible()
  await tab(page, 'Day').click()
  await expect(bar(page)).toHaveCount(0)
  await tab(page, 'Lists').click()
  await expect(bar(page)).toHaveCount(0)
})

test.describe('Touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  async function press(page: Page, target: Locator, ms = 700) {
    await target.scrollIntoViewIfNeeded()
    const box = (await target.boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    const touchPoints = [{ x: box.x + Math.min(40, box.width / 2), y: box.y + box.height / 2 }]
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints })
    await page.waitForTimeout(ms)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await cdp.detach()
  }

  test('a long press selects, taps extend it and the bar replaces the tabs without covering rows', async ({
    page,
    planner,
  }, info) => {
    const titles = Array.from({ length: 16 }, (_, n) => 'Idea ' + (n + 1))
    await seed(planner, titles)
    await planner.op('create_list', { name: 'Work' })
    await (await sidebarButton(page, 'Inbox')).tap()
    await expect(listRows(page)).toHaveText(titles)
    const at = (await listRows(page).nth(1).boundingBox())!
    await press(page, listRows(page).nth(1))
    await expect(row(page, 'Idea 2')).toBeChecked()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(bar(page)).toContainText('1 selected')
    // Rows stay where they were, so the next tap lands on the expected task.
    expect((await listRows(page).nth(1).boundingBox())!).toEqual(at)
    await expect(page.getByRole('navigation', { name: 'Main' })).toHaveCount(0)
    await expect(page.locator('.fab')).toHaveCount(0)
    await listRows(page).nth(3).tap()
    await page
      .locator('.listTask')
      .nth(4)
      .tap({ position: { x: 300, y: 12 } })
    await expect(bar(page)).toContainText('3 selected')
    await page.screenshot({ path: info.outputPath('phone-selection.png'), animations: 'disabled' })
    await listRows(page).last().scrollIntoViewIfNeeded()
    const last = (await page.locator('.listTask').last().boundingBox())!
    const actions = (await bar(page).boundingBox())!
    expect(last.y + last.height).toBeLessThanOrEqual(actions.y)
    for (const name of ['Add to day', 'Move', 'Tags', 'Complete']) {
      const target = (await button(bar(page), name).boundingBox())!
      expect(target.height).toBeGreaterThanOrEqual(44)
      expect(target.width).toBeGreaterThanOrEqual(44)
    }
    await button(bar(page), 'Add to day').tap()
    const plan = dialog(page, 'Add to day')
    await page.screenshot({ path: info.outputPath('phone-add-to-day.png'), animations: 'disabled' })
    await button(plan, 'Add 3 to Today').tap()
    await expect(page.locator('.toast')).toHaveText('3 tasks added to Today')
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
    await tab(page, 'Day').tap()
    await expect(dayRows(page)).toHaveText(['Idea 2', 'Idea 4', 'Idea 5'])
    await press(page, dayRows(page).first())
    await expect(row(page, 'Idea 2')).toBeChecked()
    await page.screenshot({ path: info.outputPath('phone-day.png'), animations: 'disabled' })
    await page.goBack()
    await expect(bar(page)).toHaveCount(0)
    await expect(page.locator('.dayPage')).toBeVisible()
    await button(page, 'Undo last change').tap()
    await expect(dayRows(page)).toHaveCount(0)
  })

  test('a quick tap still opens a task and scrolling never selects', async ({ page, planner }) => {
    await seed(
      planner,
      Array.from({ length: 20 }, (_, n) => 'Idea ' + (n + 1)),
    )
    await expect(listRows(page)).toHaveCount(20)
    const box = (await listRows(page).nth(8).boundingBox())!
    const cdp = await page.context().newCDPSession(page)
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y?: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: box.x + 20, y }] })
    await send('touchStart', box.y)
    await send('touchMove', box.y - 60)
    await send('touchMove', box.y - 120)
    await page.waitForTimeout(600)
    await send('touchEnd')
    await expect(bar(page)).toHaveCount(0)
    await listRows(page).nth(6).tap()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  for (const [width, height] of [
    [320, 568],
    [740, 360],
  ])
    test(`the action bar fits ${width} by ${height}`, async ({ page, planner }, info) => {
      await page.setViewportSize({ width, height })
      await seed(planner, ['A long task title that wraps over more than one line on a small phone', 'Short'])
      await planner.op('create_view', { name: 'Everything at work', all_lists: true })
      await chooseView(page, 'Everything at work')
      await press(page, listRows(page).last())
      const actions = bar(page)
      await expect(actions).toBeInViewport({ ratio: 1 })
      expect(await actions.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      for (const b of await actions.getByRole('button').all())
        expect(await b.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await page.screenshot({ path: info.outputPath('bar.png'), animations: 'disabled' })
      await button(actions, 'Tags').tap()
      const picker = dialog(page, 'Change tags')
      await expect(button(picker, 'Cancel')).toBeInViewport({ ratio: 1 })
      expect(await picker.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      await page.screenshot({ path: info.outputPath('tags.png'), animations: 'disabled' })
    })
})

test('a tag typed here merges into a renamed tag and each changed task can be left out', async ({
  page,
  planner,
}) => {
  const home = await planner.op('create_tag', { name: 'home' })
  const work = await planner.op('create_tag', { name: 'work' })
  await seed(planner, ['Alpha', 'Beta'], { tags: [home.id] })
  const [gamma] = await seed(planner, ['Gamma'])
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await button(bar(page), 'Tags').click()
  const tags = dialog(page, 'Change tags')
  await tags.getByRole('checkbox', { name: '#home' }).click()
  await tags.getByRole('checkbox', { name: '#work' }).check()
  await tags.getByLabel('Find or create a tag').fill('errands')
  await button(tags, 'Create #errands').click()
  await planner.op('rename_tag', { id: work.id, expected_revision: work.revision, name: 'Errands' })
  await expect(tags.getByRole('checkbox', { name: /^#errands$/i })).toBeChecked()
  await planner.op('delete_task', { id: gamma.id, expected_revision: gamma.revision })
  await button(tags, 'Review latest').click()
  await expect(tags).not.toContainText('Add to 0 tasks')
  await expect(tags.getByRole('checkbox', { name: 'Beta' })).toHaveAccessibleDescription(/Add #Errands/)
  await tags.getByRole('checkbox', { name: 'Beta' }).uncheck()
  await button(tags, 'Update 1 task').click()
  await expect(page.locator('.toast')).toHaveText('#Errands added to 1 task')
  expect((await named(planner, 'Alpha')).tags).toContain(work.id)
  expect((await named(planner, 'Beta')).tags).toEqual([home.id])
})

test('a group Retry lasts until selection ends, then the empty list keeps keyboard focus', async ({
  page,
  planner,
}) => {
  await seed(planner, ['Alpha'])
  await planner.op('create_list', { name: 'Work' })
  await listRows(page).first().focus()
  await page.keyboard.press('x')
  await button(bar(page), 'Move').click()
  const move = dialog(page, 'Move tasks')
  await move.getByLabel('Move to list').selectOption('Work')
  await page.route('**/api/batch', (route) => route.abort(), { times: 2 })
  await button(move, 'Move 1 to Work').click()
  const retry = page.locator('.plannerFault').getByRole('button', { name: 'Retry' })
  await expect(retry).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(move).toHaveCount(0)
  await expect(retry).toBeVisible()
  await button(bar(page), 'Stop selecting').click()
  await expect(retry).toHaveCount(0)
  await listRows(page).first().press('x')
  await button(bar(page), 'Complete').click()
  await expect(page.locator('.taskFilters [aria-pressed=true]')).toBeFocused()
})

test('keyboard access follows the active row, and selection hides its individual actions', async ({
  page,
  planner,
}) => {
  const tasks = await seed(planner, ['Alpha', 'Beta'])
  for (const task of tasks) await planner.op('add_to_day_list', { task_id: task.id, day: iso(today()) })
  await button(page, 'Inbox').click()
  await listRows(page).last().focus()
  await page.keyboard.press('Alt+Home')
  await expect(listRows(page)).toHaveText(['Alpha', 'Beta'])
  await expect(button(page, 'Remove from Today · Beta')).toHaveJSProperty('tabIndex', 0)
  await expect(button(page, 'Remove from Today · Alpha')).toHaveJSProperty('tabIndex', -1)
  await page.keyboard.press('x')
  await expect(row(page, 'Beta')).toBeChecked()
  await expect(page.locator('.entries .placement').last()).toHaveJSProperty('inert', true)
  await page.keyboard.press('Tab')
  await expect(button(page, 'Stop selecting')).toBeFocused()
  await page.keyboard.press('Escape')
  await tab(page, 'Day').click()
  await button(page, 'Complete Alpha').press('Enter')
  await expect(dayRows(page)).toHaveText(['Beta'])
  await expect(dayRows(page)).toBeFocused()
  await button(page, 'Remove from Today · Beta').press('Enter')
  await expect(page.locator('.taskFilters [aria-pressed=true]')).toBeFocused()
})

test('adding or moving selected tasks skips dates already settled by an early completion', async ({
  page,
  planner,
}) => {
  const tomorrow = iso(today() + 1)
  const [walk] = await seed(planner, ['Walk'], { due: tomorrow, due_repeat: { every: 'weekly' } })
  const [call] = await seed(planner, ['Call'])
  for (const { id } of [walk, call]) await planner.op('add_to_day_list', { task_id: id, day: iso(today()) })
  await planner.op('complete_task', {
    id: walk.id,
    expected_revision: (await named(planner, 'Walk')).revision,
    occurrence: tomorrow,
    completed_on: iso(today() - 3),
  })
  await page.reload()
  await tab(page, 'Day').click()
  await expect(dayRows(page)).toHaveText(['Walk', 'Call'])
  await dayRows(page).first().focus()
  await page.keyboard.press('x')
  await page.keyboard.press('Control+a')
  await page.keyboard.press('t')
  const plan = dialog(page, 'Add to day')
  const excluded = plan.getByRole('checkbox', { name: 'Walk', exact: true })
  await expect(excluded).toBeDisabled()
  await expect(excluded).toHaveAccessibleDescription(/Already completed · No changes/)
  await plan.getByRole('checkbox', { name: 'Remove from Today' }).check()
  await expect(excluded).toBeDisabled()
  await button(plan, 'Move 1 to Tomorrow').click()
  await expect(plan).toHaveCount(0)
  expect((await named(planner, 'Walk')).plans.map((p) => p.day)).toEqual([iso(today())])
  expect((await named(planner, 'Call')).plans.map((p) => p.day)).toEqual([tomorrow])
})

for (const source of ['tag', 'list'] as const) {
  test(
    'a ' + source + ' rename cannot hide tasks while a filtered group is on the way to the server',
    async ({ page, planner }) => {
      const day = source === 'list'
      const label = day ? (await planner.state()).lists[0] : await planner.op('create_tag', { name: 'urgent' })
      const tasks = await seed(planner, ['Alpha', 'Beta'], day ? {} : { tags: [label.id] })
      if (day) {
        for (const task of tasks) await planner.op('add_to_day_list', { task_id: task.id, day: iso(today()) })
        await planner.op('create_view', { name: 'Current', all_lists: true })
        await chooseView(page, 'Current')
        await tab(page, 'Day').click()
      } else {
        await button(page, 'All tasks').click()
      }
      const rows = day ? dayRows(page) : listRows(page)
      await page.getByRole('searchbox', { name: 'Filter tasks' }).fill(day ? 'Inbox' : '#urgent')
      await expect(rows).toHaveText(['Alpha', 'Beta'])
      await rows.first().focus()
      await page.keyboard.press('x')
      await page.keyboard.press('Control+a')
      await expect(bar(page)).toContainText('2 selected')
      await page.route(
        '**/api/batch',
        async (route) => {
          await planner.op('rename_' + source, { id: label.id, expected_revision: label.revision, name: 'Later' })
          await route.continue()
        },
        { times: 1 },
      )
      const response = page.waitForResponse('**/api/batch')
      await button(bar(page), 'Complete').click()
      expect((await response).status()).toBe(409)
      expect((await planner.state()).items.some((i) => i.done)).toBe(false)
      await expect(rows).toHaveCount(0)
      await expect(bar(page)).toContainText('0 selected')
    },
  )
}
