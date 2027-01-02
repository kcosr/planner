// Run with node web/test/mcp.mjs after building Planner. Uses the published
// CLI schema, a new SQLite file, a paired browser and the official MCP client.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { chromium, expect } from '@playwright/test'

const root = fileURLToPath(new URL('../../', import.meta.url))
const binary = path.resolve(process.env.PLANNER_BINARY ?? path.join(root, 'target/debug/planner'))
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PLANNER_')))
function cli(args, token, input) {
  return JSON.parse(
    execFileSync(binary, args, {
      env: token ? { ...env, PLANNER_URL: origin, PLANNER_TOKEN: token } : env,
      input: JSON.stringify(input),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    }),
  )
}

const catalog = cli(['schema'])
assert.equal(catalog.version, 19)
const names = (test) => catalog.tools.filter(test).map((t) => t.name)
const reads = names((t) => t.kind === 'read')
const writes = names((t) => t.kind === 'read' || t.kind === 'write')
const deletes = names((t) => t.kind === 'delete')
const display = names((t) => t.kind === 'display')
const all = names(() => true)
assert.equal(all.length, 87)
assert.equal(new Set(all).size, all.length)
assert.deepEqual(display, ['show_on_device'])
assert.deepEqual(
  names((t) => t.kind === 'selection'),
  ['get_selection'],
)

let cookie
let origin
const clients = []
async function request(route, data, token) {
  const res = await fetch(origin + '/api/' + route, {
    method: data === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Planner': '1',
      ...(token ? { Authorization: 'Bearer ' + token } : route !== 'pair' && { Cookie: cookie }),
    },
    body: JSON.stringify(data),
  })
  if (!res.ok) throw Error(route + ' returned ' + res.status + ' ' + (await res.text()))
  if (route === 'pair' && !data.native) {
    cookie = res.headers.get('set-cookie')?.split(';')[0]
    assert.ok(cookie)
  }
  return res.json()
}

async function discover(client, expected) {
  // listTools compiles each output schema. callTool validates structuredContent,
  // including the typed failure variant of a tool result.
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map((t) => t.name).sort(), [...expected].sort())
  for (const tool of tools) {
    const published = catalog.tools.find((t) => t.name === tool.name)
    assert.equal(tool.description, published.description)
    assert.deepEqual(tool.inputSchema, published.input_schema)
    assert.deepEqual(tool.outputSchema, published.output_schema)
    assert.equal(tool.annotations.readOnlyHint, ['read', 'selection'].includes(published.kind))
    assert.equal(tool.annotations.destructiveHint, published.kind === 'delete')
    assert.equal(tool.annotations.idempotentHint, true)
    assert.equal(tool.annotations.openWorldHint, false)
  }
}

async function agent(name, options, expected) {
  const { id, token } = await request('agents', { name, ...options })
  const client = new Client({ name: 'planner-acceptance', version: '1.0' })
  clients.push(client)
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }),
  )
  assert.equal(client.getServerVersion().name, 'planner')
  await discover(client, expected)
  assert.deepEqual(cli(['tools'], token), {
    version: catalog.version,
    tools: catalog.tools.filter((t) => expected.includes(t.name)),
  })

  const grants = async (preset, tools, visible = tools) => {
    await request('grants', { id, preset, tools })
    await discover(client, visible)
  }
  const call = async (name, args = {}, errorCode) => {
    const reply = await client.callTool({ name, arguments: args })
    assert.ok(
      reply.content.some((c) => c.type === 'text' && c.text.trim()),
      name,
    )
    const result = reply.structuredContent
    assert.ok(result, name)
    assert.equal(Boolean(reply.isError), Boolean(errorCode), name + ' ' + JSON.stringify(result.error))
    assert.equal(result.error?.code, errorCode, name)
    return errorCode ? result.error : result
  }
  const write = (name, args, error) => call(name, { operation_id: randomUUID(), ...args }, error)
  const unavailable = (name, args) =>
    assert.rejects(client.callTool({ name, arguments: args }), { code: -32602, message: /Unknown tool/ })
  return { id, token, client, grants, call, write, unavailable }
}

const edit = ({ id, revision }) => ({ id, expected_revision: revision })
const titles = (page) => page.rows.map((row) => row.title)
const ids = (page) => page.rows.map((row) => row.id)
const wednesday = '2027-01-13'
const friday = '2027-01-15'
const backlog = { view: 'Work', tags_all: ['design'], status: 'open', placement: 'none' }
const agenda = { view: 'Work', date: wednesday, layout: 'agenda' }
const launch = { text: 'Launch brief', kinds: ['task', 'session'] }
const phrase = 'End marker κίτρινο'
const notes = '# Launch\n\n' + 'details — 漢字 '.repeat(5000) + '\n\n' + phrase

// The same caller should recover the same unabridged data over all transports.
// Query times are stamped independently on each request.
async function compare({ token, call }, name, args) {
  const sdk = await call(name, args)
  const http = await request('ops/' + name, args, token)
  const cliResult = cli(['call', name, '-'], token, args)
  const withoutClock = ({ as_of, ...rest }) => rest
  for (const data of [http, cliResult]) assert.deepEqual(withoutClock(data), withoutClock(sdk), name)
  return sdk
}

async function sampleWeek({ write, call, unavailable }) {
  const create = (name) => write('create_list', { name })
  const example = (await readFile(path.join(root, 'docs/commands.md'), 'utf8')).split('## A complete exchange')[1]
  const [createArgs, receipt, failure] = Array.from(example.matchAll(/```json\n([\s\S]*?)\n```/g), (m) =>
    JSON.parse(m[1]),
  )
  const source = await call('create_list', createArgs)
  assert.deepEqual(source, receipt)
  assert.deepEqual(await call('create_list', createArgs), receipt)
  assert.deepEqual(await write('create_list', { name: createArgs.name }, 'conflict'), failure.error)
  const renamed = await write('rename_list', { ...edit(source), name: 'Atlas' })
  const atlas = await write('set_list_color', { ...edit(renamed), color: '#318A57' })
  assert.equal(atlas.id, source.id)
  await write('rename_list', { ...edit(source), name: 'Stale edit' }, 'conflict')
  const operations = await create('Operations')
  const home = await create('Home')
  const design = await write('create_tag', { name: 'design' })
  const view = await write('create_view', { name: 'Launch team', lists: [atlas.id, operations.id] })
  const work = await write('rename_view', { ...edit(view), name: 'Work' })
  assert.equal(work.id, view.id)
  const task = (list, title, extra) => write('create_task', { list_id: list.id, title, ...extra })
  const tags = [design.id]
  const faq = await task(atlas, 'Draft FAQ', { tags })
  await task(operations, 'Review onboarding checklist', { tags })
  await task(home, 'Reading', { tags })
  const mockups = await task(atlas, 'Send mockups')
  await write('add_to_day_list', { task_id: mockups.id, day: wednesday })
  await write('create_event', { list_id: home.id, title: 'Dentist', day: wednesday, start: '09:00' })
  const event = await write('create_event', {
    list_id: atlas.id,
    title: 'Launch review',
    url: 'https://meet.example.org/room',
    day: wednesday,
    start: '10:00',
  })

  const input = {
    operation_id: randomUUID(),
    list_id: atlas.id,
    title: 'Launch brief',
    notes,
    url: 'https://docs.example.org/brief#start',
    due: friday,
  }
  const brief = await write('create_task', input)
  assert.deepEqual(await write('create_task', input), brief)
  await write('create_task', { ...input, title: 'Not the same request' }, 'operation_mismatch')
  await write('set_reminder', { ...edit(brief), source: 'deadline', when_due: 'day_before' })
  const sessions = []
  for (const day of ['2027-01-11', wednesday, friday]) {
    const session = await write('schedule_session', { task_id: brief.id, day, start: '13:00', minutes: 45 })
    sessions.push(session)
  }
  await write('set_reminder', { ...edit(sessions[1]), source: 'plan', minutes_before: [15] })
  const detail = await call('get_task', { id: brief.id })
  assert.equal(detail.schedules.length, 3)
  assert.equal(detail.due_alert.configured, 'before')
  await unavailable('delete_task', { ...edit(detail), operation_id: randomUUID() })
  return { atlas, home, work, design, brief, faq, event, sessions }
}

