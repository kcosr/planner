import type { Page, Locator } from '@playwright/test'
import { android, share } from './androidShare'
import { expect, test, chooseView, chooseScheduleList, type Planner } from './fixture'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 384, height: 730 } })

const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true })
const editor = (page: Page) => page.getByRole('dialog', { name: 'Add shared task' })
const noteDialog = (page: Page) => page.getByRole('dialog', { name: 'Add note to existing task' })
const panel = (page: Page) => page.getByRole('region', { name: /^You already saved this link/ })
const unfinished = (page: Page) => page.getByRole('region', { name: 'Unfinished note' })
const question = (page: Page, name: string) => page.getByRole('dialog', { name })
const back = (page: Page) => page.evaluate(() => window.plannerBack!())
const url = 'https://reading.example.test/story?q=one%20two&part=2#top'

async function save(planner: Planner, title: string, fields: Record<string, unknown> = {}) {
  const list_id = (await planner.state()).lists[0].id
  return planner.op('create_task', { title, list_id, url, ...fields })
}
const find = async (planner: Planner, id: string) => (await planner.state()).items.find((i) => i.id === id)!

test('a note goes below the newest text on the saved task, leaves the rest alone and can be undone', async ({
  page,
  planner,
}, info) => {
  const requests: string[] = []
  await page.route('https://reading.example.test/**', (route) => {
    requests.push(route.request().url())
    return route.abort()
  })
  const saved = await save(planner, 'Article', { notes: 'Original', due: '2030-02-07' })
  const before = await find(planner, saved.id)
  await android(page, planner, { subject: 'New headline', text: url + '\nA quote' })
  const dialog = editor(page)
  await expect(panel(page)).toBeVisible()
  // The choice stays in view instead of the keyboard opening on the title.
  await expect(dialog.getByLabel('Title', { exact: true })).not.toBeFocused()
  await expect(button(dialog, 'Add separate task')).toBeEnabled()
  await page.screenshot({ path: info.outputPath('duplicate.png'), animations: 'disabled' })
  await button(dialog, 'Add note to Article').tap()
  const note = noteDialog(page).getByLabel('Note to add')
  await expect(note).toHaveValue('New headline\n\nA quote')
  await noteDialog(page).getByText('Current notes', { exact: true }).tap()
  await expect(noteDialog(page).getByText('Original', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('note.png'), animations: 'disabled' })
  // Going back keeps both unfinished texts.
  await note.fill('A quote\n- [ ] Check it')
  expect(await back(page)).toBe(true)
  await expect(noteDialog(page)).toHaveCount(0)
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('New headline')
  await button(dialog, 'Add note to Article').tap()
  await expect(note).toHaveValue('A quote\n- [ ] Check it')
  // Another device edits the note before this one is saved.
  await planner.op('update_task', { id: saved.id, expected_revision: saved.revision, notes: 'Edited' })
  await button(noteDialog(page), 'Add note').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByText('Note added to Article')).toBeVisible()
  const after = await find(planner, saved.id)
  expect(after).toEqual({ ...before, revision: after.revision, notes: 'Edited\n\nA quote\n- [ ] Check it' })
  expect((await planner.state()).items).toHaveLength(1)
  await button(page, 'Undo last change').tap()
  await expect.poll(async () => (await find(planner, saved.id)).notes).toBe('Edited')
  expect(requests).toEqual([])
})

