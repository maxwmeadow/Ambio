import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { windowAppearance } from '../../src/shared/windowAppearance'

function contrast(fg: string, bg: string): number {
  const luminance = (color: string) => {
    const [r, g, b] = (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(value => {
      const channel = Number(value) / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [lighter, darker] = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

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
  const launch = () => electron.launch({
    args: ['.'],
    env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData,
      AMBIO_E2E: '1', AMBIO_E2E_HOME: '1' },
  })
  let app: ElectronApplication | undefined
  try {
    app = await launch()
    const page = await app.firstWindow()
    // Playwright defaults its attached Electron pages to light media.
    await page.emulateMedia({ colorScheme: null })
    const nativeAppearance = (running: ElectronApplication) => running.evaluate(({ BrowserWindow, nativeTheme }) => ({
      source: nativeTheme.themeSource,
      background: '#' + BrowserWindow.getAllWindows()[0].getBackgroundColor().slice(-6).toLowerCase(),
    }))
    expect(await nativeAppearance(app)).toEqual({ source: 'dark', background: windowAppearance.dark.background })
    await expect(page.locator('html')).toHaveCSS('color-scheme', 'light dark')
    await expect(page.locator('body > .ambio-boot')).toHaveCSS('background-color', 'rgb(21, 21, 23)')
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
    await expect(list).toHaveCSS('background-color', 'rgb(34, 34, 37)')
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
    await expect(page.locator('body > .ambio-boot')).toHaveCSS('background-color', 'rgb(241, 239, 231)')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('body > .ambio-boot')).toHaveCSS('background-color', 'rgb(21, 21, 23)')
    await expect(theme).toHaveAttribute('data-value', 'system')
    await page.emulateMedia({ colorScheme: null })
    await theme.click()
    await list.getByRole('option', { name: 'Dark', exact: true }).click()
    await expect(theme).toHaveAttribute('data-value', 'dark')
    await app.close()
    app = await launch()
    const reopened = await app.firstWindow()
    expect(await nativeAppearance(app)).toEqual({ source: 'dark', background: windowAppearance.dark.background })
    await reopened.emulateMedia({ colorScheme: null })
    await reopened.route(/\/assets\/index-[^/]+\.js$/, route => route.abort())
    await reopened.reload()
    await expect(reopened.locator('body > .ambio-boot')).toBeVisible()
    await expect(reopened.locator('body > .ambio-boot')).toHaveCSS('background-color', 'rgb(21, 21, 23)')
  } finally {
    await app?.close()
    rmSync(home, { recursive: true, force: true })
  }
})
