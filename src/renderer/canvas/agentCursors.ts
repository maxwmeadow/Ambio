import type { AgentAction } from '../../shared/types.ts'
import type { AgentFileStep } from '../../shared/agentFileActivity.ts'

/**
 * Agent cursors: where each agent is working on the map, right now.
 *
 * One cursor per agent thread, like a collaborator's pointer in a shared
 * document. The cursor is attribution and attention only: what changed is
 * still animated by the semantic stream (agentActionVisual.ts), so a cursor
 * never adds a second animation for an edit. It says who, and where.
 *
 * This module is the model, kept free of the canvas: the store folds file steps
 * and MCP actions into cursors here, and AgentCursorLayer draws them.
 */

export type AgentCursorVerb =
  | 'reading' | 'editing' | 'adding' | 'deleting'
  | 'updating' | 'planning' | 'tracing' | 'investigating'
  | 'thinking' | 'done'

export interface AgentCursor {
  id: string
  /** The agent host ("claude-code", "codex", "ambio-chat"). */
  agent: string
  name: string
  color: string
  /** 2 for the second cursor of the same agent, so two Claude chats read apart. */
  ordinal: number
  verb: AgentCursorVerb
  /** What the verb is about: a file name, "3 files", a system's name. */
  subject: string
  /** The whole phrase, when it is already a sentence ("deleted a system"). */
  phrase?: string
  /** What it is thinking or running now, shown under its tag while it thinks. */
  thought?: string
  /** How fast it flies, 1 normally; its session's timeline raises it when behind. */
  pace?: number
  /** Files its last step touched that the map does not have yet: it moves onto them once they appear. */
  pending?: { paths: string[]; rootPath?: string }
  /** Semantic node ids the cursor is at. Empty until it has somewhere to be. */
  targets: string[]
  /** A step still in progress: the cursor stays parked and keeps scanning. */
  running: boolean
  /** It is stopped until the person answers: it stays where it is, and its bubble asks. */
  asking?: true
  /** The chat step behind the cursor, opened when its name is clicked. */
  step?: AgentFileStep
  /** Bumps whenever the cursor goes somewhere new, so the layer flies, ripples and pops again. */
  moveKey: number
  at: number
  /**
   * The checkout the agent works in, when it said: a cursor is drawn on its
   * own branch's map only (cursorOnFloor). Its targets are resolved by path
   * within that checkout, so they hold when the Floor moves there.
   */
  checkout?: CursorCheckout
}

export interface CursorCheckout {
  rootId?: string
  rootPath?: string
}

const pathKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/**
 * Whether a cursor belongs on the map the Floor shows. A cursor that never
 * said where it works is the Floor's (an agent outside Ambio in the project).
 */
export function cursorOnFloor(
  cursor: Pick<AgentCursor, 'checkout'>,
  floor: { rootId: string; path: string } | undefined,
  /** Every checkout's folder: a folder that is none of them (a resolved
   *  symlink, another spelling) cannot be placed, so it is the Floor's. */
  knownPaths?: readonly string[],
): boolean {
  const checkout = cursor.checkout
  if (!floor || !checkout || (!checkout.rootId && !checkout.rootPath)) return true
  if (checkout.rootId) return checkout.rootId === floor.rootId
  const at = pathKey(checkout.rootPath!)
  if (at === pathKey(floor.path)) return true
  if (!knownPaths) return false
  return !knownPaths.some(path => pathKey(path) === at)
}

/** The cursors drawn on the Floor's map; the rest are working on other branches. */
export function floorCursors(cursors: AgentCursors, floor: { rootId: string; path: string } | undefined, knownPaths?: readonly string[]): AgentCursors {
  if (!floor) return cursors
  let all = true
  const shown: AgentCursors = {}
  for (const [id, cursor] of Object.entries(cursors)) {
    if (cursorOnFloor(cursor, floor, knownPaths)) shown[id] = cursor
    else all = false
  }
  return all ? cursors : shown
}

export type AgentCursors = Record<string, AgentCursor>

/** Between tool calls for this long, an agent is thinking. */
export const CURSOR_THINKING_AFTER_MS = 1500
/** A finished turn's cursor says "done" this long before it leaves. */
export const CURSOR_DONE_LINGER_MS = 2400
/** A cursor's target that is nowhere on the map (a file in the Unsorted bin, a
 *  folder nothing on the map holds yet): it works in the open. */
