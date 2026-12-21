import { DatabaseSync } from 'node:sqlite'
import { test, expect } from './fixture'

test('Settings exports a consistent SQLite snapshot and keeps the download usable after a retry', async ({
  page,
  planner,
}) => {
  await planner.op('create_task', {
    title: 'Included in server backup',
    list_id: (await planner.state()).lists[0].id,
  })
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const button = page.getByRole('button', { name: 'Export Backup', exact: true })
  await expect(page.getByText(/SQLite file contains sensitive data/)).toBeVisible()
  await page.route('**/api/backup', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await button.click()
  await expect(page.getByRole('alert')).toContainText('Could not export')
  const ready = page.waitForEvent('download')
  await button.click()
  const file = await ready
  expect(file.suggestedFilename()).toBe('planner.sqlite')
  const copy = new DatabaseSync(await file.path(), { readOnly: true })
  try {
    expect(copy.prepare('PRAGMA integrity_check').get()).toMatchObject({ integrity_check: 'ok' })
    expect(copy.prepare("SELECT json_extract(body, '$.title') AS title FROM items").all()).toEqual([
      { title: 'Included in server backup' },
    ])
  } finally {
    copy.close()
    await file.delete()
  }
})
