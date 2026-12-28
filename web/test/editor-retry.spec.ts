import type { Locator, Page } from '@playwright/test'
import { expect, planMultipleTasks, sidebarButton, test, type Planner } from './fixture'
import { openPicker, pickerButton, pickOption } from './picker'

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
const retry = (page: Page) => button(page.locator('.plannerFault'), 'Retry')

// Lose the initial reply and the automatic retry. The manual Retry must
// repeat the whole request, including generated IDs and the operation ID.
async function loseSave(page: Page, submit: Locator, commit = true) {
  const sent: string[] = []
  await page.route('**/api/batch', async (route) => {
    if (commit && sent.length < 2) {
      const response = await route.fetch()
      // A deadline warning asks for confirmation before anything is saved.
      if (!response.ok()) {
        expect((await response.json()).error.code).toBe('deadline_warning')
        return route.fulfill({ response })
      }
    }
    sent.push(route.request().postData()!)
    if (sent.length > 2) return route.continue()
    await route.abort()
  })
  await submit.click()
  await expect(retry(page)).toBeVisible()
  expect(sent).toEqual([sent[0], sent[0]])
  return async (action = retry(page)) => {
    const response = page.waitForResponse('**/api/batch')
    await action.click()
    expect((await response).ok()).toBeTruthy()
    expect(sent).toEqual([sent[0], sent[0], sent[0]])
    await expect(retry(page)).toHaveCount(0)
  }
}

async function newTask(page: Page) {
  await button(page, 'New task').click()
  const editor = dialog(page, 'New item')
  await editor.getByLabel('Title', { exact: true }).fill('Send invoice')
  return editor
}

test('Retry finishes the new task once', async ({ page, planner }) => {
  const editor = await newTask(page)
  const confirm = await loseSave(page, button(editor, 'Add'))
  await confirm()
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([{ title: 'Send invoice' }])
})

for (const action of ['Retry', 'Resubmit']) {
  test(action + ' finishes creating the list and opens it', async ({ page, planner }) => {
    await button(page, 'New list').click()
    const editor = dialog(page, 'New list')
    await editor.getByLabel('List name').fill('Clients')
    const save = button(editor, 'Create list')
    const confirm = await loseSave(page, save)
    await confirm(action === 'Retry' ? retry(page) : save)
    await expect(editor).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Clients', exact: true })).toBeVisible()
    expect((await planner.state()).lists.map((l) => l.name)).toEqual(['Inbox', 'Clients'])
  })

  test(action + ' finishes saving the view and selects it', async ({ page, planner }) => {
    await button(page, 'Save a view').click()
    const editor = dialog(page, 'Save a view')
    await editor.getByLabel('View name').fill('Work')
    const save = button(editor, 'Save view')
    const confirm = await loseSave(page, save)
    await confirm(action === 'Retry' ? retry(page) : save)
    await expect(editor).toHaveCount(0)
    await expect(page.locator('.activeView')).toHaveText('Work')
    expect((await planner.state()).views).toMatchObject([{ name: 'Work' }])
  })

  test(action + ' finishes planning multiple tasks with one Day entry each', async ({ page, planner }) => {
    const list_id = (await planner.state()).lists[0].id
    for (const title of ['Send invoice', 'Check payment'])
      await planner.op('create_task', { list_id, title, due: '2024-01-01' })
    await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
    const editor = await planMultipleTasks(page, 'Overdue (2)')
    const today = new Date().toISOString().slice(0, 10)
    const save = button(editor, 'Bring 2 to Today')
    const confirm = await loseSave(page, save)
    if (action === 'Resubmit') {
      const first = editor.getByRole('checkbox', { name: 'Send invoice' })
      await first.uncheck()
      await first.check()
    }
    await confirm(action === 'Retry' ? retry(page) : save)
    await expect(editor).toHaveCount(0)
    const entry = { day: today, start: null }
    expect((await planner.state()).items).toMatchObject([{ plans: [entry] }, { plans: [entry] }])
  })
}

test('a remote change cannot bring Retry back for a discarded new task', async ({ page, planner }) => {
  const editor = await newTask(page)
  await loseSave(page, button(editor, 'Add'), false)
  await page.keyboard.press('Escape')
  await button(dialog(page, 'Discard changes?'), 'Discard changes').click()
  await expect(editor).toHaveCount(0)
  await expect(retry(page)).toHaveCount(0)
  const pulled = page.waitForResponse(
    async (response) =>
      response.url().includes('/api/sync/pull') &&
      (await response.json()).tags.some((t: { name: string }) => t.name === 'external'),
  )
  await planner.op('create_tag', { name: 'external' })
  await pulled
  // Let the new snapshot render, including any error notice left by the editor.
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  )
  await expect(retry(page)).toHaveCount(0)
  expect((await planner.state()).items).toEqual([])
})

