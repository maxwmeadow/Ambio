// The remote journey on loopback in place of Tailscale: a real gateway, the
// shared client runtime the phone uses, and fixture engines (plan §9.4).
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomUUID, sign, verify, createPublicKey } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import { WebSocket as WsClient, WebSocketServer } from 'ws'
import { HostStore } from '../store/hostStore.ts'
import { ConversationService } from '../conversations/conversationService.ts'
import { EffectWorker } from '../effects/effectWorker.ts'
import { AuditLog } from './audit.ts'
import { RemoteCommands } from './commands.ts'
import { DeviceRegistry } from './devices.ts'
import { HostIdentity } from './identity.ts'
import { RemoteGateway } from './gateway.ts'
import { RelayLink } from './relayLink.ts'
import { tailscaleAddresses } from './tailscale.ts'
import { RemoteClient, pairWithHost } from '../../src/shared/remote/client/remoteClient.ts'
import { parsePairingUrl } from '../../src/shared/remote/protocol.ts'
import { nodeNoiseCrypto } from './noiseCrypto.ts'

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

/** A phone that can run end-to-end sessions. */
const securePlatform = () => ({ ...devicePlatform(), noise: { crypto: nodeNoiseCrypto, keyPair: nodeNoiseCrypto.generateKeyPair() } })

/** A raw socket that records every frame on the wire, as a relay would see them. */
function tappedWebSocket(wire) {
  return class extends WebSocketImpl {
    constructor(url) {
      super(url)
      this.addEventListener('message', event => wire.push(String(event.data)))
    }
    send(data) { wire.push(String(data)); super.send(data) }
  }
}

