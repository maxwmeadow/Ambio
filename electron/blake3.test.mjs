import assert from 'node:assert/strict'
import test from 'node:test'
import { blake3Short } from './blake3.ts'

// The project's own vectors (BLAKE3-team/BLAKE3 test_vectors.json): bytes 0, 1, 2 … 250, repeated.
test('BLAKE3 of one chunk matches the published vectors', () => {
  const vectors = {
    0: 'af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262',
    1: '2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213',
    64: '4eed7141ea4a5cd4b788606bd23f46e212af9cacebacdc7d1f4c6dc7f2511b98',
    65: 'de1e5fa0be70df6d2be8fffd0e99ceaa8eb6e8c93a63f2d8d1c30ecb6b263dee',
    128: 'f17e570564b26578c33bb7f44643f539624b05df1a76c81f30acd548c44b45ef',
  }
  // Bytes under 128 are one byte each in UTF-8, so text can carry them.
  for (const [length, hash] of Object.entries(vectors)) assert.equal(blake3Short(String.fromCharCode(...Array(Number(length)).keys())), hash)
  assert.throws(() => blake3Short('x'.repeat(1025)))
})