test('Retry confirms the original task without closing or rewriting an edited draft', async ({
  page,
  planner,
}) => {
  const editor = await newTask(page)
  const confirm = await loseSave(page, button(editor, 'Add'))
  const title = editor.getByLabel('Title', { exact: true })
  await title.fill('Follow up tomorrow')
  await confirm()
  await expect(editor.locator('form')).toHaveAttribute('aria-busy', 'false')
  await expect(title).toBeEditable()
  await expect(title).toHaveValue('Follow up tomorrow')
  expect((await planner.state()).items).toMatchObject([{ title: 'Send invoice' }])
  await button(editor, 'Add').click()
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items.map((i) => i.title).sort()).toEqual(['Follow up tomorrow', 'Send invoice'])
})

for (const revert of [false, true])
  test(`Add repeats the same request after lost replies with a ${revert ? 'reverted' : 'steady'} title`, async ({
    page,
    planner,
  }) => {
    const editor = await newTask(page)
    const add = button(editor, 'Add')
    const confirm = await loseSave(page, add)
    if (revert) {
      const title = editor.getByLabel('Title', { exact: true })
      await title.fill('Different')
      await title.fill('Send invoice')
    }
    await confirm(add)
    await expect(editor).toHaveCount(0)
    expect((await planner.state()).items).toMatchObject([{ title: 'Send invoice' }])
  })

test('reselecting a tag after a lost Add reply reuses the same request', async ({ page, planner }) => {
  const home = await planner.op('create_tag', { name: 'Home' })
  const work = await planner.op('create_tag', { name: 'Work' })
  const editor = await newTask(page)
  await button(editor, 'More options').click()
  await button(editor, 'Add tag').click()
  const first = button(editor, '#Home')
  await first.click()
  await button(editor, '#Work').click()
  const add = button(editor, 'Add')
  const confirm = await loseSave(page, add)
  await first.click()
  await first.click()
  await confirm(add)
  await expect(editor).toHaveCount(0)
  const state = await planner.state()
  expect(state.items).toHaveLength(1)
  expect(state.items[0].tags.sort()).toEqual([home.id, work.id].sort())
})

test('repeating Keep deadline and continue replays the confirmed Day addition once', async ({ page, planner }) => {
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  const editor = await newTask(page)
  const today = new Date().toISOString().slice(0, 10)
  const due = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  await editor.getByLabel('Due date').fill(due)
  await button(editor, 'Add').click()
  const keep = button(dialog(page, 'Work falls after the deadline'), 'Keep deadline and continue')
  const confirm = await loseSave(page, keep)
  await confirm(keep)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([
    { title: 'Send invoice', due, plans: [{ day: today, start: null }] },
  ])
})

test('changing Add to top after a failed Add sends a new request and puts the task first', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Review payments' })
  await expect(page.locator('.entries .listTitle')).toHaveText(['Review payments'])
  const editor = await newTask(page)
  const add = button(editor, 'Add')
  const first = page.waitForRequest('**/api/batch')
  await loseSave(page, add, false)
  const original = (await first).postDataJSON()
  expect(original.steps).toMatchObject([{ name: 'create_task', arguments: { at_top: false } }])
  await editor.getByRole('checkbox', { name: 'Add to top' }).check()
  const next = page.waitForRequest('**/api/batch')
  await add.click()
  await expect(editor).toHaveCount(0)
  const revised = (await next).postDataJSON()
  expect(revised.operation_id).not.toBe(original.operation_id)
  expect(revised.steps).toMatchObject([{ name: 'create_task', arguments: { at_top: true } }])
  await expect(page.locator('.entries .listTitle')).toHaveText(['Send invoice', 'Review payments'])
  expect((await planner.state()).items.map((i) => i.title)).toEqual(['Send invoice', 'Review payments'])
})

