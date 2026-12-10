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
