import { createCipheriv, randomBytes } from 'node:crypto'
import type { ActivityFrame } from '../../relay/src/relay.ts'
import type { CommittedChange } from '../../src/shared/remote/changes.ts'
import { finalPhase, finishedActivity, waitingUpdate, workPhase, type LookoutUpdate, type Phase } from '../../src/shared/remote/lookout.ts'
import type { HostStore } from '../store/hostStore.ts'
import type { DeviceGrants } from '../policy/authorization.ts'
import type { RemoteResult } from './commands.ts'
import type { RelayLink } from './relayLink.ts'

type Link = Pick<RelayLink, 'state' | 'activityBundle' | 'send'>
interface Watch {
  device: string
  token: string
  key: Buffer
  bundle: string
  conversation: string
  workspace: string
  turn: string
  preview: boolean
  expires: number
  work: Phase
  pending?: LookoutUpdate
  last?: string
  lastSent: number
}

// CryptoKit's AES.GCM.SealedBox.combined is nonce || ciphertext || tag.
export function sealUpdate(key: Buffer, update: LookoutUpdate) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  return Buffer.concat([nonce, cipher.update(JSON.stringify(update)), cipher.final(), cipher.getAuthTag()]).toString('base64')
}

/** One temporary subscription per paired phone. It outlives its socket, never a grant change. */
export class LookoutSubscriptions {
  private watches = new Map<string, Watch>()
  private timer?: ReturnType<typeof setTimeout>
  private readonly link: () => Link | undefined
  private readonly store: Pick<HostStore, 'summary' | 'openAttention'>
  private readonly grants: (device: string) => DeviceGrants | undefined

  constructor(link: () => Link | undefined, store: Pick<HostStore, 'summary' | 'openAttention'>, grants: (device: string) => DeviceGrants | undefined) {
    this.link = link
    this.store = store
    this.grants = grants
  }

  register(device: string, args: unknown): RemoteResult {
    const input = (args ?? {}) as Record<string, unknown>
    const { token, key, conversation, turn, bundle } = input
    if (input.stop === true) {
      if (this.watches.get(device)?.token === token) this.remove(device)
      return { ok: true, result: true }
    }
    const link = this.link()
    if (!link || link.state.kind !== 'online' || !link.activityBundle || link.activityBundle !== bundle)
      return { ok: false, error: { code: 'unavailable', message: 'This relay does not offer background updates.' } }
    if (typeof conversation !== 'string' || typeof turn !== 'string' ||
        typeof token !== 'string' || !/^[0-9a-f]{64,256}$/.test(token) ||
        typeof key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(key))
      return { ok: false, error: { code: 'invalid', message: 'Invalid activity.' } }
    const summary = this.store.summary(conversation)
    const grants = this.grants(device)
    if (!summary || !grants?.read || !grants.projects.includes(summary.workspaceId) || summary.activeTurnId !== turn)
      return { ok: false, error: { code: 'forbidden', message: 'This turn is unavailable.' } }
    const current = this.watches.get(device)
    if (current?.token === token && current.turn === turn && current.conversation === conversation && current.key.equals(Buffer.from(key, 'base64')))
      return { ok: true, result: true }
    this.watches.set(device, {
      device, bundle, conversation, workspace: summary.workspaceId, turn, token,
      key: Buffer.from(key, 'base64'), preview: input.preview === true,
      expires: Date.now() + 8 * 3600_000, work: 'working', lastSent: 0,
    })
    return { ok: true, result: true }
  }

  remove(device: string) { this.watches.delete(device) }

  clear() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.watches.clear()
  }

  changed(conversation: string, changes: CommittedChange[]) {
    for (const watch of this.watches.values()) {
      if (watch.conversation !== conversation) continue
      const now = Date.now()
      let ended: LookoutUpdate | undefined
      let answered = false
      for (const { change } of changes) {
        if (change.kind === 'item.settled' && change.turnId === watch.turn) watch.work = workPhase(change.item)
        if (change.kind === 'turn.ended' && change.turnId === watch.turn) ended = { phase: finalPhase(change.outcome), at: change.at }
        if (change.kind === 'attention.closed' && change.outcome === 'answered' && change.delivered) answered = true
      }
      const grants = this.grants(watch.device)
      const waiting = !ended && waitingUpdate(this.store.openAttention(conversation), watch.preview && !!grants?.approve, now)
      if (ended || waiting || !watch.pending || !finishedActivity(watch.pending.phase)) {
        watch.pending = ended || waiting || { phase: answered ? 'sent' : watch.work, at: now }
      }
    }
    if (this.watches.size) this.flush()
  }

  flush() {
    const now = Date.now()
    const link = this.link()
    for (const watch of this.watches.values()) {
      const grants = this.grants(watch.device)
      if (!grants?.read || !grants.projects.includes(watch.workspace) || now >= watch.expires) {
        this.remove(watch.device)
        continue
      }
      const update = watch.pending
      if (!update || link?.state.kind !== 'online' || link.activityBundle !== watch.bundle) continue
      const signature = JSON.stringify([update.phase, update.prompt, update.phase === 'waiting' && update.at])
      if (watch.last === signature) { watch.pending = undefined; continue }
      const event: ActivityFrame['event'] = finishedActivity(update.phase) ? 'end' : update.phase === 'waiting' ? 'waiting' : 'update'
      // Coalesce rapid tool changes and avoid APNs' same-second ordering ambiguity.
      const delay = watch.lastSent + (event === 'update' && update.phase !== 'sent' ? 5000 : 1050) - now
      if (delay > 0) {
        if (!this.timer) this.timer = setTimeout(() => { this.timer = undefined; this.flush() }, 550).unref()
        continue
      }
      link.send({ t: 'activity', token: watch.token, event, box: sealUpdate(watch.key, update),
        expires: Math.floor(Math.min(now + 900_000, update.prompt?.deadline ?? Infinity) / 1000) })
      watch.lastSent = now
      watch.last = signature
      watch.pending = update.phase === 'sent' ? { phase: watch.work, at: now } : undefined
      if (watch.pending && !this.timer) this.timer = setTimeout(() => { this.timer = undefined; this.flush() }, 1100).unref()
      if (event === 'end') this.remove(watch.device)
    }
  }
}
