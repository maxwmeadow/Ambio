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
 * The `team` tool end to end (docs/AGENT_TEAMS_PLAN.md §7.2): Ambio's real
 * MCP server, launched as agents launch it, in front of the real team engine
 * and endpoint with stand-in agents. Only a lead's server has the tool, and a
 * delegation reaches the engine with the brief and nothing else.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const command = join(root, 'archd-go', process.platform === 'win32' ? 'archd.exe' : 'archd')
const entry = join(root, 'mcp', 'ambio-mcp.ts')

async function connect(home, cwd, extra) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, AMBIO_ACTIVE_PROJECT: join(home, 'data', 'active_project.json'), AMBIO_WORKSPACE_ID: 'team-fixture', ...extra }
  for (const key of ['AMBIO_API_URL', 'AMBIO_API_TOKEN', 'AMBIO_API_TOKEN_FILE', 'AMBIO_SELF_TEST', 'AMBIO_MAPPING_ATTEMPT', 'AMBIO_THREAD_ID', ...(extra.AMBIO_TEAM_URL ? [] : ['AMBIO_TEAM_URL', 'AMBIO_TEAM_TOKEN'])]) if (!(key in extra)) delete env[key]
  const transport = new StdioClientTransport({ command, args: ['mcp-run', process.execPath, entry, '--ambio-host=claude-code'], cwd, env })
  const client = new Client({ name: 'ambio-team-tool-test', version: '1' })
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

test('only a team lead\'s server offers the team tool, and a delegation reaches the engine', { timeout: 90_000 }, async t => {
  const fixture = mkdtempSync(join(tmpdir(), 'ambio-team-tool-'))
  const home = join(fixture, 'home')
  const cwd = join(fixture, 'project')
  mkdirSync(cwd, { recursive: true })
  const turns = []
  const engine = new TeamEngine(join(fixture, 'config'), {
    startTurn: async input => { turns.push(input); return { threadId: `task-thread-${turns.length}` } },
    steer: async () => false, working: () => false, stop: async () => {}, available: () => true,
    name: member => `${member.client}${member.model ? ` ${member.model}` : ''}`,
  }, () => new Set(['claude-code', 'codex', 'antigravity-cli', 'ambio-chat']))
  // Ambio's answer to "which lead is running here?", for servers started from a client's own settings.
  let leadHere = false
  const claims = []
  const endpoint = new TeamEndpoint(engine, {
    discoveryFile: join(home, '.ambio', 'team-endpoint.json'),
    findLead: (host, folder) => { claims.push({ host, folder }); return leadHere && host === 'claude-code' ? engine.leadSessions()[0] : undefined },
  })
  t.after(async () => {
    endpoint.stop(); engine.dispose()
    await shutDaemon(home)
    rmSync(fixture, { recursive: true, force: true, maxRetries: 5 })
  })
  const team = engine.save({
    id: '', name: 'Opus lead', createdAt: 0, updatedAt: 0, maxChildren: 3, isolation: 'shared',
    lead: [{ client: 'claude-code', model: 'opus' }],
    roles: [{ id: 'executor', name: 'Executor', purpose: 'Carries out a well-defined change.', candidates: [{ client: 'antigravity-cli', model: 'gemini-4-hydrogen' }, { client: 'codex' }] }],
  })
  const session = engine.bindLead('team-fixture', 'lead-thread', team.id)
  const url = await endpoint.start()

  const plain = await connect(home, cwd, {})
  try {
    const { tools } = await plain.listTools(undefined, { timeout: 8000 })
    assert.ok(tools.some(tool => tool.name === 'get_architecture'))
    assert.ok(!tools.some(tool => tool.name === 'team'), 'a conversation that does not lead a team never pays for the tool')
  } finally { await plain.close() }

  const lead = await connect(home, cwd, { AMBIO_TEAM_URL: url, AMBIO_TEAM_TOKEN: endpoint.tokenFor(session) })
  try {
    const { tools } = await lead.listTools(undefined, { timeout: 8000 })
    const tool = tools.find(item => item.name === 'team')
    assert.ok(tool, 'a lead\'s server offers the team tool')
    assert.deepEqual(tool.inputSchema.properties.op.enum, ['roles', 'delegate', 'status', 'send', 'cancel'])
    assert.ok(!('model' in tool.inputSchema.properties), 'a lead hands work to a role, never to a model it picks')

    const read = async result => JSON.parse(result.content[0].text)
    const roles = await read(await lead.callTool({ name: 'team', arguments: { op: 'roles' } }, undefined, { timeout: 15_000 }))
    assert.ok(JSON.stringify(roles).includes("executor"), JSON.stringify(roles))

    const brief = 'Add a logout button to the header. Files: src/Header.tsx. Check: npm test. Report what changed.'
    const delegated = await read(await lead.callTool({ name: 'team', arguments: { op: 'delegate', role: 'executor', title: 'Logout button', task: brief } }, undefined, { timeout: 15_000 }))
    assert.ok(delegated.task ?? delegated.id, `delegate answers with the task: ${JSON.stringify(delegated)}`)
    assert.equal(turns.length, 1)
    assert.equal(turns[0].member.client, 'antigravity-cli', 'the role\'s first agent takes the task')
    assert.match(turns[0].text, /Add a logout button/)
    assert.doesNotMatch(turns[0].text, /lead-thread/, 'the task gets its brief, not the lead\'s conversation')

    const refused = await lead.callTool({ name: 'team', arguments: { op: 'delegate', role: 'nobody', task: 'x' } }, undefined, { timeout: 15_000 })
    assert.equal(refused.isError, true)
  } finally { await lead.close() }

  // A server from the client's own settings (Cursor, Antigravity's print route) has no
  // endpoint: it finds Ambio through the discovery file and is told which lead it serves.
  leadHere = true
  const settings = await connect(home, cwd, {})
  try {
    const { tools } = await settings.listTools(undefined, { timeout: 8000 })
    assert.ok(tools.some(tool => tool.name === 'team'), 'a lead found through the discovery file gets the tool')
    assert.deepEqual(claims.at(-1), { host: 'claude-code', folder: cwd })
    const roles = JSON.parse((await settings.callTool({ name: 'team', arguments: { op: 'roles' } }, undefined, { timeout: 15_000 })).content[0].text)
    assert.equal(roles.team, 'Opus lead')
  } finally { await settings.close() }
  // A server Ambio started for a turn knows its thread, and never asks.
  const asked = claims.length
  const started = await connect(home, cwd, { AMBIO_THREAD_ID: 'task-thread-1' })
  try {
    const { tools } = await started.listTools(undefined, { timeout: 8000 })
    assert.ok(!tools.some(tool => tool.name === 'team'), "a task never claims its lead's tool")
    assert.equal(claims.length, asked)
  } finally { await started.close() }

  const stranger = await connect(home, cwd, { AMBIO_TEAM_URL: url, AMBIO_TEAM_TOKEN: 'not-a-token' })
  try {
    const result = await stranger.callTool({ name: 'team', arguments: { op: 'roles' } }, undefined, { timeout: 15_000 })
    assert.equal(result.isError, true, 'a token Ambio did not give out reaches no team')
  } finally { await stranger.close() }
})
