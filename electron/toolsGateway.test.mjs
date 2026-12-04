import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ToolsGateway } from './toolsGateway.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const echoServer = path.resolve(here, '..', 'tests', 'e2e', 'fixtures', 'echo-mcp-server.mjs')
const bridge = path.resolve(here, '..', 'mcp', 'ambio-tools.ts')

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-tools-'))
}

async function bridgeClient(configDir, cwd) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', '--disable-warning=ExperimentalWarning', bridge],
    env: { ...process.env, AMBIO_TOOLS_ENDPOINT: path.join(configDir, 'tools-gateway.json'), AMBIO_TOOLS_CWD: cwd },
    stderr: 'pipe',
  })
  const client = new Client({ name: 'test-agent', version: '1.0.0' })
  await client.connect(transport)
  return client
}

test('one gateway serves a project’s and the global servers to an agent through the bridge', async t => {
  const configDir = tempDir()
  const project = tempDir()
  const gateway = new ToolsGateway({ configDir, env: () => ({ ...process.env, ECHO_TOKEN: 'from-env' }) })
  await gateway.start()
  t.after(() => gateway.stop())

  const global = await gateway.save({ kind: 'global' }, 'echo', { command: process.execPath, args: [echoServer], description: 'Says things back.' })
  assert.equal(global.state, 'ready', global.error)
  assert.deepEqual(global.tools.map(tool => tool.name), ['say', 'where'])
  await gateway.save({ kind: 'project', root: project }, 'local', { command: process.execPath, args: [echoServer], env: { ECHO_TOKEN: '${ECHO_TOKEN}-expanded' } })

  const saved = JSON.parse(fs.readFileSync(path.join(configDir, 'tools.json'), 'utf8'))
  assert.deepEqual(Object.keys(saved.mcpServers), ['echo'])
  assert.deepEqual(Object.keys(saved.projects[project].mcpServers), ['local'])

  const client = await bridgeClient(configDir, path.join(project, 'src'))
  t.after(() => client.close())
  assert.match(client.getInstructions() ?? '', /not Ambio’s own tools/)
  assert.match(client.getInstructions() ?? '', /- echo: Says things back\.\n {2}Echo repeats/)

  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['echo__say', 'echo__where', 'local__say', 'local__where'])
  assert.equal(tools.find(tool => tool.name === 'echo__say').description, '[echo] Repeats the text.')

  const said = await client.callTool({ name: 'echo__say', arguments: { text: 'hi' } })
  assert.deepEqual(said.content, [{ type: 'text', text: 'echo: hi' }])
  const where = JSON.parse((await client.callTool({ name: 'local__where', arguments: {} })).content[0].text)
  // macOS temp folders are reached through /var -> /private/var.
  assert.equal(fs.realpathSync(where.cwd), fs.realpathSync(project), 'a project server runs in its project')
  assert.equal(where.token, 'from-env-expanded')

  // Outside the project only the global server applies.
  assert.deepEqual((await gateway.toolsFor(os.tmpdir())).tools.map(tool => tool.name), ['echo__say', 'echo__where'])

  // Removing a server reaches a connected agent as a changed list.
  const changed = new Promise(resolve => client.fallbackNotificationHandler = async note => { if (note.method === 'notifications/tools/list_changed') resolve() })
  gateway.remove({ kind: 'project', root: project }, 'local')
  await changed
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['echo__say', 'echo__where'])

  const missing = await client.callTool({ name: 'local__say', arguments: { text: 'x' } })
  assert.equal(missing.isError, true)
})

test('a server that will not start reports why, and a turned-off one is not offered', async t => {
  const configDir = tempDir()
  const gateway = new ToolsGateway({ configDir })
  await gateway.start()
  t.after(() => gateway.stop())
  const broken = await gateway.save({ kind: 'global' }, 'broken', { command: 'ambio-no-such-command-xyz' })
  assert.equal(broken.state, 'failed')
  assert.ok(broken.error)
  const off = await gateway.save({ kind: 'global' }, 'off', { command: process.execPath, args: [echoServer], disabled: true })
  assert.equal(off.state, 'off')
  assert.deepEqual((await gateway.toolsFor(undefined)).tools, [])
})

test('the endpoint refuses requests without the token or from a browser', async t => {
  const configDir = tempDir()
  const gateway = new ToolsGateway({ configDir })
  const { url, token } = await gateway.start()
  t.after(() => gateway.stop())
  assert.equal((await fetch(`${url}/tools`, { method: 'POST', body: '{}' })).status, 403)
  assert.equal((await fetch(`${url}/tools`, { method: 'POST', body: '{}', headers: { Authorization: `Bearer ${token}`, Origin: 'https://example.com' } })).status, 403)
  assert.equal((await fetch(`${url}/tools`, { method: 'POST', body: '{}', headers: { Authorization: `Bearer ${token}` } })).status, 200)
})

test('without Ambio running the bridge offers no tools and says why', async t => {
  const configDir = tempDir()
  const client = await bridgeClient(configDir, os.tmpdir())
  t.after(() => client.close())
  assert.match(client.getInstructions() ?? '', /Ambio is not running/)
  assert.deepEqual((await client.listTools()).tools, [])
  const result = await client.callTool({ name: 'echo__say', arguments: {} })
  assert.equal(result.isError, true)
})
