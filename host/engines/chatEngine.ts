/**
 * Ingests Ambio chat into the host store (docs/REMOTE_AND_MOBILE_PLAN.md §7.3,
 * §7.4): each conversation is `chat:<id>`, each message the person sent is a
 * turn (its message id is the turn id), and the agent's parts that follow it
 * are the turn's items. AgentChat keeps the transcript; this reads its
 * snapshots, whenever main takes one, and commits only what changed.
 *
 * Stop, decisions and answers on a chat conversation go through AgentChat. A
 * device cannot send into one yet (WORK.md `remote-chat-send`): the decider
 * refuses it.
 *
 * Nothing here imports Electron; main passes AgentChat in.
 */
import { isTodoTool } from '../../src/shared/agentTodos.ts'
import { chatMessageAnswer, chatRouteModel, type ChatConversation, type ChatMessage, type ChatPart, type ChatSnapshot } from '../../src/shared/agentChat.ts'
import { CHAT_DELIVERY, type AgentAccess } from '../../src/shared/agentDelivery.ts'
import { CHAT_CONVERSATION_PREFIX, isChatConversation, type Attention, type ConversationTeam, type Principal, type TurnItem, type TurnOutcome } from '../../src/shared/remote/changes.ts'
import { effectiveCapability } from '../../src/shared/remote/routes.ts'
import type { ConversationService } from '../conversations/conversationService.ts'
import type { EffectInput, EffectOutcome, EngineReport } from '../conversations/decide.ts'
import type { EffectHandler } from '../effects/effectWorker.ts'
import type { EffectKind, OutboxEffect } from '../store/hostStore.ts'
import { deskRequestHash } from './deliveryEngine.ts'

/** AgentChat, as much of it as the host needs. */
export interface ChatSource {
  list(workspaceId: string): ChatConversation[]
  /** The last transcript AgentChat has, without asking the harness. It carries no approvals or questions. */
  cached(id: string): ChatSnapshot
  /** A fresh snapshot, with what the agent is waiting on. */
  snapshot(id: string): Promise<ChatSnapshot>
  stop(id: string): Promise<unknown>
  approve(id: string, requestId: string, allow: boolean): Promise<unknown>
  answer(id: string, requestId: string, answers: string[][] | null): Promise<unknown>
  /** A new conversation on a connection (AgentChat.create). */
  create?(workspaceId: string, providerId: string, model?: string): Promise<{ id: string; providerId: string }>
  /** A message, as the desktop sends one (AgentChat.send); `requestId` makes a repeat a no-op. */
  send?(input: { conversationId: string; text: string; plan?: boolean; model?: string; thinking?: string; requestId?: string }): Promise<unknown>
  /** How a request no longer pending was answered, when AgentChat answered it. */
  decision?(requestId: string): 'allowed' | 'denied' | 'answered' | 'cancelled' | undefined
}

export interface ChatEngineOptions {
  chat: ChatSource
  /** The projects whose conversations are ingested. Default: none. */
  workspaces?: () => string[]
  /** How far back the start reads conversations. Default: 14 days. */
  backfillMs?: number
  now?: () => number
  /** The name the person gave a conversation, by its desktop id, which wins over the chat's own. */
  title?: (workspaceId: string, conversationId: string) => string | undefined
  /** The team that leads a conversation (its host id). */
  team?: (workspaceId: string, conversationId: string) => ConversationTeam | undefined
  /**
   * Before another device sends (into the conversation by its chat id, or a
   * new one): what the desktop's own send does first, such as refusing while a
   * connection changes and dropping a planned usage resume. Throws to refuse.
   */
  sending?: (chatId?: string) => void
  /** Another device sent a message with a team: the conversation leads it from that message on, as the desktop's chat:send binds it. */
  lead?: (workspaceId: string, chatId: string, teamId: string, teamAccess: Record<string, AgentAccess>) => void
  /** Another device took the conversation back from its team, for Ambio chat alone. Throws while the team works. */
  leave?: (workspaceId: string, chatId: string) => void
}

const WORKING: ReadonlySet<ChatConversation['state']> = new Set(['working', 'waiting'])
const DAY = 24 * 60 * 60 * 1000

export const chatConversationId = (id: string) => `${CHAT_CONVERSATION_PREFIX}${id}`
const chatIdOf = (conversationId: string) => conversationId.slice(CHAT_CONVERSATION_PREFIX.length)

