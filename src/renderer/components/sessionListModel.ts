import type { CheckoutStatus } from '../../shared/types'
import { agentIdentity } from '../canvas/agentCursors.ts'
import { branchLabel } from './branchMapModel.ts'
import type { Preference } from '../store/conversationPreferences.ts'
import { teamLine, type Delegation } from '../../shared/teamTasks.ts'

/**
 * The Sessions list in the left drawer: every conversation, newest activity
 * first, with the sessions one started nested under it. The agent panel
 * computes the inputs; this decides the order, the nesting and what each row
 * says.
 */

export type SessionState = 'needs-you' | 'working' | 'failed' | 'unread' | 'idle'

/** A team's delegation, listed under its lead. `rowId` is its conversation's, once it has one. */
export interface TeamRow extends Delegation { rowId?: string }

export interface Session {
  id: string
  title: string
  agent: string
  agentName: string
  color: string
  state: SessionState
  /** Its message waits for its agent to launch. */
  starting?: boolean
  /** Things waiting for the person: approvals and questions. */
  needs: number
  /** Questions it pinned and carries on without. */
  questions: number
  startedAt: number
  lastAt: number
  /** The session that started this one. */
  parentId?: string
  rootId?: string
  branch?: string
  /** It works in a worktree of its own. */
  worktree: boolean
  /** It works on the branch whose map the Floor shows. */
  onFloor: boolean
  /** What it is waiting for the person to allow or answer. */
  asking?: string
  /** The person pinned it: it stays first until unpinned. */
  pinned: boolean
  /** A team's lead: what it handed out (AGENT_TEAMS_PLAN §8). */
  team?: TeamRow[]
}

export interface SessionInput {
  id: string
  title: string
  agent: string
  startedAt: number
  lastAt: number
  working: boolean
  /** Its message waits for its agent to launch. */
  starting?: boolean
  failed: boolean
  unread: boolean
  needs: number
  questions?: number
  parentId?: string
  /** Where it works; the project's folder when it does not say. */
  rootPath?: string
  /** Its message carried a map clash to settle. */
  settling?: boolean
  asking?: string
  team?: TeamRow[]
}

export interface SessionNode { session: Session; children: SessionNode[] }

const pathKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

export function sessionState(input: Pick<SessionInput, 'working' | 'failed' | 'unread' | 'needs'>): SessionState {
  if (input.needs > 0) return 'needs-you'
  if (input.working) return 'working'
  if (input.failed) return 'failed'
  if (input.unread) return 'unread'
  return 'idle'
}

export function buildSessions(
  inputs: readonly SessionInput[], checkouts: readonly CheckoutStatus[], projectRoot: string,
  choiceOf: (id: string) => Pick<Preference, 'rail' | 'railAt'> | undefined = () => undefined,
): Session[] {
  const floor = checkouts.find(checkout => checkout.isFocused)
  const pinnedAt = (id: string) => choiceOf(id)?.railAt ?? 0
  return inputs.map((input): Session => {
    const where = pathKey(input.rootPath || projectRoot)
    const checkout = checkouts.find(item => pathKey(item.path) === where)
      ?? (where === pathKey(projectRoot) ? checkouts.find(item => item.isPrimary) : undefined)
    const identity = agentIdentity(input.agent)
    return {
      id: input.id, title: input.title, agent: identity.id, agentName: identity.name, color: identity.color,
      state: sessionState(input), starting: input.starting, needs: input.needs, questions: input.questions ?? 0, startedAt: input.startedAt, lastAt: input.lastAt,
      parentId: input.parentId, asking: input.asking, team: input.team,
      pinned: choiceOf(input.id)?.rail === 'pinned',
      ...(checkout ? { rootId: checkout.rootId, branch: checkout.branch || undefined } : {}),
      worktree: !!checkout && !checkout.isPrimary,
      onFloor: !checkout || !floor || checkout.rootId === floor.rootId,
    }
  // Pinned first, in the order they were pinned; then the latest to say something.
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.pinned ? pinnedAt(a.id) - pinnedAt(b.id) : 0)
    || b.lastAt - a.lastAt || a.id.localeCompare(b.id))
}

/**
 * Sessions under the one that started them, to any depth, each level in the
 * order `buildSessions` gives: pinned, then the latest activity. One whose parent is gone, or that would loop back to itself,
 * stands on its own.
 */
export function sessionTree(sessions: readonly Session[]): SessionNode[] {
  const nodes = new Map(sessions.map(session => [session.id, { session, children: [] as SessionNode[] }]))
  const parentOf = (session: Session) => {
    const seen = new Set([session.id])
    for (let id = session.parentId; id && nodes.has(id); id = nodes.get(id)!.session.parentId) {
      if (seen.has(id)) return undefined
      seen.add(id)
    }
    return session.parentId ? nodes.get(session.parentId) : undefined
  }
  const roots: SessionNode[] = []
  for (const node of nodes.values()) (parentOf(node.session)?.children ?? roots).push(node)
  return roots
}

const URGENCY: readonly SessionState[] = ['needs-you', 'failed', 'working', 'unread', 'idle']

/** What a row's mark shows. A folded one speaks for the sessions it hides. */
export function nodeMark(node: SessionNode, folded: boolean): { state: SessionState; needs: number; questions: number } {
  let { state, needs, questions } = node.session
  if (folded) for (const child of node.children) {
    const mark = nodeMark(child, true)
    needs += mark.needs
    questions += mark.questions
    if (URGENCY.indexOf(mark.state) < URGENCY.indexOf(state)) state = mark.state
  }
  return { state, needs, questions }
}

/** What the Sessions button says while its list is closed. */
export function sessionsNotice(inputs: readonly SessionInput[]): { asking: number; questions: number; unread: number } {
  const states = inputs.map(sessionState)
  return { asking: states.filter(state => state === 'needs-you').length, questions: inputs.reduce((sum, input) => sum + (input.questions ?? 0), 0), unread: inputs.filter(input => input.unread).length }
}

/** What a session is doing, in words. `activity` is what its agent does now. */
export function sessionSentence(session: Session, activity?: string): string {
  const team = session.team ? `. ${teamLine(session.team).text}` : ''
  const questions = session.questions ? `. ${session.questions === 1 ? '1 question' : `${session.questions} questions`} to answer when you like` : ''
  return `${stateSentence(session, activity)}${questions}${team}`
}

function stateSentence(session: Session, activity?: string): string {
  switch (session.state) {
    case 'needs-you': return session.asking ? `Waiting for you: ${session.asking}` : session.needs === 1 ? 'Needs you: 1 request waiting' : `Needs you: ${session.needs} requests waiting`
    case 'working': return session.starting ? 'Starting' : activity ? activity[0].toUpperCase() + activity.slice(1) : 'Working'
    case 'failed': return 'Stopped with an error'
    case 'unread': return 'Reply ready'
    default: return 'Idle'
  }
}

export function sessionPlace(session: Session): string {
  if (!session.branch) return session.worktree ? 'In its own worktree' : 'In this project'
  const name = branchLabel(session.branch)
  return session.worktree ? `On ${name}, in its own worktree` : `On ${name}`
}
