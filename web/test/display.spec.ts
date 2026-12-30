import { randomUUID } from 'node:crypto'
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { test as phoneTest } from './phone'
import { openPicker, pickerButton } from './picker'
import { fromISO } from '../src/calendar'
import { expect, test as base, type Planner } from './fixture'

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string) => button(page.getByRole('navigation', { name: 'Main' }), name)
const filter = (page: Page) => page.getByRole('searchbox', { name: 'Filter tasks' })
const offer = (page: Page) => page.getByRole('region', { name: 'Show on my device' })
const quickEntry = (page: Page) => page.getByRole('textbox', { name: 'New task', exact: true })

async function stream(page: Page, visible = true) {
  const path = visible ? '/api/sync/events?display=6&selection=1' : '/api/sync/events'
  const response = await page.waitForResponse((r) => r.url().endsWith(path))
  expect(response.ok()).toBeTruthy()
}

async function action(page: Page, name: string) {
  const response = await page.waitForResponse(
    (r) => r.url().endsWith('/api/display') && r.request().postDataJSON().action === name,
  )
  expect(response.ok()).toBeTruthy()
  return response.json()
}

async function owner(page: Page, planner: Planner, path: string, data: object) {
  const response = await page.request.post(planner.origin + '/api/' + path, {
    data,
    headers: { 'X-Planner': '1' },
    failOnStatusCode: true,
  })
  return response.json()
}

async function register(page: Page, planner: Planner, request: APIRequestContext) {
  const access = await page.request.get(planner.origin + '/api/access')
  const { tools }: { tools: { name: string; kind: string }[] } = await access.json()
  const reads = tools.filter((t) => t.kind === 'read').map((t) => t.name)
  const { id, token } = await owner(page, planner, 'agents', {
    name: 'Planning assistant',
    preset: 'custom',
    tools: [...reads, 'show_on_device'],
  })
  // Keep the agent token separate from the paired browser's cookie.
  async function send(target: Record<string, unknown>) {
    const response = await request.post(planner.origin + '/api/ops/show_on_device', {
      data: { operation_id: randomUUID(), ...target },
      headers: { Authorization: 'Bearer ' + token },
      failOnStatusCode: true,
    })
    return response.json()
  }
  async function show(
    target: Record<string, unknown>,
    expected: 'opened' | 'offered' = 'opened',
    receiver = page,
  ) {
    // A slow browser can acknowledge after the agent has received "sent".
    await Promise.all([
      action(receiver, expected === 'opened' ? 'opened' : 'offer'),
      send(target).then((reply) => expect([expected, 'sent']).toContain(reply.status)),
    ])
  }
  return { send, show, revoke: () => owner(page, planner, 'revoke', { id }) }
}

const test = base.extend<{ agent: Awaited<ReturnType<typeof register>> }>({
  agent: async ({ page, planner, request }, use) => {
    // The shared fixture already loaded the app. Observe a fresh foreground connection.
    await Promise.all([stream(page), page.reload()])
    await page.getByRole('main').waitFor()
    await use(await register(page, planner, request))
  },
})

test('agent displays set Focus explicitly and Back restores the window setting', async ({
  page,
  planner,
  agent,
}) => {
  await planner.op('create_view', { name: 'Work', all_lists: true, focus_on_open: 'on' })
  const star = button(page, 'Focus')
  await agent.show({ screen: 'lists', view: 'Work' })
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await agent.show({ screen: 'lists', view: 'Work', focus: false })
  await expect(star).toHaveAttribute('aria-pressed', 'false')
  await page.goBack()
  await expect(star).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.activeView')).toHaveText('Work')
  await agent.show({ screen: 'day' })
  await expect(star).toHaveAttribute('aria-pressed', 'false')
})

for (const [device, width, touch] of [
  ['Desktop', 1440, false],
  ['Narrow desktop', 620, false],
  ['Tablet', 1024, true],
  ['Phone', 384, true],
] as const) {
  test.describe(device, () => {
    test.use({
      isMobile: touch,
      hasTouch: touch,
      viewport: { width, height: 780 },
      colorScheme: touch ? 'dark' : 'light',
    })

    test('only the current tab stays highlighted when an agent switches screens', async ({ page, agent }) => {
      const lists = tab(page, 'Lists')
      const day = tab(page, 'Day')
      const selected = await lists.evaluate((el) => {
        const { backgroundColor, color } = getComputedStyle(el)
        return { backgroundColor, color }
      })
      const hoverColor = await (touch ? day : page.locator('html')).evaluate((el) => getComputedStyle(el).color)
      if (touch) await lists.tap()
      else await lists.hover()
      await agent.show({ screen: 'lists', list: 'Inbox' })
      await expect(lists).toHaveCSS('background-color', selected.backgroundColor)
      await agent.show({ screen: 'day' })
      const nav = page.getByRole('navigation', { name: 'Main' })
      await expect(nav.locator('button[aria-current="page"]')).toHaveText(['Day'])
      expect(await lists.evaluate((el) => el.matches(':hover'))).toBe(true)
      await expect(lists).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      await expect(lists).toHaveCSS('color', hoverColor)
      expect(selected.backgroundColor).not.toBe('rgba(0, 0, 0, 0)')
      await expect(day).toHaveCSS('background-color', selected.backgroundColor)
      await expect(day).toHaveCSS('color', selected.color)
    })
  })
}

