/**
 * This computer's Ambio account (accounts/, DECISIONS 2026-12-12). Ambio
 * needs no account; Ambio's hosted relay does, signed in to the same account
 * as the phone. The computer signs in through the browser with the device
 * flow (RFC 8628): it shows a code, the person signs in and approves on the
 * accounts service's page, and the computer receives a session, kept sealed
 * by the key vault. Before each relay connection it fetches a fresh
 * entitlement token.
 */
import { ACCOUNTS_ORIGIN, type AccountRelayUse, type AccountView } from '../../src/shared/remote/accounts.ts'
import type { HostStore } from '../store/hostStore.ts'
import type { KeyVault } from './identity.ts'

const SESSION_KEY = 'ambio-account-session'
/** The desktop app's id in the device flow (accounts/src/auth.ts DESKTOP_CLIENT). */
const CLIENT_ID = 'ambio-desktop'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
/** Entitlement tokens last 15 minutes; one is fetched again after 10. */
const REFRESH_MS = 10 * 60_000

interface Me {
  user: { email: string; name?: string }
  /** The sign-in methods on the account: apple, google, github, email-otp. */
  signIns?: string[]
  plan: 'free' | 'pro'
  relay: AccountRelayUse
  subscription?: { provider: 'apple' | 'paddle' | 'google' | 'comp' }
  trialEnds?: number
  checkout?: { paddle?: boolean }
  /** Sign-ins the account could add in a browser. */
  providers?: string[]
  entitlement: string
}

export interface AmbioAccountOptions {
  store: HostStore
  vault: KeyVault
  /** Opens the sign-in page in the browser. */
  openUrl?: (url: string) => void
  onChange?: () => void
  origin?: string
  fetch?: typeof fetch
}

export class AmbioAccount {
  private readonly options: AmbioAccountOptions
  private session: string | undefined
  private loaded = false
  private me: Me | undefined
  private fetchedAt = 0
  private pending: { userCode: string; url: string; deviceCode: string; expiresAt: number } | undefined
  private poller: ReturnType<typeof setTimeout> | undefined
  private problem: string | undefined

  constructor(options: AmbioAccountOptions) { this.options = options }

  private get origin() { return this.options.origin ?? ACCOUNTS_ORIGIN }
  private get http() { return this.options.fetch ?? fetch }

  private async load() {
    if (this.loaded) return
    this.loaded = true
    const sealed = this.options.store.meta(SESSION_KEY)
    if (sealed) {
      try { this.session = await this.options.vault.open(sealed) } catch { this.session = undefined }
    }
  }

  private async save(session: string | undefined) {
    this.session = session
    this.me = undefined
    this.fetchedAt = 0
    const sealed = session ? await this.options.vault.seal(session) : ''
    this.options.store.transaction(() => this.options.store.setMeta(SESSION_KEY, sealed))
    this.options.onChange?.()
  }

  view(): AccountView {
    return {
      signedIn: !!this.session,
      ...(this.me ? { email: this.me.user.email, plan: this.me.plan, relay: this.me.relay, canBuy: !!this.me.checkout?.paddle } : {}),
      ...(this.me?.user.name ? { name: this.me.user.name } : {}),
      ...(this.me?.signIns ? { signIns: this.me.signIns } : {}),
      ...(this.me?.providers ? { canAdd: this.me.providers.filter(provider => !this.me!.signIns?.includes(provider)) } : {}),
      ...(this.me?.subscription ? { billedBy: this.me.subscription.provider } : {}),
      ...(this.me?.trialEnds ? { trialEnds: this.me.trialEnds } : {}),
      ...(this.pending ? { pending: { userCode: this.pending.userCode, url: this.pending.url } } : {}),
      ...(this.problem ? { problem: this.problem } : {}),
    }
  }

  /** Loads the session and the account, for Settings. */
  async open(): Promise<void> {
    await this.load()
    if (this.session && !this.me) await this.refresh().catch(() => {})
  }

  /** The account and a fresh entitlement token; signs out when the session ended. */
  async refresh(): Promise<Me | undefined> {
    await this.load()
    if (!this.session) return undefined
    const response = await this.http(`${this.origin}/v1/me`, { headers: { authorization: `Bearer ${this.session}` } })
    if (response.status === 401) { await this.save(undefined); return undefined }
    if (!response.ok) throw new Error(`Ambio accounts answered ${response.status}`)
    this.me = await response.json() as Me
    this.fetchedAt = Date.now()
    this.options.onChange?.()
    return this.me
  }

  /** The entitlement token for the hosted relay, fetched again when older than 10 minutes. */
  async entitlement(): Promise<string | undefined> {
    await this.load()
    if (!this.session) return undefined
    if (this.me && Date.now() - this.fetchedAt < REFRESH_MS) return this.me.entitlement
    return (await this.refresh().catch(() => this.me))?.entitlement
  }

