import type { CheckoutStatus } from '../../shared/types'
import { agentIdentity } from '../canvas/agentCursors.ts'
import { branchLabel } from './branchMapModel.ts'
import type { Preference } from '../store/conversationPreferences.ts'

/**
 * The session strip (layout B, DECISIONS 2026-11-24): one square per live or
 * recent conversation beside the map, in its agent's colour, saying whether
 * it works, needs the person, has a reply waiting or failed, and which branch
 * it works on. The panel computes the inputs; this decides what each square
 * says.
 */

export type SessionState = 'needs-you' | 'working' | 'failed' | 'unread' | 'idle'

export interface StripSession {
  id: string
  title: string
  agent: string
  agentName: string
  color: string
  state: SessionState
  /** Things waiting for the person: approvals and questions. */
  needs: number
  startedAt: number
  lastAt: number
  rootId?: string
  branch?: string
  /** It works in a worktree of its own. */
  worktree: boolean
  /** It works on the branch whose map the Floor shows. */
  onFloor: boolean
  /** What the person last asked, the agent's latest answer and when. */
  request?: string
  reply?: string
  replyAt?: number
  /** When the turn it is working on started. */
  turnStartedAt?: number
  /** What it is waiting for the person to allow or answer. */
  asking?: string
  /** The person pinned it: it stays, first, until unpinned. */
  pinned: boolean
  /** A team's lead: the agents doing its tasks, nested under its square (AGENT_TEAMS_PLAN §8). */
  team?: Array<{ agent: string; agentName: string; color: string; title: string; working: boolean }>
}

export interface SessionInput {
  id: string
  title: string
  agent: string
  startedAt: number
  lastAt: number
  working: boolean
  failed: boolean
  unread: boolean
  needs: number
  /** Where it works; the project's folder when it does not say. */
  rootPath?: string
  request?: string
  reply?: string
  replyAt?: number
  turnStartedAt?: number
  asking?: string
  /** A team's lead: each task's agent (a client id) and whether it is working. */
  team?: Array<{ agent: string; title: string; working: boolean }>
}

/** Squares shown before the rest fold into "+N". */
export const STRIP_LIMIT = 7
/** A quiet conversation stays on the strip this long after its last turn. */
export const STRIP_RECENT_MS = 45 * 60_000

const pathKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

export function sessionState(input: Pick<SessionInput, 'working' | 'failed' | 'unread' | 'needs'>): SessionState {
  if (input.needs > 0) return 'needs-you'
  if (input.working) return 'working'
  if (input.failed) return 'failed'
  if (input.unread) return 'unread'
  return 'idle'
}

/**
 * Whether a conversation is on the strip. On its own, the strip shows every
 * conversation that is working, asking, has an unread reply or failed, and a
 * quiet one for 45 minutes after its last activity. The person's choice comes
 * first: a pinned one always shows; a removed one stays away until it does
 * something new (a reply, a question, a new turn); one shown by hand stays
 * 45 minutes from then, or from its last activity, whichever is later.
 */
export function onStrip(input: Pick<SessionInput, 'working' | 'failed' | 'unread' | 'needs' | 'lastAt'>, choice: Pick<Preference, 'rail' | 'railAt'> | undefined, now: number): boolean {
  if (choice?.rail === 'pinned') return true
  if (choice?.rail === 'hidden') return input.lastAt > (choice.railAt ?? 0)
  const since = choice?.rail === 'shown' ? Math.max(input.lastAt, choice.railAt ?? 0) : input.lastAt
  return sessionState(input) !== 'idle' || now - since < STRIP_RECENT_MS
}

