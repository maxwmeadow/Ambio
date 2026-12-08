// The remote journey on loopback in place of Tailscale: a real gateway, the
// shared client runtime the phone uses, and fixture engines (plan §9.4).
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomUUID, sign, verify, createPublicKey } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { WebSocket as WsClient } from 'ws'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { EffectWorker } from '../effects/effectWorker.ts'
import { AuditLog } from './audit.ts'
import { RemoteCommands } from './commands.ts'
import { DeviceRegistry } from './devices.ts'
import { HostIdentity } from './identity.ts'
import { RemoteGateway } from './gateway.ts'
import { tailscaleAddresses } from './tailscale.ts'
import { RemoteClient, pairWithHost } from '../../src/shared/remote/client/remoteClient.ts'
import { parsePairingUrl } from '../../src/shared/remote/protocol.ts'

const dirs = []
after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-gateway-')); dirs.push(dir); return dir }
const plainVault = { seal: async text => `plain:${text}`, open: async text => text.slice('plain:'.length) }

const WebSocketImpl = globalThis.WebSocket ?? WsClient

function devicePlatform() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    WebSocket: WebSocketImpl,
    devicePublicKey: publicKey.export({ format: 'jwk' }).x,
    sign: async message => sign(null, Buffer.from(message), privateKey).toString('base64url'),
    verify: async (key, message, signature) => verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
    hmacSha256: async (key, message) => createHmac('sha256', key).update(message).digest('base64url'),
    newId: () => randomUUID(),
  }
}

async function startHost(t, { port = 0 } = {}) {
  const store = new HostStore(':memory:')
  const service = new ConversationService(store)
  const fixture = {
    'save-work-order': async () => ({ status: 'done', result: { messageId: 'm' } }),
    launch: async () => ({ status: 'done' }),
    stop: async effect => { setTimeout(() => service.report({ kind: 'engine.ended', conversationId: effect.input.conversationId, turnId: effect.input.turnId, outcome: 'stopped' }), 5); return { status: 'done' } },
    decide: async () => ({ status: 'done' }),
  }
  const worker = new EffectWorker(service, fixture)
  const devices = new DeviceRegistry(store)
  const audit = new AuditLog(tempDir())
  const commands = new RemoteCommands(service, audit, devices.grantsFor)
  const identity = await HostIdentity.load(store, plainVault)
  const paired = []
  const gateway = new RemoteGateway({ service, commands, devices, identity, hostName: 'Test PC', projectName: id => `Project ${id}`, addresses: ['127.0.0.1'], port, onPaired: device => paired.push(device) })
  await gateway.start()
  t.after(async () => { worker.close(); await gateway.stop(); store.close() })
  return { store, service, worker, devices, audit, gateway, identity, paired }
}

async function waitFor(check, what, ms = 3000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`Timed out waiting for ${what}`)
}

async function pairedClient(t, host, projects = ['ws1'], grants) {
  const platform = devicePlatform()
  const { link } = host.gateway.createPairing(projects, grants)
  const paired = await pairWithHost(platform, link, 'Test phone')
  const client = new RemoteClient(platform, paired)
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'online')
  return { client, paired, platform, link }
}

test('pair, start a turn, follow it, answer its approval and stop it from the phone', async t => {
  const host = await startHost(t)
  const { client, paired } = await pairedClient(t, host)
  assert.equal(paired.host.id, host.identity.id)
  assert.equal(host.paired.length, 1)
  assert.deepEqual(client.connection.grants.projects, [{ id: 'ws1', name: 'Project ws1' }])
  assert.equal(client.connection.grants.ceiling, 'edits')

  let feed
  client.followFeed(view => { feed = view })
  const { conversationId, turnId } = await client.request('send', { workspaceId: 'ws1', text: 'Fix the login bug', client: 'claude-code', access: 'edits' })
  let view
  client.followConversation('ws1', conversationId, next => { view = next })
  await host.worker.drain()
  await waitFor(() => view?.state?.summary.status === 'running', 'running')
  await waitFor(() => feed.conversations.some(item => item.id === conversationId && item.status === 'running'), 'feed update')

  host.service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'i1', kind: 'tool', text: 'npm test', tool: { name: 'Bash', status: 'running' } } })
  host.service.report({ kind: 'engine.attention', conversationId, attention: { id: 'p1', kind: 'permission', workspaceId: 'ws1', conversationId, title: 'Run npm test', requestHash: 'h1', askedAt: 1 } })
  await waitFor(() => view.state.attention.length === 1, 'attention')
  const decided = await client.request('decide', { conversationId, attentionId: 'p1', allow: true, requestHash: 'h1' })
  assert.deepEqual(decided, { outcome: 'allowed' })
  host.service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'i1', kind: 'tool', text: 'npm test', tool: { name: 'Bash', status: 'completed', exitCode: 0 } } })

  await client.request('stop', { conversationId })
  await host.worker.drain()
  await waitFor(() => view.state.summary.status === 'idle', 'stopped')
  // The phone folded exactly what the host holds.
  assert.deepEqual(view.state, host.store.snapshot(conversationId))
  assert.equal(view.state.turns[0].ended.outcome, 'stopped')
  assert.deepEqual(host.audit.read().map(entry => entry.op).reverse(), ['send', 'decide', 'stop'])
})

