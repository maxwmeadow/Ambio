/**
 * Runs host turns on the agents Ambio starts itself (Claude Code first), and
 * turns what those agents do back into engine reports
 * (docs/REMOTE_AND_MOBILE_PLAN.md §7.3, §8).
 *
 * A host turn is an ordinary Ambio turn: its request is a canvas message in
 * archd (the message id is the turn id, the thread id is the conversation id),
 * and it runs through the same delivery path as one sent from the desktop, so
 * the desktop's inbox shows it like any other. Permission requests and
 * questions come from archd's permission desk, where the agent's request waits.
 *
 * Nothing here imports Electron; main passes the runner and archd in.
 */
import type { DeliveryEvent, DeliveryRequest, DeliveryRun } from '../../src/shared/agentDelivery.ts'
import type { AgentQuestion, Attention, Principal, TurnItem } from '../../src/shared/remote/changes.ts'
import { eventKind } from '../../src/shared/turnPresentation.ts'
import type { ConversationService } from '../conversations/conversationService.ts'
import type { EffectInput, EffectOutcome } from '../conversations/decide.ts'
import type { EffectHandler } from '../effects/effectWorker.ts'
import type { EffectKind, OutboxEffect } from '../store/hostStore.ts'
import { createHash } from 'node:crypto'

/** A call to archd's HTTP API, authenticated by main. */
export type ArchdCall = (path: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => Promise<{ status: number; body: any }>

/** The delivery runner, as much of it as a host turn needs. */
export interface RunSource {
  list(workspaceId: string): DeliveryRun[]
  events(workspaceId: string, key: string, after?: number): DeliveryEvent[]
  stop(workspaceId: string, key: string): Promise<unknown>
}

export interface DeliveryEngineOptions {
  archd: ArchdCall
  /** Main's `deliver`: validates the turn, starts the agent and returns its run. */
  deliver: (request: DeliveryRequest) => Promise<{ run: DeliveryRun }>
  runs: RunSource
  /** A conversation's name as the desktop keeps it (the person's, the agent app's, or the one the agent gave). */
  title?: (workspaceId: string, conversationId: string) => string | undefined
  /** How often the permission desk is read while a host turn runs. */
  deskIntervalMs?: number
  now?: () => number
}

interface DeskRequest {
  id: string; workspaceId: string; messageId?: string; hostId: string
  title: string; detail?: string; kind?: string; questions?: AgentQuestion[]
  askedAt: number; expiresAt?: number
}

interface DeskResolution { id: string; workspaceId: string; messageId?: string; decision: string; decidedBy?: string; at: number }

const ACTIVE: ReadonlySet<DeliveryRun['state']> = new Set(['starting', 'running', 'stopping'])

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Names who decided, for the desktop's card ("Allowed from Max's iPhone"). */
function decider(by: Principal | undefined): string | undefined {
  if (!by) return undefined
  if (by.kind === 'device' || by.kind === 'member') return by.name
  return undefined
}

/** The exact request a decision answers (Attention.requestHash). */
export function deskRequestHash(request: Pick<DeskRequest, 'id' | 'title' | 'detail' | 'questions'>): string {
  return createHash('sha256').update(JSON.stringify([request.id, request.title, request.detail ?? '', request.questions ?? []])).digest('base64url').slice(0, 22)
}

/** One delivery event as a turn item. Text the agent is still writing is not an item yet. */
export function turnItem(runKey: string, index: number, event: DeliveryEvent): TurnItem | undefined {
  if (event.live) return undefined
  // A failed tool call is the failed step, as the desktop reads it.
  const { kind, failedTool } = eventKind(event)
  const item: TurnItem = { id: `${runKey.slice(0, 16)}:${index}`, kind, text: event.text ?? '' }
  if (kind === 'tool') {
    item.tool = {
      name: event.text ?? '',
      ...(event.input !== undefined ? { input: event.input } : {}),
      ...(event.output !== undefined ? { output: event.output } : {}),
      ...(event.diff !== undefined ? { diff: event.diff } : {}),
      ...(event.exitCode !== undefined ? { exitCode: event.exitCode } : {}),
      ...(failedTool ? { status: event.status ?? 'failed' } : event.status !== undefined ? { status: event.status } : {}),
    }
  }
  if (event.fileTargets?.length) item.fileTargets = event.fileTargets
  if (event.failure) item.failure = event.failure
  return item
}

/** The agent's final answer: the last thing it wrote. */
function answerOf(events: readonly DeliveryEvent[]): string {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event.kind === 'text' && !event.live && event.text?.trim()) return event.text.trim()
  }
  return ''
}

export class DeliveryEngine {
  private readonly service: ConversationService
  private readonly options: DeliveryEngineOptions
  private readonly now: () => number
  /** Per run: what each event index was last reported as, so only changes are reported. */
  private readonly reported = new Map<string, Map<number, string>>()
  private readonly ended = new Set<string>()
  private deskTimer: ReturnType<typeof setInterval> | undefined
  private readonly pendingRuns = new Map<string, ReturnType<typeof setTimeout>>()
  private deskReading = false

