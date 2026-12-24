/**
 * What Settings → Devices shows and changes about remote access
 * (docs/REMOTE_AND_MOBILE_PLAN.md §8.1): whether it is on, where it listens,
 * and the paired devices with what each may do.
 */
import type { AccountView } from './accounts.ts'
import type { EffectiveCapability } from './changes.ts'

export interface RemoteDeviceView {
  id: string
  name: string
  grants: { projects: string[]; allProjects?: boolean; read: boolean; converse: boolean; approve: boolean; git: boolean; ceiling: EffectiveCapability }
  pairedAt: number
  lastSeenAt?: number
  connected: boolean
}

/** How phones reach this computer: Ambio's relay, a relay of one's own, or Tailscale alone. */
export type RemoteWay = 'ambio' | 'custom' | 'tailscale'

export interface RemoteStatus {
  enabled: boolean
  /** Absent until remote access is set up. */
  way?: RemoteWay
  keepAwakeWhilePluggedIn: boolean
  listening: boolean
  routes: string[]
  /** Why remote access is not listening while it is on. */
  problem?: string
  /** The relay this computer links out to, so phones reach it without Tailscale. */
  relay?: { url: string; state: 'off' | 'connecting' | 'online' | 'offline'; error?: string; code?: number }
  /** The Ambio account: only Ambio's hosted relay needs it. */
  account: AccountView
  devices: RemoteDeviceView[]
}

/** A one-time pairing offer, shown as a QR code until it expires. */
export interface RemotePairing {
  url: string
  expiresAt: number
}

/** A relay URL a computer may use: `wss://`, or `ws://` on this computer for testing. */
export function relayUrlProblem(url: string): string | undefined {
  let parsed: URL
  try { parsed = new URL(url) } catch { return 'Enter the relay’s address, starting with wss://.' }
  if (parsed.protocol === 'wss:') return parsed.search || parsed.hash ? 'Enter the relay’s address without a query.' : undefined
  if (parsed.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) return undefined
  return 'A relay must use wss://, so the connection to it is encrypted.'
}

export interface RemoteGrantChange {
  projects?: string[]
  ceiling?: EffectiveCapability
  approve?: boolean
  converse?: boolean
}