test('a duplicate request id returns the first result; the ceiling refuses what the phone may not start', async t => {
  const host = await startHost(t)
  const { client } = await pairedClient(t, host)
  const args = { workspaceId: 'ws1', text: 'Once', client: 'claude-code', access: 'edits' }
  const first = await client.request('send', args, 'same-id')
  const again = await client.request('send', args, 'same-id')
  assert.deepEqual(again, first)
  assert.equal(host.store.listConversations('ws1').length, 1)
  await assert.rejects(client.request('send', { ...args, access: 'full' }), error => error.code === 'ceiling')
  await assert.rejects(client.request('send', { ...args, client: 'copilot-cli', access: 'confirm' }), error => error.code === 'ceiling')
  await assert.rejects(client.request('send', { ...args, workspaceId: 'ws2' }), error => error.code === 'forbidden')
})

test('after a lost connection the phone reconnects and catches up from its cursor', async t => {
  const host = await startHost(t)
  const { client } = await pairedClient(t, host)
  const { conversationId, turnId } = await client.request('send', { workspaceId: 'ws1', text: 'Work', client: 'claude-code', access: 'edits' })
  let view
  client.followConversation('ws1', conversationId, next => { view = next })
  await host.worker.drain()
  await waitFor(() => view?.state?.summary.status === 'running', 'running')
  const port = host.gateway.port

  // The computer's listener goes away (for example Tailscale reconnects); work goes on meanwhile.
  await host.gateway.stop()
  await waitFor(() => view.stale, 'stale while offline')
  host.service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'i9', kind: 'text', text: 'Done while you were away.' } })
  host.service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'completed', answer: 'Done.' })
  assert.equal(view.state.summary.status, 'running')

  // Back on the same port; the client retries on its own.
  const again = new RemoteGateway({ ...host.gateway.options, port })
  await again.start()
  t.after(() => again.stop())
  await waitFor(() => !view.stale && view.state.summary.status === 'idle', 'caught up', 40_000)
  assert.deepEqual(view.state, host.store.snapshot(conversationId))
})

test('revoking a device closes its connection and it cannot sign in again', async t => {
  const host = await startHost(t)
  const { client, paired, platform } = await pairedClient(t, host)
  assert.equal(host.gateway.revoke(paired.deviceId), true)
  await waitFor(() => client.connection.kind === 'unpaired', 'unpaired')
  const retry = new RemoteClient(platform, paired)
  t.after(() => retry.close())
  retry.connect()
  await waitFor(() => retry.connection.kind === 'unpaired', 'refused')
  assert.equal(host.devices.active(paired.deviceId), undefined)
})

test('a pairing code works once, and only for the host in it', async t => {
  const host = await startHost(t)
  const { link } = await pairedClient(t, host)
  await assert.rejects(pairWithHost(devicePlatform(), link, 'Second phone'), error => error.code === 'unauthenticated')
  // A code naming another host's key is refused before any secret is used.
  const { link: fresh } = host.gateway.createPairing(['ws1'])
  await assert.rejects(pairWithHost(devicePlatform(), { ...fresh, hostKey: devicePlatform().devicePublicKey }, 'Phone'), error => error.code === 'unauthenticated')
  // A wrong secret is refused.
  await assert.rejects(pairWithHost(devicePlatform(), { ...fresh, secret: 'wrong' }, 'Phone'), error => error.code === 'unauthenticated')
  assert.equal(host.devices.list().length, 1)
  assert.deepEqual(parsePairingUrl(host.gateway.createPairing(['ws1']).url).routes, host.gateway.routes)
})

test('an unauthenticated connection can do nothing', async t => {
  const host = await startHost(t)
  const socket = new WsClient(host.gateway.routes[0])
  const frames = []
  socket.on('message', data => frames.push(JSON.parse(String(data))))
  const closed = new Promise(resolve => socket.on('close', code => resolve(code)))
  await new Promise(resolve => socket.on('open', resolve))
  socket.send(JSON.stringify({ t: 'req', id: 'x', op: 'conversations.list', args: { workspaceId: 'ws1' } }))
  assert.equal(await closed, 4003)
  assert.equal(frames[0].error.code, 'unauthenticated')
})

test('the gateway shuts down when a connection cannot answer its close frame', async t => {
  const host = await startHost(t)
  const socket = new WsClient(host.gateway.routes[0])
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
  socket.pause()
  let stopped = false
  const stopping = host.gateway.stop().then(() => { stopped = true })
  try {
    await waitFor(() => stopped, 'gateway shutdown')
    assert.deepEqual(host.gateway.routes, [])
  } finally {
    socket.terminate()
    await stopping
  }
})

test('the gateway listens on Tailscale addresses only', () => {
  const interfaces = {
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    eth0: [{ address: '192.168.1.20', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6', internal: false }],
    tailscale0: [{ address: '100.101.102.103', family: 'IPv4', internal: false }, { address: 'fd7a:115c:a1e0::1234', family: 'IPv6', internal: false }],
    other: [{ address: '100.128.0.1', family: 'IPv4', internal: false }],
  }
  assert.deepEqual(tailscaleAddresses(interfaces), ['100.101.102.103', 'fd7a:115c:a1e0::1234'])
  assert.deepEqual(tailscaleAddresses({}), [])
})
