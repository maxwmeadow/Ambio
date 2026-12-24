import { _electron as electron, expect, test } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { skipAgentGuides } from './agentGuides'
import { appWindow } from './appWindow'

test('an update waits beside the window controls, and its notes are grouped', async ({}, info) => {
  const home = mkdtempSync(join(tmpdir(), 'ambio-updates-'))
  const root = join(home, 'project')
  const appData = join(home, 'AppData', 'Roaming'), localData = join(home, 'AppData', 'Local')
  for (const dir of [root, appData, localData, join(home, '.ambio')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(home, '.ambio', 'settings.json'), JSON.stringify({ theme: 'dark', lastSeenVersion: '0.0.1' }))
  writeFileSync(join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Harbor', rootPath: root, ignoredPaths: [], languageOverrides: {}, layoutPreferences: {} }]))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  const app = await electron.launch({ args: [`--user-data-dir=${join(home, 'profile')}`, '.'], env: { ...env, HOME: home, USERPROFILE: home,
    APPDATA: appData, LOCALAPPDATA: localData, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_ROOT: root } })
  try {
    const page = await appWindow(app)
    await page.emulateMedia({ colorScheme: null })
    await page.waitForURL(/e2e=1/)
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fulfill({ json:
      new URL(route.request().url()).pathname === '/api/canvas/history' ? { messages: [], nextCursor: '' } : [] }))

    // The first launch after an update shows its notes, grouped under headings.
    const notes = page.getByRole('dialog', { name: /^What's New in / })
    await expect(notes).toBeVisible()
    await expect(notes.getByRole('heading', { level: 3 }).first()).toBeVisible()
    await expect(notes.getByRole('listitem').first().locator('strong')).toBeVisible()
    await page.screenshot({ path: info.outputPath('whats-new.png') })
    await notes.getByRole('button', { name: 'Close' }).click()

    const pill = page.getByRole('button', { name: 'Restart to update', exact: true })
    await expect(pill).toHaveCount(0)
    // Main's status, and a stand-in for the install so the click does not quit the app.
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      const status = { state: 'ready', version: '9.9.9' }
      const state = globalThis as unknown as { installs: number }
      state.installs = 0
      ipcMain.removeHandler('update:get-status'); ipcMain.handle('update:get-status', () => status)
      ipcMain.removeHandler('update:install'); ipcMain.handle('update:install', () => { state.installs++ })
      BrowserWindow.getAllWindows()[0].webContents.send('update:status', status)
    })
    await expect(pill).toBeVisible()
    await page.screenshot({ path: info.outputPath('launcher.png') })

    await skipAgentGuides(page)
    const url = new URL(page.url()); url.searchParams.delete('home'); await page.goto(url.toString())
    await expect(page.locator('.ambio-title-strip')).toBeVisible()
    await expect(pill).toHaveCount(1)
    await page.screenshot({ path: info.outputPath('workbench.png') })
    // Clear of the native window controls, inside the title bar.
    const [box, strip, free] = [await pill.boundingBox(), await page.locator('.ambio-title-strip').boundingBox(), await page.evaluate(() => {
      const overlay = (navigator as unknown as { windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay
      return overlay?.visible ? overlay.getTitlebarAreaRect().right : innerWidth
    })]
    expect(box!.x + box!.width).toBeLessThanOrEqual(free)
    expect(box!.x + box!.width).toBeGreaterThan(free - 170)
    expect(box!.y).toBeGreaterThanOrEqual(strip!.y)
    expect(box!.y + box!.height).toBeLessThanOrEqual(strip!.y + strip!.height)
    await pill.click()
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { installs: number }).installs)).toBe(1)
  } finally {
    await app.close()
    rmSync(home, { recursive: true, force: true })
  }
})
