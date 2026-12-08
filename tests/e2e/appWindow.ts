import type { ElectronApplication, Page } from '@playwright/test'

/**
 * The app's window once Ambio's page has loaded. Since Electron 45 Playwright
 * hands back the first window while it is still blank, before main loads the
 * renderer, so anything done to it straight away races that navigation.
 */
export async function appWindow(app: ElectronApplication): Promise<Page> {
  const page = await app.firstWindow()
  await page.waitForURL(/^(file|https?):/)
  await page.waitForLoadState('domcontentloaded')
  return page
}
