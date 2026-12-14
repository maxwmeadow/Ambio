/**
 * The Ambio accounts service (Cloudflare Worker, D1). Ambio itself never
 * needs it: it serves only the services Ambio hosts (docs/DECISIONS.md
 * 2026-12-12).
 *
 *   /v1/auth/*                    sign-in (Better Auth: auth.ts)
 *   GET /v1/me                    the account, its plan, usage and an entitlement token
 *   POST /v1/billing/apple        records an App Store purchase the app made
 *   POST /v1/appstore/notifications  App Store Server Notifications V2
 *   POST /v1/usage                the relay's usage batches (USAGE_SECRET)
 *   GET /v1/entitlements/key      the public key entitlement tokens are signed with
 *   POST /v1/billing/paddle/checkout  a Paddle checkout for Ambio Pro (the desktop)
 *   POST /v1/billing/paddle/portal    Paddle's page to manage it
 *   POST /v1/paddle/webhook       Paddle's subscription events
 *   GET /pay                      Paddle's default payment link: opens the checkout
 *   GET /device                   where the desktop's browser sign-in lands
 *   /admin                        the admin page, behind Cloudflare Access (admin.ts)
 */
import GEIST from './fonts/geist.woff2'
import { appAccountToken, verifyAppleJws, type AppleTransaction } from './appstore.ts'
import { DESKTOP_CLIENT, appleWebReady, authFor } from './auth.ts'
import { addRelayUsage, entitlementFor, organizationFor, organizationStatus, productPlan, recordSubscription, type ProviderSubscription } from './billing.ts'
import { adminRoute } from './admin.ts'
import { appSignInPage, devicePage, messagePage } from './devicePage.ts'
import { paddleCheckout, paddlePayPage, paddlePortal, paddleReady, paddleWebhook } from './paddle.ts'
import { entitlementPublicKey } from './entitlement.ts'
import type { AccountsEnv } from './env.ts'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const list = (value: string | undefined) => (value ?? '').split(',').map(item => item.trim()).filter(Boolean)

/** Compares secrets without leaking where they differ. */
function sameSecret(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** The sign-ins offered in a browser: Apple's web flow when set up, Google and GitHub when their keys are. */
const webProviders = (env: AccountsEnv) => [
  ...(appleWebReady(env) ? ['apple'] : []),
  ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? ['google'] : []),
  ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET ? ['github'] : []),
]

