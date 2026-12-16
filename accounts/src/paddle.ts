/**
 * Paddle Billing, the merchant of record for Ambio Pro bought on the desktop
 * or the web (DECISIONS 2026-12-12): Paddle is the seller and handles tax.
 *
 * - Checkout: the accounts service creates a Paddle transaction for the
 *   organization's plan (custom_data names the organization) and the desktop
 *   opens its checkout URL in the browser.
 * - Webhooks: subscription events, signed with the notification secret
 *   (`Paddle-Signature: ts=…;h1=HMAC-SHA256(ts:body)`), become `subscription`
 *   rows like every other provider's.
 * - Manage: a customer portal session for the subscription's customer.
 */
import { productPlan, recordSubscription, type ProviderSubscription } from './billing.ts'
import type { AccountsEnv } from './env.ts'
import { HEADER, PAGE_STYLE, footer } from './brand.ts'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

/** Paddle's API: sandbox while testing, production once live. */
const apiBase = (env: AccountsEnv) => env.PADDLE_API_BASE ?? (env.PADDLE_ENVIRONMENT === 'production' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com')

export const paddleReady = (env: AccountsEnv) => !!(env.PADDLE_API_KEY && env.PADDLE_PRICE_MONTHLY)

async function paddle<T>(env: AccountsEnv, path: string, body: unknown): Promise<T> {
  const response = await fetch(`${apiBase(env)}${path}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.PADDLE_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = await response.json().catch(() => ({})) as { data?: T; error?: { detail?: string } }
  if (!response.ok || !result.data) throw new Error(result.error?.detail ?? `Paddle answered ${response.status}`)
  return result.data
}

/**
 * The organization's Paddle customer, so the checkout already knows the
 * email: the one an earlier subscription used, else one made for the email
 * (Paddle refuses a second customer with the same email and names the first).
 */
async function paddleCustomer(env: AccountsEnv, organizationId: string, email?: string): Promise<string | undefined> {
  const known = await env.DB.prepare('SELECT "customerRef" FROM "subscription" WHERE "organizationId" = ? AND "provider" = \'paddle\' AND "customerRef" IS NOT NULL ORDER BY "periodEnd" DESC LIMIT 1')
    .bind(organizationId).first<{ customerRef: string }>()
  if (known?.customerRef) return known.customerRef
  if (!email) return undefined
  try {
    return (await paddle<{ id: string }>(env, '/customers', { email })).id
  } catch (error) {
    return /ctm_[a-z0-9]+/.exec(error instanceof Error ? error.message : '')?.[0]
  }
}

/** A checkout for Ambio Pro, monthly or yearly, for this organization. */
export async function paddleCheckout(env: AccountsEnv, organizationId: string, interval: 'monthly' | 'yearly', email?: string): Promise<Response> {
  if (!paddleReady(env)) return json({ error: 'Buying on the computer is not set up yet. Get Ambio Pro in the iPhone app.' }, 503)
  const price = interval === 'yearly' ? env.PADDLE_PRICE_YEARLY : env.PADDLE_PRICE_MONTHLY
  if (!price) return json({ error: 'That plan is not available yet.' }, 400)
  try {
    const customer = await paddleCustomer(env, organizationId, email)
    const transaction = await paddle<{ checkout?: { url?: string } }>(env, '/transactions', {
      items: [{ price_id: price, quantity: 1 }],
      custom_data: { organizationId },
      ...(customer ? { customer_id: customer } : {}),
    })
    if (!transaction.checkout?.url) return json({ error: 'Paddle gave no checkout page. Set a default payment link in Paddle.' }, 502)
    return json({ url: transaction.checkout.url })
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 502)
  }
}

/**
 * Cancels, at once, every Paddle subscription the organization still pays
 * for, before its account is deleted: nothing would be left to stop the
 * billing afterwards. Throws when Paddle does not confirm, so the account is
 * kept and the person can try again.
 */
export async function cancelPaddleForDeletion(env: AccountsEnv, organizationId: string, now = Date.now()): Promise<void> {
  const rows = await env.DB.prepare('SELECT "providerRef" FROM "subscription" WHERE "organizationId" = ? AND "provider" = \'paddle\' AND "revoked" = 0 AND "periodEnd" > ?')
    .bind(organizationId, now).all<{ providerRef: string }>()
  if (!rows.results.length) return
  if (!env.PADDLE_API_KEY) throw new Error('Ambio Pro could not be cancelled. Cancel it under Manage Ambio Pro, then delete the account.')
  for (const { providerRef } of rows.results) {
    await paddle(env, `/subscriptions/${encodeURIComponent(providerRef)}/cancel`, { effective_from: 'immediately' })
  }
}

/** Paddle's page to change or cancel the organization's subscription. */
export async function paddlePortal(env: AccountsEnv, organizationId: string): Promise<Response> {
  const row = await env.DB.prepare('SELECT "customerRef", "providerRef" FROM "subscription" WHERE "organizationId" = ? AND "provider" = \'paddle\' ORDER BY "periodEnd" DESC LIMIT 1')
    .bind(organizationId).first<{ customerRef: string | null; providerRef: string }>()
  if (!row?.customerRef || !env.PADDLE_API_KEY) return json({ error: 'No subscription bought on the computer.' }, 404)
  try {
    const session = await paddle<{ urls?: { general?: { overview?: string } } }>(env, `/customers/${encodeURIComponent(row.customerRef)}/portal-sessions`, { subscription_ids: [row.providerRef] })
    const url = session.urls?.general?.overview
    return url ? json({ url }) : json({ error: 'Paddle gave no page.' }, 502)
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 502)
  }
}

async function hmacHex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)))
  return [...mac].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Checks `Paddle-Signature` against the raw body: Paddle's notification secret, within five minutes. */
export async function paddleSignatureValid(secret: string, header: string | null, body: string, now = Date.now()): Promise<boolean> {
  if (!secret || !header) return false
  const parts = Object.fromEntries(header.split(';').map(part => part.split('=') as [string, string]))
  const ts = Number(parts.ts)
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300 || !parts.h1) return false
  const expected = await hmacHex(secret, `${parts.ts}:${body}`)
  if (expected.length !== parts.h1.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ parts.h1.charCodeAt(i)
  return diff === 0
}

interface PaddleSubscription {
  id: string
  status: 'active' | 'trialing' | 'past_due' | 'paused' | 'canceled'
  customer_id?: string
  custom_data?: { organizationId?: string } | null
  items?: { price?: { id?: string } }[]
  current_billing_period?: { ends_at?: string } | null
  canceled_at?: string | null
  paused_at?: string | null
}

/** Paddle's webhook: subscription events update the organization's plan. Anything else is acknowledged. */
export async function paddleWebhook(env: AccountsEnv, request: Request): Promise<Response> {
  const body = await request.text()
  if (!await paddleSignatureValid(env.PADDLE_WEBHOOK_SECRET ?? '', request.headers.get('paddle-signature'), body)) return json({ error: 'Not signed by Paddle' }, 401)
  let event: { event_type?: string; occurred_at?: string; data?: PaddleSubscription }
  try { event = JSON.parse(body) } catch { return json({ error: 'Malformed' }, 400) }
  if (!event.event_type?.startsWith('subscription.') || !event.data?.id) return json({ ok: true })
  const sub = event.data
  const price = sub.items?.[0]?.price?.id ?? ''
  const plan = productPlan(env, 'paddle', price)
  const organizationId = sub.custom_data?.organizationId
    ?? (await env.DB.prepare('SELECT "organizationId" FROM "subscription" WHERE "provider" = \'paddle\' AND "providerRef" = ?').bind(sub.id).first<{ organizationId: string }>())?.organizationId
  if (!plan || !organizationId) return json({ ok: true })
  // An account deleted since: nothing to record (its subscription was cancelled with it).
  if (!await env.DB.prepare('SELECT 1 FROM "organization" WHERE "id" = ?').bind(organizationId).first()) return json({ ok: true })
  const signedAt = Date.parse(event.occurred_at ?? '') || Date.now()
  // Access lasts to the end of the period paid for; a cancelled or paused subscription ends when it stopped.
  const ended = sub.status === 'canceled' ? Date.parse(sub.canceled_at ?? '') || signedAt : sub.status === 'paused' ? Date.parse(sub.paused_at ?? '') || signedAt : undefined
  const record: ProviderSubscription = {
    provider: 'paddle',
    providerRef: sub.id,
    product: price,
    plan,
    periodEnd: ended ?? (Date.parse(sub.current_billing_period?.ends_at ?? '') || signedAt),
    revoked: false,
    signedAt,
    environment: env.PADDLE_ENVIRONMENT === 'production' ? 'production' : 'sandbox',
  }
  await recordSubscription(env, organizationId, record, Date.now(), sub.customer_id)
  return json({ ok: true })
}

/**
 * The checkout page: Paddle's default payment link points here. Paddle.js
 * opens the checkout for the `_ptxn` transaction in the address; when it
 * completes, the person goes back to Ambio, which learns the plan from
 * Paddle's webhook.
 */
export function paddlePayPage(env: AccountsEnv): Response {
  const config = JSON.stringify({ token: env.PADDLE_CLIENT_TOKEN ?? '', sandbox: env.PADDLE_ENVIRONMENT !== 'production' }).replace(/</g, '\\u003c')
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Ambio Pro</title>
<style>${PAGE_STYLE}
</style>
<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>
</head><body>${HEADER}<main><section><h1 id="title">Ambio Pro</h1><p id="text">Opening the checkout.</p></section></main>${footer('Sold by Paddle under Ambio\'s <a href="https://useambio.com/terms">terms of use</a>, <a href="https://useambio.com/privacy">privacy policy</a> and <a href="https://useambio.com/refunds">refund policy</a>.')}
<script>
const config = ${config};
const say = (title, text) => { document.getElementById('title').textContent = title; document.getElementById('text').textContent = text; };
if (!config.token || !window.Paddle) say('Checkout unavailable', 'Try again from Ambio in a moment.');
else {
  if (config.sandbox) Paddle.Environment.set('sandbox');
  Paddle.Initialize({ token: config.token, eventCallback: event => {
    if (event.name === 'checkout.completed') say('You have Ambio Pro', 'Go back to Ambio; it updates in a moment.');
    if (event.name === 'checkout.closed') say('Checkout closed', 'Nothing was charged. Start again from Ambio whenever you like.');
  } });
  if (!new URLSearchParams(location.search).get('_ptxn')) say('No checkout to open', 'Start from Ambio, in Settings, Account.');
}
</script></body></html>`
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'unsafe-inline' https://cdn.paddle.com https://*.paddle.com; style-src 'unsafe-inline' https://*.paddle.com; font-src 'self'; img-src https: data:; connect-src https://*.paddle.com; frame-src https://*.paddle.com; frame-ancestors 'none'",
    },
  })
}
