import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { windowAppearance } from '../../src/shared/windowAppearance'

import { appWindow } from './appWindow'
import { contrast } from './appearanceContrast'

/** A startup colour as getComputedStyle reports it. */
const rgb = (hex: string) => `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ')})`

test('desktop appearance persists, recolors native backing and updates open overlays', async ({}, info) => {
  const home = mkdtempSync(join(tmpdir(), 'ambio-appearance-'))
  const appData = join(home, 'AppData', 'Roaming')
  const localAppData = join(home, 'AppData', 'Local')
  const settings = join(home, '.ambio', 'settings.json')
  mkdirSync(join(home, '.ambio'))
  mkdirSync(appData, { recursive: true })
  mkdirSync(localAppData, { recursive: true })
  writeFileSync(settings, JSON.stringify({ theme: 'dark', resumeProjectId: 'fixture', customKey: 'preserved' }))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  // HOME does not move Electron's profile on macOS: give this run its own.
  const launch = () => electron.launch({
    args: [`--user-data-dir=${join(home, 'profile')}`, '.'],
    env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
      AMBIO_E2E: '1', AMBIO_E2E_HOME: '1' },
  })
  let app: ElectronApplication | undefined
  try {
    app = await launch()
    const page = await appWindow(app)
    // Playwright defaults its attached Electron pages to light media.
    await page.emulateMedia({ colorScheme: null })
    const nativeAppearance = (running: ElectronApplication) => running.evaluate(({ BrowserWindow, nativeTheme }) => ({
      source: nativeTheme.themeSource,
      background: '#' + BrowserWindow.getAllWindows()[0].getBackgroundColor().slice(-6).toLowerCase(),
    }))
    expect(await nativeAppearance(app)).toEqual({ source: 'dark', background: windowAppearance.dark.background })
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'light dark')
    await expect(page.locator('body > .ambio-boot')).toHaveCSS('background-color', rgb(windowAppearance.dark.background))
    await expect(page.locator('.ambio-workbench-titlebar')).toBeVisible()
    const empty = page.locator('.ambio-launcher__empty-projects')
    const [emptyInk, emptyStock] = await empty.evaluate(element => [
      getComputedStyle(element.querySelector('p')!).color,
      getComputedStyle(element).backgroundColor,
    ])
    expect(contrast(emptyInk, emptyStock)).toBeGreaterThanOrEqual(4.5)
    await page.screenshot({ path: info.outputPath('launcher-dark.png') })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await dialog.getByRole('button', { name: 'Appearance', exact: true }).click()
    const theme = dialog.getByRole('combobox', { name: 'Theme', exact: true })
    await expect(theme).toHaveAttribute('data-value', 'dark')
    const panel = dialog.locator('.ambio-settings__panel')
    const darkBackground = await panel.evaluate(element => getComputedStyle(element).backgroundColor)
    await theme.click()
    const list = page.getByRole('listbox', { name: 'Theme' })
        await page.screenshot({ path: info.outputPath('appearance-dark.png') })
    await list.getByRole('option', { name: 'Light', exact: true }).click()
    await expect(theme).toHaveAttribute('data-value', 'light')
    await expect(theme).toBeFocused()
    await expect(panel).not.toHaveCSS('background-color', darkBackground)
    expect(await nativeAppearance(app)).toEqual({ source: 'light', background: windowAppearance.light.background })
    const saved = JSON.parse(readFileSync(settings, 'utf8'))
    expect(saved).toMatchObject({ theme: 'light', customKey: 'preserved' })
    await theme.click()
    await list.getByRole('option', { name: 'System', exact: true }).click()
    await expect(theme).toHaveAttribute('data-value', 'system')
    expect((await nativeAppearance(app)).source).toBe('system')

    // Emulate desktop media changes without changing the computer's own setting.
    await page.emulateMedia({ colorScheme: 'light' })
    await expect(page.locator('body > .ambio-boot')).toHaveCSS('background-color', rgb(windowAppearance.light.background))
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('body > .ambio-boot')).toHaveCSS('background-color', rgb(windowAppearance.dark.background))
    await expect(theme).toHaveAttribute('data-value', 'system')
    await page.emulateMedia({ colorScheme: null })
    await theme.click()
    await list.getByRole('option', { name: 'Dark', exact: true }).click()
    await expect(theme).toHaveAttribute('data-value', 'dark')
    await app.close()
    app = await launch()
    const reopened = await appWindow(app)
    expect(await nativeAppearance(app)).toEqual({ source: 'dark', background: windowAppearance.dark.background })
    await reopened.emulateMedia({ colorScheme: null })
    await reopened.route(/\/assets\/index-[^/]+\.js$/, route => route.abort())
    await reopened.reload()
    await expect(reopened.locator('body > .ambio-boot')).toBeVisible()
    await expect(reopened.locator('body > .ambio-boot')).toHaveCSS('background-color', rgb(windowAppearance.dark.background))
  } finally {
    await app?.close()
    rmSync(home, { recursive: true, force: true })
  }
})
