import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APP_CLIENTS, CLI_CLIENTS, INSTALL_GUIDE, agentName } from '../../src/shared/agentDelivery'
import { hasConnectorLogo } from '../../src/renderer/components/connectorMarks'
import { appWindow } from './appWindow'

test('setup keeps every client visible and locates, persists, rechecks and clears a CLI independently of its extension', async () => {
  test.setTimeout(90000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-discovery-ui-'))
  const root = path.join(home, 'project')
  const roaming = path.join(home, 'AppData', 'Roaming')
  const local = path.join(home, 'AppData', 'Local')
  for (const dir of [root, roaming, local, path.join(home, '.ambio')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Discovery fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const extension = path.join(home, '.vscode', 'extensions', 'openai.chatgpt-1.2.3')
  fs.mkdirSync(extension, { recursive: true })
  fs.writeFileSync(path.join(extension, 'package.json'), '{}')
  const script = path.join(home, 'custom codex.js')
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'codex-app-server.cjs'), script)
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const launch = () => electron.launch({ args: ['.'], env: {
    ...env, HOME: home, USERPROFILE: home, APPDATA: roaming, LOCALAPPDATA: local,
    PATH: process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32') : root,
    AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_E2E_ROOT: root,
    AMBIO_API_TOKEN: 'ambio-isolated-discovery-test-token-12345',
  } })
  let app: ElectronApplication | undefined
  try {
    app = await launch()
    let page = await appWindow(app)
    const openSetup = async () => {
      const url = new URL(page.url()); url.searchParams.set('connect', '1')
      await page.goto(url.toString())
      await page.setViewportSize({ width: 1440, height: 1000 })
      await expect(page.getByRole('heading', { name: 'Set up an agent' })).toBeVisible()
      await expect(checkAgain()).toBeEnabled()
    }
    // Above the agents; a card can offer it too.
    const checkAgain = () => page.locator('.ambio-agent-connections__bar').getByRole('button', { name: 'Check again', exact: true })
    const agents = () => page.getByRole('group', { name: 'Agents', exact: true })
    const pill = (name: string) => agents().getByRole('button', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })
    const card = (name: string) => page.getByRole('region', { name, exact: true })
    await openSetup()
    // Every client Ambio runs is listed, absent ones included, with its bundled mark.
    for (const client of CLI_CLIENTS) await expect(pill(agentName(client.id))).toHaveCount(1)
    await expect(agents().getByRole('button')).toHaveCount(CLI_CLIENTS.length + 1)
    await expect(agents().locator('img')).toHaveCount(CLI_CLIENTS.filter(client => hasConnectorLogo(client.id)).length + 1)
    await expect.poll(() => agents().locator('img').evaluateAll(images => images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true)
    for (const width of [1000, 600, 390]) {
      await page.setViewportSize({ width, height: 1000 })
      expect(await agents().evaluate(group => group.scrollWidth - group.clientWidth)).toBeLessThanOrEqual(1)
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.screenshot({ path: 'test-results/connector-pills.png' })

    // Ambio chat leads to connecting a model, and coming back returns here.
    await pill('Ambio chat').click()
    for (const [name, kind] of [['Sign in with ChatGPT', 'chatgpt'], ['Use an API key', 'openai']]) {
      await card('Ambio chat').getByRole('button', { name, exact: true }).click()
      const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
      await expect(settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Connections', exact: true })).toHaveAttribute('aria-current', 'page')
      if (kind === 'chatgpt') await expect(settings.getByRole('button', { name: 'Continue with ChatGPT', exact: true })).toBeInViewport()
      else await expect(settings.getByRole('combobox', { name: 'Model provider', exact: true })).toHaveAttribute('data-value', kind)
      await settings.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(card('Ambio chat').getByRole('button', { name, exact: true })).toBeFocused()
    }

    await expect(pill('GitHub Copilot')).toContainText('Not installed')
    const codex = () => pill('Codex')
    await expect(codex()).toContainText('Not installed')
    await codex().click()
    await expect(card('Codex').getByRole('link', { name: 'Open install guide' })).toHaveAttribute('href', INSTALL_GUIDE.codex)
    await expect(card('Codex').getByRole('button', { name: 'Map with Codex' })).toHaveCount(0)
    await page.screenshot({ path: 'test-results/agent-discovery-missing.png' })

    // The extension can be connected while its separate standalone CLI is absent.
    const kind = (name: string) => page.getByRole('button', { name, exact: true })
    await kind('Use it in another app').click()
    await expect(agents().getByRole('button')).toHaveCount(APP_CLIENTS.length)
    await expect(pill('Codex IDE extension')).toContainText('Ambio not added')
    await pill('Codex IDE extension').click()
    await card('Codex IDE extension').getByRole('button', { name: 'Add Ambio', exact: true }).click()
    await expect(pill('Codex IDE extension')).toContainText('Ambio added')
    expect(fs.readFileSync(path.join(home, '.codex', 'config.toml'), 'utf8')).toContain('--ambio-host=codex')
    // Then it says what to send there, ready to copy.
    await card('Codex IDE extension').getByRole('button', { name: 'Copy the request' }).click()
    await expect.poll(() => app!.evaluate(({ clipboard }) => clipboard.readText())).toContain('ambio-map')
    await page.screenshot({ path: 'test-results/agent-discovery-app.png' })
    await kind('Use it in Ambio').click()
    await expect(codex()).toContainText('Not installed')

    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, script)
    await card('Codex').getByRole('button', { name: 'It’s installed somewhere else' }).click()
    await expect(codex()).not.toContainText('Not installed')
    const target = await page.evaluate(() => window.ambio.listDeliveryHosts().then(hosts => hosts.find(host => host.id === 'codex')))
    expect(target?.executableOverride).toBe(script)
    // Start the default App Server route through the remembered executable.
    await app.evaluate(() => {
      const order = { id: 'discovery-order', workspaceId: 'demo', deliveryMode: 'addressed', status: 'queued', note: 'Explain the discovery fixture.' }
      // Ambio holds the turn for the agent it runs (DECISIONS 2026-11-16).
      ;(globalThis as any).fetch = async (input: string) => {
        const url = new URL(String(input))
        return new Response(JSON.stringify(url.pathname === '/api/canvas/claim' ? { messages: [{ ...order, leaseToken: 'held' }] } : url.pathname === '/api/canvas/context' ? { text: '', nextOffset: -1 } : order))
      }
    })
    await page.evaluate(() => window.ambio.deliverWorkOrder({ workspaceId: 'demo', messageId: 'discovery-order', hostId: 'codex' }))
    const capture = path.join(root, 'captured-codex.json')
    await expect.poll(() => fs.existsSync(capture)).toBe(true)
    const delivered = JSON.parse(fs.readFileSync(capture, 'utf8'))
    expect(delivered.args).toContain('app-server')
    expect(delivered.workspace).toBe('demo')
    expect(delivered.prompt).toContain('Explain the discovery fixture.')
    await page.screenshot({ path: 'test-results/agent-discovery-located.png' })

    await app.close()
    app = await launch(); page = await appWindow(app)
    await openSetup()
    await codex().click()
    await expect(codex()).not.toContainText('Not installed')
    fs.rmSync(script)
    await checkAgain().click()
    await expect(codex()).toContainText('Can’t be used')
    await expect(codex()).toHaveAttribute('data-tone', 'broken')
    await expect(card('Codex').getByRole('alert')).toContainText('missing, inaccessible')
    await expect(card('Codex').getByRole('button', { name: 'Map with Codex' })).toHaveCount(0)
    await card('Codex').getByRole('button', { name: 'Find it automatically', exact: true }).click()
    await expect(codex()).toContainText('Not installed')

    // Checking again finds a CLI installed since, without leaving this screen.
    const pkg = path.join(home, '.local', 'bin', 'node_modules', '@openai', 'codex', 'bin')
    fs.mkdirSync(pkg, { recursive: true }); fs.writeFileSync(path.join(pkg, 'codex.js'), 'console.log("codex-cli 1.2.3")')
    await checkAgain().click()
    await expect(codex()).not.toContainText('Not installed')

    // A failed scan keeps what was known and says so.
    await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('agent:delivery-hosts'); ipcMain.handle('agent:delivery-hosts', () => { throw new Error('fixture scan failure') }) })
    await checkAgain().click()
    await expect(page.getByRole('alert').filter({ hasText: 'Could not check the installed CLIs' })).toBeVisible()
    await expect(codex()).not.toContainText('Not installed')
    await page.screenshot({ path: 'test-results/agent-discovery-error.png' })

    // An older, delayed scan cannot overwrite a newer one.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('agent:delivery-hosts')
      let resolveOld: (value: unknown) => void
      let calls = 0
      ;(globalThis as any).resolveOldDiscovery = () => resolveOld([])
      ipcMain.handle('agent:delivery-hosts', () => ++calls === 1 ? new Promise(resolve => { resolveOld = resolve }) : [{ id: 'grok', label: 'Grok Build CLI', route: 'run', available: true, detail: 'fixture' }])
    })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.evaluate(() => window.dispatchEvent(new Event('ambio:chat-providers-changed')))
    await expect(pill('Grok Build')).toContainText('Not tested')
    await app.evaluate(() => (globalThis as any).resolveOldDiscovery())
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await expect(pill('Grok Build')).toContainText('Not tested')
  } finally {
    if (app) await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
