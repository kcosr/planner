import { expect, test, type Planner } from './fixture'

// The README and guide use this one fictional plan across desktop and phone layouts.
// Playwright keeps captures in its test output. Regeneration never writes to the source tree.
const dates = ['2027-05-10', '2027-05-11', '2027-05-12', '2027-05-13', '2027-05-14']
async function seed({ op, state }: Planner) {
  const list = async (name: string): Promise<string> => (await op('create_list', { name })).id
  const guide = await list('Trail guide')
  const studio = await list('Studio')
  const home = await list('Home')
  const errands = await list('Errands')
  const reading = await list('Reading')
  const print = (await op('create_tag', { name: 'print' })).id
  const field = (await op('create_tag', { name: 'field' })).id
  await op('create_view', { id: '10000000-0000-4000-8000-000000000001', name: 'Work', lists: [guide, studio] })
  await op('create_view', {
    id: '10000000-0000-4000-8000-000000000002',
    name: 'Quick tasks',
    all_lists: true,
    max_estimate_minutes: 15,
  })
  await op('create_view', { id: '10000000-0000-4000-8000-000000000003', name: 'Out and about', lists: [errands] })

  const task = async (
    list_id: string,
    title: string,
    estimate_minutes?: number,
    more: Record<string, unknown> = {},
  ): Promise<string> => {
    return (await op('create_task', { title, list_id, estimate_minutes, ...more })).id
  }
  const day = (task_id: string, d: number) => op('add_to_day_list', { task_id, day: dates[d] })
  const slot = (task_id: string, d: number, start: string, minutes: number) =>
    op('schedule_session', { task_id, day: dates[d], start, minutes })
  const event = (list_id: string, title: string, d: number, start: string, minutes: number) =>
    op('create_event', { list_id, title, day: dates[d], start, minutes })

  const map = await task(guide, 'Draw trail map', 150, {
    due: dates[4],
    notes: 'Label the footbridge and the two water stops.',
  })
  const prints = await task(errands, 'Pick up proofs', 15, { tags: [print] })
  const kit = await task(guide, 'Pack the field kit', 20, {
    tags: [field],
    checklist: [
      'Charge the camera',
      'Fold the route map',
      'Pack a spare lens',
      'Fill water bottles',
      'Bring the field notebook',
    ].map((title) => ({ title })),
  })
  const labels = await task(guide, 'Check routes', 10)
  const call = await task(studio, 'Call printer', 5)
  const basil = await task(home, 'Water herbs', 5)
  const trail = await task(guide, 'Hike the ridge', 90, { tags: [field] })
  const cover = await task(guide, 'Cover sketch', 90)
  const proof = await task(guide, 'Edit captions', 45, { tags: [print] })
  const photos = await task(guide, 'Pick photos', 60)
  const invoice = await task(studio, 'Send invoice', 15)
  const icons = await task(studio, 'Refine icons', 60)
  const pages = await task(studio, 'Lay out pages', 90)
  const bake = await task(home, 'Make granola', 45)
  const shop = await task(errands, 'Farm stand', 45)
  await task(guide, 'Write the gear list', 30)
  await task(guide, 'Export a print PDF', 15, { tags: [print] })
  await task(reading, 'Reserve a field guide', 5)
  await task(studio, 'Back up photos', 10)
  await task(home, 'Order potting soil')

  const items = (await state()).items
  for (const step of items.find((i) => i.id === kit)!.checklist.slice(0, 2))
    await op('complete_step', { id: step.id, expected_revision: step.revision })
  for (const item of items.filter((i) => i.id === map || i.id === proof))
    await op('set_starred', { id: item.id, expected_revision: item.revision, starred: true })
  await day(labels, 0)
  await day(call, 0)
  await day(kit, 0)
  await day(basil, 1)
  await day(await task(errands, 'Buy film', 10), 1)
  await day(invoice, 2)
  await day(await task(home, 'Book swim lane', 5), 2)
  await day(prints, 3)
  await day(await task(studio, 'Send proofs', 10), 3)
  await day(await task(reading, 'Return books', 10), 4)
  await day(await task(studio, 'Share map', 5), 4)
  await event(studio, 'Studio meeting', 0, '09:00', 60)
  await slot(map, 0, '10:30', 90)
  await event(home, 'Lunch walk', 0, '12:00', 60)
  await slot(pages, 0, '13:30', 60)
  await slot(trail, 1, '09:00', 90)
  await event(guide, 'Photo review', 1, '11:00', 45)
  await slot(photos, 1, '12:30', 60)
  await event(studio, 'Studio visit', 1, '14:00', 60)
  await event(studio, 'Design critique', 2, '09:30', 45)
  await slot(cover, 2, '10:30', 90)
  await slot(icons, 2, '13:00', 60)
  await slot(proof, 3, '09:00', 45)
  await event(guide, 'Map review', 3, '10:30', 60)
  await slot(bake, 3, '12:00', 45)
  await event(studio, 'Print check', 3, '13:30', 60)
  await event(home, 'Garden club', 4, '09:30', 60)
  await slot(map, 4, '11:00', 60)
  await slot(shop, 4, '12:30', 45)
  await event(studio, 'Open studio', 4, '14:00', 60)
  return map
}

