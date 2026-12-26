import { saidRequest, type SessionSender } from '../../shared/agentSessions.ts'
export { forkedNote, forkedRequest, forkTranscript } from '../../shared/conversationFork.ts'

export function canvasReference(type: string, id: string, label: string): string {
  return `ambio://${type}/${encodeURIComponent(id)}?label=${encodeURIComponent(label)}`
}
/**
 * A reference's parts. Read with a pattern, not URL: the Chromium in
 * Electron 31 gives a custom scheme like ambio:// no host ("ambio://file/x"
 * has pathname "//file/x"), where Node and newer browsers give "file".
 */
function parseReference(reference: string): { type: string; id: string; params: URLSearchParams } | null {
  const found = /^ambio:\/\/([^/?#]+)\/([^?#]*)(?:\?([^#]*))?/i.exec(reference)
  if (!found) return null
  try { return { type: found[1].toLowerCase(), id: decodeURIComponent(found[2]), params: new URLSearchParams(found[3] ?? '') } } catch { return null }
}
export function referenceTarget(reference: string): { id: string; label: string } {
  const parsed = parseReference(reference)
  if (!parsed) return { id: '', label: reference }
  return { id: parsed.type === 'planned' ? `planned:${parsed.id}` : parsed.id, label: parsed.params.get('label') || parsed.id || reference }
}
/**
 * Lines of a file attached to a message: a file reference that also names a
 * line range, labelled "path:12-20". With no lines it is the file itself,
 * the same reference selecting the file on the map makes.
 */
export function codeReference(fileId: string, relPath: string, lines?: { start: number; end: number }): string {
  if (!lines) return canvasReference('file', fileId, relPath)
  const range = lines.start === lines.end ? `${lines.start}` : `${lines.start}-${lines.end}`
  return `${canvasReference('file', fileId, `${relPath}:${range}`)}&lines=${range}`
}
/** The line range a file reference names, if any. */
export function referenceLines(reference: string): { start: number; end: number } | null {
  const parsed = parseReference(reference)
  const found = parsed?.type === 'file' ? /^(\d+)(?:-(\d+))?$/.exec(parsed.params.get('lines') ?? '') : null
  if (!found) return null
  const start = Number(found[1])
  const end = Number(found[2] ?? found[1])
  return start >= 1 && end >= start ? { start, end } : null
}
export function messageReferences(selection: string): string[] {
  try { const refs = JSON.parse(selection); return Array.isArray(refs) ? refs.filter(ref => typeof ref === 'string') : [] } catch { return [] }
}
export function inboxStatus(message: { status: string; agent?: string; deliveredTo?: string | null; leaseExpiresAt?: number; review?: { decision: string } }, now = Date.now()): string {
  if (message.status === 'answered') return message.review?.decision === 'accepted' ? 'Accepted' : 'Answered'
  if (message.status === 'cancelled') return 'Cancelled'
  if (message.status === 'delivered' && (message.leaseExpiresAt ?? 0) > now) return `Picked up by ${message.agent || 'agent'}`
  if (message.review?.decision === 'reopened') return 'Changes requested, waiting for agent'
  return 'Not started'
}

/**
 * Where a work order stands, for the inbox's stage filter: one bucket per
 * order, matching what inboxStatus says about it.
 */
export type WorkOrderStage = 'waiting' | 'working' | 'accepted' | 'answered' | 'cancelled'

export const WORK_ORDER_STAGES: Array<{ stage: WorkOrderStage; label: string }> = [
  { stage: 'waiting', label: 'Waiting' },
  { stage: 'working', label: 'Working' },
  { stage: 'accepted', label: 'Accepted' },
  { stage: 'answered', label: 'Answered' },
  { stage: 'cancelled', label: 'Cancelled' },
]

export function workOrderStage(message: { status: string; leaseExpiresAt?: number; review?: { decision: string } }, now = Date.now()): WorkOrderStage {
  if (message.status === 'answered') return message.review?.decision === 'accepted' ? 'accepted' : 'answered'
  if (message.status === 'cancelled') return 'cancelled'
  if (message.status === 'delivered' && (message.leaseExpiresAt ?? 0) > now) return 'working'
  return 'waiting'
}

export function workOrderStageCounts(messages: Array<Parameters<typeof workOrderStage>[0]>, now = Date.now()): Record<WorkOrderStage, number> {
  const counts: Record<WorkOrderStage, number> = { waiting: 0, working: 0, accepted: 0, answered: 0, cancelled: 0 }
  for (const message of messages) counts[workOrderStage(message, now)]++
  return counts
}

/**
 * What a turn is, as stored with it. There is no choice of mode
 * (DECISIONS 2026-11-23): the agent works out from the request whether to
 * answer, plan or change code, and what it may do is the agent's access
 * level. Only a turn sent with /plan is marked: it asks for a plan first and
 * holds the agent to reading, and it is the only one labelled.
 */
export const turnLabel = (plan: boolean | undefined): string => plan ? 'Plan' : ''

/**
 * What a mapping turn is, ahead of the brief. A mapping writes a proposed map
 * with edit_systems, which the user reviews, so it says that instead of
 * drawing a sheet.
 */
export const MAPPING_CONTRACT = 'This is a mapping request. Do not change any code. Your only task is to map this project thoroughly. Inspect source, group every indexed file by responsibility, and check the complete hierarchy before submitting with edit_systems. Do not create sheets, work orders, work sessions, investigations or live-map edits. Save any mapping notes with edit_systems op note BEFORE submission. commit_session (or propose for a small map) is your FINAL action: it permanently locks this session, automatically completes the mapping request and stops the agent before the human enters Review. Do not read more tools or perform any other action after submission. The human starts ordinary work only after reviewing this map.'

/**
 * Asks a mapping agent to narrate as it goes. Some agents (Codex in code mode)
 * do long stretches of work that print nothing, so the person watching sees
 * only these. Sent after the contract, which stays the prefix that marks a
 * mapping request.
 */
export const MAPPING_PROGRESS = 'While you work, post a one-sentence progress message before each major step (reading code, grouping files, drafting or checking the hierarchy), saying what you are about to do, so the person watching can follow along.'

/** How a mapping turn reads in the conversation, instead of its whole brief. */
export const MAPPING_TITLE = 'Map this project\u2019s architecture'

/** The person-facing text of a request: a mapping turn reads as its title. */
export function requestText(text: string): string {
  return text.startsWith(MAPPING_CONTRACT) ? MAPPING_TITLE : saidRequest(text).text
}

/**
 * A turn as the person wrote it, and whether it was a /plan turn. A mapping
 * turn reads as its title and is labelled as nothing in particular.
 */
export function turnRequest(message: { note: string; plan?: boolean }): { plan: boolean; text: string; forked?: boolean; from?: SessionSender; lead?: { tookOver?: string } } {
  if (message.note.startsWith(MAPPING_CONTRACT)) return { plan: false, text: MAPPING_TITLE }
  const { text, forked, from, lead } = saidRequest(message.note)
  return { plan: message.plan === true, text, ...(forked ? { forked } : {}), ...(from ? { from } : {}), ...(lead ? { lead } : {}) }
}

/**
 * A conversation: the requests that share a thread, oldest first. A request
 * with no thread of its own (sent before conversations) is a conversation of
 * one.
 */
export interface Conversation<T> {
  id: string
  /** The first request, as the person wrote it. */
  title: string
  turns: T[]
  lastAt: number
  /** Where the latest turn that was not cancelled stands. */
  stage: WorkOrderStage
}

/**
 * A conversation as the daemon lists it: every one the project has, however
 * few of its messages this window has read (archd-go inbox_conversations.go).
 */
export interface ConversationRecord {
  id: string
  /** The first request, as the person wrote it. */
  title: string
  turns: number
  startedAt: number
  lastAt: number
  lastId: string
  repliedAt?: number
  status: string
  leaseExpiresAt?: number
  agent?: string
}

/** What a request is called in a list: its first line. */
export const conversationTitle = (note: string) => requestText(note).split('\n')[0].trim()

/** One conversation for the Sessions list. */
export interface ListedConversation {
  id: string; title: string; startedAt: number; lastAt: number; replyAt: number; stage: WorkOrderStage; agent?: string
}

/**
 * Every conversation, the latest first. The daemon's list says which there are,
 * what each is called and when it began. Loaded messages only add what the list
 * does not have yet: a turn just sent, or a reply since it was read.
 */
export function listedConversations<T extends ConversationTurn & { reply?: { createdAt: number } }>(records: readonly ConversationRecord[], loaded: readonly Conversation<T>[], now = Date.now()): ListedConversation[] {
  const threads = new Map(loaded.map(thread => [thread.id, thread]))
  const replyAt = (thread?: Conversation<T>) => Math.max(0, ...(thread?.turns.map(turn => turn.reply?.createdAt ?? 0) ?? []))
  const listed = records.map((record): ListedConversation => {
    const thread = threads.get(record.id)
    threads.delete(record.id)
    return {
      id: record.id, title: record.title, startedAt: record.startedAt, agent: record.agent,
      lastAt: Math.max(record.lastAt, thread?.lastAt ?? 0), replyAt: Math.max(record.repliedAt ?? 0, replyAt(thread)),
      stage: thread && thread.lastAt >= record.lastAt ? thread.stage : workOrderStage(record, now),
    }
  })
  for (const thread of threads.values()) listed.push({ id: thread.id, title: thread.title, startedAt: thread.turns[0].createdAt, lastAt: thread.lastAt, replyAt: replyAt(thread), stage: thread.stage })
  return listed.sort((a, b) => b.lastAt - a.lastAt || (a.id < b.id ? 1 : -1))
}

type ConversationTurn = Parameters<typeof workOrderStage>[0] & { id: string; threadId?: string; note: string; plan?: boolean; createdAt: number }

export function conversations<T extends ConversationTurn>(messages: T[], now = Date.now()): Conversation<T>[] {
  const byThread = new Map<string, T[]>()
  for (const message of messages) {
    const id = message.threadId || message.id
    byThread.set(id, [...(byThread.get(id) ?? []), message])
  }
  return [...byThread].map(([id, unordered]) => {
    const turns = [...unordered].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1))
    const latest = [...turns].reverse().find(turn => turn.status !== 'cancelled') ?? turns[turns.length - 1]
    return {
      id, turns,
      title: conversationTitle(turns[0].note),
      lastAt: turns[turns.length - 1].createdAt,
      stage: workOrderStage(latest, now),
    }
  }).sort((a, b) => b.lastAt - a.lastAt || (a.id < b.id ? 1 : -1))
}

