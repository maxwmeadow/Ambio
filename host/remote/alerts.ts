/**
 * Notifications for paired phones (docs/REMOTE_AND_MOBILE_PLAN.md §8.4). A
 * phone registers its push token and a key; this decides what is worth an
 * alert, seals the words and hands them to the relay, which adds only a
 * generic line for when the phone cannot open them.
 */
import { createHash } from 'node:crypto'
import type { AlertFrame } from '../../relay/src/relay.ts'
import { alertText, readAlertChoices, type AlertChoices } from '../../src/shared/remote/alerts.ts'
import { principalKey, type CommittedChange } from '../../src/shared/remote/changes.ts'
import type { HostStore } from '../store/hostStore.ts'
import type { RemoteResult } from './commands.ts'
import { ConversationNews, type NewsEvent } from './conversationNews.ts'
import type { DeviceRecord, DeviceRegistry } from './devices.ts'
import type { RelayLink } from './relayLink.ts'
import { isPushToken, isSealKey, seal } from './seal.ts'

/** Where a phone's notifications go. Kept with its pairing, and gone with it. */
export interface PushTarget { token: string; key: string; bundle: string; choices: AlertChoices }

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
  private readonly news: ConversationNews

  constructor(sources: AlertSources) {
    this.sources = sources
    this.now = sources.now ?? Date.now
    this.news = new ConversationNews({ store: sources.store, delegated: sources.delegated, now: this.now, settled: () => this.flush() })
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

  clear() { this.news.clear() }

  changed(conversation: string, changes: CommittedChange[]) { this.news.changed(conversation, changes) }

  flush() {
    if (!this.news.waiting || this.news.settling) return
    const link = this.sources.link()
    const now = this.now()
    const current = this.news.current()
    if (link && link.state.kind !== 'online') return
    this.news.told()
    if (!link?.alerts) return
    for (const { id } of this.sources.devices.list()) {
      const device = this.sources.devices.active(id)
      if (device?.push && this.delivers(device.push)) this.alert(link, device, device.push, current, now)
    }
  }

  private alert(link: NonNullable<ReturnType<AlertSources['link']>>, device: DeviceRecord, target: PushTarget, current: NewsEvent[], now: number) {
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