async function checkQueries(reader, { brief, event, work, atlas, sessions }) {
  const { call } = reader
  assert.equal((await compare(reader, 'get_list', { id: atlas.id })).color, '#318a57')
  const before = await call('get_view', { id: work.id })
  assert.equal(before.title, 'Work')
  assert.ok(before.view.layouts.some((l) => l.layout === 'agenda' && l.date_rule === 'today'))
  assert.deepEqual(titles(await compare(reader, 'list_tasks', backlog)), [
    'Draft FAQ',
    'Review onboarding checklist',
  ])
  assert.deepEqual(titles(await compare(reader, 'query_view', agenda)), [
    'Send mockups',
    'Launch review',
    'Launch brief',
  ])
  assert.deepEqual(titles(await compare(reader, 'query_view', { ...agenda, has_time_slot: false })), [
    'Send mockups',
  ])
  assert.deepEqual(titles(await compare(reader, 'query_view', { ...agenda, has_time_slot: true })), [
    'Launch review',
    'Launch brief',
  ])
  const results = await compare(reader, 'search', launch)
  assert.deepEqual(ids(results), [brief.id, ...sessions.map((s) => s.id)])
  assert.ok(results.rows.every((row) => row.item_id === brief.id))
  const after = await call('get_view', { id: work.id })
  assert.deepEqual(after.view.lists, before.view.lists)
  assert.equal(after.revision, before.revision)
  assert.deepEqual((await call('search', { text: 'never-ever-listed' })).rows, [])
  assert.deepEqual(ids(await call('search', { text: phrase, kinds: ['task'] })), [brief.id])
  assert.equal((await compare(reader, 'get_task', { id: brief.id })).notes, notes)
  assert.equal((await call('get_task', { id: brief.id })).list.id, atlas.id)
  assert.equal((await call('get_event', { id: event.id })).title, 'Launch review')
  assert.equal((await compare(reader, 'get_event', { id: event.id })).url, 'https://meet.example.org/room')
  assert.equal((await compare(reader, 'get_task', { id: brief.id })).url, 'https://docs.example.org/brief#start')
  assert.deepEqual(ids(await call('search', { text: 'meet.example.org', kinds: ['event'] })), [event.id])
  const reminder = (await call('list_reminders', { date: wednesday, item_id: brief.id })).rows[0]
  assert.equal(reminder.reminder.at, '2027-01-13T12:45:00Z')
  assert.deepEqual(await call('get_reminder', { id: reminder.id }), reminder)
  const pages = []
  let cursor
  do {
    const page = await call('search', { ...launch, limit: 1, cursor })
    assert.equal(page.rows.length, 1)
    pages.push(page.rows[0])
    assert.ok(pages.length <= results.rows.length, 'non-terminating search cursor')
    cursor = page.next_cursor
  } while (cursor)
  assert.deepEqual(pages, results.rows)
}

// Pairing alone is insufficient. No browser has opened an eligible screen yet.
async function checkDisplay(planner, reader, { faq, atlas, home, design, event }) {
  const day = { operation_id: randomUUID(), screen: 'day', date: 'today' }
  for (const agent of [reader, planner]) {
    await agent.unavailable('get_selection', {})
    await agent.unavailable('show_on_device', day)
    await assert.rejects(request('ops/show_on_device', day, agent.token), /returned 403/)
  }

  await planner.grants('custom', ['get_selection'])
  await planner.call('get_selection', {}, 'forbidden')
  await planner.grants('custom', ['get_selection', 'list_tasks'])
  assert.equal((await compare(planner, 'get_selection', {})).status, 'unavailable')
  await planner.call('get_selection', { operation_id: randomUUID() }, 'invalid_input')
  await planner.grants('custom', display)
  assert.deepEqual(
    cli(['tools'], planner.token).tools.map((tool) => tool.name),
    display,
  )
  const result = await compare(planner, 'show_on_device', day)
  assert.equal(result.status, 'unavailable')
  assert.equal(result.choices, undefined)
  await planner.call('show_on_device', { ...day, date: 'tomorrow' }, 'operation_mismatch')
  await planner.unavailable('get_task', { id: faq.id })
  await planner.call('show_on_device', { screen: 'lists' }, 'invalid_input')
  await planner.write('show_on_device', { screen: 'lists', url: 'https://example.org' }, 'invalid_input')
  await planner.write('show_on_device', { screen: 'lists', mode: 'week' }, 'invalid_input')
  const task = { operation_id: randomUUID(), screen: 'task', task_id: faq.id }
  const checklist = { operation_id: randomUUID(), screen: 'checklist', task_id: faq.id }
  const filters = { view: 'Work', list: 'Atlas', tag: 'design' }
  for (const [key, value] of Object.entries(filters))
    await planner.write('show_on_device', { screen: 'lists', [key]: value }, 'forbidden')
  await planner.call('show_on_device', task, 'forbidden')
  await planner.call('show_on_device', checklist, 'forbidden')

  const custom = (filter) => ({ ...day, operation_id: randomUUID(), filter })
  for (const filter of [
    { lists: ['Atlas'] },
    { exclude_lists: [home.id] },
    { tags_all: ['design'] },
    { tags_any: [design.id] },
    { tags_none: ['design'] },
    { untagged: true },
  ]) {
    await planner.call('show_on_device', custom(filter), 'forbidden')
  }
  // A filter using no catalog records needs only display access.
  for (const has_time_slot of [true, false]) {
    const slots = { ...day, operation_id: randomUUID(), has_time_slot }
    assert.equal((await compare(planner, 'show_on_device', slots)).status, 'unavailable')
    assert.equal((await compare(planner, 'show_on_device', custom({ has_time_slot }))).status, 'unavailable')
  }
  const conditions = {
    ...custom({ recurring: true, overdue: true, due_within_days: 0, no_upcoming: true }),
    focus: true,
  }
  assert.equal((await compare(planner, 'show_on_device', conditions)).status, 'unavailable')

  assert.equal((await compare(planner, 'show_on_device', custom({ no_estimate: true }))).status, 'unavailable')
  assert.equal(
    (await compare(planner, 'show_on_device', custom({ max_estimate_minutes: 10 }))).status,
    'unavailable',
  )
  await planner.grants('custom', [...display, 'list_lists', 'list_tags'])
  const filteredDay = custom({ lists: [atlas.id, 'Operations'], tags_none: ['design'] })
  for (const args of [
    filteredDay,
    { ...custom({ exclude_lists: ['Home'], tags_any: [design.id] }), screen: 'calendar' },
    { screen: 'lists', operation_id: randomUUID(), filter: { tags_all: ['design'] }, query: 'Draft' },
    custom({ untagged: true }),
  ]) {
    assert.equal((await compare(planner, 'show_on_device', args)).status, 'unavailable')
  }
  await planner.call('show_on_device', { ...filteredDay, filter: { lists: ['Atlas'] } }, 'operation_mismatch')

  await planner.grants('custom', [...display, 'list_lists', 'list_views', 'list_tags', 'get_task'])
  await planner.write('show_on_device', { screen: 'checklist', task_id: event.id }, 'not_found')
  for (const args of [
    { ...custom({ focus: true }), view: 'Work' },
    { ...task, operation_id: randomUUID(), filter: { focus: true } },
    { operation_id: randomUUID(), screen: 'checklist' },
    { ...checklist, operation_id: randomUUID(), filter: { focus: true } },
    { ...checklist, operation_id: randomUUID(), list: 'Atlas' },
    { ...checklist, operation_id: randomUUID(), view: 'Work' },
    custom({}),
    custom({ lists: [], focus: true }),
    custom({ lists: ['Home'], exclude_lists: ['Atlas'] }),
    custom({ tags_all: ['design'], tags_none: [design.id] }),
    custom({ untagged: true, tags_any: ['design'] }),
    custom({ due_within_days: 367 }),
    custom({ min_estimate_minutes: 30, max_estimate_minutes: 10 }),
    custom({ max_estimate_minutes: 10, no_estimate: true }),
  ]) {
    await planner.call('show_on_device', args, 'invalid_input')
  }
  for (const args of [
    task,
    checklist,
    { operation_id: randomUUID(), screen: 'lists', ...filters, status: 'open', query: 'Draft' },
    {
      operation_id: randomUUID(),
      screen: 'calendar',
      date: wednesday,
      mode: 'week',
      device: 'Acceptance browser',
    },
  ]) {
    assert.equal((await compare(planner, 'show_on_device', args)).status, 'unavailable')
  }
  await planner.call('show_on_device', { ...checklist, screen: 'task' }, 'operation_mismatch')
  await planner.grants('custom', display)
  await planner.call('show_on_device', task, 'grants_changed')
  await planner.call('show_on_device', checklist, 'grants_changed')
  await planner.call('show_on_device', filteredDay, 'grants_changed')
  await planner.grants('write', [], writes)
  await planner.unavailable('show_on_device', day)
  await assert.rejects(request('ops/show_on_device', day, planner.token), /returned 403/)
}