/** One part the agent wrote as a turn item. Text still being written (`settled` false) is not an item yet. */
export function chatItem(part: ChatPart, settled: boolean): TurnItem | undefined {
  if (part.kind === 'text') return settled && part.text.trim() ? { id: part.id, kind: 'text', text: part.text } : undefined
  if (part.kind === 'reasoning') return part.live || !part.text.trim() ? undefined : { id: part.id, kind: 'thinking', text: part.text }
  if (isTodoTool(part.tool)) return undefined
  const name = part.tool ?? ''
  return {
    id: part.id, kind: 'tool', text: name,
    tool: {
      name, ...(part.toolTarget ? { target: part.toolTarget } : {}), ...(part.input ? { input: part.input } : {}),
      ...(part.text ? { output: part.text } : {}), ...(part.state ? { status: part.state } : {}),
    },
    ...(part.fileTargets?.length ? { fileTargets: part.fileTargets } : {}),
  }
}

/** How a chat turn that is no longer working ended. */
function outcomeOf(conversation: ChatConversation, request: ChatMessage): TurnOutcome {
  if (conversation.state === 'failed') return 'failed'
  if (conversation.state === 'interrupted') return request.stopped ? 'stopped' : 'interrupted'
  return 'completed'
}

export class ChatEngine {
  private readonly service: ConversationService
  private readonly options: ChatEngineOptions
  private readonly now: () => number
  /** Per conversation: what each item was last reported as, so only changes are reported. */
  private readonly reported = new Map<string, Map<string, string>>()
  private backfill: Promise<void> | undefined
  /** Who sent the message a conversation is about to start a turn with, by chat id, so the turn is theirs. */
  private readonly senders = new Map<string, Principal>()
  private closed = false

  constructor(service: ConversationService, options: ChatEngineOptions) {
    this.service = service
    this.options = options
    this.now = options.now ?? Date.now
  }

  private titleOf(conversation: { id: string; workspaceId: string; title?: string }): string | undefined {
    return this.options.title?.(conversation.workspaceId, conversation.id) || conversation.title || undefined
  }

  handlers(): Partial<Record<EffectKind, EffectHandler>> {
    return {
      stop: effect => this.stop(effect),
      decide: effect => this.decide(effect),
    }
  }

  /** Whether a chat turn is still at work, for the effect worker's recovery. */
  engineAlive(conversationId: string): boolean {
    try { return WORKING.has(this.options.chat.cached(chatIdOf(conversationId)).conversation.state) } catch { return false }
  }

  /** Brings chat turns under way up to date: one that ended while the host was away ends with its real outcome. */
  settle() {
    for (const summary of this.service.store.activeConversations()) {
      if (!isChatConversation(summary.id)) continue
      try { this.ingest(this.options.chat.cached(chatIdOf(summary.id)), false) } catch { /* recovery ends it as interrupted */ }
    }
  }

  /** Ingests the conversations of recent days. */
  start() {
    this.backfill ??= this.ingestRecent().catch(error => console.error('[host] could not read recent Ambio chat conversations', error))
  }

  ready(): Promise<void> {
    return this.backfill ?? Promise.resolve()
  }

  close() {
    this.closed = true
  }

  /**
   * Sends a message from another device: starts a conversation on the chosen
   * connection when there is none, sends through AgentChat as the desktop
   * does, and ingests the turn at once, attributed to the sender.
   */
  async send(by: Principal, input: {
    workspaceId: string; conversationId?: string; providerId?: string
    text: string; plan?: boolean; model?: string; thinking?: string; requestId: string
    team?: string; teamAccess?: Record<string, AgentAccess>; leaveTeam?: true
  }): Promise<{ conversationId: string }> {
    const { chat } = this.options
    if (!chat.create || !chat.send) throw new Error('This computer cannot send Ambio chat messages from other devices')
    let chatId: string
    this.options.sending?.(input.conversationId ? chatIdOf(input.conversationId) : undefined)
    if (input.conversationId) {
      chatId = chatIdOf(input.conversationId)
      const current = chat.cached(chatId).conversation
      if (current.workspaceId !== input.workspaceId) throw new Error('The conversation belongs to another project')
      if (input.providerId && input.providerId !== current.providerId) throw new Error('A conversation continues on the connection it started on; start a new one to use another')
    } else {
      if (!input.providerId) throw new Error('Add a connection for Ambio chat on the computer first')
      chatId = (await chat.create(input.workspaceId, input.providerId, input.model)).id
    }
    if (input.team) this.options.lead?.(input.workspaceId, chatId, input.team, input.teamAccess ?? {})
    else if (input.leaveTeam) this.options.leave?.(input.workspaceId, chatId)
    this.senders.set(chatId, by)
    try {
      await chat.send({
        conversationId: chatId, text: input.text, requestId: input.requestId,
        ...(input.plan ? { plan: true } : {}), ...(input.model ? { model: input.model } : {}), ...(input.thinking ? { thinking: input.thinking } : {}),
      })
    } catch (error) {
      this.senders.delete(chatId)
      throw error
    }
    this.snapshotted(await chat.snapshot(chatId).catch(() => chat.cached(chatId)))
    return { conversationId: chatConversationId(chatId) }
  }

