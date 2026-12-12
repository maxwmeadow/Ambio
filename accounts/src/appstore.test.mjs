import assert from 'node:assert/strict'
import { createPrivateKey, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { appAccountToken, appleRootSelfSigned, verifyAppleJws } from './appstore.ts'

const chain = JSON.parse(readFileSync(new URL('./testdata/appstore-test-chain.json', import.meta.url), 'utf8'))
const leafKey = createPrivateKey(chain.leafKey)
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')

function jws(payload, x5c = [chain.leaf, chain.intermediate, chain.root], key = leafKey) {
  const body = `${part({ alg: 'ES256', x5c })}.${part(payload)}`
  return `${body}.${sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}

test('Apple’s pinned root parses and its self-signature checks out', async () => {
  assert.equal(await appleRootSelfSigned(), true)
})

test('a JWS signed through the chain is read; anything else is refused', async () => {
  const payload = { productId: 'relay', expiresDate: 1 }
  assert.deepEqual(await verifyAppleJws(jws(payload), { root: chain.root }), payload)
  // The real Apple root does not sign the test chain.
  await assert.rejects(verifyAppleJws(jws(payload)))
  // A leaf without Apple's marker, a chain out of order, a tampered payload.
  await assert.rejects(verifyAppleJws(jws(payload, [chain.unmarkedLeaf, chain.intermediate]), { root: chain.root }), /App Store certificate/)
  await assert.rejects(verifyAppleJws(jws(payload, [chain.intermediate, chain.leaf]), { root: chain.root }))
  const [header, , signature] = jws(payload).split('.')
  await assert.rejects(verifyAppleJws(`${header}.${part({ productId: 'relay', expiresDate: 9e12 })}.${signature}`, { root: chain.root }), /signature/)
  // Out of the certificates' dates.
  await assert.rejects(verifyAppleJws(jws(payload), { root: chain.root, now: Date.UTC(2100, 0, 1) }), /out of date/)
})

test('an account’s appAccountToken is a stable UUID of its id', async () => {
  const token = await appAccountToken('account-1')
  assert.match(token, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(await appAccountToken('account-1'), token)
  assert.notEqual(await appAccountToken('account-2'), token)
})
