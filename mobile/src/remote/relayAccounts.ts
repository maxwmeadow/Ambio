/**
 * This phone's accounts on hosted relays (relay/src/cloudflare/accounts.ts,
 * DECISIONS 2026-12-06 D4). The hosted relay carries a phone's sessions only
 * for a signed-in account; the phone signs in with Apple, and the relay's own
 * token is kept in the Keychain per relay and added to its routes. Computers
 * never sign in.
 */
import { useEffect, useState } from 'react'
import * as AppleAuthentication from 'expo-apple-authentication'
import * as SecureStore from 'expo-secure-store'
import { isRelayRoute } from '@shared/remote/protocol.ts'

const ITEM = 'ambio.relay-accounts'
const keychain: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY }

export interface RelayAccountStatus {
  id: string
  /** Passed to the App Store when buying, so the purchase names this account. */
  appAccountToken: string
  used: number
  allowance: number
  subscribed: boolean
  subscribedUntil?: number
  allowed: boolean
  reason?: 'allowance' | 'blocked'
}

/** Tokens by relay origin (`https://host`), in memory once loaded so a route can be decorated at once. */
let tokens: Record<string, string> = {}
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }

export async function loadRelayAccounts() {
  try { tokens = JSON.parse(await SecureStore.getItemAsync(ITEM, keychain) ?? '{}') } catch { tokens = {} }
  changed()
}

async function save(next: Record<string, string>) {
  tokens = next
  await SecureStore.setItemAsync(ITEM, JSON.stringify(next), keychain)
  changed()
}

/** The relay's web origin for one of its routes: `wss://host/v1/connect/id` is `https://host`. */
export function relayOrigin(route: string): string | undefined {
  if (!isRelayRoute(route)) return undefined
  const match = /^(wss?):\/\/([^/]+)/.exec(route)
  return match ? `${match[1] === 'wss' ? 'https' : 'http'}://${match[2]}` : undefined
}

/** A route as the phone opens it: a relay route carries this phone's account token for that relay. */
export function routeWithToken(route: string): string {
  const origin = relayOrigin(route)
  const token = origin ? tokens[origin] : undefined
  return token ? `${route}?token=${encodeURIComponent(token)}` : route
}

export const signedIn = (origin: string) => !!tokens[origin]

export async function signInWithApple(origin: string): Promise<RelayAccountStatus> {
  const credential = await AppleAuthentication.signInAsync({ requestedScopes: [] })
  if (!credential.identityToken) throw new Error('Sign in with Apple gave no identity. Try again.')
  const response = await fetch(`${origin}/v1/account/apple`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identityToken: credential.identityToken }) })
  const body = await response.json().catch(() => ({})) as { token?: string; account?: RelayAccountStatus; error?: string }
  if (!response.ok || !body.token || !body.account) throw new Error(body.error ?? 'The relay could not sign you in. Try again.')
  await save({ ...tokens, [origin]: body.token })
  return body.account
}

export async function relayAccountStatus(origin: string): Promise<RelayAccountStatus | undefined> {
  const token = tokens[origin]
  if (!token) return undefined
  const response = await fetch(`${origin}/v1/account`, { headers: { Authorization: `Bearer ${token}` } })
  if (response.status === 401) { await signOutOfRelay(origin); return undefined }
  if (!response.ok) throw new Error('The relay did not answer. Try again.')
  return await response.json() as RelayAccountStatus
}

export async function signOutOfRelay(origin: string) {
  const { [origin]: _gone, ...rest } = tokens
  await save(rest)
}

/** Re-renders when this phone signs in or out of a relay. */
export function useRelayAccounts(): Record<string, string> {
  const [, setTick] = useState(0)
  useEffect(() => {
    const listener = () => setTick(tick => tick + 1)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [])
  return tokens
}

/** The relay subscription in the App Store (relay/wrangler.jsonc SUBSCRIPTION_PRODUCTS). */
export const RELAY_PRODUCT = 'com.maxwmeadow.ambio.relay.monthly'

let storeReady: Promise<void> | undefined
/** Purchases waiting for the relay to record them, by relay origin. */
const buying = new Map<string, (result: RelayAccountStatus | Error) => void>()

/**
 * Connects to the App Store once. A purchase, made now or finished later
 * (Ask to Buy, an interrupted payment), is sent to the relay that asked for
 * it and only then finished, so a purchase is never lost.
 */
function store(): Promise<void> {
  storeReady ??= (async () => {
    const iap = await import('expo-iap')
    await iap.initConnection()
    iap.purchaseUpdatedListener(purchase => {
      if (purchase.productId !== RELAY_PRODUCT || !purchase.purchaseToken) return
      void (async () => {
        const origins = buying.size ? [...buying.keys()] : Object.keys(tokens)
        for (const origin of origins) {
          try {
            const status = await sendPurchase(origin, purchase.purchaseToken!)
            await iap.finishTransaction({ purchase, isConsumable: false })
            buying.get(origin)?.(status)
            buying.delete(origin)
            return
          } catch (error) {
            buying.get(origin)?.(error instanceof Error ? error : new Error(String(error)))
            buying.delete(origin)
          }
        }
      })()
    })
    iap.purchaseErrorListener(error => {
      for (const [origin, done] of buying) { done(new Error(error.code === 'user-cancelled' ? 'cancelled' : error.message)); buying.delete(origin) }
    })
  })()
  return storeReady
}

async function sendPurchase(origin: string, transaction: string): Promise<RelayAccountStatus> {
  const token = tokens[origin]
  if (!token) throw new Error('Sign in first.')
  const response = await fetch(`${origin}/v1/account/subscription`, { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ transaction }) })
  const body = await response.json().catch(() => ({})) as RelayAccountStatus & { error?: string }
  if (!response.ok) throw new Error(body.error ?? 'The relay could not record the purchase. Try Restore.')
  return body
}

/** The subscription's price as the App Store shows it here, for the button. */
export async function relayProductPrice(): Promise<string | undefined> {
  await store()
  const iap = await import('expo-iap')
  const products = await iap.fetchProducts({ skus: [RELAY_PRODUCT], type: 'subs' })
  return products?.[0]?.displayPrice
}

/** Buys the subscription for this relay's account. Resolves once the relay has recorded it. */
export async function subscribeToRelay(origin: string, appAccountToken: string): Promise<RelayAccountStatus | undefined> {
  await store()
  const iap = await import('expo-iap')
  const recorded = new Promise<RelayAccountStatus | Error>(resolve => buying.set(origin, resolve))
  await iap.requestPurchase({ type: 'subs', request: { apple: { sku: RELAY_PRODUCT, appAccountToken } } })
  const result = await recorded
  if (result instanceof Error) { if (result.message === 'cancelled') return undefined; throw result }
  return result
}

/** Sends the App Store's current subscription to the relay again: a renewal, or a purchase made on another phone. */
export async function restoreRelayPurchases(origin: string): Promise<RelayAccountStatus | undefined> {
  await store()
  const iap = await import('expo-iap')
  const purchases = await iap.getAvailablePurchases()
  let status: RelayAccountStatus | undefined
  for (const purchase of purchases.filter(item => item.productId === RELAY_PRODUCT && item.purchaseToken)) {
    status = await sendPurchase(origin, purchase.purchaseToken!)
  }
  return status
}