async function checkEstimates(planner, reader) {
  const { id: list } = await planner.write('create_list', { name: 'Estimates' })
  const input = { list_id: list, title: 'Prepare slides' }
  await planner.write('create_task', { ...input, estimate_minutes: 0 }, 'invalid_input')
  const task = await compare(planner, 'create_task', {
    ...input,
    operation_id: randomUUID(),
    estimate_minutes: 45,
    session: { day: wednesday, start: '14:00' },
  })
  assert.equal(task.minutes, 45)
  const detail = () => compare(reader, 'get_task', { id: task.id })
  assert.equal((await detail()).estimate_minutes, 45)
  await planner.write('create_tasks', {
    list_id: list,
    tasks: [
      { title: 'Send invitation', estimate_minutes: 1 },
      { title: 'Run workshop', estimate_minutes: 1440 },
      { title: 'Follow up' },
    ],
  })
  const estimates = async (filters = {}) =>
    (await compare(reader, 'list_tasks', { list, ...filters })).rows.map((row) => row.estimate_minutes)
  assert.deepEqual(await estimates(), [45, 1, 1440, undefined])
  assert.deepEqual(await estimates({ no_estimate: true }), [undefined])
  assert.deepEqual(await estimates({ no_estimate: false }), await estimates())
  assert.deepEqual(await estimates({ min_estimate_minutes: 1 }), [45, 1, 1440])
  assert.deepEqual(await estimates({ max_estimate_minutes: 45 }), [45, 1])
  assert.deepEqual(await estimates({ min_estimate_minutes: 45 }), [45, 1440])
  assert.deepEqual(await estimates({ min_estimate_minutes: 45, max_estimate_minutes: 45 }), [45])
  await reader.call('list_tasks', { min_estimate_minutes: 2, max_estimate_minutes: 1 }, 'invalid_input')

  for (const estimate_minutes of [1.5, 1441])
    await planner.write('update_task', { ...edit(task), estimate_minutes }, 'invalid_input')
  const revised = await compare(planner, 'update_task', {
    ...edit(task),
    operation_id: randomUUID(),
    estimate_minutes: 30,
  })
  await planner.write('update_task', { ...edit(revised), title: 'Finish slides' })
  const changed = await detail()
  assert.equal(changed.estimate_minutes, 30)
  assert.equal(changed.schedules[0].minutes, 45)

  // A session grant alone must not reveal an estimate through rows, filters or a default duration.
  await planner.grants('custom', ['list_sessions', 'schedule_session'])
  const sessions = { item_id: task.id, date: wednesday }
  const { rows } = await planner.call('list_sessions', sessions)
  assert.deepEqual(
    rows.map((row) => row.estimate_minutes),
    [undefined],
  )
  await planner.call('list_sessions', { ...sessions, max_estimate_minutes: 30 }, 'forbidden')
  const second = await planner.write('schedule_session', { task_id: task.id, day: friday, start: '15:00' })
  assert.equal(second.minutes, 60)
  await planner.grants('write', [], writes)
  await compare(planner, 'update_task', {
    ...edit(await detail()),
    operation_id: randomUUID(),
    estimate_minutes: null,
  })
  assert.equal((await detail()).estimate_minutes, undefined)
  assert.deepEqual(await estimates(), [undefined, 1, 1440, undefined])
  assert.deepEqual(await estimates({ no_estimate: true }), [undefined, undefined])
}

async function checkBrowser({ call }, { brief, atlas }, { write }) {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1440, height: 960 } })
    page.setDefaultTimeout(8000)
    const [name, value] = cookie.split('=')
    await page.context().addCookies([{ name, value, url: origin, httpOnly: true, sameSite: 'Strict' }])
    // The example date should stay Wednesday even when this runs in another year.
    await page.clock.setFixedTime(new Date(wednesday + 'T12:00:00Z'))
    await page.goto(origin)
    await page.getByRole('button', { name: /^Work/ }).click()
    await page.getByRole('button', { name: 'All tasks', exact: true }).click()
    const rows = page.locator('.entries [data-task]')
    const work = await call('query_view', { view: 'Work', status: 'open' })
    await expect(rows.locator('.listTitle')).toHaveText(titles(work))
    assert.deepEqual(await rows.evaluateAll((rs) => rs.map((r) => r.dataset.task)), ids(work))
    assert.deepEqual(
      await rows.evaluateAll((rs) => rs.map((r) => r.dataset.source)),
      work.rows.map((r) => r.list.name),
    )
    await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('#design')
    await expect(rows.locator('.listTitle')).toHaveText(titles(await call('list_tasks', backlog)))
    await page.getByRole('searchbox', { name: 'Filter tasks' }).fill('')
    await page.locator('[data-task="' + brief.id + '"] .listTitle').click()
    await page.locator('.note').getByRole('button', { name: 'Edit', exact: true }).click()
    assert.equal(await page.getByRole('textbox', { name: 'Notes' }).inputValue(), notes)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+k')
    await page.getByRole('combobox', { name: 'Search everywhere' }).fill(launch.text)
    // Command-K searches every placement, including entries folded into
    // sessions in the Day agenda.
    const hits = await call('search', { ...launch, kinds: [...launch.kinds, 'day_entry'] })
    assert.equal(hits.rows.filter((r) => r.kind === 'day_entry').length, 1)
    for (const [section, kinds] of [
      ['Tasks', ['task']],
      ['Calendar', ['day_entry', 'session']],
    ]) {
      await page.getByRole('dialog').getByRole('button', { name: section, exact: true }).click()
      const matches = hits.rows.filter((r) => kinds.includes(r.kind))
      await expect(page.locator('#searchHits [role=option]')).toHaveCount(matches.length)
      await expect(page.locator('#searchHits [role=option]')).toContainText(matches.map((r) => r.title))
    }
    // Excluding Atlas in the open Finder leaves ordinary MCP reads intact.
    const setSearch = async (exclude_from_search) =>
      write('set_list_exclude_from_search', {
        ...edit(await call('get_list', { id: atlas.id })),
        exclude_from_search,
      })
    await setSearch(true)
    await expect(page.getByRole('checkbox', { name: 'Include excluded lists' })).toBeVisible()
    await expect(page.locator('#searchHits [role=option]')).toHaveCount(0)
    assert.deepEqual(ids(await call('search', { ...launch, kinds: [...launch.kinds, 'day_entry'] })), ids(hits))
    assert.equal((await call('get_list', { id: atlas.id })).exclude_from_search, true)
    assert.equal((await call('get_task', { id: brief.id })).id, brief.id)
    assert.deepEqual(ids(await call('query_view', { view: 'Work', status: 'open' })), ids(work))
    await setSearch(false)
    await page.keyboard.press('Escape')
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
    await expect(page.locator('.activeView')).toHaveText('Work')
    const appointments = page.locator('[data-day-entry], [data-appointment]')
    async function checkDay(date) {
      const plan = await call('query_view', { ...agenda, date })
      for (const name of ['Open', 'Done', 'All']) {
        await page.getByRole('group', { name: 'Task status' }).getByRole('button', { name, exact: true }).click()
        const visible = plan.rows.filter(
          (r) => r.kind === 'event' || name === 'All' || r.done === (name === 'Done'),
        )
        await expect(appointments).toHaveCount(visible.length)
        assert.deepEqual(
          await appointments.evaluateAll((rs) => rs.map((r) => r.dataset.dayEntry ?? r.dataset.appointment)),
          visible.map((r) => (r.kind === 'day_entry' ? r.item_id : r.schedule.plan_id)),
        )
      }
    }
    await checkDay(wednesday)
    const nextDay = page.getByRole('button', { name: 'Next day', exact: true })
    await nextDay.click()
    await nextDay.click()
    await checkDay(friday)
  } finally {
    await browser.close()
  }
}

// Select real Day rows, switch to chat, and move exactly those occurrences
// using only the returned references. The SDK validates both tool results.
async function checkSelection(agent) {
  const { write, call, grants } = agent
  const list = await write('create_list', { name: 'Handoff' })
  const ids = []
  for (const title of ['Wash towels', 'Collect keys']) {
    const { id } = await write('create_task', { list_id: list.id, title })
    await write('add_to_day_list', { task_id: id, day: wednesday, ...(ids.length ? {} : { repeat: 'weekly' }) })
    ids.push(id)
  }
  await grants('custom', ['get_selection', 'get_day_list', 'list_tasks', 'move_day_entries', 'move_day_entry'])
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({ timezoneId: 'UTC' })
    page.setDefaultTimeout(8000)
    const [name, value] = cookie.split('=')
    await page.context().addCookies([{ name, value, url: origin, httpOnly: true, sameSite: 'Strict' }])
    await page.clock.setFixedTime(new Date(wednesday + 'T12:00:00Z'))
    await page.goto(origin)
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Day' }).click()
    for (const id of ids)
      await page.locator('[data-day-entry="' + id + '"] .listTitle').click({ modifiers: ['Control'] })
    await expect(page.getByText('2 selected', { exact: true })).toBeVisible()
    const live = await call('get_selection')
    assert.equal(live.status, 'live')
    assert.deepEqual(
      live.tasks.map((t) => t.task_id),
      ids,
    )
    const leaving = page.waitForResponse(
      (r) => r.url().endsWith('/api/selection') && r.request().postDataJSON().action === 'leave',
    )
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    assert.ok((await leaving).ok())
    const selected = await call('get_selection', { device: live.device.id })
    assert.equal(selected.status, 'departed')
    assert.equal(selected.confirm, false)
    assert.deepEqual(selected.tasks, live.tasks)
    const entries = selected.tasks.map((t) => ({
      id: t.plan_id,
      expected_revision: t.plan_revision,
      expected_task_revision: t.revision,
      ...(t.occurrence_id && { occurrence: selected.day }),
    }))
    const args = { day: friday, entries, operation_id: randomUUID() }
    const moved = await compare(agent, 'move_day_entries', args)
    assert.equal(moved.entries.length, 2)
    // Filtering the verification read by home list requires list access.
    await grants('custom', ['get_selection', 'get_day_list', 'list_tasks', 'list_lists'])
    assert.deepEqual(
      (await call('get_day_list', { date: friday, list: list.id })).rows.map((row) => row.item_id),
      ids,
    )
    assert.equal((await call('get_day_list', { date: wednesday, list: list.id })).rows.length, 0)
    assert.equal((await call('get_selection')).status, 'stale')
  } finally {
    await browser.close()
  }
}

