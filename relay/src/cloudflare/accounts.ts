/**
 * Accounts on the hosted relay (DECISIONS 2026-12-06 D4): anything Ambio pays
 * to run needs an account, made on the phone with Sign in with Apple. The
 * computer never signs in; usage is charged to the account of the phone whose
 * session it is, across all its computers. Each account has a one-time free
 * allowance of relayed data, then needs a subscription.
 *
 * - `verifyAppleToken`: checks Sign in with Apple's identity token (RS256,
 *   Apple's published keys, this app's bundle ids as audience).
 * - Account tokens are the relay's own: `v1.<payload>.<HMAC-SHA256>`, the
 *   payload naming the account and expiry. The worker checks them without
 *   storage.
 * - `Account` is one Durable Object per account: bytes used, subscription,
 *   blocked. `Ledger` is one Durable Object for the whole relay: today's
 *   totals, against the global daily spending limit.
 *
 * Subscriptions are bought in the app (StoreKit 2) with the account's
 * appAccountToken; the phone sends the signed transaction, and App Store
 * Server Notifications keep renewals, expiries and refunds current
 * (appstore.ts checks Apple's signatures).
 *
 * The relay learns an account id (a hash of Apple's user id, never the email
 * or name) and usage counts; still no content.
 */
import { appAccountToken, verifyAppleJws, type AppleTransaction } from './appstore.ts'

/** The Workers types used here, declared so the repository's type check needs no Workers package. */
export interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
}
export interface DurableObjectNamespace { idFromName(name: string): unknown; get(id: unknown): { fetch(request: Request | string, init?: RequestInit): Promise<Response> } }

export interface AccountEnv {
  ACCOUNTS: DurableObjectNamespace
  LEDGER: DurableObjectNamespace
  /** Signs account tokens: `wrangler secret put ACCOUNT_SECRET`. */
  ACCOUNT_SECRET?: string
  /** Comma-separated bundle ids Sign in with Apple tokens may be for. */
  APPLE_AUDIENCES?: string
  /** Tests only: Apple's key set as JSON, instead of fetching it. */
  APPLE_JWKS?: string
  /** The one-time free allowance, in bytes. */
  TRIAL_BYTES?: string
  /** Comma-separated App Store product ids that subscribe to the relay. */
  SUBSCRIPTION_PRODUCTS?: string
  /** Tests only: the root certificate App Store JWS must chain to, instead of Apple's. */
  APPSTORE_TEST_ROOT?: string
  /** The global daily limit on frames phones send (what Durable Objects bill), past which new sessions are refused. */
  DAILY_FRAME_LIMIT?: string
}

export const ACCOUNT_TOKEN_DAYS = 365
const DEFAULT_TRIAL_BYTES = 500 * 1024 * 1024
const DEFAULT_DAILY_FRAME_LIMIT = 20_000_000

export const toBase64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const fromBase64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
const utf8 = (text: string) => new TextEncoder().encode(text)
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })

async function hmacKey(secret: string) {
  return crypto.subtle.importKey('raw', utf8(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function issueAccountToken(secret: string, accountId: string, now = Date.now()): Promise<string> {
  const payload = toBase64url(utf8(JSON.stringify({ a: accountId, e: now + ACCOUNT_TOKEN_DAYS * 86_400_000 })))
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), utf8(`v1.${payload}`)))
  return `v1.${payload}.${toBase64url(signature)}`
}

/** The account a token names, when it is the relay's own and unexpired. */
export async function readAccountToken(secret: string, token: string | null | undefined, now = Date.now()): Promise<string | undefined> {
  if (!token || token.length > 512) return undefined
  const [version, payload, signature] = token.split('.')
  if (version !== 'v1' || !payload || !signature) return undefined
  try {
    if (!await crypto.subtle.verify('HMAC', await hmacKey(secret), fromBase64url(signature), utf8(`v1.${payload}`))) return undefined
    const { a, e } = JSON.parse(new TextDecoder().decode(fromBase64url(payload)))
    return typeof a === 'string' && typeof e === 'number' && e > now ? a : undefined
  } catch {
    return undefined
  }
}

let appleKeys: { at: number; keys: JsonWebKey[] } | undefined