  /** Main took a snapshot of a conversation (the renderer's read or AgentChat's own monitor). */
  snapshotted(snapshot: ChatSnapshot) {
    if (this.closed) return
    try { this.ingest(snapshot, true) } catch (error) { console.error('[host] could not ingest an Ambio chat conversation', error) }
  }

  private async ingestRecent() {
    const since = this.now() - (this.options.backfillMs ?? 14 * DAY)
    for (const workspaceId of this.options.workspaces?.() ?? []) {
      for (const conversation of this.options.chat.list(workspaceId)) {
        if (this.closed) return
        if (conversation.updatedAt < since || conversation.mappingAttemptId) continue
        this.ingest(this.options.chat.cached(conversation.id), false)
        await new Promise(resolve => setImmediate(resolve))
      }
    }
  }

  /** Reads back a conversation from before the host kept them, as of when it happened. */
  recall(conversationId: string) {
    const snapshot = this.options.chat.cached(chatIdOf(conversationId))
    this.ingest(snapshot, false, snapshot.conversation.updatedAt)
  }

  /**
   * Commits what a snapshot says that the store does not have. `live`: the
   * snapshot came from the harness, so its approvals and questions are
   * current; a cached one leaves attention alone.
   */
  private ingest(snapshot: ChatSnapshot, live: boolean, at?: number) {
    const { conversation, messages } = snapshot
    if (conversation.mappingAttemptId) return
    const conversationId = chatConversationId(conversation.id)
    const store = this.service.store
    const working = WORKING.has(conversation.state)
    const turns: Array<{ request: ChatMessage; replies: ChatMessage[] }> = []
    for (const message of messages) {
      if (message.role === 'user') turns.push({ request: message, replies: [] })
      else turns.at(-1)?.replies.push(message)
    }
    const seen = this.reported.get(conversationId) ?? new Map<string, string>()
    this.reported.set(conversationId, seen)
    const reports: EngineReport[] = []
    turns.forEach((turn, index) => {
      const last = index === turns.length - 1
      const running = last && working
      const turnId = turn.request.id
      const stored = store.turn(conversationId, turnId)
      if (!stored) {
        reports.push({
          kind: 'engine.observed', conversationId, workspaceId: conversation.workspaceId, turnId,
          at: turn.request.createdAt ?? conversation.createdAt, by: (last && this.takeSender(conversation.id)) || { kind: 'desktop' }, client: CHAT_DELIVERY,
          request: { text: turn.request.parts.filter(part => part.kind === 'text').map(part => part.text).join('\n\n'), plan: !!turn.request.plan },
          // The conversation keeps only the model and level its last turn ran with.
          ...(last && conversation.model ? { model: chatRouteModel(conversation.providerId, conversation.model) } : {}), ...(last && conversation.thinking ? { thinking: conversation.thinking } : {}),
          effective: effectiveCapability(CHAT_DELIVERY), title: this.titleOf(conversation), rootPath: conversation.rootPath, running,
        })
      }
      for (const reply of turn.replies) {
        for (const part of reply.parts) {
          // While the turn runs, the text of a message not yet complete is still being written.
          const item = chatItem(part, !running || !!reply.completedAt)
          if (!item) continue
          const key = `${turnId}\u0000${item.id}`
          const text = JSON.stringify(item)
          if (seen.get(key) === text) continue
          seen.set(key, text)
          reports.push({ kind: 'engine.item', conversationId, turnId, item })
        }
      }
      if (!running && !stored?.ended) {
        const outcome = last ? outcomeOf(conversation, turn.request) : 'completed'
        const answer = outcome === 'completed' ? chatMessageAnswer(turn.replies.at(-1)) : ''
        reports.push({
          kind: 'engine.ended', conversationId, turnId, outcome,
          ...(answer ? { answer } : {}), ...(last && conversation.failure ? { failure: conversation.failure } : {}),
          ...(last && outcome === 'failed' && !conversation.failure && conversation.error ? { detail: conversation.error } : {}),
        })
      }
    })
    // Only while it is new: reading an old conversation again must not make it look recent.
    if (conversation.context && (working || reports.some(report => report.kind === 'engine.ended'))) reports.push({ kind: 'engine.context', conversationId, context: conversation.context })
    const title = this.titleOf(conversation)
    if (title && turns.length) reports.push({ kind: 'engine.titled', conversationId, title })
    const team = turns.length ? this.options.team?.(conversation.workspaceId, conversationId) : undefined
    if (team) reports.push({ kind: 'engine.teamed', conversationId, team })
    if (live) {
      // How the computer answered goes first, before a turn's end cancels what is still open.
      const attention = this.attentionReports(snapshot, conversationId)
      reports.unshift(...attention.filter(report => report.kind === 'engine.attention-closed'))
      if (working) reports.push(...attention.filter(report => report.kind !== 'engine.attention-closed'))
    }
    this.service.reportAll(reports, at)
  }

