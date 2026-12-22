import type { Page } from '@playwright/test'
import { iso } from '../src/calendar'
import { expect, test, type Planner } from './fixture'

const today = () => Math.floor(Date.now() / 86400000)
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const tab = (p: Page, name: string) =>
  p.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true })
const dialog = (p: Page) => p.getByRole('dialog', { name: 'Duplicate task', exact: true })
const titles = (p: Page) => p.locator('.entries .listTitle')

async function openCopy(page: Page, title: string) {
  await button(page, 'Actions for ' + title).click()
  await page.getByRole('menuitem', { name: 'Duplicate task' }).click()
  await expect(dialog(page)).toBeVisible()
}
async function review(planner: Planner) {
  const list_id = (await planner.state()).lists[0].id
  const tags = [(await planner.op('create_tag', { name: 'client' })).id]
  const { id } = await planner.op('create_task', {
    list_id,
    title: 'Monthly review',
    notes: '# Agenda\n- Numbers',
    url: 'https://example.com/review',
    tags,
  })
  const revision = async () => (await planner.state()).items.find((i) => i.id === id)!.revision
  await planner.op('set_starred', { id, expected_revision: await revision(), starred: true })
  await planner.op('set_due_date', { id, expected_revision: await revision(), due: iso(today() + 5) })
  const done = await planner.op('schedule_session', { task_id: id, day: iso(today() + 1), start: '09:00' })
  await planner.op('finish_session', { id: done.id, expected_revision: done.revision })
  await planner.op('add_to_day_list', { task_id: id, day: iso(today() - 1) })
  await planner.op('add_to_day_list', { task_id: id, day: iso(today() + 2) })
  await planner.op('schedule_session', { task_id: id, day: iso(today() + 3), start: '14:00', minutes: 45 })
  return id
}

test('a copy keeps the content, starts open and unscheduled, and Undo removes only the copy', async ({
  page,
  planner,
}, info) => {
  const id = await review(planner)
  const { revision } = (await planner.state()).items[0]
  await planner.op('complete_task', { id, expected_revision: revision })
  await page.reload()
  await button(page, 'Done').click()
  await expect(titles(page)).toHaveText(['Monthly review'])
  const before = (await planner.state()).items[0]
  await openCopy(page, 'Monthly review')
  const title = dialog(page).getByRole('textbox', { name: 'Title' })
  await expect(title).toBeFocused()
  await expect(title).toHaveValue('Monthly review')
  await expect(dialog(page)).toContainText('with the same notes, link, tags, and star. Finished work')
  await page.keyboard.type('January review')
  await page.screenshot({ path: info.outputPath('desktop.png'), animations: 'disabled' })
  await page.keyboard.press('Enter')
  await expect(page.locator('.toast')).toHaveText('Duplicated in Inbox · Unscheduled')
  await expect(titles(page)).toHaveText(['January review'])
  const { items } = await planner.state()
  expect(items.find((i) => i.id === id)).toEqual(before)
  const copy = items.find((i) => i.id !== id)!
  expect(copy).toMatchObject({
    title: 'January review',
    notes: before.notes,
    url: before.url,
    tags: before.tags,
    focus: true,
    done: false,
    due: null,
    plans: [],
  })
  await button(page, 'Undo last change').click()
  await expect(titles(page)).toHaveCount(0)
  expect((await planner.state()).items.map((i) => i.id)).toEqual([id])
})

test('schedule details list exactly what is copied and get new identifiers', async ({ page, planner }, info) => {
  const id = await review(planner)
  const { items: original, lists } = await planner.state()
  const late = await planner.op('create_task', { list_id: lists[0].id, title: 'Late work' })
  await planner.op('schedule_session', { task_id: late.id, day: iso(today()), start: '08:00', repeat: 'weekly' })
  const { revision } = (await planner.state()).items.find((i) => i.id === late.id)!
  await planner.op('set_due_date', { id: late.id, expected_revision: revision, due: iso(today()) })
  await page.reload()
  await tab(page, 'Day').click()
  await button(page, 'Next day').click()
  await button(page, 'Next day').click()
  await openCopy(page, 'Monthly review')
  await dialog(page).getByRole('checkbox', { name: 'Include schedule details' }).check()
  // The finished session and yesterday's entry stay with the original.
  await expect(dialog(page).getByRole('listitem')).toHaveText([/^Due /, /Day list$/, /2:00 – 2:45 PM|2 – 2:45 PM/])
  await page.screenshot({ path: info.outputPath('desktop-schedule.png'), animations: 'disabled' })
  await button(page, 'Duplicate').click()
  await expect(page.locator('.toast')).toHaveText('Duplicated in Inbox')
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Monthly review', 'Monthly review'])
  const { items } = await planner.state()
  const source = original.find((i) => i.id === id)!
  const copy = items.find((i) => i.title === source.title && i.id !== id)!
  expect(copy.due).toBe(source.due)
  expect(copy.plans.map((p) => [p.day, p.start, p.minutes, p.finished]).sort()).toEqual([
    [iso(today() + 2), null, 60, false],
    [iso(today() + 3), 840, 45, false],
  ])
  const ids = new Set(source.plans.map((p) => p.id))
  expect(copy.plans.some((p) => ids.has(p.id))).toBe(false)
  expect(items.find((i) => i.id === id)).toEqual(source)

  // Work past the deadline is listed here, so saving doesn't ask a second time.
  await tab(page, 'Lists').click()
  await openCopy(page, 'Late work')
  await dialog(page).getByRole('checkbox', { name: 'Include schedule details' }).check()
  await expect(dialog(page)).toContainText('After the deadline')
  await button(page, 'Duplicate').click()
  await expect(page.locator('.toast')).toHaveText('Duplicated in Inbox')
  await expect(titles(page).filter({ hasText: 'Late work' })).toHaveCount(2)
})

