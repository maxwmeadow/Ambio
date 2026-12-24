/**
 * BLAKE3 of up to 1,024 bytes (one chunk), which Node does not offer. Grok
 * Build names a project's memory folder with it.
 */
const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
const PERMUTE = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8]
const CHUNK_START = 1, CHUNK_END = 2, ROOT = 8

export function blake3Short(text: string): string {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length > 1024) throw new Error('Too long to hash.')
  let chain = IV
  const last = Math.max(0, Math.ceil(bytes.length / 64) - 1)
  for (let at = 0; at <= last; at++) {
    const block = Buffer.alloc(64)
    const length = bytes.copy(block, 0, at * 64, at * 64 + 64)
    const flags = (at === 0 ? CHUNK_START : 0) | (at === last ? CHUNK_END | ROOT : 0)
    let words = Array.from({ length: 16 }, (_, index) => block.readUInt32LE(index * 4))
    const v = [...chain, ...IV.slice(0, 4), 0, 0, length, flags]
    const turn = (value: number, by: number) => (value >>> by) | (value << (32 - by))
    const mix = (a: number, b: number, c: number, d: number, x: number, y: number) => {
      v[a] = (v[a] + v[b] + x) | 0; v[d] = turn(v[d] ^ v[a], 16)
      v[c] = (v[c] + v[d]) | 0; v[b] = turn(v[b] ^ v[c], 12)
      v[a] = (v[a] + v[b] + y) | 0; v[d] = turn(v[d] ^ v[a], 8)
      v[c] = (v[c] + v[d]) | 0; v[b] = turn(v[b] ^ v[c], 7)
    }
    for (let round = 0; round < 7; round++) {
      mix(0, 4, 8, 12, words[0], words[1]); mix(1, 5, 9, 13, words[2], words[3])
      mix(2, 6, 10, 14, words[4], words[5]); mix(3, 7, 11, 15, words[6], words[7])
      mix(0, 5, 10, 15, words[8], words[9]); mix(1, 6, 11, 12, words[10], words[11])
      mix(2, 7, 8, 13, words[12], words[13]); mix(3, 4, 9, 14, words[14], words[15])
      words = PERMUTE.map(index => words[index])
    }
    chain = IV.map((_, index) => (v[index] ^ v[index + 8]) >>> 0)
  }
  const out = Buffer.alloc(32)
  chain.forEach((word, index) => out.writeUInt32LE(word, index * 4))
  return out.toString('hex')
}
