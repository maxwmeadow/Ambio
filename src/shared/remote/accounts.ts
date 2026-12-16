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
  reason?: 'allowance' | 'ceiling' | 'blocked'
}

/** A notice about the Free plan's relay allowance: at 80%, and when it is used. `key` is shown once. */
export interface AllowanceNotice { key: string; title: string; body: string }

export function allowanceNotice(view: AccountView): AllowanceNotice | undefined {
  const relay = view.relay
  if (!view.signedIn || view.plan === 'pro' || !relay || relay.reason === 'blocked' || relay.allowance <= 0) return undefined
  const month = new Date(relay.resetsAt).toISOString().slice(0, 7)
  const resets = new Date(relay.resetsAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
  if (!relay.allowed) {
    return { key: `${month}:used`, title: 'Ambio relay paused until ' + resets, body: "This month's free relay allowance is used. Your phone still reaches this computer at home and over Tailscale. Ambio Pro lifts the allowance." }
  }
  if (relay.used >= relay.allowance * 0.8) {
    return { key: `${month}:80`, title: "80% of this month's relay used", body: `The relay pauses when the free allowance is used, until ${resets}. Ambio Pro lifts the allowance.` }
  }
  return undefined
}

/** What the desktop shows about its Ambio account. */
export interface AccountView {
  signedIn: boolean
  email?: string
  name?: string
  /** The sign-in methods on the account: apple, google, github, email-otp. */
  signIns?: string[]
  /** Sign-ins that could be added: apple, google, github. */
  canAdd?: string[]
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
