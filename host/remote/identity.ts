/**
 * The host's identity: an Ed25519 key that devices pin at pairing and that
 * signs every challenge (docs/REMOTE_AND_MOBILE_PLAN.md §8.2). The private key
 * is sealed by a vault the supervisor provides (`safeStorage` in Electron) and
 * kept in the host store.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto'
import type { HostStore } from '../store/hostStore.ts'

/** Seals secrets at rest. Electron main implements it with safeStorage. */
export interface KeyVault {
  seal(plain: string): Promise<string>
  open(sealed: string): Promise<string>
}

export const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url')
export const fromBase64url = (text: string) => Buffer.from(text, 'base64url')

/** An Ed25519 public key from its raw 32 bytes, base64url. */
export function ed25519PublicKey(raw: string): KeyObject {
  const bytes = fromBase64url(raw)
  if (bytes.length !== 32) throw new Error('An Ed25519 public key is 32 bytes')
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw }, format: 'jwk' })
}

export function verifyEd25519(raw: string, message: string, signature: string): boolean {
  try {
    const bytes = fromBase64url(signature)
    return bytes.length === 64 && verify(null, Buffer.from(message), ed25519PublicKey(raw), bytes)
  } catch {
    return false
  }
}

/** A short stable id for a public key. */
export const keyId = (raw: string) => createHash('sha256').update(fromBase64url(raw)).digest().subarray(0, 16).toString('base64url')

export class HostIdentity {
  readonly id: string
  /** Raw public key, base64url. */
  readonly publicKey: string
  private readonly privateKey: KeyObject

  private constructor(privateKey: KeyObject) {
    this.privateKey = privateKey
    const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
    this.publicKey = jwk.x as string
    this.id = keyId(this.publicKey)
  }

  sign(message: string): string {
    return base64url(sign(null, Buffer.from(message), this.privateKey))
  }

  /** Loads the host's key, creating it on first use. */
  static async load(store: HostStore, vault: KeyVault): Promise<HostIdentity> {
    const sealed = store.meta('identity')
    if (sealed) return new HostIdentity(createPrivateKey({ key: JSON.parse(await vault.open(sealed)), format: 'jwk' }))
    const { privateKey } = generateKeyPairSync('ed25519')
    const identity = new HostIdentity(privateKey)
    const jwk = privateKey.export({ format: 'jwk' })
    const value = await vault.seal(JSON.stringify(jwk))
    store.transaction(() => store.setMeta('identity', value))
    return identity
  }
}