const desktop = { width: 1440, height: 976 }
const phone = { width: 404, height: 906 }
test.use({ viewport: desktop, deviceScaleFactor: 2, colorScheme: 'light' })

test('a task keeps both sessions and one estimate across desktop and phone layouts', async ({
  page,
  planner,
}, info) => {
  test.setTimeout(60_000) // Seed a full week and capture six high-resolution views.
  const map = await seed(planner)

  // Check the queries in design/mcp.md against the same plan as the screenshots.
  const backlog = await planner.op('list_tasks', {
    view: 'Work',
    tags_all: ['print'],
    status: 'open',
    placement: 'none',
  })
  expect(backlog.rows).toMatchObject([{ title: 'Export a print PDF' }])
  const agenda = await planner.op('query_view', { view: 'Work', date: dates[0], layout: 'agenda' })
  expect(agenda.rows).toMatchObject([
    { title: 'Check routes' },
    { title: 'Call printer' },
    { title: 'Pack the field kit' },
    { title: 'Studio meeting' },
    { title: 'Draw trail map' },
    { title: 'Lay out pages' },
  ])
  const results = await planner.op('search', { text: 'Draw trail map', kinds: ['task', 'session'] })
  expect(results.rows).toMatchObject([
    { kind: 'task', item_id: map },
    { kind: 'session', item_id: map },
    { kind: 'session', item_id: map },
  ])

  await page.clock.setFixedTime(new Date('2027-05-10T10:12:00Z'))
  await page.reload()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const go = (name: string) =>
    page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true }).click()
  async function capture(name: string) {
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
  }

  await go('Calendar')
  await button('5 days').click()
  await expect(page.locator('.blockItem').filter({ hasText: 'Draw trail map' })).toHaveCount(2)
  // Scroll the morning into view, with the 9 AM appointments just under the Day lists.
  await page.locator('.timeViewport').evaluate((e) => (e.scrollTop += 54))
  await capture('week')
  await page.emulateMedia({ colorScheme: 'dark' })
  await capture('week-dark')

  await go('Lists')
  await button('Trail guide').click()
  await expect(page.locator('.entries .listTitle').filter({ hasText: 'Draw trail map' })).toHaveCount(1)
  await capture('lists')
  await page.setViewportSize(phone)
  await expect(page.locator('button.fab')).toBeVisible()
  await button('Edit estimates').click()
  await expect(page.getByRole('textbox', { name: 'Draw trail map, minutes' })).toHaveValue('150')
  await button('Next task').click()
  await button('Next task').click()
  await expect(button('10 minutes')).toHaveAttribute('aria-pressed', 'true')
  await capture('estimates')
  await button('Cancel').click()

  await page.setViewportSize(desktop)
  await button('All tasks').click()
  await go('Day')
  await page.setViewportSize(phone)
  await expect(page.locator('button.fab')).toBeVisible()
  const steps = page.getByRole('button', { name: /Checklist for Pack the field kit/ })
  await expect(steps).toContainText('2/5')
  await capture('day')
  await steps.click()
  await expect(page.getByRole('dialog').getByLabel('Fold the route map')).toBeChecked()
  await capture('checklist')
})
