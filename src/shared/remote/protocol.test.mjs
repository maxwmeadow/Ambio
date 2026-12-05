import assert from 'node:assert/strict'
import test from 'node:test'
import { pairingUrl, parsePairingUrl, PROTOCOL_VERSION } from './protocol.ts'

test('a pairing link round-trips, with the secret only in the fragment', () => {
  const link = { version: PROTOCOL_VERSION, hostId: 'h1', hostKey: 'k_-1', hostName: "Max's PC & co", routes: ['ws://100.101.102.103:7750', 'ws://[fd7a:115c:a1e0::1]:7750'], expiresAt: 1_800_000_000_000, secret: 'c2VjcmV0_-' }
  const url = pairingUrl(link)
  assert.ok(url.startsWith('ambio://pair?'))
  assert.equal(url.split('#')[0].includes(link.secret), false)
  assert.deepEqual(parsePairingUrl(url), link)
})

test('malformed pairing links are rejected', () => {
  assert.equal(parsePairingUrl('https://example.com/pair?v=1#s=abc'), undefined)
  assert.equal(parsePairingUrl('ambio://pair?v=1&h=x&ik=y&n=z&e=1'), undefined)
  assert.equal(parsePairingUrl('ambio://pair?v=1&h=x&ik=y&n=z&e=1&r=http://evil#s=abc'), undefined)
  assert.equal(parsePairingUrl('ambio://pair?v=1&h=x&ik=y&n=%E0%A4%A&e=1&r=ws://a:1#s=abc'), undefined)
})