test('a completed task outside the view opens in place without changing the view, list or tab', async ({
  page,
  planner,
}, info) => {
  const office = await planner.op('create_list', { name: 'Office' })
  await planner.op('create_view', { name: 'Work', lists: [office.id] })
  const saved = await save(planner, 'Finished reading', { notes: 'Done with it' })
  await planner.op('complete_task', { id: saved.id, expected_revision: saved.revision })
  await android(page, planner)
  await button(page.getByRole('navigation', { name: 'Main' }), 'Day').tap()
  await chooseView(page, 'Work')
  await chooseScheduleList(page, 'Office')
  await share(page, { text: url })
  await expect(panel(page)).toContainText('Completed')
  await expect(panel(page)).toContainText('Inbox')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: info.outputPath('completed-dark.png'), animations: 'disabled' })

  await button(panel(page), 'Add note to Finished reading').tap()
  await expect(noteDialog(page).getByLabel('Note to add')).toHaveValue('')
  await expect(button(noteDialog(page), 'Add note')).toBeDisabled()
  await noteDialog(page).getByLabel('Note to add').fill('Seen again')
  await button(noteDialog(page), 'Add note').tap()
  await expect(page.getByText('Still completed · Hidden by Work')).toBeVisible()
  expect(await find(planner, saved.id)).toMatchObject({ done: true, notes: 'Done with it\n\nSeen again' })

  await share(page, { text: url })
  await button(panel(page), 'Open Finished reading').tap()
  const existing = page.getByRole('dialog', { name: 'Unscheduled task' })
  await expect(existing.getByLabel('Title', { exact: true })).toHaveValue('Finished reading')
  await expect(editor(page)).toHaveCount(0)
  await button(existing, 'Reopen task').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await find(planner, saved.id)).done).toBe(false)
  await expect(page.locator('.activeView')).toHaveText('Work')
  await expect(page.locator('.activeList')).toHaveText('Office')
  await expect(button(page.getByRole('navigation', { name: 'Main' }), 'Day')).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect((await planner.state()).items).toHaveLength(1)
})

test('every match is reachable, open work comes first and a separate task is still one tap', async ({
  page,
  planner,
}, info) => {
  const long = 'A very long saved title that wraps over a few lines on a narrow phone screen'
  const done = await save(planner, 'Finished copy')
  for (const title of [long, 'Second', 'Third']) await save(planner, title)
  await planner.op('complete_task', { id: done.id, expected_revision: done.revision })
  await save(planner, 'Different fragment', { url: url + '2' })
  const { lists } = await planner.state()
  await planner.op('create_event', { list_id: lists[0].id, title: 'Call', url, day: '2030-02-07', start: '09:00' })
  await page.setViewportSize({ width: 320, height: 640 })
  await android(page, planner, { subject: 'Separate', text: url })
  const rows = panel(page).getByRole('listitem')
  await expect(panel(page).getByRole('heading')).toHaveText('You already saved this link in 4 tasks')
  // Changes received together can tie, so only the group order is promised.
  expect((await rows.locator('.duplicateTask > b').allTextContents()).sort()).toEqual(
    [long, 'Second', 'Third'].sort(),
  )
  await button(panel(page), 'Show 1 more').tap()
  await expect(rows.last()).toContainText('Finished copy')
  await expect(rows).toHaveCount(4)
  await page.screenshot({ path: info.outputPath('narrow.png'), animations: 'disabled' })
  expect(await page.evaluate(() => document.querySelector('dialog')!.scrollWidth)).toBeLessThanOrEqual(320)
  await button(editor(page), 'Add separate task').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const items = (await planner.state()).items.filter((i) => i.url === url && !i.event)
  expect(items.map((i) => i.title).sort()).toEqual([long, 'Finished copy', 'Second', 'Separate', 'Third'].sort())
})

