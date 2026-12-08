/**
 * What Settings → Devices shows and changes about remote access
 * (docs/REMOTE_AND_MOBILE_PLAN.md §8.1): whether it is on, where it listens,
 * and the paired devices with what each may do.
 */
import type { EffectiveCapability } from './changes.ts'

export interface RemoteDeviceView {
  id: string
  name: string
  grants: { projects: string[]; read: boolean; converse: boolean; approve: boolean; git: boolean; ceiling: EffectiveCapability }
  pairedAt: number
  lastSeenAt?: number
  connected: boolean
}

export interface RemoteStatus {
  enabled: boolean
  keepAwakeWhilePluggedIn: boolean
  listening: boolean
  routes: string[]
  /** Why remote access is not listening while it is on. */
  problem?: string
  devices: RemoteDeviceView[]
}

/** A one-time pairing offer, shown as a QR code until it expires. */
export interface RemotePairing {
  url: string
  expiresAt: number
}

export interface RemoteGrantChange {
  projects?: string[]
  ceiling?: EffectiveCapability
  approve?: boolean
  converse?: boolean
}
