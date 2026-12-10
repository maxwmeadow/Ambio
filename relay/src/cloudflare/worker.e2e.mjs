// The Cloudflare relay end to end, in Cloudflare's own runtime (workerd,
// through wrangler): a real gateway links out to it and a phone pairs, works,
// sees the computer go and come back, all through the Durable Object.
// Run: npm run test:cloudflare (in relay/). Not in the main suite: it needs
// relay/'s own dependencies. RELAY_URL=wss://… checks a deployed relay
// instead: what can be checked without a real Sign in with Apple.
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

// A stand-in for Apple's signing key: the local relay is told to trust it (APPLE_JWKS).
const apple = generateKeyPairSync('rsa', { modulusLength: 2048 })
const appleJwks = JSON.stringify({ keys: [{ ...apple.publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' }] })
function appleToken(sub, aud = 'com.maxwmeadow.ambio.dev') {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const body = `${part({ alg: 'RS256', kid: 'test-key' })}.${part({ iss: 'https://appleid.apple.com', aud, sub, exp: Math.floor(Date.now() / 1000) + 600, iat: Math.floor(Date.now() / 1000) })}`
  return `${body}.${sign('sha256', Buffer.from(body), apple.privateKey).toString('base64url')}`
}

/** The relay: deployed (RELAY_URL, accounts as configured there) or a local one in workerd with test settings. */
async function startRelay(t, vars = {}) {
  const deployed = process.env.RELAY_URL?.replace(/\/+$/, '')
  if (deployed) return deployed
  const bindings = Object.fromEntries(Object.entries({ ACCOUNT_SECRET: 'test-secret-that-is-long-enough-0123456789', APPLE_JWKS: appleJwks, ...vars }).map(([name, value]) => [name, { type: name === 'ACCOUNT_SECRET' ? 'secret_text' : 'plain_text', value }]))
  const worker = await unstable_startWorker({ config: path.join(here, '..', '..', 'wrangler.jsonc'), bindings, dev: { server: { port: 0 }, inspector: false, persist: false } })
  t.after(() => worker.dispose())
  return (await worker.url).origin.replace(/^http/, 'ws')
}

/** Signs in with Apple at the relay; returns the account token. */
async function signIn(relayUrl, sub = `user-${randomUUID()}`) {
  const response = await fetch(`${relayUrl.replace(/^ws/, 'http')}/v1/account/apple`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identityToken: appleToken(sub) }) })
  assert.equal(response.status, 200, await response.clone().text())
  return response.json()
}

/** A phone platform that adds its account token to relay routes, as the app does. */
const withToken = (platform, token) => ({ ...platform, routeUrl: route => (route.includes('/v1/connect/') && token ? `${route}?token=${encodeURIComponent(token)}` : route) })

async function startComputer(t, relayUrl) {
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
  const computer = { gateway: new RemoteGateway(options), options, identity }
  await computer.gateway.start()
  t.after(async () => { effects.close(); await computer.gateway.stop(); store.close(); fs.rmSync(auditDir, { recursive: true, force: true }) })
  await waitFor(() => computer.gateway.relayState.kind === 'online', 'the computer signed in to the relay')
  return computer
}

test('a deployed relay links the computer, refuses a phone without an account and any token it did not issue', { timeout: 120_000, skip: !process.env.RELAY_URL }, async t => {
  const relayUrl = process.env.RELAY_URL.replace(/\/+$/, '')
  const http = relayUrl.replace(/^ws/, 'http')
  assert.equal(await (await fetch(`${http}/health`)).text(), 'ok')
  const { gateway } = await startComputer(t, relayUrl)
  await assert.rejects(pairWithHost(phone(), gateway.createPairing(['ws1']).link, 'Phone'), error => error.code === 'account-required')
  await assert.rejects(pairWithHost(withToken(phone(), 'v1.forged.token'), gateway.createPairing(['ws1']).link, 'Phone'), error => error.code === 'account-required')
  assert.equal((await fetch(`${http}/v1/account/apple`, { method: 'POST', body: JSON.stringify({ identityToken: appleToken('someone') }) })).status, 401)
  assert.equal((await fetch(`${http}/v1/account`, { headers: { Authorization: 'Bearer v1.forged.token' } })).status, 401)
})

test('a phone reaches the computer through the Cloudflare relay alone', { timeout: 120_000, skip: !!process.env.RELAY_URL }, async t => {
  const relayUrl = await startRelay(t)
  assert.equal(await (await fetch(`${relayUrl.replace(/^ws/, 'http')}/health`)).text(), 'ok')
  const computer = await startComputer(t, relayUrl)
  const { options, identity } = computer
  let gateway = computer.gateway

  // Without an account the hosted relay refuses the phone, and says why.
  await assert.rejects(pairWithHost(phone(), gateway.createPairing(['ws1']).link, 'Phone'), error => error.code === 'account-required')

  // A phone signed in pairs and works through the relay.
  const { token, account } = await signIn(relayUrl)
  assert.equal(account.allowed, true)
  assert.equal(account.used, 0)
  const platform = withToken(phone(), token)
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
  t.after(() => gateway.stop())
  await waitFor(() => client.connection.kind === 'online', 'the phone back online', 60_000)
})

test('sign-in is checked, and an account past its free allowance is cut off with a reason', { timeout: 120_000, skip: !!process.env.RELAY_URL }, async t => {
  const relayUrl = await startRelay(t, { TRIAL_BYTES: '150000', FLUSH_SECONDS: '1' })
  const http = relayUrl.replace(/^ws/, 'http')
  // A token for another app, or none, is refused.
  const wrongApp = await fetch(`${http}/v1/account/apple`, { method: 'POST', body: JSON.stringify({ identityToken: appleToken('someone', 'com.example.other') }) })
  assert.equal(wrongApp.status, 401)
  assert.equal((await fetch(`${http}/v1/account`)).status, 401)
  // Signing in again is the same account.
  const sub = `user-${randomUUID()}`
  const first = await signIn(relayUrl, sub)
  const again = await signIn(relayUrl, sub)
  assert.equal(again.account.id, first.account.id)

  const { gateway } = await startComputer(t, relayUrl)
  const platform = withToken(phone(), first.token)
  const paired = await pairWithHost(platform, gateway.createPairing(['ws1']).link, 'Phone')
  const client = new RemoteClient(platform, paired)
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'online')
  const { conversationId } = await client.request('send', { workspaceId: 'ws1', text: 'Hi', client: 'claude-code', access: 'edits' })
  await client.request('send', { workspaceId: 'ws1', conversationId, text: 'y'.repeat(200_000), client: 'claude-code', access: 'edits' }).catch(() => {})
  await waitFor(() => client.connection.kind === 'offline' && client.connection.error?.code === 'allowance-used', 'cut off at the allowance', 30_000)
  const status = await (await fetch(`${http}/v1/account`, { headers: { Authorization: `Bearer ${first.token}` } })).json()
  assert.equal(status.allowed, false)
  assert.equal(status.reason, 'allowance')
  assert.ok(status.used >= 150000)
})