phoneTest('Android leaves inactive tabs neutral even with a mouse', async ({ phone }) => {
  await phone.open()
  const day = tab(phone.page, 'Day')
  const neutral = await day.evaluate((el) => getComputedStyle(el).color)
  await day.hover()
  await expect(day).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(day).toHaveCSS('color', neutral)
})

test('two foreground devices require a choice and only the named device switches', async ({
  page,
  planner,
  browser,
  agent,
}) => {
  const tablet = await browser.newPage({ viewport: { width: 390, height: 844 } })
  try {
    const name = 'Kitchen tablet'
    const { id } = await owner(tablet, planner, 'pair', { name, code: await planner.code() })
    await Promise.all([stream(tablet), tablet.goto(planner.origin)])
    await expect(tab(tablet, 'Lists')).toHaveAttribute('aria-current', 'page')
    const reply = await agent.send({ screen: 'calendar' })
    expect(reply.status).toBe('choose_device')
    expect(reply.choices).toHaveLength(2)
    expect(reply.choices).toContainEqual({ id, name })
    await agent.show({ screen: 'day', date: 'tomorrow', device: name }, 'opened', tablet)
    await expect(tab(tablet, 'Day')).toHaveAttribute('aria-current', 'page')
    await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
    await tablet.goBack()
    await expect(tab(tablet, 'Lists')).toHaveAttribute('aria-current', 'page')
  } finally {
    await tablet.close()
  }
})

test('Back restores a filter-only change, then the previous saved view, list and search', async ({
  page,
  planner,
  agent,
}) => {
  const inbox = (await planner.state()).lists[0].id
  const { id: list_id } = await planner.op('create_list', { name: 'Atlas' })
  const tags = [(await planner.op('create_tag', { name: 'design' })).id]
  await planner.op('create_view', { name: 'Work', lists: [inbox, list_id] })
  await planner.op('create_view', { name: 'Personal', lists: [inbox] })
  await planner.op('create_task', { list_id: inbox, title: 'Draft message', tags })
  await planner.op('create_task', { list_id, title: 'Draft FAQ', tags })
  await planner.op('create_task', { list_id, title: 'Draft report' })
  await planner.op('create_task', { list_id, title: 'Send mockups', tags })
  const done = await planner.op('create_task', { list_id, title: 'Draft brief', tags })
  await planner.op('complete_task', { id: done.id, expected_revision: done.revision })
  const seq = (await planner.state()).seq
  await button(page, 'Personal').press('Enter')
  await button(page, 'Inbox').press('Enter')
  await filter(page).fill('message')
  await filter(page).blur()
  const rows = page.locator('.entries .listTitle')
  await expect(rows).toHaveText(['Draft message'])
  const target = { screen: 'lists', view: 'Work', list: 'Atlas', tag: 'design' }
  await agent.show({ ...target, status: 'open', query: 'Draft' })
  await expect(page.locator('.activeView')).toHaveText('Work')
  await expect(page.locator('.activeList')).toHaveText('Atlas')
  await expect(button(page, 'Clear tag')).toBeVisible()
  await expect(rows).toHaveText(['Draft FAQ'])
  await agent.show({ ...target, status: 'completed', query: 'brief' })
  await expect(button(page, 'Done')).toHaveAttribute('aria-pressed', 'true')
  await expect(filter(page)).toHaveValue('brief')
  await expect(rows).toHaveText(['Draft brief'])
  await page.goBack()
  await expect(button(page, 'Open')).toHaveAttribute('aria-pressed', 'true')
  await expect(filter(page)).toHaveValue('Draft')
  await expect(rows).toHaveText(['Draft FAQ'])
  await page.goBack()
  await expect(page.locator('.activeView')).toHaveText('Personal')
  await expect(page.locator('.activeList')).toHaveText('Inbox')
  await expect(filter(page)).toHaveValue('message')
  await expect(rows).toHaveText(['Draft message'])
  expect((await planner.state()).seq).toBe(seq)
})

test('an agent can filter Day, then show Everything, with custom rules restored by Back', async ({
  page,
  planner,
  agent,
}) => {
  const day = '2032-05-03'
  const work = (await planner.state()).lists[0].id
  const daily = (await planner.op('create_list', { name: 'Daily' })).id
  const travel = (await planner.op('create_list', { name: 'Holiday Travel' })).id
  const errands = (await planner.op('create_tag', { name: 'errands' })).id
  for (const [title, list_id] of [
    ['Call office', work],
    ['Pack bags', travel],
    ['Water garden', daily],
    ['Buy milk', daily],
  ]) {
    const { id } = await planner.op('create_task', { title, list_id, tags: title === 'Buy milk' ? [errands] : [] })
    await planner.op('add_to_day_list', { task_id: id, day })
  }
  const before = await planner.state()
  await agent.show({
    screen: 'day',
    date: day,
    filter: { lists: ['Daily', 'Holiday Travel'], tags_none: ['errands'] },
  })
  const rows = page.locator('.agendaTask .listTitle')
  await expect(rows).toHaveText(['Pack bags', 'Water garden'])
  const edit = button(page, 'Edit custom filter · 2 lists +1')
  await expect(edit).toBeVisible()
  await agent.show({ screen: 'day', date: day })
  await expect(rows).toHaveCount(4)
  await expect(edit).toHaveCount(0)
  await page.goBack()
  await expect(rows).toHaveText(['Pack bags', 'Water garden'])
  await quickEntry(page).fill('Leave this draft here')
  await edit.click()
  const dialog = page.getByRole('dialog', { name: 'Custom filter' })
  await expect(button(dialog, 'Remove #errands from None of')).toBeVisible()
  await button(dialog, 'Apply').click()
  await expect(quickEntry(page)).toHaveValue('Leave this draft here')
  expect(await planner.state()).toEqual(before)
})

