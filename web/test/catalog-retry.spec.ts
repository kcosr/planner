import { expect, sidebarButton, test } from './fixture'

for (const kind of ['list', 'view'] as const)
  for (const external of [false, true])
    test(`Retry for a ${kind} ${external ? 'protects a remote rename' : 'uses the confirmed revision'}`, async ({
      page,
      planner,
    }) => {
      const list = kind === 'list'
      const { id } = list
        ? await planner.op('create_list', { name: 'Original' })
        : await planner.op('create_view', { name: 'Original', all_lists: true })
      const record = async () => (await planner.state())[list ? 'lists' : 'views'].find((x) => x.id === id)!
      if (list) await (await sidebarButton(page, 'Original')).click()
      await page.getByRole('button', { name: list ? 'Edit list' : 'Edit Original view', exact: true }).click()
      const editor = page.getByRole('dialog', { name: 'Edit ' + kind })
      const name = editor.getByLabel(list ? 'List name' : 'View name')
      const save = editor.getByRole('button', { name: list ? 'Save' : 'Save view', exact: true })
      const retry = editor.getByRole('button', { name: 'Retry', exact: true })
      const sent: string[] = []
      await page.route('**/api/batch', async (route) => {
        sent.push(route.request().postData()!)
        if (sent.length <= 2) return route.abort()
        if (!external || sent.length !== 3) return route.continue()
        // The other writer acts after Retry commits, before this editor receives its receipt.
        const response = await route.fetch()
        const first = await record()
        expect(first.name).toBe('First edit')
        await planner.op('rename_' + kind, { id, expected_revision: first.revision, name: 'Remote edit' })
        await route.fulfill({ response })
      })

      await expect(name).toHaveValue('Original')
      await name.fill('First edit')
      await save.click()
      await expect(retry).toBeVisible()
      expect((await record()).name).toBe('Original')
      await name.fill('Second edit')
      const reply = page.waitForResponse('**/api/batch')
      await retry.click()
      expect((await reply).ok()).toBe(true)
      await expect(editor.locator('form')).toHaveAttribute('aria-busy', 'false')
      await expect(name).toHaveValue('Second edit')
      expect(sent).toEqual([sent[0], sent[0], sent[0]])

      if (external) {
        await expect(page.locator('aside .sourceRow').filter({ hasText: 'Remote edit' })).toBeVisible()
        if (await save.isEnabled()) await save.click()
        await expect(editor.getByText(/changed elsewhere/)).toBeVisible()
        await expect(name).toHaveValue('Second edit')
        expect((await record()).name).toBe('Remote edit')
      } else {
        const first = await record()
        expect(first.name).toBe('First edit')
        await save.click()
        await expect(editor).toHaveCount(0)
        expect(JSON.parse(sent[3]).steps).toMatchObject([
          { name: 'rename_' + kind, arguments: { id, expected_revision: first.revision, name: 'Second edit' } },
        ])
        expect((await record()).name).toBe('Second edit')
      }
    })
