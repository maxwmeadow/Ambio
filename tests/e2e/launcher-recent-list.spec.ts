import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appWindow } from './appWindow'

// A long Recently opened list in a small window: the launcher scrolls, a
// bottom row's menu stays on screen, and opening it never moves the page.
test('keeps the recent project list and its menus inside a small window', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ambio-launcher-list-'))
  const appData = join(home, 'AppData', 'Roaming'), localData = join(home, 'AppData', 'Local')
  const config = join(home, '.ambio')
  for (const dir of [appData, localData, config]) mkdirSync(dir, { recursive: true })
  const projects = Array.from({ length: 12 }, (_, index) => {
    const rootPath = join(home, `project-${index}`)
    mkdirSync(rootPath)
    writeFileSync(join(rootPath, 'main.ts'), 'export const ready = true\n')
    return {
      id: `launcher-fixture-${index}`, name: `Fixture ${index}`, rootPath, ignoredPaths: [],
      openedAt: 1_000 - index, sourceBoundariesReviewedAt: 1, workbenchOpenedAt: 1,
    }
  })
  writeFileSync(join(config, 'projects.json'), JSON.stringify(projects))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({ args: ['.'], env: { ...env, HOME: home, USERPROFILE: home,
      APPDATA: appData, LOCALAPPDATA: localData, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1' } })
    const page = await appWindow(app)
    await page.waitForURL(/e2e=1/)
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fulfill({ json: [] }))
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      ipcMain.removeHandler('project:get-resume-id')
      ipcMain.handle('project:get-resume-id', () => null)
      const win = BrowserWindow.getAllWindows()[0]
      win.unmaximize()
      win.setContentSize(1100, 640)
    })
    await page.reload()

    const launcher = page.locator('.ambio-launcher')
    const titlebar = page.locator('.ambio-launcher__titlebar')
    await expect(launcher).toBeVisible()
    await page.getByRole('button', { name: 'Show all 12 projects' }).click()
    const list = page.getByRole('list', { name: 'Recent projects' })
    await expect(list.getByRole('listitem')).toHaveCount(12)

    // The list is reachable: the last row scrolls into the window.
    const lastRow = list.getByRole('listitem').last()
    await lastRow.scrollIntoViewIfNeeded()
    await expect(lastRow).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: 'Show recent projects only' })).toBeVisible()

    const pageScroll = () => page.evaluate(() => ({
      root: document.getElementById('root')!.scrollTop,
      body: document.body.scrollTop,
      html: document.documentElement.scrollTop,
      launcher: document.querySelector('.ambio-launcher')!.scrollTop,
    }))
    const before = await pageScroll()
    const titlebarBefore = await titlebar.boundingBox()
    expect(titlebarBefore?.y).toBe(0)

    // A bottom row's menu opens fully on screen, focused, without moving anything.
    await lastRow.getByRole('button', { name: 'Actions for Fixture 11' }).click()
    const menu = page.getByRole('menu', { name: 'Fixture 11 actions' })
    await expect(menu).toBeVisible()
    await expect(menu).toBeInViewport({ ratio: 1 })
    await expect(menu.getByRole('menuitem', { name: 'Delete project map…' })).toBeInViewport({ ratio: 1 })
    await expect(menu.getByRole('menuitem').first()).toBeFocused()
    const box = await menu.boundingBox()
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    expect(box!.y).toBeGreaterThanOrEqual(titlebarBefore!.height)
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height)
    expect(await pageScroll()).toEqual(before)
    expect((await titlebar.boundingBox())?.y).toBe(0)

    // A top row's menu still opens downward.
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await list.getByRole('listitem').first().evaluate(row => {
      row.scrollIntoView({ block: 'start' })
      row.closest('.ambio-launcher')!.scrollTop -= 80
    })
    await list.getByRole('button', { name: 'Actions for Fixture 0' }).click()
    const firstMenu = page.getByRole('menu', { name: 'Fixture 0 actions' })
    await expect(firstMenu).toBeInViewport({ ratio: 1 })
    const firstButton = await list.getByRole('button', { name: 'Actions for Fixture 0' }).boundingBox()
    expect((await firstMenu.boundingBox())!.y).toBeGreaterThan(firstButton!.y)

    // Searching with no matches does not cause the launcher to shift horizontally
    await page.keyboard.press('Escape')
    const searchInput = page.locator('.ambio-launcher__search-box input')
    await searchInput.fill('no-such-project-xyz')
    await expect(page.locator('.ambio-launcher__empty-search')).toBeVisible()
  } finally { await app?.close(); rmSync(home, { recursive: true, force: true }) }
})

test('does not shift the launcher card horizontally when search results change on a wide display', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ambio-launcher-shift-'))
  const appData = join(home, 'AppData', 'Roaming'), localData = join(home, 'AppData', 'Local')
  const config = join(home, '.ambio')
  for (const dir of [appData, localData, config]) mkdirSync(dir, { recursive: true })
  const projects = Array.from({ length: 8 }, (_, index) => {
    const rootPath = join(home, `project-${index}`)
    mkdirSync(rootPath)
    writeFileSync(join(rootPath, 'main.ts'), 'export const ready = true\n')
    return {
      id: `shift-fixture-${index}`, name: `Fixture ${index}`, rootPath, ignoredPaths: [],
      openedAt: 1_000 - index, sourceBoundariesReviewedAt: 1, workbenchOpenedAt: 1,
    }
  })
  writeFileSync(join(config, 'projects.json'), JSON.stringify(projects))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({ args: ['.'], env: { ...env, HOME: home, USERPROFILE: home,
      APPDATA: appData, LOCALAPPDATA: localData, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1' } })
    const page = await appWindow(app)
    await page.waitForURL(/e2e=1/)
    await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, route => route.fulfill({ json: [] }))
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      ipcMain.removeHandler('project:get-resume-id')
      ipcMain.handle('project:get-resume-id', () => null)
      const win = BrowserWindow.getAllWindows()[0]
      win.unmaximize()
      win.setContentSize(1600, 900)
    })
    await page.reload()

    const launcher = page.locator('.ambio-launcher')
    await expect(launcher).toBeVisible()
    const searchInput = page.locator('.ambio-launcher__search-box input')
    await expect(searchInput).toBeVisible()

    const bodyBeforeSearch = await page.locator('.ambio-launcher__body').boundingBox()
    await searchInput.fill('no-such-project-xyz')
    await expect(page.locator('.ambio-launcher__empty-search')).toBeVisible()
    const bodyAfterSearch = await page.locator('.ambio-launcher__body').boundingBox()
    expect(bodyAfterSearch!.x).toBeCloseTo(bodyBeforeSearch!.x, 0.5)
  } finally { await app?.close(); rmSync(home, { recursive: true, force: true }) }
})