test('applying an agent filter unchanged keeps the independent tag and quick entry', async ({
  page,
  planner,
  agent,
}) => {
  await planner.op('create_list', { name: 'Work' })
  await planner.op('create_tag', { name: 'email' })
  await agent.show({ screen: 'lists', tag: 'email', filter: { exclude_lists: ['Work'] } })
  const draft = quickEntry(page)
  await draft.fill('Send a reminder')
  await button(page, 'Edit custom filter · Except Work').click()
  await button(page.getByRole('dialog', { name: 'Custom filter' }), 'Apply').click()
  await expect(draft).toHaveValue('Send a reminder')
  await expect(button(page, 'Clear tag')).toBeVisible()
  await draft.clear()
  await button(page, 'Clear custom filter').click()
  await expect(button(page, 'Clear tag')).toBeVisible()
})

test('an offer follows list identity and lets the user reopen the last custom rules', async ({
  page,
  planner,
  agent,
}) => {
  const work = await planner.op('create_list', { name: 'Work' })
  await planner.op('create_task', { title: 'Prepare budget', list_id: work.id })
  const draft = quickEntry(page)
  await draft.fill('Busy')
  await agent.show({ screen: 'lists', filter: { exclude_lists: ['Work'] } }, 'offered')
  await expect(offer(page)).toContainText('Except Work')
  await planner.op('rename_list', { id: work.id, expected_revision: work.revision, name: 'Office' })
  const replacement = await planner.op('create_list', { name: 'Work' })
  await planner.op('create_task', { title: 'Other work', list_id: replacement.id })
  await expect(offer(page)).toContainText('Except Office')
  await draft.clear()
  await Promise.all([action(page, 'opened'), button(offer(page), 'Open').click()])
  await expect(page.locator('.entries .listTitle')).toHaveText(['Other work'])
  await button(page, 'Clear custom filter').click()
  await expect(page.locator('.entries .listTitle')).toHaveCount(2)
  await button(page, 'Custom filter…').click()
  const dialog = page.getByRole('dialog', { name: 'Custom filter' })
  await expect(button(dialog, 'Office')).toHaveAttribute('aria-pressed', 'true')
  await button(dialog, 'Apply').click()
  await expect(page.locator('.entries .listTitle')).toHaveText(['Other work'])
})

