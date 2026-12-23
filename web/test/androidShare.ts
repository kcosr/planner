// Stand in for the native bridge that hands shared text to the page.
import type { Page } from '@playwright/test'
import { expect, type Planner } from './fixture'

export type Share = { text: string; subject?: string }
export async function android(page: Page, planner: Planner, first?: Share) {
  await page.addInitScript((first) => {
    const queue = first ? [first] : []
    let requested = false
    function deliver() {
      if (!requested || !queue.length) return
      requested = false
      const data = JSON.stringify({ type: 'planner.share', subject: '', ...queue.shift() })
      window.dispatchEvent(new MessageEvent('message', { data }))
    }
    window.addEventListener('test:share', (e) => {
      queue.push((e as CustomEvent<Share>).detail)
      deliver()
    })
    window.PlannerAndroid = {
      refresh() {},
      requestShare() {
        requested = true
        deliver()
      },
    }
  }, first)
  await page.goto(planner.origin)
  await expect(page.locator('main')).toBeVisible()
}

export const share = (page: Page, content: Share) =>
  page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('test:share', { detail }))
  }, content)