async function checkLifecycle({ write, call }, { brief, faq, atlas, sessions, event }) {
  // Omitting day means Today. The task always stays in its home list.
  const today = await write('add_to_day_list', { task_id: faq.id })
  assert.equal((await call('get_day_entry', { id: today.id })).item_id, faq.id)
  const args = { task_id: faq.id, day: wednesday, start: '10:15', minutes: 15, operation_id: randomUUID() }
  const timed = await write('schedule_session', args)
  assert.deepEqual(
    timed.overlaps.map((hit) => hit.item_id),
    [event.id],
  )
  assert.deepEqual(await write('schedule_session', args), timed)
  const read = (id) => call('get_task', { id })
  assert.deepEqual(new Set((await read(faq.id)).schedules.map((p) => p.plan_id)), new Set([today.id, timed.id]))
  await write('remove_from_day_list', edit(today))
  assert.deepEqual(
    (await read(faq.id)).schedules.map((p) => p.plan_id),
    [timed.id],
  )
  await write('unschedule_session', edit(timed))
  const task = await read(faq.id)
  assert.equal(task.list.id, atlas.id)
  assert.deepEqual(task.schedules, [])
  assert.deepEqual(
    task.tags.map((t) => t.name),
    ['design'],
  )
  assert.ok(ids(await call('list_tasks', backlog)).includes(faq.id))

  const before = await read(brief.id)
  const proposed = { task_id: brief.id, day: '2027-01-18', start: '10:00' }
  const warning = await write('schedule_session', proposed, 'deadline_warning')
  assert.deepEqual(await read(brief.id), before)
  const late = await write('schedule_session', { ...proposed, ...warning.details })
  assert.equal((await read(brief.id)).due, friday)
  await write('unschedule_session', edit(late))
  await write('unschedule_session', edit(sessions[0]))
  const after = await read(brief.id)
  assert.deepEqual(
    after.schedules,
    before.schedules.filter((p) => p.plan_id !== sessions[0].id),
  )
  assert.deepEqual(after.due_alert, before.due_alert)
  assert.equal(after.due, friday)
  assert.equal(after.notes, notes)
  assert.equal(after.list.id, atlas.id)
  return args
}

async function checkSavedFilters(agent, { atlas, home }) {
  const { write } = agent
  const required = await write('create_tag', { name: 'outreach' })
  const email = await write('create_tag', { name: 'email' })
  const calls = await write('create_tag', { name: 'calls' })
  const waiting = await write('create_tag', { name: 'waiting' })
  const filter = {
    all_lists: true,
    exclude_lists: [home.id],
    tags_all: [required.id],
    tags_any: [email.id, calls.id],
    tags_none: [waiting.id],
  }
  const view = await write('create_view', { name: 'Follow up', ...filter })
  const added = await write('create_list', { name: 'Follow up' })
  assert.equal((await compare(agent, 'get_list', { id: 'Follow up' })).id, added.id)
  assert.equal((await compare(agent, 'get_view', { id: 'Follow up' })).id, view.id)
  assert.deepEqual(ids(await compare(agent, 'list_lists', { text: 'Follow up' })), [added.id])
  assert.deepEqual(ids(await compare(agent, 'list_views', { text: 'Follow up' })), [view.id])
  const task = (title, list, tags) =>
    write('create_task', { title, list_id: list.id, tags: tags.map((t) => t.id) })
  const a = await task('Send brief', atlas, [required, email])
  const b = await task('Call Sam', added, [required, calls])
  await task('Waiting on an answer', added, [required, calls, waiting])
  await task('Home email', home, [required, email])
  await task('No medium', added, [required])
  await task('No project', added, [email])
  const definition = (await compare(agent, 'get_view', { id: view.id })).view
  assert.equal(definition.all_lists, true)
  assert.deepEqual(
    definition.exclude_lists.map((x) => x.id),
    filter.exclude_lists,
  )
  for (const key of ['tags_all', 'tags_any', 'tags_none'])
    assert.deepEqual(
      definition[key].map((x) => x.id),
      filter[key],
    )
  assert.deepEqual(ids(await compare(agent, 'query_view', { view: view.id })), [a.id, b.id])
  assert.deepEqual(ids(await compare(agent, 'list_tasks', { view: 'Follow up', tags_any: ['email'] })), [a.id])
  assert.deepEqual(ids(await compare(agent, 'query_view', { view: 'Follow up', list: 'Follow up' })), [b.id])
  const edited = await write('update_view', {
    focus_on_open: 'keep',
    ...edit(view),
    lists: [added.id],
    tags_all: [email.id],
  })
  assert.deepEqual(
    (await compare(agent, 'query_view', { view: view.id })).rows.map((r) => r.title),
    ['No project'],
  )
  await write('delete_view', edit(edited))
  assert.equal((await compare(agent, 'get_task', { id: b.id })).list.id, added.id)
}

// One task keeps a deadline that repeats and the history of its completions.
async function checkRepeatingDeadline(agent, all) {
  const { write, call, grants } = agent
  const list = await write('create_list', { name: 'Household' })
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  const task = await write('create_task', {
    title: 'Replace water filter',
    list_id: list.id,
    due: day(-3),
    due_repeat: { every: 'after_completion', days: 90 },
  })
  const request = { ...edit(task), occurrence: day(-3), completed_on: day(-2) }
  const done = await write('complete_task', request)
  assert.deepEqual([done.id, done.due], [task.id, day(88)])
  // A second request for that occurrence never reaches the next one.
  const again = await write('complete_task', { ...request, ...edit(done), completed_on: day(-1) })
  assert.deepEqual([again.completion_id, again.due], [done.completion_id, day(88)])
  await write('complete_task', { ...edit(again), occurrence: day(-9) }, 'conflict')
  const completion = { id: done.completion_id, due: day(-3), completed_on: day(-2), next_due: day(88) }
  const history = await compare(agent, 'list_completions', { item_id: task.id })
  assert.deepEqual(
    history.rows.map((r) => r.completion),
    [completion],
  )
  assert.deepEqual((await compare(agent, 'get_task', { id: task.id })).completions, [completion])
  assert.deepEqual(ids(await compare(agent, 'list_tasks', { list: list.id, recurring: true, status: 'open' })), [
    task.id,
  ])
  const corrected = await write('update_completion', {
    ...edit(again),
    completion_id: done.completion_id,
    completed_on: day(-1),
  })
  assert.equal(corrected.due, day(89))
  // An early completion can leave the deadline in place. The original request
  // stays safe to repeat, while a later day under a new operation is more work.
  const early = await write('create_task', {
    title: 'Water the ferns',
    list_id: list.id,
    due: day(5),
    due_repeat: { every: 'after_completion', days: 7 },
  })
  const watered = {
    operation_id: randomUUID(),
    ...edit(early),
    occurrence: day(5),
    completed_on: day(-2),
  }
  const receipt = await call('complete_task', watered)
  assert.equal(receipt.due, day(5))
  assert.deepEqual(await call('complete_task', watered), receipt)
  const same = await write('complete_task', { ...edit(receipt), occurrence: day(5), completed_on: day(-2) })
  assert.equal(same.completion_id, receipt.completion_id)
  const more = await write('complete_task', { ...edit(same), occurrence: day(5), completed_on: day(-1) })
  assert.equal(more.due, day(6))
  assert.deepEqual(await call('complete_task', watered), receipt)
  assert.equal((await call('list_completions', { item_id: early.id })).rows.length, 2)
  await write('delete_task', edit(more))
  // Undoing a completion removes history, so a write grant alone is refused.
  await grants(
    'custom',
    all.filter((name) => name !== 'delete_completion'),
  )
  await write('reopen_task', edit(corrected), 'forbidden')
  await grants('custom', all)
  const undone = await write('reopen_task', edit(corrected))
  assert.deepEqual([undone.id, undone.due], [task.id, day(-3)])
  const monthly = await write('set_due_date', {
    ...edit(undone),
    due: '2027-02-28',
    due_repeat: { every: 'monthly', day: 31 },
  })
  const paid = await write('complete_task', edit(monthly))
  assert.equal(paid.due, '2027-03-31')
  const removed = await write('delete_completion', { ...edit(paid), completion_id: paid.completion_id })
  const stopped = await write('delete_recurrence', edit(removed))
  const detail = await call('get_task', { id: task.id })
  assert.deepEqual([detail.due, detail.due_repeat, detail.done], ['2027-03-31', undefined, false])
  await write('delete_task', edit(stopped))
}

