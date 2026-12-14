/**
 * Ambio accounts, as the desktop and the phone see them (accounts/,
 * DECISIONS 2026-12-12). Ambio needs no account; Ambio's hosted relay does,
 * with the computer and the phone signed in to the same one. Self-hosted
 * relays and Tailscale never see it.
 */

/** The accounts service. */
export const ACCOUNTS_ORIGIN = 'https://accounts.useambio.com'
/** Ambio's hosted relay. */
/** Ambio's website, with the terms and privacy policy the account and Ambio Pro are under. */
export const SITE_ORIGIN = 'https://useambio.com'
export const HOSTED_RELAY = 'wss://relay.useambio.com'
/** The hosted relay's addresses, the first one's earlier name included. */
const HOSTED_RELAY_HOSTS = new Set(['relay.useambio.com', 'ambio-relay.maxwmeadow.workers.dev'])

/** Whether a relay URL or route is Ambio's hosted relay, which needs the account. */
export function isHostedRelay(url: string): boolean {
  const host = /^wss?:\/\/([^/?#]+)/.exec(url)?.[1]
  return !!host && HOSTED_RELAY_HOSTS.has(host)
}

/** The account's plan and relay use, from the accounts service's /v1/me. */
export interface AccountRelayUse {
  used: number
  allowance: number
  resetsAt: number
  allowed: boolean
  reason?: 'allowance' | 'blocked'
}

/** What the desktop shows about its Ambio account. */
export interface AccountView {
  signedIn: boolean
  email?: string
  plan?: 'free' | 'pro'
  relay?: AccountRelayUse
  /** Whether Ambio Pro can be bought here (Paddle is set up), and who bills the current subscription. */
  canBuy?: boolean
  /** The end of a new account's Pro trial, while it lasts. */
  trialEnds?: number
  billedBy?: 'apple' | 'paddle' | 'google' | 'comp'
  /** Signing in through the browser: the code to check there, and the page. */
  pending?: { userCode: string; url: string }
  problem?: string
}
