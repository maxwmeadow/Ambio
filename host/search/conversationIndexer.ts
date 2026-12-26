/**
 * Keeps the search index (searchIndex.ts) up to date with every conversation
 * Ambio has, whichever client it is with:
 *
 * - what the host store commits, as it commits it, and at a start whatever was
 *   committed while the index was away;
 * - once, in the background, what came before the host store: saved agent runs
 *   and Ambio chat transcripts;
 * - archd's own messages, which also hold conversations with agents Ambio does
 *   not run itself. archd is asked for what changed since the last read, so a
 *   late answer to an old request is found too.
 *
 * Setup mapping is not a conversation and stays out (docs/DECISIONS.md
 * 2026-11-29), and so do the agent's reasoning and what its tools printed.
 */
import { chatRequest } from '../../src/shared/agentChat.ts'
import { CHAT_DELIVERY, currentClientId } from '../../src/shared/agentDelivery.ts'
import { isTeamWake } from '../../src/shared/agentTeams.ts'
import { isSessionNews, sessionRequest } from '../../src/shared/agentSessions.ts'
import { readLeadMessage } from '../../src/shared/teamTasks.ts'
import { isTaskWake } from '../../src/shared/backgroundTasks.ts'
import { forkedRequest } from '../../src/shared/conversationFork.ts'
import type { ConversationHit } from '../../src/shared/conversationSearch.ts'
import { answersLine, questionAnswers } from '../../src/shared/agentQuestions.ts'
import { deskConversationId, isChatConversation, type CommittedChange, type ConversationSummary, type TurnItem } from '../../src/shared/remote/changes.ts'
import type { ConversationService } from '../conversations/conversationService.ts'
import { chatConversationId, chatItem, type ChatSource } from '../engines/chatEngine.ts'
import { turnItem, type ArchdCall, type RunSource } from '../engines/deliveryEngine.ts'
import type { SearchIndex } from './searchIndex.ts'

/** Longest command or target of a step that is kept. */
const STEP_MAX = 2000
/** How long a read of archd's messages stays fresh while someone types. */
const REFRESH_MS = 2000
const PAGE = 200

export interface IndexerOptions {
  archd: ArchdCall
  runs: RunSource
  chat?: ChatSource
  /** The projects whose conversations are searched. */
  workspaces?: () => string[]
  title?: (workspaceId: string, conversationId: string) => string | undefined
}

interface SaidMessage { id: string; threadId?: string; note: string; mapping?: boolean; createdAt: number; agent?: string; replies?: { body: string; createdAt: number }[]; changedAt: number }

/** What the person wrote in a request, without what Ambio added for the agent. A turn Ambio began itself has none. */
export function saidRequest(text: string): string {
  const bare = forkedRequest(chatRequest(text).text).text
  const answers = questionAnswers(bare)
  if (answers) return answersLine(answers)
  const said = readLeadMessage(bare)?.text ?? sessionRequest(bare).text
  return isTeamWake(said) || isTaskWake(said) || isSessionNews(said) ? '' : said
}

/** What a step did, as its row says it: a command or a file, without the tool's name. */
function stepText(item: TurnItem): string {
  if (item.kind === 'thinking' || item.kind === 'sent' && isTeamWake(item.text)) return ''
  if (item.kind !== 'tool') return item.text
  // Drivers label a row `Tool · target` (src/shared/agentActivity.ts).
  const parts = item.text.split(' · ')
  return (item.tool?.target ?? (parts.length > 1 ? parts.slice(1).join(' ') : item.text)).slice(0, STEP_MAX)
}

const pause = () => new Promise<void>(resolve => { setImmediate(resolve) })

export class ConversationIndexer {
  private readonly index: SearchIndex
  private readonly service: ConversationService
  private readonly options: IndexerOptions
  private unsubscribe: (() => void) | undefined
  private work: Promise<void> | undefined
  private readonly archdReads = new Map<string, Promise<void>>()
  private readonly archdReadAt = new Map<string, number>()
  private closed = false

  constructor(index: SearchIndex, service: ConversationService, options: IndexerOptions) {
    this.index = index
    this.service = service
    this.options = options
  }

  start() {
    this.unsubscribe ??= this.service.subscribe(changes => this.committed(changes))
    this.work ??= this.readAll().catch(error => { if (!this.closed) console.error('[host] could not finish indexing conversations', error) })
  }

  /** Resolves when the start's reading is over (tests). */
  ready(): Promise<void> { return this.work ?? Promise.resolve() }

  async close() {
    this.closed = true
    this.unsubscribe?.()
    await Promise.all([this.work, ...this.archdReads.values()])
  }

