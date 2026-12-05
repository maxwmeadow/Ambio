/**
 * Carries out outbox effects after they commit (docs/REMOTE_AND_MOBILE_PLAN.md
 * §7.3, §14.3): one at a time per conversation, in order, and reports each
 * result back through the service so it is recorded with what follows.
 *
 * Recovery after a crash or restart:
 * - an effect that was running and touches an engine (launch, steer, stop,
 *   desk requests and decisions) is retired, never replayed. A launch that may
 *   have reached the agent ends its turn as `unknown`, because inference is
 *   never resubmitted automatically;
 * - any other effect that was running is idempotent on its key and runs again;
 * - a turn whose agent was running when the host stopped, and is not running
 *   now, ends as interrupted, and its waiting requests are cancelled.
 */
import type { ConversationService } from '../conversations/conversationService.ts'
import type { EffectOutcome } from '../conversations/decide.ts'
import type { EffectKind, OutboxEffect } from '../store/hostStore.ts'

export type EffectHandler = (effect: OutboxEffect) => Promise<EffectOutcome>

/** Effects that act on an agent process; a host restart retires them. */
export const ENGINE_BOUND: ReadonlySet<EffectKind> = new Set<EffectKind>(['launch', 'steer', 'stop', 'open-desk-request', 'decide'])

export interface RecoveryOptions {
  /** Whether the agent for a turn is still running (a runner that survived the restart). Default: no. */
  engineAlive?: (conversationId: string, turnId: string) => boolean
}

export class EffectWorker {
  private readonly running = new Map<string, Promise<void>>()
  private draining: Promise<void> | undefined
  private again = false
  private stopped = false
  private readonly unsubscribe: () => void
  private readonly service: ConversationService
  private readonly handlers: Partial<Record<EffectKind, EffectHandler>>

  constructor(service: ConversationService, handlers: Partial<Record<EffectKind, EffectHandler>>) {
    this.service = service
    this.handlers = handlers
    this.unsubscribe = service.onWork(() => { this.drain().catch(error => console.error('Effect worker failed', error)) })
  }

  /** Settles what a previous run left unfinished. Call once at startup, before `drain`. */
  recover(options: RecoveryOptions = {}) {
    const store = this.service.store
    for (const effect of store.effects('running')) {
      if (ENGINE_BOUND.has(effect.kind)) this.service.completeEffect(effect, { status: 'retired' })
      else store.transaction(() => store.setEffectState(effect.id, 'pending', Date.now()))
    }
    const engineAlive = options.engineAlive ?? (() => false)
    for (const summary of store.activeConversations()) {
      const turnId = summary.activeTurnId
      // A turn still starting has not reached an agent; its pending effects carry on.
      if (!turnId || summary.status === 'starting' || engineAlive(summary.id, turnId)) continue
      this.service.report({
        kind: 'engine.ended', conversationId: summary.id, turnId, outcome: 'interrupted',
        detail: 'Ambio stopped while the agent was working, and the agent is no longer running.',
      })
    }
  }

  /** Runs every effect that can run now; resolves when none is left running. */
  drain(): Promise<void> {
    if (this.draining) {
      this.again = true
      return this.draining
    }
    // The loop starts after `draining` is set: with nothing to run it would
    // otherwise finish, and clear `draining`, before the assignment, leaving a
    // settled promise that every later call returned without running anything.
    const draining = Promise.resolve().then(async () => {
      try {
        do {
          this.again = false
          this.startRunnable()
          while (this.running.size) await Promise.race(this.running.values())
        } while (this.again && !this.stopped)
      } finally {
        if (this.draining === draining) this.draining = undefined
      }
    })
    this.draining = draining
    return draining
  }

  /** Stops taking new effects. Effects already running finish. */
  close() {
    this.stopped = true
    this.unsubscribe()
  }

  private startRunnable() {
    if (this.stopped) return
    const store = this.service.store
    for (const effect of store.runnableEffects()) {
      if (this.running.has(effect.id)) continue
      store.transaction(() => store.setEffectState(effect.id, 'running', Date.now()))
      const started = { ...effect, state: 'running' as const, attempts: effect.attempts + 1 }
      const work = this.run(started).finally(() => {
        this.running.delete(effect.id)
        this.startRunnable()
      })
      this.running.set(effect.id, work)
    }
  }

  private async run(effect: OutboxEffect) {
    const handler = this.handlers[effect.kind]
    let outcome: EffectOutcome
    if (!handler) {
      outcome = { status: 'failed', error: `Nothing in this Ambio carries out ${effect.kind}` }
    } else {
      try {
        outcome = await handler(effect)
      } catch (error) {
        // A handler that throws after it may have acted is not a clean failure.
        outcome = ENGINE_BOUND.has(effect.kind)
          ? { status: 'unknown', detail: error instanceof Error ? error.message : String(error) }
          : { status: 'failed', error: error instanceof Error ? error.message : String(error) }
      }
    }
    if (this.stopped) return
    this.service.completeEffect(effect, outcome)
  }
}