test('Day and Calendar keep their dates, filters and range on Back and can reveal Overdue today', async ({
  page,
  planner,
  agent,
}) => {
  const list_id = (await planner.state()).lists[0].id
  await planner.op('create_task', { list_id, title: 'Return form', due: '2020-01-01' })
  const date = '2032-02-03'
  const target = { screen: 'day', date, status: 'all', query: 'Train' }
  await agent.show(target)
  const day = page.locator('.dayEntries')
  await expect(day).toHaveAttribute('data-day', String(fromISO(date)))
  const range = page.getByRole('group', { name: 'Calendar range' })
  const singleDay = page.locator('.dayTasks')
  await agent.show({ screen: 'calendar', date: '2032-03-04', mode: 'day' })
  await expect(button(range, 'Day')).toHaveAttribute('aria-pressed', 'true')
  await expect(singleDay).toHaveAttribute('data-day', String(fromISO('2032-03-04')))
  await agent.show({ screen: 'calendar', date: '2032-04-05', mode: 'week' })
  await expect(button(range, 'Week')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.dayHead.selected')).toHaveAttribute('data-day', String(fromISO('2032-04-05')))
  await page.goBack()
  await expect(button(range, 'Day')).toHaveAttribute('aria-pressed', 'true')
  await expect(singleDay).toHaveAttribute('data-day', String(fromISO('2032-03-04')))
  await page.goBack()
  await expect(day).toHaveAttribute('data-day', String(fromISO(date)))
  await expect(filter(page)).toHaveValue('Train')
  await expect(button(page, 'All')).toHaveAttribute('aria-pressed', 'true')
  await agent.show({ screen: 'day', section: 'overdue' })
  await expect(button(page, 'Jump to today')).toHaveAttribute('aria-current', 'date')
  await expect(button(page, 'Overdue (1)')).toHaveAttribute('aria-expanded', 'true')
  await expect(page.locator('.planningSection.overdue .listTitle')).toHaveText('Return form')
})

test('a task opens by ID outside the selected list and a later offer protects its draft', async ({
  page,
  planner,
  agent,
}) => {
  const { id: list_id } = await planner.op('create_list', { name: 'Atlas' })
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Review layout' })
  await button(page, 'Inbox').press('Enter')
  await agent.show({ screen: 'task', task_id })
  const editor = page.getByRole('dialog')
  const title = editor.getByLabel('Title', { exact: true })
  await expect(title).toHaveValue('Review layout')
  await title.fill('Review new layout')
  await agent.show({ screen: 'day' }, 'offered')
  await Promise.all([action(page, 'dismiss'), button(offer(page), 'Dismiss').press('Enter')])
  await expect(offer(page)).toHaveCount(0)
  await expect(title).toHaveValue('Review new layout')
  await agent.show({ screen: 'day' }, 'offered')
  await agent.show({ screen: 'calendar' }, 'offered')
  await expect(offer(page)).toContainText('Calendar')
  const open = button(offer(page), 'Open')
  await open.press('Enter')
  await expect(offer(page)).toContainText('Finish the current dialog first.')
  await expect(title).toHaveValue('Review new layout')
  expect((await planner.state()).items[0].title).toBe('Review layout')
  await button(editor, 'Save').press('Enter')
  await expect(editor).toHaveCount(0)
  await Promise.all([action(page, 'opened'), open.press('Enter')])
  await expect(tab(page, 'Calendar')).toHaveAttribute('aria-current', 'page')
  expect((await planner.state()).items[0].title).toBe('Review new layout')
})

test('a checklist opens outside the selected list and only checking a step changes the task', async ({
  page,
  planner,
  agent,
}) => {
  const { id: list_id } = await planner.op('create_list', { name: 'Travel' })
  const { id: task_id } = await planner.op('create_task', {
    list_id,
    title: 'Pack for the trip',
    checklist: [{ title: 'Check passport' }],
  })
  await button(page, 'Inbox').press('Enter')
  const before = (await planner.state()).items
  await agent.show({ screen: 'checklist', task_id })
  const panel = page.getByRole('dialog', { name: 'Checklist' })
  await expect(panel).toContainText('Pack for the trip')
  const step = panel.getByLabel('Check passport')
  await expect(step).not.toBeChecked()
  expect((await planner.state()).items).toEqual(before)
  await step.check()
  await button(panel, 'Done').click()
  await expect(panel).toHaveCount(0)
  await expect(page.locator('.activeList')).toHaveText('Inbox')
  const [task] = (await planner.state()).items
  expect(task.checklist[0].done).toBe(true)
  expect(task.done).toBe(false)
})

test('an empty checklist opens the task editor ready for its first step', async ({ page, planner, agent }) => {
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Plan the trip' })
  await agent.show({ screen: 'checklist', task_id })
  const editor = page.getByRole('dialog')
  await expect(editor.getByLabel('Title', { exact: true })).toHaveValue('Plan the trip')
  await expect(editor.getByLabel('New step')).toBeFocused()
  expect((await planner.state()).items[0].checklist).toEqual([])
})

test.describe('Checklist offers on mobile', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 384, height: 780 } })

  test('Open dismisses a sidebar left open after selecting a list', async ({ page, planner, agent }) => {
    const list_id = (await planner.state()).lists[0].id
    const { id: task_id } = await planner.op('create_task', {
      list_id,
      title: 'Plan the trip',
      checklist: [{ title: 'Book the train' }],
    })
    await button(page, 'Toggle sidebar').tap()
    await button(page, 'Settings').tap()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('checkbox', { name: 'Keep sidebar open after selections' }).check()
    await expect.poll(async () => (await planner.state()).settings.keepSidebarOpen).toBe(true)
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    await button(page, 'Toggle sidebar').tap()
    await button(page, 'Inbox').tap()
    await expect(page.locator('.activeList')).toHaveText('Inbox')
    await agent.show({ screen: 'checklist', task_id }, 'offered')
    await expect(offer(page)).toContainText('Checklist')
    await expect(button(page, 'Dismiss sidebar')).toBeVisible()
    await Promise.all([action(page, 'opened'), button(offer(page), 'Open').tap()])
    const panel = page.getByRole('dialog', { name: 'Checklist' })
    await expect(panel.getByLabel('Book the train')).toBeVisible()
    await button(panel, 'Done').tap()
    await expect(panel).toHaveCount(0)
    await expect(button(page, 'Dismiss sidebar')).toHaveCount(0)
    await expect(page.locator('.activeList')).toHaveText('Inbox')
  })

  test('a display request waits even after a preset leaves estimate inputs unfocused', async ({
    page,
    planner,
    agent,
  }) => {
    const list_id = (await planner.state()).lists[0].id
    await planner.op('create_task', { list_id, title: 'Pack' })
    await button(page, 'Edit estimates').tap()
    await button(page, '15 minutes').tap()
    await agent.show({ screen: 'day' }, 'offered')
    await button(offer(page), 'Open').tap()
    await expect(offer(page)).toContainText('Finish the current action first.')
    await expect(page.getByRole('textbox', { name: 'Pack, minutes' })).toHaveValue('15')
    await button(page, 'Save').tap()
    await expect(page.getByRole('region', { name: 'Edit estimates' })).toHaveCount(0)
    // An in-progress tap or a pending save also blocks an explicit Open.
    await expect(button(page, 'Edit estimates')).toBeEnabled()
    await expect(page.locator('.workspace :active')).toHaveCount(0)
    await Promise.all([action(page, 'opened'), button(offer(page), 'Open').tap()])
    await expect(page.locator('.dayPage')).toBeVisible()
  })

  test('Open still protects a quick entry draft and selected tasks', async ({ page, planner, agent }) => {
    const list_id = (await planner.state()).lists[0].id
    const { id: task_id } = await planner.op('create_task', { list_id, title: 'Pack' })
    const draft = quickEntry(page)
    await draft.fill('Print tickets')
    await button(page, 'Toggle sidebar').tap()
    await agent.show({ screen: 'checklist', task_id }, 'offered')
    const open = button(offer(page), 'Open')
    await open.tap()
    await expect(offer(page)).toContainText('Add or clear the new task first.')
    await expect(draft).toHaveValue('Print tickets')
    await button(page, 'Toggle sidebar').tap()
    await draft.clear()
    await button(page, 'Actions for Pack').tap()
    await page.getByRole('menuitem', { name: 'Select tasks' }).tap()
    const selection = page.getByRole('toolbar', { name: 'Selected tasks' })
    await expect(selection).toContainText('1 selected')
    await button(page, 'Toggle sidebar').tap()
    await open.tap()
    await expect(offer(page)).toContainText('Finish the current action first.')
    await expect(button(page, 'Dismiss sidebar')).toBeVisible()
    await expect(selection).toContainText('1 selected')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})