test('queued shares see earlier additions, wait behind an opened task and follow URL corrections', async ({
  page,
  planner,
}) => {
  await android(page, planner)
  await share(page, { subject: 'First', text: url })
  await share(page, { subject: 'Again', text: url })
  await share(page, { subject: 'Last', text: 'https://other.example.test/' })
  const dialog = editor(page)
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('First')
  await expect(dialog.getByLabel('Title', { exact: true })).toBeFocused()
  await expect(panel(page)).toHaveCount(0)
  await button(dialog, 'Add').tap()
  // The second share of the same link now has a saved task.
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Again')
  await expect(panel(page)).toContainText('First')
  await dialog.getByLabel('URL', { exact: true }).fill(url + '-other')
  await expect(panel(page)).toHaveCount(0)
  await expect(button(dialog, 'Add')).toBeEnabled()
  await dialog.getByLabel('URL', { exact: true }).fill(url)
  await dialog.getByLabel('Title', { exact: true }).fill('Changed draft')
  await button(panel(page), 'Open First').tap()
  const discard = page.getByRole('dialog', { name: 'Discard changes?' })
  await button(discard, 'Cancel').tap()
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Changed draft')
  await button(panel(page), 'Open First').tap()
  await button(discard, 'Discard changes').tap()
  const existing = page.getByRole('dialog', { name: 'Unscheduled task' })
  await expect(existing.getByLabel('Title', { exact: true })).toHaveValue('First')
  await expect(dialog).toHaveCount(0)
  await button(existing, 'Cancel').tap()
  await expect(dialog.getByLabel('Title', { exact: true })).toHaveValue('Last')
  expect(await back(page)).toBe(true)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await planner.state()).items.map((i) => i.title)).toEqual(['First'])
})

test('a note outlives its deleted task and cannot be left behind silently', async ({ page, planner }, info) => {
  const saved = await save(planner, 'Temporary')
  await android(page, planner, { subject: 'Keep me', text: url + '\nA quote' })
  await button(panel(page), 'Add note to Temporary').tap()
  const note = noteDialog(page).getByLabel('Note to add')
  await note.fill('Important detail')
  await planner.op('delete_task', { id: saved.id, expected_revision: saved.revision })
  await expect(noteDialog(page).getByRole('alert')).toContainText('deleted or its link changed')
  await expect(note).toHaveValue('Important detail')
  await expect(button(noteDialog(page), 'Add note')).toBeDisabled()
  await button(noteDialog(page), 'Back').tap()
  await expect(panel(page)).toHaveCount(0)
  // The note stays visible and editable without a saved task to add it to.
  const left = unfinished(page).getByLabel('Unfinished note')
  await expect(left).toHaveValue('Important detail')
  await expect(unfinished(page)).toContainText('No saved task has this link now')
  await left.fill('Important detail, edited')
  await page.screenshot({ path: info.outputPath('unfinished.png'), animations: 'disabled' })
  await button(editor(page), 'Cancel').tap()
  await expect(question(page, 'Discard changes?')).toContainText('unfinished note')
  await button(question(page, 'Discard changes?'), 'Cancel').tap()
  await button(editor(page), 'Add').tap()
  await expect(question(page, 'Add without this note?')).toBeVisible()
  expect((await planner.state()).items).toEqual([])
  await button(question(page, 'Add without this note?'), 'Cancel').tap()
  await expect(left).toHaveValue('Important detail, edited')
  await button(unfinished(page), 'Use in new task').tap()
  await expect(unfinished(page)).toHaveCount(0)
  await expect(editor(page).getByLabel('Notes', { exact: true })).toBeFocused()
  await button(editor(page), 'Add').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([
    { title: 'Keep me', url, notes: 'A quote\n\nImportant detail, edited' },
  ])
})