for (const synced of [true, false])
  test(`Add after lost replies saves the revised task separately ${synced ? 'after' : 'before'} sync`, async ({
    page,
    planner,
  }) => {
    if (!synced) {
      // Hold the event stream open without a disconnect triggering a refresh.
      await page.route('**/api/sync/events*', () => {})
      await page.reload()
    }
    const editor = await newTask(page)
    const add = button(editor, 'Add')
    await loseSave(page, add)
    const rows = page.locator('.entries .listTitle')
    if (synced) await expect(rows).toHaveText(['Send invoice'])
    else await expect(rows).toHaveCount(0)
    const [original] = (await planner.state()).items
    await editor.getByLabel('Title', { exact: true }).fill('Follow up tomorrow')
    await add.click()
    await expect(editor).toHaveCount(0)
    await expect(retry(page)).toHaveCount(0)
    const { items } = await planner.state()
    expect(items).toMatchObject([{ id: original.id, title: 'Send invoice' }, { title: 'Follow up tomorrow' }])
    expect(items[1].id).not.toBe(original.id)
  })

async function editTask(page: Page, planner: Planner) {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Original' })
  await page.locator('.entries .listTitle').click()
  const editor = dialog(page, 'Unscheduled task')
  const title = editor.getByLabel('Title', { exact: true })
  await title.fill('First edit')
  return { editor, title, save: button(editor, 'Save') }
}

for (const external of [false, true])
  test(`Save after Retry ${external ? 'protects a newer external edit' : 'uses the confirmed task revision'}`, async ({
    page,
    planner,
  }) => {
    const { editor, title, save } = await editTask(page, planner)
    const confirm = await loseSave(page, save)
    const [first] = (await planner.state()).items
    expect(first.title).toBe('First edit')
    await title.fill('Second edit')
    if (external) {
      await planner.op('update_task', { id: first.id, expected_revision: first.revision, title: 'Remote edit' })
      await expect(page.locator('.entries .listTitle')).toHaveText(['Remote edit'])
    }
    await confirm()
    await expect(title).toHaveValue('Second edit')
    if (external) {
      await save.click()
      await expect(page.getByText(/changed elsewhere/)).toBeVisible()
      await expect(title).toHaveValue('Second edit')
    } else {
      const request = page.waitForRequest('**/api/batch')
      await save.click()
      await expect(editor).toHaveCount(0)
      expect((await request).postDataJSON().steps).toMatchObject([
        {
          name: 'update_task',
          arguments: { id: first.id, expected_revision: first.revision, title: 'Second edit' },
        },
      ])
    }
    expect((await planner.state()).items).toMatchObject([
      { id: first.id, title: external ? 'Remote edit' : 'Second edit' },
    ])
  })

test('Retry from Discard changes finishes the unchanged Add', async ({ page, planner }) => {
  const editor = await newTask(page)
  const confirm = await loseSave(page, button(editor, 'Add'))
  await page.keyboard.press('Escape')
  await expect(button(dialog(page, 'Discard changes?'), 'Retry')).toBeVisible()
  await confirm()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([{ title: 'Send invoice' }])
})

test('saving the original title withdraws Retry for a failed edit', async ({ page, planner }) => {
  const { editor, title, save } = await editTask(page, planner)
  await loseSave(page, save, false)
  await title.fill('Original')
  await save.click()
  await expect(editor).toHaveCount(0)
  await expect(retry(page)).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([{ title: 'Original' }])
})

test('Retry keeps a newer date picker and another Add gives its plans and steps fresh IDs', async ({
  page,
  planner,
}) => {
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  const editor = await newTask(page)
  await button(editor, 'More options').click()
  await editor.getByLabel('New step').fill('Check totals')
  const confirm = await loseSave(page, button(editor, 'Add'))
  await button(editor, 'Another day').click()
  const picker = dialog(page, 'Add to another Day list')
  const date = picker.getByLabel('Another date')
  const later = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)
  await date.fill(later)
  await expect(picker.locator('.plannerFault .retry')).toBeVisible()
  await confirm()
  await expect(date).toHaveValue(later)
  await button(picker, 'Add day').click()
  await editor.getByLabel('Title', { exact: true }).fill('Check payment')
  await button(editor, 'Add').click()
  await expect(editor).toHaveCount(0)
  const { items } = await planner.state()
  expect(items).toHaveLength(2)
  const first = items.find((i) => i.title === 'Send invoice')!
  const second = items.find((i) => i.title === 'Check payment')!
  expect(first.plans).toHaveLength(1)
  expect(second.plans).toHaveLength(2)
  expect(second.plans.map((p) => p.day)).toContain(later)
  expect(second.plans.map((p) => p.id)).not.toContain(first.plans[0].id)
  expect(second.checklist[0].title).toBe('Check totals')
  expect(first.checklist[0].id).not.toBe(second.checklist[0].id)
})

