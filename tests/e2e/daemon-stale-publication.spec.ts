import { _electron as electron, expect, test } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appWindow } from './appWindow'

/**
 * A daemon another app process started holds the data folder, but daemon.json
 * names one that is gone (a write that did not land, or a daemon that was
 * killed). The app's own archd steps aside; the app must find the running one
 * rather than give up, and archd must publish itself again. (A headless daemon
 * an agent started is asked to stop instead; see docs/DECISIONS.md.)
 */
test('the app attaches to a running daemon whose daemon.json went stale', async () => {
  test.setTimeout(90_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-stale-daemon-'))
  const data = path.join(home, '.ambio', 'data')
  fs.mkdirSync(data, { recursive: true })
  const info = path.join(data, 'daemon.json')
  const archd = path.resolve(__dirname, '..', '..', 'archd-go', process.platform === 'win32' ? 'archd.exe' : 'archd')
  const daemon = spawn(archd, ['-data', data, '-auto-ports'], { stdio: 'ignore', windowsHide: true })
  const read = () => { try { return JSON.parse(fs.readFileSync(info, 'utf8')) as { pid: number; apiPort: number } } catch { return null } }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    await expect.poll(() => read()?.pid, { timeout: 20_000 }).toBe(daemon.pid)
    const published = read()!
    // A daemon that has exited, on ports nobody serves.
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    fs.writeFileSync(info, JSON.stringify({ pid: gone, version: 'old', apiPort: 1, wsPort: 1, runtimePort: 1, headless: true, startedAt: 1 }))

    const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
    const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
    for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
    // AMBIO_E2E_OPEN_PATHS makes the e2e app start (or attach to) archd as it does for people.
    app = await electron.launch({
      args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
      env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, AMBIO_E2E: '1', AMBIO_E2E_OPEN_PATHS: '1' },
    })
    let output = ''
    app.process().stdout?.on('data', chunk => { output += String(chunk) })
    const page = await appWindow(app)
    const ports = await page.evaluate(() => window.ambio.waitForArchdPorts())
    expect(ports?.api).toBe(published.apiPort)
    // Attached either before starting its own archd (the daemon republished
    // daemon.json first) or after its own stepped aside.
    expect(output).toMatch(new RegExp(`attaching to running archd pid ${daemon.pid}\\b|archd pid ${daemon.pid} already owns the data folder; attaching`))
    // The daemon puts its own description back.
    await expect.poll(() => read()?.pid, { timeout: 10_000 }).toBe(daemon.pid)
  } finally {
    await app?.close()
    daemon.kill()
    await new Promise(resolve => setTimeout(resolve, 300))
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
