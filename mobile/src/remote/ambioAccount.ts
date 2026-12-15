/**
 * This phone's Ambio account (accounts/, DECISIONS 2026-12-12). Ambio needs
 * no account; Ambio's hosted relay does, and the computer must be signed in
 * to the same one. The phone signs in with Apple or an email code; the
 * session is kept in the Keychain, and a short-lived entitlement token from
 * the accounts service is added to hosted relay routes. Tailscale and
 * self-hosted relays never see it.
 */
import { useEffect, useState } from 'react'
import { AppState } from 'react-native'
import * as AppleAuthentication from 'expo-apple-authentication'
import * as Linking from 'expo-linking'
import * as SecureStore from 'expo-secure-store'
import * as WebBrowser from 'expo-web-browser'
import { ACCOUNTS_ORIGIN, isHostedRelay } from '@shared/remote/accounts.ts'
import { isRelayRoute } from '@shared/remote/protocol.ts'

const ITEM = 'ambio.account-session'
const keychain: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

export interface AccountStatus {
  user: { id: string; name: string; email: string }
  /** The sign-in methods on the account: apple, google, github, email-otp. */
  signIns: string[]
  organizationId: string
  plan: 'free' | 'pro'
  /** Passed to the App Store when buying, so the purchase names this account. */
  appAccountToken: string
  subscription?: { provider: string; periodEnd: number; environment?: string }
  /** The end of a new account's Pro trial, while it lasts. */
  trialEnds?: number
  relay: { used: number; allowance: number; resetsAt: number; allowed: boolean; reason?: 'allowance' | 'ceiling' | 'blocked' }
  entitlement: string
}

let session: string | undefined
let status: AccountStatus | undefined
/** Chosen on the welcome screen: set up over Tailscale or one's own relay, without an account. */
let withoutAccount = false
const WITHOUT_ACCOUNT_ITEM = 'ambio.setup.without-account'
/** When the entitlement was fetched; it lasts 15 minutes, so it is fetched again after 10. */
let fetchedAt = 0
const REFRESH_MS = 10 * 60_000
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }

/** Loads the session and keeps the entitlement fresh while the app is in use. */
export async function loadAmbioAccount() {
  session = await SecureStore.getItemAsync(ITEM, keychain) ?? undefined
  withoutAccount = await SecureStore.getItemAsync(WITHOUT_ACCOUNT_ITEM, keychain) === '1'
  changed()
  // The relay needs the account's token: connecting before it arrives is refused. Wait for it a moment; without a network, go on.
  if (session) await Promise.race([refreshAccount().catch(() => undefined), new Promise(resolve => setTimeout(resolve, 4000))])
  AppState.addEventListener('change', state => { if (state === 'active' && session && Date.now() - fetchedAt > REFRESH_MS) void refreshAccount().catch(() => {}) })
  setInterval(() => { if (session && AppState.currentState === 'active') void refreshAccount().catch(() => {}) }, REFRESH_MS)
}

async function saveSession(next: string | undefined) {
  session = next
  if (next) await SecureStore.setItemAsync(ITEM, next, keychain)
  else await SecureStore.deleteItemAsync(ITEM, keychain)
  if (!next) { status = undefined; fetchedAt = 0 }
  changed()
}

/** A route as the phone opens it: the hosted relay's carries the entitlement token. */
export function routeWithToken(route: string): string {
  // A stale token is used this once and replaced for the next try.
  const hosted = isRelayRoute(route) && isHostedRelay(route)
  if (session && Date.now() - fetchedAt > REFRESH_MS && hosted) void refreshAccount().catch(() => {})
  const token = status?.entitlement
  return token && hosted ? `${route}?token=${encodeURIComponent(token)}` : route
}

