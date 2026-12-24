// The accounts service and the hosted relay together, in workerd: sign-in
// on the phone (Apple) and the computer (the browser device flow with an
// email code), entitlement tokens at the relay, the monthly allowance,
// App Store purchases and notifications, Paddle checkout and webhooks,
// linking sign-ins, switching accounts on the sign-in page, and the admin
// page. Run in accounts/:
//   npm run test:cloudflare
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { unstable_startWorker } from 'wrangler'
import { WebSocket as WsClient } from 'ws'
import { HostStore } from '../../host/store/hostStore.ts'
import { ConversationService } from '../../host/conversations/conversationService.ts'
import { EffectWorker } from '../../host/effects/effectWorker.ts'
import { AuditLog } from '../../host/remote/audit.ts'
import { RemoteCommands } from '../../host/remote/commands.ts'
import { DeviceRegistry } from '../../host/remote/devices.ts'
import { HostIdentity } from '../../host/remote/identity.ts'
import { RemoteGateway } from '../../host/remote/gateway.ts'
import { nodeNoiseCrypto } from '../../host/remote/noiseCrypto.ts'
import { RemoteClient, pairWithHost } from '../../src/shared/remote/client/remoteClient.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const accountsDir = path.join(here, '..')
const relayDir = path.join(here, '..', '..', 'relay')
const WebSocketImpl = globalThis.WebSocket ?? WsClient
const PRO_MONTHLY = 'com.maxwmeadow.ambio.pro.monthly'
const BUNDLE = 'com.maxwmeadow.ambio.dev'

const entitlementKeys = generateKeyPairSync('ed25519')
const ENTITLEMENT_KEY = entitlementKeys.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url')
const ENTITLEMENT_PUBLIC_KEY = entitlementKeys.publicKey.export({ format: 'jwk' }).x
const USAGE_SECRET = 'usage-secret-for-tests-0123456789'