  constructor(service: ConversationService, options: DeliveryEngineOptions) {
    this.service = service
    this.options = options
    this.now = options.now ?? Date.now
  }

  /** The effects this engine carries out. */
  handlers(): Partial<Record<EffectKind, EffectHandler>> {
    return {
      'save-work-order': effect => this.saveWorkOrder(effect),
      launch: effect => this.launch(effect),
      stop: effect => this.stop(effect),
      decide: effect => this.decide(effect),
    }
  }

  /** Whether the agent for a turn is still running, for the effect worker's recovery. */
  engineAlive(conversationId: string, turnId: string): boolean {
    const summary = this.service.store.summary(conversationId)
    return !!summary && !!this.runFor(summary.workspaceId, turnId, run => ACTIVE.has(run.state))
  }

  /** Reads the permission desk while host turns run. */
  start() {
    if (this.deskTimer) return
    this.deskTimer = setInterval(() => { void this.readDesk() }, this.options.deskIntervalMs ?? 1000)
    this.deskTimer.unref?.()
    // A run that ended while the host was away is settled now.
    for (const summary of this.service.store.activeConversations()) {
      const run = summary.activeTurnId ? this.runFor(summary.workspaceId, summary.activeTurnId) : undefined
      if (run) this.runUpdated(run.workspaceId, run.key)
    }
  }

  close() {
    clearInterval(this.deskTimer)
    this.deskTimer = undefined
    for (const timer of this.pendingRuns.values()) clearTimeout(timer)
    this.pendingRuns.clear()
  }

  /** The runner changed a run. Bursts (text arrives several times a second) are read once. */
  runChanged(workspaceId: string, key: string) {
    if (this.pendingRuns.has(key)) return
    const timer = setTimeout(() => {
      this.pendingRuns.delete(key)
      try { this.runUpdated(workspaceId, key) } catch (error) { console.error('[host] could not follow an agent run', error) }
    }, 200)
    timer.unref?.()
    this.pendingRuns.set(key, timer)
  }

  /** The delivery runner saved a run: report its new items and how it stands. */
  runUpdated(workspaceId: string, key: string) {
    const run = this.options.runs.list(workspaceId).find(item => item.key === key)
    if (!run?.threadId || !this.service.store.turn(run.threadId, run.messageId)) return
    const conversationId = run.threadId
    const turnId = run.messageId
    const events = this.options.runs.events(workspaceId, key)
    const seen = this.reported.get(key) ?? new Map<number, string>()
    this.reported.set(key, seen)
    events.forEach((event, index) => {
      const item = turnItem(key, index, event)
      if (!item) return
      const text = JSON.stringify(item)
      if (seen.get(index) === text) return
      seen.set(index, text)
      this.service.report({ kind: 'engine.item', conversationId, turnId, item })
    })
    const title = this.options.title?.(workspaceId, conversationId)
    if (title) this.service.report({ kind: 'engine.titled', conversationId, title })
    if (run.state === 'running') this.service.report({ kind: 'engine.started', conversationId, turnId })
    if (!ACTIVE.has(run.state) && !this.ended.has(key)) {
      this.ended.add(key)
      this.reported.delete(key)
      const answer = run.state === 'completed' ? answerOf(events) : ''
      this.service.report({
        kind: 'engine.ended', conversationId, turnId, outcome: run.state,
        ...(answer ? { answer } : {}), ...(run.failure ? { failure: run.failure } : {}), ...(run.usage ? { usage: run.usage } : {}),
      })
    }
  }

  /** Opens what agents of host turns are waiting on, and closes what was answered elsewhere. */
  async readDesk() {
    if (this.deskReading) return
    this.deskReading = true
    try {
      const store = this.service.store
      const byWorkspace = new Map<string, Map<string, string>>()
      for (const summary of store.activeConversations()) {
        if (!summary.activeTurnId) continue
        const turns = byWorkspace.get(summary.workspaceId) ?? new Map<string, string>()
        turns.set(summary.activeTurnId, summary.id)
        byWorkspace.set(summary.workspaceId, turns)
      }
      for (const [workspaceId, turns] of byWorkspace) {
        let listed: { requests?: DeskRequest[]; resolved?: DeskResolution[] }
        try {
          const response = await this.options.archd(`/api/agent/permission?workspace=${encodeURIComponent(workspaceId)}`)
          if (response.status !== 200 || !response.body) continue
          listed = response.body
        } catch { continue }
        const waiting = new Set<string>()
        for (const request of listed.requests ?? []) {
          const conversationId = request.messageId ? turns.get(request.messageId) : undefined
          if (!conversationId) continue
          waiting.add(request.id)
          if (store.openAttention(conversationId).some(item => item.id === request.id)) continue
          this.service.report({ kind: 'engine.attention', conversationId, attention: this.attentionOf(request, conversationId) })
        }
        const resolved = new Map((listed.resolved ?? []).map(item => [item.id, item]))
        for (const conversationId of turns.values()) {
          for (const attention of store.openAttention(conversationId)) {
            if ((attention.kind !== 'permission' && attention.kind !== 'question') || waiting.has(attention.id)) continue
            const ending = resolved.get(attention.id)
            const outcome = ending?.decision === 'allow' ? 'allowed' as const
              : ending?.decision === 'deny' ? 'denied' as const
              : ending?.decision === 'answer' ? 'answered' as const
              : ending?.decision === 'expired' ? 'expired' as const : 'cancelled' as const
            this.service.report({ kind: 'engine.attention-closed', conversationId, attentionId: attention.id, outcome })
          }
        }
      }
    } finally {
      this.deskReading = false
    }
  }