export const OFF_MAP = 'off-map'
/** An agent Ambio cannot see end its turn leaves after this much quiet. */
export const CURSOR_IDLE_FORGET_MS = 45000
/** A step that never reported finishing stops counting as running after this. */
export const CURSOR_RUNNING_STALE_MS = 20000
/** An MCP call within this long of a thread's last step belongs to that thread. */
const THREAD_CLAIMS_MCP_MS = 60000

/** A cursor whose turn is known to be over leaves after this little quiet, whatever kept it. */
export const CURSOR_OVER_MS = 4000

const NONE: ReadonlySet<string> = new Set()

const AGENTS: Array<{ match: RegExp; id: string; name: string; color: string }> = [
  { match: /^(ambio-chat|@chat|chat:)/, id: 'ambio-chat', name: 'Ambio', color: '#2f7d72' },
  { match: /claude/i, id: 'claude-code', name: 'Claude', color: '#c95a32' },
  { match: /codex|openai/i, id: 'codex', name: 'Codex', color: '#6a55c9' },
  { match: /antigravity|agy|gemini/i, id: 'antigravity-cli', name: 'Antigravity', color: '#2b74b0' },
  { match: /copilot/i, id: 'copilot-cli', name: 'Copilot', color: '#4a5566' },
  { match: /cursor/i, id: 'cursor-cli', name: 'Cursor', color: '#8a5a2b' },
  { match: /grok/i, id: 'grok', name: 'Grok', color: '#a8325f' },
  { match: /devin/i, id: 'devin-cli', name: 'Devin', color: '#4d8530' },
  { match: /muse/i, id: 'muse', name: 'Muse', color: '#9a720f' },
]
const OTHER_COLORS = ['#7a5c99', '#2f7f86', '#9b4d3a', '#5d6f2a']

/** Who an agent host is on the map: a short name and its own colour. */
export function agentIdentity(raw: string | undefined): { id: string; name: string; color: string } {
  const value = (raw ?? '').trim()
  const known = AGENTS.find(agent => agent.match.test(value))
  if (known) return { id: known.id, name: known.name, color: known.color }
  const id = value || 'agent'
  const words = id.replace(/[-_](cli|mcp|agent)$/i, '').split(/[-_\s]+/).filter(Boolean)
  const name = words.map(word => word[0].toUpperCase() + word.slice(1)).join(' ') || 'Agent'
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return { id, name, color: OTHER_COLORS[Math.abs(hash) % OTHER_COLORS.length] }
}

/** What the cursor's name tag says, for example "Claude 2". */
export function cursorName(cursor: Pick<AgentCursor, 'name' | 'ordinal'>): string {
  return cursor.ordinal > 1 ? `${cursor.name} ${cursor.ordinal}` : cursor.name
}

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

function sameTargets(a: readonly string[], b: readonly string[] | undefined): boolean {
  return !!b && a.length === b.length && a.every((id, index) => id === b[index])
}

function nextOrdinal(cursors: AgentCursors, agent: string): number {
  const taken = new Set(Object.values(cursors).filter(cursor => cursor.agent === agent).map(cursor => cursor.ordinal))
  let ordinal = 1
  while (taken.has(ordinal)) ordinal++
  return ordinal
}

function fileVerb(step: AgentFileStep): AgentCursorVerb {
  const operations = new Set(step.targets.map(target => target.operation))
  if (operations.has('delete')) return 'deleting'
  if (operations.has('add')) return 'adding'
  if (operations.has('edit') || operations.has('write')) return 'editing'
  return 'reading'
}

function place(
  cursors: AgentCursors,
  id: string,
  agentRaw: string | undefined,
  next: Pick<AgentCursor, 'verb' | 'subject' | 'running'> & { targets: string[]; step?: AgentFileStep; checkout?: CursorCheckout },
  moveKey: number,
  now: number,
): AgentCursors {
  const prev = cursors[id]
  const identity = agentIdentity(agentRaw ?? prev?.agent)
  const base = prev ?? { id, agent: identity.id, name: identity.name, color: identity.color, ordinal: nextOrdinal(cursors, identity.id), targets: [], moveKey }
  // Somewhere it cannot be shown (a file outside the map) keeps it where it is.
  const targets = next.targets.length ? next.targets : base.targets
  const moved = !prev || !sameTargets(targets, prev.targets)
  return {
    ...cursors,
    [id]: {
      ...base, verb: next.verb, subject: next.subject, targets, running: next.running,
      step: next.step ?? prev?.step, moveKey: moved ? moveKey : base.moveKey, at: now,
      checkout: next.checkout?.rootId || next.checkout?.rootPath ? next.checkout : base.checkout,
    },
  }
}

