import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { fromBase64url, toBase64url, utf8Decode, utf8Encode } from './secure.ts'

test('base64url and UTF-8 match Node’s, without Node', () => {
  for (const length of [0, 1, 2, 3, 31, 32, 33, 1000]) {
    const bytes = new Uint8Array(randomBytes(length))
    assert.equal(toBase64url(bytes), Buffer.from(bytes).toString('base64url'))
    assert.deepEqual(fromBase64url(toBase64url(bytes)), bytes)
  }
  assert.throws(() => fromBase64url('a+b/'))
  for (const text of ['', 'plain', 'café ☕', '𝄞 emoji 🚀 mixed', 'a\u0000b']) {
    assert.deepEqual(utf8Encode(text), new Uint8Array(Buffer.from(text, 'utf8')))
    assert.equal(utf8Decode(utf8Encode(text)), text)
  }
  assert.equal(utf8Decode(Uint8Array.of(0x61, 0xff, 0x62)), 'a�b')
})