test('a note follows the user to another match when the link on the first one changes', async ({
  page,
  planner,
}) => {
  const first = await save(planner, 'First', { notes: 'One' })
  const second = await save(planner, 'Second', { notes: 'Two' })
  await android(page, planner, { subject: 'Separate', text: url })
  await button(panel(page), 'Add note to First').tap()
  await noteDialog(page).getByLabel('Note to add').fill('Written once')
  await planner.op('update_task', { id: first.id, expected_revision: first.revision, url: url + '-moved' })
  await expect(noteDialog(page).getByRole('alert')).toContainText('its link changed')
  expect(await back(page)).toBe(true)
  await expect(unfinished(page).getByLabel('Unfinished note')).toHaveValue('Written once')
  // Adding separately with a saved match left still asks about the note.
  await button(editor(page), 'Add separate task').tap()
  await button(question(page, 'Add without this note?'), 'Cancel').tap()
  await button(panel(page), 'Add note to Second').tap()
  await expect(noteDialog(page).getByLabel('Note to add')).toHaveValue('Written once')
  await button(noteDialog(page), 'Add note').tap()
  await expect(page.getByText('Note added to Second')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await find(planner, second.id)).notes).toBe('Two\n\nWritten once')
  expect((await find(planner, first.id)).notes).toBe('One')

  // Leaving the note out is still possible, but only as an explicit choice.
  await share(page, { subject: 'Separate', text: url })
  await button(panel(page), 'Add note to Second').tap()
  await noteDialog(page).getByLabel('Note to add').fill('Not needed')
  await button(noteDialog(page), 'Back').tap()
  await button(editor(page), 'Add separate task').tap()
  await button(question(page, 'Add without this note?'), 'Add without note').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const { items } = await planner.state()
  expect(items).toHaveLength(3)
  expect(JSON.stringify(items)).not.toContain('Not needed')
})

for (const change of ['task deleted', 'link changed'])
  test(`Open keeps an edited draft (${change} while asking to discard it)`, async ({ page, planner }) => {
    const saved = await save(planner, 'Article')
    await android(page, planner, { subject: 'Draft', text: url })
    await editor(page).getByLabel('Title', { exact: true }).fill('Edited draft')
    await button(panel(page), 'Open Article').tap()
    const target = { id: saved.id, expected_revision: saved.revision }
    if (change === 'task deleted') await planner.op('delete_task', target)
    else await planner.op('update_task', { ...target, url: url + '-moved' })
    await expect(panel(page)).toHaveCount(0)
    await button(question(page, 'Discard changes?'), 'Discard changes').tap()
    await expect(question(page, 'Discard changes?')).toHaveCount(0)
    await expect(editor(page).getByRole('alert')).toContainText('“Article” was deleted or its link changed')
    await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('Edited draft')
    await button(editor(page), 'Add').tap()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect((await planner.state()).items.map((i) => i.title)).toContain('Edited draft')
  })

test('Open uses the latest version of a task that was edited while asking', async ({ page, planner }) => {
  const saved = await save(planner, 'Article')
  await android(page, planner, { text: url })
  await editor(page).getByLabel('Title', { exact: true }).fill('Edited draft')
  await button(panel(page), 'Open Article').tap()
  await planner.op('update_task', { id: saved.id, expected_revision: saved.revision, title: 'Renamed' })
  await expect(panel(page)).toContainText('Renamed')
  await button(question(page, 'Discard changes?'), 'Discard changes').tap()
  const existing = page.getByRole('dialog', { name: 'Unscheduled task' })
  await expect(existing.getByLabel('Title', { exact: true })).toHaveValue('Renamed')
  await existing.getByLabel('Title', { exact: true }).fill('Saved')
  await button(existing, 'Save').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await find(planner, saved.id)).title).toBe('Saved')
})

// Fail each send twice, since the app repeats a dropped request once by itself.
async function loseReplies(page: Page, commit: boolean) {
  const bodies: string[] = []
  await page.route('**/api/batch', async (route) => {
    bodies.push(route.request().postData()!)
    if (commit && bodies.length === 1) await route.fetch()
    await route.abort()
  })
  return bodies
}

