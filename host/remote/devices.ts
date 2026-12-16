/**
 * Paired devices and what each may do (docs/REMOTE_AND_MOBILE_PLAN.md §7.7,
 * §14.4). A device's id is the hash of its pairing key. A device not seen for
 * 30 days must pair again.
 */
import type { Principal } from '../../src/shared/remote/changes.ts'
import type { DeviceGrants } from '../policy/authorization.ts'
import type { HostStore } from '../store/hostStore.ts'
import { keyId } from './identity.ts'

export const DEVICE_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000

export interface DeviceRecord {
  id: string
  name: string
  keys: { pairing: string; noise?: string; presence?: string }
  grants: DeviceGrants
  pairedAt: number
  lastSeenAt?: number
  revokedAt?: number
}

export class DeviceRegistry {
  private readonly store: HostStore
  private readonly now: () => number
  private readonly allProjects: () => string[]

  constructor(store: HostStore, now: () => number = Date.now, allProjects: () => string[] = () => []) {
    this.store = store
    this.now = now
    this.allProjects = allProjects
  }

  add(name: string, pairingKey: string, grants: DeviceGrants): DeviceRecord {
    const id = keyId(pairingKey)
    const at = this.now()
    const record: DeviceRecord = { id, name: name.slice(0, 80) || 'Phone', keys: { pairing: pairingKey }, grants, pairedAt: at, lastSeenAt: at }
    this.store.transaction(() => this.store.saveDevice(id, record, at))
    return record
  }

  list(): DeviceRecord[] {
    return this.store.devices<DeviceRecord>()
  }

  /** A device that may connect: paired, not revoked, seen within 30 days. */
  active(id: string): DeviceRecord | undefined {
    const record = this.store.device<DeviceRecord>(id)
    if (!record || record.revokedAt) return undefined
    if (this.now() - (record.lastSeenAt ?? record.pairedAt) > DEVICE_EXPIRY_MS) return undefined
    return record.grants.allProjects ? { ...record, grants: { ...record.grants, projects: this.allProjects() } } : record
  }

  seen(id: string) {
    const record = this.store.device<DeviceRecord>(id)
    if (record && !record.revokedAt) this.store.transaction(() => this.store.saveDevice(id, { ...record, lastSeenAt: this.now() }, record.pairedAt))
  }

  setGrants(id: string, grants: DeviceGrants): DeviceRecord | undefined {
    const record = this.store.device<DeviceRecord>(id)
    if (!record || record.revokedAt) return undefined
    const next = { ...record, grants }
    this.store.transaction(() => this.store.saveDevice(id, next, record.pairedAt))
    return next
  }

  /** Records the device's static Noise key, from its first end-to-end session. */
  setNoiseKey(id: string, noise: string) {
    const record = this.store.device<DeviceRecord>(id)
    if (!record || record.revokedAt || record.keys.noise === noise) return
    this.store.transaction(() => this.store.saveDevice(id, { ...record, keys: { ...record.keys, noise } }, record.pairedAt))
  }

  revoke(id: string): boolean {
    const record = this.store.device<DeviceRecord>(id)
    if (!record || record.revokedAt) return false
    this.store.transaction(() => this.store.saveDevice(id, { ...record, revokedAt: this.now() }, record.pairedAt))
    return true
  }

  /** The grants of an active device principal, for authorization. */
  grantsFor = (principal: Principal): DeviceGrants | undefined =>
    principal.kind === 'device' ? this.active(principal.deviceId)?.grants : undefined
}