const apple = generateKeyPairSync('rsa', { modulusLength: 2048 })
const appleJwks = JSON.stringify({ keys: [{ ...apple.publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' }] })
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
function appleToken(sub, aud = BUNDLE) {
  const now = Math.floor(Date.now() / 1000)
  const body = `${part({ alg: 'RS256', kid: 'test-key' })}.${part({ iss: 'https://appleid.apple.com', aud, sub, email: `${sub}@privaterelay.appleid.com`, email_verified: true, exp: now + 600, iat: now })}`
  return `${body}.${sign('sha256', Buffer.from(body), apple.privateKey).toString('base64url')}`
}

const chain = JSON.parse(fs.readFileSync(path.join(here, 'testdata', 'appstore-test-chain.json'), 'utf8'))
function appleSigned(payload) {
  const body = `${part({ alg: 'ES256', x5c: [chain.leaf, chain.intermediate, chain.root] })}.${part(payload)}`
  return `${body}.${sign('sha256', Buffer.from(body), { key: createPrivateKey(chain.leafKey), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}

const bindingsOf = vars => Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, { type: 'plain_text', value }]))

let migrated = false
/** The accounts service, with a fresh local database. */
async function startAccounts(t, vars = {}) {
  if (!migrated) {
    fs.rmSync(path.join(accountsDir, '.wrangler', 'state'), { recursive: true, force: true })
    execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['wrangler', 'd1', 'migrations', 'apply', 'ambio-accounts', '--local'], { cwd: accountsDir, stdio: 'pipe', shell: process.platform === 'win32', env: { ...process.env, CI: '1' } })
    migrated = true
  }
  const worker = await unstable_startWorker({
    config: path.join(accountsDir, 'wrangler.jsonc'),
    // Served on its local port, not the production route.
    triggers: [],
    bindings: bindingsOf({ AUTH_SECRET: 'test-auth-secret-0123456789-abcdefghij', ENTITLEMENT_KEY, USAGE_SECRET, APPLE_JWKS: appleJwks, APPSTORE_TEST_ROOT: chain.root, TEST_MODE: '1', BASE_URL: 'http://placeholder', TRIAL_DAYS: '0', ...vars }),
    dev: { server: { port: 0 }, inspector: false, persist: path.join(accountsDir, '.wrangler', 'state') },
  })
  t.after(() => worker.dispose())
  const origin = (await worker.url).origin
  // Better Auth needs to know where it is served: start again with BASE_URL set to the port it got.
  await worker.patchConfig({ bindings: bindingsOf({ AUTH_SECRET: 'test-auth-secret-0123456789-abcdefghij', ENTITLEMENT_KEY, USAGE_SECRET, APPLE_JWKS: appleJwks, APPSTORE_TEST_ROOT: chain.root, TEST_MODE: '1', BASE_URL: origin, TRIAL_DAYS: '0', ...vars }) })
  await worker.ready
  return (await worker.url).origin
}

async function startRelay(t, accounts, vars = {}) {
  const worker = await unstable_startWorker({
    config: path.join(relayDir, 'wrangler.jsonc'),
    bindings: bindingsOf({ ACCOUNTS_URL: accounts, ENTITLEMENT_PUBLIC_KEY, USAGE_SECRET, FLUSH_SECONDS: '1', ...vars }),
    dev: { server: { port: 0 }, inspector: false, persist: false },
  })
  t.after(() => worker.dispose())
  return (await worker.url).origin.replace(/^http/, 'ws')
}

async function waitFor(check, what, ms = 15_000) {
  const until = Date.now() + ms
  for (;;) {
    if (await check()) return
    if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

/** Signs in on the phone with Apple's native token; returns the session token. */
async function phoneSignIn(accounts, sub = `apple-${randomUUID()}`) {
  const response = await fetch(`${accounts}/v1/auth/sign-in/social`, { method: 'POST', headers: { 'content-type': 'application/json', origin: accounts }, body: JSON.stringify({ provider: 'apple', idToken: { token: appleToken(sub) } }) })
  assert.equal(response.status, 200, await response.clone().text())
  const token = response.headers.get('set-auth-token')
  assert.ok(token, 'a bearer session token')
  return token
}

const me = async (accounts, session) => {
  const response = await fetch(`${accounts}/v1/me`, { headers: { authorization: `Bearer ${session}` } })
  assert.equal(response.status, 200, await response.clone().text())
  return response.json()
}

/**
 * Signs in a computer the way the desktop app does: the device flow, approved
 * in a browser session signed in with an email code. Returns its session token.
 */
async function desktopSignIn(accounts, email) {
  const post = (route, body, headers = {}) => fetch(`${accounts}/v1/auth${route}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: accounts, ...headers }, body: JSON.stringify(body) })
  const code = await (await post('/device/code', { client_id: 'ambio-desktop' })).json()
  assert.ok(code.user_code && code.device_code, JSON.stringify(code))
  // The browser: the page, then an email code, then approve.
  const page = await (await fetch(`${accounts}/device?user_code=${code.user_code}`)).text()
  assert.match(page, /Sign in to Ambio/)
  const sent = await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  assert.equal(sent.status, 200, await sent.clone().text())
  const { otp } = await (await fetch(`${accounts}/v1/test/outbox?email=${encodeURIComponent(email)}`)).json()
  const browser = await post('/sign-in/email-otp', { email, otp })
  assert.equal(browser.status, 200, await browser.clone().text())
  const cookie = browser.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const pending = await (await post('/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'ambio-desktop' })).json()
  assert.equal(pending.error, 'authorization_pending')
  // Signed in, the page claims the code for this session, then approves.
  const claimed = await fetch(`${accounts}/v1/auth/device?user_code=${code.user_code}`, { headers: { cookie } })
  assert.equal(claimed.status, 200, await claimed.clone().text())
  const approved = await post('/device/approve', { userCode: code.user_code }, { cookie })
  assert.equal(approved.status, 200, await approved.clone().text())
  // The app polls no faster than the interval it was given.
  await new Promise(resolve => setTimeout(resolve, code.interval * 1000 + 100))
  const granted = await (await post('/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'ambio-desktop' })).json()
  assert.ok(granted.access_token, JSON.stringify(granted))
  return granted.access_token
}

/** A phone: its own keys, and its entitlement token added to relay routes, as the app does. */
function phone(entitlement) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return {
    WebSocket: WebSocketImpl,
    devicePublicKey: publicKey.export({ format: 'jwk' }).x,
    sign: async message => sign(null, Buffer.from(message), privateKey).toString('base64url'),
    verify: async (key, message, signature) => verify(null, Buffer.from(message), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: key }, format: 'jwk' }), Buffer.from(signature, 'base64url')),
    hmacSha256: async (key, message) => createHmac('sha256', key).update(message).digest('base64url'),
    newId: () => randomUUID(),
    noise: { crypto: nodeNoiseCrypto, keyPair: nodeNoiseCrypto.generateKeyPair() },
    routeUrl: route => (route.includes('/v1/connect/') && entitlement.token ? `${route}?token=${encodeURIComponent(entitlement.token)}` : route),
  }
}

async function startComputer(t, relayUrl, token) {
  const store = new HostStore(':memory:')
  const service = new ConversationService(store)
  const effects = new EffectWorker(service, {
    'save-work-order': async () => ({ status: 'done', result: { messageId: 'm' } }),
    launch: async () => ({ status: 'done' }),
    stop: async () => ({ status: 'done' }),
    decide: async () => ({ status: 'done' }),
  })
  const devices = new DeviceRegistry(store)
  const auditDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-accounts-'))
  const commands = new RemoteCommands(service, new AuditLog(auditDir), devices.grantsFor)
  const identity = await HostIdentity.load(store, { seal: async text => text, open: async text => text })
  const gateway = new RemoteGateway({ service, commands, devices, identity, hostName: 'PC', projectName: id => `Project ${id}`, addresses: [], relay: relayUrl, relayToken: token })
  await gateway.start()
  t.after(async () => { effects.close(); await gateway.stop(); store.close(); fs.rmSync(auditDir, { recursive: true, force: true }) })
  // The stand-in agent never ends a turn by itself: this ends it, as an agent finishing would.
  const agentEnds = conversationId => {
    const turnId = service.store.summary(conversationId)?.activeTurnId
    if (turnId) service.report({ kind: 'engine.ended', conversationId, turnId, outcome: 'stopped' })
  }
  return Object.assign(gateway, { agentEnds })
}

test('the desktop and the phone signed in to one account connect over the hosted relay; anyone else is refused', { timeout: 180_000 }, async t => {
  const accounts = await startAccounts(t, { TRIAL_DAYS: '14' })
  const relay = await startRelay(t, accounts)

  // The computer without an account is refused, and told why.
  const unsigned = await startComputer(t, relay, async () => undefined)
  await waitFor(() => unsigned.relayState.kind === 'offline' && unsigned.relayState.code === 4410, 'the computer refused without an account')
  await unsigned.stop()

  // Desktop: the browser device flow with an email code. Phone: Apple. Linked, they are one account.
  const email = `max-${randomUUID()}@example.com`
  const desktop = await desktopSignIn(accounts, email)
  const desktopMe = await me(accounts, desktop)
  // A new account starts with 14 days of Pro, then Free.
  assert.equal(desktopMe.plan, 'pro')
  assert.ok(Math.abs(desktopMe.trialEnds - (Date.now() + 14 * 86_400_000)) < 120_000)
  assert.equal(desktopMe.relay.allowed, true)
  assert.ok(desktopMe.organizationId.startsWith('personal_'))

  const gateway = await startComputer(t, relay, async () => (await me(accounts, desktop)).entitlement)
  await waitFor(() => gateway.relayState.kind === 'online', 'the signed-in computer on the relay')

  // A phone on another account is refused: different accounts.
  const stranger = { token: (await me(accounts, await phoneSignIn(accounts))).entitlement }
  await assert.rejects(pairWithHost(phone(stranger), gateway.createPairing(['ws1']).link, 'Phone'), error => error.code === 'account-mismatch')
  // No token, or a forged one: account required.
  await assert.rejects(pairWithHost(phone({}), gateway.createPairing(['ws1']).link, 'Phone'), error => error.code === 'account-required')
  const forged = stranger.token.split('.')
  await assert.rejects(pairWithHost(phone({ token: `ent1.${part({ org: desktopMe.organizationId, plan: 'pro', relay: true, iat: Date.now(), exp: Date.now() + 9e6 })}.${forged[2]}` }), gateway.createPairing(['ws1']).link, 'Phone'), error => error.code === 'account-required')

  // The same person signs in on the phone by email: the same account, so it connects.
  const phoneSession = await desktopSignIn(accounts, email)
  const mine = { token: (await me(accounts, phoneSession)).entitlement }
  const myPhone = phone(mine)
  const paired = await pairWithHost(myPhone, gateway.createPairing(['ws1']).link, 'Phone')
  const client = new RemoteClient(myPhone, paired)
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'the phone online through the relay')

  // Signing in with Apple never joins an account by email: an Apple sign-in is its own account.
  const appleSub = `apple-${randomUUID()}`
  const appleMe = await me(accounts, await phoneSignIn(accounts, appleSub))
  assert.notEqual(appleMe.organizationId, desktopMe.organizationId)
  assert.equal((await me(accounts, await phoneSignIn(accounts, appleSub))).organizationId, appleMe.organizationId)
})

