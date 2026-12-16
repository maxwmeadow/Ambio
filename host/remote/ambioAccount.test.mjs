import assert from 'node:assert/strict'
import test from 'node:test'
import { HostStore } from '../store/hostStore.ts'
import { AmbioAccount } from './ambioAccount.ts'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const vault = { seal: async text => `sealed:${text}`, open: async text => text.replace(/^sealed:/, '') }

/** A fake accounts service: the device flow approves on the second poll. */
function service() {
  const calls = []
  let polls = 0
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname
    calls.push({ path, auth: init.headers?.authorization })
    if (path === '/v1/auth/device/code') return json({ device_code: 'dev', user_code: 'ABCD-EFGH', verification_uri: '/device', verification_uri_complete: '/device?user_code=ABCD-EFGH', expires_in: 600, interval: 1 })
    if (path === '/v1/auth/device/token') return ++polls < 2 ? json({ error: 'authorization_pending' }, 400) : json({ access_token: 'session-1', token_type: 'Bearer' })
    if (path === '/v1/me') return init.headers?.authorization === 'Bearer session-1'
      ? json({ user: { email: 'max@example.com' }, plan: 'free', relay: { used: 1, allowance: 10, resetsAt: 0, allowed: true }, entitlement: `ent1.token${calls.length}` })
      : json({ error: 'Sign in first' }, 401)
    if (path === '/v1/auth/sign-out') return json({ success: true })
    return json({ error: 'Not found' }, 404)
  }
  return { fetch, calls }
}

test('the computer signs in through the browser, keeps the session sealed, and fetches entitlements for the relay', { timeout: 20_000 }, async () => {
  const store = new HostStore(':memory:')
  const { fetch, calls } = service()
  const opened = []
  let changes = 0
  const account = new AmbioAccount({ store, vault, fetch, origin: 'https://accounts.test', openUrl: url => opened.push(url), onChange: () => changes++ })
  await account.open()
  assert.equal(account.view().signedIn, false)
  assert.equal(await account.entitlement(), undefined)

  const started = await account.signIn()
  assert.deepEqual(started.pending, { userCode: 'ABCD-EFGH', url: 'https://accounts.test/device?user_code=ABCD-EFGH' })
  assert.deepEqual(opened, ['https://accounts.test/device?user_code=ABCD-EFGH'])
  for (let i = 0; i < 100 && !account.view().signedIn; i++) await new Promise(resolve => setTimeout(resolve, 50))
  for (let i = 0; i < 100 && !account.view().email; i++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(account.view().email, 'max@example.com')
  assert.equal(account.view().pending, undefined)
  assert.equal(store.meta('ambio-account-session'), 'sealed:session-1')
  assert.ok(changes > 0)

  // Cached for ten minutes, then fetched again.
  const first = await account.entitlement()
  assert.match(first, /^ent1\./)
  assert.equal(await account.entitlement(), first)

  // Another run of Ambio opens the sealed session.
  const again = new AmbioAccount({ store, vault, fetch, origin: 'https://accounts.test' })
  await again.open()
  assert.equal(again.view().signedIn, true)

  await account.signOut()
  assert.equal(account.view().signedIn, false)
  assert.equal(store.meta('ambio-account-session'), '')
  assert.ok(calls.some(call => call.path === '/v1/auth/sign-out' && call.auth === 'Bearer session-1'))
  account.close()
  store.close()
})

test('a session the accounts service no longer knows signs the computer out', async () => {
  const store = new HostStore(':memory:')
  store.transaction(() => store.setMeta('ambio-account-session', 'sealed:expired'))
  const account = new AmbioAccount({ store, vault, fetch: service().fetch, origin: 'https://accounts.test' })
  await account.open()
  assert.equal(account.view().signedIn, false)
  assert.equal(await account.entitlement(), undefined)
  store.close()
})