test('past the daily spending limit, new sessions are refused until tomorrow', { timeout: 120_000, skip: !!process.env.RELAY_URL }, async t => {
  const relayUrl = await startRelay(t, { DAILY_FRAME_LIMIT: '3', FLUSH_SECONDS: '1' })
  const { gateway } = await startComputer(t, relayUrl)
  const { token } = await signIn(relayUrl)
  const platform = withToken(phone(), token)
  const paired = await pairWithHost(platform, gateway.createPairing(['ws1']).link, 'Phone')
  // Pairing alone sent more than three frames; once counted, the relay is closed for the day.
  await new Promise(resolve => setTimeout(resolve, 1500))
  const client = new RemoteClient(platform, paired)
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'offline' && client.connection.error?.code === 'relay-busy', 'refused at the limit', 30_000)
})

test('a subscription bought in the app lifts the allowance, renews and ends by Apple’s word only', { timeout: 120_000, skip: !!process.env.RELAY_URL }, async t => {
  const { createPrivateKey } = await import('node:crypto')
  const chain = JSON.parse(fs.readFileSync(path.join(here, 'testdata', 'appstore-test-chain.json'), 'utf8'))
  const product = 'com.maxwmeadow.ambio.relay.monthly'
  const relayUrl = await startRelay(t, { TRIAL_BYTES: '1', APPSTORE_TEST_ROOT: chain.root, SUBSCRIPTION_PRODUCTS: product })
  const http = relayUrl.replace(/^ws/, 'http')
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const signed = payload => {
    const body = `${part({ alg: 'ES256', x5c: [chain.leaf, chain.intermediate, chain.root] })}.${part(payload)}`
    return `${body}.${sign('sha256', Buffer.from(body), { key: createPrivateKey(chain.leafKey), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  }
  const { token, account } = await signIn(relayUrl)
  const other = await signIn(relayUrl)
  const post = (route, body, auth = token) => fetch(`${http}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body) })
  const transaction = (extra = {}) => signed({ bundleId: 'com.maxwmeadow.ambio.dev', productId: product, originalTransactionId: '1000', transactionId: '1001', appAccountToken: account.appAccountToken, expiresDate: Date.now() + 30 * 86_400_000, signedDate: Date.now(), environment: 'Sandbox', ...extra })

  // Someone else's purchase, another product, or a forgery is refused.
  assert.equal((await post('/v1/account/subscription', { transaction: transaction() }, other.token)).status, 403)
  assert.equal((await post('/v1/account/subscription', { transaction: transaction({ productId: 'something.else' }) })).status, 400)
  const forged = transaction().split('.')
  assert.equal((await post('/v1/account/subscription', { transaction: `${forged[0]}.${part({ productId: product })}.${forged[2]}` })).status, 400)

  const bought = await (await post('/v1/account/subscription', { transaction: transaction() })).json()
  assert.equal(bought.subscribed, true)
  assert.equal(bought.allowed, true)

  // Apple's notification of a refund ends it, even without the app.
  const refund = await post('/v1/appstore/notifications', { signedPayload: signed({ notificationType: 'REFUND', data: { bundleId: 'com.maxwmeadow.ambio.dev', signedTransactionInfo: transaction({ revocationDate: Date.now() - 1000, signedDate: Date.now() + 5 }) } }) }, null)
  assert.equal(refund.status, 200)
  const after = await (await fetch(`${http}/v1/account`, { headers: { Authorization: `Bearer ${token}` } })).json()
  assert.equal(after.subscribed, false)
  // An older transaction arriving late does not bring it back.
  const late = await (await post('/v1/account/subscription', { transaction: transaction({ signedDate: Date.now() - 60_000 }) })).json()
  assert.equal(late.subscribed, false)
  // A notification not signed by Apple is refused.
  assert.equal((await post('/v1/appstore/notifications', { signedPayload: 'a.b.c' }, null)).status, 400)
})
