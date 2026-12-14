import { _electron as electron, expect, test } from '@playwright/test'
import { createHmac, generateKeyPairSync, randomUUID, sign, verify, createPublicKey } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pairWithHost, RemoteClient } from '../../src/shared/remote/client/remoteClient'
import { parsePairingUrl } from '../../src/shared/remote/protocol'
import { appWindow } from './appWindow'

/**
 * Settings, Devices: remote access turns on, shows a one-time pairing code
 * for the projects and limit chosen, a phone pairs with it and is listed with
 * what it may do, and Remove ends its access. Loopback stands in for
 * Tailscale (AMBIO_E2E_REMOTE_LOOPBACK).
 */
test('Devices manages phone access and closing Ambio disconnects a paired phone', async () => {
  test.setTimeout(120_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-devices-'))
  const root = path.join(home, 'project')
  fs.mkdirSync(root); fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([
    { id: 'demo', name: 'Phone fixture', rootPath: root, ignoredPaths: [], createdAt: 1 },
    { id: 'other', name: 'Not shared', rootPath: root, ignoredPaths: [], createdAt: 2 },
  ]))
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, AMBIO_E2E: '1', AMBIO_E2E_REMOTE_LOOPBACK: '1' },
  })
  const desktop = app.process()
  try {
    const page = await appWindow(app)
    await page.waitForURL(/e2e=1/)
    await page.setViewportSize({ width: 1300, height: 960 })
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Devices', exact: true }).click()

    // Until a phone is paired, a setup: Ambio's relay first, Tailscale under Other ways to connect.
    await expect(settings.getByRole('region', { name: 'Set up remote access' })).toContainText('Sign in to Ambio')
    await page.screenshot({ path: test.info().outputPath('setup.png') })
    await settings.getByText('Other ways to connect').click()
    await settings.getByRole('button', { name: 'Use Tailscale only' }).click()
    await expect(settings).toContainText(/On, at 127\.0\.0\.1:\d+ on Tailscale\./)

    // Choose the projects and the limit, then show the code.
    const projectsChoice = settings.getByRole('group', { name: 'Projects it can use' })
    await expect(projectsChoice.getByRole('checkbox', { name: 'Phone fixture' })).toBeChecked()
    await expect(projectsChoice.getByRole('checkbox', { name: 'Not shared' })).not.toBeChecked()
    await settings.getByRole('combobox', { name: 'Most its agents may do' }).click()
    await page.getByRole('listbox', { name: 'Most its agents may do' }).getByRole('option', { name: 'Read only' }).click()
    await settings.getByRole('button', { name: 'Show pairing code' }).click()
    await expect(settings.getByRole('img', { name: /Pairing code/ })).toBeVisible()
    await expect(settings).toContainText(/Expires in 4:5\d|Expires in 5:00/)
    await page.screenshot({ path: test.info().outputPath('pairing-code.png') })

    // A phone pairs. The QR code is an image, so the test asks for the same kind of offer.
    const { url } = await page.evaluate(() => window.ambio.remote.pair(['demo'], 'read-only'))
    const link = parsePairingUrl(url)!
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    const platform = {
      WebSocket: globalThis.WebSocket as never,
      devicePublicKey: publicKey.export({ format: 'jwk' }).x as string,
      sign: async (message: string) => sign(null, Buffer.from(message), privateKey).toString('base64url'),
      verify: async (key: string, message: string, signature: string) => verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
      hmacSha256: async (key: string, message: string) => createHmac('sha256', key).update(message).digest('base64url'),
      newId: () => randomUUID(),
    }
    const paired = await pairWithHost(platform, link, 'Test iPhone')
    expect(paired.grants.projects).toEqual([{ id: 'demo', name: 'Phone fixture' }])
    expect(paired.grants.ceiling).toBe('read-only')
    // The same code works once.
    await expect(pairWithHost(platform, link, 'Again')).rejects.toThrow()

    // Once a phone is paired, the page shows how phones reach this computer, the devices, keeping it awake.
    await expect(settings).toContainText('Your phones can reach this computer on Tailscale')
    const device = settings.getByLabel('Device Test iPhone')
    await expect(device).toContainText('Phone fixture')
    await expect(device).toContainText('Up to read only.')
    await expect(device).toContainText('Can answer permission requests.')

    const remote = settings.getByRole('switch', { name: 'Remote access' })
    const supportsKeepAwake = process.platform === 'win32' || process.platform === 'darwin'
    const keepAwake = settings.getByRole('switch', { name: 'Keep this computer awake' })
    const simulatePower = (onBattery: boolean) => app.evaluate(({ powerMonitor }, battery) => {
      powerMonitor.isOnBatteryPower = () => battery
      powerMonitor.emit(battery ? 'on-battery' : 'on-ac')
    }, onBattery)
    const activeBlockers = () => app.evaluate(({ powerSaveBlocker }) => {
      const blocker = powerSaveBlocker as typeof powerSaveBlocker & { remoteTestIds: number[] }
      return blocker.remoteTestIds.filter(id => blocker.isStarted(id)).length
    })
    await expect(remote).toBeChecked()
    if (supportsKeepAwake) {
      await app.evaluate(({ powerSaveBlocker }) => {
        const blocker = powerSaveBlocker as typeof powerSaveBlocker & { remoteTestIds: number[] }
        const start = blocker.start.bind(blocker)
        blocker.remoteTestIds = []
        blocker.start = type => {
          const id = start(type)
          if (type === 'prevent-app-suspension') blocker.remoteTestIds.push(id)
          return id
        }
      })
      await simulatePower(false)
      await expect(keepAwake).not.toBeChecked()
      expect(await activeBlockers()).toBe(0)
      await keepAwake.click()
      await expect(keepAwake).toBeChecked()
      expect(await activeBlockers()).toBe(1)
      await simulatePower(true)
      expect(await activeBlockers()).toBe(0)
      await simulatePower(false)
      expect(await activeBlockers()).toBe(1)
    }

    await remote.click()
    await expect(remote).not.toBeChecked()
    await expect(settings).toContainText('Remote access is off')
    if (supportsKeepAwake) {
      await expect(keepAwake).toBeDisabled()
      await expect(keepAwake).toBeChecked()
      expect(await activeBlockers()).toBe(0)
    }
    await expect(settings.getByRole('button', { name: 'Pair another phone' })).toBeDisabled()
    await remote.click()
    await expect(remote).toBeChecked()

    await device.getByRole('button', { name: 'Remove' }).click()
    await expect(device).toHaveCount(0)

    const reconnect = await page.evaluate(() => window.ambio.remote.pair(['demo'], 'read-only'))
    const phone = new RemoteClient(platform, await pairWithHost(platform, parsePairingUrl(reconnect.url)!, 'Test iPhone'))
    try {
      phone.connect()
      await expect.poll(() => phone.connection.kind).toBe('online')
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]
        setImmediate(() => window.close())
      })
      await expect.poll(() => desktop.exitCode).toBe(0)
      await expect.poll(() => phone.connection.kind).not.toBe('online')
    } finally {
      phone.close()
    }
  } finally {
    if (desktop.exitCode === null && desktop.signalCode === null) await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
