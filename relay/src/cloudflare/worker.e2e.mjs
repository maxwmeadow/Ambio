// The Cloudflare relay end to end, in Cloudflare's own runtime (workerd,
// through wrangler): a real gateway links out to it and a phone pairs, works,
// sees the computer go and come back, all through the Durable Object.
// Run: npm run test:cloudflare (in relay/). Not in the main suite: it needs
// relay/'s own dependencies. RELAY_URL=wss://… runs it against a deployed
// relay instead.
import assert from 'node:assert/strict'
import { createHmac, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { unstable_startWorker } from 'wrangler'
import { WebSocket as WsClient } from 'ws'
import { HostStore } from '../../../host/store/hostStore.ts'
import { ConversationService } from '../../../host/conversations/conversationService.ts'
import { EffectWorker } from '../../../host/effects/effectWorker.ts'
import { AuditLog } from '../../../host/remote/audit.ts'
import { RemoteCommands } from '../../../host/remote/commands.ts'
import { DeviceRegistry } from '../../../host/remote/devices.ts'
import { HostIdentity } from '../../../host/remote/identity.ts'
import { RemoteGateway } from '../../../host/remote/gateway.ts'
import { nodeNoiseCrypto } from '../../../host/remote/noiseCrypto.ts'
import { RemoteClient, pairWithHost } from '../../../src/shared/remote/client/remoteClient.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const WebSocketImpl = globalThis.WebSocket ?? WsClient

function phone() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    WebSocket: WebSocketImpl,
    devicePublicKey: publicKey.export({ format: 'jwk' }).x,
    sign: async message => sign(null, Buffer.from(message), privateKey).toString('base64url'),
    verify: async (key, message, signature) => verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
    hmacSha256: async (key, message) => createHmac('sha256', key).update(message).digest('base64url'),
    newId: () => randomUUID(),
    noise: { crypto: nodeNoiseCrypto, keyPair: nodeNoiseCrypto.generateKeyPair() },
  }
}

async function waitFor(check, what, ms = 10_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.fail(`Timed out waiting for ${what}`)
}

test('a phone reaches the computer through the Cloudflare relay alone', { timeout: 120_000 }, async t => {
  let relayUrl = process.env.RELAY_URL?.replace(/\/+$/, '')
  if (!relayUrl) {
    const worker = await unstable_startWorker({ config: path.join(here, '..', '..', 'wrangler.jsonc'), dev: { server: { port: 0 }, inspector: false, persist: false } })
    t.after(() => worker.dispose())
    relayUrl = (await worker.url).origin.replace(/^http/, 'ws')
  }
  assert.equal(await (await fetch(`${relayUrl.replace(/^ws/, 'http')}/health`)).text(), 'ok')

  const store = new HostStore(':memory:')
  const service = new ConversationService(store)
  const effects = new EffectWorker(service, {
    'save-work-order': async () => ({ status: 'done', result: { messageId: 'm' } }),
    launch: async () => ({ status: 'done' }),
    stop: async () => ({ status: 'done' }),
    decide: async () => ({ status: 'done' }),
  })
  const devices = new DeviceRegistry(store)
  const auditDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-cf-relay-'))
  const commands = new RemoteCommands(service, new AuditLog(auditDir), devices.grantsFor)
  const identity = await HostIdentity.load(store, { seal: async text => text, open: async text => text })
  const options = { service, commands, devices, identity, hostName: 'Cloud PC', projectName: id => `Project ${id}`, addresses: [], relay: relayUrl }
  let gateway = new RemoteGateway(options)
  await gateway.start()
  t.after(async () => { effects.close(); await gateway.stop(); store.close(); fs.rmSync(auditDir, { recursive: true, force: true }) })
  await waitFor(() => gateway.relayState.kind === 'online', 'the computer signed in to the relay')

  // A phone pairs and works through the relay.
  const platform = phone()
  const paired = await pairWithHost(platform, gateway.createPairing(['ws1']).link, 'Cellular phone')
  const client = new RemoteClient(platform, paired)
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'the phone online through the relay')
  const { conversationId } = await client.request('send', { workspaceId: 'ws1', text: 'Hello from cellular', client: 'claude-code', access: 'edits' })
  let view
  client.followConversation('ws1', conversationId, next => { view = next })
  await waitFor(() => view?.state, 'the conversation through the relay')

  // A large frame crosses in parts: a long message's snapshot.
  const long = 'x'.repeat(200_000)
  const answer = await client.request('send', { workspaceId: 'ws1', conversationId, text: long, client: 'claude-code', access: 'edits' }).catch(error => error)
  // Whatever the computer decides about it, the answer came back across the relay.
  assert.notEqual(answer?.code, 'unavailable', String(answer?.message))

  // An impostor cannot take the computer's place.
  const impostor = new WsClient(`${relayUrl}/v1/host/${identity.id}`)
  const challenge = await new Promise(resolve => impostor.once('message', data => resolve(JSON.parse(String(data)))))
  const other = generateKeyPairSync('ed25519')
  const refused = new Promise(resolve => impostor.once('close', code => resolve(code)))
  impostor.send(JSON.stringify({ t: 'auth', key: other.publicKey.export({ format: 'jwk' }).x, signature: sign(null, Buffer.from(`ambio-relay-host:1:${identity.id}:${challenge.nonce}`), other.privateKey).toString('base64url') }))
  assert.equal(await refused, 4401)
  assert.equal(client.connection.kind, 'online')

  // The computer goes away and comes back; the phone follows.
  await gateway.stop()
  await waitFor(() => client.connection.kind !== 'online', 'the phone told the computer left')
  gateway = new RemoteGateway(options)
  await gateway.start()
  await waitFor(() => client.connection.kind === 'online', 'the phone back online', 60_000)
})