for (const [from, to] of [
  ['New', 'Second'],
  ['First', 'New'],
  ['First', 'Second'],
]) {
  test(`Day Retry keeps distinct placements when switching from ${from} to ${to}`, async ({ page, planner }) => {
    const list_id = (await planner.state()).lists[0].id
    for (const title of ['First', 'Second']) await planner.op('create_task', { title, list_id })
    await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
    await newTask(page)
    const editor = page.getByRole('dialog')
    const choose = async (title: string) => {
      if (title === 'New') return button(editor, 'Task').click()
      await button(editor, 'Existing task').click()
      await pickOption(editor, 'Existing task', title + ' · Inbox')
    }
    await choose(from)
    const confirm = await loseSave(page, button(editor, 'Add'), false)
    await choose(to)
    await confirm()
    await expect(page.getByText('Earlier changes saved. New edits are still open.')).toBeVisible()
    await button(editor, 'Add').click()
    await expect(editor).toHaveCount(0)
    const { items } = await planner.state()
    const scheduled = items.filter((i) => i.plans.length)
    expect(scheduled.map((i) => i.title).sort()).toEqual(
      [from, to].map((t) => (t === 'New' ? 'Send invoice' : t)).sort(),
    )
    const plans = scheduled.flatMap((i) => i.plans)
    expect(plans).toHaveLength(2)
    expect(plans[0].id).not.toBe(plans[1].id)
  })
}

for (const removeEarlier of [true, false])
  test(`Retry keeps the just-confirmed occurrence when ${removeEarlier ? 'deleting earlier history' : 'completing the next date'}`, async ({
    page,
    planner,
  }) => {
    const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
    const list_id = (await planner.state()).lists[0].id
    const { id, revision } = await planner.op('create_task', {
      list_id,
      title: 'Daily',
      due: day(-1),
      due_repeat: { every: 'daily' },
    })
    if (removeEarlier)
      await planner.op('complete_task', { id, expected_revision: revision, completed_on: day(-1) })
    await page.locator('.entries .listTitle').click()
    const editor = dialog(page, 'Unscheduled task')
    const complete = editor.getByRole('button', { name: /^Complete · Due/ })
    const confirm = await loseSave(page, complete)
    await expect(button(editor, 'Save')).toBeDisabled()
    const { completions } = (await planner.state()).items[0]
    expect(completions).toHaveLength(removeEarlier ? 2 : 1)
    const confirmed = completions.at(-1)!
    if (removeEarlier) {
      await editor.locator('.completionHistory summary').click()
      await editor.getByRole('button', { name: /^Remove from history/ }).click()
    } else await editor.getByLabel('Title', { exact: true }).fill('Revised')
    await confirm()
    await expect(editor.getByLabel('Due date')).toHaveValue(day(removeEarlier ? 1 : 0))
    await (removeEarlier ? button(editor, 'Save') : complete).click()
    await expect(editor).toHaveCount(0)
    const [saved] = (await planner.state()).items
    expect(saved.due).toBe(day(1))
    expect(saved.completions[0]).toEqual(confirmed)
    if (removeEarlier) expect(saved.completions).toHaveLength(1)
    else {
      expect(saved.title).toBe('Revised')
      expect(saved.completions).toHaveLength(2)
      expect(saved.completions[1]).toMatchObject({ due: day(0), next_due: day(1) })
      expect(saved.completions[1].id).not.toBe(confirmed.id)
    }
  })

test('Save on an existing task repeats its own edit even after the change stream delivers it', async ({
  page,
  planner,
}) => {
  const { editor, save } = await editTask(page, planner)
  const confirm = await loseSave(page, save)
  await expect(page.locator('.entries .listTitle')).toHaveText('First edit')
  await expect(button(editor, 'Complete task')).toBeDisabled()
  await confirm(save)
  await expect(editor).toHaveCount(0)
})

test('saving a reverted title checks the unconfirmed edit before reporting success', async ({ page, planner }) => {
  const { editor, save, title } = await editTask(page, planner)
  let hold = true
  await page.route('**/api/sync/pull*', (route) => (hold ? route.abort() : route.continue()))
  const confirm = await loseSave(page, save)
  await title.fill('Original')
  hold = false
  await save.click()
  await expect(editor).toContainText('Check the earlier save')
  await confirm()
  await expect(title).toHaveValue('Original')
  await save.click()
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items[0].title).toBe('Original')
})

