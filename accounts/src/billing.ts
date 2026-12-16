/**
 * Plans, subscriptions and usage. Plans belong to organizations; every user
 * has a personal one. Free and Pro only: Pro grows with new hosted features.
 * Each payment provider's adapter turns its purchases and notices into one
 * `subscription` row (recordSubscription); a plan bought anywhere works
 * everywhere.
 */
import { appAccountToken } from './appstore.ts'
import type { AccountsEnv, D1Database } from './env.ts'
import { signEntitlement } from './entitlement.ts'

export type Plan = 'free' | 'pro'

const MB = 1024 * 1024
const GB = 1024 * MB

/** Free: 250 MB of hosted relay a month; Pro: a fair-use ceiling that only stops runaway use. */
export function relayAllowance(env: AccountsEnv, plan: Plan): number {
  const free = Number(env.FREE_RELAY_BYTES) || 250 * MB
  const pro = Number(env.PRO_RELAY_BYTES) || 20 * GB
  return plan === 'pro' ? pro : free
}

/**
 * How far past the allowance the relay still carries a phone, read-only. It
 * keeps reading cheap to allow while a runaway account still stops.
 */
export function relayCeiling(env: AccountsEnv, plan: Plan): number {
  return relayAllowance(env, plan) * (Number(env.RELAY_CEILING_FACTOR) || 4)
}

/** The plan a provider's product grants, from PRODUCTS (`apple:<product>=pro,...`). */
export function productPlan(env: AccountsEnv, provider: string, product: string): Plan | undefined {
  // Paddle's Ambio Pro prices are set on their own (PADDLE_PRICE_MONTHLY, PADDLE_PRICE_YEARLY).
  if (provider === 'paddle' && product && (product === env.PADDLE_PRICE_MONTHLY || product === env.PADDLE_PRICE_YEARLY)) return 'pro'
  for (const entry of (env.PRODUCTS ?? '').split(',')) {
    const [key, plan] = entry.trim().split('=')
    if (key === `${provider}:${product}` && (plan === 'pro' || plan === 'free')) return plan
  }
  return undefined
}

/** The usage period: the calendar month in UTC, e.g. "2026-12". */
export const period = (now = Date.now()) => new Date(now).toISOString().slice(0, 7)

/** When the current period's allowance resets. */
export function resetsAt(now = Date.now()): number {
  const date = new Date(now)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

export const personalId = (userId: string) => `personal_${userId}`

/**
 * The user's personal organization, made on first use. Teams later add
 * organizations with more members; the plan always belongs to one.
 */
export async function personalOrganization(db: D1Database, user: { id: string; name?: string | null }, now = Date.now()): Promise<string> {
  const id = personalId(user.id)
  const created = new Date(now).toISOString()
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO "organization" ("id", "name", "slug", "createdAt", "metadata") VALUES (?, ?, ?, ?, ?)')
      .bind(id, user.name || 'Personal', id, created, JSON.stringify({ personal: true })),
    db.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") SELECT ?, ?, ?, \'owner\', ? WHERE NOT EXISTS (SELECT 1 FROM "member" WHERE "organizationId" = ? AND "userId" = ?)')
      .bind(`member_${user.id}`, id, user.id, created, id, user.id),
  ])
  return id
}

/** Everything kept for a deleted user's personal organization: membership, usage, purchases, its App Store token. */
export async function deletePersonalOrganization(db: D1Database, userId: string): Promise<void> {
  const id = personalId(userId)
  await db.batch([
    db.prepare('DELETE FROM "member" WHERE "userId" = ?').bind(userId),
    ...['subscription', 'usage', 'app_account_token', 'blocked', 'invitation'].map(table => db.prepare(`DELETE FROM "${table}" WHERE "organizationId" = ?`).bind(id)),
    db.prepare('DELETE FROM "organization" WHERE "id" = ?').bind(id),
  ])
}

/** The organization a signed-in user is acting for: the active one they belong to, else their personal one. */
export async function organizationFor(db: D1Database, user: { id: string; name?: string | null }, active?: string | null): Promise<string> {
  if (active) {
    const member = await db.prepare('SELECT 1 FROM "member" WHERE "organizationId" = ? AND "userId" = ?').bind(active, user.id).first()
    if (member) return active
  }
  return personalOrganization(db, user)
}

export interface OrganizationStatus {
  organizationId: string
  plan: Plan
  /** Passed to the App Store when buying, so the purchase names this organization. */
  appAccountToken: string
  subscription?: { provider: string; periodEnd: number; environment?: string }
  /** Ambio Pro for a new account's first days, without a subscription: when it ends. */
  trialEnds?: number
  /** `allowance`: sending is paused but the phone still reads; `ceiling` and `blocked`: the relay carries nothing. */
  relay: { used: number; allowance: number; resetsAt: number; allowed: boolean; reason?: 'allowance' | 'ceiling' | 'blocked' }
}

/** When a new organization's Pro trial ends (TRIAL_DAYS after it was made), or undefined without one. */
export function trialEnds(env: AccountsEnv, createdAt: string | number | null | undefined): number | undefined {
  const days = env.TRIAL_DAYS === undefined ? 14 : Number(env.TRIAL_DAYS)
  const created = typeof createdAt === 'number' ? createdAt : Date.parse(createdAt ?? '')
  return days > 0 && Number.isFinite(created) ? created + days * 86_400_000 : undefined
}