  private attentionOf(request: DeskRequest, conversationId: string): Attention {
    const question = !!request.questions?.length
    return {
      id: request.id, kind: question ? 'question' : 'permission', workspaceId: request.workspaceId, conversationId,
      title: request.title, ...(request.detail ? { detail: request.detail } : {}),
      requestHash: deskRequestHash(request), ...(question ? { questions: request.questions } : {}),
      askedAt: request.askedAt, ...(request.expiresAt ? { deadline: request.expiresAt } : {}),
    }
  }

  private runFor(workspaceId: string, turnId: string, accept: (run: DeliveryRun) => boolean = () => true): DeliveryRun | undefined {
    return this.options.runs.list(workspaceId).filter(run => run.messageId === turnId && accept(run)).sort((a, b) => b.startedAt - a.startedAt)[0]
  }

  private async saveWorkOrder(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput & { text: string; plan: boolean }
    // The message id makes a retry after a lost response safe: archd returns the message it already has.
    const response = await this.options.archd('/api/canvas/send', {
      method: 'POST',
      body: JSON.stringify({ id: input.turnId, workspaceId: input.workspaceId, note: input.text, selection: '[]', threadId: input.conversationId, plan: input.plan, deliveryMode: 'addressed' }),
    })
    if (response.status !== 200 && response.status !== 201) {
      return { status: 'failed', error: typeof response.body?.error === 'string' ? `Ambio could not save the request: ${response.body.error}` : 'Ambio could not save the request.' }
    }
    return { status: 'done', result: { messageId: input.turnId } }
  }

  private async launch(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput & { client: string; model?: string; thinking?: string; access?: DeliveryRequest['access']; where?: DeliveryRequest['where'] }
    const turnId = input.turnId!
    try {
      const { run } = await this.options.deliver({
        workspaceId: input.workspaceId, messageId: turnId, hostId: input.client,
        ...(input.model ? { model: input.model } : {}), ...(input.thinking ? { thinking: input.thinking } : {}),
        ...(input.access ? { access: input.access } : {}), ...(input.where ? { where: input.where } : {}),
      })
      if (run.state === 'launch-failed') return { status: 'failed', error: run.failure?.message || run.detail || 'The agent did not start.' }
      this.runUpdated(run.workspaceId, run.key)
      return { status: 'done', result: { runKey: run.key, rootPath: run.rootPath } }
    } catch (error) {
      // `deliver` throws before it starts a process; a run it left behind means it did start.
      const run = this.runFor(input.workspaceId, turnId, item => item.state !== 'launch-failed')
      if (run) return { status: 'done', result: { runKey: run.key, rootPath: run.rootPath } }
      return { status: 'failed', error: message(error) }
    }
  }

  private async stop(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput
    const run = this.runFor(input.workspaceId, input.turnId!)
    // Nothing is running: the stop ends the turn itself.
    if (!run || !ACTIVE.has(run.state)) return { status: 'done', result: { ended: !run } }
    try {
      await this.options.runs.stop(input.workspaceId, run.key)
    } catch (error) {
      return { status: 'failed', error: message(error) }
    }
    this.runUpdated(run.workspaceId, run.key)
    return { status: 'done', result: { ended: false } }
  }

  private async decide(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput & { attentionId: string; allow?: boolean; answers?: Record<string, string>; by?: Principal }
    const decidedBy = decider(input.by)
    const response = await this.options.archd('/api/agent/permission/decide', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: input.workspaceId, id: input.attentionId,
        decision: input.answers ? 'answer' : input.allow ? 'allow' : 'deny',
        ...(input.answers ? { answers: input.answers } : {}), ...(decidedBy ? { decidedBy } : {}),
      }),
    })
    if (response.status === 200) return { status: 'done' }
    if (response.status === 409) return { status: 'failed', error: 'The agent had stopped waiting for this answer.' }
    return { status: 'failed', error: typeof response.body?.error === 'string' ? response.body.error : `archd answered ${response.status}` }
  }
}