/** Checks a Sign in with Apple identity token; returns Apple's stable user id. */
export async function verifyAppleToken(env: AccountEnv, token: string, now = Date.now()): Promise<string | undefined> {
  const parts = token.split('.')
  if (parts.length !== 3) return undefined
  try {
    const header = JSON.parse(new TextDecoder().decode(fromBase64url(parts[0]!)))
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(parts[1]!)))
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return undefined
    const audiences = (env.APPLE_AUDIENCES ?? '').split(',').map(value => value.trim()).filter(Boolean)
    if (claims.iss !== 'https://appleid.apple.com' || !audiences.includes(claims.aud) || typeof claims.sub !== 'string') return undefined
    if (typeof claims.exp !== 'number' || claims.exp * 1000 < now) return undefined
    const jwk = (await appleJwks(env, now)).find(key => (key as { kid?: string }).kid === header.kid)
    if (!jwk) return undefined
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromBase64url(parts[2]!), utf8(`${parts[0]}.${parts[1]}`))
    return ok ? claims.sub : undefined
  } catch {
    return undefined
  }
}

async function appleJwks(env: AccountEnv, now: number): Promise<JsonWebKey[]> {
  if (env.APPLE_JWKS) return (JSON.parse(env.APPLE_JWKS) as { keys: JsonWebKey[] }).keys
  if (appleKeys && now - appleKeys.at < 3_600_000) return appleKeys.keys
  const response = await fetch('https://appleid.apple.com/auth/keys')
  if (!response.ok) throw new Error('Apple keys unavailable')
  appleKeys = { at: now, keys: ((await response.json()) as { keys: JsonWebKey[] }).keys }
  return appleKeys.keys
}

/** An account's id: a hash of Apple's user id, so the relay keeps no Apple identifier. */
export async function accountIdFor(appleSub: string): Promise<string> {
  return toBase64url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(`apple:${appleSub}`))).subarray(0, 18))
}

export interface AccountStatus {
  id: string
  /** What the app passes to StoreKit when buying, so the purchase names this account. */
  appAccountToken: string
  /** Bytes relayed so far, against the free allowance. */
  used: number
  allowance: number
  subscribed: boolean
  subscribedUntil?: number
  /** Whether the relay carries this account's sessions now. */
  allowed: boolean
  reason?: 'allowance' | 'blocked'
}

interface AccountRecord {
  id: string
  createdAt: number
  used: number
  subscribedUntil?: number
  /** The App Store subscription, and when Apple signed what set `subscribedUntil`: older news is ignored. */
  originalTransactionId?: string
  subscriptionSignedAt?: number
  blocked?: boolean
}

const trialBytes = (env: AccountEnv) => Number(env.TRIAL_BYTES) || DEFAULT_TRIAL_BYTES

async function statusOf(record: AccountRecord, env: AccountEnv, now = Date.now()): Promise<AccountStatus> {
  const subscribed = (record.subscribedUntil ?? 0) > now
  const allowance = trialBytes(env)
  const reason = record.blocked ? 'blocked' as const : !subscribed && record.used >= allowance ? 'allowance' as const : undefined
  return { id: record.id, appAccountToken: await appAccountToken(record.id), used: record.used, allowance, subscribed, ...(record.subscribedUntil ? { subscribedUntil: record.subscribedUntil } : {}), allowed: !reason, ...(reason ? { reason } : {}) }
}

/** One account: what it has used and whether it may use more. Internal requests only (from the worker and host objects). */
export class Account {
  private readonly storage: DurableObjectStorage
  private readonly env: AccountEnv
  constructor(ctx: { storage: DurableObjectStorage }, env: AccountEnv) {
    this.storage = ctx.storage
    this.env = env
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const id = url.searchParams.get('id') ?? ''
    let record = await this.storage.get<AccountRecord>('account')
    if (url.pathname === '/create') {
      if (!record) { record = { id, createdAt: Date.now(), used: 0 }; await this.storage.put('account', record) }
      return json(await statusOf(record, this.env))
    }
    // An alias (a purchase's appAccountToken or original transaction) names the account it belongs to.
    if (url.pathname === '/alias') {
      if (request.method === 'POST') { await this.storage.put('alias', (await request.json() as { account: string }).account); return json({ ok: true }) }
      const account = await this.storage.get<string>('alias')
      return account ? json({ account }) : json({ error: 'Unknown' }, 404)
    }
    if (!record) return json({ error: 'No such account' }, 404)
    if (url.pathname === '/status') return json(await statusOf(record, this.env))
    if (url.pathname === '/charge' && request.method === 'POST') {
      const { bytes } = await request.json() as { bytes?: unknown }
      if (typeof bytes === 'number' && bytes > 0 && Number.isFinite(bytes)) { record = { ...record, used: record.used + Math.round(bytes) }; await this.storage.put('account', record) }
      return json(await statusOf(record, this.env))
    }
    if (url.pathname === '/subscription' && request.method === 'POST') {
      const { until, originalTransactionId, signedAt } = await request.json() as { until?: unknown; originalTransactionId?: unknown; signedAt?: unknown }
      const newer = typeof signedAt !== 'number' || signedAt >= (record.subscriptionSignedAt ?? 0)
      if (typeof until === 'number' && newer) {
        record = { ...record, subscribedUntil: until, ...(typeof originalTransactionId === 'string' ? { originalTransactionId } : {}), ...(typeof signedAt === 'number' ? { subscriptionSignedAt: signedAt } : {}) }
        await this.storage.put('account', record)
      }
      return json(await statusOf(record, this.env))
    }
    if (url.pathname === '/block' && request.method === 'POST') {
      const { blocked } = await request.json() as { blocked?: unknown }
      record = { ...record, blocked: blocked === true }
      await this.storage.put('account', record)
      return json(await statusOf(record, this.env))
    }
    return json({ error: 'Not found' }, 404)
  }
}

