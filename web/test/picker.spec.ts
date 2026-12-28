import type { Page } from '@playwright/test'
import { expect, test } from './fixture'
import { openPicker, pickerButton } from './picker'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('list search protects the draft, keeps the selection separate and ignores hidden IDs', async ({
  page,
  planner,
}, info) => {
  const street = await planner.op('create_list', { name: 'Straße' })
  await planner.op('create_list', { name: 'Home office' })
  await planner.op('create_list', { name: 'Office' })
  await button(page, 'New task').click()
  const editor = page.getByRole('dialog', { name: 'New item' })
  const title = editor.getByLabel('Title', { exact: true })
  await title.fill('Book repairs')
  const trigger = pickerButton(editor, 'List')
  const popup = await openPicker(editor, 'List')
  const search = popup.getByRole('combobox')
  await expect(search).toBeFocused()
  await expect(popup.getByRole('option', { selected: true })).toHaveText('Inbox')
  await search.fill(street.id)
  await expect(popup).toContainText('No matching lists.')
  await search.press('Enter')
  await search.fill('office')
  await expect(popup.getByRole('option')).toHaveText(['Office', 'Home office'])
  await expect(popup.locator('mark')).toHaveText(['Office', 'office'])
  await search.press('Shift+Home')
  await page.keyboard.type('STRASSE')
  await expect(search).toHaveValue('STRASSE')
  await expect(popup.getByRole('option')).toHaveText('Straße')
  await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await search.press('Control+Enter')
  expect(
    await search.evaluate((el) =>
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })),
    ),
  ).toBe(false)
  await expect(search).toBeFocused()
  await search.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveText('Inbox')
  await trigger.press('ArrowDown')
  await expect(search).toHaveValue('')
  await search.press('ArrowDown')
  await expect(search).toHaveAttribute(
    'aria-activedescendant',
    (await popup.getByRole('option', { name: 'Straße' }).getAttribute('id'))!,
  )
  await expect(popup.getByRole('option', { selected: true })).toHaveText('Inbox')
  await page.screenshot({ path: info.outputPath('list.png'), animations: 'disabled' })
  await page.evaluate(() => window.plannerBack?.())
  await expect(trigger).toBeFocused()
  await trigger.click()
  await page.mouse.click(5, 5)
  await expect(trigger).toBeFocused()
  await expect(title).toHaveValue('Book repairs')
  await expect(trigger).toHaveText('Inbox')
  expect((await planner.state()).items).toEqual([])
})

