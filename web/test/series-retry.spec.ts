import { expect, test } from './fixture'

for (const action of ['Entire series', 'Tomorrow'])
  test(`a title edit after Retry of ${action} leaves the confirmed weekly schedule intact`, async ({
    page,
    planner,
  }) => {
    // Open the second Friday. The morning session has already ended.
    const missed = action === 'Tomorrow'
    const list_id = (await planner.state()).lists[0].id
    const { id: task_id } = await planner.op('create_task', { list_id, title: 'Read report' })
    const { id } = await planner.op('schedule_session', {
      task_id,
      day: '2030-01-25',
      start: missed ? '08:00' : '14:00',
      repeat: 'weekly',
    })
    await page.clock.setFixedTime(new Date('2030-02-01T10:00:00Z'))
    await page.reload()
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Calendar' }).click()
    const range = page.getByRole('group', { name: 'Calendar range' })
    await range.getByRole('button', { name: 'Day', exact: true }).click()
    await page.locator('.blockItem').click()
    const editor = page.getByRole('dialog').last()
    const title = editor.getByLabel('Title', { exact: true })
    const save = editor.getByRole('button', { name: 'Save', exact: true })
    await expect(editor.getByLabel('Planned date')).toHaveValue('2030-02-01')
    if (missed) await editor.getByRole('button', { name: 'More options' }).click()
    else {
      await editor.getByLabel('Starts').fill('15:30')
      await save.click()
    }

    const sent: string[] = []
    await page.route('**/api/batch', (route) => {
      sent.push(route.request().postData()!)
      return sent.length <= 2 ? route.abort() : route.continue()
    })
    await editor.getByRole('button', { name: action, exact: true }).click()
    const retry = editor.getByRole('button', { name: 'Retry', exact: true })
    await expect(retry).toBeVisible()
    await title.fill('Read revised report')
    const reply = page.waitForResponse('**/api/batch')
    await retry.click()
    expect((await reply).ok()).toBe(true)
    await expect(editor.locator('form')).toHaveAttribute('aria-busy', 'false')
    await expect(title).toHaveValue('Read revised report')
    expect(sent).toEqual([sent[0], sent[0], sent[0]])
    const [confirmed] = (await planner.state()).items
    expect(confirmed.title).toBe('Read report')
    expect(confirmed.plans).toHaveLength(missed ? 2 : 1)
    expect(confirmed.plans.find((p) => p.id === id)).toMatchObject({
      day: '2030-01-25',
      start: missed ? 480 : 930,
      repeat: 'weekly',
      skip: missed ? ['2030-02-01'] : [],
    })
    if (missed)
      expect(confirmed.plans.find((p) => p.start === null)).toMatchObject({ day: '2030-02-02', repeat: null })

    await save.click()
    await expect(page.getByRole('dialog', { name: 'Change repeating time' })).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(JSON.parse(sent[3]).steps).toMatchObject([{ name: 'update_task' }])
    const [saved] = (await planner.state()).items
    expect(saved.title).toBe('Read revised report')
    expect(saved.plans).toEqual(confirmed.plans)
  })