  /** Starts signing in through the browser; the account follows once it is approved there. */
  async signIn(): Promise<AccountView> {
    await this.load()
    this.cancel()
    this.problem = undefined
    const response = await this.http(`${this.origin}/v1/auth/device/code`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: CLIENT_ID }) })
    if (!response.ok) throw new Error('Ambio accounts could not start signing in. Check the connection and try again.')
    const code = await response.json() as { device_code: string; user_code: string; verification_uri_complete?: string; verification_uri: string; expires_in: number; interval: number }
    const url = code.verification_uri_complete ?? `${code.verification_uri}?user_code=${encodeURIComponent(code.user_code)}`
    this.pending = { userCode: code.user_code, url: new URL(url, this.origin).toString(), deviceCode: code.device_code, expiresAt: Date.now() + code.expires_in * 1000 }
    this.options.openUrl?.(this.pending.url)
    this.poll(Math.max(1, code.interval) * 1000)
    this.options.onChange?.()
    return this.view()
  }

  /** Stops waiting for the browser. */
  cancel() {
    if (this.poller) clearTimeout(this.poller)
    this.poller = undefined
    if (this.pending) { this.pending = undefined; this.options.onChange?.() }
  }

  async signOut(): Promise<AccountView> {
    this.cancel()
    const session = this.session
    await this.save(undefined)
    if (session) await this.http(`${this.origin}/v1/auth/sign-out`, { method: 'POST', headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
    return this.view()
  }

  /**
   * Adds Apple, Google or GitHub to the account: the provider's sign-in opens
   * in the browser, and the account is checked again until it shows up.
   */
  async addSignIn(provider: string): Promise<void> {
    await this.load()
    if (!this.session) throw new Error('Sign in first.')
    const response = await this.http(`${this.origin}/v1/link/start`, { method: 'POST', headers: { authorization: `Bearer ${this.session}`, 'content-type': 'application/json' }, body: JSON.stringify({ provider }) })
    const result = await response.json().catch(() => ({})) as { url?: string; error?: string }
    if (!response.ok || !result.url?.startsWith('https://')) throw new Error(result.error ?? 'Ambio could not start adding that sign-in. Try again.')
    this.options.openUrl?.(result.url)
    const until = Date.now() + 5 * 60_000
    const check = async () => {
      const me = await this.refresh().catch(() => undefined)
      if (me?.signIns?.includes(provider) || Date.now() > until || !this.session) return
      setTimeout(() => void check(), 3000)
    }
    setTimeout(() => void check(), 3000)
  }

  /**
   * Deletes the account and what the accounts service keeps about it, then
   * signs out. A subscription is cancelled where it was bought.
   */
  async deleteAccount(): Promise<AccountView> {
    await this.load()
    if (!this.session) throw new Error('Sign in first.')
    const response = await this.http(`${this.origin}/v1/auth/delete-user`, { method: 'POST', headers: { authorization: `Bearer ${this.session}`, 'content-type': 'application/json' }, body: '{}' })
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { message?: string }
      throw new Error(body.message ?? 'Ambio could not delete the account. Sign out, sign in again, and retry.')
    }
    this.cancel()
    await this.save(undefined)
    return this.view()
  }

  /** Opens Paddle's checkout for Ambio Pro in the browser; the plan follows once Paddle tells the accounts service. */
  async buyPro(interval: 'monthly' | 'yearly'): Promise<void> {
    await this.billing('/v1/billing/paddle/checkout', { interval }, 'Ambio could not open the checkout. Try again.')
  }

  /** Opens Paddle's page to change or cancel Ambio Pro bought on a computer. */
  async managePro(): Promise<void> {
    await this.billing('/v1/billing/paddle/portal', {}, 'Ambio could not open the subscription page. Try again.')
  }

  private async billing(path: string, body: unknown, fallback: string) {
    await this.load()
    if (!this.session) throw new Error('Sign in first.')
    const response = await this.http(`${this.origin}${path}`, { method: 'POST', headers: { authorization: `Bearer ${this.session}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const result = await response.json().catch(() => ({})) as { url?: string; error?: string }
    if (!response.ok || !result.url?.startsWith('https://')) throw new Error(result.error ?? fallback)
    this.options.openUrl?.(result.url)
  }

  close() { this.cancel() }

  private poll(interval: number) {
    this.poller = setTimeout(() => void this.check(interval), interval)
    this.poller.unref?.()
  }

  private async check(interval: number) {
    const pending = this.pending
    if (!pending) return
    if (Date.now() > pending.expiresAt) { this.pending = undefined; this.problem = 'Signing in took too long. Try again.'; this.options.onChange?.(); return }
    let body: { access_token?: string; error?: string }
    try {
      const response = await this.http(`${this.origin}/v1/auth/device/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: DEVICE_GRANT, device_code: pending.deviceCode, client_id: CLIENT_ID }) })
      body = await response.json() as typeof body
    } catch {
      // Offline for a moment: keep waiting.
      return this.poll(interval)
    }
    if (this.pending !== pending) return
    if (body.access_token) {
      this.pending = undefined
      await this.save(body.access_token)
      await this.refresh().catch(() => {})
      return
    }
    if (body.error === 'authorization_pending') return this.poll(interval)
    if (body.error === 'slow_down') return this.poll(interval + 5000)
    this.pending = undefined
    this.problem = body.error === 'access_denied' ? 'Signing in was refused in the browser.' : 'Signing in did not finish. Try again.'
    this.options.onChange?.()
  }
}
