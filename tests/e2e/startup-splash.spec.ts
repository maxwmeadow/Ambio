import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { appWindow } from './appWindow'

test('keeps the startup splash visible while deciding whether to resume a project', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ambio-startup-'))
  const appData = join(home, 'AppData', 'Roaming'), localData = join(home, 'AppData', 'Local')
  const config = join(home, '.ambio'), project = join(home, 'project')
  for (const dir of [appData, localData, config, project]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(project, 'main.ts'), 'export const ready = true\n')
  writeFileSync(join(config, 'projects.json'), JSON.stringify([{
    id: 'startup-fixture', name: 'Startup fixture', rootPath: project, ignoredPaths: [],
    openedAt: 1, sourceBoundariesReviewedAt: 1, workbenchOpenedAt: 1,
  }]))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({ args: ['.'], env: { ...env, HOME: home, USERPROFILE: home,
      APPDATA: appData, LOCALAPPDATA: localData, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1' } })
    const page = await appWindow(app)
    await page.waitForURL(/e2e=1/)
    await expect(page.locator('.ambio-launcher')).toBeVisible()
    const initialModules = await page.evaluate(() => [...new Set([
      ...Array.from(document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'), script => script.src),
      ...performance.getEntriesByType('resource').map(entry => entry.name),
    ])].filter(url => url.startsWith('file:') && new URL(url).pathname.endsWith('.js')))
    const initialBytes = initialModules.reduce((sum, url) => sum + statSync(fileURLToPath(url)).size, 0)
    expect(initialBytes, 'built JavaScript loaded before the launcher is usable').toBeGreaterThan(0)
    expect(initialBytes, 'built JavaScript loaded before the launcher is usable').toBeLessThan(4_500_000)
    expect(initialModules.some(url => /\/(SourcePreviewDialog|HistoryDiff|sourceEditor)-/.test(url))).toBe(false)
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fulfill({ json: [] }))
    const startupUrl = new URL(page.url())
    startupUrl.searchParams.delete('e2e')
    startupUrl.searchParams.delete('home')
    const splash = page.getByRole('status', { name: 'Loading Ambio' })
    const launcher = page.locator('.ambio-launcher')
    const workbench = page.locator('.ambio-toolbar')

    for (const resumeId of ['startup-fixture', null]) {
      await app.evaluate(({ ipcMain }) => {
        const gate = { entered: false, release: (_id: string | null) => {} }
        const result = new Promise<string | null>(resolve => { gate.release = resolve })
        Object.assign(globalThis, { startupResumeGate: gate })
        ipcMain.removeHandler('project:get-resume-id')
        ipcMain.handle('project:get-resume-id', () => {
          gate.entered = true
          return result
        })
      })
      await page.goto(startupUrl.toString())
      await expect.poll(() => app!.evaluate(() => (globalThis as any).startupResumeGate.entered)).toBe(true)
      await expect(splash).toBeVisible()
      await expect(splash.getByRole('img', { name: 'Ambio' })).toBeVisible()
      await expect(launcher).toBeHidden()
      await expect(workbench).toBeHidden()

      await app.evaluate((_, id) => (globalThis as any).startupResumeGate.release(id), resumeId)
      await expect(resumeId ? workbench : launcher).toBeVisible()
      await expect(splash).toBeHidden()
    }
  } finally { await app?.close(); rmSync(home, { recursive: true, force: true }) }
})

test('opens the saved project when another listener holds the preferred API port', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ambio-startup-ports-'))
  const project = join(home, 'project'), config = join(home, '.ambio')
  const appData = join(home, 'AppData', 'Roaming'), localData = join(home, 'AppData', 'Local')
  for (const dir of [project, config, appData, localData]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(project, 'main.ts'), 'export const ready = true\n')
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ resumeProjectId: 'fallback-port' }))
  writeFileSync(join(config, 'projects.json'), JSON.stringify([{
    id: 'fallback-port', name: 'Fallback port fixture', rootPath: project, ignoredPaths: [],
    openedAt: 1, sourceBoundariesReviewedAt: 1, workbenchOpenedAt: 1, openedForCode: true,
  }]))
  let mistakenRegistrations = 0
  const listener = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/api/workspace') mistakenRegistrations++
    response.writeHead(401).end()
  })
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  let app: ElectronApplication | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      listener.once('error', error => (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? resolve() : reject(error))
      listener.listen(7743, '127.0.0.1', resolve)
    })
    app = await electron.launch({ args: ['.'], env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData,
      LOCALAPPDATA: localData, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_OPEN_PATHS: '1' } })
    const page = await appWindow(app)
    await page.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Map' }).click()
    await expect(page.getByRole('button', { name: 'Unsorted files' })).toContainText('1', { timeout: 20_000 })
    expect(mistakenRegistrations).toBe(0)
  } finally {
    await app?.close()
    if (listener.listening) await new Promise<void>(resolve => listener.close(() => resolve()))
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