test('running out of the monthly allowance stops only the relay, and Ambio Pro bought on the phone lifts it', { timeout: 180_000 }, async t => {
  const accounts = await startAccounts(t, { FREE_RELAY_BYTES: '150000' })
  const relay = await startRelay(t, accounts)
  const session = await phoneSignIn(accounts)
  const gateway = await startComputer(t, relay, async () => (await me(accounts, session)).entitlement)
  await waitFor(() => gateway.relayState.kind === 'online', 'online')

  const entitlement = { token: (await me(accounts, session)).entitlement }
  const platform = phone(entitlement)
  const paired = await pairWithHost(platform, gateway.createPairing(['ws1']).link, 'Phone')
  const client = new RemoteClient(platform, paired)
  t.after(() => client.close())
  client.connect()
  await waitFor(() => client.connection.kind === 'online', 'online')
  const { conversationId } = await client.request('send', { workspaceId: 'ws1', text: 'Hi', client: 'claude-code', access: 'edits' })
  await client.request('send', { workspaceId: 'ws1', conversationId, text: 'y'.repeat(200_000), client: 'claude-code', access: 'edits' }).catch(() => {})
  // Past the allowance the turn under way keeps streaming and can be stopped, but nothing new starts.
  await waitFor(() => client.connection.kind === 'online' && client.connection.paused?.finishing, 'finishing the running turn', 30_000)
  assert.ok(client.connection.paused.until > Date.now())
  await assert.rejects(client.request('send', { workspaceId: 'ws1', text: 'More', client: 'claude-code', access: 'edits' }), error => error.code === 'allowance-used')
  await assert.rejects(client.request('conversations.list', { workspaceId: 'ws1' }), error => error.code === 'allowance-used')
  await client.request('stop', { conversationId })
  gateway.agentEnds(conversationId)
  // Once it has ended, nothing more crosses the relay, and the phone knows the computer is still there.
  await waitFor(() => client.connection.kind === 'offline' && client.connection.error?.code === 'relay-paused', 'the relay paused once the turn ended', 60_000)
  const used = await me(accounts, session)
  assert.equal(used.relay.allowed, false)
  assert.equal(used.relay.reason, 'allowance')
  assert.ok(used.relay.used >= 150000)
  assert.ok(used.relay.resetsAt > Date.now())
  // The computer's own link stays up.
  assert.equal(gateway.relayState.kind, 'online')
  // A phone connecting afresh while over the allowance gets nothing either.
  entitlement.token = (await me(accounts, session)).entitlement
  const again = new RemoteClient(platform, paired)
  t.after(() => again.close())
  again.connect()
  await waitFor(() => again.connection.kind === 'offline' && again.connection.error?.code === 'relay-paused', 'a new connection is paused too', 30_000)
  again.close()

  // Ambio Pro, bought in the app: someone else's purchase, another product or a forgery is refused.
  const post = (route, body, auth = session) => fetch(`${accounts}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body) })
  const transaction = (extra = {}) => appleSigned({ bundleId: BUNDLE, productId: PRO_MONTHLY, originalTransactionId: '2000', transactionId: '2001', appAccountToken: used.appAccountToken, expiresDate: Date.now() + 30 * 86_400_000, signedDate: Date.now(), environment: 'Sandbox', ...extra })
  const other = await phoneSignIn(accounts)
  assert.equal((await post('/v1/billing/apple', { transaction: transaction() }, other)).status, 403)
  assert.equal((await post('/v1/billing/apple', { transaction: transaction({ productId: 'something.else' }) })).status, 400)
  const pieces = transaction().split('.')
  assert.equal((await post('/v1/billing/apple', { transaction: `${pieces[0]}.${part({ productId: PRO_MONTHLY })}.${pieces[2]}` })).status, 400)

  const bought = await (await post('/v1/billing/apple', { transaction: transaction() })).json()
  assert.equal(bought.plan, 'pro')
  assert.equal(bought.relay.allowed, true)
  entitlement.token = bought.entitlement
  // The phone connects again with its new token, and sending works.
  client.renew()
  await waitFor(() => client.connection.kind === 'online' && !client.connection.paused, 'sending again on Pro', 60_000)
  assert.ok((await client.request('send', { workspaceId: 'ws1', text: 'Back', client: 'claude-code', access: 'edits' })).conversationId)

  // Apple's refund notice ends it, even without the app; older news arriving late does not bring it back.
  assert.equal((await post('/v1/appstore/notifications', { signedPayload: appleSigned({ notificationType: 'REFUND', data: { signedTransactionInfo: transaction({ revocationDate: Date.now() - 1000, signedDate: Date.now() + 5 }) } }) }, null)).status, 200)
  assert.equal((await me(accounts, session)).plan, 'free')
  assert.equal((await (await post('/v1/billing/apple', { transaction: transaction({ signedDate: Date.now() - 60_000 }) })).json()).plan, 'free')
  assert.equal((await post('/v1/appstore/notifications', { signedPayload: 'a.b.c' }, null)).status, 400)

  // Usage reports need the relay's secret.
  assert.equal((await post('/v1/usage', { usage: { [used.organizationId]: 1 } }, 'wrong')).status, 401)
  // Far past the allowance (four times it) the relay stops altogether.
  const report = await (await post('/v1/usage', { usage: { [used.organizationId]: 600_000 } }, USAGE_SECRET)).json()
  assert.deepEqual(report, { stopped: [used.organizationId], limited: [] })
  assert.equal((await me(accounts, session)).relay.reason, 'ceiling')
})

test('Pro bought on the computer through Paddle, linking Apple to an email account, and the admin page', { timeout: 180_000 }, async t => {
  const { createServer } = await import('node:http')
  const { createHmac } = await import('node:crypto')
  // A stand-in for Paddle's API: checkout and portal pages.
  const paddleCalls = []
  let paddleDown = false
  const paddleApi = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      paddleCalls.push({ path: request.url, auth: request.headers.authorization, body: body ? JSON.parse(body) : undefined })
      response.setHeader('content-type', 'application/json')
      if (request.url === '/customers') return response.end(JSON.stringify({ data: { id: 'ctm_1' } }))
      if (request.url === '/transactions') return response.end(JSON.stringify({ data: { id: 'txn_1', checkout: { url: 'https://pay.example.com/?_ptxn=txn_1' } } }))
      if (request.url?.startsWith('/customers/ctm_1/portal-sessions')) return response.end(JSON.stringify({ data: { urls: { general: { overview: 'https://customer-portal.paddle.com/cpl_1' } } } }))
      if (request.url === '/subscriptions/sub_2/cancel') {
        if (paddleDown) { response.statusCode = 503; return response.end(JSON.stringify({ error: { detail: 'Paddle is unavailable' } })) }
        return response.end(JSON.stringify({ data: { id: 'sub_2', status: 'canceled' } }))
      }
      response.statusCode = 404
      response.end('{}')
    })
  })
  await new Promise(resolve => paddleApi.listen(0, '127.0.0.1', resolve))
  t.after(() => paddleApi.close())
  const access = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const team = 'ambio.cloudflareaccess.com'
  const accounts = await startAccounts(t, {
    PADDLE_API_KEY: 'pdl_test', PADDLE_WEBHOOK_SECRET: 'pdl_ntfset_secret', PADDLE_PRICE_MONTHLY: 'pri_monthly', PADDLE_PRICE_YEARLY: 'pri_yearly',
    PADDLE_API_BASE: `http://127.0.0.1:${paddleApi.address().port}`,
    ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: 'admin-aud',
    ACCESS_JWKS: JSON.stringify({ keys: [{ ...access.publicKey.export({ format: 'jwk' }), kid: 'access-key', alg: 'RS256' }] }),
  })
  const email = `desk-${randomUUID()}@example.com`
  const session = await desktopSignIn(accounts, email)
  const post = (route, body, headers = {}) => fetch(`${accounts}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session}`, ...headers }, body: JSON.stringify(body) })
  const before = await me(accounts, session)
  assert.equal(before.checkout.paddle, true)
  assert.deepEqual(before.signIns, ['email-otp'])

  // Checkout: a Paddle transaction naming this organization.
  const checkout = await (await post('/v1/billing/paddle/checkout', { interval: 'yearly' })).json()
  assert.equal(checkout.url, 'https://pay.example.com/?_ptxn=txn_1')
  // The checkout knows who is buying: a Paddle customer for the account's email.
  assert.deepEqual(paddleCalls[0], { path: '/customers', auth: 'Bearer pdl_test', body: { email } })
  assert.deepEqual(paddleCalls[1].body.items, [{ price_id: 'pri_yearly', quantity: 1 }])
  assert.equal(paddleCalls[1].body.custom_data.organizationId, before.organizationId)
  assert.equal(paddleCalls[1].body.customer_id, 'ctm_1')
  // Paddle's default payment link: the page that opens the checkout.
  assert.match(await (await fetch(`${accounts}/pay?_ptxn=txn_1`)).text(), /cdn\.paddle\.com\/paddle\/v2\/paddle\.js/)

  // Paddle's webhook: signed events only.
  const webhook = async (event, secret = 'pdl_ntfset_secret') => {
    const body = JSON.stringify(event)
    const ts = Math.floor(Date.now() / 1000)
    const h1 = createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex')
    return fetch(`${accounts}/v1/paddle/webhook`, { method: 'POST', headers: { 'content-type': 'application/json', 'paddle-signature': `ts=${ts};h1=${h1}` }, body })
  }
  const subscription = (extra = {}) => ({ id: 'sub_1', status: 'active', customer_id: 'ctm_1', custom_data: { organizationId: before.organizationId }, items: [{ price: { id: 'pri_yearly' } }], current_billing_period: { ends_at: new Date(Date.now() + 365 * 86_400_000).toISOString() }, ...extra })
  assert.equal((await webhook({ event_type: 'subscription.created', occurred_at: new Date().toISOString(), data: subscription() }, 'wrong')).status, 401)
  assert.equal((await webhook({ event_type: 'subscription.created', occurred_at: new Date().toISOString(), data: subscription() })).status, 200)
  const pro = await me(accounts, session)
  assert.equal(pro.plan, 'pro')
  assert.equal(pro.subscription.provider, 'paddle')
  assert.equal((await (await post('/v1/billing/paddle/portal', {})).json()).url, 'https://customer-portal.paddle.com/cpl_1')
  // Cancelled: back to Free. An older event arriving late does not undo it.
  assert.equal((await webhook({ event_type: 'subscription.canceled', occurred_at: new Date(Date.now() + 1000).toISOString(), data: subscription({ status: 'canceled', canceled_at: new Date().toISOString() }) })).status, 200)
  await webhook({ event_type: 'subscription.updated', occurred_at: new Date(Date.now() - 60_000).toISOString(), data: subscription() })
  assert.equal((await me(accounts, session)).plan, 'free')

  // Linking: the email account adds Sign in with Apple; that Apple ID then signs in to it.
  const appleSub = `apple-${randomUUID()}`
  const linked = await post('/v1/auth/link-social', { provider: 'apple', idToken: { token: appleToken(appleSub) } }, { origin: accounts })
  assert.equal(linked.status, 200, await linked.clone().text())
  assert.ok((await me(accounts, session)).signIns.includes('apple'))
  assert.equal((await me(accounts, await phoneSignIn(accounts, appleSub))).organizationId, before.organizationId)
  // An Apple ID that already has its own account cannot be taken over by linking.
  const taken = `apple-${randomUUID()}`
  await phoneSignIn(accounts, taken)
  assert.equal((await post('/v1/auth/link-social', { provider: 'apple', idToken: { token: appleToken(taken) } }, { origin: accounts })).status, 409)

  // The admin page: only with Cloudflare Access's assertion.
  const accessToken = (claims = {}) => {
    const now = Math.floor(Date.now() / 1000)
    const body = `${part({ alg: 'RS256', kid: 'access-key' })}.${part({ aud: ['admin-aud'], iss: `https://${team}`, email: 'max@example.com', exp: now + 600, iat: now, ...claims })}`
    return `${body}.${sign('sha256', Buffer.from(body), access.privateKey).toString('base64url')}`
  }
  const admin = (route, init = {}, token = accessToken()) => fetch(`${accounts}${route}`, { ...init, headers: { 'content-type': 'application/json', ...(token ? { 'cf-access-jwt-assertion': token } : {}) } })
  assert.equal((await admin('/admin', {}, null)).status, 404)
  assert.equal((await admin('/admin', {}, accessToken({ aud: ['other'] }))).status, 404)
  assert.match(await (await admin('/admin')).text(), /Ambio accounts/)
  const found = await (await admin(`/admin/api/lookup?q=${encodeURIComponent(email)}`)).json()
  assert.equal(found[0].organizations[0].status.organizationId, before.organizationId)
  const comped = await (await admin('/admin/api/comp', { method: 'POST', body: JSON.stringify({ organizationId: before.organizationId, days: 30 }) })).json()
  assert.equal(comped.plan, 'pro')
  const blocked = await (await admin('/admin/api/block', { method: 'POST', body: JSON.stringify({ organizationId: before.organizationId, reason: 'test' }) })).json()
  assert.equal(blocked.relay.reason, 'blocked')
  assert.equal((await me(accounts, session)).relay.allowed, false)
  await admin('/admin/api/unblock', { method: 'POST', body: JSON.stringify({ organizationId: before.organizationId }) })
  assert.equal((await me(accounts, session)).relay.allowed, true)

  // Pro bought again on the computer: deleting the account cancels it with Paddle first.
  assert.equal((await webhook({ event_type: 'subscription.created', occurred_at: new Date(Date.now() + 2000).toISOString(), data: subscription({ id: 'sub_2' }) })).status, 200)
  assert.equal((await me(accounts, session)).plan, 'pro')
  // Paddle can't confirm: the account stays, so billing never outlives it.
  paddleDown = true
  const refused = await post('/v1/auth/delete-user', {}, { origin: accounts })
  assert.notEqual(refused.status, 200)
  assert.match((await refused.json()).message, /could not be cancelled/)
  assert.equal((await me(accounts, session)).plan, 'pro')
  paddleDown = false

  // Deleting the account cancels Pro at once, then removes the account and everything kept for it.
  assert.equal((await post('/v1/auth/delete-user', {}, { origin: accounts })).status, 200)
  const cancels = paddleCalls.filter(call => call.path?.endsWith('/cancel'))
  assert.deepEqual(cancels.map(call => call.path), ['/subscriptions/sub_2/cancel', '/subscriptions/sub_2/cancel'])
  assert.deepEqual(cancels.at(-1).body, { effective_from: 'immediately' })
  // Paddle's own notice of the cancellation, arriving after, is acknowledged and changes nothing.
  assert.equal((await webhook({ event_type: 'subscription.canceled', occurred_at: new Date(Date.now() + 3000).toISOString(), data: subscription({ id: 'sub_2', status: 'canceled', canceled_at: new Date().toISOString() }) })).status, 200)
  assert.equal((await fetch(`${accounts}/v1/me`, { headers: { authorization: `Bearer ${session}` } })).status, 401)
  assert.deepEqual(await (await admin(`/admin/api/lookup?q=${encodeURIComponent(before.organizationId)}`)).json(), [])
  assert.equal((await admin('/admin/api/comp', { method: 'POST', body: JSON.stringify({ organizationId: before.organizationId, days: 1 }) })).status, 404)
})