// Work through a checklist with one step grant at a time. Reading, filters and
// retries behave alike on every transport.
async function checkChecklists(agent) {
  const { token, write, call, grants, unavailable } = agent
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  const [tomorrow, due, nextDue] = [1, 3, 10].map(day)
  const { id: list } = await write('create_list', { name: 'Trips' })
  const [passport, train] = ['Renew the passport', 'Book the train']
  const packing = 'Pack **everything** — 荷物 '.repeat(60).trim()
  const input = {
    operation_id: randomUUID(),
    list_id: list,
    title: 'Plan the trip',
    due,
    due_repeat: { every: 'weekly' },
    checklist: [{ title: passport }, { title: train }],
  }
  const browse = ['list_lists', 'list_tasks', 'get_task', 'get_day_list']
  const names = async (args) => titles(await compare(agent, 'list_tasks', { list, ...args }))
  const missingStepGrant = async (name, args) =>
    assert.match((await write(name, args, 'forbidden')).message, /create_step/)

  // Creating a task does not include creating its steps, even in one request.
  const creating = [...browse, 'create_task', 'set_due_date', 'set_recurrence']
  await grants('custom', creating)
  await missingStepGrant('create_task', input)
  assert.deepEqual(await names({}), [])
  await write('create_task', { list_id: list, title: 'Buy snacks' })
  await grants('custom', [...creating, 'create_step', 'add_to_day_list'])
  const trip = await compare(agent, 'create_task', input)
  await write('add_to_day_list', { task_id: trip.id, day: tomorrow })
  await grants('custom', creating)
  await write('create_task', input, 'grants_changed')

  // Both reads return every step in full and the same progress.
  async function read(id, expected) {
    const detail = await compare(agent, 'get_task', { id })
    const row = (await compare(agent, 'list_tasks', { list })).rows.find((r) => r.id === id)
    assert.deepEqual(
      detail.checklist.map((s) => [s.title, s.done]),
      expected,
    )
    const completed = expected.filter(([, done]) => done).length
    assert.deepEqual(
      detail.checklist_progress,
      expected.length ? { completed, total: expected.length } : undefined,
    )
    assert.deepEqual([row.checklist, row.checklist_progress], [detail.checklist, detail.checklist_progress])
    return detail
  }
  // What step edits must leave alone. Other returned fields vary with the grants.
  const kept = ({ title, notes, list, order, done, due, due_repeat, schedules }) => [
    { title, notes, list, order, done, due, due_repeat },
    schedules.map((p) => [p.plan_id, p.plan_revision, p.day]),
  ]
  const original = await read(trip.id, [
    [passport, false],
    [train, false],
  ])
  assert.deepEqual([original.due, original.done, original.schedules.length], [due, false, 1])
  const [first, last] = original.checklist
  assert.deepEqual(await names({}), ['Buy snacks', 'Plan the trip'])
  assert.deepEqual(await names({ checklist: 'none' }), ['Buy snacks'])
  assert.deepEqual(await names({ checklist: 'any' }), ['Plan the trip'])
  assert.deepEqual(await names({ checklist: 'incomplete' }), ['Plan the trip'])
  assert.deepEqual(await names({ checklist: 'complete' }), [])

  const start = [passport, false]
  const end = [train, false]
  const stages = [
    ['create_step', () => ({ task_id: trip.id, title: 'Pack', before: last.id }), [start, ['Pack', false], end]],
    ['rename_step', (step) => ({ ...edit(step), title: packing }), [start, [packing, false], end]],
    ['complete_step', edit, [start, [packing, true], end]],
    ['reopen_step', edit, [start, [packing, false], end]],
    ['reorder_step', (step) => ({ ...edit(step), after: last.id }), [start, end, [packing, false]]],
    ['delete_step', edit, [start, end]],
  ]
  let step = first
  for (const [name, args, expected] of stages) {
    await grants('custom', [...browse, name])
    for (const [other] of stages)
      if (other !== name) await unavailable(other, { ...edit(step), operation_id: randomUUID() })
    // The same request over MCP, HTTP and the CLI changes the checklist once.
    const change = { operation_id: randomUUID(), ...args(step) }
    const receipt = await compare(agent, name, change)
    await write(name, { ...change, id: randomUUID() }, 'operation_mismatch')
    const detail = await read(trip.id, expected)
    assert.deepEqual([receipt.kind, receipt.item_id], ['step', trip.id])
    assert.equal(receipt.item_revision, detail.revision)
    assert.equal(receipt.removed, name === 'delete_step')
    const saved = detail.checklist.find((s) => s.id === receipt.id)
    assert.equal(saved?.revision, receipt.removed ? undefined : receipt.revision)
    // Other steps keep their revisions. The task keeps its state and plans.
    assert.deepEqual(
      detail.checklist.filter((s) => s.id !== receipt.id),
      [first, last],
    )
    assert.deepEqual(kept(detail), kept(original))
    if (name === 'complete_step') await write(name, edit(step), 'conflict')
    if (name !== 'create_step') assert.equal(receipt.id, step.id)
    step = receipt
  }

  // The read/write preset covers every step command except the removal.
  await grants('write', [], writes)
  const removal = { ...edit(last), operation_id: randomUUID() }
  await unavailable('delete_step', removal)
  await assert.rejects(request('ops/delete_step', removal, token), /returned 403/)
  await write('rename_step', { ...edit(step), title: 'Gone' }, 'not_found')
  await write('create_step', { id: step.id, task_id: trip.id, title: 'Again' }, 'conflict')
  await write('complete_step', edit(first))
  const { rows: planned } = await compare(agent, 'get_day_list', { list, date: tomorrow })
  assert.deepEqual(
    planned.map((r) => r.checklist_progress),
    [{ completed: 1, total: 2 }],
  )
  assert.deepEqual(await names({ checklist: 'incomplete' }), ['Plan the trip'])
  await write('complete_step', edit(last))
  assert.deepEqual(await names({ checklist: 'complete', status: 'open' }), ['Plan the trip'])
  assert.deepEqual(await names({ checklist: 'incomplete' }), [])

  // Finishing one occurrence keeps the task open and its steps checked.
  const checked = [
    [passport, true],
    [train, true],
  ]
  const ready = await read(trip.id, checked)
  assert.deepEqual(kept(ready), kept(original))
  await write('complete_task', { ...edit(ready), occurrence: due })
  const source = await read(trip.id, checked)
  assert.deepEqual([source.due, source.done], [nextDue, false])
  assert.deepEqual(source.checklist, ready.checklist)

  // A copy starts over with its own steps, which also need their grant.
  const copying = [...browse, 'create_task', 'duplicate_task']
  const copyArgs = {
    ...edit(source),
    operation_id: randomUUID(),
    title: 'Next trip',
    include_tags: false,
  }
  await grants('custom', copying)
  await missingStepGrant('duplicate_task', copyArgs)
  assert.deepEqual(await names({}), ['Buy snacks', 'Plan the trip'])
  await grants('custom', [...copying, 'create_step'])
  const copy = await compare(agent, 'duplicate_task', copyArgs)
  assert.deepEqual(await names({}), ['Buy snacks', 'Plan the trip', 'Next trip'])
  const fresh = await read(
    copy.id,
    checked.map(([title]) => [title, false]),
  )
  assert.ok(fresh.checklist.every((s) => !source.checklist.some((old) => old.id === s.id)))
  assert.equal((await read(trip.id, checked)).revision, source.revision)
  await grants('custom', copying)
  await write('duplicate_task', copyArgs, 'grants_changed')

  // Removing steps never extends to their task.
  await grants('custom', [...browse, 'delete_step'])
  await unavailable('delete_task', { ...edit(source), operation_id: randomUUID() })
  for (const s of source.checklist) assert.ok((await write('delete_step', edit(s))).removed)
  const empty = await read(trip.id, [])
  assert.deepEqual(kept(empty), kept(source))
  assert.deepEqual(await names({ checklist: 'none' }), ['Buy snacks', 'Plan the trip'])
  assert.equal((await call('get_task', { id: copy.id })).checklist.length, 2)
  await grants('custom', all)
}

