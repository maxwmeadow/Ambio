/**
 * Notifications for paired phones (docs/REMOTE_AND_MOBILE_PLAN.md §8.4). A
 * phone registers its push token and a key; this decides what is worth an
 * alert, seals the words and hands them to the relay, which adds only a
 * generic line for when the phone cannot open them.
 */
import { createHash } from 'node:crypto'
import type { AlertFrame } from '../../relay/src/relay.ts'
import { alertText, endedAlert, readAlertChoices, type AlertChoices, type AlertKind } from '../../src/shared/remote/alerts.ts'
import { principalKey, type CommittedChange } from '../../src/shared/remote/changes.ts'
import type { HostStore } from '../store/hostStore.ts'
import type { RemoteResult } from './commands.ts'
import type { DeviceRecord, DeviceRegistry } from './devices.ts'
import type { RelayLink } from './relayLink.ts'
import { isPushToken, isSealKey, seal } from './seal.ts'

/** Where a phone's notifications go. Kept with its pairing, and gone with it. */
export interface PushTarget { token: string; key: string; bundle: string; choices: AlertChoices }

/** Only what just happened: a replay, or a run read back later, never buzzes a phone. */
const FRESH_MS = 2 * 60_000
/** How long an alert waits for the relay to come back. A request waits as long as it is open. */
const KEEP_MS = 10 * 60_000
/** Long enough for several at once to become one, and for an answer at the computer to come first. */
const SETTLE_MS = 1500
const PENDING_MAX = 200

interface Pending { kind: AlertKind; conversation: string; id: string; at: number; answer?: string }

export interface AlertSources {
  link: () => Pick<RelayLink, 'state' | 'activityBundle' | 'alerts' | 'send'> | undefined
  store: Pick<HostStore, 'summary' | 'openAttention' | 'seen'>
  devices: Pick<DeviceRegistry, 'list' | 'active' | 'setPush'>
  host: string
  projectName: (workspaceId: string) => string | undefined
  /** A team's task or a session an agent started: whoever started it hears when it ends, not the person. */
  delegated: (workspaceId: string, conversationId: string) => boolean
  now?: () => number
}

export class PhoneAlerts {
  private readonly sources: AlertSources
  private readonly now: () => number
  private pending: Pending[] = []
  private timer?: ReturnType<typeof setTimeout>

  constructor(sources: AlertSources) {
    this.sources = sources
    this.now = sources.now ?? Date.now
  }

  /**
   * A phone says where its notifications go, or that it wants none. `delivers`:
   * whether this computer's relay can send them to that app, also said to a phone
   * that wants none, so it only offers what works; null while it is connecting.
   */
  register(device: string, args: unknown): RemoteResult {
    const input = (args ?? {}) as Record<string, unknown>
    const { token, key, bundle } = input
    if (input.stop === true) {
      this.sources.devices.setPush(device, undefined)
      return { ok: true, result: { delivers: this.offers(bundle) } }
    }
    if (!isPushToken(token) || !isSealKey(key) || typeof bundle !== 'string' || !bundle || bundle.length > 100)
      return { ok: false, error: { code: 'invalid', message: 'Invalid notification address.' } }
    const target: PushTarget = { token, key, bundle, choices: readAlertChoices(input.choices) }
    this.sources.devices.setPush(device, target)
    return { ok: true, result: { delivers: this.offers(bundle) } }
  }

  /** Whether this phone hears by notification that a request waits, so its Live Activity need not buzz too. */
  tellsOfWaiting(device: string): boolean {
    const target = this.sources.devices.active(device)?.push
    return !!target?.choices.waiting && this.delivers(target)
  }

  /** Apple says nothing receives this address any more: the app was removed. */
  gone(token: string) {
    for (const device of this.sources.devices.list()) if (device.push?.token === token) this.sources.devices.setPush(device.id, undefined)
  }

  clear() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending = []
  }

  changed(conversation: string, changes: CommittedChange[]) {
    const now = this.now()
    for (const { change } of changes) {
      if (change.kind === 'attention.opened') {
        const { attention } = change
        if ((attention.kind === 'permission' || attention.kind === 'question') && now - attention.askedAt < FRESH_MS)
          this.pending.push({ kind: 'waiting', conversation, id: attention.id, at: attention.askedAt })
      } else if (change.kind === 'turn.ended') {
        const kind = endedAlert(change.outcome)
        if (kind && now - change.at < FRESH_MS) this.pending.push({ kind, conversation, id: change.turnId, at: change.at, ...(change.answer ? { answer: change.answer } : {}) })
      }
    }
    if (this.pending.length > PENDING_MAX) this.pending = this.pending.slice(-PENDING_MAX)
    if (this.pending.length && !this.timer) this.timer = setTimeout(() => { this.timer = undefined; this.flush() }, SETTLE_MS).unref()
  }

  flush() {
    if (!this.pending.length || this.timer) return
    const link = this.sources.link()
    const now = this.now()
    // What was answered, or carried on into another turn, is no longer news.
    const current = this.pending.flatMap(item => {
      const summary = this.sources.store.summary(item.conversation)
      if (!summary) return []
      if (item.kind === 'waiting') {
        const request = this.sources.store.openAttention(item.conversation).find(entry => entry.id === item.id)
        return request ? [{ ...item, summary, request }] : []
      }
      return summary.status === 'idle' && now - item.at < KEEP_MS && !this.sources.delegated(summary.workspaceId, summary.id) ? [{ ...item, summary }] : []
    })
    if (link && link.state.kind !== 'online') {
      const kept = new Set(current.map(item => item.id))
      this.pending = this.pending.filter(item => kept.has(item.id))
      return
    }
    this.pending = []
    if (!link?.alerts) return
    for (const { id } of this.sources.devices.list()) {
      const device = this.sources.devices.active(id)
      if (device?.push && this.delivers(device.push)) this.alert(link, device, device.push, current, now)
    }
  }

  private alert(link: NonNullable<ReturnType<AlertSources['link']>>, device: DeviceRecord, target: PushTarget, current: (Pending & Parameters<typeof alertText>[0][number])[], now: number) {
    if (!device.grants.read) return
    const seen = this.sources.store.seen(principalKey({ kind: 'device', deviceId: device.id, name: device.name }))
    const mine = current.filter(item => target.choices[item.kind] && device.grants.projects.includes(item.summary.workspaceId) &&
      // Already read on that phone.
      (item.kind === 'waiting' || (seen.get(item.conversation) ?? 0) < item.at))
    const made = alertText(mine, this.sources.host, this.sources.projectName)
    if (!made) return
    const key = Buffer.from(target.key, 'base64')
    link.send({
      t: 'alert', token: target.token, kind: made.kind, box: seal(key, made.text),
      // The next about the same conversation replaces it; the relay cannot tell which conversation that is.
      collapse: createHash('sha256').update(key).update(made.text.conversation ?? '').digest('base64url').slice(0, 32),
      expires: Math.floor(now / 1000) + (made.kind === 'waiting' ? 24 * 3600 : 6 * 3600),
    } satisfies AlertFrame)
  }

  private offers(bundle: unknown): boolean | null {
    const link = this.sources.link()
    if (!link) return false
    return link.state.kind === 'online' ? link.alerts && link.activityBundle === bundle : null
  }

  private delivers(target: PushTarget): boolean {
    return !!this.offers(target.bundle)
  }
}
