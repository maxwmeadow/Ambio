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
 * Every other run is ingested too (plan §7.4): a turn the desktop, a team or a
 * resume started is observed with its request from archd, in a conversation
 * the host creates when it has none, so the phone sees every conversation and
 * a desktop reply into one the phone started. Ingest is idempotent: a restart
 * reads recent runs again and commits only what the store does not have.
 *
 * Nothing here imports Electron; main passes the runner and archd in.
 */
import type { DeliveryEvent, DeliveryRequest, DeliveryRun } from '../../src/shared/agentDelivery.ts'
import { currentClientId } from '../../src/shared/agentDelivery.ts'
import { isChatConversation, turnItemId, type AgentQuestion, type Attention, type ConversationTeam, type Principal, type TurnItem } from '../../src/shared/remote/changes.ts'
import { CAPABILITY_ORDER, effectiveCapability } from '../../src/shared/remote/routes.ts'
import { eventKind } from '../../src/shared/turnPresentation.ts'
import { attachmentReference, type Attachment } from '../../src/shared/attachments.ts'
import type { ConversationService } from '../conversations/conversationService.ts'
import type { EffectInput, EffectOutcome, EngineReport } from '../conversations/decide.ts'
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
  /** A message into a running turn (DeliveryRunner.steer). */
  steer?(workspaceId: string, key: string, text: string): Promise<void>
}

export interface DeliveryEngineOptions {
  archd: ArchdCall
  /** Main's `deliver`: validates the turn, starts the agent and returns its run. */
  deliver: (request: DeliveryRequest) => Promise<{ run: DeliveryRun }>
  runs: RunSource
  /** A conversation's name as the desktop keeps it (the person's, the agent app's, or the one the agent gave). */
  title?: (workspaceId: string, conversationId: string) => string | undefined
  /** The team that leads a conversation (its host id). */
  team?: (workspaceId: string, conversationId: string) => ConversationTeam | undefined
  /** Projects where a session has a card of its own up (electron/agentSessions.ts). */
  asking?: () => Array<{ workspaceId: string }>
  /** How often the permission desk is read while a host turn runs. */
  deskIntervalMs?: number
  /** The projects whose runs are ingested (the desktop's recent projects). Default: none. */
  workspaces?: () => string[]
  /** How far back the first start reads runs. Default: 14 days. */
  backfillMs?: number
  now?: () => number
}

/** The request a run answers, as archd keeps it; null when archd no longer has it. */
type Request = { text: string; plan: boolean; at: number } | null | undefined

const DAY = 24 * 60 * 60 * 1000
/** Where the last read of recent runs began; the next start reads from a day before it. */
export const INGESTED_SINCE = 'ingest.delivery.since'

