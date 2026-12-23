import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { TeamEndpoint, TeamEngine } from '../../electron/agentTeams.ts'

/**
 * The `sessions` tool end to end: Ambio's real MCP server, launched as agents
 * launch it, in front of the real endpoint. A conversation Ambio runs has the
 * tool; an agent the person runs elsewhere does not pay for it.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const command = join(root, 'archd-go', process.platform === 'win32' ? 'archd.exe' : 'archd')
const entry = join(root, 'mcp', 'ambio-mcp.ts')

async function connect(home, cwd, extra) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, AMBIO_ACTIVE_PROJECT: join(home, 'data', 'active_project.json'), AMBIO_WORKSPACE_ID: 'sessions-fixture', ...extra }
  for (const key of ['AMBIO_API_URL', 'AMBIO_API_TOKEN', 'AMBIO_API_TOKEN_FILE', 'AMBIO_SELF_TEST', 'AMBIO_MAPPING_ATTEMPT', 'AMBIO_THREAD_ID', ...(extra.AMBIO_TEAM_URL ? [] : ['AMBIO_TEAM_URL', 'AMBIO_TEAM_TOKEN'])]) if (!(key in extra)) delete env[key]
  const transport = new StdioClientTransport({ command, args: ['mcp-run', process.execPath, entry, '--ambio-host=claude-code'], cwd, env })
  const client = new Client({ name: 'ambio-sessions-tool-test', version: '1' })
  await client.connect(transport, { timeout: 8000 })
  return client
}

async function shutDaemon(home) {
  const dataDir = join(home, 'data')
  try {
    const info = JSON.parse(readFileSync(join(dataDir, 'daemon.json'), 'utf8'))
    const token = readFileSync(join(dataDir, 'api-token'), 'utf8').trim()
    await fetch(`http://127.0.0.1:${info.apiPort}/api/daemon/shutdown`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) })
    const deadline = Date.now() + 3000
    while (existsSync(join(dataDir, 'daemon.json')) && Date.now() < deadline) await sleep(50)
  } catch { /* the server never started one */ }
}

test('a conversation Ambio runs has the sessions tool, and its calls reach Ambio as that conversation', { timeout: 60_000 }, async t => {
  const fixture = mkdtempSync(join(tmpdir(), 'ambio-sessions-tool-'))
  const home = join(fixture, 'home')
  const cwd = join(fixture, 'project')
  mkdirSync(cwd, { recursive: true })
  const calls = []
  const engine = new TeamEngine(join(fixture, 'config'), { startTurn: async () => ({ threadId: 'x' }), steer: async () => false, working: () => false, stop: async () => {}, available: () => true, name: member => member.client }, () => new Set())
  const endpoint = new TeamEndpoint(engine, { sessions: async (...call) => { calls.push(call); if (call[2] === 'stop') throw new Error('You can stop only sessions you started.'); return { sessions: [] } }, screen: async (...call) => { calls.push(['screen', ...call]); return { view: 'Map' } } })
  t.after(async () => {
    endpoint.stop(); engine.dispose()
    await shutDaemon(home)
    rmSync(fixture, { recursive: true, force: true, maxRetries: 5 })
  })
  const url = await endpoint.start()
  const plain = await connect(home, cwd, { AMBIO_SESSIONS_URL: '', AMBIO_SESSIONS_TOKEN: '' })
  try {
    const { tools } = await plain.listTools(undefined, { timeout: 8000 })
    assert.ok(!tools.some(tool => tool.name === 'sessions' || tool.name === 'screen'))
  } finally { await plain.close() }
  const mine = await connect(home, cwd, { AMBIO_THREAD_ID: 'mine', AMBIO_SESSIONS_URL: url, AMBIO_SESSIONS_TOKEN: endpoint.conversationToken('sessions-fixture', 'mine') })
  try {
    const { tools } = await mine.listTools(undefined, { timeout: 8000 })
    assert.ok(tools.some(tool => tool.name === 'sessions'))
    assert.ok(!tools.some(tool => tool.name === 'team'))
    const listed = await mine.callTool({ name: 'sessions', arguments: { op: 'list' } }, undefined, { timeout: 15_000 })
    assert.deepEqual(JSON.parse(listed.content[0].text), { sessions: [] })
    assert.deepEqual(calls.at(-1), ['sessions-fixture', 'mine', 'list', {}])
    assert.ok(tools.some(tool => tool.name === 'screen'))
    const seen = await mine.callTool({ name: 'screen', arguments: { op: 'look' } }, undefined, { timeout: 15_000 })
    assert.deepEqual(JSON.parse(seen.content[0].text), { view: 'Map' })
    assert.deepEqual(calls.at(-1), ['screen', 'sessions-fixture', 'mine', 'look', {}])
    const refused = await mine.callTool({ name: 'sessions', arguments: { op: 'stop', session: 'theirs' } }, undefined, { timeout: 15_000 })
    assert.equal(refused.isError, true)
    assert.match(refused.content[0].text, /only sessions you started/)
  } finally { await mine.close() }
})