test('midnight keeps the open Add and the same request behind a gateway timeout', async ({ page, planner }) => {
  await page.clock.install({ time: new Date('2030-01-01T23:58:30Z') })
  await page.reload()
  const editor = await newTask(page)
  const sent: string[] = []
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postData()!)
    if (sent.length > 2) return route.continue()
    await route.fetch()
    await route.fulfill({ status: 504, body: 'Gateway Timeout' })
  })
  await button(editor, 'Add').click()
  await expect(retry(page)).toBeVisible()
  await page.clock.runFor(120000)
  await button(editor, 'Add').click()
  await expect(editor).toHaveCount(0)
  expect(sent).toEqual([sent[0], sent[0], sent[0]])
  expect((await planner.state()).items).toHaveLength(1)
})

test('leaving during Complete keeps a late failure visible without an orphaned Retry', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Complete me' })
  await page.locator('.entries .listTitle').click()
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/batch', async (route) => {
    await held
    await route.abort()
  })
  try {
    await button(page.getByRole('dialog'), 'Complete task').click()
    await page.keyboard.press('Escape')
    await button(dialog(page, 'Leave while saving?'), 'Leave editor').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.locator('.plannerFault')).toContainText('Could not confirm the save')
  await expect(retry(page)).toHaveCount(0)
  expect((await planner.state()).items[0].done).toBe(false)
})

test('an earlier receipt cannot replace Undo for a newer deletion', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { title: 'Keep me', list_id })
  const quick = page.getByRole('textbox', { name: 'New task', exact: true })
  await quick.fill('Add once')
  await loseSave(page, button(page.getByRole('main'), 'Add'))
  await button(page, 'Actions for Keep me').click()
  await page.getByRole('menuitem', { name: 'Delete task' }).click()
  await button(dialog(page, 'Delete task?'), 'Delete task').click()
  await expect(page.locator('.entries .listTitle')).toHaveText(['Add once'])
  await quick.press('Enter')
  await expect(quick).toHaveValue('')
  await button(page, 'Undo last change').click()
  await expect(page.locator('.entries .listTitle')).toHaveText(['Keep me', 'Add once'])
})

test('a reused list or tag name cannot silently replace the chosen destination', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const list = await planner.op('create_list', { name: 'Work' })
  const tag = await planner.op('create_tag', { name: 'Straße' })
  await planner.op('create_task', { title: 'Review', list_id })
  await page.locator('.entries .listTitle').click()
  const editor = dialog(page, 'Unscheduled task')
  await pickOption(editor, 'List', 'Work')
  await button(editor, 'More options').click()
  await button(editor, 'Add tag').click()
  const search = editor.getByRole('searchbox', { name: 'Find or create a tag' })
  await search.fill('STRASSE')
  await search.press('Enter')
  await expect(button(editor, '#Straße')).toHaveAttribute('aria-pressed', 'true')
  await planner.op('rename_list', { id: list.id, expected_revision: list.revision, name: 'Desk' })
  await planner.op('rename_tag', { id: tag.id, expected_revision: tag.revision, name: 'Road' })
  await planner.op('create_list', { name: 'Work' })
  await planner.op('create_tag', { name: 'Straße' })
  await expect(pickerButton(editor, 'List')).toHaveText('Choose a list')
  await expect(editor).toContainText('A selected tag changed')
  await expect(button(editor, 'Save')).toBeDisabled()
  const destination = await openPicker(editor, 'List')
  await expect(destination.getByRole('option')).toHaveText(['Inbox', 'Desk', 'Work'])
  await destination.getByRole('option', { name: 'Desk', exact: true }).click()
  await button(editor, '#Straße').click()
  await button(editor, '#Road').click()
  await button(editor, 'Save').click()
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items[0]).toMatchObject({ list: list.id, tags: [tag.id] })
})

test('Move task Retry preserves a later choice and advances its revision', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const work = await planner.op('create_list', { name: 'Work' })
  const home = await planner.op('create_list', { name: 'Home' })
  await planner.op('create_task', { title: 'Move me', list_id })
  await button(page, 'Actions for Move me').click()
  await page.getByRole('menuitem', { name: 'Move to list' }).click()
  const move = dialog(page, 'Move task')
  await pickOption(move, 'Move to list', 'Work')
  const confirm = await loseSave(page, button(move, 'Move'), false)
  await pickOption(move, 'Move to list', 'Home')
  await confirm()
  await expect(pickerButton(move, 'Move to list')).toHaveText('Home')
  expect((await planner.state()).items[0].list).toBe(work.id)
  await button(move, 'Move').click()
  await expect(move).toHaveCount(0)
  expect((await planner.state()).items[0].list).toBe(home.id)
})

