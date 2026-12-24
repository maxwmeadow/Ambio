import { _electron as electron, expect, test } from '@playwright/test'
import { createHmac, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AddedProject, FolderPage } from '../../src/shared/remote/projects'
import { pairWithHost, RemoteClient } from '../../src/shared/remote/client/remoteClient'
import { parsePairingUrl } from '../../src/shared/remote/protocol'
import { appWindow } from './appWindow'

/**
 * A paired phone makes a project and opens a folder on the computer. Both are
 * registered and indexed, and the connected phone hears of them at once.
 * Loopback stands in for Tailscale.
 */
test('a phone adds projects on the computer', async () => {
  test.setTimeout(90_000)
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-projects-phone-')))
  const code = path.join(home, 'code'), root = path.join(code, 'first'), found = path.join(code, 'found')
  for (const dir of [root, found, path.join(home, '.ambio')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(found, 'main.ts'), 'export const answer = 42\n')
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'first', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_OPEN_PATHS: '1', AMBIO_E2E_REMOTE_LOOPBACK: '1' },
  })
  try {
    const page = await appWindow(app)
    await page.waitForURL(/e2e=1/)
    // The real daemon runs, in this test's own home.
    await page.evaluate(() => window.ambio.waitForArchdPorts())
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Devices', exact: true }).click()
    await settings.getByText('Other ways to connect').click()
    await settings.getByRole('button', { name: 'Use Tailscale only' }).click()
    await expect(settings).toContainText(/On, at 127\.0\.0\.1:\d+ on Tailscale\./)
    const { url } = await page.evaluate(() => window.ambio.remote.pair())
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const platform = {
      WebSocket: globalThis.WebSocket as never,
      devicePublicKey: publicKey.export({ format: 'jwk' }).x as string,
      sign: async (message: string) => sign(null, Buffer.from(message), privateKey).toString('base64url'),
      verify: async (key: string, message: string, signature: string) => verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
      hmacSha256: async (key: string, message: string) => createHmac('sha256', key).update(message).digest('base64url'),
      newId: () => randomUUID(),
    }
    const phone = new RemoteClient(platform, await pairWithHost(platform, parsePairingUrl(url)!, 'Test iPhone'))
    try {
      phone.connect()
      await expect.poll(() => phone.connection.kind).toBe('online')
      const names = () => phone.connection.kind === 'online' ? phone.connection.grants.projects.map(project => project.name).sort() : []

      const start = await phone.request<FolderPage>('folders.list', {})
      expect(start.path).toBe(code)
      expect(start.folders.map(folder => [folder.name, !!folder.project])).toEqual([['first', true], ['found', false]])

      const opened = await phone.request<AddedProject>('project.open', { path: found })
      expect(opened.name).toBe('found')
      await expect.poll(names).toEqual(['first', 'found'])
      // Opening it again is the same project.
      expect((await phone.request<AddedProject>('project.open', { path: found })).id).toBe(opened.id)

      const created = await phone.request<AddedProject>('project.create', { parent: code, name: 'Recipe planner' })
      expect(fs.statSync(path.join(code, created.name)).isDirectory()).toBe(true)
      await expect.poll(names).toHaveLength(3)
      await expect(phone.request('project.create', { parent: code, name: 'Recipe planner' })).rejects.toThrow(/already a project/)
      await expect(phone.request('project.open', { path: home })).rejects.toThrow(/inside this one/)

      // Its files are there to browse without the desktop opening it.
      await expect.poll(async () => JSON.stringify(await phone.request('explorer.list', { workspaceId: opened.id, view: 'files' }).catch(String)), { timeout: 20_000 }).toContain('main.ts')

      // Back at the computer, the launcher lists them.
      await settings.getByRole('button', { name: /close/i }).first().click()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      await expect(page.getByRole('button', { name: /Recipe-planner/ }).first()).toBeVisible()
      await page.screenshot({ path: test.info().outputPath('launcher.png') })
    } finally { phone.close() }
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