/**
 * Folds a native file step into the cursors. `resolve` finds the file on the
 * map, if it is indexed.
 */
export function applyStepToCursors(
  cursors: AgentCursors,
  step: AgentFileStep,
  resolve: (path: string) => { id: string } | undefined,
  moveKey: number,
  now: number,
  /** Where a file the map does not have yet will appear (agentFileActivity.nearAgentTarget). */
  near?: (path: string) => string | undefined,
): AgentCursors {
  if (!step.threadId) return cursors
  const id = `thread:${step.threadId}`
  const prev = cursors[id]
  if (step.ended) {
    // The turn is over: its cursor says done and leaves, and so does a cursor
    // the same agent's Ambio calls made on their own (an agent that only used
    // Ambio never had a thread cursor to end).
    const agent = agentIdentity(step.agent ?? prev?.agent).id
    let next = cursors
    for (const cursor of Object.values(cursors)) {
      // A question that outlives its turn is still asked: the cursor leaves once it is answered.
      if (cursor.asking) continue
      if (cursor.id === id || cursor.id.startsWith('mcp:') && cursor.agent === agent && cursor.verb !== 'done' && now - cursor.at < THREAD_CLAIMS_MCP_MS) {
        next = { ...next, [cursor.id]: { ...cursor, verb: 'done', subject: '', running: false, at: now } }
      }
    }
    return next
  }
  // A failed step looked at nothing: it moves nothing and says nothing.
  if (step.phase === 'failed') return prev?.running ? { ...cursors, [id]: { ...prev, running: false, at: now } } : cursors
  // A thought moves nothing: it says what the agent is on now, and keeps a
  // thinking agent's cursor alive. One with nowhere to be yet waits at home.
  if (step.thought) {
    if (prev?.verb === 'done') return cursors
    if (prev) return { ...cursors, [id]: { ...prev, thought: step.thought, at: now } }
    const placed = place(cursors, id, step.agent, { verb: 'thinking', subject: '', targets: [],
      running: false, checkout: step.rootPath ? { rootPath: step.rootPath } : undefined }, moveKey, now)
    return { ...placed, [id]: { ...placed[id], thought: step.thought } }
  }
  if (!step.targets.length) return cursors
  // An agent Ambio runs may call MCP before its first file step: that cursor
  // was this thread all along, so the thread takes it over rather than
  // showing the same agent twice.
  if (!prev) {
    const agent = agentIdentity(step.agent).id
    const early = Object.values(cursors).find(cursor => cursor.id.startsWith('mcp:') && cursor.agent === agent && cursor.verb !== 'done' && now - cursor.at < THREAD_CLAIMS_MCP_MS)
    if (early) {
      const { [early.id]: _taken, ...rest } = cursors
      cursors = { ...rest, [id]: { ...early, id } }
    }
  }
  const found = step.targets.map(target => ({ path: target.path, id: resolve(target.path)?.id }))
  const missing = found.filter(item => !item.id).map(item => item.path)
  let targets = [...new Set(found.flatMap(item => item.id ?? []))]
  // A file being created is not on the map yet: go to where it will appear.
  // Nowhere on the map at all: it works in the open, never parked on an
  // unrelated file while it says it is editing this one.
  if (!targets.length && near) targets = [...new Set(missing.flatMap(path => near(path) ?? []))]
  if (!targets.length) targets = [OFF_MAP]
  const subject = step.targets.length === 1 ? baseName(step.targets[0].path) : `${step.targets.length} files`
  const next = place(cursors, id, step.agent, { verb: fileVerb(step), subject, targets, running: step.phase === 'running', step,
    checkout: step.rootPath ? { rootPath: step.rootPath } : undefined }, moveKey, now)
  // A new step supersedes the last thought.
  return { ...next, [id]: { ...next[id], thought: undefined, phrase: undefined,
    pending: missing.length ? { paths: missing, rootPath: step.rootPath } : undefined } }
}

const ACTION_VERBS: Partial<Record<AgentAction['kind'], AgentCursorVerb>> = {
  read: 'reading', write: 'updating', plan: 'planning', trace: 'tracing', debug: 'investigating',
}

