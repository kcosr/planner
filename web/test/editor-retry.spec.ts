import type { Locator, Page } from '@playwright/test'
import { expect, test } from './fixture'

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name, exact: true })
const retry = (page: Page) => button(page.locator('.plannerFault'), 'Retry')

// Lose the initial reply and the automatic retry. The manual Retry must
// repeat the whole request, including generated IDs and the operation ID.
async function loseSave(page: Page, submit: Locator, commit = true) {
  const sent: string[] = []
  await page.route('**/api/batch', async (route) => {
    sent.push(route.request().postData()!)
    if (sent.length > 2) return route.continue()
    if (commit) expect((await route.fetch()).ok()).toBeTruthy()
    await route.abort()
  })
  await submit.click()
  await expect(retry(page)).toBeVisible()
  expect(sent).toEqual([sent[0], sent[0]])
  return async () => {
    const response = page.waitForResponse('**/api/batch')
    await retry(page).click()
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