const request = async (path: string, init: RequestInit = {}) => fetch(`${ACCOUNTS_ORIGIN}${path}`, {
  ...init,
  headers: { 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session}` } : {}), ...(init.headers as Record<string, string> | undefined) },
})

async function errorOf(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => ({})) as { message?: string; error?: string }
  return new Error(body.message ?? body.error ?? fallback)
}

let refreshing: Promise<AccountStatus | undefined> | undefined

/** The account, its plan and usage, and a fresh entitlement token. */
export function refreshAccount(): Promise<AccountStatus | undefined> {
  refreshing ??= fetchAccount().finally(() => { refreshing = undefined })
  return refreshing
}

async function fetchAccount(): Promise<AccountStatus | undefined> {
  if (!session) return undefined
  const response = await request('/v1/me')
  if (response.status === 401) { await saveSession(undefined); return undefined }
  if (!response.ok) throw await errorOf(response, 'Ambio accounts did not answer. Try again.')
  status = await response.json() as AccountStatus
  fetchedAt = Date.now()
  changed()
  return status
}

async function signedInWith(response: Response): Promise<AccountStatus | undefined> {
  if (!response.ok) throw await errorOf(response, 'Could not sign you in. Try again.')
  const token = response.headers.get('set-auth-token')
  if (!token) throw new Error('Could not sign you in. Try again.')
  await saveSession(token)
  return refreshAccount()
}

export async function signInWithApple(): Promise<AccountStatus | undefined> {
  const credential = await AppleAuthentication.signInAsync({ requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL] })
  if (!credential.identityToken) throw new Error('Sign in with Apple gave no identity. Try again.')
  return signedInWith(await request('/v1/auth/sign-in/social', { method: 'POST', body: JSON.stringify({ provider: 'apple', idToken: { token: credential.identityToken } }) }))
}

/** Adds Sign in with Apple to the account signed in now, so either signs in to it. */
export async function linkApple(): Promise<AccountStatus | undefined> {
  const credential = await AppleAuthentication.signInAsync({ requestedScopes: [AppleAuthentication.AppleAuthenticationScope.EMAIL] })
  if (!credential.identityToken) throw new Error('Sign in with Apple gave no identity. Try again.')
  const response = await request('/v1/auth/link-social', { method: 'POST', body: JSON.stringify({ provider: 'apple', idToken: { token: credential.identityToken } }) })
  if (response.status === 409) throw new Error('That Apple ID already has its own Ambio account. Delete that account first, or sign in with it instead.')
  if (!response.ok) throw await errorOf(response, 'Could not add Sign in with Apple. Try again.')
  return refreshAccount()
}

/** The sign-ins the accounts service offers in a browser (Google, GitHub), besides Apple's own sheet and email. */
export async function browserSignIns(): Promise<('google' | 'github')[]> {
  const response = await request('/v1/providers')
  if (!response.ok) return []
  const { providers } = await response.json() as { providers: string[] }
  return providers.filter((provider): provider is 'google' | 'github' => provider === 'google' || provider === 'github')
}

/** Signs in with Google or GitHub in a private browser sheet, which hands the session back to the app. */
export async function signInWithBrowser(provider: 'google' | 'github'): Promise<AccountStatus | undefined> {
  const back = Linking.createURL('signed-in')
  const result = await WebBrowser.openAuthSessionAsync(
    `${ACCOUNTS_ORIGIN}/app/sign-in?provider=${provider}&return=${encodeURIComponent(back)}`, back, { preferEphemeralSession: true })
  if (result.type !== 'success') return undefined
  const { queryParams } = Linking.parse(result.url)
  const token = typeof queryParams?.token === 'string' ? queryParams.token : undefined
  if (!token) throw new Error('Could not sign you in. Try again.')
  await saveSession(token)
  return refreshAccount()
}

/** Adds Google or GitHub to the account signed in now, in a browser sheet. */
export async function addSignInWithBrowser(provider: 'google' | 'github'): Promise<AccountStatus | undefined> {
  const back = Linking.createURL('linked')
  const response = await request('/v1/link/start', { method: 'POST', body: JSON.stringify({ provider, return: back }) })
  if (!response.ok) throw await errorOf(response, 'Could not start adding that sign-in. Try again.')
  const { url } = await response.json() as { url: string }
  const result = await WebBrowser.openAuthSessionAsync(url, back)
  if (result.type !== 'success') return undefined
  const { queryParams } = Linking.parse(result.url)
  if (typeof queryParams?.error === 'string') {
    throw new Error(/already|linked|different/i.test(queryParams.error) ? 'That account already belongs to another Ambio account.' : 'Could not add that sign-in. Try again.')
  }
  return refreshAccount()
}

/** Emails a one-time sign-in code. */
export async function sendEmailCode(email: string): Promise<void> {
  const response = await request('/v1/auth/email-otp/send-verification-otp', { method: 'POST', body: JSON.stringify({ email, type: 'sign-in' }) })
  if (!response.ok) throw await errorOf(response, 'Could not send the code. Check the address and try again.')
}

export async function signInWithEmailCode(email: string, otp: string): Promise<AccountStatus | undefined> {
  return signedInWith(await request('/v1/auth/sign-in/email-otp', { method: 'POST', body: JSON.stringify({ email, otp }) }))
}

export async function signOut() {
  await request('/v1/auth/sign-out', { method: 'POST', body: '{}' }).catch(() => {})
  await saveSession(undefined)
}

/** Deletes the account and everything the accounts service keeps about it. An App Store subscription is cancelled in Settings. */
export async function deleteAccount() {
  const response = await request('/v1/auth/delete-user', { method: 'POST', body: '{}' })
  if (!response.ok) throw await errorOf(response, 'Could not delete the account. Sign out, sign in again, and retry.')
  await saveSession(undefined)
}

/** Whether this phone is signed in to an Ambio account. */
export const hasAccountSession = () => !!session

/** Sets up without an account (Tailscale or one's own relay), or goes back to signing in. */
export async function setWithoutAccount(chosen: boolean) {
  withoutAccount = chosen
  if (chosen) await SecureStore.setItemAsync(WITHOUT_ACCOUNT_ITEM, '1', keychain)
  else await SecureStore.deleteItemAsync(WITHOUT_ACCOUNT_ITEM, keychain)
  changed()
}

export function useAmbioAccount(): { signedIn: boolean; status: AccountStatus | undefined; withoutAccount: boolean } {
  const [, setTick] = useState(0)
  useEffect(() => {
    const listener = () => setTick(tick => tick + 1)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [])
  return { signedIn: !!session, status, withoutAccount }
}

/** Ambio Pro in the App Store (accounts/wrangler.jsonc PRODUCTS). */
export const PRO_PRODUCTS = { monthly: 'com.maxwmeadow.ambio.subscription.monthly', yearly: 'com.maxwmeadow.ambio.subscription.yearly' } as const
const PRO_SKUS: string[] = Object.values(PRO_PRODUCTS)

let storeReady: Promise<void> | undefined
/** A purchase waiting for the accounts service to record it. */
let buying: ((result: AccountStatus | Error) => void) | undefined

/**
 * Connects to the App Store once. A purchase, made now or finished later
 * (Ask to Buy, an interrupted payment), is sent to the accounts service and
 * only then finished, so a purchase is never lost.
 */
function store(): Promise<void> {
  storeReady ??= (async () => {
    const iap = await import('expo-iap')
    await iap.initConnection()
    iap.purchaseUpdatedListener(purchase => {
      if (!PRO_SKUS.includes(purchase.productId) || !purchase.purchaseToken) return
      void (async () => {
        const done = buying
        buying = undefined
        try {
          const next = await sendPurchase(purchase.purchaseToken!)
          await iap.finishTransaction({ purchase, isConsumable: false })
          done?.(next)
        } catch (error) {
          done?.(error instanceof Error ? error : new Error(String(error)))
        }
      })()
    })
    iap.purchaseErrorListener(error => {
      const done = buying
      buying = undefined
      done?.(new Error(error.code === 'user-cancelled' ? 'cancelled' : error.message))
    })
  })()
  return storeReady
}

async function sendPurchase(transaction: string): Promise<AccountStatus> {
  if (!session) throw new Error('Sign in first.')
  const response = await request('/v1/billing/apple', { method: 'POST', body: JSON.stringify({ transaction }) })
  if (!response.ok) throw await errorOf(response, 'Ambio could not record the purchase. Try Restore purchases.')
  await refreshAccount()
  return status!
}

/** Ambio Pro's prices as the App Store shows them here. */
export async function proPrices(): Promise<{ monthly?: string; yearly?: string }> {
  await store()
  const iap = await import('expo-iap')
  const products = await iap.fetchProducts({ skus: PRO_SKUS, type: 'subs' }) ?? []
  const price = (sku: string) => products.find(product => product.id === sku)?.displayPrice
  return { monthly: price(PRO_PRODUCTS.monthly), yearly: price(PRO_PRODUCTS.yearly) }
}

/** Buys Ambio Pro for this account. Resolves once the accounts service has recorded it. */
export async function buyPro(sku: string, appAccountToken: string): Promise<AccountStatus | undefined> {
  await store()
  const iap = await import('expo-iap')
  const recorded = new Promise<AccountStatus | Error>(resolve => { buying = resolve })
  await iap.requestPurchase({ type: 'subs', request: { apple: { sku, appAccountToken } } })
  const result = await recorded
  if (result instanceof Error) { if (result.message === 'cancelled') return undefined; throw result }
  return result
}

/** Sends the App Store's current subscription again: a renewal, or a purchase made on another phone. */
export async function restorePurchases(): Promise<AccountStatus | undefined> {
  await store()
  const iap = await import('expo-iap')
  const purchases = await iap.getAvailablePurchases()
  let next: AccountStatus | undefined
  for (const purchase of purchases.filter(item => PRO_SKUS.includes(item.productId) && item.purchaseToken)) next = await sendPurchase(purchase.purchaseToken!)
  return next ?? await refreshAccount()
}