for (const from of ['error notice', 'draft'])
  test(`one successful retry from the ${from} finishes the share and adds one undoable note`, async ({
    page,
    planner,
  }) => {
    const saved = await save(planner, 'Article', { notes: 'Original' })
    await android(page, planner, { text: url })
    await share(page, { subject: 'Next', text: 'https://other.example.test/' })
    await button(panel(page), 'Add note to Article').tap()
    const note = noteDialog(page).getByLabel('Note to add')
    await note.fill('Only once')
    const bodies = await loseReplies(page, true)
    await button(noteDialog(page), 'Add note').tap()
    await expect(button(noteDialog(page), 'Retry')).toBeVisible()
    // An edit now could add both versions, so the text waits for an answer.
    await expect(note).toHaveValue('Only once')
    await expect(note).not.toBeEditable()
    await expect(noteDialog(page).getByText('could not confirm')).toBeVisible()
    if (from === 'draft') {
      // The draft offers the same retry and no way to send the note elsewhere.
      await button(noteDialog(page), 'Back').tap()
      await expect(unfinished(page).getByLabel('Unfinished note')).not.toBeEditable()
      await expect(button(panel(page), 'Add note to Article')).toBeDisabled()
      await button(editor(page), 'Add separate task').tap()
      await expect(question(page, 'Add without this note?')).toContainText('could not confirm')
      await button(question(page, 'Add without this note?'), 'Cancel').tap()
    }
    await page.unroute('**/api/batch')
    const settled = page.waitForRequest('**/api/batch')
    if (from === 'draft') await button(unfinished(page), 'Try again').tap()
    else await button(noteDialog(page), 'Retry').tap()
    bodies.push((await settled).postData()!)
    // The note is saved, so the next share takes this draft's place.
    await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('Next')
    await expect(noteDialog(page)).toHaveCount(0)
    expect(bodies).toHaveLength(3)
    expect(new Set(bodies).size).toBe(1)
    expect((await find(planner, saved.id)).notes).toBe('Original\n\nOnly once')
    await button(editor(page), 'Cancel').tap()
    await button(page, 'Undo last change').tap()
    await expect.poll(async () => (await find(planner, saved.id)).notes).toBe('Original')
    expect((await planner.state()).items).toHaveLength(1)
  })

async function addSteps(page: Page, steps: string[]) {
  await button(editor(page), 'More options').tap()
  await editor(page).getByLabel('New step').tap()
  for (const text of steps) {
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }
}
/** The saved note is gone from the draft, and everything else is still there to add. */
async function addKeptDraft(page: Page, planner: Planner, steps: string[]) {
  await expect(noteDialog(page)).toHaveCount(0)
  await expect(page.getByText('New task not saved yet')).toBeVisible()
  await expect(unfinished(page)).toHaveCount(0)
  await expect(button(panel(page), 'Add note to Article')).toBeEnabled()
  await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('Separate')
  for (const [n, text] of steps.entries())
    await expect(editor(page).getByLabel('Step ' + (n + 1), { exact: true })).toHaveValue(text)
  // The steps are unsaved work, but the note no longer is.
  await button(editor(page), 'Cancel').tap()
  await expect(question(page, 'Discard changes?')).not.toContainText('note')
  await button(question(page, 'Discard changes?'), 'Cancel').tap()
  await button(editor(page), 'Add separate task').tap()
  await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('Next')
  const { items } = await planner.state()
  expect(items).toHaveLength(2)
  expect(items.find((i) => i.title === 'Separate')).toMatchObject({
    url,
    notes: 'A quote',
    checklist: steps.map((title) => ({ title, done: false })),
  })
}

test('checklist steps in the draft stay after its note is added to the saved task', async ({ page, planner }) => {
  const saved = await save(planner, 'Article', { notes: 'Original' })
  await android(page, planner, { subject: 'Separate', text: url + '\nA quote' })
  await share(page, { subject: 'Next', text: 'https://other.example.test/' })
  await addSteps(page, ['Read it', 'Reply'])
  await button(panel(page), 'Add note to Article').tap()
  await noteDialog(page).getByLabel('Note to add').fill('For the saved task')
  await button(noteDialog(page), 'Add note').tap()
  await addKeptDraft(page, planner, ['Read it', 'Reply'])
  expect((await find(planner, saved.id)).notes).toBe('Original\n\nFor the saved task')
})

