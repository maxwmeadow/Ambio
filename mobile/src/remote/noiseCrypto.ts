/**
 * Noise's primitives on the phone, in pure JavaScript (@noble): X25519,
 * ChaCha20-Poly1305 and SHA-256, what src/shared/remote/noise.ts takes.
 * Randomness comes from the system through expo-crypto.
 */
import { x25519 } from '@noble/curves/ed25519.js'
import { chacha20poly1305 } from '@noble/ciphers/chacha.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { getRandomBytes } from 'expo-crypto'
import type { NoiseCrypto } from '@shared/remote/noise.ts'

export const phoneNoiseCrypto: NoiseCrypto = {
  generateKeyPair() {
    const secretKey = getRandomBytes(32)
    return { secretKey, publicKey: x25519.getPublicKey(secretKey) }
  },
  dh(secret, remote) {
    const shared = x25519.getSharedSecret(secret, remote)
    if (shared.every(byte => byte === 0)) throw new Error('invalid public key')
    return shared
  },
  encrypt: (key, nonce, ad, plaintext) => chacha20poly1305(key, nonce, ad).encrypt(plaintext),
  decrypt: (key, nonce, ad, ciphertext) => chacha20poly1305(key, nonce, ad).decrypt(ciphertext),
  sha256: data => sha256(data),
  hmacSha256: (key, data) => hmac(sha256, key, data),
}