test('quick entry blocks a switch and a revoked agent cannot open a pending offer', async ({ page, agent }) => {
  const draft = quickEntry(page)
  await draft.fill('Print tickets')
  await draft.blur()
  await agent.show({ screen: 'day' }, 'offered')
  await expect(draft).toHaveValue('Print tickets')
  await agent.revoke()
  await draft.clear()
  const [answer] = await Promise.all([action(page, 'open'), button(offer(page), 'Open').click()])
  expect(answer.target).toBeNull()
  await expect(offer(page)).toHaveCount(0)
  await expect(page.getByText('This display request is no longer available.')).toBeVisible()
  await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
})

test('a hidden browser drops its offer and reconnects without replaying requests', async ({ page, agent }) => {
  const visibility = async (hidden: boolean) => {
    await Promise.all([
      stream(page, !hidden),
      page.evaluate((hidden) => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: hidden ? 'hidden' : 'visible',
        })
        document.dispatchEvent(new Event('visibilitychange'))
      }, hidden),
    ])
  }
  await quickEntry(page).fill('Buy coffee')
  await agent.show({ screen: 'day' }, 'offered')
  await expect(offer(page)).toBeVisible()
  await visibility(true)
  expect((await agent.send({ screen: 'calendar' })).status).toBe('unavailable')
  await visibility(false)
  await expect(quickEntry(page)).toHaveValue('Buy coffee')
  await expect(offer(page)).toHaveCount(0)
  await quickEntry(page).clear()
  await quickEntry(page).blur()
  await agent.show({ screen: 'day' })
  await expect(tab(page, 'Day')).toHaveAttribute('aria-current', 'page')
  await page.goBack()
  await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
})

for (const during of ['idle', 'editing', 'revoked', 'switching'] as const) {
  phoneTest(
    'phone waits for a just-created task and rechecks before opening while ' + during,
    async ({ page, phone, planner, request }) => {
      const agent = await register(page, planner, request)
      const screen = phone.page
      await screen.setViewportSize({ width: 380, height: 800 })
      await phone.open(true)
      const deliver = await phone.watchDisplay()
      const list_id = (await planner.state()).lists[0].id
      const { id: task_id } = await planner.op('create_task', { list_id, title: 'Water plants' })
      const reply = agent.send({ device: 'Phone', screen: 'task', task_id })
      await deliver()
      await expect.poll(() => phone.refreshes).toBe(1)
      expect(phone.displayActions).toEqual(['open'])
      expect(phone.snapshot.items).toHaveLength(0)
      const editor = screen.getByRole('dialog')
      if (during === 'editing') await quickEntry(screen).fill('Keep typing')
      if (during === 'revoked') await agent.revoke()
      if (during === 'switching') await phone.notify({ event: 'display_clear' })
      await phone.pull()
      if (during === 'switching') {
        // The plan still catches up, but a retired stream cannot recheck
        // the old request through the newly selected address.
        await expect(screen.locator('.listTitle')).toHaveText('Water plants')
        expect((await reply).status).toBe('sent')
        expect(phone.displayActions).toEqual(['open'])
        await expect(editor).toHaveCount(0)
        await expect(offer(screen)).toHaveCount(0)
        return
      }
      await expect.poll(() => phone.displayActions.length).toBeGreaterThanOrEqual(3)
      if (during === 'idle') {
        await expect(editor.getByLabel('Title', { exact: true })).toHaveValue('Water plants')
        expect(phone.displayActions.at(-1)).toBe('opened')
        expect(await screen.evaluate(() => window.plannerBack?.())).toBe(true)
        await expect(editor).toHaveCount(0)
        expect(await screen.evaluate(() => window.plannerBack?.())).toBe(true)
        await expect(button(screen, 'Dismiss sidebar')).toBeVisible()
      } else if (during === 'editing') {
        await expect(offer(screen)).toBeVisible()
        await expect(quickEntry(screen)).toHaveValue('Keep typing')
        await expect(editor).toHaveCount(0)
      } else {
        expect(phone.displayActions.at(-1)).toBe('unavailable')
        await expect(editor).toHaveCount(0)
        await expect(offer(screen)).toHaveCount(0)
      }
      expect(['sent', { idle: 'opened', editing: 'offered', revoked: 'unavailable' }[during]]).toContain(
        (await reply).status,
      )
      expect(phone.network).toEqual([])
    },
  )
}