for (const from of ['error notice', 'draft'])
  test(`steps added after an unconfirmed note stay when a retry from the ${from} saves it`, async ({
    page,
    planner,
  }) => {
    const saved = await save(planner, 'Article', { notes: 'Original' })
    await android(page, planner, { subject: 'Separate', text: url + '\nA quote' })
    await share(page, { subject: 'Next', text: 'https://other.example.test/' })
    await button(panel(page), 'Add note to Article').tap()
    await noteDialog(page).getByLabel('Note to add').fill('Only once')
    const bodies = await loseReplies(page, true)
    await button(noteDialog(page), 'Add note').tap()
    await expect(button(noteDialog(page), 'Retry')).toBeVisible()
    await button(noteDialog(page), 'Back').tap()
    await addSteps(page, ['Read it', 'Reply'])
    await page.unroute('**/api/batch')
    const settled = page.waitForRequest('**/api/batch')
    if (from === 'draft') await button(unfinished(page), 'Try again').tap()
    else await button(editor(page), 'Retry').tap()
    expect((await settled).postData()).toBe(bodies[0])
    await addKeptDraft(page, planner, ['Read it', 'Reply'])
    expect((await find(planner, saved.id)).notes).toBe('Original\n\nOnly once')
  })

for (const [field, change, value] of [
  ['title', (page: Page) => editor(page).getByLabel('Title', { exact: true }).fill('Mine'), { title: 'Mine' }],
  [
    'deadline',
    (page: Page) => editor(page).getByLabel('Due date', { exact: true }).fill('2030-02-07'),
    { due: '2030-02-07' },
  ],
  ['star', (page: Page) => button(editor(page), 'Add to Focus').tap(), { focus: true }],
] as const)
  test(`a changed ${field} keeps the draft open after its note is saved`, async ({ page, planner }) => {
    const saved = await save(planner, 'Article')
    await android(page, planner, { subject: 'Separate', text: url })
    await change(page)
    await button(panel(page), 'Add note to Article').tap()
    await noteDialog(page).getByLabel('Note to add').fill('For the saved task')
    await button(noteDialog(page), 'Add note').tap()
    await expect(page.getByText('New task not saved yet')).toBeVisible()
    await button(editor(page), 'Add separate task').tap()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const { items } = await planner.state()
    expect(items).toHaveLength(2)
    expect(items.find((i) => i.id !== saved.id)).toMatchObject(value)
    expect((await find(planner, saved.id)).notes).toBe('For the saved task')
  })

test('a change that was undone, or shared text alone, does not keep the draft open', async ({ page, planner }) => {
  const saved = await save(planner, 'Article')
  await android(page, planner, { subject: 'Separate', text: url + '\nA quote' })
  const title = editor(page).getByLabel('Title', { exact: true })
  await title.fill('Mine')
  await title.fill('Separate')
  await addSteps(page, ['Read it'])
  await button(editor(page), 'Remove Read it').tap()
  await button(panel(page), 'Add note to Article').tap()
  await button(noteDialog(page), 'Add note').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await find(planner, saved.id)).notes).toBe('Separate\n\nA quote')
  expect((await planner.state()).items).toHaveLength(1)
})

test('a refused retry unlocks the note for another choice', async ({ page, planner }) => {
  const saved = await save(planner, 'Article')
  await android(page, planner, { subject: 'Separate', text: url })
  await button(panel(page), 'Add note to Article').tap()
  const note = noteDialog(page).getByLabel('Note to add')
  await note.fill('Mine')
  // Keep interception stable while the other writer's update is pulled.
  // Removing a route mid-pull can strand the browser's refresh.
  let attempts = 0
  await page.route('**/api/batch', (route) => (++attempts <= 2 ? route.abort() : route.continue()))
  await button(noteDialog(page), 'Add note').tap()
  await expect(button(noteDialog(page), 'Try again')).toBeVisible()
  await expect(note).not.toBeEditable()
  // The task now holds a different page. The held note must not land on it.
  await planner.op('update_task', { id: saved.id, expected_revision: saved.revision, url: url + '-moved' })
  await button(noteDialog(page), 'Try again').tap()
  await expect(note).toBeEditable()
  await expect(noteDialog(page).getByText('The link on this item changed')).toBeVisible()
  await button(noteDialog(page), 'Back').tap()
  await button(unfinished(page), 'Use in new task').tap()
  await button(editor(page), 'Add').tap()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await find(planner, saved.id)).notes).toBe('')
  expect((await planner.state()).items.map((i) => [i.title, i.notes])).toContainEqual(['Separate', 'Mine'])
})