for (const action of ['Move up', 'Delete list', 'Delete view'])
  test(`${action} finishes its dialog through Retry`, async ({ page, planner }) => {
    const view = action === 'Delete view'
    if (view) await planner.op('create_view', { name: 'Work', all_lists: true })
    else {
      await planner.op('create_list', { name: 'Work' })
      await button(page, 'Work').click()
    }
    await button(page, view ? 'Edit Work view' : 'Edit list').click()
    const editor = dialog(page, view ? 'Edit view' : 'Edit list')
    let submit = button(editor, action)
    if (action !== 'Move up') {
      await submit.click()
      submit = button(dialog(page, action + '?'), action)
    }
    const confirm = await loseSave(page, submit, false)
    await confirm()
    await expect(editor).toHaveCount(0)
    const state = await planner.state()
    if (view) expect(state.views).toEqual([])
    else expect(state.lists.map((l) => l.name)).toEqual(action === 'Move up' ? ['Work', 'Inbox'] : ['Inbox'])
  })

test('a five-digit year cannot replace a valid placement or repeat date', async ({ page, planner }) => {
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  const editor = await newTask(page)
  await button(editor, 'More options').click()
  const date = editor.getByLabel('Move to date')
  const today = await date.inputValue()
  await date.fill('10000-01-01')
  await expect(date).toHaveValue(today)
  await button(editor, 'Another day').click()
  const picker = dialog(page, 'Add to another Day list')
  await picker.getByLabel('Another date').fill('10000-01-01')
  await expect(button(picker, 'Add day')).toBeDisabled()
  await button(picker, 'Cancel').click()
  await editor.getByLabel('Placement').selectOption('slot')
  await editor.getByLabel('Repeat', { exact: true }).selectOption('weekly')
  const end = editor.getByLabel('Repeat until')
  await end.fill('10000-01-01')
  await expect(end).toHaveValue('')
  await button(editor, 'Add').click()
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items[0].plans).toMatchObject([{ day: today, until: null, repeat: 'weekly' }])
})

for (const repeating of [false, true])
  test(
    'Save after failed appointment removal edits notes instead of deleting ' +
      (repeating ? 'an occurrence' : 'the event'),
    async ({ page, planner }) => {
      const list_id = (await planner.state()).lists[0].id
      const day = new Date().toISOString().slice(0, 10)
      await planner.op('create_event', {
        list_id,
        title: 'Dentist',
        day,
        start: '09:00',
        ...(repeating && { repeat: 'weekly' }),
      })
      await button(page.getByRole('navigation', { name: 'Main' }), 'Calendar').click()
      await button(page.getByRole('group', { name: 'Calendar range' }), 'Day').click()
      await page.locator('.blockItem').click()
      const editor = dialog(page, 'Appointment')
      await button(editor, 'More options').click()
      await editor.getByLabel('Notes', { exact: true }).fill('Keep this')
      await button(editor, 'Delete appointment').click()
      const prompt = dialog(page, repeating ? 'Remove repeating time' : 'Delete appointment?')
      await loseSave(page, button(prompt, repeating ? 'This occurrence' : 'Delete appointment'), false)
      if (!repeating) await button(prompt, 'Cancel').click()

      const sent = page.waitForRequest('**/api/batch')
      await button(editor, 'Save').click()
      expect((await sent).postDataJSON().steps).toMatchObject([{ name: 'update_event' }])
      await expect(editor).toHaveCount(0)
      expect((await planner.state()).items).toMatchObject([{ notes: 'Keep this', plans: [{ day, skip: [] }] }])
    },
  )

async function reminderEditor(page: Page, planner: Planner) {
  const list_id = (await planner.state()).lists[0].id
  const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  await planner.op('create_task', { list_id, title: 'Call', session: { day, start: '09:00', minutes: 30 } })
  const [plan] = (await planner.state()).items[0].plans
  await planner.op('set_reminder', {
    id: plan.id,
    expected_revision: plan.revision,
    source: 'plan',
    minutes_before: [0],
  })
  const {
    alarms: [alert],
  } = await (await page.request.get(planner.origin + '/api/alarms')).json()
  const query = new URLSearchParams({ alert: alert.id, at: String(alert.at), view: 'reschedule' })
  await page.goto(planner.origin + '/?' + query)
  await button(dialog(page, 'Reschedule'), 'Edit').click()
  const editor = dialog(page, 'Work session')
  return {
    editor,
    title: editor.getByLabel('Title', { exact: true }),
    starts: editor.getByLabel('Starts'),
    save: button(editor, 'Save'),
    alert,
  }
}