interface DeskRequest {
  id: string; workspaceId: string; messageId?: string; conversationId?: string; hostId: string
  allows?: string; reads?: string
  title: string; detail?: string; kind?: string; questions?: AgentQuestion[]; pinned?: { about?: string; meanwhile?: string }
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
  const item: TurnItem = { id: turnItemId(runKey, index), kind, text: event.text ?? '' }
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
  if (event.signIn) item.signIn = true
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
  /** Runs whose request is being read from archd, so a burst of changes reads it once. */
  private readonly observing = new Map<string, Promise<void>>()
  /** Runs whose request archd no longer has: nothing to ingest. */
  private readonly unrequested = new Set<string>()
  private backfill: Promise<void> | undefined
  private closed = false
  private deskReading = false
  /** Open cards that belong to a conversation rather than a turn, by id: read even while nothing runs. */
  private readonly standing = new Map<string, { workspaceId: string; conversationId: string }>()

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
      steer: effect => this.steer(effect),
      decide: effect => this.decide(effect),
    }
  }

  /** Whether the agent for a turn is still running, for the effect worker's recovery. */
  engineAlive(conversationId: string, turnId: string): boolean {
    const summary = this.service.store.summary(conversationId)
    return !!summary && !!this.runFor(summary.workspaceId, turnId, run => ACTIVE.has(run.state))
  }

  /**
   * Brings turns under way up to date with their runs: one that ended while
   * the host was away ends with its real outcome. Call before the effect
   * worker's recovery, which would otherwise call it interrupted.
   */
  settle() {
    for (const summary of this.service.store.activeConversations()) {
      if (isChatConversation(summary.id)) continue
      const run = summary.activeTurnId ? this.runFor(summary.workspaceId, summary.activeTurnId) : undefined
      if (run) this.follow(run)
    }
  }

  /** Reads the permission desk while turns run, and ingests the runs of recent days. */
  start() {
    if (this.deskTimer) return
    // Cards open when Ambio last closed are gone from the desk: the first read closes them.
    for (const workspaceId of this.options.workspaces?.() ?? []) for (const summary of this.service.store.listConversations(workspaceId)) {
      if (summary.waiting) for (const item of this.service.store.openAttention(summary.id)) if (item.standing) this.standing.set(item.id, { workspaceId, conversationId: summary.id })
    }
    this.deskTimer = setInterval(() => { void this.readDesk() }, this.options.deskIntervalMs ?? 1000)
    this.deskTimer.unref?.()
    this.backfill ??= this.ingestRecent().catch(error => console.error('[host] could not read recent agent runs', error))
  }

  /** Resolves when the start's read of recent runs is over (tests). */
  ready(): Promise<void> {
    return this.backfill ?? Promise.resolve()
  }

  close() {
    this.closed = true
    clearInterval(this.deskTimer)
    this.deskTimer = undefined
    for (const timer of this.pendingRuns.values()) clearTimeout(timer)
    this.pendingRuns.clear()
  }

  /**
   * Ingests every run started since a day before the last read began, or in
   * the last two weeks the first time. Already ingested runs that have ended
   * cost a receipt read and nothing else.
   */
  private async ingestRecent() {
    const store = this.service.store
    const began = this.now()
    const last = Number(store.meta(INGESTED_SINCE))
    const since = Number.isFinite(last) && last > 0 ? last - DAY : began - (this.options.backfillMs ?? 14 * DAY)
    for (const workspaceId of this.options.workspaces?.() ?? []) {
      const runs = this.options.runs.list(workspaceId).filter(run => run.startedAt >= since && this.ingestible(run)).sort((a, b) => a.startedAt - b.startedAt)
      for (const run of runs) {
        if (this.closed) return
        const turn = store.turn(run.threadId!, run.messageId)
        if (turn?.ended && !ACTIVE.has(run.state)) continue
        await this.ingest(run)
        // Leave room for the desktop between runs.
        await new Promise(resolve => setImmediate(resolve))
      }
    }
    if (!this.closed) store.transaction(() => store.setMeta(INGESTED_SINCE, String(began)))
  }

  /** Reads back a conversation from before the host kept them, as of when it happened. */
  async recall(workspaceId: string, conversationId: string) {
    const runs = this.options.runs.list(workspaceId).filter(run => run.threadId === conversationId && this.ingestible(run)).sort((a, b) => a.startedAt - b.startedAt)
    for (const run of runs) if (!this.closed) await this.ingest(run, this.options.runs.events(workspaceId, run.key).at(-1)?.at || run.startedAt)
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

  /** The delivery runner saved a run: ingest it, or report its new items and how it stands. */
  runUpdated(workspaceId: string, key: string) {
    const run = this.options.runs.list(workspaceId).find(item => item.key === key)
    if (run) void this.ingest(run)
  }

  /** Setup mapping is not a conversation, and a run with no thread answers none. */
  private ingestible(run: DeliveryRun): boolean {
    return !!run.threadId && !run.mappingAttemptId && !this.unrequested.has(run.key)
  }

  /** Follows a run the host has a turn for; observes it first when the host does not. */
  private ingest(run: DeliveryRun, at?: number): Promise<void> {
    if (!this.ingestible(run)) return Promise.resolve()
    if (this.service.store.turn(run.threadId!, run.messageId)) {
      this.follow(run, at)
      return Promise.resolve()
    }
    const pending = this.observing.get(run.key)
    if (pending) return pending
    const work = this.observe(run, at)
      .catch(error => console.error('[host] could not ingest an agent run', error))
      .finally(() => this.observing.delete(run.key))
    this.observing.set(run.key, work)
    return work
  }

  /** A turn the host did not start: read its request, record the turn, then follow it. */
  private async observe(run: DeliveryRun, at?: number) {
    const request = await this.requestOf(run)
    if (request === null) this.unrequested.add(run.key)
    if (!request || this.closed) return
    // The run went on while archd answered.
    const latest = this.options.runs.list(run.workspaceId).find(item => item.key === run.key) ?? run
    const client = currentClientId(latest.hostId)
    const title = this.options.title?.(latest.workspaceId, latest.threadId!)
    this.service.reportAll([{
      kind: 'engine.observed', conversationId: latest.threadId!, workspaceId: latest.workspaceId, turnId: latest.messageId,
      at: request.at || latest.startedAt, by: { kind: 'desktop' }, client, request: { text: request.text, plan: request.plan },
      ...(latest.model ? { model: latest.model } : {}), ...(latest.thinking ? { thinking: latest.thinking } : {}),
      ...(latest.access ? { access: latest.access } : {}), effective: effectiveCapability(client, latest.access),
      ...(title ? { title } : {}), ...(latest.rootPath ? { rootPath: latest.rootPath } : {}),
      running: ACTIVE.has(latest.state),
    }], at)
    this.follow(latest, at)
  }

  /** The canvas message a run answers. undefined: archd could not say now; try again on the next change. */
  private async requestOf(run: DeliveryRun): Promise<Request> {
    try {
      const response = await this.options.archd(`/api/canvas/message?workspace=${encodeURIComponent(run.workspaceId)}&messageId=${encodeURIComponent(run.messageId)}`)
      if (response.status === 404) return null
      if (response.status !== 200 || !response.body) return undefined
      return { text: String(response.body.note ?? ''), plan: response.body.plan === true, at: Number(response.body.createdAt) || 0 }
    } catch {
      return undefined
    }
  }

  /** Reports a followed run's new items and how it stands, in one transaction. */
  private follow(run: DeliveryRun, at?: number) {
    const { workspaceId, key } = run
    const conversationId = run.threadId!
    const turnId = run.messageId
    const events = this.options.runs.events(workspaceId, key)
    const seen = this.reported.get(key) ?? new Map<number, string>()
    this.reported.set(key, seen)
    const reports: EngineReport[] = []
    events.forEach((event, index) => {
      const item = turnItem(key, index, event)
      if (!item) return
      const text = JSON.stringify(item)
      if (seen.get(index) === text) return
      seen.set(index, text)
      reports.push({ kind: 'engine.item', conversationId, turnId, item })
    })
    const title = this.options.title?.(workspaceId, conversationId)
    if (title) reports.push({ kind: 'engine.titled', conversationId, title })
    const team = this.options.team?.(workspaceId, conversationId)
    if (team) reports.push({ kind: 'engine.teamed', conversationId, team })
    if (run.context && !this.ended.has(key)) {
      const { compacting, ...context } = run.context
      reports.push({ kind: 'engine.context', conversationId, context: compacting && ACTIVE.has(run.state) ? { ...context, compacting } : context })
    }
    if (run.state === 'running') reports.push({ kind: 'engine.started', conversationId, turnId })
    if (!ACTIVE.has(run.state) && !this.ended.has(key)) {
      this.ended.add(key)
      this.reported.delete(key)
      const answer = run.state === 'completed' ? answerOf(events) : ''
      reports.push({
        kind: 'engine.ended', conversationId, turnId, outcome: run.state,
        ...(answer ? { answer } : {}), ...(run.failure ? { failure: run.failure } : {}), ...(run.usage ? { usage: run.usage } : {}),
      })
    }
    this.service.reportAll(reports, at)
  }

  /** Opens what agents of host turns are waiting on, and closes what was answered elsewhere. */
  async readDesk() {
    if (this.deskReading) return
    this.deskReading = true
    try {
      const store = this.service.store
      const byWorkspace = new Map<string, Map<string, string>>()
      for (const summary of store.activeConversations()) {
        // Ambio chat asks through AgentChat, not the desk (chatEngine.ts).
        if (!summary.activeTurnId || isChatConversation(summary.id)) continue
        const turns = byWorkspace.get(summary.workspaceId) ?? new Map<string, string>()
        turns.set(summary.activeTurnId, summary.id)
        byWorkspace.set(summary.workspaceId, turns)
      }
      for (const { workspaceId } of [...this.standing.values(), ...(this.options.asking?.() ?? [])]) {
        if (!byWorkspace.has(workspaceId)) byWorkspace.set(workspaceId, new Map())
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
          const own = request.conversationId && store.summary(request.conversationId)?.workspaceId === workspaceId ? request.conversationId : undefined
          const conversationId = own ?? (request.messageId ? turns.get(request.messageId) : undefined)
          if (!conversationId) continue
          waiting.add(request.id)
          if (own) this.standing.set(request.id, { workspaceId, conversationId })
          if (store.openAttention(conversationId).some(item => item.id === request.id)) continue
          this.service.report({ kind: 'engine.attention', conversationId, attention: this.attentionOf(request, conversationId) })
        }
        const resolved = new Map((listed.resolved ?? []).map(item => [item.id, item]))
        const standing = [...this.standing].filter(([, item]) => item.workspaceId === workspaceId)
        for (const conversationId of new Set([...turns.values(), ...standing.map(([, item]) => item.conversationId)])) {
          for (const attention of store.openAttention(conversationId)) {
            if ((attention.kind !== 'permission' && attention.kind !== 'question') || waiting.has(attention.id)) continue
            // Ambio chat closes its own (chatEngine.ts).
            if (isChatConversation(conversationId) && !attention.standing) continue
            const ending = resolved.get(attention.id)
            const outcome = ending?.decision === 'allow' ? 'allowed' as const
              : ending?.decision === 'deny' ? 'denied' as const
              : ending?.decision === 'answer' ? 'answered' as const
              : ending?.decision === 'expired' ? 'expired' as const : 'cancelled' as const
            this.service.report({ kind: 'engine.attention-closed', conversationId, attentionId: attention.id, outcome })
          }
        }
        for (const [id] of standing) if (!waiting.has(id)) this.standing.delete(id)
      }
    } finally {
      this.deskReading = false
    }
  }

  private attentionOf(request: DeskRequest, conversationId: string): Attention {
    const question = !!request.questions?.length
    const allows = CAPABILITY_ORDER.find(item => item === request.allows)
    return {
      id: request.id, kind: question ? 'question' : 'permission', workspaceId: request.workspaceId, conversationId,
      title: request.title, ...(request.detail ? { detail: request.detail } : {}),
      requestHash: deskRequestHash(request), ...(question ? { questions: request.questions } : {}), ...(request.pinned ? { pinned: request.pinned } : {}),
      askedAt: request.askedAt, ...(request.expiresAt ? { deadline: request.expiresAt } : {}), ...(request.conversationId ? { standing: true, ...(allows ? { allows } : {}), ...(request.reads ? { reads: request.reads } : {}) } : {}),
    }
  }

  private runFor(workspaceId: string, turnId: string, accept: (run: DeliveryRun) => boolean = () => true): DeliveryRun | undefined {
    return this.options.runs.list(workspaceId).filter(run => run.messageId === turnId && accept(run)).sort((a, b) => b.startedAt - a.startedAt)[0]
  }

  private async saveWorkOrder(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput & { text: string; plan: boolean; attachments?: Attachment[] }
    // Attachments travel as the desktop's do: references in the message's selection (src/shared/attachments.ts).
    const selection = JSON.stringify((input.attachments ?? []).map(attachmentReference))
    // The message id makes a retry after a lost response safe: archd returns the message it already has.
    const response = await this.options.archd('/api/canvas/send', {
      method: 'POST',
      body: JSON.stringify({ id: input.turnId, workspaceId: input.workspaceId, note: input.text, selection, threadId: input.conversationId, plan: input.plan, deliveryMode: 'addressed' }),
    })
    if (response.status !== 200 && response.status !== 201) {
      return { status: 'failed', error: typeof response.body?.error === 'string' ? `Ambio could not save the request: ${response.body.error}` : 'Ambio could not save the request.' }
    }
    return { status: 'done', result: { messageId: input.turnId } }
  }

  private async launch(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput & { client: string; model?: string; thinking?: string; access?: DeliveryRequest['access']; where?: DeliveryRequest['where']; command?: DeliveryRequest['command']; team?: string; teamAccess?: DeliveryRequest['teamAccess']; leaveTeam?: true }
    const turnId = input.turnId!
    try {
      const { run } = await this.options.deliver({
        workspaceId: input.workspaceId, messageId: turnId, hostId: input.client,
        ...(input.model ? { model: input.model } : {}), ...(input.thinking ? { thinking: input.thinking } : {}),
        ...(input.access ? { access: input.access } : {}), ...(input.where ? { where: input.where } : {}),
        ...(input.command ? { command: input.command } : {}),
        ...(input.team ? { team: input.team, teamAccess: input.teamAccess ?? {} } : input.leaveTeam ? { leaveTeam: true } : {}),
      })
      if (run.state === 'launch-failed') return { status: 'failed', error: run.failure?.message || run.detail || 'The agent did not start.' }
      void this.ingest(run)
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

  private async steer(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput & { text: string }
    const run = this.runFor(input.workspaceId, input.turnId!, item => ACTIVE.has(item.state))
    if (!run || !this.options.runs.steer) return { status: 'failed', error: 'The agent had stopped' }
    try {
      await this.options.runs.steer(input.workspaceId, run.key, input.text)
    } catch (error) {
      return { status: 'failed', error: message(error) }
    }
    this.runUpdated(run.workspaceId, run.key)
    return { status: 'done' }
  }

  private async decide(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput & { attentionId: string; allow?: boolean; answers?: Record<string, string>; by?: Principal }
    const decidedBy = decider(input.by)
    // Blank answers leave it to the agent.
    const answered = Object.values(input.answers ?? {}).some(answer => answer.trim())
    const response = await this.options.archd('/api/agent/permission/decide', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: input.workspaceId, id: input.attentionId,
        decision: answered ? 'answer' : input.allow ? 'allow' : 'deny',
        ...(answered ? { answers: input.answers } : {}), ...(decidedBy ? { decidedBy } : {}),
      }),
    })
    if (response.status === 200) return { status: 'done' }
    if (response.status === 409) return { status: 'failed', error: 'The agent had stopped waiting for this answer.' }
    return { status: 'failed', error: typeof response.body?.error === 'string' ? response.body.error : `archd answered ${response.status}` }
  }
}