async function startHost(t, { port = 0, projects = () => [] } = {}) {
  const store = new HostStore(':memory:')
  const service = new ConversationService(store)
  const fixture = {
    'save-work-order': async () => ({ status: 'done', result: { messageId: 'm' } }),
    launch: async () => ({ status: 'done' }),
    stop: async effect => { setTimeout(() => service.report({ kind: 'engine.ended', conversationId: effect.input.conversationId, turnId: effect.input.turnId, outcome: 'stopped' }), 5); return { status: 'done' } },
    decide: async () => ({ status: 'done' }),
  }
  const worker = new EffectWorker(service, fixture)
  const devices = new DeviceRegistry(store, Date.now, projects)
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

async function pairedClient(t, host, projects = ['ws1'], grants, platform = devicePlatform()) {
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
  const previous = feed
  const refreshed = client.refreshFeed()
  assert.equal(feed, previous)
  await refreshed
  assert.notEqual(feed, previous)
  assert.ok(feed.conversations.some(item => item.id === conversationId))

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

test('a phone registers for notifications over its encrypted session, and revoking it forgets the address', async t => {
  const host = await startHost(t)
  const { client, paired } = await pairedClient(t, host, ['ws1'], undefined, securePlatform())
  const plain = await pairedClient(t, host)
  await assert.rejects(plain.client.request('alerts.register', { stop: true }), error => error.code === 'forbidden')
  const target = { token: 'ab'.repeat(32), key: Buffer.alloc(32, 7).toString('base64'), bundle: 'com.maxwmeadow.ambio' }
  // No relay here, so nothing can deliver them; the address is kept for when one can.
  assert.deepEqual(await client.request('alerts.register', { ...target, choices: { finished: false } }), { delivers: false })
  assert.deepEqual(host.devices.active(paired.deviceId).push, { ...target, choices: { waiting: true, finished: false, failed: true } })
  await assert.rejects(client.request('alerts.register', { ...target, token: 'not a token' }), error => error.code === 'invalid')
  assert.deepEqual(host.audit.read(), [])
  await client.request('alerts.register', { stop: true })
  assert.equal(host.devices.active(paired.deviceId).push, undefined)
  await client.request('alerts.register', target)
  host.devices.revoke(paired.deviceId)
  assert.ok(!host.store.devices().some(device => device.push))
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
  await assert.rejects(client.request('send', { ...args, client: 'grok', access: 'confirm' }), error => error.code === 'ceiling')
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

test('a conversation the phone kept resumes from its rev: current at once when nothing changed, only the new changes otherwise', async t => {
  const host = await startHost(t)
  const { client } = await pairedClient(t, host)
  const { conversationId, turnId } = await client.request('send', { workspaceId: 'ws1', text: 'Work', client: 'claude-code', access: 'edits' })
  await host.worker.drain()
  const kept = host.store.snapshot(conversationId)

  // Opened again from what was kept, with nothing new: shown at once, then current without a snapshot.
  let view
  const off = client.followConversation('ws1', conversationId, next => { view = next }, kept)
  assert.equal(view.stale, true)
  assert.deepEqual(view.state, kept)
  await waitFor(() => !view.stale, 'current')
  assert.equal(view.state, kept)
  off()

  // Kept before more work: only what changed is sent, and the result matches the computer.
  host.service.report({ kind: 'engine.item', conversationId, turnId, item: { id: 'i2', kind: 'text', text: 'More.' } })
  client.followConversation('ws1', conversationId, next => { view = next }, kept)
  await waitFor(() => !view.stale && view.state.rev > kept.rev, 'caught up')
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

test('a connected phone with every project hears of a new one at once, and only when something changed', async t => {
  const projects = ['ws1']
  const host = await startHost(t, { projects: () => [...projects] })
  const { client } = await pairedClient(t, host, ['ws1'], { allProjects: true })
  const heard = []
  client.onStatus(status => { if (status.kind === 'online') heard.push(status.grants.projects.map(item => item.id)) })
  heard.length = 0
  host.gateway.projectsChanged()
  projects.push('ws2')
  host.gateway.projectsChanged()
  await waitFor(() => client.connection.grants.projects.length === 2, 'the new project')
  assert.deepEqual(client.connection.grants.projects.map(item => item.name), ['Project ws1', 'Project ws2'])
  assert.deepEqual(heard, [['ws1', 'ws2']])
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

test('pairing and reconnecting run end to end: the wire carries no protocol frame in the clear', async t => {
  const host = await startHost(t)
  const wire = []
  const platform = { ...securePlatform(), WebSocket: tappedWebSocket(wire) }
  const { link } = host.gateway.createPairing(['ws1'])
  assert.equal(parsePairingUrl(host.gateway.createPairing(['ws1']).url).noiseKey, host.identity.noiseKey)
  const paired = await pairWithHost(platform, link, 'Secure phone')
  assert.equal(paired.noiseKey, host.identity.noiseKey)
  assert.equal(host.devices.active(paired.deviceId).keys.noise, Buffer.from(platform.noise.keyPair.publicKey).toString('base64url'))

  const client = new RemoteClient(platform, paired)
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'online')
  const { conversationId } = await client.request('send', { workspaceId: 'ws1', text: 'A secret plan for Project ws1', client: 'claude-code', access: 'edits' })
  let view
  client.followConversation('ws1', conversationId, next => { view = next })
  await waitFor(() => view?.state, 'conversation')

  const frames = wire.map(text => JSON.parse(text))
  assert.ok(frames.length > 6)
  assert.deepEqual([...new Set(frames.map(frame => frame.t))].sort(), ['noise', 'sealed'])
  for (const text of wire) assert.doesNotMatch(text, /secret plan|Project ws1|Secure phone|challenge|welcome/)
})

test('an end-to-end reconnect refuses another device key, and a phone paired in the clear learns the computer’s key', async t => {
  const host = await startHost(t)
  // Paired before end-to-end sessions: it learns the key from its welcome.
  const platform = securePlatform()
  const { link } = host.gateway.createPairing(['ws1'])
  const paired = await pairWithHost({ ...platform, noise: undefined }, { ...link, noiseKey: undefined }, 'Old phone')
  assert.equal(paired.noiseKey, undefined)
  const plain = new RemoteClient(platform, paired)
  const learned = []
  plain.onLearned(update => { if (update.noiseKey) learned.push(update.noiseKey) })
  plain.connect()
  await waitFor(() => plain.connection.kind === 'online', 'online in the clear')
  plain.close()
  assert.deepEqual(learned, [host.identity.noiseKey])

  // Now end to end; the first session records the device's Noise key.
  const secure = new RemoteClient(platform, { ...paired, noiseKey: learned[0] })
  t.after(() => secure.close())
  secure.connect()
  await waitFor(() => secure.connection.kind === 'online', 'online end to end')
  secure.close()
  assert.equal(host.devices.active(paired.deviceId).keys.noise, Buffer.from(platform.noise.keyPair.publicKey).toString('base64url'))

  // The same device signature from a different Noise key is refused.
  const impostor = new RemoteClient({ ...platform, noise: { crypto: nodeNoiseCrypto, keyPair: nodeNoiseCrypto.generateKeyPair() } }, { ...paired, noiseKey: learned[0] })
  t.after(() => impostor.close())
  impostor.connect()
  await waitFor(() => impostor.connection.kind === 'unpaired', 'refused')

  // A phone that expects another computer's key never opens the session.
  const wrongHost = new RemoteClient(platform, { ...paired, noiseKey: Buffer.from(nodeNoiseCrypto.generateKeyPair().publicKey).toString('base64url') })
  t.after(() => wrongHost.close())
  wrongHost.connect()
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.notEqual(wrongHost.connection.kind, 'online')
})

test('an end-to-end pairing needs the code’s secret, and a sealed session refuses frames in the clear', async t => {
  const host = await startHost(t)
  const { link } = host.gateway.createPairing(['ws1'])
  const wrong = Buffer.alloc(32, 7).toString('base64url')
  await assert.rejects(pairWithHost(securePlatform(), { ...link, secret: wrong }, 'Phone'), error => error.code === 'unauthenticated')
  // A code whose computer key is not this computer's is refused by the phone.
  const { link: other } = host.gateway.createPairing(['ws1'])
  await assert.rejects(pairWithHost(securePlatform(), { ...other, noiseKey: Buffer.from(nodeNoiseCrypto.generateKeyPair().publicKey).toString('base64url') }, 'Phone'))
  assert.equal(host.devices.list().length, 0)

  const paired = await pairWithHost(securePlatform(), host.gateway.createPairing(['ws1']).link, 'Phone')
  assert.ok(paired.noiseKey)
  const socket = new WebSocketImpl(host.gateway.routes[0])
  await new Promise(resolve => { socket.onopen = resolve })
  const closed = new Promise(resolve => { socket.onclose = event => resolve(event.code) })
  socket.send(JSON.stringify({ t: 'noise', p: 'IK', m: 'AAAA' }))
  assert.equal(await closed, 4003)
})

test('through a relay only: the phone pairs, works and reconnects end to end; the relay forwards what it cannot read', async t => {
  const { startNodeRelay } = await import('../../relay/src/node.ts')
  const relay = await startNodeRelay({ port: 0, host: '127.0.0.1' })
  t.after(() => relay.close())
  const host = await startHost(t)
  await host.gateway.stop()
  // No direct address at all: like a computer behind a router, reached from cellular.
  const gateway = new RemoteGateway({ ...host.gateway.options, addresses: [], relay: relay.url })
  await gateway.start()
  t.after(() => gateway.stop())
  await waitFor(() => gateway.relayState.kind === 'online', 'linked to the relay')
  assert.deepEqual(gateway.routes, [`${relay.url}/v1/connect/${host.identity.id}`])

  const wire = []
  const platform = { ...securePlatform(), WebSocket: tappedWebSocket(wire) }
  const { link } = gateway.createPairing(['ws1'])
  const paired = await pairWithHost(platform, link, 'Cellular phone')
  const client = new RemoteClient(platform, paired)
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'online through the relay')
  const { conversationId } = await client.request('send', { workspaceId: 'ws1', text: 'Private words about Project ws1', client: 'claude-code', access: 'edits' })
  let view
  client.followConversation('ws1', conversationId, next => { view = next })
  await waitFor(() => view?.state, 'conversation through the relay')
  for (const text of wire) assert.doesNotMatch(text, /Private words|Project ws1|Cellular phone/)

  // The relay restarts on the same port; both sides come back on their own.
  const usage = relay.relay.usage()[host.identity.id]
  assert.ok(usage.framesIn > 3 && usage.framesOut > 3)
  await relay.close()
  await waitFor(() => client.connection.kind !== 'online', 'offline while the relay is down')
  const again = await startNodeRelay({ port: relay.port, host: '127.0.0.1' })
  t.after(() => again.close())
  await waitFor(() => client.connection.kind === 'online', 'back online', 60_000)
  assert.equal((await client.request('conversation.read', { workspaceId: 'ws1', conversationId }).catch(error => error)).code !== 'unavailable', true)

  // A phone that would speak in the clear is refused by the relay.
  const plain = new RemoteClient({ ...devicePlatform() }, { ...paired, noiseKey: undefined })
  t.after(() => plain.close())
  plain.connect()
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.notEqual(plain.connection.kind, 'online')
})

test('a phone falls through a dead direct route to the relay at once, and learns the relay when it is added', async t => {
  const { startNodeRelay } = await import('../../relay/src/node.ts')
  const relay = await startNodeRelay({ port: 0, host: '127.0.0.1' })
  t.after(() => relay.close())
  const host = await startHost(t)
  const { link } = host.gateway.createPairing(['ws1'])
  const platform = securePlatform()
  const paired = await pairWithHost(platform, link, 'Phone')
  assert.equal(paired.routes.length, 1)

  // The computer turns the relay on: a connected phone learns the new route.
  const options = host.gateway.options
  await host.gateway.stop()
  const gateway = new RemoteGateway({ ...options, port: 0, relay: relay.url })
  await gateway.start()
  t.after(() => gateway.stop())
  await waitFor(() => gateway.relayState.kind === 'online', 'linked')
  const learned = []
  const client = new RemoteClient(platform, { ...paired, routes: gateway.routes.slice(0, 1) })
  client.onLearned(update => learned.push(update))
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'online directly')
  assert.deepEqual(learned.at(-1).routes, gateway.routes)
  client.close()

  // Off home wifi: the direct address is gone, and the relay answers next, without a backoff.
  const away = new RemoteClient(platform, { ...paired, routes: ['ws://127.0.0.1:1', gateway.routes.at(-1)] })
  t.after(() => away.close())
  const started = Date.now()
  away.connect()
  await waitFor(() => away.connection.kind === 'online', 'online through the relay', 5000)
  assert.equal(away.connection.route, gateway.routes.at(-1))
  assert.ok(Date.now() - started < 3000)
})

test('the list carries each conversation’s rev, a refused one is named, and a slow catch-up reaches the log as times and words only', async t => {
  const host = await startHost(t)
  const { client } = await pairedClient(t, host)
  const { conversationId } = await client.request('send', { workspaceId: 'ws1', text: 'Work', client: 'claude-code', access: 'edits' })
  await host.worker.drain()
  let feed, gone
  client.followFeed(view => { feed = view })
  await waitFor(() => feed.conversations[0]?.rev === host.store.rev(conversationId), 'its rev')
  client.followConversation('ws1', 'nothing-here', view => { gone = view })
  await waitFor(() => gone.refused?.code === 'not-found', 'the refusal')
  const said = []
  t.mock.method(console, 'info', (...args) => said.push(args.join(' ')))
  await client.request('connection.report', { waitedMs: 6100, trail: [[-20, 'open'], [3000, 'ask-again'], [6100, 'current']] })
  assert.deepEqual(said, ['[remote] a phone showed an old conversation for 6.1 s: -0.0 open, 3.0 ask-again, 6.1 current'])
  await assert.rejects(client.request('connection.report', { waitedMs: 1, trail: [[0, 'my secret\nline']] }), { code: 'invalid' })
  assert.equal(said.length, 1)
})

test('a relay link that stops answering is replaced', async t => {
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong: false })
  t.after(() => relay.close())
  await new Promise(resolve => relay.once('listening', resolve))
  let links = 0
  relay.on('connection', () => { links++ })
  const host = await startHost(t)
  const link = new RelayLink({ url: `ws://127.0.0.1:${relay.address().port}`, identity: host.identity, accept() {}, pingMs: 30 })
  t.after(() => link.stop())
  link.start()
  await waitFor(() => links === 2, 'a second link', 5000)
})

/** A finished conversation of `turns` turns, each with `steps` steps whose output is `size` characters. */
async function longConversation(host, turns, steps, size) {
  const conversationId = 'conv_long'
  const by = { kind: 'desktop' }
  const commit = changes => host.store.transaction(() => host.store.appendChanges(conversationId, changes, 1))
  const summary = { id: conversationId, workspaceId: 'ws1', title: 'Long', client: 'claude-code', status: 'idle', updatedAt: 1, createdAt: 1 }
  commit([{ kind: 'conversation.created', summary }])
  for (let t = 1; t <= turns; t++) commit([
    { kind: 'turn.started', turnId: `t${t}`, at: t, by, commandId: `c${t}`, request: { text: `Question ${t}` }, route: { client: 'claude-code' }, effective: 'edits' },
    ...Array.from({ length: steps }, (_, s) => ({ kind: 'item.settled', turnId: `t${t}`, item: { id: `t${t}-s${s}`, kind: 'tool', text: 'Bash', tool: { name: 'Bash', output: `${t}.${s} `.padEnd(size, 'é') } } })),
    { kind: 'turn.ended', turnId: `t${t}`, at: t, outcome: 'completed', answer: `Answer ${t}` },
  ])
  return conversationId
}

test('a conversation far larger than a frame opens with its latest turns, loads the rest page by page, and only changes are sent again', async t => {
  const host = await startHost(t)
  const conversationId = await longConversation(host, 240, 10, 3500)
  const whole = host.store.snapshot(conversationId)
  assert.ok(Buffer.byteLength(JSON.stringify(whole)) > 13_000_000)
  const wire = []
  const { client, paired, platform } = await pairedClient(t, host, ['ws1'], undefined, { ...securePlatform(), WebSocket: tappedWebSocket(wire) })
  const sent = () => wire.reduce((sum, frame) => sum + frame.length, 0)
  let view, feed
  client.followFeed(next => { feed = next })
  await waitFor(() => feed && !feed.stale, 'the list')
  let before = sent()
  const off = client.followConversation('ws1', conversationId, next => { view = next })
  await waitFor(() => !view.stale, 'the latest turns')
  assert.ok(sent() - before < 700_000, `${sent() - before} bytes to open`)
  assert.equal(view.state.turns.at(-1).id, 't240')
  assert.equal(view.state.turns.length + view.state.earlier, 240)

  await client.loadEarlier(conversationId, state => !state.earlier)
  assert.deepEqual(view.state, whole)
  off()

  // Later: the phone has it all, and hears only what is new.
  const kept = view.state
  host.store.appendChanges(conversationId, [{ kind: 'conversation.updated', patch: { title: 'Longer' } }], 2)
  client.close()
  const later = new RemoteClient(platform, paired)
  t.after(() => later.close())
  later.connect()
  await waitFor(() => later.connection.kind === 'online', 'online again')
  before = sent()
  later.followConversation('ws1', conversationId, next => { view = next }, kept)
  await waitFor(() => !view.stale, 'caught up')
  assert.ok(sent() - before < 3000, `${sent() - before} bytes to catch up`)
  assert.deepEqual(view.state, host.store.snapshot(conversationId))
})

test('one huge turn comes without what its older steps read and wrote; a step is read whole when opened', async t => {
  const host = await startHost(t)
  const conversationId = await longConversation(host, 1, 1200, 4000)
  const { client } = await pairedClient(t, host)
  let view
  client.followConversation('ws1', conversationId, next => { view = next })
  await waitFor(() => !view.stale, 'the turn')
  const [turn] = view.state.turns
  assert.equal(turn.items.length, 1200)
  assert.ok(Buffer.byteLength(JSON.stringify(view.state)) < 500_000)
  assert.equal(turn.items[0].cut, true)
  assert.equal(turn.items.at(-1).cut, undefined)
  await client.loadItem(conversationId, 't1', 't1-s0')
  assert.deepEqual(view.state.turns[0].items[0], host.store.item(conversationId, 't1', 't1-s0'))
})

test('a phone from before pages gets as much of a long conversation as fits, and one without the project gets none', async t => {
  const host = await startHost(t)
  const conversationId = await longConversation(host, 60, 40, 3500)
  const platform = devicePlatform()
  // An older app says nothing of pages.
  class Older extends WebSocketImpl { send(data) { super.send(data.replace('"capabilities":["pages"]', '"capabilities":[]')) } }
  const { client } = await pairedClient(t, host, ['ws1'], undefined, { ...platform, WebSocket: Older })
  let view
  client.followConversation('ws1', conversationId, next => { view = next })
  await waitFor(() => !view.stale, 'what fits')
  const size = Buffer.byteLength(JSON.stringify(view.state))
  assert.ok(size > 3_000_000 && size < 8 * 1024 * 1024, String(size))
  const other = await pairedClient(t, host, ['ws2'])
  for (const [op, args] of [['conversation.earlier', { before: 't9' }], ['conversation.item', { turnId: 't1', itemId: 't1-s0' }]]) {
    await assert.rejects(other.client.request(op, { conversationId, ...args }), { code: 'forbidden' })
  }
})

test('after megabytes of changes the phone gets the latest turns and keeps the older ones it has', async t => {
  const host = await startHost(t)
  const conversationId = await longConversation(host, 12, 20, 3500)
  const kept = host.store.snapshot(conversationId)
  // The last turn is worked on again at length, over and over.
  for (let round = 0; round < 60; round++) {
    host.store.appendChanges(conversationId, Array.from({ length: 10 }, (_, s) => ({ kind: 'item.settled', turnId: 't12', item: { id: `more-${s}`, kind: 'text', text: `${round} `.padEnd(6000, 'x') } })), 2)
  }
  const { client } = await pairedClient(t, host)
  const frames = []
  let view
  client.followConversation('ws1', conversationId, next => { view = next; frames.push(next) }, kept)
  await waitFor(() => !view.stale, 'caught up')
  assert.deepEqual(view.state, host.store.snapshot(conversationId))
  assert.equal(view.state.turns[0], kept.turns[0], 'the older turn is the phone’s own copy')
})

test('a frame the phone cannot take is skipped and the session goes on; a broken one is made again, never unpaired', async t => {
  const host = await startHost(t)
  const { client } = await pairedClient(t, host, ['ws1'], undefined, securePlatform())
  const kinds = []
  client.onStatus(status => kinds.push(status.kind))
  const [connection] = host.gateway.connections
  host.gateway.write(connection, JSON.stringify({ t: 'pong', at: 'x'.repeat(9 * 1024 * 1024) }))
  assert.deepEqual(await client.request('conversations.list', { workspaceId: 'ws1' }), [])
  assert.deepEqual(kinds, ['online'])

  connection.socket.send(JSON.stringify({ t: 'sealed', m: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }))
  await waitFor(() => kinds.length > 1 && client.connection.kind === 'online', 'connected again')
  assert.ok(!kinds.includes('unpaired'))
})