phoneTest(
  'phone waits for a new step before opening a checklist and Back closes it',
  async ({ page, phone, planner, request }) => {
    const agent = await register(page, planner, request)
    const screen = phone.page
    await screen.setViewportSize({ width: 380, height: 800 })
    const list_id = (await planner.state()).lists[0].id
    const { id: task_id } = await planner.op('create_task', { list_id, title: 'Pack' })
    await phone.open(true)
    const deliver = await phone.watchDisplay()
    await planner.op('create_step', { task_id, title: 'Find passport' })
    const reply = agent.send({ device: 'Phone', screen: 'checklist', task_id })
    await deliver()
    await expect.poll(() => phone.refreshes).toBe(1)
    expect(phone.snapshot.items[0].checklist).toEqual([])
    await expect(screen.getByRole('dialog')).toHaveCount(0)
    await phone.pull()
    const panel = screen.getByRole('dialog', { name: 'Checklist' })
    await expect(panel.getByLabel('Find passport')).toBeVisible()
    await expect.poll(() => phone.displayActions.at(-1)).toBe('opened')
    expect(['sent', 'opened']).toContain((await reply).status)
    expect(await screen.evaluate(() => window.plannerBack?.())).toBe(true)
    await expect(panel).toHaveCount(0)
    expect(phone.network).toEqual([])
  },
)

phoneTest(
  'phone opens an agent filter after syncing its new source lists',
  async ({ page, phone, planner, request }) => {
    const agent = await register(page, planner, request)
    const screen = phone.page
    await screen.setViewportSize({ width: 360, height: 780 })
    await phone.open(true)
    const deliver = await phone.watchDisplay()
    const work = await planner.op('create_list', { name: 'Work' })
    const inbox = (await planner.state()).lists[0].id
    await planner.op('create_task', { title: 'Home', list_id: inbox })
    await planner.op('create_task', { title: 'Meeting', list_id: work.id })
    const reply = agent.send({ device: 'Phone', screen: 'lists', filter: { exclude_lists: ['Work'] } })
    await deliver()
    await expect.poll(() => phone.refreshes).toBe(1)
    await phone.pull()
    await expect(button(screen, 'Edit custom filter · Except Work')).toBeInViewport()
    await expect(screen.locator('.entries .listTitle')).toHaveText(['Home'])
    expect(['sent', 'opened']).toContain((await reply).status)
    await expect.poll(() => phone.displayActions.at(-1)).toBe('opened')
    expect(phone.snapshot.views).toHaveLength(0)
  },
)

test('a displayed filter leaves the hand-built filter available from Everything', async ({
  page,
  planner,
  agent,
}) => {
  await planner.op('create_list', { name: 'Work' })
  await planner.op('create_list', { name: 'Daily' })
  await planner.op('create_tag', { name: 'call' })
  const custom = button(page, 'Custom filter…')
  await custom.click()
  const dialog = page.getByRole('dialog', { name: 'Custom filter' })
  await button(dialog, 'Work').click()
  await button(dialog, 'Apply').click()
  await agent.show({ screen: 'lists', filter: { exclude_lists: ['Daily'] }, tag: 'call' })
  await expect(page.locator('.activeView')).toHaveText('Except Daily')
  await expect(button(page, 'Clear tag')).toBeVisible()
  await button(page, 'Everything').click()
  await expect(button(page, 'Clear tag')).toHaveCount(0)
  await custom.click()
  await expect(button(dialog, 'Work')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(dialog, 'Daily')).toHaveAttribute('aria-pressed', 'false')
})

