/**
 * The one way anything changes a conversation (docs/REMOTE_AND_MOBILE_PLAN.md
 * §7.3). Commands from every principal, effect results and engine reports go
 * through `decide*`, and what they produce commits in one transaction with the
 * command's receipt and any outbox effects. Subscribers hear about it after
 * the commit.
 *
 * The decider does no I/O and the store is synchronous, so a command runs from
 * start to commit without yielding: commands on a conversation are serialized
 * by construction, and two racing sends cannot both start a turn.
 */
import { createHash, randomUUID } from 'node:crypto'
import { principalKey, type CommittedChange, type Principal } from '../../src/shared/remote/changes.ts'
import type { CommandReceipt, HostStore, OpenResult, OutboxEffect, PageLimits } from '../store/hostStore.ts'
import { decideCommand, decideEffect, decideReport, type Decision, type DecisionState, type EffectOutcome, type EngineReport, type HostCommand } from './decide.ts'

export interface ServiceOptions {
  now?: () => number
  newId?: (prefix: string) => string
}

type Listener = (changes: CommittedChange[]) => void

/** JSON with sorted keys, so the same request always has the same fingerprint. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

export const fingerprint = (command: HostCommand) => createHash('sha256').update(canonicalJson(command)).digest('hex')

export class ConversationService {
  private readonly listeners = new Set<Listener>()
  private readonly workListeners = new Set<() => void>()
  private readonly now: () => number
  private readonly newId: (prefix: string) => string

  readonly store: HostStore

  constructor(store: HostStore, options: ServiceOptions = {}) {
    this.store = store
    this.now = options.now ?? Date.now
    this.newId = options.newId ?? (prefix => `${prefix}_${randomUUID()}`)
  }

  /** Hears every committed change, after its transaction commits. */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Hears that new outbox effects were committed (the effect worker). */
  onWork(listener: () => void): () => void {
    this.workListeners.add(listener)
    return () => this.workListeners.delete(listener)
  }

  /**
   * Runs a principal's command once per request id. A retry with the same id
   * and payload returns the first receipt without running anything; the same
   * id with a different payload is refused and changes nothing.
   */
  execute(principal: Principal, requestId: string, command: HostCommand): CommandReceipt {
    const key = principalKey(principal)
    const print = fingerprint(command)
    let committed: CommittedChange[] = []
    let queued = false
    const receipt = this.store.transaction(() => {
      const earlier = this.store.receipt(key, requestId)
      if (earlier) {
        if (earlier.fingerprint === print) return earlier
        return {
          principal: key, requestId, fingerprint: print, op: command.op, outcome: 'rejected' as const,
          error: { code: 'invalid' as const, message: 'This request id was already used for a different request' }, createdAt: this.now(),
        }
      }
      const now = this.now()
      const conversationId = 'conversationId' in command ? command.conversationId : undefined
      const decision = decideCommand(conversationId ? this.decisionState(conversationId) : undefined, command, { now, newId: this.newId, by: principal, commandId: requestId })
      const target = decision.conversationId ?? conversationId
      const receipt: CommandReceipt = {
        principal: key, requestId, fingerprint: print, op: command.op,
        workspaceId: 'workspaceId' in command ? command.workspaceId : this.store.summary(conversationId ?? '')?.workspaceId,
        ...(target ? { conversationId: target } : {}),
        outcome: decision.error ? decision.error.outcome : 'accepted',
        ...(decision.result !== undefined ? { result: decision.result } : {}),
        ...(decision.error ? { error: { code: decision.error.code, message: decision.error.message } } : {}),
        createdAt: now,
      }
      if (!decision.error && target) ({ committed, queued } = this.commit(target, decision, now))
      this.store.saveReceipt(receipt)
      return receipt
    })
    this.announce(committed, queued)
    return receipt
  }

  /** An engine's report about a turn it runs. Needs no receipt: ingest is the only caller. */
  report(report: EngineReport): CommittedChange[] {
    return this.reportAll([report])
  }

  /**
   * Several reports in one transaction, each decided against the state the one
   * before it left: ingesting a run's history commits once, not once per item.
   * `at`: when it happened, for old history read back now, so it is neither
   * new nor unread.
   */
  reportAll(reports: readonly EngineReport[], at?: number): CommittedChange[] {
    if (!reports.length) return []
    const committed: CommittedChange[] = []
    this.store.transaction(() => {
      for (const report of reports) {
        const now = at ?? this.now()
        const decision = decideReport(this.reportState(report), report, now)
        if (decision.error) continue
        committed.push(...this.commit(decision.conversationId ?? report.conversationId, decision, now).committed)
      }
    })
    this.announce(committed, false)
    return committed
  }

  /** The effect worker's result for an effect: marks it and commits what follows, together. */
  completeEffect(effect: OutboxEffect, outcome: EffectOutcome | { status: 'retired' }): CommittedChange[] {
    const conversationId = (effect.input as { conversationId: string }).conversationId
    const state = outcome.status === 'done' ? 'done' : outcome.status === 'retired' ? 'retired' : 'failed'
    const result = outcome.status === 'done' ? outcome.result : outcome.status === 'failed' ? { error: outcome.error } : outcome.status === 'unknown' ? { unknown: outcome.detail } : undefined
    return this.apply(conversationId, now => {
      this.store.setEffectState(effect.id, state, now, result)
      return decideEffect(this.decisionState(conversationId), effect, outcome, now)
    })
  }

  open(conversationId: string, afterRev?: number, limits?: PageLimits): OpenResult | undefined {
    return this.store.open(conversationId, afterRev, limits)
  }

  private apply(conversationId: string, decide: (now: number) => Decision): CommittedChange[] {
    let committed: CommittedChange[] = []
    let queued = false
    this.store.transaction(() => {
      const now = this.now()
      const decision = decide(now)
      if (!decision.error) ({ committed, queued } = this.commit(conversationId, decision, now))
    })
    this.announce(committed, queued)
    return committed
  }

  private commit(conversationId: string, decision: Decision, now: number) {
    const committed = this.store.appendChanges(conversationId, decision.changes, now)
    for (const effect of decision.effects) {
      this.store.addEffect({ id: this.newId('effect'), lane: conversationId, kind: effect.kind, input: effect.input, idempotencyKey: effect.idempotencyKey, createdAt: now })
    }
    return { committed, queued: decision.effects.length > 0 }
  }

  /** The state a report is decided against, with the turn and item it names. */
  private reportState(report: EngineReport): DecisionState | undefined {
    const state = this.decisionState(report.conversationId)
    if (!state || !('turnId' in report)) return state
    const turn = this.store.turn(report.conversationId, report.turnId)
    const item = report.kind === 'engine.item' && turn ? this.store.item(report.conversationId, report.turnId, report.item.id) : undefined
    return { ...state, ...(turn ? { turn: { id: turn.id, ended: !!turn.ended } } : {}), ...(item ? { item } : {}) }
  }

  private decisionState(conversationId: string): DecisionState | undefined {
    const summary = this.store.summary(conversationId)
    return summary && { summary, attention: this.store.openAttention(conversationId) }
  }

  private announce(committed: CommittedChange[], queued: boolean) {
    // A listener's failure must not look like the command's: it has committed.
    const call = (listener: () => void) => { try { listener() } catch (error) { console.error('Conversation listener failed', error) } }
    if (committed.length) for (const listener of this.listeners) call(() => listener(committed))
    if (queued) for (const listener of this.workListeners) call(listener)
  }
}