const LINK_TICKET_MS = 10 * 60_000
const PROVIDER_NAMES: Record<string, string> = { apple: 'Apple', google: 'Google', github: 'GitHub' }
const randomTicket = () => { const bytes = crypto.getRandomValues(new Uint8Array(24)); return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') }
const linkedPage = (title: string, text: string) => new Response(messagePage(title, text), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-ancestors 'none'" } })

/** Only the Ambio app's own link schemes (ambio, ambio-dev) receive a session. */
const isAppReturn = (value: string) => /^ambio(-[a-z0-9-]+)?:\/\/[\w./-]*$/.test(value)

async function signedIn(env: AccountsEnv, request: Request) {
  const session = await (await authFor(env)).api.getSession({ headers: request.headers })
  if (!session) return undefined
  const organizationId = await organizationFor(env.DB, session.user, (session.session as { activeOrganizationId?: string | null }).activeOrganizationId)
  return { ...session, organizationId }
}

/** A signed App Store transaction for an Ambio plan, as a subscription record. */
async function appleSubscription(env: AccountsEnv, jws: string): Promise<{ sub: ProviderSubscription; transaction: AppleTransaction } | { error: string }> {
  let transaction: AppleTransaction & { signedDate?: number }
  try { transaction = await verifyAppleJws(jws, env.APPSTORE_TEST_ROOT ? { root: env.APPSTORE_TEST_ROOT } : {}) } catch { return { error: 'This purchase could not be checked with Apple' } }
  const plan = productPlan(env, 'apple', transaction.productId)
  if (!list(env.APPLE_AUDIENCES).includes(transaction.bundleId) || !plan) return { error: 'This purchase is not an Ambio plan' }
  if (typeof transaction.originalTransactionId !== 'string') return { error: 'This purchase is incomplete' }
  return {
    transaction,
    sub: {
      provider: 'apple',
      providerRef: transaction.originalTransactionId,
      product: transaction.productId,
      plan,
      // A refunded or revoked purchase ends at its revocation; otherwise at its expiry.
      periodEnd: transaction.revocationDate ?? transaction.expiresDate ?? 0,
      revoked: transaction.revocationDate !== undefined,
      signedAt: typeof transaction.signedDate === 'number' ? transaction.signedDate : Date.now(),
      ...(transaction.environment ? { environment: transaction.environment } : {}),
    },
  }
}

/**
 * App Store Server Notifications V2: renewals, expiries, refunds. Apple
 * retries until it gets a 200, so anything already recorded or not ours is
 * acknowledged.
 */
async function appStoreNotification(env: AccountsEnv, request: Request): Promise<Response> {
  let signedPayload: unknown
  try { signedPayload = (await request.json() as { signedPayload?: unknown }).signedPayload } catch { return json({ error: 'Malformed' }, 400) }
  if (typeof signedPayload !== 'string') return json({ error: 'Malformed' }, 400)
  let notification: { data?: { signedTransactionInfo?: string } }
  try { notification = await verifyAppleJws(signedPayload, env.APPSTORE_TEST_ROOT ? { root: env.APPSTORE_TEST_ROOT } : {}) } catch { return json({ error: 'Not signed by Apple' }, 400) }
  const signed = notification.data?.signedTransactionInfo
  if (!signed) return json({ ok: true })
  const checked = await appleSubscription(env, signed)
  if ('error' in checked) return json({ ok: true })
  const { sub, transaction } = checked
  const byToken = transaction.appAccountToken
    ? await env.DB.prepare('SELECT "organizationId" FROM "app_account_token" WHERE "token" = ?').bind(transaction.appAccountToken).first<{ organizationId: string }>()
    : null
  const byRef = byToken ?? await env.DB.prepare('SELECT "organizationId" FROM "subscription" WHERE "provider" = \'apple\' AND "providerRef" = ?').bind(sub.providerRef).first<{ organizationId: string }>()
  if (byRef) await recordSubscription(env, byRef.organizationId, sub)
  return json({ ok: true })
}

export default {
  async fetch(request: Request, env: AccountsEnv): Promise<Response> {
    const url = new URL(request.url)
    const path = url.pathname

    if (path === '/admin' || path.startsWith('/admin/')) return adminRoute(env, request, path)
    if (path.startsWith('/v1/auth/')) return (await authFor(env)).handler(request)

    if (path === '/fonts/geist.woff2') return new Response(GEIST, { headers: { 'content-type': 'font/woff2', 'cache-control': 'public, max-age=31536000, immutable' } })

    if (path === '/v1/providers' && request.method === 'GET') return Response.json({ providers: webProviders(env) })

    // The phone's Google and GitHub sign-in: a browser sheet signs in here, then hands the session back to the app.
    if (path === '/app/sign-in' && request.method === 'GET') {
      const provider = url.searchParams.get('provider') ?? ''
      const back = url.searchParams.get('return') ?? ''
      if (!webProviders(env).includes(provider) || !isAppReturn(back)) return new Response('Not found', { status: 404 })
      return new Response(appSignInPage(provider, `/app/signed-in?return=${encodeURIComponent(back)}`), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'" } })
    }
    if (path === '/app/signed-in' && request.method === 'GET') {
      const back = url.searchParams.get('return') ?? ''
      if (!isAppReturn(back)) return new Response('Not found', { status: 404 })
      const session = await (await authFor(env)).api.getSession({ headers: request.headers })
      const target = new URL(back)
      if (session) target.searchParams.set('token', session.session.token)
      else target.searchParams.set('error', url.searchParams.get('error') ?? 'not-signed-in')
      return new Response(null, { status: 302, headers: { location: target.toString(), 'cache-control': 'no-store' } })
    }

    // Adding a sign-in method to the account signed in on a computer or phone: a one-time ticket opens the provider in a browser.
    if (path === '/v1/link/start' && request.method === 'POST') {
      const session = await signedIn(env, request)
      const bearer = request.headers.get('authorization')?.replace(/^Bearer /i, '')
      if (!session || !bearer) return json({ error: 'Sign in first' }, 401)
      const body = await request.json().catch(() => ({})) as { provider?: string; return?: string }
      if (!body.provider || !webProviders(env).includes(body.provider)) return json({ error: 'That sign-in is not available.' }, 400)
      if (body.return !== undefined && !isAppReturn(body.return)) return json({ error: 'Not allowed' }, 400)
      const ticket = randomTicket()
      const now = Date.now()
      await env.DB.prepare('INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), `link:${ticket}`, JSON.stringify({ session: bearer, provider: body.provider, back: body.return }), new Date(now + LINK_TICKET_MS).toISOString(), new Date(now).toISOString(), new Date(now).toISOString()).run()
      return json({ url: `${env.BASE_URL}/app/link?ticket=${ticket}` })
    }
    if (path === '/app/link' && request.method === 'GET') {
      const ticket = url.searchParams.get('ticket') ?? ''
      const row = ticket ? await env.DB.prepare('SELECT "id", "value", "expiresAt" FROM "verification" WHERE "identifier" = ?').bind(`link:${ticket}`).first<{ id: string; value: string; expiresAt: string }>() : null
      if (row) await env.DB.prepare('DELETE FROM "verification" WHERE "id" = ?').bind(row.id).run()
      if (!row || Date.parse(row.expiresAt) < Date.now()) return linkedPage('This link has expired', 'Start again from Ambio.')
      const { session, provider, back } = JSON.parse(row.value) as { session: string; provider: string; back?: string }
      const done = `/app/linked?provider=${encodeURIComponent(provider)}${back ? `&return=${encodeURIComponent(back)}` : ''}`
      const started = await (await authFor(env)).handler(new Request(`${env.BASE_URL}/v1/auth/link-social`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json', origin: env.BASE_URL },
        body: JSON.stringify({ provider, callbackURL: done, errorCallbackURL: done }),
      }))
      const result = await started.json().catch(() => ({})) as { url?: string }
      if (!started.ok || !result.url) return linkedPage('This sign-in could not be added', 'Sign in to Ambio again, then try again.')
      const headers = new Headers({ location: result.url, 'cache-control': 'no-store' })
      for (const cookie of started.headers.getSetCookie()) headers.append('set-cookie', cookie)
      return new Response(null, { status: 302, headers })
    }
    if (path === '/app/linked' && request.method === 'GET') {
      const provider = url.searchParams.get('provider') ?? ''
      const error = url.searchParams.get('error')
      const back = url.searchParams.get('return')
      if (back && isAppReturn(back)) {
        const target = new URL(back)
        target.searchParams.set(error ? 'error' : 'linked', error ?? provider)
        return new Response(null, { status: 302, headers: { location: target.toString(), 'cache-control': 'no-store' } })
      }
      const name = PROVIDER_NAMES[provider] ?? 'That sign-in'
      if (error) return linkedPage(`${name} wasn’t added`, /already|linked|different/i.test(error) ? `That ${name} account already belongs to another Ambio account.` : 'Close this tab and try again from Ambio.')
      return linkedPage(`${name} added`, `You can now sign in to Ambio with ${name}. Close this tab and go back to Ambio.`)
    }

    if (path === '/device' && request.method === 'GET') {
      return new Response(devicePage({ userCode: url.searchParams.get('user_code') ?? '', providers: webProviders(env) }), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'" } })
    }

    if (path === '/v1/me' && request.method === 'GET') {
      const session = await signedIn(env, request)
      if (!session) return json({ error: 'Sign in first' }, 401)
      const status = await organizationStatus(env, session.organizationId)
      const signIns = await env.DB.prepare('SELECT "providerId" FROM "account" WHERE "userId" = ?').bind(session.user.id).all<{ providerId: string }>()
      return json({
        user: { id: session.user.id, name: session.user.name, email: session.user.email },
        // Every account with an email can also sign in with an emailed code.
        signIns: [...new Set([...signIns.results.map(row => row.providerId), ...(session.user.email ? ['email-otp'] : [])])],
        ...status,
        // Where Pro can be bought: the App Store always, Paddle once it is set up.
        checkout: { paddle: paddleReady(env) },
        // Sign-ins the account could add in a browser.
        providers: webProviders(env),
        entitlement: await entitlementFor(env, status),
      })
    }

    if (path === '/v1/billing/paddle/checkout' && request.method === 'POST') {
      const session = await signedIn(env, request)
      if (!session) return json({ error: 'Sign in first' }, 401)
      const body = await request.json().catch(() => ({})) as { interval?: string }
      return paddleCheckout(env, session.organizationId, body.interval === 'yearly' ? 'yearly' : 'monthly', session.user.email)
    }

    if (path === '/v1/billing/paddle/portal' && request.method === 'POST') {
      const session = await signedIn(env, request)
      if (!session) return json({ error: 'Sign in first' }, 401)
      return paddlePortal(env, session.organizationId)
    }

    if (path === '/v1/paddle/webhook' && request.method === 'POST') return paddleWebhook(env, request)
    if (path === '/pay' && request.method === 'GET') return paddlePayPage(env)

    if (path === '/v1/billing/apple' && request.method === 'POST') {
      const session = await signedIn(env, request)
      if (!session) return json({ error: 'Sign in first' }, 401)
      let body: { transaction?: unknown }
      try { body = await request.json() } catch { return json({ error: 'Send the signed transaction as JSON' }, 400) }
      if (typeof body.transaction !== 'string') return json({ error: 'Send the signed transaction' }, 400)
      const checked = await appleSubscription(env, body.transaction)
      if ('error' in checked) return json({ error: checked.error }, 400)
      if (checked.transaction.appAccountToken !== await appAccountToken(session.organizationId)) return json({ error: 'This purchase belongs to another account' }, 403)
      const result = await recordSubscription(env, session.organizationId, checked.sub)
      if (result === 'other-organization') return json({ error: 'This purchase belongs to another account' }, 403)
      const status = await organizationStatus(env, session.organizationId)
      return json({ ...status, entitlement: await entitlementFor(env, status) })
    }

    if (path === '/v1/appstore/notifications' && request.method === 'POST') return appStoreNotification(env, request)

    if (path === '/v1/usage' && request.method === 'POST') {
      const auth = request.headers.get('authorization') ?? ''
      if (!sameSecret(auth.replace(/^Bearer /, ''), env.USAGE_SECRET ?? '')) return json({ error: 'Unauthorized' }, 401)
      let body: { usage?: Record<string, number> }
      try { body = await request.json() } catch { return json({ error: 'Malformed' }, 400) }
      return json({ stopped: await addRelayUsage(env, body.usage ?? {}) })
    }

    if (path === '/v1/entitlements/key' && request.method === 'GET') return json({ alg: 'Ed25519', key: await entitlementPublicKey(env.ENTITLEMENT_KEY) })

    if (path === '/v1/test/outbox' && env.TEST_MODE === '1') {
      const row = await env.DB.prepare('SELECT "otp" FROM "test_outbox" WHERE "email" = ?').bind(url.searchParams.get('email')).first<{ otp: string }>()
      return row ? json(row) : json({ error: 'No code' }, 404)
    }

    if (path === '/' || path === '/v1') return json({ service: 'ambio-accounts', desktopClient: DESKTOP_CLIENT })
    return json({ error: 'Not found' }, 404)
  },
}