interface LedgerDay { day: string; frames: number; bytes: number; sessions: number }

/** The whole relay's usage today, against the global daily spending limit. Internal only. */
export class Ledger {
  private readonly storage: DurableObjectStorage
  private readonly env: AccountEnv
  constructor(ctx: { storage: DurableObjectStorage }, env: AccountEnv) {
    this.storage = ctx.storage
    this.env = env
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const day = new Date().toISOString().slice(0, 10)
    const stored = await this.storage.get<LedgerDay>('today')
    let today = stored?.day === day ? stored : { day, frames: 0, bytes: 0, sessions: 0 }
    if (url.pathname === '/charge' && request.method === 'POST') {
      const { frames, bytes, sessions } = await request.json() as Partial<LedgerDay>
      today = { day, frames: today.frames + num(frames), bytes: today.bytes + num(bytes), sessions: today.sessions + num(sessions) }
      await this.storage.put('today', today)
      // The last days' totals stay for the pilot's cost per active user.
      await this.storage.put(`day:${day}`, today)
    }
    const limit = Number(this.env.DAILY_FRAME_LIMIT) || DEFAULT_DAILY_FRAME_LIMIT
    return json({ ...today, limit, open: today.frames < limit })
  }
}

const num = (value: unknown) => (typeof value === 'number' && value > 0 && Number.isFinite(value) ? Math.round(value) : 0)

/** The worker's account routes: sign in with Apple, read the account, refresh the token, record a subscription. */
export async function accountRoute(request: Request, env: AccountEnv, path: string): Promise<Response> {
  if (!env.ACCOUNT_SECRET) return json({ error: 'Accounts are not set up on this relay' }, 503)
  if (path === '/v1/appstore/notifications' && request.method === 'POST') return appStoreNotification(request, env)
  if (path === '/v1/account/apple' && request.method === 'POST') {
    let body: { identityToken?: unknown }
    try { body = await request.json() } catch { return json({ error: 'Send the identity token as JSON' }, 400) }
    const sub = typeof body.identityToken === 'string' ? await verifyAppleToken(env, body.identityToken) : undefined
    if (!sub) return json({ error: 'Sign in with Apple did not check out. Try again.' }, 401)
    const id = await accountIdFor(sub)
    const account = await (await accountStub(env, id).fetch(`https://account/create?id=${id}`)).json()
    return json({ token: await issueAccountToken(env.ACCOUNT_SECRET, id), account })
  }
  const id = await readAccountToken(env.ACCOUNT_SECRET, bearer(request))
  if (!id) return json({ error: 'Sign in again' }, 401)
  if (path === '/v1/account' && request.method === 'GET') return accountStub(env, id).fetch(`https://account/status?id=${id}`)
  if (path === '/v1/account/subscription' && request.method === 'POST') {
    let body: { transaction?: unknown }
    try { body = await request.json() } catch { return json({ error: 'Send the signed transaction as JSON' }, 400) }
    if (typeof body.transaction !== 'string') return json({ error: 'Send the signed transaction' }, 400)
    const checked = await checkedTransaction(env, body.transaction)
    if ('error' in checked) return json({ error: checked.error }, 400)
    const transaction = checked.transaction
    if (transaction.appAccountToken !== await appAccountToken(id)) return json({ error: 'This purchase belongs to another account' }, 403)
    return recordSubscription(env, id, transaction)
  }
  if (path === '/v1/account/refresh' && request.method === 'POST') {
    const account = await (await accountStub(env, id).fetch(`https://account/status?id=${id}`)).json()
    return json({ token: await issueAccountToken(env.ACCOUNT_SECRET, id), account })
  }
  return json({ error: 'Not found' }, 404)
}

