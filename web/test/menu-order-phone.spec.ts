import { expect } from './fixture'
import { test } from './phone'

test('offline phone menu moves a routine on one date and Undo restores the previous order', async ({
  phone,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const day = new Date(phone.now).toISOString().slice(0, 10)
  const original = ['Breakfast', 'Walk', 'Dishes', 'Laundry']
  for (const title of original) {
    const { id: task_id } = await planner.op('create_task', { list_id, title })
    await planner.op('add_to_day_list', { task_id, day, repeat: 'daily' })
  }

  const page = phone.page
  await page.setViewportSize({ width: 360, height: 780 })
  await phone.open(true)
  await page.route('**/api/**', (route) => route.abort())
  const tab = (name: string) =>
    page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }).click()
  const button = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const move = async (name: string) => {
    await button('Actions for Dishes')
    await page.getByRole('menuitem', { name, exact: true }).click()
  }
  const rows = page.locator('.agendaTask .listTitle')
  const first = ['Dishes', 'Breakfast', 'Walk', 'Laundry']
  await tab('Day')
  await expect(rows).toHaveText(original)
  await move('Move to top')
  await expect(rows).toHaveText(first)
  await tab('Calendar')
  await expect(page.locator('.dayTasks.today .taskName .clip')).toHaveText(first)
  await tab('Lists')
  await expect(page.locator('.entries .listTitle')).toHaveText(original)
  await tab('Day')
  await button('Next day')
  await expect(rows).toHaveText(original)
  await button('Previous day')
  await expect(rows).toHaveText(first)

  await move('Move to bottom')
  const last = ['Breakfast', 'Walk', 'Laundry', 'Dishes']
  await expect(rows).toHaveText(last)
  await page.reload()
  await expect(rows).toHaveText(last)
  expect(phone.status.pending).toBe(2)
  await button('Undo last change')
  await expect(rows).toHaveText(first)
  expect(phone.status.pending).toBe(1)
  expect(phone.snapshot.items.find((i) => i.title === 'Dishes')!.plans).toMatchObject([
    { repeat: 'daily', skip: [] },
  ])
  expect(phone.network).toEqual([])
})