// Kept tasks, temporary orders and view conditions behave alike on every transport.
async function checkListRules(agent) {
  const { write, call, grants } = agent
  const { id: list } = await write('create_list', { name: 'Someday' })
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
  const task = (title, args) => write('create_task', { list_id: list, title, ...args })
  const soon = await task('Renew passport', { due: day(5), created_at: '2026-01-02T09:00:00Z' })
  const later = await task('Book flights', { due: day(40), created_at: '2026-03-04T09:00:00Z' })
  const undated = await task('Learn chess', { created_at: null })
  const names = async (args, tool = 'list_tasks') => titles(await compare(agent, tool, { list, ...args }))

  const manual = ['Renew passport', 'Book flights', 'Learn chess']
  assert.deepEqual(await names({}), manual)
  assert.deepEqual(await names({ sort: 'title' }), ['Book flights', 'Learn chess', 'Renew passport'])
  assert.deepEqual(await names({ sort: 'created', descending: true }), [
    'Book flights',
    'Renew passport',
    'Learn chess',
  ])
  assert.deepEqual(await names({ sort: 'due', descending: true }), [
    'Book flights',
    'Renew passport',
    'Learn chess',
  ])
  assert.deepEqual(await names({}), manual)
  const rows = (await call('list_tasks', { list })).rows
  assert.deepEqual(
    rows.map((r) => r.created_at),
    ['2026-01-02T09:00:00Z', '2026-03-04T09:00:00Z', undefined],
  )

  const unscheduled = { status: 'open', placement: 'none', keep_on_list: false }
  const kept = await write('set_keep_on_list', { ...edit(undated), keep_on_list: true })
  assert.deepEqual(await names(unscheduled), ['Renew passport', 'Book flights'])
  assert.deepEqual(await names({}), manual)
  await write('set_keep_on_list', { ...edit(undated), keep_on_list: false }, 'conflict')
  const whole = await write('set_list_keep_on_list', {
    ...edit(await call('get_list', { id: list })),
    keep_on_list: true,
  })
  assert.deepEqual(await names(unscheduled), [])
  assert.deepEqual(await names({ keep_on_list: true }), manual)
  await write('set_list_keep_on_list', { ...edit(whole), keep_on_list: false })
  assert.deepEqual(await names({ keep_on_list: true }), ['Learn chess'])
  await write('set_keep_on_list', { ...edit(kept), keep_on_list: false })

  const view = await write('create_view', {
    name: 'Due soon, not planned',
    lists: [list],
    due_within_days: 7,
    no_upcoming: true,
    untagged: true,
  })
  const definition = (await compare(agent, 'get_view', { id: view.id })).view
  assert.equal(definition.due_within_days, 7)
  assert.equal(definition.no_upcoming, true)
  assert.deepEqual(await names({ view: view.id }, 'query_view'), ['Renew passport'])
  const planned = await write('add_to_day_list', { task_id: soon.id, day: day(1) })
  assert.deepEqual(await names({ view: view.id }, 'query_view'), [])
  await write('remove_from_day_list', edit(planned))
  await grants('custom', ['list_tasks', 'query_view', 'get_view', 'list_views', 'list_lists'])
  await call('query_view', { view: view.id }, 'forbidden')
  await grants('custom', all)

  const repeating = await write('update_view', {
    focus_on_open: 'keep',
    ...edit(view),
    lists: [list],
    due_within_days: null,
    no_upcoming: false,
    recurring: true,
  })
  assert.deepEqual(await names({ view: view.id }, 'query_view'), [])
  await write('set_due_date', {
    ...edit(await call('get_task', { id: later.id })),
    due: day(40),
    due_repeat: { every: 'monthly', day: Number(day(40).slice(8)) },
  })
  assert.deepEqual(await names({ view: view.id }, 'query_view'), ['Book flights'])
  await write(
    'update_view',
    { focus_on_open: 'keep', ...edit(repeating), lists: [list], due_within_days: 367 },
    'invalid_input',
  )
}

async function checkDelete(agent, { work, atlas, brief, home }) {
  const { write, call, unavailable, grants } = agent
  const detail = await call('get_task', { id: brief.id })
  const scratch = await write('create_list', { name: 'Scratch' })
  const scope = await write('create_view', { name: 'Scratch view', lists: [scratch.id] })
  await unavailable('delete_list', { ...edit(scratch), operation_id: randomUUID() })
  await unavailable('delete_view', { ...edit(scope), operation_id: randomUUID() })
  await grants('custom', [...writes, 'delete_list'])
  await write('delete_list', edit(scratch), 'conflict')
  await unavailable('delete_view', { ...edit(scope), operation_id: randomUUID() })
  await grants('custom', [...writes, 'delete_list', 'delete_view'])
  assert.ok((await write('delete_view', edit(scope))).removed)
  assert.ok((await write('delete_list', edit(scratch))).removed)
  await call('get_list', { id: scratch.id }, 'not_found')
  await call('get_view', { id: scope.id }, 'not_found')
  assert.ok((await write('delete_view', edit(work))).removed)
  await write('delete_list', edit(await call('get_list', { id: atlas.id })), 'conflict')
  await unavailable('delete_task', { ...edit(detail), operation_id: randomUUID() })
  assert.deepEqual(await call('get_task', { id: brief.id }), detail)
  const second = await write('create_task', { list_id: home.id, title: detail.title })
  const ambiguous = await call('get_task', { id: detail.title }, 'ambiguous_name')
  assert.deepEqual([...ambiguous.details.candidates].sort(), [brief.id, second.id].sort())
}

async function checkDayRoutine({ write, call }, { home }) {
  const task = await write('create_task', { title: 'Replace cat water', list_id: home.id })
  const cycle = await write('add_to_day_list', { task_id: task.id, day: '2027-01-11', repeat: 'daily' })
  const date = '2027-01-12'
  const entry = async (date) => (await call('get_day_list', { date })).rows.find((r) => r.item_id === task.id)
  const scheduled = (await entry(date)).schedule
  assert.equal(scheduled.routine, true)
  assert.deepEqual((await call('get_day_entry', { id: scheduled.occurrence_id })).schedule, scheduled)
  const other = await write('create_task', { title: 'Breakfast', list_id: home.id })
  const neighbor = await write('add_to_day_list', { task_id: other.id, day: date })
  const drag = { ...edit(cycle), occurrence: date, after: neighbor.id, operation_id: randomUUID() }
  const moved = await write('reorder_day_entry', drag)
  assert.deepEqual(await write('reorder_day_entry', drag), moved)
  assert.equal(moved.id, cycle.id)
  assert.equal(moved.day, date)
  const today = (await entry(date)).schedule
  assert.equal(today.repeat, 'daily')
  assert.equal(today.occurrence_id, scheduled.occurrence_id)
  assert.deepEqual(today.skip, [])
  assert.equal(today.day_orders, undefined)
  const anchor = await call('get_day_entry', { id: neighbor.id })
  assert.ok(today.order > anchor.schedule.order)
  assert.equal((await entry('2027-01-13')).schedule.order, (await entry('2027-01-11')).schedule.order)
  const args = { ...edit(moved), occurrence: date, operation_id: randomUUID() }
  const done = await write('finish_day_entry', args)
  assert.deepEqual(await write('finish_day_entry', args), done)
  assert.equal((await entry(date)).done, true)
  assert.equal((await entry('2027-01-13')).done, false)
  assert.equal((await call('get_task', { id: task.id })).done, false)
  await write('reopen_day_entry', edit(done))
  assert.equal((await entry(date)).done, false)
}

async function checkRecurring({ write, call }, { faq }) {
  const span = { item_id: faq.id, from: '2027-01-11', to: '2027-01-25' }
  const series = await write('schedule_session', {
    task_id: faq.id,
    day: span.from,
    start: '08:00',
    repeat: 'weekly',
    until: span.to,
  })
  const { rows } = await call('list_sessions', span)
  assert.equal(rows.length, 3)
  assert.equal(new Set(rows.map((r) => r.schedule.occurrence_id)).size, 3)
  assert.ok(rows.every((row) => row.schedule.plan_id === series.id))
  for (const row of rows) assert.deepEqual(await call('get_session', { id: row.schedule.occurrence_id }), row)
  const occurrence = rows[1].schedule.day
  await write('unschedule_session', edit(series), 'invalid_input')
  await write('unschedule_session', { ...edit(series), occurrence, scope: 'once' })
  const surviving = await call('list_sessions', span)
  assert.deepEqual(
    surviving.rows.map((r) => r.schedule.occurrence_id),
    [rows[0], rows[2]].map((r) => r.schedule.occurrence_id),
  )
  const { schedules } = await call('get_task', { id: faq.id })
  assert.deepEqual(schedules[0].skip, [occurrence])
  await write('unschedule_session', {
    id: series.id,
    expected_revision: schedules[0].plan_revision,
    occurrence: span.from,
    scope: 'all',
  })
  assert.deepEqual((await call('get_task', { id: faq.id })).schedules, [])
}