test('show blank estimates, fill them in, and return to the previous estimate filter', async ({
  agent,
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const date = '2032-05-03'
  for (const [title, estimate_minutes] of [['Quick', 5], ['Medium', 15], ['Unrated']] as const) {
    const { id } = await planner.op('create_task', { list_id, title, estimate_minutes })
    await planner.op('add_to_day_list', { task_id: id, day: date })
  }
  const before = await planner.state()
  await agent.show({ screen: 'day', date, filter: { min_estimate_minutes: 15, max_estimate_minutes: 15 } })
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Medium'])
  await expect(button(page, 'Edit custom filter · 15 min')).toBeVisible()
  const rows = page.locator('.entries .listTitle')
  await agent.show({ screen: 'lists', filter: { no_estimate: true } })
  await expect(rows).toHaveText(['Unrated'])
  await expect(button(page, 'Edit custom filter · No estimate')).toBeVisible()
  expect(await planner.state()).toEqual(before)
  await button(page, 'Edit estimates').click()
  const editor = page.getByRole('region', { name: 'Edit estimates' })
  await expect(editor.getByRole('textbox')).toHaveCount(1)
  await button(editor, '10 minutes').click()
  await button(editor, 'Save').click()
  await expect(editor).toHaveCount(0)
  await expect(rows).toHaveCount(0)
  await expect(button(page, 'Edit custom filter · No estimate')).toBeVisible()
  await page.goBack()
  await expect(page.locator('.agendaTask .listTitle')).toHaveText(['Medium'])
  await agent.show({ screen: 'lists', filter: { max_estimate_minutes: 10 } })
  await expect(rows).toHaveText(['Quick', 'Unrated'])
  await page.reload()
  await expect(rows).toHaveText(['Quick', 'Unrated'])
  await button(page, 'Edit custom filter · 10 min or less').click()
  const dialog = page.getByRole('dialog', { name: 'Custom filter' })
  await expect(dialog.getByRole('combobox', { name: 'Estimate', exact: true })).toHaveValue('At most')
  await expect(dialog.getByLabel('Estimate in minutes')).toHaveValue('10')
  await button(dialog, 'Reset').click()
  await button(dialog, 'Apply').click()
  await expect(rows).toHaveCount(3)
})

phoneTest(
  'phone can edit and save a temporary estimate filter without losing either bound',
  async ({ page, phone, planner, request }, info) => {
    const agent = await register(page, planner, request)
    const list_id = (await planner.state()).lists[0].id
    await planner.op('create_task', { list_id, title: 'Reply', estimate_minutes: 5 })
    await planner.op('create_task', { list_id, title: 'Review', estimate_minutes: 10 })
    await planner.op('create_task', { list_id, title: 'Draft' })
    const screen = phone.page
    await screen.setViewportSize({ width: 360, height: 780 })
    await phone.open(true)
    const deliver = await phone.watchDisplay()
    const reply = agent.send({ device: 'Phone', screen: 'lists', filter: { no_estimate: true } })
    await deliver()
    const rows = screen.locator('.entries .listTitle')
    await expect(rows).toHaveText(['Draft'])
    expect(['sent', 'opened']).toContain((await reply).status)
    await button(screen, 'Edit custom filter · No estimate').click()
    const form = screen.getByRole('dialog', { name: 'Custom filter' })
    const mode = form.getByRole('combobox', { name: 'Estimate', exact: true })
    await expect(mode).toHaveValue('No estimate')
    await mode.selectOption('Between')
    const min = form.getByLabel('Minimum estimate in minutes')
    const max = form.getByLabel('Maximum estimate in minutes')
    await expect
      .poll(async () => {
        const bar = await form.locator('.filterActions').boundingBox()
        const input = await max.boundingBox()
        return !!bar && !!input && input.y >= 0 && input.y + input.height <= bar.y
      })
      .toBe(true)
    await min.fill('5')
    await max.fill('10')
    await expect(form.locator('form').getByRole('status')).toContainText('2 tasks')
    await expect(form).toBeInViewport()
    expect(await form.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true)
    await screen.screenshot({ path: info.outputPath('estimate-range-phone.png') })
    await button(form, 'Save as view').click()
    const naming = screen.getByRole('dialog', { name: 'Save as view', exact: true })
    await expect(naming).toContainText('5–10 min')
    await naming.getByLabel('View name').fill('Quick wins')
    await button(naming, 'Save view').click()
    await expect(rows).toHaveText(['Reply', 'Review'])
    expect(phone.snapshot.views[0]).toMatchObject({
      min_estimate_minutes: 5,
      max_estimate_minutes: 10,
      no_estimate: false,
    })
    await phone.settleLostReply()
    expect((await planner.state()).views[0]).toMatchObject({
      min_estimate_minutes: 5,
      max_estimate_minutes: 10,
      no_estimate: false,
    })
  },
)

test('Calendar shows sessions by task estimate, independently of booked time', async ({
  page,
  planner,
  agent,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const day = '2032-05-03'
  await planner.op('create_event', { list_id, title: 'Meeting', day, start: '09:00' })
  for (const [title, estimate_minutes, start, minutes] of [
    ['Quick job', 10, '10:00', 60],
    ['Big job', 60, '11:00', 10],
    ['Unknown job', undefined, '12:00', 10],
  ] as const) {
    const { id } = await planner.op('create_task', { list_id, title, estimate_minutes })
    await planner.op('schedule_session', { task_id: id, day, start, minutes })
  }
  const target = { screen: 'calendar', mode: 'day', date: day }
  const blocks = page.locator('.blockItem')
  await agent.show({ ...target, filter: { max_estimate_minutes: 10 } })
  await expect(blocks).toHaveCount(1)
  await expect(blocks).toContainText('Quick job')
  await agent.show({ ...target, filter: { no_estimate: true } })
  await expect(blocks).toHaveCount(1)
  await expect(blocks).toContainText('Unknown job')
  await button(page, 'Clear custom filter').click()
  await expect(blocks).toHaveCount(4)
})

test('a temporary Day time filter follows the date and keeps scheduled tasks out of the untimed side', async ({
  agent,
  page,
  planner,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const date = '2032-05-03'
  const task = async (title: string, estimate_minutes: number) => {
    const { id: task_id } = await planner.op('create_task', { title, list_id, estimate_minutes })
    await planner.op('add_to_day_list', { task_id, day: date })
    return task_id
  }
  const first = await task('Book tickets', 5)
  const second = await task('Send schedule', 10)
  await task('Write draft', 20)
  await planner.op('schedule_session', { task_id: first, day: '2032-05-04', start: '09:00' })
  for (const start of ['10:00', '14:00'])
    await planner.op('schedule_session', { task_id: second, day: date, start })
  await planner.op('create_event', { list_id, title: 'Check-in', day: date, start: '12:00' })
  await planner.op('create_task', { list_id, title: 'Due only', due: date })
  const initial = await planner.state()
  const day = { screen: 'day', date }
  const untimed = page.locator('.agendaTask .listTitle')
  const timed = page.locator('.agendaRow .agendaTitle')
  await agent.show({ ...day, has_time_slot: false, filter: { max_estimate_minutes: 10 } })
  await expect(untimed).toHaveText(['Book tickets'])
  await expect(timed).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'On the calendar' })).toHaveCount(0)
  await expect(page.locator('.planningSection')).toHaveCount(0)
  await expect(button(page, 'Clear time filter · No time')).toBeVisible()
  await agent.show({ ...day, has_time_slot: true })
  await expect(untimed).toHaveCount(0)
  await expect(quickEntry(page)).toHaveCount(0)
  await expect(timed).toHaveText(['Send schedule', 'Check-in', 'Send schedule'])
  await expect(page.locator('.planningSection')).toHaveCount(0)
  await filter(page).fill('Book tickets')
  await expect(timed).toHaveCount(0)
  await expect(page.getByText('No matching sessions or appointments.')).toBeVisible()
  await filter(page).clear()
  await button(page, 'Edit estimates').click()
  const editor = page.getByRole('region', { name: 'Edit estimates' })
  await expect(editor.getByRole('textbox')).toHaveCount(1)
  await expect(editor).not.toContainText('Book tickets')
  await button(editor, 'Cancel').click()
  await page.goBack()
  await expect(untimed).toHaveText(['Book tickets'])
  await expect(timed).toHaveCount(0)
  await button(page, 'Clear time filter · No time').click()
  await expect(timed).toHaveText(['Send schedule', 'Send schedule'])
  await expect(untimed).toHaveText(['Book tickets'])
  await expect(button(page, 'Clear custom filter')).toBeVisible()
  await agent.show({ ...day, has_time_slot: true })
  await agent.show(day)
  await expect(untimed).toHaveText(['Book tickets', 'Write draft'])
  await expect(timed).toHaveCount(3)
  await expect(page.locator('.activeFilters')).toHaveCount(0)
  expect(await planner.state()).toEqual(initial)
})