test('the phone signs in with Google or GitHub through the browser, and only the Ambio app gets the session', { timeout: 120_000 }, async t => {
  const accounts = await startAccounts(t, { GITHUB_CLIENT_ID: 'test-github-id', GITHUB_CLIENT_SECRET: 'test-github-secret' })
  assert.deepEqual((await (await fetch(`${accounts}/v1/providers`)).json()).providers, ['github'])

  // Only offered sign-ins, returning only to the app's own link scheme.
  assert.equal((await fetch(`${accounts}/app/sign-in?provider=google&return=${encodeURIComponent('ambio://signed-in')}`)).status, 404)
  assert.equal((await fetch(`${accounts}/app/sign-in?provider=github&return=${encodeURIComponent('https://evil.example/')}`)).status, 404)
  const page = await fetch(`${accounts}/app/sign-in?provider=github&return=${encodeURIComponent('ambio://signed-in')}`)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /sign-in\/social/)

  // Back from the provider without a session: the app hears why, never a token.
  const failed = await fetch(`${accounts}/app/signed-in?return=${encodeURIComponent('ambio://signed-in')}`, { redirect: 'manual' })
  assert.equal(failed.status, 302)
  assert.match(failed.headers.get('location'), /^ambio:\/\/signed-in\?error=/)

  // Signed in (here with an email code), the session goes back to the app and works as its bearer token.
  const jar = []
  const email = 'browser@example.com'
  const headers = { 'content-type': 'application/json', origin: accounts }
  await fetch(`${accounts}/v1/auth/email-otp/send-verification-otp`, { method: 'POST', headers, body: JSON.stringify({ email, type: 'sign-in' }) })
  const { otp } = await (await fetch(`${accounts}/v1/test/outbox?email=${encodeURIComponent(email)}`)).json()
  const signIn = await fetch(`${accounts}/v1/auth/sign-in/email-otp`, { method: 'POST', headers, body: JSON.stringify({ email, otp }) })
  for (const cookie of signIn.headers.getSetCookie()) jar.push(cookie.split(';')[0])
  const back = await fetch(`${accounts}/app/signed-in?return=${encodeURIComponent('ambio-dev://signed-in')}`, { redirect: 'manual', headers: { cookie: jar.join('; ') } })
  const token = new URL(back.headers.get('location')).searchParams.get('token')
  assert.ok(token)
  const me = await fetch(`${accounts}/v1/me`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(me.status, 200)
  const account = await me.json()
  assert.equal(account.user.email, email)
  assert.deepEqual(account.providers, ['github'])

  // Adding GitHub to this account: a one-time ticket opens GitHub's sign-in in the browser.
  const bearer = { 'content-type': 'application/json', authorization: `Bearer ${token}` }
  assert.equal((await fetch(`${accounts}/v1/link/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'github' }) })).status, 401)
  assert.equal((await fetch(`${accounts}/v1/link/start`, { method: 'POST', headers: bearer, body: JSON.stringify({ provider: 'google' }) })).status, 400)
  assert.equal((await fetch(`${accounts}/v1/link/start`, { method: 'POST', headers: bearer, body: JSON.stringify({ provider: 'github', return: 'https://evil.example/' }) })).status, 400)
  const { url: link } = await (await fetch(`${accounts}/v1/link/start`, { method: 'POST', headers: bearer, body: JSON.stringify({ provider: 'github' }) })).json()
  const opened = await fetch(link, { redirect: 'manual' })
  assert.equal(opened.status, 302)
  assert.match(opened.headers.get('location'), /^https:\/\/github\.com\/login\/oauth\/authorize\?.*client_id=test-github-id/)
  // The ticket works once.
  assert.match(await (await fetch(link, { redirect: 'manual' })).text(), /This link has expired/)
  // Back from GitHub: added, or refused because that GitHub account is someone else's.
  assert.match(await (await fetch(`${accounts}/app/linked?provider=github`)).text(), /GitHub added/)
  assert.match(await (await fetch(`${accounts}/app/linked?provider=github&error=account_already_linked_to_different_user`)).text(), /already belongs to another Ambio account/)
  const toApp = await fetch(`${accounts}/app/linked?provider=github&return=${encodeURIComponent('ambio://linked')}`, { redirect: 'manual' })
  assert.equal(toApp.headers.get('location'), 'ambio://linked?linked=github')
})

/**
 * The sign-in page in a browser: its own script, run on a minimal document,
 * with cookies kept between requests and left out when the page asks for that.
 */
async function openDevicePage(accounts, userCode, jar = new Map()) {
  const html = await (await fetch(`${accounts}/device?user_code=${userCode}`)).text()
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const elements = new Map()
  const element = () => {
    const children = new Map()
    return {
      hidden: false, disabled: false, textContent: '', innerHTML: '', value: '',
      append() {}, replaceChildren() {}, focus() {}, requestSubmit() {},
      querySelector: selector => { if (!children.has(selector)) children.set(selector, element()); return children.get(selector) },
    }
  }
  const $ = id => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id) }
  const browserFetch = async (url, init) => {
    const response = await fetch(new URL(url, accounts), { method: init.method, body: init.body, headers: { ...init.headers, origin: accounts, ...(init.credentials !== 'omit' && jar.size ? { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') } : {}) } })
    if (init.credentials !== 'omit') for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = cookie.match(/^([^=]+)=([^;]*)/)
      if (!value || /max-age=0/i.test(cookie)) jar.delete(name)
      else jar.set(name, value)
    }
    return response
  }
  new Function('document', 'fetch', 'location', script)({ getElementById: $, createElement: element }, browserFetch, { href: `${accounts}/device?user_code=${userCode}` })
  const section = () => ['signin', 'approve', 'done'].find(id => elements.has(id) && !$(id).hidden && $('loading').hidden)
  const shows = id => waitFor(() => section() === id, `the ${id} section (at ${section()}: ${$('problem').textContent})`)
  return {
    $, shows, jar,
    click: id => $(id).onclick(),
    async signIn(email) {
      await shows('signin')
      $('email').value = email
      const event = { preventDefault() {}, submitter: element() }
      $('email-form').onsubmit(event)
      await waitFor(() => $('email-form').hidden, 'the email code to be sent')
      $('otp').value = (await (await fetch(`${accounts}/v1/test/outbox?email=${encodeURIComponent(email)}`)).json()).otp
      $('otp-form').onsubmit(event)
      await shows('approve')
      assert.equal($('who').querySelector('strong').textContent, email)
    },
  }
}

test('the sign-in page can switch accounts on the same code, and says when another account holds it', { timeout: 180_000 }, async t => {
  const accounts = await startAccounts(t)
  const post = (route, body) => fetch(`${accounts}/v1/auth${route}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: accounts }, body: JSON.stringify(body) })
  const newCode = async () => (await post('/device/code', { client_id: 'ambio-desktop' })).json()
  const token = async code => (await post('/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: 'ambio-desktop' })).json()
  const first = `first-${randomUUID()}@example.com`
  const second = `second-${randomUUID()}@example.com`

  // The browser is signed in to another account; switching keeps the same code.
  const code = await newCode()
  const { jar } = await (async () => { const page = await openDevicePage(accounts, code.user_code); await page.signIn(first); return page })()
  const page = await openDevicePage(accounts, code.user_code, jar)
  await page.shows('approve')
  assert.equal(page.$('who').querySelector('strong').textContent, first)
  await page.click('switch')
  await page.signIn(second)
  await page.click('yes')
  await page.shows('done')
  assert.equal(page.$('done-title').textContent, 'Your computer is signed in.')
  const granted = await token(code)
  assert.ok(granted.access_token, JSON.stringify(granted))
  assert.equal((await me(accounts, granted.access_token)).user.email, second)

  // Deny works after switching too, and an answered code is not offered again.
  const denied = await newCode()
  const denying = await openDevicePage(accounts, denied.user_code, jar)
  await denying.shows('approve')
  await denying.click('switch')
  await denying.signIn(first)
  const elsewhere = await openDevicePage(accounts, denied.user_code, new Map(jar))
  await elsewhere.shows('approve')
  await denying.click('no')
  await denying.shows('done')
  assert.equal(denying.$('done-title').textContent, 'Sign-in denied')
  const late = await openDevicePage(accounts, denied.user_code, new Map(jar))
  await late.shows('done')
  assert.match(late.$('done-title').textContent, /already answered/)
  assert.equal((await token(denied)).error, 'access_denied')

  // A code another account holds: said plainly, with the way on.
  const held = await newCode()
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
  assert.equal((await (await fetch(`${accounts}/v1/auth/device?user_code=${held.user_code}`, { headers: { cookie } })).json()).client_id, 'ambio-desktop')
  const other = await openDevicePage(accounts, held.user_code)
  await other.signIn(second)
  await other.click('yes')
  await other.shows('done')
  assert.match(other.$('done-title').textContent, /another account/)
  assert.equal((await token(held)).error, 'authorization_pending')
})