test('a focused quick entry destination takes typing before single-key shortcuts', async ({ page, planner }) => {
  await planner.op('create_list', { name: 'Garden' })
  const trigger = pickerButton(page, 'Save in list')
  const search = page.getByRole('combobox', { name: 'Find a list' })
  await trigger.focus()
  for (const key of ['n', '/', '?', 'g']) {
    await page.keyboard.type(key)
    await expect(search).toHaveValue(key)
    if (key !== 'g') {
      await search.press('Escape')
      await expect(trigger).toBeFocused()
    }
  }
  await page.keyboard.down('Enter')
  await expect(trigger).toBeFocused()
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(trigger).toHaveText('Garden')
  await expect(trigger).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('the active list follows a rename and a removed destination cannot be picked', async ({ page, planner }) => {
  const work = await planner.op('create_list', { name: 'Work' })
  await planner.op('create_list', { name: 'Home' })
  const trigger = pickerButton(page, 'Save in list')
  const popup = await openPicker(page, 'Save in list')
  const search = popup.getByRole('combobox')
  await search.press('ArrowDown')
  const office = await planner.op('rename_list', { id: work.id, expected_revision: work.revision, name: 'Office' })
  await expect(popup.getByRole('option', { name: 'Office' })).toBeVisible()
  await search.press('Enter')
  await expect(trigger).toHaveText('Office')
  await trigger.click()
  await search.fill('office')
  await planner.op('delete_list', { id: work.id, expected_revision: office.revision })
  await expect(popup).toContainText('No matching lists.')
  await search.press('Enter')
  await expect(search).toBeFocused()
  await search.press('Escape')
  await expect(trigger).toHaveText('Inbox')
})

test('calendar zone search accepts spaces and underscores and only saves a chosen identifier', async ({
  page,
  planner,
}) => {
  await button(page, 'Settings').click()
  const popup = await openPicker(page, 'Calendar time zone')
  const search = popup.getByRole('combobox')
  const field = pickerButton(page, 'Calendar time zone')
  const bounds = (await field.boundingBox())!
  const position = (await popup.boundingBox())!
  expect(position.y + position.height <= bounds.y || position.y >= bounds.y + bounds.height).toBe(true)
  await popup.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(popup.getByRole('option').first()).toHaveAttribute('aria-posinset', '51')
  await search.press('ArrowUp')
  await expect(popup.getByRole('option').last()).toHaveAttribute('aria-posinset', '50')
  await search.press('End')
  await expect(popup.getByRole('option').last()).toBeInViewport()
  await search.fill('kolkata')
  await expect(popup.getByRole('option')).toHaveText(/^Asia\/(Calcutta \(Kolkata\)|Kolkata)$/)
  await search.fill('new york')
  await expect(popup.getByRole('option')).toHaveText('America/New_York')
  await expect(popup.locator('mark')).toHaveText(['New', 'York'])
  await search.press('Escape')
  await expect(field).toHaveText('UTC')
  expect((await planner.state()).settings.zone).toBe('UTC')
  await field.click()
  await search.fill('new_york')
  await search.press('Enter')
  await expect.poll(async () => (await planner.state()).settings.zone).toBe('America/New_York')
})

test.describe('touch', () => {
  test.use({ hasTouch: true, isMobile: true, colorScheme: 'dark', viewport: { width: 360, height: 740 } })
  test('a landscape keyboard resizing the whole window leaves results in reach', async ({ page, planner }) => {
    await planner.op('create_list', { name: 'Garden' })
    await page.setViewportSize({ width: 720, height: 360 })
    const picker = await openPicker(page, 'Save in list')
    const search = picker.getByRole('combobox')
    await search.tap()
    await page.setViewportSize({ width: 720, height: 200 })
    await search.fill('gard')
    await expect(search).toBeInViewport({ ratio: 1 })
    const option = picker.getByRole('option', { name: 'Garden' })
    await expect(option).toBeInViewport({ ratio: 1 })
    await option.tap()
    await expect(pickerButton(page, 'Save in list')).toHaveText('Garden')
  })

  test('browse before typing and fit the sheet above a resized visual viewport', async ({
    page,
    planner,
  }, info) => {
    const name = 'Garden ' + 'West'.repeat(20)
    await planner.op('create_list', { name })
    const trigger = pickerButton(page, 'Save in list')
    await trigger.tap()
    const sheet = page.getByRole('dialog', { name: 'Save in list' })
    await expect(sheet.getByRole('listbox')).toBeFocused()
    await page.screenshot({ path: info.outputPath('phone.png'), animations: 'disabled' })
    const search = sheet.getByRole('combobox')
    await search.tap()
    await search.fill('west')
    await page.evaluate(() => {
      const view = window.visualViewport!
      Object.defineProperties(view, { height: { value: 295 }, offsetTop: { value: 34 } })
      view.dispatchEvent(new Event('resize'))
    })
    const box = (await sheet.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(34)
    expect(box.y + box.height).toBeLessThanOrEqual(329)
    expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy()
    await expect(sheet.getByRole('option')).toBeInViewport()
    await sheet.getByRole('option').tap()
    await expect(trigger).toHaveText(name)
    await page.setViewportSize({ width: 1000, height: 740 })
    await trigger.tap()
    await expect(sheet.getByRole('listbox')).toBeFocused()
    await page.keyboard.press('Home')
    await page.keyboard.down('Space')
    await expect(trigger).toBeFocused()
    await page.keyboard.down('Space')
    await page.keyboard.up('Space')
    await expect(trigger).toHaveText('Inbox')
    await expect(sheet).toHaveCount(0)
  })
})

test('duplicate task titles can be narrowed by home list and cleared independently', async ({ page, planner }) => {
  const office = await planner.op('create_list', { name: 'Office' })
  for (const list_id of [office.id, (await planner.state()).lists[0].id])
    await planner.op('create_task', { list_id, title: 'Book a table' })
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day', exact: true }).click()
  await button(page, 'New task').click()
  await button(page, 'Existing task').click()
  const popup = await openPicker(page, 'Existing task')
  const search = popup.getByRole('combobox')
  await search.fill('table')
  await expect(popup.getByRole('option')).toHaveCount(2)
  await search.fill('office table')
  await expect(popup.getByRole('option')).toHaveAccessibleName('Book a table · Office')
  await search.press('Enter')
  const task = pickerButton(page, 'Existing task')
  await expect(task).toHaveText('Book a table · Office')
  await button(page, 'Clear task').click()
  await expect(task).toHaveText('Choose a task…')
  await expect(task).toBeFocused()
})