test('discarding the share withdraws Retry for its unsent note, even after a remote edit', async ({
  page,
  planner,
}) => {
  const saved = await save(planner, 'Article')
  await android(page, planner, { text: url })
  await share(page, { subject: 'Next', text: url })
  await button(panel(page), 'Add note to Article').tap()
  await noteDialog(page).getByLabel('Note to add').fill('Discard me')
  await loseReplies(page, false)
  await button(noteDialog(page), 'Add note').tap()
  await expect(button(noteDialog(page), 'Retry')).toBeVisible()
  await page.unroute('**/api/batch')
  await button(noteDialog(page), 'Back').tap()
  await expect(button(unfinished(page), 'Try again')).toBeVisible()
  await button(editor(page), 'Cancel').tap()
  await button(question(page, 'Discard changes?'), 'Discard changes').tap()
  await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('Next')
  await expect(button(page, 'Retry')).toHaveCount(0)
  await planner.op('update_task', { id: saved.id, expected_revision: saved.revision, title: 'Renamed' })
  await expect(button(panel(page), 'Open Renamed')).toBeVisible()
  await expect(button(page, 'Retry')).toHaveCount(0)
  await expect(unfinished(page)).toHaveCount(0)
  expect((await find(planner, saved.id)).notes).toBe('')
})

for (const reply of ['delayed', 'lost'])
  test(`a ${reply} reply to a note already sent cannot close or leave Retry on the next share`, async ({
    page,
    planner,
  }) => {
    const saved = await save(planner, 'Article')
    await android(page, planner, { text: url })
    await share(page, { subject: 'Next', text: 'https://other.example.test/' })
    await button(panel(page), 'Add note to Article').tap()
    await noteDialog(page).getByLabel('Note to add').fill('Already sent')
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let sends = 0
    await page.route('**/api/batch', async (route) => {
      // In the lost case, hold the final reply after the automatic retry.
      if (++sends === 1 && reply === 'lost') return route.abort()
      const response = await route.fetch()
      await held
      if (reply === 'lost') return route.abort()
      await route.fulfill({ response })
    })
    try {
      await button(noteDialog(page), 'Add note').tap()
      await expect.poll(async () => (await find(planner, saved.id)).notes).toBe('Already sent')
      expect(await back(page)).toBe(true)
      await expect(noteDialog(page)).toHaveCount(0)
      expect(await back(page)).toBe(true)
      await button(question(page, 'Leave while saving?'), 'Leave editor').tap()
      await expect(editor(page)).toHaveCount(0)
    } finally {
      release()
    }
    await expect(editor(page).getByLabel('Title', { exact: true })).toHaveValue('Next')
    await expect(button(page, 'Retry')).toHaveCount(0)
    await expect(unfinished(page)).toHaveCount(0)
    expect((await find(planner, saved.id)).notes).toBe('Already sent')
  })

