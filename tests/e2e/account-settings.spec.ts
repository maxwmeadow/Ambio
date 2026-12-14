import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appWindow } from './appWindow'

/**
 * Settings, Account: signed out, it offers signing in or creating an account
 * and says Ambio works without one; Devices points to it.
 */
test('Account offers signing in or creating an account', async () => {
  test.setTimeout(90_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-account-'))
  fs.mkdirSync(path.join(home, '.ambio'))
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, AMBIO_E2E: '1', AMBIO_E2E_REMOTE_LOOPBACK: '1' },
  })
  try {
    const page = await appWindow(app)
    await page.waitForURL(/e2e=1/)
    await page.setViewportSize({ width: 1300, height: 960 })
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Account', exact: true }).click()
    const signIn = settings.getByRole('region', { name: 'Sign in' })
    await expect(signIn.getByRole('heading', { name: 'Sign in or create an account' })).toBeVisible()
    await expect(signIn).toContainText('Ambio works on this computer without an account.')
    await expect(signIn.getByRole('button', { name: 'Sign in or create an account' })).toBeVisible()
    await expect(settings.getByRole('link', { name: 'Privacy policy' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('account.png') })
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
