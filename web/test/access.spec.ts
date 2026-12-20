import type { Page } from '@playwright/test'
import { test, expect } from './fixture'

async function access(page: Page) {
  const button = page.getByRole('button', { name: 'Devices and agents', exact: true })
  if (!(await button.isVisible())) await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await button.click()
  return page.getByRole('dialog', { name: 'Devices and agents' })
}

test('a second device can pair, keep its session and be revoked without unpairing the first', async ({
  page,
  planner,
  browser,
}) => {
  void planner
  const first = await access(page)
  await first.getByRole('button', { name: 'Pair a device' }).click()
  const code = await first.locator('.inviteDigits').innerText()
  const second = await browser.newPage({ viewport: { width: 320, height: 568 } })
  try {
    await second.goto(page.url())
    await second.getByLabel('Device name').fill('Kitchen tablet')
    await second.getByLabel('Pairing code').fill(code)
    await second.getByRole('button', { name: 'Pair device' }).click()
    await expect(second.getByRole('button', { name: 'Appearance' })).toBeVisible()
    await second.reload()
    await expect(second.getByRole('button', { name: 'Appearance' })).toBeVisible()
    await first.getByRole('button', { name: 'Refresh devices and agents' }).click()
    await first.getByRole('button', { name: 'Revoke Kitchen tablet' }).click()
    await first.getByRole('button', { name: 'Cancel' }).click()
    await first.getByRole('button', { name: 'Revoke Kitchen tablet' }).click()
    await first.getByRole('button', { name: 'Revoke access' }).click()
    await expect(first.getByText('Access revoked for Kitchen tablet.')).toBeVisible()
    await expect(first.getByText('This device')).toBeVisible()
    await expect(second.getByRole('heading', { name: 'Pair this device' })).toBeVisible({ timeout: 15000 })
  } finally {
    await second.close()
  }
})

test.describe('Phone', () => {
  test.use({ viewport: { width: 390, height: 844 } })
  test('agent credentials appear once, with read-only defaults, custom tools, and explicit delete confirmation', async ({
    page,
    planner,
  }) => {
    void planner
    const panel = await access(page)
    await panel.getByRole('button', { name: 'Add agent' }).click()
    await panel.getByLabel('Agent name').fill('Agenda reader')
    await expect(panel.getByRole('combobox', { name: 'Permissions' })).toHaveValue('read')
    await panel.getByRole('button', { name: 'Create agent' }).click()
    const field = panel.getByLabel('Agent credential', { exact: true })
    await expect(field).toBeVisible()
    const hadCredential = (await field.inputValue()).length > 0
    expect(hadCredential).toBe(true)
    await panel.getByRole('button', { name: 'Done' }).click()
    await expect(field).toHaveCount(0)
    const permissions = panel.getByRole('button', { name: 'Edit permissions for Agenda reader' })
    await permissions.click()
    const mode = panel.getByRole('combobox', { name: 'Permissions' })
    await mode.selectOption({ label: 'Read and write' })
    await panel.getByRole('button', { name: 'Update permissions' }).click()
    await expect(panel.getByText(/tools · Read and write/)).toBeVisible()
    await permissions.click()
    await expect(mode).toHaveValue('write')
    await mode.selectOption({ label: 'Custom' })
    // A custom grant with every current non-deletion tool must remain custom.
    await panel.getByRole('button', { name: 'Update permissions' }).click()
    await expect(panel.getByText(/tools · Custom/)).toBeVisible()
    await permissions.click()
    await expect(mode).toHaveValue('custom')
    const deletion = panel.getByRole('checkbox', { name: 'delete_task' })
    await expect(deletion).not.toBeChecked()
    await expect(panel.getByRole('checkbox', { name: 'create_task' })).toBeChecked()
    await panel.getByRole('button', { name: 'Clear all' }).click()
    await panel.getByRole('searchbox').fill('list_tasks')
    await panel.getByRole('checkbox', { name: 'list_tasks' }).check()
    await panel.getByRole('searchbox').clear()
    await deletion.check()
    await panel.getByRole('button', { name: 'Update permissions' }).click()
    await panel.getByRole('button', { name: 'Cancel' }).click()
    await panel.getByRole('button', { name: 'Update permissions' }).click()
    await panel.getByRole('button', { name: 'Allow deletion' }).click()
    await expect(panel.getByText('Permissions updated for Agenda reader.')).toBeVisible()
    await expect(panel.getByText(/^2 tools/)).toBeVisible()
    await permissions.click()
    await expect(mode).toHaveValue('custom')
    await expect(deletion).toBeChecked()
    await expect(field).toHaveCount(0)
    await panel.getByRole('button', { name: 'All devices and agents' }).click()
    await panel.getByRole('button', { name: 'Revoke Agenda reader' }).click()
    await panel.getByRole('button', { name: 'Revoke access' }).click()
    await expect(panel.getByText('Access revoked for Agenda reader.')).toBeVisible()
    await expect(permissions).toHaveCount(0)
  })
})

test('activity lists edits by device with pagination and refresh', async ({ page, planner }) => {
  const inbox = (await planner.state()).lists[0].id
  for (let n = 0; n < 51; n++) await planner.op('create_task', { list_id: inbox, title: 'Item ' + n })
  const panel = await access(page)
  await panel.getByRole('button', { name: 'View activity' }).click()
  const rows = panel.getByRole('list', { name: 'Activity' }).getByRole('listitem')
  await expect(rows).toHaveCount(50)
  await expect(rows.first()).toContainText('Test browser')
  await expect(rows.first()).toContainText('create_task')
  await panel.getByRole('button', { name: 'Show older changes' }).click()
  await expect(rows).toHaveCount(51)
  await expect(panel.getByRole('button', { name: 'Show older changes' })).toHaveCount(0)
  await planner.op('create_list', { name: 'Atlas' })
  await panel.getByRole('button', { name: 'Refresh activity' }).click()
  await expect(rows.first()).toContainText('create_list')
})

test('revoking the current device returns to pairing and persists on reload', async ({ page, planner }) => {
  void planner
  const panel = await access(page)
  await panel.getByRole('button', { name: 'Revoke Test browser' }).click()
  await expect(panel.getByText(/This device will be signed out/)).toBeVisible()
  await panel.getByRole('button', { name: 'Revoke access' }).click()
  const pair = page.getByRole('heading', { name: 'Pair this device' })
  await expect(pair).toBeVisible()
  await page.reload()
  await expect(pair).toBeVisible()
})
