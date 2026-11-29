import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { buildHosts, inspectHostConfiguration, refreshAmbioEntry } from '../../electron/agentInstallers.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const command = join(root, 'archd-go', process.platform === 'win32' ? 'archd.exe' : 'archd')
const entry = join(root, 'mcp', 'ambio-mcp.ts')
const args = ['mcp-run', process.execPath, entry]
const oldEntry = '/missing/old/ambio/mcp/ambio-mcp.ts'

function readLaunch(location) {
  const source = readFileSync(location.path, 'utf8')
  if (location.format === 'json') {
    const servers = location.keyPath.reduce((value, key) => value?.[key], JSON.parse(source))
    if (!servers?.ambio) return undefined
    return { command: servers.ambio.command, args: servers.ambio.args }
  }
  if (location.format === 'toml') {
    const table = source.split('[mcp_servers.ambio]')[1].split(/^\s*\[/m)[0]
    return {
      command: JSON.parse(table.match(/^command = (.+)$/m)[1]),
      args: JSON.parse(table.match(/^args = (.+)$/m)[1]),
    }
  }
  const server = source.match(/<entry key="ambio">([\s\S]*?)<\/entry>/)[1]
  const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' }
  const decode = value => value.replace(/&(amp|quot|apos|lt|gt);/g, (_, name) => entities[name])
  return {
    command: decode(server.match(/<McpServerConfiguration [^>]*command="([^"]+)"/)[1]),
    args: [...server.matchAll(/<arg value="([^"]+)"/g)].map(([, value]) => decode(value)),
  }
}

async function waitForDaemon(dataDir) {
  const deadline = Date.now() + 12_000
  while (Date.now() < deadline) {
    try {
      const info = JSON.parse(readFileSync(join(dataDir, 'daemon.json'), 'utf8'))
      const token = readFileSync(join(dataDir, 'api-token'), 'utf8').trim()
      return { info, token }
    } catch {
      await sleep(100)
    }
  }
  assert.fail('The MCP server did not start a daemon')
}

test('every supported agent launch config starts Ambio with the app closed', { timeout: 180_000 }, async t => {
  const fixture = mkdtempSync(join(tmpdir(), 'ambio-headless-clients-'))
  const previousXdg = process.env.XDG_CONFIG_HOME
  delete process.env.XDG_CONFIG_HOME
  try {
    const hosts = buildHosts(join(fixture, 'home'), join(fixture, 'appdata'))
    for (const { id } of hosts) {
      await t.test(id, { timeout: 25_000 }, async () => {
        const cwd = join(fixture, id, 'project')
        const home = join(fixture, id, 'home')
        const appData = join(home, 'appdata')
        const dataDir = join(home, 'data')
        mkdirSync(cwd, { recursive: true })
        const host = buildHosts(home, appData).find(candidate => candidate.id === id)
        const result = host.install('missing-node', [oldEntry], '# Ambio mapping', cwd)
        assert.ok(result.ok, result.detail)
        if (id === 'claude-code') {
          const config = JSON.parse(readFileSync(host.configPath(), 'utf8'))
          config.projects = { [cwd]: { mcpServers: config.mcpServers } }
          writeFileSync(host.configPath(), JSON.stringify(config))
        }
        const { configuredPaths } = inspectHostConfiguration(host, cwd)
        assert.ok(configuredPaths.includes(host.configPath()))
        assert.deepEqual(new Set(refreshAmbioEntry(host, command, args, [cwd])), new Set(configuredPaths))
        assert.deepEqual(refreshAmbioEntry(host, command, args, [cwd]), [])
        const expected = { command, args: [...args, '--ambio-host=' + id] }
        for (const config of host.serverLocations(cwd)) {
          if (!configuredPaths.includes(config.path)) continue
          const saved = readLaunch(config)
          if (saved) assert.deepEqual(saved, expected)
        }
        const launch = readLaunch(host.serverLocations(cwd).find(config => config.path === host.configPath()))
        assert.deepEqual(launch, expected)
        const env = { ...process.env, HOME: home, USERPROFILE: home, AMBIO_ACTIVE_PROJECT: join(dataDir, 'active_project.json'), AMBIO_WORKSPACE_ID: 'cold-start-fixture' }
        for (const key of ['AMBIO_API_URL', 'AMBIO_API_TOKEN', 'AMBIO_API_TOKEN_FILE', 'AMBIO_SELF_TEST', 'AMBIO_MAPPING_ATTEMPT']) delete env[key]
        const transport = new StdioClientTransport({ ...launch, cwd, env })
        const client = new Client({ name: 'ambio-headless-client-test', version: '1' })
        let api
        let headers
        try {
          await client.connect(transport, { timeout: 8000 })
          const { tools } = await client.listTools(undefined, { timeout: 8000 })
          assert.ok(tools.some(tool => tool.name === 'get_architecture'))
          const { info, token } = await waitForDaemon(dataDir)
          api = 'http://127.0.0.1:' + info.apiPort + '/api/daemon'
          headers = { Authorization: 'Bearer ' + token }
          assert.equal(info.headless, true)
          const response = await fetch(api + '/info', { headers, signal: AbortSignal.timeout(3000) })
          assert.equal(response.status, 200)
          assert.equal((await response.json()).pid, info.pid)
        } finally {
          await client.close()
          if (api) {
            await fetch(api + '/shutdown', { method: 'POST', headers, signal: AbortSignal.timeout(3000) })
            const deadline = Date.now() + 3000
            while (existsSync(join(dataDir, 'daemon.json')) && Date.now() < deadline) await sleep(50)
          }
        }
      })
    }
  } finally {
    if (previousXdg !== undefined) process.env.XDG_CONFIG_HOME = previousXdg
    rmSync(fixture, { recursive: true, force: true, maxRetries: 5 })
  }
})
