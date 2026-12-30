import type { Locator, Page } from '@playwright/test'
import { test, expect, chooseView, type Planner } from './fixture'
import { test as phoneTest } from './phone'

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
const focus = (page: Page) => button(page.locator('.topbar'), 'Focus')
const active = (page: Page, on: boolean) => expect(focus(page)).toHaveAttribute('aria-pressed', String(on))
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name).click()
const quick = (page: Page) => page.getByRole('textbox', { name: 'New task', exact: true })

async function setup(planner: Planner) {
  const inbox = (await planner.state()).lists[0].id
  const { id: list_id } = await planner.op('create_list', { name: 'Studio' })
  const view = await planner.op('create_view', { name: 'Work', lists: [list_id], focus_on_open: 'on' })
  await planner.op('create_view', { name: 'Both lists', all_lists: true })
  await planner.op('create_view', { name: 'No Work', lists: [inbox], focus_on_open: 'off' })
  const task = await planner.op('create_task', { list_id, title: 'Write draft' })
  const starred = await planner.op('create_task', { list_id, title: 'Send invoice' })
  await planner.op('set_starred', { id: starred.id, expected_revision: starred.revision, starred: true })
  return { list_id, view, task }
}

test('Focus narrows the active view, preserves drafts and only reapplies a default on selection', async ({
  page,
  planner,
}) => {
  const { view } = await setup(planner)
  const rows = page.locator('.entries .listTitle')
  const sidebar = page.getByRole('switch', { name: 'Focus' })
  await chooseView(page, 'Work')
  await active(page, true)
  await expect(sidebar).toHaveAttribute('aria-checked', 'true')
  await expect(button(page, 'Studio')).toHaveAttribute('title', 'Studio · 1 open tasks')
  await expect(button(page, 'Starred')).toHaveCount(0)
  await expect(rows).toHaveText(['Send invoice'])
  await button(page, 'Studio').click()
  await quick(page).fill('Unsent')
  await focus(page).click()
  await expect(quick(page)).toHaveValue('Unsent')
  await expect(rows).toHaveText(['Write draft', 'Send invoice'])
  await expect(page.locator('.activeList')).toHaveText('Studio')
  await expect(page.locator('.activeView')).toHaveText('Work')
  await sidebar.click()
  await expect(quick(page)).toHaveValue('Unsent')
  await active(page, true)
  await sidebar.click()
  await tab(page, 'Day')
  await active(page, false)
  await page.reload()
  await active(page, false)
  await expect(page.locator('.activeView')).toHaveText('Work')
  await chooseView(page, 'Work')
  await active(page, true)
  await chooseView(page, 'Both lists')
  await active(page, true)
  await button(page, 'Clear saved view · Both lists').click()
  await active(page, true)
  await button(page, 'Clear list filter · Studio').click()
  await active(page, true)
  await chooseView(page, 'No Work')
  await active(page, false)
  await chooseView(page, 'Both lists')
  await active(page, false)
  await page.keyboard.press('g')
  const search = page.getByRole('combobox', { name: 'Search everywhere' })
  await search.fill('Work')
  await search.press('Enter')
  await expect(page.locator('.activeView')).toHaveText('Work')
  await active(page, true)
  await planner.op('rename_view', { id: view.id, expected_revision: view.revision, name: 'Agency' })
  await expect(page.locator('.activeView')).toHaveText('Agency')
  await button(page, 'Edit Agency view').click()
  const dialog = page.getByRole('dialog')
  await expect(button(dialog, 'Turn on')).toHaveAttribute('aria-pressed', 'true')
  await button(dialog, 'Turn off').click()
  await button(dialog, 'Save view').click()
  await expect(dialog).toHaveCount(0)
  await active(page, true)
  await chooseView(page, 'Agency')
  await active(page, false)
  await focus(page).click()
  const item = (await planner.state()).views.find((v) => v.id === view.id)!
  await planner.op('delete_view', { id: item.id, expected_revision: item.revision })
  await expect(page.locator('.activeView')).toHaveCount(0)
  await active(page, true)
})

test('Focus distinguishes a filtered search from a view with no stars', async ({ page, planner }) => {
  await setup(planner)
  await chooseView(page, 'Work')
  await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('missing')
  await expect(page.getByRole('heading', { name: 'No matching starred tasks in Work' })).toBeVisible()
  await button(page, 'Turn off Focus').click()
  await expect(focus(page)).toBeFocused()
  await active(page, false)
  await expect(page.locator('.activeView')).toHaveText('Work')
})