  /**
   * Conversations that match in these projects. `elsewhere`: only those another
   * device can open, which the host has or can read back from a saved run.
   */
  async search(workspaceIds: string[], query: string, limit: number, elsewhere = false): Promise<ConversationHit[]> {
    // Agents Ambio does not run answer into archd alone, so the open project's messages are read again first.
    if (workspaceIds.length === 1) await this.readArchd(workspaceIds[0])
    if (this.closed) return []
    const store = this.service.store
    const runs = new Map<string, boolean>()
    return this.index.search(workspaceIds, query, limit, elsewhere ? (conversationId, turnId) => {
      if (store.summary(conversationId)) return !turnId || !!store.turn(conversationId, turnId)
      let opens = runs.get(conversationId)
      if (opens === undefined) runs.set(conversationId, opens = this.index.meta(`opens:${conversationId}`) !== undefined)
      return opens
    } : undefined)
  }

  /** The project of a conversation the host does not have but can read back from a saved run. */
  recallable(conversationId: string): string | undefined {
    return this.index.meta(`opens:${conversationId}`) === undefined ? undefined : this.index.workspaceOf(conversationId)
  }

  /** The person deleted it; the host may still hold what was said. */
  isForgotten(conversationId: string): boolean { return this.index.isForgotten(conversationId) }

  /** The person deleted a conversation, by its desktop or its host id. */
  forget(conversationId: string) { this.index.forget(conversationId) }

  // The host store

  private committed(changes: CommittedChange[]) {
    if (this.closed) return
    this.index.transaction(() => {
      for (const id of new Set(changes.map(change => change.conversationId))) {
        const list = changes.filter(change => change.conversationId === id)
        const summary = this.service.store.summary(id)
        if (!summary || this.index.isForgotten(id)) continue
        // Changes were missed (an index that is still catching up): read the conversation as it stands.
        if (this.index.rev(id) !== list[0].rev - 1) { this.readStored(id); continue }
        for (const change of list) this.apply(id, change)
        this.describe(summary, list.at(-1)!.rev)
      }
    })
  }

  private describe(summary: ConversationSummary, rev?: number) {
    const title = this.options.title?.(summary.workspaceId, deskConversationId(summary.id)) || summary.title
    this.index.describe(summary.id, summary.workspaceId, { client: summary.client, ...(title ? { title } : {}), ...(rev ? { rev } : {}) })
  }

  private apply(id: string, { change }: CommittedChange) {
    if (change.kind === 'conversation.created') this.describe(change.summary)
    if (change.kind === 'turn.started') this.index.put(id, change.turnId, 'request', change.at, saidRequest(change.request.text))
    if (change.kind !== 'item.settled' && change.kind !== 'turn.ended') return
    const at = this.service.store.turn(id, change.turnId)?.at
    if (at === undefined) return
    if (change.kind === 'item.settled') this.index.put(id, change.turnId, change.item.id, at, stepText(change.item))
    else if (change.answer) this.reply(id, change.turnId, at, change.answer)
  }

  private reply(id: string, turnId: string, at: number, answer: string) {
    this.index.dropRepeats(id, turnId, answer)
    this.index.put(id, turnId, 'reply', at, answer)
  }

  /** Reads a stored conversation from what the index last saw, or whole. */
  private readStored(id: string) {
    const opened = this.service.open(id, this.index.rev(id))
    const summary = this.service.store.summary(id)
    if (!opened || !summary) return
    this.describe(summary)
    if (opened.kind === 'tail') for (const change of opened.changes) this.apply(id, change)
    else for (const turn of opened.state.turns) {
      this.index.put(id, turn.id, 'request', turn.at, saidRequest(turn.request.text))
      for (const item of turn.items) this.index.put(id, turn.id, item.id, turn.at, stepText(item))
      if (turn.ended?.answer) this.reply(id, turn.id, turn.at, turn.ended.answer)
    }
    this.describe(summary, opened.rev)
  }

  private async readAll() {
    const workspaces = this.options.workspaces?.() ?? []
    for (const workspaceId of workspaces) {
      for (const { id } of this.service.store.listConversations(workspaceId)) {
        if (this.closed) return
        if (this.index.isForgotten(id) || this.index.rev(id) >= this.service.store.rev(id)) continue
        this.index.transaction(() => this.readStored(id))
        await pause()
      }
    }
    for (const workspaceId of workspaces) {
      await this.readRuns(workspaceId)
      await this.readChats(workspaceId)
      await this.readArchd(workspaceId)
      if (this.closed) return
    }
  }

  // What came before the host store

