import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { appWindow } from './appWindow'

test('an agent started in a terminal maps the project, and setup offers its map for review', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'ambio outside mapping '))
  const profile = join(fixture, 'profile'), project = join(fixture, 'shop')
  const appData = join(profile, 'AppData', 'Roaming'), localData = join(profile, 'AppData', 'Local')
  for (const dir of [appData, localData, join(project, 'api'), join(project, 'storage')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(project, 'api', 'routes.ts'), "import { load } from '../storage/store'\nexport const route = () => load()\n")
  writeFileSync(join(project, 'storage', 'store.ts'), 'export const load = () => 42\n')
  // The real daemon and MCP server, with this folder as their home.
  const { ELECTRON_RUN_AS_NODE: _node, AMBIO_API_URL: _url, AMBIO_API_TOKEN: _token, ...inherited } = process.env
  const env = { ...inherited, HOME: profile, USERPROFILE: profile, APPDATA: appData, LOCALAPPDATA: localData }
  let app: ElectronApplication | undefined
  const agent = new Client({ name: 'claude-code', version: '1.0.0' })
  try {
    const launch = (target: string) => electron.launch({ args: ['.', target], env: { ...env, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1', AMBIO_E2E_OPEN_PATHS: '1' } })
    // Opening the folder registers the project; opening a file in it then lands in its workspace.
    app = await launch(project)
    await expect((await appWindow(app)).getByRole('heading', { name: 'Set up your project' })).toBeVisible()
    await app.close()
    app = await launch(join(project, 'api', 'routes.ts'))
    const page = await appWindow(app)
    await page.getByRole('group', { name: 'Workspace view' }).getByRole('button', { name: 'Map' }).click()
    await page.getByRole('button', { name: 'Map Project', exact: true }).click()
    await page.getByRole('button', { name: /Index this project/ }).click()
    await expect(page.getByRole('heading', { name: 'Set up an agent' })).toBeVisible()

    // What a CLI does in the project folder once Ambio is added to it.
    await agent.connect(new StdioClientTransport({ command: process.execPath, args: [resolve('mcp', 'ambio-mcp.ts'), '--ambio-host=claude-code'], cwd: project, env: env as Record<string, string> }))
    const call = async (args: Record<string, unknown>) => {
      const result = await agent.callTool({ name: 'edit_systems', arguments: args })
      const [{ text }] = result.content as Array<{ text: string }>
      expect(result.isError ?? false, text).toBe(false)
      return JSON.parse(text)
    }
    const { sessionId } = await call({ op: 'begin_session', rationale: 'Routes and storage change separately.' })
    await call({ op: 'add_chunk', sessionId, chunkId: 'storage', systems: [{ systemKey: 'storage', name: 'Storage', files: ['storage/store.ts'] }] })
    await page.screenshot({ path: 'test-results/outside-mapping-drafting.png' })
    await expect(page.getByRole('heading', { name: 'Set up an agent' })).toBeVisible()
    await call({ op: 'add_chunk', sessionId, chunkId: 'api', systems: [{ systemKey: 'api', name: 'API', files: ['api/routes.ts'] }] })
    await call({ op: 'commit_session', sessionId })

    await expect(page.getByRole('heading', { name: 'Your architecture is ready' })).toBeVisible({ timeout: 15_000 })
    await page.screenshot({ path: 'test-results/outside-mapping-ready.png' })
    await page.getByRole('button', { name: 'Review architecture' }).click()
    await expect(page.locator('.ambio-review__panel')).toContainText('Storage')
    await expect(page.locator('.ambio-review__panel')).toContainText('Routes and storage change separately.')
  } finally {
    await agent.close()
    await app?.close()
    rmSync(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
