import { test, expect } from './fixture'
import { randomUUID } from 'node:crypto'

test('lists, week view, Today and phone schedules fit and keep their source tasks', async ({
  page,
  planner,
}, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.clock.setFixedTime(new Date('2027-01-13T10:22:00Z'))
  const origin = planner.origin
  const lists: Record<string, string> = {}
  for (const name of ['Atlas', 'Studio', 'Personal', 'Reading']) {
    const id = randomUUID()
    lists[name] = id
    await planner.op('create_list', { name, id })
  }
  await planner.op('create_view', { name: 'Work', lists: [lists.Atlas, lists.Studio] })
  const design = randomUUID()
  await planner.op('create_tag', { id: design, name: 'design' })
  const dates = (d: number) => '2027-01-' + (13 + d)
  async function task(list: string, title: string, day?: number, start?: string, minutes = 60) {
    const id = randomUUID()
    await planner.op('create_task', {
      id,
      title,
      list_id: lists[list],
      ...(title === 'Launch brief'
        ? { tags: [design], notes: '## Launch\nShare the proposed **timeline** with the team.', due: dates(2) }
        : {}),
    })
    if (day != null) {
      if (start) await planner.op('schedule_session', { task_id: id, day: dates(day), start, minutes })
      else await planner.op('add_to_day_list', { task_id: id, day: dates(day) })
    }
    return id
  }
  const brief = await task('Atlas', 'Launch brief', 0, '11:30', 75)
  await planner.op('schedule_session', { task_id: brief, day: dates(1), start: '14:00', minutes: 90 })
  await task('Atlas', 'Send mockups', 0)
  await task('Atlas', 'Check release notes', 1)
  await task('Atlas', 'Write onboarding guide')
  await task('Studio', 'Approve estimates', 0)
  await task('Studio', 'Prepare demo', 1, '09:30', 90)
  await task('Studio', 'Review contracts', 2, '10:00', 90)
  await task('Personal', 'Book train tickets', 0)
  await task('Personal', 'Collect prints', 0, '15:00')
  await task('Reading', 'Order the next book')
  for (const [title, delta, at] of [
    ['Planning', -2, '09:30'],
    ['Team sync', -1, '13:30'],
    ['Weekly design review', 0, '10:00'],
    ['Project check-in', 1, '11:30'],
    ['Demo', 2, '14:00'],
  ] as const) {
    await planner.op('create_event', { title, day: dates(delta), start: at, minutes: 60, list_id: lists.Atlas })
  }
  await page.goto(origin)
  await page.getByRole('button', { name: 'All tasks', exact: true }).click()
  await expect(page.locator('.entries .listTitle')).toHaveCount(10)
  async function check(name: string) {
    await page.evaluate(async () => {
      await document.fonts.ready
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    })
    const size = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      innerWidth,
      document.documentElement.scrollHeight,
      innerHeight,
    ])
    expect(size[0]).toBeLessThanOrEqual(size[1])
    expect(size[2]).toBeLessThanOrEqual(size[3] + 1)
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
  }
  const nav = page.getByRole('navigation', { name: 'Main' })
  await check('lists')
  await nav.getByRole('button', { name: 'Calendar' }).click()
  await expect(page.locator('.schedule')).toBeVisible()
  await expect(page.locator('.blockItem').filter({ hasText: 'Launch brief' })).toHaveCount(2)
  await check('week')
  for (const [width, height] of [
    [768, 1024],
    [390, 844],
    [320, 640],
  ]) {
    await page.setViewportSize({ width, height })
    await expect(page.locator('.blockItem').filter({ hasText: 'Launch brief' }).first()).toBeVisible()
    await check('calendar-' + width)
  }
  await nav.getByRole('button', { name: 'Today' }).click()
  await expect(page.locator('.todayItem')).toHaveCount(3)
  await check('today-320')
  await page.setViewportSize({ width: 1280, height: 900 })
  await check('today')
  await nav.getByRole('button', { name: 'Lists' }).click()
  await expect(page.locator('.entries .listTitle')).toHaveCount(10)
  expect(errors).toEqual([])
})
