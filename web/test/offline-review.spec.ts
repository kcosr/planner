import { randomUUID } from 'node:crypto'
import type { Page } from '@playwright/test'
import { expect } from './fixture'
import { test } from './phone'

async function review(page: Page) {
  await page.getByRole('button', { name: /Sync details.*needs review/ }).click()
  await page.locator('.syncDifference').click()
  return page.getByRole('dialog', { name: 'Resolve differences' })
}

test('a group waiting for review can go to a surviving list without a deleted tag', async ({ phone, planner }) => {
  const inbox = (await planner.state()).lists[0]
  const list = await planner.op('create_list', { name: 'Travel' })
  const tag = await planner.op('create_tag', { name: 'Book' })
  await phone.open(true)
  phone.editGroup(
    ['Train', 'Hotel'].map((title) => ({
      name: 'create_task',
      arguments: { id: randomUUID(), list_id: list.id, title, tags: [tag.id] },
    })),
  )
  await planner.op('delete_list', { id: list.id, expected_revision: list.revision })
  await planner.op('delete_tag', { id: tag.id, expected_revision: tag.revision })
  await phone.pull()
  const dialog = await review(phone.page)
  await expect(dialog).toContainText('without the deleted tags')
  await dialog.getByRole('radio', { name: /Save a copy/ }).check()
  const destination = dialog.getByLabel('Destination list')
  await expect(destination.locator('option')).toHaveText(['Choose a list', inbox.name])
  await destination.selectOption(inbox.id)
  await dialog.getByRole('button', { name: 'Apply choice' }).click()
  await expect(dialog).toHaveCount(0)
  await phone.settleLostReply()
  const { lists, items } = await planner.state()
  expect(lists).toEqual([inbox])
  expect(items.map((i) => i.title).sort()).toEqual(['Hotel', 'Train'])
  for (const item of items) expect(item).toMatchObject({ list: inbox.id, tags: [] })
})

test('applying a step deletion names the changed step and asks explicitly', async ({ phone, planner }) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { title: 'Trip', list_id, checklist: [{ title: 'Book' }] })
  await phone.open(true)
  const { id, revision: expected_revision } = phone.snapshot.items[0].checklist[0]
  phone.edit('delete_step', { id, expected_revision })
  await planner.op('rename_step', { id, expected_revision, title: 'Book train' })
  await phone.pull()
  const dialog = await review(phone.page)
  await dialog.getByRole('radio', { name: /Use this phone/ }).check()
  await expect(dialog).toContainText('step “Book train”')
  await dialog.getByRole('button', { name: 'Delete on server' }).click()
  await expect(dialog).toHaveCount(0)
  await phone.settleLostReply()
  expect((await planner.state()).items[0].checklist).toEqual([])
})
