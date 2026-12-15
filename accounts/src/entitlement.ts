/**
 * Entitlement tokens: what an organization may use right now, signed by the
 * accounts service with Ed25519 and valid for 15 minutes. Hosted services (the
 * relay first) check them with the public key alone, with no lookup per
 * connection. Format: `ent1.<payload, base64url JSON>.<signature, base64url>`.
 *
 * Shared by the accounts service (signs) and the relay (verifies); plain
 * WebCrypto, so it runs in Workers and Node alike.
 */

export interface Entitlement {
  /** The organization the services are for. */
  org: string
  plan: 'free' | 'pro'
  /** Whether the hosted relay may carry this organization's sessions now. */
  relay: boolean
  /**
   * Why not, when `relay` is false. `allowance`: the month's allowance is used,
   * and the relay still carries the phone read-only (the computer refuses new
   * messages). `ceiling` and `blocked`: the relay carries nothing.
   */
  reason?: 'allowance' | 'ceiling' | 'blocked'
  /** Milliseconds since the epoch: a relay compares when a token was issued with when it stopped an account. */
  iat: number
  exp: number
}

/** Short, so an account stopped on one computer's relay object is stopped everywhere soon after. */
export const ENTITLEMENT_SECONDS = 15 * 60

const toBase64url = (bytes: Uint8Array) => {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))

const privateKeys = new Map<string, Promise<CryptoKey>>()
const publicKeys = new Map<string, Promise<CryptoKey>>()

const privateKey = (pkcs8: string) => {
  let key = privateKeys.get(pkcs8)
  if (!key) { key = crypto.subtle.importKey('pkcs8', fromBase64url(pkcs8), { name: 'Ed25519' }, true, ['sign']); privateKeys.set(pkcs8, key) }
  return key
}

/** The raw public key for a private key, base64url: what the relay is configured with. */
export async function entitlementPublicKey(pkcs8: string): Promise<string> {
  const jwk = await crypto.subtle.exportKey('jwk', await privateKey(pkcs8)) as JsonWebKey
  return jwk.x!
}

export async function signEntitlement(pkcs8: string, claims: Omit<Entitlement, 'iat' | 'exp'>, now = Date.now()): Promise<string> {
  const payload = toBase64url(new TextEncoder().encode(JSON.stringify({ ...claims, iat: now, exp: now + ENTITLEMENT_SECONDS * 1000 })))
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'Ed25519' }, await privateKey(pkcs8), new TextEncoder().encode(`ent1.${payload}`)))
  return `ent1.${payload}.${toBase64url(signature)}`
}

/** The entitlement a token carries, if the signature checks out and it has not expired. */
export async function verifyEntitlement(publicKey: string, token: string | null | undefined, now = Date.now()): Promise<Entitlement | undefined> {
  if (!token) return undefined
  const [version, payload, signature] = token.split('.')
  if (version !== 'ent1' || !payload || !signature) return undefined
  try {
    let key = publicKeys.get(publicKey)
    if (!key) { key = crypto.subtle.importKey('raw', fromBase64url(publicKey), { name: 'Ed25519' }, false, ['verify']); publicKeys.set(publicKey, key) }
    if (!await crypto.subtle.verify({ name: 'Ed25519' }, await key, fromBase64url(signature), new TextEncoder().encode(`ent1.${payload}`))) return undefined
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload))) as Entitlement
    if (typeof claims.org !== 'string' || typeof claims.exp !== 'number' || claims.exp < now) return undefined
    return claims
  } catch {
    return undefined
  }
}