export async function organizationStatus(env: AccountsEnv, organizationId: string, now = Date.now()): Promise<OrganizationStatus> {
  const db = env.DB
  const token = await appAccountToken(organizationId)
  const [subscription, usage, blocked, , organization] = await Promise.all([
    db.prepare('SELECT "provider", "plan", "periodEnd", "environment" FROM "subscription" WHERE "organizationId" = ? AND "revoked" = 0 AND "periodEnd" > ? ORDER BY "periodEnd" DESC LIMIT 1')
      .bind(organizationId, now).first<{ provider: string; plan: Plan; periodEnd: number; environment: string | null }>(),
    db.prepare('SELECT "relayBytes" FROM "usage" WHERE "organizationId" = ? AND "period" = ?').bind(organizationId, period(now)).first<{ relayBytes: number }>(),
    db.prepare('SELECT 1 FROM "blocked" WHERE "organizationId" = ?').bind(organizationId).first(),
    db.prepare('INSERT OR IGNORE INTO "app_account_token" ("token", "organizationId") VALUES (?, ?)').bind(token, organizationId).run(),
    db.prepare('SELECT "createdAt" FROM "organization" WHERE "id" = ?').bind(organizationId).first<{ createdAt: string }>(),
  ])
  const trialEnd = subscription ? undefined : trialEnds(env, organization?.createdAt)
  const trial = trialEnd !== undefined && now < trialEnd ? trialEnd : undefined
  const plan: Plan = subscription?.plan ?? (trial ? 'pro' : 'free')
  const used = usage?.relayBytes ?? 0
  const allowance = relayAllowance(env, plan)
  const reason = blocked ? 'blocked' as const : used >= relayCeiling(env, plan) ? 'ceiling' as const : used >= allowance ? 'allowance' as const : undefined
  return {
    organizationId,
    plan,
    appAccountToken: token,
    ...(subscription ? { subscription: { provider: subscription.provider, periodEnd: subscription.periodEnd, ...(subscription.environment ? { environment: subscription.environment } : {}) } } : {}),
    ...(trial ? { trialEnds: trial } : {}),
    relay: { used, allowance, resetsAt: resetsAt(now), allowed: !reason, ...(reason ? { reason } : {}) },
  }
}

/** An entitlement token for what the organization may use now. */
export const entitlementFor = (env: AccountsEnv, status: OrganizationStatus, now = Date.now()) =>
  signEntitlement(env.ENTITLEMENT_KEY, { org: status.organizationId, plan: status.plan, relay: status.relay.allowed, ...(status.relay.reason ? { reason: status.relay.reason } : {}) }, now)

/** What a provider adapter reports about one subscription. */
export interface ProviderSubscription {
  provider: 'apple' | 'paddle' | 'google' | 'comp'
  /** The provider's id for the subscription. */
  providerRef: string
  product: string
  plan: Plan
  /** When access ends: the period end, or the revocation time if refunded or revoked. */
  periodEnd: number
  revoked: boolean
  /** When the provider stated this; older news never overrides newer. */
  signedAt: number
  environment?: string
}

/**
 * Records a subscription for an organization. A subscription already
 * recorded for another organization stays with it: a purchase belongs to
 * whoever bought it.
 */
export async function recordSubscription(env: AccountsEnv, organizationId: string, sub: ProviderSubscription, now = Date.now(), customerRef?: string): Promise<'recorded' | 'stale' | 'other-organization'> {
  const existing = await env.DB.prepare('SELECT "organizationId", "signedAt" FROM "subscription" WHERE "provider" = ? AND "providerRef" = ?')
    .bind(sub.provider, sub.providerRef).first<{ organizationId: string; signedAt: number }>()
  if (existing && existing.organizationId !== organizationId) return 'other-organization'
  if (existing && existing.signedAt > sub.signedAt) return 'stale'
  await env.DB.prepare(`INSERT INTO "subscription" ("id", "organizationId", "provider", "providerRef", "product", "plan", "periodEnd", "revoked", "signedAt", "environment", "updatedAt", "customerRef")
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT ("provider", "providerRef") DO UPDATE SET "product" = excluded."product", "plan" = excluded."plan", "periodEnd" = excluded."periodEnd",
      "revoked" = excluded."revoked", "signedAt" = excluded."signedAt", "environment" = excluded."environment", "updatedAt" = excluded."updatedAt",
      "customerRef" = coalesce(excluded."customerRef", "subscription"."customerRef")`)
    .bind(crypto.randomUUID(), organizationId, sub.provider, sub.providerRef, sub.product, sub.plan, sub.periodEnd, sub.revoked ? 1 : 0, sub.signedAt, sub.environment ?? null, now, customerRef ?? null)
    .run()
  return 'recorded'
}

/**
 * Adds a batch of relay usage (bytes per organization) to this period, and
 * returns the organizations that may no longer use the relay, so it ends
 * their sessions.
 */
export async function addRelayUsage(env: AccountsEnv, usage: Record<string, number>, now = Date.now()): Promise<{ stopped: string[]; limited: string[] }> {
  const entries = Object.entries(usage).filter(([org, bytes]) => typeof org === 'string' && Number.isFinite(bytes) && bytes > 0)
  if (!entries.length) return { stopped: [], limited: [] }
  const month = period(now)
  // Usage for an organization that no longer exists (deleted) is dropped by the foreign key check.
  await env.DB.batch(entries.map(([org, bytes]) => env.DB.prepare(
    'INSERT INTO "usage" ("organizationId", "period", "relayBytes") SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM "organization" WHERE "id" = ?) ON CONFLICT ("organizationId", "period") DO UPDATE SET "relayBytes" = "relayBytes" + excluded."relayBytes"',
  ).bind(org, month, Math.round(bytes), org)))
  // Limited: the phone keeps reading, the computer refuses new messages. Stopped: the relay carries nothing.
  const stopped: string[] = []
  const limited: string[] = []
  for (const [org] of entries) {
    const { relay } = await organizationStatus(env, org, now)
    if (relay.reason === 'allowance') limited.push(org)
    else if (relay.reason) stopped.push(org)
  }
  return { stopped, limited }
}
