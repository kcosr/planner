import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'test',
  fullyParallel: true,
  workers: 4,
  timeout: 35000,
  use: { headless: true, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC', trace: 'retain-on-failure' },
  reporter: 'list',
})