/**
 * Whose cursor an MCP call moves: the conversation it names, exactly; else
 * its agent's most recent thread; else a cursor of its own (an agent working
 * outside Ambio).
 */
export function actionCursorId(cursors: AgentCursors, action: Pick<AgentAction, 'agent' | 'threadId' | 'sessionId'>, now: number): string {
  if (action.threadId) return `thread:${action.threadId}`
  const identity = agentIdentity(action.agent)
  const thread = Object.values(cursors)
    .filter(cursor => cursor.id.startsWith('thread:') && cursor.agent === identity.id && cursor.verb !== 'done' && now - cursor.at < THREAD_CLAIMS_MCP_MS)
    .sort((a, b) => b.at - a.at)[0]
  return thread?.id ?? `mcp:${action.sessionId || identity.id}`
}

/**
 * Folds an MCP call into the cursors. An agent Ambio launched calls MCP from
 * the same thread it reports file steps for, so a call joins that thread's
 * cursor; an agent working outside Ambio gets a cursor of its own.
 */
export function applyActionToCursors(
  cursors: AgentCursors,
  action: AgentAction,
  labelOf: (nodeId: string) => string | undefined,
  moveKey: number,
  now: number,
): AgentCursors {
  const verb = ACTION_VERBS[action.kind]
  if (!verb || action.status === 'error') return cursors
  const identity = agentIdentity(action.agent)
  // A call that lands as its agent's turn ends is part of that turn: it does
  // not start a new cursor that would linger, thinking, after the turn.
  if (action.threadId ? cursors[`thread:${action.threadId}`]?.verb === 'done'
    : Object.values(cursors).some(cursor => cursor.agent === identity.id && cursor.verb === 'done')) return cursors
  const id = actionCursorId(cursors, action, now)
  const targets = [...new Set(action.targets ?? [])]
  const label = targets.length === 1 ? labelOf(targets[0]) : undefined
  const subject = label ?? (targets.length > 1 ? `${targets.length} items` : 'the map')
  // A target the map no longer has (a system just deleted): the call's own
  // summary is the sentence, not "updating" plus a fragment.
  const phrase = targets.length === 1 && !label && action.summary ? action.summary : undefined
  // A whole-map overview is not a place: the cursor stays where it was.
  const placed = targets.length > 12 ? [] : targets
  const next = place(cursors, id, action.agent, { verb, subject, targets: placed, running: false,
    checkout: action.rootId ? { rootId: action.rootId } : undefined }, moveKey, now)
  return { ...next, [id]: { ...next[id], phrase, thought: undefined } }
}

/** An agent pinning a question goes to what it asks about, and leaves the tag there. */
export function applyQuestionToCursors(cursors: AgentCursors, question: { threadId: string; client: string; about: { id: string; name: string }; rootPath?: string }, moveKey: number, now: number): AgentCursors {
  const id = `thread:${question.threadId}`
  if (cursors[id]?.verb === 'done') return cursors
  const next = place(cursors, id, question.client, { verb: 'planning', subject: question.about.name, targets: [question.about.id], running: false,
    checkout: question.rootPath ? { rootPath: question.rootPath } : undefined }, moveKey, now)
  return { ...next, [id]: { ...next[id], phrase: `asking about ${question.about.name}`, thought: undefined } }
}

/**
 * Which agents wait for the person right now. Each has a cursor for as long as
 * it waits, where it was working or in the open; one that was answered goes
 * back to work, or leaves if its turn is already over.
 */
export function applyWaitingToCursors(cursors: AgentCursors, waiting: readonly { threadId: string; client: string; rootPath?: string }[], working: ReadonlySet<string>, moveKey: number, now: number): AgentCursors {
  let next = cursors
  const ids = new Set(waiting.map(item => `thread:${item.threadId}`))
  for (const cursor of Object.values(cursors)) {
    if (!cursor.asking || ids.has(cursor.id)) continue
    next = { ...next, [cursor.id]: { ...cursor, asking: undefined, at: now, ...(working.has(cursor.id) ? {} : { verb: 'done', subject: '', running: false }) } }
  }
  for (const { threadId, client, rootPath } of waiting) {
    const id = `thread:${threadId}`
    const cursor = next[id]
    if (cursor?.asking) continue
    if (!cursor || cursor.verb === 'done') next = place(next, id, client, { verb: 'thinking', subject: '', targets: [], running: false,
      checkout: rootPath ? { rootPath } : undefined }, moveKey, now)
    next = { ...next, [id]: { ...next[id], asking: true, at: now } }
  }
  return next
}

