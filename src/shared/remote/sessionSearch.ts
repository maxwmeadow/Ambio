/** The phone's Search sessions: what the phone knows of its conversations, joined with what each computer found in their messages. */
import { findMatches, type ConversationHit, type SearchPart } from '../conversationSearch.ts'
import { sessionKey, type Session } from './liveInbox.ts'

export interface HostHit extends ConversationHit { hostId: string }

export interface SessionResult {
  key: string
  hostId: string
  workspaceId: string
  conversationId: string
  title: string
  client: string
  at: number
  /** The words around the match, when a message matched. */
  snippet?: string
  turnId?: string
  part?: SearchPart
}

/** One list, newest first. `also`: what else names a conversation, such as its project and agent. */
export function searchSessions(sessions: readonly Session[], hits: readonly HostHit[], query: string, also: (session: Session) => (string | undefined)[]): SessionResult[] {
  const known = new Map(sessions.map(session => [sessionKey(session), session]))
  const results = new Map<string, SessionResult>()
  for (const { hostId, workspaceId, conversationId, title, client, at, turnId, part, snippet } of hits) {
    const key = JSON.stringify([hostId, workspaceId, conversationId])
    results.set(key, { key, hostId, workspaceId, conversationId, title: known.get(key)?.title || title, client, at, ...(turnId ? { turnId, part, snippet } : {}) })
  }
  for (const [key, session] of known) {
    if (results.has(key) || ![session.title, ...also(session)].some(text => text && findMatches(text, query).length)) continue
    results.set(key, { key, hostId: session.hostId, workspaceId: session.workspaceId, conversationId: session.id, title: session.title ?? '', client: session.client, at: session.updatedAt })
  }
  return [...results.values()].sort((a, b) => b.at - a.at)
}
