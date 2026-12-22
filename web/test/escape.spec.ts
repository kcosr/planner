import type { Page } from '@playwright/test'
import { expect, test } from './fixture'

const draft = (page: Page) => page.getByRole('dialog', { name: 'New item' })
const question = (page: Page) => page.getByRole('dialog', { name: 'Discard changes?' })
const back = (page: Page) => page.evaluate(() => window.plannerBack?.())

test('repeated Escape leaves the draft open under its confirmation and returns focus to the title', async ({
  page,
  planner,
}) => {
  const opener = page.getByRole('button', { name: 'New task', exact: true })
  await opener.click()
  const title = draft(page).getByLabel('Title', { exact: true })
  await title.fill('Write the report')
  // Without another click, Chromium can force a dialog closed on a later Escape.
  for (let n = 0; n < 5; n++) {
    await page.keyboard.press('Escape')
    await expect(page.locator('dialog[open]')).toHaveCount(n % 2 ? 1 : 2)
    await page.waitForTimeout(70)
  }
  await expect(question(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(title).toBeFocused()
  await expect(title).toHaveValue('Write the report')
  await page.keyboard.press('End')
  await page.keyboard.type(' today')
  await draft(page).getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('dialog')).toHaveCount(0)
  expect((await planner.state()).items.map((item) => item.title)).toEqual(['Write the report today'])
})

test('a forced native close restores the editor before asking, and Back, Cancel and Discard still work', async ({
  page,
  planner,
}) => {
  const opener = page.getByRole('button', { name: 'New task', exact: true })
  await opener.click()
  const title = draft(page).getByLabel('Title', { exact: true })
  await title.fill('Do not save')
  // Simulate a browser close request that doesn't allow preventDefault.
  await draft(page).evaluate((dialog) => {
    dialog.dispatchEvent(new Event('cancel', { cancelable: false }))
    ;(dialog as HTMLDialogElement).close()
  })
  await expect(page.locator('dialog[open]')).toHaveCount(2)
  await question(page).getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(title).toHaveValue('Do not save')
  expect(await back(page)).toBe(true)
  await expect(question(page)).toBeVisible()
  expect(await back(page)).toBe(true)
  await expect(title).toBeFocused()
  await page.keyboard.press('Escape')
  await question(page).getByRole('button', { name: 'Discard changes', exact: true }).click()
  await expect(page.locator('dialog')).toHaveCount(0)
  await expect(opener).toBeFocused()
  expect((await planner.state()).items).toHaveLength(0)
})

test('Escape and Back cannot close a locked dialog while the save is pending', async ({ page, planner }) => {
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search everywhere' }).fill('several')
  await page.keyboard.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Add several tasks' })
  const lines = panel.getByLabel('One task per line')
  await lines.fill('First\nSecond')
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/batch', async (route) => {
    await held
    await route.continue()
  })
  try {
    await lines.press('Control+Enter')
    await expect(panel.getByRole('button', { name: 'Close dialog' })).toBeDisabled()
    for (let n = 0; n < 4; n++) await page.keyboard.press('Escape')
    expect(await back(page)).toBe(true)
    await expect(page.locator('dialog[open]')).toHaveCount(1)
    await expect(lines).toHaveValue('First\nSecond')
  } finally {
    release()
  }
  await expect(panel).toHaveCount(0)
  expect((await planner.state()).items.map((item) => item.title)).toEqual(['First', 'Second'])
})