  /** Saved runs of turns the host store does not have. Each is read once. */
  private async readRuns(workspaceId: string) {
    for (const run of this.options.runs.list(workspaceId)) {
      if (this.closed) return
      const id = run.threadId
      const marker = `run:${run.key}`
      if (!id || run.mappingAttemptId || ['starting', 'running', 'stopping'].includes(run.state)) continue
      if (this.index.meta(marker) !== undefined || this.service.store.turn(id, run.messageId)) continue
      const items = this.options.runs.events(workspaceId, run.key).flatMap((event, index) => turnItem(run.key, index, event) ?? [])
      const title = this.options.title?.(workspaceId, id)
      this.index.transaction(() => {
        this.index.describe(id, workspaceId, { client: currentClientId(run.hostId), ...(title ? { title } : {}), at: run.startedAt })
        for (const item of items) this.index.put(id, run.messageId, item.id, run.startedAt, stepText(item))
        if (!this.index.isForgotten(id)) this.index.setMeta(`opens:${id}`, '1')
        this.index.setMeta(marker, '1')
      })
      await pause()
    }
  }

  /** Ambio chat transcripts the host store does not have, read again only when they change. */
  private async readChats(workspaceId: string) {
    const chat = this.options.chat
    let conversations: ReturnType<ChatSource['list']> = []
    try { conversations = chat?.list(workspaceId) ?? [] } catch { /* the project is gone */ }
    for (const conversation of conversations) {
      if (this.closed) return
      const id = chatConversationId(conversation.id)
      const marker = `chat:${conversation.id}`
      if (conversation.mappingAttemptId || this.service.store.summary(id) || this.index.meta(marker) === String(conversation.updatedAt)) continue
      const { messages } = chat!.cached(conversation.id)
      const title = this.options.title?.(workspaceId, conversation.id) || conversation.title
      this.index.transaction(() => {
        this.index.describe(id, workspaceId, { client: CHAT_DELIVERY, title, at: conversation.createdAt })
        let turn: { id: string; at: number } | undefined
        for (const message of messages) {
          if (message.role === 'user') {
            turn = { id: message.id, at: message.createdAt ?? conversation.createdAt }
            this.index.put(id, turn.id, 'request', turn.at, saidRequest(message.parts.filter(part => part.kind === 'text').map(part => part.text).join('\n\n')))
          } else if (turn) for (const part of message.parts) {
            const item = chatItem(part, true)
            if (item) this.index.put(id, turn.id, item.id, turn.at, stepText(item))
          }
        }
        if (!this.index.isForgotten(id)) this.index.setMeta(`opens:${id}`, '1')
        this.index.setMeta(marker, String(conversation.updatedAt))
      })
      await pause()
    }
  }

  /** archd's messages sent or answered since the last read. A project it cannot read now is read the next time. */
  private readArchd(workspaceId: string): Promise<void> {
    const pending = this.archdReads.get(workspaceId)
    if (pending) return pending
    if (Date.now() - (this.archdReadAt.get(workspaceId) ?? 0) < REFRESH_MS) return Promise.resolve()
    const read = this.readSaid(workspaceId).catch(() => {}).finally(() => {
      this.archdReads.delete(workspaceId)
      this.archdReadAt.set(workspaceId, Date.now())
    })
    this.archdReads.set(workspaceId, read)
    return read
  }

  private async readSaid(workspaceId: string) {
    const key = `archd:${workspaceId}`
    while (!this.closed) {
      const [after, afterId] = JSON.parse(this.index.meta(key) ?? '[0,""]') as [number, string]
      const response = await this.options.archd(`/api/canvas/said?workspace=${encodeURIComponent(workspaceId)}&after=${after}&afterId=${encodeURIComponent(afterId)}&limit=${PAGE}`)
      if (this.closed || response.status !== 200) return
      const messages = (response.body?.messages ?? []) as SaidMessage[]
      const last = messages.at(-1)
      if (!last) return
      this.index.transaction(() => {
        // An Ambio chat keeps its own transcript.
        for (const message of messages) if (!message.mapping && !isChatConversation(message.threadId ?? '')) this.putSaid(workspaceId, message)
        this.index.setMeta(key, JSON.stringify([last.changedAt, last.id]))
      })
      if (messages.length < PAGE) return
      await pause()
    }
  }

  private putSaid(workspaceId: string, message: SaidMessage) {
    const id = message.threadId || message.id
    const title = this.options.title?.(workspaceId, deskConversationId(id))
    this.index.describe(id, workspaceId, {
      at: message.createdAt, ...(title ? { title } : {}),
      ...(message.agent ? { client: currentClientId(message.agent) } : {}),
    })
    this.index.put(id, message.id, 'request', message.createdAt, saidRequest(message.note))
    message.replies?.forEach((reply, index) => {
      if (index === 0) this.reply(id, message.id, message.createdAt, reply.body)
      else this.index.put(id, message.id, `reply:${index}`, message.createdAt, reply.body)
    })
  }
}
