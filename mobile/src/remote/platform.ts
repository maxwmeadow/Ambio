/**
 * What the shared client runtime needs from the phone (ClientPlatform in
 * src/shared/remote/client/remoteClient.ts): the global WebSocket, and
 * Ed25519 and HMAC in pure JavaScript (@noble). The device's key is created
 * once and kept in the Keychain, readable only after the first unlock and
 * never synced to other devices.
 */
import * as ed from '@noble/ed25519'
import { x25519 } from '@noble/curves/ed25519.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256, sha512 } from '@noble/hashes/sha2.js'
import { getRandomBytes, randomUUID } from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import type { ClientPlatform } from '@shared/remote/client/remoteClient.ts'
import { fromBase64url, toBase64url, utf8 } from './encoding'
import { phoneNoiseCrypto } from './noiseCrypto'
import { loadRelayAccounts, routeWithToken } from './relayAccounts'

ed.hashes.sha512 = sha512
ed.hashes.sha512Async = (message: Uint8Array) => Promise.resolve(sha512(message))

const KEY_ITEM = 'ambio.device-key'
const NOISE_ITEM = 'ambio.noise-key'
const keychain: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

/** This phone's Ed25519 secret key, created on first use. */
async function deviceSecretKey(): Promise<Uint8Array> {
  const stored = await SecureStore.getItemAsync(KEY_ITEM, keychain)
  if (stored) return fromBase64url(stored)
  const secret = getRandomBytes(32)
  await SecureStore.setItemAsync(KEY_ITEM, toBase64url(secret), keychain)
  return secret
}

/** This phone's static Noise key (X25519) for end-to-end sessions, created on first use. */
async function noiseSecretKey(): Promise<Uint8Array> {
  const stored = await SecureStore.getItemAsync(NOISE_ITEM, keychain)
  if (stored) return fromBase64url(stored)
  const secret = getRandomBytes(32)
  await SecureStore.setItemAsync(NOISE_ITEM, toBase64url(secret), keychain)
  return secret
}

export async function createPlatform(): Promise<ClientPlatform> {
  const secret = await deviceSecretKey()
  const publicKey = await ed.getPublicKeyAsync(secret)
  const noiseSecret = await noiseSecretKey()
  await loadRelayAccounts()
  return {
    routeUrl: routeWithToken,
    noise: { crypto: phoneNoiseCrypto, keyPair: { secretKey: noiseSecret, publicKey: x25519.getPublicKey(noiseSecret) } },
    WebSocket: globalThis.WebSocket as unknown as ClientPlatform['WebSocket'],
    devicePublicKey: toBase64url(publicKey),
    sign: async message => toBase64url(await ed.signAsync(utf8(message), secret)),
    verify: async (key, message, signature) => {
      try { return await ed.verifyAsync(fromBase64url(signature), utf8(message), fromBase64url(key)) } catch { return false }
    },
    // The gateway keys the HMAC with the secret's text, as it appears in the QR code.
    hmacSha256: async (key, message) => toBase64url(hmac(sha256, utf8(key), utf8(message))),
    newId: () => randomUUID(),
  }
}