for (const revise of [false, true])
  test(
    'Retry for Add without note ' + (revise ? 'keeps a later edit' : 'closes an unchanged draft'),
    async ({ page, planner }) => {
      const saved = await save(planner, 'Article')
      await android(page, planner, { subject: 'Separate', text: url })
      await button(panel(page), 'Add note to Article').tap()
      await noteDialog(page).getByLabel('Note to add').fill('First draft')
      await button(noteDialog(page), 'Back').tap()
      await button(editor(page), 'Add separate task').tap()
      await loseReplies(page, false)
      await button(question(page, 'Add without this note?'), 'Add without note').tap()
      const retry = button(editor(page), 'Retry')
      await expect(retry).toBeVisible()
      await page.unroute('**/api/batch')
      const note = unfinished(page).getByLabel('Unfinished note')
      if (revise) await note.fill('Revised text')
      await retry.tap()
      if (revise) {
        await expect(page.getByText('Earlier changes saved. New edits are still open.')).toBeVisible()
        await expect(note).toHaveValue('Revised text')
      } else await expect(editor(page)).toHaveCount(0)
      expect((await planner.state()).items).toMatchObject([
        { id: saved.id, notes: '' },
        { title: 'Separate', notes: '' },
      ])
    },
  )

test('saving an unfinished note does not settle or repeat an unconfirmed separate task', async ({
  page,
  planner,
}) => {
  const saved = await save(planner, 'Article')
  await android(page, planner, { subject: 'Separate', text: url })
  await button(panel(page), 'Add note to Article').tap()
  await noteDialog(page).getByLabel('Note to add').fill('My note')
  await button(noteDialog(page), 'Back').tap()
  const separate = button(editor(page), 'Add separate task')
  await separate.tap()
  const requests = await loseReplies(page, true)
  await button(question(page, 'Add without this note?'), 'Add without note').tap()
  await expect(button(editor(page), 'Retry')).toBeVisible()
  await page.unroute('**/api/batch')
  await back(page)
  const discard = question(page, 'Discard changes?')
  await expect(discard).toContainText('could not be confirmed')
  await button(discard, 'Cancel').tap()
  await button(panel(page), 'Add note to Article').tap()
  await button(noteDialog(page), 'Add note').tap()
  await expect(noteDialog(page)).toHaveCount(0)
  await expect(editor(page)).toBeVisible()
  await expect(button(editor(page), 'Retry')).toBeVisible()
  const repeated = page.waitForRequest('**/api/batch')
  await separate.tap()
  expect((await repeated).postData()).toBe(requests[0])
  await expect(editor(page)).toHaveCount(0)
  expect((await planner.state()).items).toMatchObject([
    { id: saved.id, notes: 'My note' },
    { title: 'Separate', notes: '' },
  ])
  await button(page, 'Undo last change').tap()
  await expect.poll(async () => (await find(planner, saved.id)).notes).toBe('')
})

test('an unedited share asks before leaving an in-flight or unconfirmed Add', async ({ page, planner }) => {
  await android(page, planner, { subject: 'Article', text: url })
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/api/batch', async (route) => {
    await held
    await route.abort()
  })
  try {
    await button(editor(page), 'Add').tap()
    expect(await back(page)).toBe(true)
    await button(question(page, 'Leave while saving?'), 'Cancel').tap()
  } finally {
    release()
  }
  await expect(button(editor(page), 'Retry')).toBeVisible()
  expect(await back(page)).toBe(true)
  await button(question(page, 'Discard changes?'), 'Cancel').tap()
  await expect(button(editor(page), 'Retry')).toBeVisible()
  expect((await planner.state()).items).toHaveLength(0)
})

test('an invalid shared title cannot prompt to leave out an unfinished note', async ({ page, planner }) => {
  await save(planner, 'Article')
  await android(page, planner, { subject: 'Separate', text: url })
  await button(panel(page), 'Add note to Article').tap()
  await noteDialog(page).getByLabel('Note to add').fill('Keep this')
  await button(noteDialog(page), 'Back').tap()
  await editor(page).getByLabel('Title', { exact: true }).fill('   ')
  await expect(button(editor(page), 'Add separate task')).toBeDisabled()
  // Trigger form submission even when a browser suppresses implicit Enter on a disabled button.
  await editor(page)
    .locator('form')
    .evaluate((form) => (form as HTMLFormElement).requestSubmit())
  await expect(question(page, 'Add without this note?')).toHaveCount(0)
  await expect(unfinished(page).getByLabel('Unfinished note')).toHaveValue('Keep this')
})