// Groups and copies use the grants of their single-task tools. Each call here
// goes through the client's output schema validation.
async function checkGroups(agent) {
  const { write, call, grants, unavailable } = agent
  // A copy leaves out sessions before today, so these dates move with the test run.
  const later = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10)
  const due = later(30)
  const inbox = await write('create_list', { name: 'Group inbox' })
  const target = await write('create_list', { name: 'Group target' })
  const tag = await write('create_tag', { name: 'grouped' })
  const input = {
    operation_id: randomUUID(),
    list_id: inbox.id,
    tags: [tag.id],
    day: later(35),
    tasks: [{ title: 'First' }, { title: 'Second', due }, { title: 'Third', due }],
  }
  // Two new tasks with the same deadline and day need separate decisions.
  const warning = await write('create_tasks', input, 'deadline_warning')
  const decisions = warning.details.confirm_past_due
  assert.deepEqual(
    decisions.map((d) => d.row),
    [1, 2],
  )
  const partial = await write('create_tasks', { ...input, confirm_past_due: [decisions[0]] }, 'deadline_warning')
  assert.deepEqual(partial.details.confirm_past_due, [decisions[1]])
  const listed = async (list) => titles(await call('list_tasks', { list: list.id }))
  assert.deepEqual(await listed(inbox), [])
  const confirmed = { ...input, confirm_past_due: decisions }
  const created = await write('create_tasks', confirmed)
  assert.deepEqual(await write('create_tasks', confirmed), created)
  await write('create_tasks', { ...confirmed, starred: true }, 'operation_mismatch')
  assert.deepEqual(await listed(inbox), ['First', 'Second', 'Third'])
  const planned = await compare(agent, 'get_day_list', { list: inbox.id, date: input.day })
  assert.deepEqual(
    ids(planned),
    created.tasks.map((t) => t.day_entry_id),
  )

  const group = [created.tasks[2], created.tasks[0]].map(edit)
  const change = {
    operation_id: randomUUID(),
    tasks: group,
    list_id: target.id,
    remove_tags: [tag.id],
    starred: true,
  }
  const browse = ['list_lists', 'list_tasks', 'get_task', 'get_day_list', 'list_tags']
  await grants('custom', [...browse, 'move_task_to_list', 'detach_tag', 'set_starred'])
  await unavailable('update_tasks', change)
  await grants('custom', [...browse, 'update_tasks', 'move_task_to_list', 'set_starred'])
  await write('update_tasks', change, 'forbidden')
  assert.deepEqual(await listed(target), [])
  await grants('custom', [...browse, 'update_tasks', 'move_task_to_list', 'set_starred', 'detach_tag'])
  const changed = await write('update_tasks', change)
  assert.deepEqual(await write('update_tasks', change), changed)
  assert.ok(changed.tasks.every((t) => t.changed))
  assert.deepEqual(await listed(target), ['Third', 'First'])
  assert.deepEqual(await listed(inbox), ['Second'])
  const third = await call('get_task', { id: group[0].id })
  assert.equal(third.starred, true)
  assert.deepEqual(third.tags, [])
  assert.deepEqual(
    third.schedules.map((p) => p.plan_id),
    [created.tasks[2].day_entry_id],
  )
  await grants('custom', [...browse, 'update_tasks', 'move_task_to_list', 'set_starred'])
  await write('update_tasks', change, 'grants_changed')
  // One stale task refuses the whole group and names only that task.
  const stale = await write(
    'update_tasks',
    { tasks: [edit(changed.tasks[0]), group[1]], starred: false },
    'conflict',
  )
  assert.deepEqual(stale.details, { changed: [group[1].id], missing: [] })
  assert.equal((await call('get_task', { id: group[0].id })).starred, true)

  await grants('write', [], writes)
  const source = await write('create_task', {
    list_id: inbox.id,
    title: 'Plan review',
    notes: phrase,
    estimate_minutes: 90,
    tags: [tag.id],
    due,
    session: { day: due, start: '16:00', minutes: 30 },
  })
  const copyArgs = { operation_id: randomUUID(), ...edit(source), title: 'Next review' }
  const plain = await write('duplicate_task', copyArgs)
  assert.deepEqual(await write('duplicate_task', copyArgs), plain)
  const plainTask = await call('get_task', { id: plain.id })
  assert.equal(plainTask.title, 'Next review')
  assert.equal(plainTask.notes, phrase)
  assert.equal(plainTask.estimate_minutes, 90)
  assert.equal(plainTask.due, undefined)
  assert.deepEqual(plainTask.schedules, [])
  assert.deepEqual(
    plainTask.tags.map((t) => t.id),
    [tag.id],
  )
  const full = { ...edit(source), include_schedule: true }
  const scheduled = await write('duplicate_task', full)
  assert.ok(scheduled.overlaps.some((hit) => hit.item_id === source.id))
  const before = await call('get_task', { id: source.id })
  const after = await call('get_task', { id: scheduled.id })
  assert.equal(after.estimate_minutes, 90)
  assert.equal(after.schedules[0].minutes, 30)
  assert.equal(after.due, due)
  assert.deepEqual(
    after.schedules.map((p) => [p.day, p.start, p.minutes]),
    before.schedules.map((p) => [p.day, p.start, p.minutes]),
  )
  assert.notEqual(after.schedules[0].plan_id, before.schedules[0].plan_id)
  assert.equal(before.revision, source.revision)
  // The overlap report needs both calendar reads. Copying plans needs their own.
  const copying = ['duplicate_task', 'get_task', 'create_task', 'list_tags', 'attach_tag']
  const reading = ['list_sessions', 'get_day_list', 'list_reminders']
  await grants('custom', copying)
  await write('duplicate_task', full, 'forbidden')
  const withoutHistory = [...copying, ...reading, 'set_due_date', 'schedule_session']
  await grants('custom', withoutHistory)
  await write('duplicate_task', full, 'forbidden')
  await grants('custom', [...withoutHistory, 'list_completions'])
  assert.equal((await write('duplicate_task', full)).overlaps, null)
  await grants('write', [], writes)
}

// An agent handles a delivered reminder as its notification does. Use dates
// ahead of the real clock because a snooze must be in the future.
async function checkReminders(planner, { home }) {
  const { write, call } = planner
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  const task = await write('create_task', { list_id: home.id, title: 'Stretch', due: day(20) })
  const series = await write('schedule_session', {
    task_id: task.id,
    day: day(7),
    start: '08:00',
    minutes: 15,
    repeat: 'daily',
    until: day(10),
  })
  await write('set_reminder', {
    ...edit(series),
    source: 'plan',
    minutes_before: [15],
    occurrence: day(7),
    scope: 'all',
  })
  const span = { item_id: task.id, from: day(7), to: day(14) }
  const alerts = async () => (await call('list_reminders', span)).rows
  const times = async () => (await alerts()).map((r) => r.reminder.at)
  const at = (n, clock) => day(n) + 'T' + clock + ':00Z'
  const [first, second, third] = await alerts()
  assert.deepEqual(
    await times(),
    [7, 8, 9, 10].map((n) => at(n, '07:45')),
  )

  // A local date and time, then a stale and a repeated request.
  const snooze = { ...edit(first), day: day(7), clock: '18:30', operation_id: randomUUID() }
  const saved = await call('snooze_reminder', snooze)
  assert.equal(new Date(saved.snoozed_until).getTime(), Date.parse(at(7, '18:30')))
  assert.deepEqual(await call('snooze_reminder', snooze), saved)
  await write('snooze_reminder', { ...edit(first), day: day(8), clock: '09:00' }, 'conflict')
  await write('snooze_reminder', { ...edit(second), day: day(9) }, 'invalid_input')
  assert.equal((await compare(planner, 'get_reminder', { id: first.id })).reminder.at, at(7, '18:30'))
  assert.deepEqual((await times()).sort(), [at(7, '18:30'), ...[8, 9, 10].map((n) => at(n, '07:45'))])

  await write('dismiss_reminder', edit(second))
  await call('get_reminder', { id: second.id }, 'not_found')
  // Finish one occurrence and move another. The deadline and series stay.
  const plan = async () => (await call('get_task', { id: task.id })).schedules.find((p) => p.plan_id === series.id)
  const target = async (occurrence) => ({
    id: series.id,
    expected_revision: (await plan()).plan_revision,
    occurrence,
  })
  await write('finish_session', await target(day(7)))
  await call('get_reminder', { id: first.id }, 'not_found')
  await write('reschedule_session', { ...(await target(day(9))), scope: 'once', day: day(9), start: '12:00' })
  await call('get_reminder', { id: third.id }, 'not_found')
  assert.deepEqual(await times(), [at(9, '11:45'), at(10, '07:45')])
  const current = await call('get_task', { id: task.id })
  assert.equal(current.due, day(20))
  assert.equal(current.done, false)
  await write('complete_task', edit(current))
  assert.deepEqual(await alerts(), [])
}