test('a late copy whose replies were lost is saved once when Duplicate is pressed again', async ({
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const task = await planner.op('create_task', { list_id, title: 'File taxes' })
  await planner.op('schedule_session', { task_id: task.id, day: iso(today() + 4), start: '09:00' })
  const { revision } = (await planner.state()).items[0]
  await planner.op('set_due_date', { id: task.id, expected_revision: revision, due: iso(today() + 2) })
  await openCopy(page, 'File taxes')
  await dialog(page).getByRole('checkbox', { name: 'Include schedule details' }).check()
  await expect(dialog(page)).toContainText('After the deadline')
  // The first reply asks for the deadline decision. The server then saves the
  // confirmed request, and neither of those two replies arrives.
  const sent: { operation_id: string; steps: { arguments: Record<string, unknown> }[] }[] = []
  let lost = 0
  await page.route('**/api/batch', async (route) => {
    const body = route.request().postDataJSON()
    sent.push(body)
    const response = await route.fetch()
    if (!response.ok() || lost === 2) return route.fulfill({ response })
    lost++
    await route.abort()
  })
  await button(page, 'Duplicate').click()
  await expect(dialog(page).getByRole('alert')).toBeVisible()
  expect(lost).toBe(2)
  expect((await planner.state()).items).toHaveLength(2)
  await button(page, 'Duplicate').click()
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.locator('.toast')).toHaveText('Duplicated in Inbox')
  await expect(titles(page)).toHaveText(['File taxes', 'File taxes'])
  expect((await planner.state()).items).toHaveLength(2)
  expect(sent).toHaveLength(4)
  expect(sent[0].steps[0].arguments.confirm_past_due).toBeUndefined()
  expect(sent[1].steps[0].arguments.confirm_past_due).toBeTruthy()
  expect(sent[2]).toEqual(sent[1])
  expect(sent[3]).toEqual(sent[1])
  await button(page, 'Undo last change').click()
  await expect(titles(page)).toHaveText(['File taxes'])
})

test('the dialog follows edits made elsewhere and handles a deleted task', async ({ page, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  const task = await planner.op('create_task', { list_id, title: 'Plan trip' })
  await openCopy(page, 'Plan trip')
  const edited = await planner.op('update_task', {
    id: task.id,
    expected_revision: task.revision,
    title: 'Plan the trip',
    notes: 'Trains',
  })
  await expect(dialog(page).getByRole('textbox', { name: 'Title' })).toHaveValue('Plan the trip')
  await expect(dialog(page)).toContainText('with the same notes')
  // This edit reaches the server before the copy and hasn't reached the page.
  let current = edited
  await page.route(
    '**/api/batch',
    async (route) => {
      current = await planner.op('update_task', {
        id: task.id,
        expected_revision: edited.revision,
        title: 'Plan the train trip',
      })
      await route.continue()
    },
    { times: 1 },
  )
  await button(page, 'Duplicate').click()
  await expect(dialog(page).getByRole('alert')).toContainText('changed elsewhere and nothing was saved')
  await expect(dialog(page).getByRole('textbox', { name: 'Title' })).toHaveValue('Plan the train trip')
  expect((await planner.state()).items).toHaveLength(1)
  await button(page, 'Duplicate').click()
  await expect(titles(page)).toHaveText(['Plan the train trip', 'Plan the train trip'])
  await page
    .locator('.listTask')
    .first()
    .getByRole('button', { name: /^Actions for/ })
    .click()
  await page.getByRole('menuitem', { name: 'Duplicate task' }).click()
  await planner.op('delete_task', { id: task.id, expected_revision: current.revision })
  await expect(dialog(page)).toContainText('This task is no longer available.')
})

test.describe('Phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 568 } })
  test('the menu and dialog fit a small phone, including from a Calendar session', async ({
    page,
    planner,
  }, info) => {
    const list_id = (await planner.state()).lists[0].id
    const { id } = await planner.op('create_task', { list_id, title: 'Rehearse the talk' })
    await planner.op('schedule_session', { task_id: id, day: iso(today()), start: '12:00', repeat: 'daily' })
    await planner.op('add_to_day_list', { task_id: id, day: iso(today() + 1) })
    await page.reload()
    await button(page, 'Actions for Rehearse the talk').tap()
    await page.screenshot({ path: info.outputPath('phone-menu.png'), animations: 'disabled' })
    await page.getByRole('menuitem', { name: 'Duplicate task' }).tap()
    await dialog(page).getByRole('checkbox', { name: 'Include schedule details' }).check()
    await expect(button(page, 'Duplicate')).toBeInViewport({ ratio: 1 })
    expect(await dialog(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
    await page.screenshot({ path: info.outputPath('phone-copy.png'), animations: 'disabled' })
    await button(page, 'Cancel').tap()
    await tab(page, 'Calendar').tap()
    await page.locator('.blockItem').first().click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Duplicate task' }).tap()
    await button(page, 'Duplicate').tap()
    await expect(page.locator('.toast')).toHaveText('Duplicated in Inbox · Unscheduled')
    await expect(tab(page, 'Calendar')).toHaveAttribute('aria-current', 'page')
    expect((await planner.state()).items).toHaveLength(2)
  })
})