/**
 * Moves time forward: quiet agents are thinking, finished ones leave, and an
 * agent that went silent without saying it was done is let go. One whose turn
 * is still running (`working`, by cursor id) is never let go: a long think or
 * a long command is quiet, not over. One whose turn is known not to run
 * (`over`) says done and leaves, even if nothing ever told the cursor so.
 */
export function settleCursors(cursors: AgentCursors, now: number, working: ReadonlySet<string> = NONE, over: ReadonlySet<string> = NONE): AgentCursors {
  let changed = false
  const next: AgentCursors = {}
  for (const [id, original] of Object.entries(cursors)) {
    const quiet = now - original.at
    if (original.verb !== 'done' && !original.asking && over.has(id) && quiet >= CURSOR_OVER_MS) {
      next[id] = { ...original, verb: 'done', subject: '', running: false, at: now }
      changed = true
      continue
    }
    const stale = original.running && quiet >= CURSOR_RUNNING_STALE_MS
    const cursor = stale ? { ...original, running: false } : original
    if (stale) changed = true
    const held = !!cursor.asking || working.has(id)
    if (cursor.verb === 'done' ? quiet >= CURSOR_DONE_LINGER_MS : !cursor.running && !held && quiet >= CURSOR_IDLE_FORGET_MS) {
      changed = true
      continue
    }
    if (!cursor.running && cursor.verb !== 'thinking' && cursor.verb !== 'done' && quiet >= CURSOR_THINKING_AFTER_MS) {
      next[id] = { ...cursor, verb: 'thinking', subject: '' }
      changed = true
      continue
    }
    next[id] = cursor
  }
  return changed ? next : cursors
}

/** The soonest a cursor's state changes on its own, for the store's timer. */
export function nextCursorChangeIn(cursors: AgentCursors, now: number, working: ReadonlySet<string> = NONE, over: ReadonlySet<string> = NONE): number | null {
  let soonest: number | null = null
  for (const cursor of Object.values(cursors)) {
    // Held where it is for as long as it works or asks; looked at again later, in case neither is said to end.
    const held = cursor.verb === 'thinking' && (cursor.asking || working.has(cursor.id))
    const due = held ? now + CURSOR_IDLE_FORGET_MS
      : cursor.running ? cursor.at + CURSOR_RUNNING_STALE_MS
      : cursor.verb === 'done' ? cursor.at + CURSOR_DONE_LINGER_MS
      : cursor.verb === 'thinking' ? cursor.at + CURSOR_IDLE_FORGET_MS
        : cursor.at + CURSOR_THINKING_AFTER_MS
    const ends = cursor.verb !== 'done' && !cursor.asking && over.has(cursor.id) ? cursor.at + CURSOR_OVER_MS : Infinity
    const wait = Math.max(0, Math.min(due, ends) - now)
    if (soonest === null || wait < soonest) soonest = wait
  }
  return soonest
}

/**
 * Files a cursor was waiting on have appeared on the map: it moves onto them,
 * so the file appears where the agent is.
 */
export function resolvePendingCursors(
  cursors: AgentCursors,
  resolve: (path: string, rootPath?: string) => string | undefined,
  moveKey: number,
): AgentCursors {
  let next = cursors
  for (const cursor of Object.values(cursors)) {
    if (!cursor.pending || cursor.verb === 'done') continue
    const ids = [...new Set(cursor.pending.paths.flatMap(path => resolve(path, cursor.pending!.rootPath) ?? []))]
    if (!ids.length) continue
    const still = cursor.pending.paths.filter(path => !resolve(path, cursor.pending!.rootPath))
    next = { ...next, [cursor.id]: { ...cursor, targets: ids, moveKey,
      pending: still.length ? { ...cursor.pending, paths: still } : undefined } }
  }
  return next
}

/** The tag's words, one phrase: "reading routes.js", "updating the map", "thinking". */
export function cursorActivity(cursor: Pick<AgentCursor, 'verb' | 'subject' | 'phrase' | 'asking'>): string {
  if (cursor.asking) return 'needs you'
  if (cursor.phrase) return cursor.phrase[0].toLowerCase() + cursor.phrase.slice(1)
  return cursor.subject ? `${cursor.verb} ${cursor.subject}` : cursor.verb
}
