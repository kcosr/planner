import type { Locator, Page } from '@playwright/test'
import { expect, test, type Planner } from './fixture'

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

test('Retry finishes creating the list and opens it', async ({ page, planner }) => {
  await button(page, 'New list').click()
  const editor = dialog(page, 'New list')
  await editor.getByLabel('List name').fill('Clients')
  const confirm = await loseSave(page, button(editor, 'Create list'))
  await confirm()
  await expect(editor).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Clients', exact: true })).toBeVisible()
  expect((await planner.state()).lists.map((l) => l.name)).toEqual(['Inbox', 'Clients'])
})

test('Retry finishes saving the view and selects it', async ({ page, planner }) => {
  await button(page, 'Save a view').click()
  const editor = dialog(page, 'Save a view')
  await editor.getByLabel('View name').fill('Work')
  const confirm = await loseSave(page, button(editor, 'Save view'))
  await confirm()
  await expect(editor).toHaveCount(0)
  await expect(page.locator('.activeView')).toHaveText('Work')
  expect((await planner.state()).views).toMatchObject([{ name: 'Work' }])
})

test('Retry finishes planning multiple tasks with one Day entry each', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  for (const title of ['Send invoice', 'Check payment'])
    await planner.op('create_task', { list_id, title, due: '2024-01-01' })
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
  await button(page, '2 overdue').click()
  await button(dialog(page, 'Needs attention'), 'Plan multiple tasks').click()
  const editor = dialog(page, 'Plan multiple tasks')
  const today = new Date().toISOString().slice(0, 10)
  const confirm = await loseSave(page, button(editor, 'Bring 2 to Today'))
  await confirm()
  await expect(editor).toHaveCount(0)
  const entry = { day: today, start: null }
  expect((await planner.state()).items).toMatchObject([{ plans: [entry] }, { plans: [entry] }])
})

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
      await page.route('**/api/sync/events', () => {})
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
    const tasks = new Map<string, string>()
    for (const title of ['First', 'Second']) {
      const { id } = await planner.op('create_task', { title, list_id })
      tasks.set(title, id)
    }
    await button(page.getByRole('navigation', { name: 'Main' }), 'Day').click()
    await newTask(page)
    const editor = page.getByRole('dialog')
    const choose = async (title: string) => {
      if (title === 'New') return button(editor, 'Task').click()
      await button(editor, 'Existing task').click()
      await editor.getByRole('combobox', { name: 'Existing task' }).selectOption(tasks.get(title)!)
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