test('reminder editor releases the original alert after Retry confirms a time change', async ({
  page,
  planner,
}) => {
  const { editor, starts, save, title } = await reminderEditor(page, planner)
  await starts.fill('10:30')
  const confirm = await loseSave(page, save, false)
  await title.fill('Later title')
  await confirm()
  await expect(editor.locator('form')).toHaveAttribute('aria-busy', 'false')
  await starts.fill('11:45')
  const sent = page.waitForRequest('**/api/batch')
  await save.click()
  expect((await sent).postDataJSON().alert).toBeUndefined()
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([{ title: 'Later title', plans: [{ start: 705 }] }])
})

for (const moving of [false, true])
  test(
    'reminder editor with a dismissed alert ' + (moving ? 'protects the schedule' : 'can still edit the title'),
    async ({ page, planner }) => {
      const { editor, starts, save, title, alert } = await reminderEditor(page, planner)
      await planner.op('dismiss_reminder', {
        id: alert.id,
        expected_revision: (await planner.state()).items[0].revision,
      })
      await title.fill('New title')
      if (moving) await starts.fill('11:45')
      const sent = page.waitForRequest('**/api/batch')
      await save.click()
      expect((await sent).postDataJSON().alert).toEqual(moving ? { id: alert.id, at: alert.at } : undefined)
      if (moving) await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
      else await expect(editor).toHaveCount(0)
      expect((await planner.state()).items).toMatchObject([
        { title: moving ? 'Call' : 'New title', plans: [{ start: 540 }] },
      ])
    },
  )

test('reminder editor keeps the time guard after Retry of a title alone', async ({ page, planner }) => {
  const { editor, starts, save, title, alert } = await reminderEditor(page, planner)
  await title.fill('Updated title')
  const confirm = await loseSave(page, save, false)
  await starts.fill('11:45')
  await confirm()
  await expect(editor.locator('form')).toHaveAttribute('aria-busy', 'false')
  await planner.op('dismiss_reminder', {
    id: alert.id,
    expected_revision: (await planner.state()).items[0].revision,
  })
  await save.click()
  await expect(page.locator('.plannerFault')).toContainText('This reminder changed')
  expect((await planner.state()).items).toMatchObject([{ title: 'Updated title', plans: [{ start: 540 }] }])
})

for (const type of ['list', 'tag'])
  test(
    'deadline confirmation cannot bind a newly selected ' + type + ' to a reused name',
    async ({ page, planner }) => {
      const list_id = (await planner.state()).lists[0].id
      const target = await planner.op('create_' + type, { name: 'Work' })
      await planner.op('create_task', { title: 'Review', list_id, due: '2024-01-01' })
      await page.locator('.entries .listTitle').click()
      const editor = dialog(page, 'Unscheduled task')
      await button(editor, 'More options').click()
      if (type === 'list') await pickOption(editor, 'List', 'Work')
      else {
        await button(editor, 'Add tag').click()
        await button(editor, '#Work').click()
      }
      await button(editor, 'Day list').click()
      const save = button(dialog(page, 'Day list task'), 'Save')
      await save.click()
      const keep = button(dialog(page, 'Work falls after the deadline'), 'Keep deadline and continue')
      await expect(keep).toBeVisible()
      await planner.op('rename_' + type, { id: target.id, expected_revision: target.revision, name: 'Desk' })
      await planner.op('create_' + type, { name: 'Work' })
      // A later list acts as a barrier for both preceding updates, including tag changes.
      await planner.op('create_list', { name: 'Later' })
      const draft = dialog(page, 'Day list task')
      await expect(page.locator('aside').getByText('Later', { exact: true })).toBeVisible()
      await keep.click()
      await expect(keep).toHaveCount(0)
      await expect(save).toBeDisabled()
      expect((await planner.state()).items[0]).toMatchObject({ list: list_id, tags: [], plans: [] })
      if (type === 'list') await pickOption(draft, 'List', 'Desk')
      else {
        await button(draft, '#Work').click()
        await button(draft, '#Desk').click()
      }
      await save.click()
      await keep.click()
      await expect(draft).toHaveCount(0)
      expect((await planner.state()).items[0]).toMatchObject(
        type === 'list' ? { list: target.id } : { tags: [target.id] },
      )
    },
  )

test('deadline confirmation retries the exact Add after its list name is reused', async ({ page, planner }) => {
  const work = await planner.op('create_list', { name: 'Work' })
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  const editor = await newTask(page)
  await pickOption(editor, 'List', 'Work')
  await editor.getByLabel('Due date').fill('2024-01-01')
  await button(editor, 'Add').click()
  const keep = button(dialog(page, 'Work falls after the deadline'), 'Keep deadline and continue')
  const confirm = await loseSave(page, keep)
  await planner.op('rename_list', { id: work.id, expected_revision: work.revision, name: 'Desk' })
  await planner.op('create_list', { name: 'Work' })
  await expect(pickerButton(editor, 'List')).toHaveText('Choose a list')
  await expect(page.locator('aside [aria-label="My lists"] .sideItem')).toContainText(['Desk', 'Work'])
  await confirm(keep)
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([{ title: 'Send invoice', list: work.id }])
})