export const accountStub = (env: AccountEnv, id: string) => env.ACCOUNTS.get(env.ACCOUNTS.idFromName(id))
export const ledgerStub = (env: AccountEnv) => env.LEDGER.get(env.LEDGER.idFromName('global'))

const bearer = (request: Request) => /^Bearer (\S+)$/.exec(request.headers.get('Authorization') ?? '')?.[1]

/** A signed transaction Apple made for this app's relay subscription. */
async function checkedTransaction(env: AccountEnv, jws: string): Promise<{ transaction: AppleTransaction & { signedDate?: number } } | { error: string }> {
  let transaction: AppleTransaction & { signedDate?: number }
  try { transaction = await verifyAppleJws(jws, env.APPSTORE_TEST_ROOT ? { root: env.APPSTORE_TEST_ROOT } : {}) } catch { return { error: 'This purchase could not be checked with Apple' } }
  const bundles = (env.APPLE_AUDIENCES ?? '').split(',').map(value => value.trim())
  const products = (env.SUBSCRIPTION_PRODUCTS ?? '').split(',').map(value => value.trim()).filter(Boolean)
  if (!bundles.includes(transaction.bundleId) || !products.includes(transaction.productId)) return { error: 'This purchase is not the relay subscription' }
  if (typeof transaction.originalTransactionId !== 'string') return { error: 'This purchase is incomplete' }
  return { transaction }
}

/** Sets an account's subscription from a checked transaction, and remembers which account the purchase is. */
async function recordSubscription(env: AccountEnv, id: string, transaction: AppleTransaction & { signedDate?: number }): Promise<Response> {
  // A refunded or revoked purchase ends at its revocation; otherwise at its expiry.
  const until = transaction.revocationDate ?? transaction.expiresDate ?? 0
  await Promise.all([
    transaction.appAccountToken ? accountStub(env, `purchase:${transaction.appAccountToken}`).fetch('https://account/alias', { method: 'POST', body: JSON.stringify({ account: id }) }) : undefined,
    accountStub(env, `original:${transaction.originalTransactionId}`).fetch('https://account/alias', { method: 'POST', body: JSON.stringify({ account: id }) }),
  ])
  return accountStub(env, id).fetch(`https://account/subscription?id=${encodeURIComponent(id)}`, {
    method: 'POST', body: JSON.stringify({ until, originalTransactionId: transaction.originalTransactionId, ...(typeof transaction.signedDate === 'number' ? { signedAt: transaction.signedDate } : {}) }),
  })
}

/**
 * App Store Server Notifications V2: renewals, expiries, refunds. Set this
 * URL as the notification URL in App Store Connect. Apple retries until it
 * gets a 200, so anything already recorded or not ours is acknowledged.
 */
async function appStoreNotification(request: Request, env: AccountEnv): Promise<Response> {
  let signedPayload: unknown
  try { signedPayload = (await request.json() as { signedPayload?: unknown }).signedPayload } catch { return json({ error: 'Malformed' }, 400) }
  if (typeof signedPayload !== 'string') return json({ error: 'Malformed' }, 400)
  let notification: { notificationType?: string; data?: { bundleId?: string; signedTransactionInfo?: string } }
  try { notification = await verifyAppleJws(signedPayload, env.APPSTORE_TEST_ROOT ? { root: env.APPSTORE_TEST_ROOT } : {}) } catch { return json({ error: 'Not signed by Apple' }, 400) }
  const signedTransaction = notification.data?.signedTransactionInfo
  if (!signedTransaction) return json({ ok: true })
  const checked = await checkedTransaction(env, signedTransaction)
  if ('error' in checked) return json({ ok: true })
  const transaction = checked.transaction
  const alias = async (name: string) => {
    const response = await accountStub(env, name).fetch('https://account/alias')
    return response.ok ? (await response.json() as { account: string }).account : undefined
  }
  const id = (transaction.appAccountToken ? await alias(`purchase:${transaction.appAccountToken}`) : undefined) ?? await alias(`original:${transaction.originalTransactionId}`)
  if (!id) return json({ ok: true })
  await recordSubscription(env, id, transaction)
  return json({ ok: true })
}