async function checkPermissions(planner, week, args) {
  const { call, write, grants, unavailable } = planner
  const { brief, faq } = week
  const before = await call('get_task', { id: faq.id })
  const rename = { ...edit(before), title: 'Updated FAQ', operation_id: randomUUID() }
  const search = { ...launch, limit: 1 }
  const first = await call('search', search)
  assert.ok(first.next_cursor)
  const limited = [
    'search',
    'query_view',
    'get_task',
    'list_tasks',
    'list_views',
    'list_lists',
    'schedule_session',
  ]
  await grants('custom', limited)
  await unavailable('update_task', rename)
  await call('search', { ...search, cursor: first.next_cursor }, 'stale_cursor')
  await call('search', launch, 'forbidden')
  await call('query_view', agenda, 'forbidden')
  await unavailable('create_task', { list_id: week.atlas.id, title: 'No permission', operation_id: randomUUID() })
  assert.deepEqual(ids(await call('search', { text: launch.text })), [brief.id])
  assert.deepEqual((await call('search', { text: 'Dentist' })).rows, [])
  const restricted = await call('get_task', { id: brief.id })
  assert.deepEqual(restricted.schedules, [])
  assert.equal(restricted.due_alert, undefined)
  assert.equal(restricted.tags, undefined)
  await write('schedule_session', args, 'grants_changed')
  await grants('write', [], writes)
  assert.deepEqual(await call('get_task', { id: faq.id }), before)
  await write('update_task', rename)
  assert.equal((await call('get_task', { id: faq.id })).title, rename.title)
}

async function checkManualOrders({ write, call, grants, unavailable }) {
  const list = (await write('create_list', { name: 'Routine' })).id
  const names = ['Dishes', 'Breakfast', 'Treadmill']
  for (const title of names) {
    const task = await write('create_task', { list_id: list, title })
    for (const day of [wednesday, friday]) await write('add_to_day_list', { task_id: task.id, day })
  }
  const tasks = () => call('list_tasks', { list })
  const entries = (date) => call('get_day_list', { list, date })
  const browse = ['list_lists', 'list_tasks', 'get_day_list']
  await grants('custom', [...browse, 'reorder_day_entry'])
  const { rows: day } = await entries(wednesday)
  const { rows: home } = await tasks()
  const changeList = { ...edit(home[2]), before: home[0].id, operation_id: randomUUID() }
  await unavailable('reorder_task', changeList)
  await write('reorder_day_entry', { ...edit(day[1]), before: day[0].id })
  assert.deepEqual(titles(await entries(wednesday)), ['Breakfast', 'Dishes', 'Treadmill'])
  assert.deepEqual(titles(await entries(friday)), names)
  assert.deepEqual(titles(await tasks()), names)
  await grants('custom', [...browse, 'reorder_task'])
  await unavailable('reorder_day_entry', { ...edit(day[2]), before: day[0].id, operation_id: randomUUID() })
  await write('reorder_task', changeList)
  assert.deepEqual(titles(await tasks()), ['Treadmill', 'Dishes', 'Breakfast'])
  assert.deepEqual(titles(await entries(wednesday)), ['Breakfast', 'Dishes', 'Treadmill'])
  assert.deepEqual(titles(await entries(friday)), names)
  await grants('custom', all)
}

// Recognize a saved link, then add to it from a copy that is already stale.
async function checkLinks(planner, reader, { home }) {
  const { write, call, grants, unavailable } = planner
  const url = 'https://reading.example.org/story?part=2#top'
  const saved = await write('create_task', { list_id: home.id, title: 'Story', url, notes: 'Original' })
  await write('create_task', { list_id: home.id, title: 'Other part', url: url + '-b' })
  await write('complete_task', edit(saved))
  assert.deepEqual(ids(await compare(reader, 'list_tasks', { url })), [saved.id])
  assert.deepEqual(ids(await compare(reader, 'search', { url: url.replace('reading', 'READING') })), [saved.id])
  assert.deepEqual((await call('list_tasks', { url, status: 'open' })).rows, [])
  await call('list_tasks', { url: 'reading.example.org' }, 'invalid_input')
  const args = { id: saved.id, text: '- Found it again', operation_id: randomUUID() }
  await reader.unavailable('append_note', args)
  await grants('custom', ['list_tasks', 'append_note'])
  await unavailable('update_task', { ...edit(saved), notes: 'Replace', operation_id: randomUUID() })
  await write(
    'append_note',
    { ...args, expected_revision: saved.revision, operation_id: randomUUID() },
    'conflict',
  )
  const added = await write('append_note', args)
  assert.deepEqual(await write('append_note', args), added)
  const [row] = (await call('list_tasks', { url })).rows
  assert.equal(row.revision, added.revision)
  assert.equal(row.notes, 'Original\n\n- Found it again')
  assert.equal(row.done, true)
  assert.equal(row.title, 'Story')
  // Require the link that found the task, and the permission to read it.
  const byLink = { id: saved.id, text: 'Same page', expected_url: url }
  await write('append_note', byLink)
  await write('append_note', { ...byLink, expected_url: url + '-b' }, 'conflict')
  await write('append_note', { ...byLink, expected_url: '' }, 'conflict')
  await grants('custom', ['append_note'])
  await write('append_note', byLink, 'forbidden')
  await grants('custom', all)
}

async function run() {
  const { code } = await request('codes', {})
  const phone = await request('pair', { native: true, code, name: 'Phone' })
  assert.ok((await request('alarms', undefined, phone.token)).enabled)
  const planner = await agent('Planner', {}, reads)
  await planner.call('get_calendar', {})
  await planner.unavailable('create_list', { name: 'Unauthorized', operation_id: randomUUID() })
  await planner.grants('write', [], writes)
  await planner.call('create_task', { title: 'No list or operation ID' }, 'invalid_input')
  const week = await sampleWeek(planner)
  const reader = await agent('Second reader', { preset: 'read' }, reads)
  await reader.unavailable('update_task', {
    ...edit(week.faq),
    title: 'No permission',
    operation_id: randomUUID(),
  })
  await reader.unavailable('delete_task', { ...edit(week.faq), operation_id: randomUUID() })
  await checkQueries(reader, week)
  await checkDisplay(planner, reader, week)
  // A timed session replaces its own untimed row in Day, but not in storage.
  const hidden = await planner.write('add_to_day_list', { task_id: week.brief.id, day: wednesday })
  await checkBrowser(reader, week, planner)
  await planner.write('remove_from_day_list', edit(hidden))
  const booked = await checkLifecycle(planner, week)
  await checkPermissions(planner, week, booked)
  await checkRecurring(planner, week)
  await checkGroups(planner)
  await checkEstimates(planner, reader)
  await checkReminders(planner, week)
  await checkDelete(planner, week)
  // Compare the remaining delete schemas too. These grants affect only the test database.
  await planner.grants('custom', all)
  await checkSavedFilters(planner, week)
  await checkListRules(planner)
  await checkManualOrders(planner)
  await checkLinks(planner, reader, week)
  await checkRepeatingDeadline(planner, all)
  await checkChecklists(planner)
  await checkDayRoutine(planner, week)
  await checkSelection(planner)
  // Rotate by issuing a fresh agent credential, testing it, then revoking the old credential.
  const replacement = await agent('Replacement', { preset: 'write' }, writes)
  const detail = { id: week.brief.id }
  const snapshot = await replacement.call('get_task', detail)
  await request('revoke', { id: planner.id })
  await assert.rejects(planner.client.listTools(), { code: 401 })
  await assert.rejects(planner.call('get_task', detail), { code: 401 })
  assert.deepEqual(await reader.call('get_task', detail), snapshot)
  assert.deepEqual(await replacement.call('get_task', detail), snapshot)
  assert.ok((await request('alarms', undefined, phone.token)).enabled)
  assert.ok((await request('sync/pull')).items.some((i) => i.id === week.brief.id && i.notes === notes))
  console.log(
    'Planner SDK acceptance passed with',
    reads.length,
    'reads and',
    writes.length - reads.length,
    'ordinary writes and',
    deletes.length,
    'explicit deletes and',
    display.length,
    'display tool and 1 selection tool',
  )
}

const temp = await mkdtemp(path.join(tmpdir(), 'planner-mcp-'))
const server = spawn(
  binary,
  ['serve', '--database', path.join(temp, 'planner.sqlite'), '--listen', '127.0.0.1:0', '--zone', 'UTC'],
  {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  },
)
try {
  await once(server, 'spawn')
  const lines = createInterface({ input: server.stdout })
  let code
  for await (const line of lines) {
    if (line.startsWith('Pairing code ')) code = line.match(/\b\d{6}\b/)?.[0]
    if (line.startsWith('Listening on ')) {
      origin = line.slice(13).trim()
      break
    }
  }
  assert.ok(origin && code, 'Planner exited before readiness')
  await request('pair', { name: 'Acceptance browser', code })
  await run()
} finally {
  await Promise.allSettled(clients.map((client) => client.close()))
  if (server.pid && server.exitCode === null && server.signalCode === null) {
    const exit = once(server, 'exit')
    server.kill()
    await exit
  }
  await rm(temp, { recursive: true, force: true })
}