  private takeSender(chatId: string): Principal | undefined {
    const by = this.senders.get(chatId)
    this.senders.delete(chatId)
    return by
  }

  /** Opens what the agent waits on, and closes what was answered on the computer. */
  private attentionReports(snapshot: ChatSnapshot, conversationId: string): EngineReport[] {
    const { conversation } = snapshot
    const open = new Map(this.service.store.openAttention(conversationId).map(item => [item.id, item]))
    const waiting: Attention[] = [
      ...snapshot.approvals.map((approval): Attention => {
        const detail = approval.patterns.join('\n')
        const request = { id: approval.id, title: `Allow ${approval.permission}`, ...(detail ? { detail } : {}) }
        return { ...request, kind: 'permission', workspaceId: conversation.workspaceId, conversationId, requestHash: deskRequestHash(request), askedAt: this.now() }
      }),
      ...snapshot.questions.map((asked): Attention => {
        const questions = asked.questions.map(item => ({
          question: item.question, header: item.header, options: item.options, ...(item.multiple ? { multiSelect: true } : {}),
        }))
        const request = { id: asked.id, title: asked.questions[0]?.header || 'The agent has a question', questions }
        return { ...request, kind: 'question', workspaceId: conversation.workspaceId, conversationId, requestHash: deskRequestHash(request), askedAt: this.now() }
      }),
    ]
    const reports: EngineReport[] = waiting.filter(item => !open.has(item.id)).map(attention => ({ kind: 'engine.attention', conversationId, attention }))
    const still = new Set(waiting.map(item => item.id))
    for (const item of open.values()) {
      if (item.standing || (item.kind !== 'permission' && item.kind !== 'question') || still.has(item.id)) continue
      // Answered on the computer: as AgentChat answered it; one it did not answer (it ended, or the harness gave up) is cancelled.
      const decided = this.options.chat.decision?.(item.id)
      reports.push({ kind: 'engine.attention-closed', conversationId, attentionId: item.id, outcome: decided ?? (item.kind === 'question' ? 'answered' : 'cancelled') })
    }
    return reports
  }

  private async stop(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput
    const id = chatIdOf(input.conversationId)
    if (!this.engineAlive(input.conversationId)) return { status: 'done', result: { ended: true } }
    try {
      await this.options.chat.stop(id)
    } catch (error) {
      return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
    }
    this.ingest(this.options.chat.cached(id), false)
    return { status: 'done', result: { ended: false } }
  }

  private async decide(effect: OutboxEffect): Promise<EffectOutcome> {
    const input = effect.input as EffectInput & { attentionId: string; allow?: boolean; answers?: Record<string, string> }
    const id = chatIdOf(input.conversationId)
    try {
      if (!input.answers) {
        await this.options.chat.approve(id, input.attentionId, input.allow === true)
        return { status: 'done' }
      }
      // AgentChat takes answers in the order it asked, each a list of the chosen labels.
      const asked = (await this.options.chat.snapshot(id)).questions.find(item => item.id === input.attentionId)
      if (!asked) return { status: 'failed', error: 'The agent had stopped waiting for this answer.' }
      await this.options.chat.answer(id, input.attentionId, asked.questions.map(item => {
        const answer = input.answers![item.question] ?? ''
        return item.multiple ? answer.split(',').map(value => value.trim()).filter(Boolean) : [answer]
      }))
      return { status: 'done' }
    } catch (error) {
      return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
    }
  }
}