export function buildStripSessions(
  inputs: readonly SessionInput[], checkouts: readonly CheckoutStatus[], projectRoot: string, now: number,
  choiceOf: (id: string) => Pick<Preference, 'rail' | 'railAt'> | undefined = () => undefined,
): StripSession[] {
  const floor = checkouts.find(checkout => checkout.isFocused)
  const sessions = inputs.filter(input => onStrip(input, choiceOf(input.id), now)).map(input => {
    const state = sessionState(input)
    const choice = choiceOf(input.id)
    const where = pathKey(input.rootPath || projectRoot)
    const checkout = checkouts.find(item => pathKey(item.path) === where)
      ?? (where === pathKey(projectRoot) ? checkouts.find(item => item.isPrimary) : undefined)
    const identity = agentIdentity(input.agent)
    return {
      id: input.id, title: input.title, agent: identity.id, agentName: identity.name, color: identity.color,
      state, needs: input.needs, startedAt: input.startedAt, lastAt: input.lastAt,
      request: input.request, reply: input.reply, replyAt: input.replyAt, turnStartedAt: input.turnStartedAt, asking: input.asking,
      pinned: choice?.rail === 'pinned', pinnedAt: choice?.rail === 'pinned' ? choice.railAt ?? 0 : 0,
      ...(checkout ? { rootId: checkout.rootId, branch: checkout.branch || undefined } : {}),
      worktree: !!checkout && !checkout.isPrimary,
      onFloor: !checkout || !floor || checkout.rootId === floor.rootId,
      ...(input.team?.length ? { team: input.team.map(member => {
        const who = agentIdentity(member.agent)
        return { agent: who.id, agentName: who.name, color: who.color, title: member.title, working: member.working }
      }) } : {}),
    }
  })
  // Pinned squares first, in the order they were pinned; the rest keep their
  // place oldest first, so a square never jumps because another one spoke.
  return sessions
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.pinned ? a.pinnedAt - b.pinnedAt : 0) || a.startedAt - b.startedAt || a.id.localeCompare(b.id))
    .map(({ pinnedAt: _pinnedAt, ...session }) => session satisfies StripSession)
}

/** The word under a square, for a session doing something; quiet ones say nothing. */
export function sessionStateWord(state: SessionState): string {
  switch (state) {
    case 'needs-you': return 'ASKING'
    case 'working': return 'WORKING'
    case 'failed': return 'ERROR'
    case 'unread': return 'READY'
    default: return ''
  }
}

/** "40s", "3m", "1h 5m". */
export function shortDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`
}

/** Markdown and whitespace folded into one readable line. */
export function plainLine(text: string | undefined, limit: number): string {
  const plain = (text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > limit ? `${plain.slice(0, limit - 1).trimEnd()}…` : plain
}

/** The card's time, top right: how long it has worked, or when it answered. */
export function sessionTime(session: StripSession, now: number): string {
  if (session.state === 'working' || session.state === 'needs-you') return session.turnStartedAt ? shortDuration(now - session.turnStartedAt) : ''
  return session.replyAt ? `${shortDuration(now - session.replyAt)} ago` : ''
}

/**
 * The card's one status line, only when the session is doing something the
 * person would want to know: what it is doing, what it wants, or that it
 * failed. A quiet session has none; its answer speaks for it.
 */
export function sessionStatus(session: StripSession, activity?: string): { text: string; tone: 'working' | 'alarm' } | null {
  switch (session.state) {
    case 'working': return { text: activity ? activity[0].toUpperCase() + activity.slice(1) : 'Working', tone: 'working' }
    case 'needs-you': return { text: session.asking ? `Waiting for you: ${session.asking}` : 'Waiting for you', tone: 'alarm' }
    case 'failed': return { text: 'Stopped with an error', tone: 'alarm' }
    default: return null
  }
}

/** What a square says aloud and in its card. */
export function sessionSentence(session: StripSession): string {
  const team = session.team?.length ? `. Team: ${session.team.filter(member => member.working).length} of ${session.team.length} tasks working` : ''
  return `${stateSentence(session)}${team}`
}

function stateSentence(session: StripSession): string {
  switch (session.state) {
    case 'needs-you': return session.needs === 1 ? 'Needs you: 1 request waiting' : `Needs you: ${session.needs} requests waiting`
    case 'working': return 'Working'
    case 'failed': return 'Stopped with an error'
    case 'unread': return 'Reply ready'
    default: return 'Idle'
  }
}

export function sessionPlace(session: StripSession): string {
  if (!session.branch) return session.worktree ? 'In its own worktree' : 'In this project'
  const name = branchLabel(session.branch)
  return session.worktree ? `On ${name}, in its own worktree` : `On ${name}`
}

/** The squares to draw, and how many more fold into "+N". Pinned sessions,
 *  and ones working or needing the person, are never folded away. */
export function visibleSessions(sessions: readonly StripSession[], limit = STRIP_LIMIT): { shown: StripSession[]; more: number } {
  if (sessions.length <= limit) return { shown: [...sessions], more: 0 }
  const urgent = new Set(sessions.filter(session => session.pinned || session.state === 'needs-you' || session.state === 'working').map(session => session.id))
  const shown: StripSession[] = []
  for (const session of sessions) {
    const room = limit - shown.length
    const urgentLeft = sessions.filter(other => urgent.has(other.id) && !shown.includes(other) && other !== session).length
    if (urgent.has(session.id) || room > urgentLeft) shown.push(session)
    if (shown.length >= limit) break
  }
  return { shown, more: sessions.length - shown.length }
}
