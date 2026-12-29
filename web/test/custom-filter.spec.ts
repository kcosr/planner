import type { Locator, Page } from '@playwright/test'
import { chooseView, expect, sidebarButton, test } from './fixture'
import { pickerButton } from './picker'

const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name).click()
const titles = (page: Page) => page.locator('.entries .listTitle')
const chip = (page: Page) => page.getByRole('button', { name: /^Edit custom filter · / })

async function custom(page: Page) {
  await (await sidebarButton(page, 'Custom filter…')).click()
  return page.getByRole('dialog', { name: 'Custom filter', exact: true })
}

async function tag(editor: Locator, group: string, name: string) {
  await button(editor, 'Add tag to ' + group).click()
  await button(editor, '#' + name).click()
}

test('one custom filter follows Lists, Day and Calendar independently of the selected list', async ({
  page,
  planner,
}, info) => {
  const inbox = (await planner.state()).lists[0].id
  const work = await planner.op('create_list', { name: 'Work' })
  const travel = await planner.op('create_list', { name: 'Travel' })
  const day = new Date().toISOString().slice(0, 10)
  for (const [title, list_id] of [
    ['Garden', inbox],
    ['Invoice', work.id],
    ['Tickets', travel.id],
  ]) {
    const { id } = await planner.op('create_task', { title, list_id })
    await planner.op('add_to_day_list', { task_id: id, day })
    await planner.op('create_event', { title: title + ' meeting', list_id, day, start: '11:00' })
  }
  const before = await planner.state()
  await button(page, 'Work').click()
  const editor = await custom(page)
  await button(editor, 'Everything except').click()
  await button(editor, 'Work').click()
  await expect(editor.getByText(/selection will clear/)).toBeVisible()
  await button(editor, 'Apply').click()
  await expect(button(page, 'Edit custom filter · Except Work')).toBeVisible()
  await expect(button(page, 'Custom filter…')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Work')).toHaveCount(0)
  await expect(titles(page)).toHaveText(['Garden', 'Tickets'])
  await tab(page, 'Day')
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Garden', 'Tickets'])
  await expect(page.locator('.agendaTitle')).toHaveCount(2)
  await button(page, 'Travel').click()
  await tab(page, 'Calendar')
  await expect(page.locator('.dayItems .task')).toHaveText([/Tickets/])
  await expect(page.locator('.blockItem')).toHaveText([/Tickets meeting/])
  await page.setViewportSize({ width: 360, height: 760 })
  await expect(chip(page)).toBeInViewport()
  await expect(button(page, 'Clear list filter · Travel')).toBeInViewport()
  await page.screenshot({ path: info.outputPath('custom-filter-phone.png'), animations: 'disabled' })
  await button(page, 'Clear list filter · Travel').click()
  await expect(chip(page)).toBeVisible()
  await expect(page.locator('.blockItem')).toHaveCount(2)
  await (await sidebarButton(page, 'Travel')).click()
  await button(page, 'Clear custom filter').click()
  await expect(page.locator('.activeList')).toHaveText('Travel')
  await expect(page.locator('.dayItems .task')).toHaveText([/Tickets/])
  expect(await planner.state()).toEqual(before)
})

test('a filter survives reload in its window, follows renames and reports a deleted source', async ({
  page,
  planner,
  context,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const work = await planner.op('create_list', { name: 'Work' })
  await planner.op('create_task', { list_id: inbox, title: 'Buy milk' })
  await expect(titles(page)).toHaveText(['Buy milk'])
  const editor = await custom(page)
  await button(editor, 'Selected lists').click()
  await expect(button(editor, 'Apply')).toBeDisabled()
  await button(editor, 'Work').click()
  await button(editor, 'Apply').click()
  await expect(chip(page)).toHaveText('Only Work')
  await page.reload()
  await expect(chip(page)).toHaveText('Only Work')
  await expect(titles(page)).toHaveCount(0)

  const second = await context.newPage()
  await second.goto(planner.origin)
  await expect(titles(second)).toHaveText(['Buy milk'])
  await expect(chip(second)).toHaveCount(0)
  await second.close()

  const renamed = await planner.op('rename_list', { id: work.id, expected_revision: work.revision, name: 'Desk' })
  await expect(chip(page)).toHaveText('Only Desk')
  await planner.op('create_list', { name: 'Work' })
  const draft = page.getByLabel('New task', { exact: true })
  await draft.fill('Unsent title')
  await planner.op('delete_list', { id: work.id, expected_revision: renamed.revision })
  await expect(page.locator('.toast')).toContainText('Custom filter cleared')
  await expect(draft).toHaveValue('Unsent title')
  await expect(chip(page)).toHaveCount(0)
  await expect(button(page, 'Everything')).toHaveAttribute('aria-pressed', 'true')
  await expect(titles(page)).toHaveText(['Buy milk'])
})

test('a saved view can seed a custom filter and only Save as view writes a new definition', async ({
  page,
  planner,
}) => {
  const travel = await planner.op('create_list', { name: 'Holiday Travel' })
  const errands = await planner.op('create_tag', { name: 'errands' })
  await planner.op('create_task', { list_id: travel.id, title: 'Check in' })
  await planner.op('create_task', { list_id: travel.id, title: 'Buy snacks', tags: [errands.id] })
  await planner.op('create_view', { name: 'Trip', lists: [travel.id] })
  await chooseView(page, 'Trip')
  const before = await planner.state()
  const editor = await custom(page)
  await expect(button(editor, 'Holiday Travel')).toHaveAttribute('aria-pressed', 'true')
  await tag(editor, 'None of', 'errands')
  await button(editor, 'Apply').click()
  await expect(titles(page)).toHaveText(['Check in'])
  await chip(page).click()
  await button(editor, 'Save as view').click()
  const naming = page.getByRole('dialog', { name: 'Save as view', exact: true })
  await button(naming, 'Back').click()
  await expect(button(editor, 'Remove #errands from None of')).toBeVisible()
  expect(await planner.state()).toEqual(before)
  await button(editor, 'Save as view').click()
  await naming.getByLabel('View name').fill('Travel prep')
  await button(naming, 'Save view').click()
  await expect(button(page, 'Clear saved view · Travel prep')).toBeVisible()
  const { views } = await planner.state()
  expect(views).toHaveLength(2)
  expect(views).toContainEqual(before.views[0])
  expect(views.find((v) => v.name === 'Travel prep')).toMatchObject({
    lists: [travel.id],
    tags_none: [errands.id],
  })
})

test('losing the last eligible list explains how to fix the filter on both steps', async ({ page, planner }) => {
  const work = await planner.op('create_list', { name: 'Work' })
  await expect(button(page, 'Work')).toBeVisible()
  const editor = await custom(page)
  await button(editor, 'Inbox').click()
  await button(editor, 'Save as view').click()
  const naming = page.getByRole('dialog', { name: 'Save as view', exact: true })
  await naming.getByLabel('View name').fill('Outside Inbox')
  await expect(button(naming, 'Save view')).toBeEnabled()
  await planner.op('delete_list', { id: work.id, expected_revision: work.revision })
  await expect(naming.getByRole('alert')).toHaveText('Leave at least one list available.')
  await expect(button(naming, 'Save view')).toBeDisabled()
  await button(naming, 'Back').click()
  await expect(editor.getByRole('alert')).toHaveText('Leave at least one list available.')
  await expect(button(editor, 'Apply')).toBeDisabled()
  await button(editor, 'Inbox').click()
  await expect(button(editor, 'Apply')).toBeEnabled()
})

test('custom rules use real quick-entry defaults and reset without creating catalog records', async ({
  page,
  planner,
}) => {
  const work = await planner.op('create_list', { name: 'Work' })
  const project = await planner.op('create_tag', { name: 'project' })
  const call = await planner.op('create_tag', { name: 'call' })
  await planner.op('create_tag', { name: 'email' })
  await button(page, 'Focus').click()
  const editor = await custom(page)
  await button(editor, 'Inbox').click()
  await button(editor, 'Work').click()
  await expect(button(editor, 'Apply')).toBeDisabled()
  await expect(button(editor, 'Save as view')).toBeDisabled()
  await button(editor, 'Work').click()
  await tag(editor, 'All of', 'project')
  await tag(editor, 'Any of', 'email')
  await tag(editor, 'Any of', 'call')
  await expect(editor.getByLabel('Starred only')).toHaveCount(0)
  await button(editor, 'Apply').click()
  const quick = page.getByLabel('New task', { exact: true })
  await expect(quick).toHaveAttribute('placeholder', 'Add a task to Work')
  await quick.fill('Check delivery')
  await quick.press('Enter')
  await button(page.getByRole('dialog', { name: 'Choose a tag' }), '#call').click()
  await expect(titles(page)).toHaveText(['Check delivery'])
  const before = await planner.state()
  expect(before.items[0]).toMatchObject({ list: work.id, focus: true })
  expect([...before.items[0].tags].sort()).toEqual([project.id, call.id].sort())
  await chip(page).click()
  await button(editor, 'Reset').click()
  await button(editor, 'Apply').click()
  await expect(button(page, 'Focus')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Everything')).toHaveAttribute('aria-pressed', 'true')
  await expect(pickerButton(page, 'Save in list')).toHaveText('Inbox')
  expect(await planner.state()).toEqual(before)
})

test('custom rules cannot create tags or apply a stale tag after a remote rename', async ({ page, planner }) => {
  const work = await planner.op('create_tag', { name: 'work' })
  const editor = await custom(page)
  await button(editor, 'Add tag to All of').click()
  const find = editor.getByLabel('Find tag for All of')
  await find.fill('fictional')
  await expect(editor.getByRole('button', { name: /Create #/ })).toHaveCount(0)
  await find.press('Enter')
  await find.fill('work')
  await button(editor, '#work').click()
  await planner.op('rename_tag', { id: work.id, expected_revision: work.revision, name: 'Office' })
  await expect(editor.getByRole('alert')).toContainText('changed elsewhere')
  await expect(button(editor, 'Apply')).toBeDisabled()
  await expect(button(editor, 'Save as view')).toBeDisabled()
  expect((await planner.state()).tags.map((t) => t.name)).toEqual(['Office'])
})

test('deleting an excluded list or tag keeps the remaining exclusions active', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0].id
  const work = await planner.op('create_list', { name: 'Work' })
  const daily = await planner.op('create_list', { name: 'Daily' })
  const errands = await planner.op('create_tag', { name: 'errands' })
  await planner.op('create_task', { title: 'Email client', list_id: work.id })
  await planner.op('create_task', { title: 'Call Sam', list_id: inbox })
  const editor = await custom(page)
  await button(editor, 'Work').click()
  await button(editor, 'Daily').click()
  await tag(editor, 'None of', 'errands')
  await button(editor, 'Apply').click()
  await expect(chip(page)).toHaveText('Except 2 lists +1')
  await planner.op('delete_list', { id: daily.id, expected_revision: daily.revision })
  await expect(chip(page)).toHaveText('Except Work +1')
  await expect(titles(page)).toHaveText(['Call Sam'])
  await planner.op('delete_tag', { id: errands.id, expected_revision: errands.revision })
  await expect(chip(page)).toHaveText('Except Work')
  await expect(titles(page)).toHaveText(['Call Sam'])
  await page.reload()
  await chip(page).click()
  await expect(button(editor, 'Work')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(editor, 'Apply')).toBeEnabled()
})

test('deleting the only exclusion or the last eligible list clears the filter with an explanation', async ({
  page,
  planner,
}) => {
  const work = await planner.op('create_list', { name: 'Work' })
  const editor = await custom(page)
  await button(editor, 'Work').click()
  await button(editor, 'Apply').click()
  await expect(chip(page)).toHaveText('Except Work')
  await planner.op('delete_list', { id: work.id, expected_revision: work.revision })
  await expect(page.locator('.toast')).toContainText('Custom filter cleared')
  await expect(chip(page)).toHaveCount(0)
  await planner.op('create_list', { name: 'Office' })
  await button(page, 'Office').click()
  await custom(page)
  await button(editor, 'Inbox').click()
  await button(editor, 'Apply').click()
  await expect(chip(page)).toHaveText('Except Inbox')
  await button(page, 'Edit list').click()
  await button(page, 'Delete list').click()
  await button(page.getByRole('dialog').last(), 'Delete list').click()
  await expect(page.locator('.toast')).toContainText('Custom filter cleared')
  await expect(chip(page)).toHaveCount(0)
  await expect(button(page, 'Everything')).toHaveAttribute('aria-pressed', 'true')
})

test('time slot alone can be applied, reset and saved on a narrow phone', async ({ page, planner }, info) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Loose' })
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Reserved' })
  await planner.op('schedule_session', { task_id, day: '2032-01-01', start: '12:00' })
  const form = await custom(page)
  const mode = form.getByRole('combobox', { name: 'Time slot', exact: true })
  await mode.selectOption({ label: 'No time slot' })
  await mode.scrollIntoViewIfNeeded()
  await expect(form).toBeVisible()
  expect(await form.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await page.screenshot({ path: info.outputPath('slot-picker.png'), animations: 'disabled' })
  await button(form, 'Apply').click()
  await expect(titles(page)).toHaveText(['Loose'])
  await chip(page).click()
  await expect(mode).toHaveValue('untimed')
  await button(form, 'Reset').click()
  await expect(mode).toHaveValue('any')
  await mode.selectOption({ label: 'Has time slot' })
  await button(form, 'Save as view').click()
  const naming = page.getByRole('dialog', { name: 'Save as view', exact: true })
  await naming.getByLabel('View name').fill('Booked')
  await button(naming, 'Save view').click()
  await expect(titles(page)).toHaveText(['Reserved'])
  expect((await planner.state()).views[0]).toMatchObject({ has_time_slot: true })
})
