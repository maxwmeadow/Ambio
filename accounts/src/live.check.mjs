// A check of the deployed services, end to end, with the desktop's own code:
// the computer signs in to accounts.useambio.com through the browser (someone
// signs in and approves there), goes online on relay.useambio.com with its
// entitlement, and a phone on the same account pairs and talks to it through
// the relay. Signs out at the end. Run in accounts/: npm run check:live
import assert from 'node:assert/strict'
import { createHmac, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { WebSocket as WsClient } from 'ws'
import { ConversationService } from '../../host/conversations/conversationService.ts'
import { EffectWorker } from '../../host/effects/effectWorker.ts'
import { AmbioAccount } from '../../host/remote/ambioAccount.ts'
import { AuditLog } from '../../host/remote/audit.ts'
import { RemoteCommands } from '../../host/remote/commands.ts'
import { DeviceRegistry } from '../../host/remote/devices.ts'
import { RemoteGateway } from '../../host/remote/gateway.ts'
import { HostIdentity } from '../../host/remote/identity.ts'
import { nodeNoiseCrypto } from '../../host/remote/noiseCrypto.ts'
import { HostStore } from '../../host/store/hostStore.ts'
import { HOSTED_RELAY } from '../../src/shared/remote/accounts.ts'
import { RemoteClient, pairWithHost } from '../../src/shared/remote/client/remoteClient.ts'

const passthrough = { seal: async text => text, open: async text => text }

async function waitFor(check, what, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.fail(`Timed out waiting for ${what}`)
}

test('the deployed accounts service and relay connect a computer and a phone on one account', { timeout: 15 * 60_000 }, async t => {
  // Cleanup runs last-in, first-out, each step on its own: the store closes after everything that writes to it.
  const cleanup = []
  t.after(async () => {
    for (const step of cleanup.reverse()) await Promise.resolve().then(step).catch(error => console.error('Cleanup:', error))
  })
  const store = new HostStore(':memory:')
  cleanup.push(() => store.close())
  const account = new AmbioAccount({ store, vault: passthrough, openUrl: url => console.log(`\nSign in and approve: ${url}\n`) })
  await account.open()
  await account.signIn()
  await waitFor(() => account.view().signedIn, 'the sign-in to be approved in the browser', 10 * 60_000)
  cleanup.push(async () => { await account.signOut(); account.close() })
  assert.ok(await account.entitlement(), 'an entitlement for the relay')
  const view = account.view()
  console.log(`Signed in as ${view.email}, plan ${view.plan}${view.trialEnds ? `, trial until ${new Date(view.trialEnds).toDateString()}` : ''}.`)

  // The computer on the hosted relay, with its entitlement.
  const service = new ConversationService(store)
  const effects = new EffectWorker(service, { 'save-work-order': async () => ({ status: 'done', result: { messageId: 'm' } }), launch: async () => ({ status: 'done' }), stop: async () => ({ status: 'done' }), decide: async () => ({ status: 'done' }) })
  const devices = new DeviceRegistry(store)
  const auditDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-live-'))
  const identity = await HostIdentity.load(store, passthrough)
  const gateway = new RemoteGateway({ service, commands: new RemoteCommands(service, new AuditLog(auditDir), devices.grantsFor), devices, identity, hostName: 'Live check', projectName: id => `Project ${id}`, addresses: [], relay: HOSTED_RELAY, relayToken: () => account.entitlement() })
  await gateway.start()
  cleanup.push(async () => { await gateway.stop(); effects.close(); fs.rmSync(auditDir, { recursive: true, force: true }) })
  await waitFor(() => gateway.relayState.kind === 'online', `the computer online on ${HOSTED_RELAY}`, 30_000)

  // A phone on the same account pairs and works through the relay alone.
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  let token = await account.entitlement()
  const platform = {
    WebSocket: globalThis.WebSocket ?? WsClient,
    devicePublicKey: publicKey.export({ format: 'jwk' }).x,
    sign: async message => sign(null, Buffer.from(message), privateKey).toString('base64url'),
    verify: async (key, message, signature) => verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
    hmacSha256: async (key, message) => createHmac('sha256', key).update(message).digest('base64url'),
    newId: () => randomUUID(),
    noise: { crypto: nodeNoiseCrypto, keyPair: nodeNoiseCrypto.generateKeyPair() },
    routeUrl: route => (route.includes('/v1/connect/') && token ? `${route}?token=${encodeURIComponent(token)}` : route),
  }
  const paired = await pairWithHost(platform, gateway.createPairing(['ws1']).link, 'Live check phone')
  const client = new RemoteClient(platform, { ...paired, routes: paired.routes.filter(route => route.startsWith(HOSTED_RELAY)) })
  cleanup.push(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'the phone online through the relay', 30_000)
  const { conversationId } = await client.request('send', { workspaceId: 'ws1', text: 'Hello through the hosted relay', client: 'claude-code', access: 'edits' })
  let conversation
  client.followConversation('ws1', conversationId, next => { conversation = next })
  await waitFor(() => conversation?.state, 'the conversation through the relay', 30_000)
  token = undefined
  console.log('The computer and the phone talked through the hosted relay.')
})
