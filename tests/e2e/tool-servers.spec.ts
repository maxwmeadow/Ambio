import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

test('an MCP server pasted in Settings starts, shows its tools and reaches agents Ambio is installed in', async () => {
  test.setTimeout(90_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-tools-ui-'))
  const appData = path.join(home, 'AppData', 'Roaming')
  const localAppData = path.join(home, 'AppData', 'Local')
  for (const dir of [appData, localAppData, path.join(home, '.claude'), path.join(home, '.ambio')]) fs.mkdirSync(dir, { recursive: true })
  // Ambio is already installed in Claude Code.
  const claudeConfig = path.join(home, '.claude.json')
  fs.writeFileSync(claudeConfig, JSON.stringify({ mcpServers: { ambio: { command: 'node', args: ['ambio-mcp.ts', '--ambio-host=claude-code'] } } }))
  const echo = path.join(__dirname, 'fixtures', 'echo-mcp-server.mjs')
  const game = path.join(home, 'game')
  const site = path.join(home, 'site')
  for (const dir of [game, site, path.join(home, 'tools')]) fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([
    { id: 'game', name: 'Game', rootPath: game, ignoredPaths: [], createdAt: 1 },
    { id: 'site', name: 'Site', rootPath: site, ignoredPaths: [], createdAt: 2 },
    { id: 'tools', name: 'Tools', rootPath: path.join(home, 'tools'), ignoredPaths: [], createdAt: 3 },
  ]))
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  let app: ElectronApplication | undefined
  try {
    app = await electron.launch({
      args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
      env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_TOOLS: '1' },
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await dialog.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'MCP servers', exact: true }).click()

    const input = dialog.getByRole('textbox', { name: 'Add a server' })
    const add = dialog.getByRole('button', { name: 'Add', exact: true })
    await expect(add).toBeDisabled()
    await page.screenshot({ path: 'test-results/mcp-servers-empty.png' })

    // A README snippet with its token still to fill in is held back.
    await input.fill(JSON.stringify({ mcpServers: { echo: { command: process.execPath, args: [echo], env: { ECHO_TOKEN: '<YOUR_TOKEN>' } } } }, null, 2))
    await expect(dialog.getByRole('alert')).toContainText('echo env.ECHO_TOKEN')
    await expect(add).toBeDisabled()

    await input.fill(JSON.stringify({ mcpServers: { echo: { command: process.execPath, args: [echo], env: { ECHO_TOKEN: 'abc' } } } }, null, 2))
    await dialog.getByRole('textbox', { name: 'What the server is for' }).fill('Says things back.')
    await add.click()

    const server = dialog.getByRole('list', { name: 'MCP servers' }).getByRole('listitem').filter({ hasText: 'echo' })
    await expect(server).toContainText('2 tools')
    await expect(server).toContainText('All projects')
    await expect(server).toContainText('Says things back.')
    await expect(dialog.getByText(/Available in Claude/)).toBeVisible()
    await expect(input).toHaveValue('')

    const claude = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'))
    expect(claude.mcpServers['ambio-tools'].args.at(-1)).toBe('--ambio-host=claude-code')
    const saved = JSON.parse(fs.readFileSync(path.join(home, '.ambio', 'tools.json'), 'utf8'))
    expect(saved.mcpServers.echo).toMatchObject({ command: process.execPath, args: [echo], description: 'Says things back.' })

    await server.getByText('Tools', { exact: true }).click()
    await expect(server.getByText('say', { exact: true })).toBeVisible()
    await page.screenshot({ path: 'test-results/mcp-servers.png' })

    // A server for chosen projects only: one row, saved under each project.
    await input.fill(JSON.stringify({ mcpServers: { local: { command: process.execPath, args: [echo] } } }))
    await dialog.getByRole('radio', { name: 'Chosen projects' }).click()
    const projects = dialog.getByRole('group', { name: 'Projects' })
    await expect(projects.getByRole('checkbox')).toHaveCount(3)
    await expect(add).toBeDisabled()
    await projects.getByRole('checkbox', { name: 'Game' }).check()
    await projects.getByRole('checkbox', { name: 'Site' }).check()
    await page.screenshot({ path: 'test-results/mcp-servers-projects.png' })
    await add.click()
    const local = dialog.getByRole('list', { name: 'MCP servers' }).getByRole('listitem').filter({ hasText: 'local' })
    await expect(local).toContainText('Game, Site')
    await expect(local).toContainText('2 tools')
    const both = JSON.parse(fs.readFileSync(path.join(home, '.ambio', 'tools.json'), 'utf8')).projects
    expect(Object.keys(both).sort()).toEqual([game, site].sort())
    await local.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(projects.getByRole('checkbox', { name: 'Game' })).toBeChecked()
    await projects.getByRole('checkbox', { name: 'Site' }).uncheck()
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(local.locator('.ambio-tool-servers__scope')).toHaveText('Game')
    await local.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(local).toHaveCount(0)

    // Turned off, then removed.
    await server.getByRole('switch', { name: 'Offer echo to agents' }).uncheck()
    await expect(server).toContainText('Off')
    await server.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(dialog.getByRole('list', { name: 'MCP servers' })).toHaveCount(0)
  } finally {
    await app?.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
