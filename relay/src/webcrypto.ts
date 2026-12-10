/** The relay's crypto from WebCrypto, which Node 22+ and Cloudflare Workers both have. */
import type { RelayCrypto } from './relay.ts'

const toBase64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))

export const webRelayCrypto: RelayCrypto = {
  async hostId(key) {
    const raw = fromBase64url(key)
    if (raw.length !== 32) throw new Error('An Ed25519 key is 32 bytes')
    return toBase64url(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)).subarray(0, 16))
  },
  async verify(key, message, signature) {
    const sig = fromBase64url(signature)
    if (sig.length !== 64) return false
    const publicKey = await crypto.subtle.importKey('raw', fromBase64url(key), { name: 'Ed25519' }, false, ['verify'])
    return crypto.subtle.verify({ name: 'Ed25519' }, publicKey, sig, new TextEncoder().encode(message))
  },
  nonce: () => toBase64url(crypto.getRandomValues(new Uint8Array(32))),
}
