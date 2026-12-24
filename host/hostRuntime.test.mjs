import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { DEFAULT_GRANTS } from './policy/authorization.ts'
import { parseAgentRoutes } from '../src/shared/remote/routes.ts'
import { HostRuntime } from './hostRuntime.ts'

const dirs = []
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-runtime-')); dirs.push(dir); return dir }
const plainVault = { seal: async text => `sealed:${text}`, open: async text => text.slice('sealed:'.length) }

function options(directory, overrides = {}) {
  return {
    directory, auditDirectory: path.join(directory, 'audit'), vault: plainVault,
    projectName: id => `Project ${id}`, hostName: 'Test PC',
    archd: async () => ({ status: 200, body: { requests: [], resolved: [] } }),
    deliver: async () => { throw new Error('not used') },
    runs: { list: () => [], events: () => [], stop: async () => {} },
    addresses: () => ['127.0.0.1'], port: 0,
    ...overrides,
  }
}

test('remote access turns on and off, and stays as it was left across restarts', async t => {
  const directory = tempDir()
  let runtime = await HostRuntime.open(options(directory))
  t.after(() => runtime.close())
  assert.equal(runtime.status().enabled, false)
  assert.equal(runtime.status().keepAwakeWhilePluggedIn, false)
  assert.throws(() => runtime.pair(['ws1'], 'edits'), /Turn remote access on/)

  const on = await runtime.setEnabled(true)
  assert.equal(on.listening, true)
  assert.match(on.routes[0], /^ws:\/\/127\.0\.0\.1:\d+$/)
  const { url, expiresAt } = runtime.pair(['ws1'], 'edits')
  assert.match(url, /#s=/)
  assert.ok(expiresAt > Date.now())
  assert.equal(runtime.setKeepAwakeWhilePluggedIn(true).keepAwakeWhilePluggedIn, true)

  await runtime.close()
  runtime = await HostRuntime.open(options(directory))
  assert.equal(runtime.status().listening, true, 'reopened with remote access on')
  assert.equal(runtime.status().keepAwakeWhilePluggedIn, true, 'restored the keep-awake preference')
  const off = await runtime.setEnabled(false)
  assert.equal(off.listening, false)
  assert.equal(off.keepAwakeWhilePluggedIn, true, 'turning off remote access keeps the preference')
  assert.deepEqual(off.routes, [])
})

test('the phone sees saved teams through the runtime, subject to the device limit', async t => {
  const teams = []
  const runtime = await HostRuntime.open(options(tempDir(), { teams: { list: () => teams } }))
  t.after(() => runtime.close())
  const grants = { ...DEFAULT_GRANTS, projects: ['ws1'] }
  const device = runtime.devices.add('Phone', Buffer.alloc(32, 7).toString('base64url'), grants)
  const phone = { kind: 'device', deviceId: device.id, name: device.name }
  const routes = async id => parseAgentRoutes((await runtime.commands.run(phone, id, 'routes.list', {})).result)
  const team = { id: 'pair', name: 'Plan and build', lead: { client: 'claude-code', model: 'opus' },
    leadName: 'Claude Code', roles: ['Executor'], clients: ['claude-code', 'antigravity-cli'] }
  assert.ok(!(await routes('before')).some(route => route.team))
  teams.push(team)
  runtime.devices.setGrants(device.id, { ...grants, ceiling: 'full' })
  const offered = (await routes('after')).find(route => route.client === 'team:pair')
  assert.equal(offered?.label, team.name)
  assert.deepEqual(offered.team.clients, team.clients)
  // A replacement executor with no read-only level cannot be offered.
  team.clients[1] = 'codex'
  runtime.devices.setGrants(device.id, { ...grants, ceiling: 'read-only' })
  assert.ok(!(await routes('limited')).some(route => route.team))
})

test('without Tailscale, remote access says why it is not listening', async t => {
  const runtime = await HostRuntime.open(options(tempDir(), { addresses: () => [] }))
  t.after(() => runtime.close())
  const status = await runtime.setEnabled(true)
  assert.equal(status.enabled, true)
  assert.equal(status.listening, false)
  assert.match(status.problem, /Tailscale/)
  assert.throws(() => runtime.pair(['ws1'], 'edits'), /Tailscale/)
})

test('a vault that cannot open the key is reported, not thrown', async t => {
  const directory = tempDir()
  const first = await HostRuntime.open(options(directory))
  await first.setEnabled(true)
  await first.close()
  const runtime = await HostRuntime.open(options(directory, { vault: { seal: plainVault.seal, open: async () => { throw new Error('The keychain is locked') } } }))
  t.after(() => runtime.close())
  assert.equal(runtime.status().listening, false)
  assert.match(runtime.status().problem, /keychain is locked/)
})

test('with a relay set, remote access runs without Tailscale and the pairing code offers the relay', async t => {
  const { startNodeRelay } = await import('../relay/src/node.ts')
  const { parsePairingUrl } = await import('../src/shared/remote/protocol.ts')
  const relay = await startNodeRelay({ port: 0, host: '127.0.0.1' })
  t.after(() => relay.close())
  const runtime = await HostRuntime.open(options(tempDir(), { addresses: () => [] }))
  t.after(() => runtime.close())
  assert.match((await runtime.setEnabled(true)).problem, /Tailscale is not running/)
  await assert.rejects(runtime.connect('custom', 'http://relay.example.com'), /wss:\/\//)
  assert.equal(runtime.status().way, undefined, 'a refused relay changes nothing')
  const status = await runtime.connect('custom', `${relay.url}/`)
  assert.equal(status.way, 'custom')
  assert.equal(status.listening, true)
  assert.equal(status.relay.url, relay.url)
  const deadline = Date.now() + 5000
  while (runtime.status().relay.state !== 'online' && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(runtime.status().relay.state, 'online')
  const link = parsePairingUrl(runtime.pair(['ws1'], 'edits').url)
  assert.deepEqual(link.routes, runtime.status().routes)
  assert.match(link.routes[0], /\/v1\/connect\//)
  assert.ok(link.noiseKey)
  const cleared = await runtime.connect('tailscale')
  assert.equal(cleared.way, 'tailscale')
  assert.equal(cleared.relay, undefined)
  assert.equal(cleared.listening, false)
})

test('how phones reach the computer is the host\'s to say: unset when new, Tailscale for a phone paired without a relay', async t => {
  const directory = tempDir()
  let runtime = await HostRuntime.open(options(directory))
  t.after(() => runtime.close())
  assert.equal(runtime.status().way, undefined)
  // Paired before the relay existed: remote access on, no relay, nothing chosen.
  await runtime.setEnabled(true)
  assert.equal(runtime.status().way, undefined, 'turning it on chooses nothing')
  const device = runtime.devices.add('iPhone', Buffer.alloc(32, 9).toString('base64url'), { ...DEFAULT_GRANTS, projects: ['ws1'] })
  assert.equal(runtime.status().way, 'tailscale')
  assert.equal(runtime.status().listening, true)
  runtime.revoke(device.id)
  assert.equal(runtime.status().way, undefined, 'with no phone left, setup starts over')

  // Chosen, it stays chosen without a phone and across restarts.
  await runtime.setEnabled(false)
  const chosen = await runtime.connect('tailscale')
  assert.equal(chosen.enabled, true, 'choosing a way turns remote access on')
  assert.equal(chosen.way, 'tailscale')
  await runtime.close()
  runtime = await HostRuntime.open(options(directory))
  assert.equal(runtime.status().way, 'tailscale')

  await runtime.setEnabled(false)
  runtime.store.setMeta('remote-relay-url', 'wss://relay.useambio.com')
  assert.equal(runtime.status().way, 'ambio')
})

test('a conversation learns which team leads it, and keeps its place in the lists', async t => {
  const team = { id: 'pair', name: 'Plan and build', lead: 'Claude Code', roles: ['Executor'], clients: ['claude-code', 'codex'] }
  const runtime = await HostRuntime.open(options(tempDir(), { team: (workspaceId, id) => (workspaceId === 'ws1' && id === 'c1' ? team : undefined) }))
  t.after(() => runtime.close())
  runtime.service.reportAll(['c1', 'c2'].map(conversationId => ({
    kind: 'engine.observed', conversationId, workspaceId: 'ws1', turnId: conversationId, at: 1000, by: { kind: 'desktop' },
    client: 'claude-code', request: { text: 'Hello', plan: false }, effective: 'full', running: false,
  })), 1000)
  for (const id of ['c1', 'c2', 'unknown']) runtime.teamed('ws1', id)
  assert.deepEqual(runtime.store.summary('c1').team, team)
  assert.equal(runtime.store.summary('c1').updatedAt, 1000)
  assert.equal(runtime.store.summary('c2').team, undefined)
})