test('Show in list turns off Focus for an unstarred search result and keeps a matching view', async ({
  page,
  planner,
}) => {
  const { task } = await setup(planner)
  await planner.op('schedule_session', {
    task_id: task.id,
    day: new Date().toISOString().slice(0, 10),
    start: '09:00',
    minutes: 30,
  })
  await chooseView(page, 'Work')
  await button(page, 'Search').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('combobox').fill('Write draft')
  await dialog
    .getByRole('group', { name: 'Calendar' })
    .getByRole('option', { name: /Write draft/ })
    .click()
  await button(dialog, 'Actions for Write draft').click()
  await page.getByRole('menuitem', { name: 'Show in Studio' }).click()
  await active(page, false)
  await expect(page.locator('.activeView')).toHaveText('Work')
  await expect(page.locator('.activeList')).toHaveText('Studio')
  await expect(page.locator('.toast')).toContainText('Focus turned off')
})

test('Save as view offers all defaults independently of the custom filter and live switch', async ({
  page,
  planner,
}) => {
  await setup(planner)
  await chooseView(page, 'Work')
  await button(page, 'Custom filter…').click()
  const dialog = page.getByRole('dialog').last()
  await expect(dialog.getByLabel('Starred only')).toHaveCount(0)
  await button(dialog, 'Save as view').click()
  await expect(button(dialog, 'Keep current setting')).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByLabel('View name').fill('Unfiltered studio')
  await button(dialog, 'Turn off').click()
  await button(dialog, 'Save view').click()
  await expect(page.locator('.activeView')).toHaveText('Unfiltered studio')
  await active(page, false)
  expect((await planner.state()).views).toContainEqual(
    expect.objectContaining({ name: 'Unfiltered studio', focus_on_open: 'off' }),
  )
})

test('Focus filters appointments on Day and Calendar without changing the date or list', async ({
  page,
  planner,
}) => {
  const { list_id } = await setup(planner)
  const day = new Date().toISOString().slice(0, 10)
  for (const [title, start] of [
    ['Studio review', '09:00'],
    ['Client call', '11:00'],
  ]) {
    const created = await planner.op('create_event', { list_id, day, title, start })
    if (title === 'Client call')
      await planner.op('set_starred', { id: created.id, expected_revision: created.revision, starred: true })
  }
  await chooseView(page, 'Work')
  await button(page, 'Studio').click()
  await tab(page, 'Day')
  const titles = page.locator('.agendaTitle')
  await expect(titles).toHaveText(['Client call'])
  await quick(page).fill('Keep typing')
  await focus(page).click()
  await expect(quick(page)).toHaveValue('Keep typing')
  await expect(titles).toHaveText(['Studio review', 'Client call'])
  await tab(page, 'Calendar')
  const blocks = page.locator('.blockItem')
  await expect(blocks).toHaveCount(2)
  await focus(page).click()
  await expect(blocks).toHaveCount(1)
  await expect(blocks).toContainText('Client call')
  await expect(page.locator('.activeList')).toHaveText('Studio')
  await expect(page.locator('.activeView')).toHaveText('Work')
})

phoneTest(
  'the Android star stays fixed with one badge and when both badges wrap',
  async ({ phone, planner }, info) => {
    const p = phone.page
    await setup(planner)
    await p.emulateMedia({ colorScheme: 'dark' })
    await phone.open(true)
    await chooseView(p, 'Work')
    await quick(p).fill('Test undo')
    await quick(p).press('Enter')
    await expect(button(p, 'Undo last change')).toBeVisible()
    await tab(p, 'Day')
    const bar = p.locator('.topbar')
    for (const width of [486, 390, 360, 320]) {
      await p.setViewportSize({ width, height: 840 })
      await expect(bar.locator('.syncControl')).toBeVisible()
      const before = await focus(p).boundingBox()
      expect((await bar.boundingBox())!.height).toBeLessThan(60)
      await expect(bar.locator('.activeView')).toHaveText('Work')
      expect(await bar.locator('.activeView .clip').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await bar.screenshot({ path: info.outputPath('day-' + width + '.png') })
      await focus(p).click()
      await active(p, false)
      expect(await focus(p).boundingBox()).toEqual(before)
      expect((await bar.boundingBox())!.height).toBeLessThan(60)
      expect(await bar.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0)
      await focus(p).click()
    }
    await button(p, 'Toggle sidebar').click()
    const drawer = p.getByRole('complementary')
    const toggle = drawer.getByRole('switch', { name: 'Focus' })
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await button(drawer, 'Studio').click()
    await expect(bar.locator('.activeList')).toHaveText('Studio')
    const height = (await bar.boundingBox())!.height
    expect(height).toBeGreaterThan(70)
    await focus(p).click()
    expect((await bar.boundingBox())!.height).toEqual(height)
    await p.reload()
    await active(p, true)
    await expect(bar.locator('.activeView')).toHaveText('Work')
    await expect(bar.locator('.activeList')).toHaveText('Studio')
    expect(phone.network).toEqual([])
  },
)