phoneTest(
  'a time-slot display request on the phone composes with other filters and follows new sessions',
  async ({ page, phone, planner, request }, info) => {
    const agent = await register(page, planner, request)
    const { id: list_id } = await planner.op('create_list', { name: 'Work' })
    const { id: task_id } = await planner.op('create_task', { list_id, title: 'Mail form', estimate_minutes: 5 })
    const day = '2032-05-03'
    await planner.op('add_to_day_list', { task_id, day })
    const screen = phone.page
    await screen.setViewportSize({ width: 360, height: 780 })
    await phone.open(true)
    const deliver = await phone.watchDisplay()
    const reply = agent.send({
      device: 'Phone',
      screen: 'day',
      date: day,
      has_time_slot: false,
      list: 'Work',
      filter: { max_estimate_minutes: 10 },
    })
    await deliver()
    const clear = button(screen, 'Clear time filter · No time')
    await expect(screen.locator('.agendaTask .listTitle')).toHaveText('Mail form')
    await expect(clear).toBeInViewport()
    expect(['sent', 'opened']).toContain((await reply).status)
    await screen.screenshot({ path: info.outputPath('slots.png'), animations: 'disabled' })
    await planner.op('schedule_session', { task_id, day, start: '10:15' })
    await phone.pull()
    await expect(screen.locator('.agendaTask,.agendaRow')).toHaveCount(0)
    await expect(screen.getByText('No matching Day tasks without a time slot.')).toBeVisible()
    await clear.click()
    await expect(screen.locator('.agendaRow .agendaTitle')).toHaveText('Mail form')
    await expect(button(screen, 'Clear list filter · Work')).toBeVisible()
    await expect(button(screen, 'Clear custom filter')).toBeVisible()
    expect(phone.snapshot.views).toHaveLength(0)
  },
)

test('a view slot rule and a temporary custom rule use the right dates and preserve Missed', async ({
  page,
  planner,
  agent,
}) => {
  const list_id = (await planner.state()).lists[0].id
  const { id: task_id } = await planner.op('create_task', { list_id, title: 'Callback' })
  await planner.op('schedule_session', { task_id, day: '2020-02-02', start: '09:00' })
  await planner.op('create_task', { list_id, title: 'No plan' })
  await planner.op('create_view', { name: 'Bookings', all_lists: true, has_time_slot: true })
  await agent.show({ screen: 'lists', filter: { has_time_slot: false } })
  await expect(page.locator('.entries .listTitle')).toHaveText(['No plan'])
  await agent.show({ screen: 'day', view: 'Bookings', section: 'missed' })
  await expect(page.locator('.planningSection.missed .listTitle')).toHaveText(['Callback'])
  await agent.show({ screen: 'calendar', mode: 'day', date: '2020-02-02', filter: { has_time_slot: true } })
  await expect(page.locator('.blockItem')).toContainText('Callback')
})

test('display requests wait for a focused destination and remain reachable during search', async ({
  page,
  planner,
  agent,
}) => {
  await planner.op('create_list', { name: 'Projects' })
  const trigger = pickerButton(page, 'Save in list')
  await trigger.focus()
  await agent.show({ screen: 'day' }, 'offered')
  await button(offer(page), 'Dismiss').click()
  const picker = await openPicker(page, 'Save in list')
  await picker.getByRole('combobox').fill('proj')
  await agent.show({ screen: 'calendar' }, 'offered')
  await expect(picker.getByRole('region', { name: 'Show on my device' })).toBeVisible()
  await button(offer(page), 'Dismiss').click()
  await picker.getByRole('option', { name: 'Projects' }).click()
  await expect(trigger).toHaveText('Projects')
  await expect(tab(page, 'Lists')).toHaveAttribute('aria-current', 'page')
})