test('a repeating time choice returns to the draft if a destination changed', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const work = await planner.op('create_list', { name: 'Work' })
  const { id: task_id } = await planner.op('create_task', { title: 'Review', list_id })
  const day = new Date().toISOString().slice(0, 10)
  await planner.op('schedule_session', { task_id, day, start: '09:00', repeat: 'weekly' })
  await button(page.getByRole('navigation', { name: 'Main' }), 'Calendar').click()
  await button(page.getByRole('group', { name: 'Calendar range' }), 'Day').click()
  await page.locator('.blockItem').click()
  const editor = dialog(page, 'Work session')
  await pickOption(editor, 'List', 'Work')
  await editor.getByLabel('Starts').fill('09:30')
  const save = button(editor, 'Save')
  await save.click()
  const scope = dialog(page, 'Change repeating time')
  await expect(scope).toBeVisible()
  await planner.op('rename_list', { id: work.id, expected_revision: work.revision, name: 'Desk' })
  await expect(pickerButton(editor, 'List')).toHaveText('Choose a list')
  await expect(page.locator('aside').getByText('Desk', { exact: true })).toBeVisible()
  await button(scope, 'Entire series').click()
  await expect(save).toBeDisabled()
  await expect(editor.getByLabel('Starts')).toHaveValue('09:30')
  expect((await planner.state()).items).toMatchObject([{ list: list_id, plans: [{ start: 540 }] }])
})

test('confirming the same removal after a lost reply reuses the deleted appointment receipt', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const day = new Date().toISOString().slice(0, 10)
  await planner.op('create_event', { list_id, title: 'Dentist', day, start: '09:00' })
  await button(page.getByRole('navigation', { name: 'Main' }), 'Calendar').click()
  await button(page.getByRole('group', { name: 'Calendar range' }), 'Day').click()
  await page.locator('.blockItem').click()
  const editor = dialog(page, 'Appointment')
  await button(editor, 'More options').click()
  await button(editor, 'Delete appointment').click()
  const prompt = dialog(page, 'Delete appointment?')
  const remove = button(prompt, 'Delete appointment')
  const confirm = await loseSave(page, remove)
  await expect(page.locator('.blockItem')).toHaveCount(0)
  await confirm(remove)
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items).toHaveLength(0)
})

test('Retry confirms one menu move and closes its menu after lost replies', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const names = ['Breakfast', 'Dishes', 'Laundry']
  for (const title of names) await planner.op('create_task', { list_id, title })
  await (await sidebarButton(page, 'Inbox')).click()
  await button(page, 'Actions for Dishes').click()
  const confirm = await loseSave(page, page.getByRole('menuitem', { name: 'Move to top', exact: true }))
  await confirm()
  await expect(dialog(page, 'Dishes')).toHaveCount(0)
  await expect(page.locator('.toast')).toHaveText('Moved to top')
  const rows = page.locator('.entries .listTitle')
  await expect(rows).toHaveText(['Dishes', 'Breakfast', 'Laundry'])
  await button(page, 'Undo last change').click()
  await expect(rows).toHaveText(names)
})

test('choosing the existing task again preserves edited placement and retry identity', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Study', estimate_minutes: 60 })
  await button(page.getByRole('navigation', { name: 'Main' }), 'Calendar').click()
  await button(page.getByRole('group', { name: 'Calendar range' }), 'Day').click()
  await page.locator('.emptySlot[data-minute="1410"]').click()
  const editor = dialog(page, 'Plan an existing task')
  await button(page, 'Existing task').click()
  await pickOption(editor, 'Existing task', 'Study · Inbox')
  const duration = editor.getByLabel('Duration', { exact: true })
  await duration.selectOption('15')
  const add = button(editor, 'Add')
  const confirm = await loseSave(page, add)
  const picker = await openPicker(editor, 'Existing task')
  await expect(picker.getByRole('alert')).toBeVisible()
  await picker.getByRole('option', { selected: true }).click()
  await expect(duration).toHaveValue('15')
  await confirm(add)
  await expect(editor).toHaveCount(0)
  expect((await planner.state()).items[0].plans).toMatchObject([{ minutes: 15 }])
})
