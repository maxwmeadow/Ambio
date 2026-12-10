/**
 * Noise's primitives on the computer, from node:crypto (X25519,
 * ChaCha20-Poly1305, SHA-256): what src/shared/remote/noise.ts takes.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto'
import type { KeyPair, NoiseCrypto } from '../../src/shared/remote/noise.ts'

// DER wrappers for raw X25519 keys (RFC 8410).
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex')
const SPKI = Buffer.from('302a300506032b656e032100', 'hex')

const privateKey = (secret: Uint8Array): KeyObject => createPrivateKey({ key: Buffer.concat([PKCS8, secret]), format: 'der', type: 'pkcs8' })
const publicKey = (key: Uint8Array): KeyObject => createPublicKey({ key: Buffer.concat([SPKI, key]), format: 'der', type: 'spki' })
const raw = (key: KeyObject): Uint8Array => new Uint8Array(key.export({ format: 'der', type: key.type === 'private' ? 'pkcs8' : 'spki' }).subarray(-32))

/** The public key of an X25519 secret. */
export function x25519PublicKey(secret: Uint8Array): Uint8Array {
  return raw(createPublicKey(privateKey(secret)))
}

export const nodeNoiseCrypto: NoiseCrypto = {
  generateKeyPair(): KeyPair {
    const pair = generateKeyPairSync('x25519')
    return { publicKey: raw(pair.publicKey), secretKey: raw(pair.privateKey) }
  },
  dh(secret, remote) {
    const shared = new Uint8Array(diffieHellman({ privateKey: privateKey(secret), publicKey: publicKey(remote) }))
    // A low-order point gives all zeros: refuse it, as Noise allows.
    if (shared.every(byte => byte === 0)) throw new Error('invalid public key')
    return shared
  },
  encrypt(key, nonce, ad, plaintext) {
    const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 })
    cipher.setAAD(ad, { plaintextLength: plaintext.length })
    return new Uint8Array(Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]))
  },
  decrypt(key, nonce, ad, ciphertext) {
    if (ciphertext.length < 16) throw new Error('too short')
    const decipher = createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 })
    decipher.setAAD(ad, { plaintextLength: ciphertext.length - 16 })
    decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16))
    return new Uint8Array(Buffer.concat([decipher.update(ciphertext.subarray(0, ciphertext.length - 16)), decipher.final()]))
  },
  sha256: data => new Uint8Array(createHash('sha256').update(data).digest()),
  hmacSha256: (key, data) => new Uint8Array(createHmac('sha256', key).update(data).digest()),
}
