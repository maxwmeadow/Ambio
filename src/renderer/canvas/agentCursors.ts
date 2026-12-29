import type { AgentFileStep, AgentTurnEnd } from '../../shared/agentFileActivity.ts'
import type { AgentAction } from '../../shared/types.ts'
import type { AgentStop, AgentWork, PlacedWork } from './agentStops.ts'

/**
 * Agent pointers: where each agent is working on the map, right now.
 *
 * One per conversation, from the moment its turn starts until it ends, like a
 * collaborator's pointer in a shared document (DECISIONS 2026-12-28). It is
 * always at one place: the file it works on, or the system that holds all of
 * them. Work that is not a place (tests, Git, thinking) leaves it where it
 * was and only changes its words. What changed on the map is animated by the
 * map itself; a pointer says who, where and what.
 *
 * This module is the model, kept free of the canvas: agentStops.ts turns work
 * into stops, the store plays them (graphStore.ts), and AgentCursorLayer draws.
 */

export type AgentCursorVerb =
  | 'reading' | 'searching' | 'editing' | 'adding' | 'updating' | 'working'
  | 'thinking' | 'done' | 'stopped'

/** Lines a turn has changed in one file. */
export type CountedFile = NonNullable<AgentFileStep['counts']>[number]

export interface AgentCursor {
  id: string
  /** The agent host ("claude-code", "codex", "ambio-chat"). */
  agent: string
  name: string
  color: string
  /** 2 for the second pointer of the same agent, so two Claude chats read apart. */
  ordinal: number
  verb: AgentCursorVerb
  /** What it is doing: "Editing", then "queue.ts" or "3 files in 2 systems". */
  lead: string
  rest: string
  /** `rest` only names the place it is at. */
  sole?: boolean
  /** The files it is on, by name. */
  files: string[]
  /** The node it is at, alone; empty until it has been somewhere. */
  targets: string[]
  /** Steps not finished yet, with what each does. */
  running: Array<{ itemId: string; since: number } & PlacedWork>
  /** The steps its words are about. */
  saying: string[]
  /** What it said last, oldest first. */
  steps: string[]
  /** Lines changed in the files it is on, once they are on disk. */
  counts: CountedFile[]
  /** Files its turn has changed: as its steps named them, and as Git found them. */
  changed: string[]
  counted?: string[]
  /** It is stopped until the person answers. */
  asking?: true
  /** The chat step behind it, opened when its name is clicked. */
  step?: AgentFileStep
  /** Files it is making that the map does not have yet: it moves onto them once they appear. */
  pending?: { paths: string[]; rootPath?: string }
  /** Bumps whenever it goes somewhere new. */
  moveKey: number
  /** When it began what it is doing now. */
  since: number
  /** When it last finished or said something, which is when its thinking began. Unknown until it is heard from. */
  heard?: number
  /** The last sign of life. */
  at: number
  /**
   * The checkout the agent works in, when it said: a pointer is drawn on its
   * own branch's map only (cursorOnFloor). Its place is found by path within
   * that checkout, so it holds when the Floor moves there.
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

/** How long a pointer stays at a stop, at least, so it can be read. */
export const CURSOR_HOLD = 900
/** Between tool calls for this long, an agent is thinking. */
export const CURSOR_THINKING_AFTER_MS = 1500
/** A turn that has not done anything yet is starting for this long, then thinking. */
const CURSOR_STARTING_MS = 20000
/** A finished turn's pointer says so this long before it leaves. */
export const CURSOR_DONE_LINGER_MS = 3000
/** An agent Ambio cannot see end its turn leaves after this much quiet. */
export const CURSOR_IDLE_FORGET_MS = 45000
/** And one whose last step never reported finishing, after this. */
export const CURSOR_RUNNING_STALE_MS = 600000
/** A pointer whose turn is known to be over says so after this little quiet, whatever kept it. */
export const CURSOR_OVER_MS = 4000
/** How many of its last steps its details show. */
const STEPS_KEPT = 4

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

const UNKNOWN_AGENT = 'agent'

/** Who an agent host is on the map: a short name and its own colour. */
export function agentIdentity(raw: string | undefined): { id: string; name: string; color: string } {
  const value = (raw ?? '').trim()
  const known = AGENTS.find(agent => agent.match.test(value))
  if (known) return { id: known.id, name: known.name, color: known.color }
  const id = value || UNKNOWN_AGENT
  const words = id.replace(/[-_](cli|mcp|agent)$/i, '').split(/[-_\s]+/).filter(Boolean)
  const name = words.map(word => word[0].toUpperCase() + word.slice(1)).join(' ') || 'Agent'
  let hash = 0
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return { id, name, color: OTHER_COLORS[Math.abs(hash) % OTHER_COLORS.length] }
}

/** What a pointer is called beside its conversation, for example "Claude 2". */
export function cursorName(cursor: Pick<AgentCursor, 'name' | 'ordinal'>): string {
  return cursor.ordinal > 1 ? `${cursor.name} ${cursor.ordinal}` : cursor.name
}

/** Its turn is over; it is only saying so. */
export const cursorOver = (cursor: Pick<AgentCursor, 'verb'>) => cursor.verb === 'done' || cursor.verb === 'stopped'

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

function nextOrdinal(cursors: AgentCursors, agent: string): number {
  const taken = new Set(Object.values(cursors).filter(cursor => cursor.agent === agent).map(cursor => cursor.ordinal))
  let ordinal = 1
  while (taken.has(ordinal)) ordinal++
  return ordinal
}

/** A conversation's turn has started: its pointer stands where it last worked, or beside its row. */
export function beginCursor(cursors: AgentCursors, id: string, turn: { agent?: string; checkout?: CursorCheckout; place?: string }, now: number): AgentCursors {
  const prev = cursors[id]
  const identity = agentIdentity(turn.agent ?? prev?.agent)
  const checkout = turn.checkout?.rootId || turn.checkout?.rootPath ? turn.checkout : prev?.checkout
  if (prev && !cursorOver(prev)) {
    // A turn can be listed before it is known whose it is, or where it works: that arrives a moment later.
    const named = prev.agent === UNKNOWN_AGENT && identity.id !== UNKNOWN_AGENT
    if (!named && (prev.checkout || !checkout)) return cursors
    return { ...cursors, [id]: { ...prev, checkout: prev.checkout ?? checkout,
      ...(named ? { agent: identity.id, name: identity.name, color: identity.color, ordinal: nextOrdinal(cursors, identity.id) } : {}) } }
  }
  return { ...cursors, [id]: {
    id, agent: identity.id, name: identity.name, color: identity.color, ordinal: prev?.ordinal ?? nextOrdinal(cursors, identity.id),
    verb: 'thinking', lead: 'Starting', rest: '', files: [], targets: prev?.targets ?? (turn.place ? [turn.place] : []),
    running: [], saying: [], steps: [], counts: [], changed: [], moveKey: (prev?.moveKey ?? 0) + 1, since: now, at: now,
    checkout,
  } }
}

/** A step has started: it is running until it says otherwise, however long that takes. */
export function stepStarted(cursors: AgentCursors, id: string, itemId: string, placed: PlacedWork, now: number, heard = now): AgentCursors {
  const cursor = cursors[id]
  if (!cursor || cursorOver(cursor)) return cursors
  return { ...cursors, [id]: { ...cursor, at: now, heard, running: [...cursor.running.filter(step => step.itemId !== itemId), { itemId, since: now, ...placed }] } }
}

export function stepFinished(cursors: AgentCursors, id: string, itemId: string, now: number, heard = now): AgentCursors {
  const cursor = cursors[id]
  if (!cursor?.running.some(step => step.itemId === itemId)) return cursors
  return { ...cursors, [id]: { ...cursor, at: now, heard, running: cursor.running.filter(step => step.itemId !== itemId) } }
}

/** What it is doing, in one phrase: "Editing routes.js", "Running tests", "Thinking". */
export function cursorWords(cursor: Pick<AgentCursor, 'lead' | 'rest' | 'asking' | 'verb'>): string {
  if (cursor.asking) return 'Needs you'
  return cursor.rest ? `${cursor.lead}${cursorOver(cursor) && cursor.verb === 'done' ? ',' : ''} ${cursor.rest}` : cursor.lead
}

/** The same phrase inside a sentence. */
export function cursorActivity(cursor: Pick<AgentCursor, 'lead' | 'rest' | 'asking' | 'verb'>): string {
  const words = cursorWords(cursor)
  return words[0].toLowerCase() + words.slice(1)
}

/** "+24 \u22126" */
export function countWords(counts: readonly CountedFile[]): string {
  if (!counts.length) return ''
  const sum = (key: 'added' | 'removed') => counts.reduce((total, file) => total + file[key], 0)
  return `+${sum('added')} \u2212${sum('removed')}`
}

/** A pointer goes to a stop, or stays where it is when the work is not a place. */
export function arriveAt(cursors: AgentCursors, id: string, stop: AgentStop, by: { items?: string[]; step?: AgentFileStep; counts?: CountedFile[] }, now: number): AgentCursors {
  const cursor = cursors[id]
  if (!cursor || cursorOver(cursor)) return cursors
  const targets = stop.place ? [stop.place] : cursor.targets
  const moved = targets[0] !== cursor.targets[0]
  const next: AgentCursor = {
    ...cursor, verb: stop.verb, lead: stop.lead, rest: stop.rest, sole: stop.sole, files: stop.files, targets,
    saying: by.items ?? [], step: by.step ?? cursor.step, pending: stop.pending, counts: by.counts ?? [],
    changed: [...new Set([...cursor.changed, ...stop.changes])], moveKey: cursor.moveKey + (moved ? 1 : 0), at: now,
  }
  const words = cursorWords({ ...next, asking: undefined })
  // The same thing again is the same stop: its time goes on.
  if (!moved && !cursor.asking && words === cursorWords(cursor)) next.since = cursor.since
  else next.since = now
  if (cursor.steps.at(-1) !== words) next.steps = [...cursor.steps, words].slice(-STEPS_KEPT)
  return { ...cursors, [id]: next }
}

/** Git has said what a finished step's files amount to. */
export function countChanges(cursors: AgentCursors, id: string, itemId: string, counts: readonly CountedFile[]): AgentCursors {
  const cursor = cursors[id]
  if (!cursor) return cursors
  const counted = [...new Set([...cursor.counted ?? [], ...counts.map(file => file.path)])]
  const next: AgentCursor = { ...cursor, counted }
  if (cursor.saying.includes(itemId) && (cursor.verb === 'editing' || cursor.verb === 'adding')) {
    next.counts = [...new Map([...cursor.counts, ...counts].map(file => [file.path, file])).values()]
  }
  if (cursor.verb === 'done') next.rest = changedWords(next)
  return { ...cursors, [id]: next }
}

const changedWords = (cursor: Pick<AgentCursor, 'changed' | 'counted'>) => {
  // What Git found is the truth; what the steps named stands in where there is no Git.
  const files = cursor.counted ?? cursor.changed
  return files.length ? `${plural(files.length, 'file')} changed` : ''
}

const ENDS: Record<Exclude<AgentTurnEnd, 'completed'>, string> = { stopped: '', failed: 'by an error', limit: 'by a usage limit' }

/** Its turn is over: it says so where it is, then leaves. */
export function endCursor(cursors: AgentCursors, id: string, outcome: AgentTurnEnd, now: number): AgentCursors {
  const cursor = cursors[id]
  if (!cursor || cursorOver(cursor)) return cursors
  return { ...cursors, [id]: { ...cursor, ...(outcome === 'completed' ? { verb: 'done' as const, lead: 'Done', rest: changedWords(cursor) } : { verb: 'stopped' as const, lead: 'Stopped', rest: ENDS[outcome] }),
    sole: undefined, files: [], counts: [], running: [], saying: [], pending: undefined, asking: undefined, since: now, at: now } }
}

/** It is thinking, or (`said`) has just said or finished something and thinks from there. */
export function thinkingCursor(cursors: AgentCursors, id: string, now: number, by: { at?: number; said?: boolean } = {}): AgentCursors {
  const cursor = cursors[id]
  if (!cursor || cursorOver(cursor)) return cursors
  // Thinking between steps waits out the stop it is at (settleCursors); only a turn that had nothing to say says so at once.
  const heard = by.said || cursor.heard === undefined ? by.at ?? now : cursor.heard
  if (cursor.verb !== 'thinking') return { ...cursors, [id]: { ...cursor, heard } }
  return { ...cursors, [id]: { ...cursor, lead: 'Thinking', heard, since: heard, at: now } }
}

/** What a map call does, as work. Nothing for one that is only bookkeeping. */
export function actionWork(action: Pick<AgentAction, 'kind' | 'targets' | 'status'>): AgentWork | undefined {
  if (action.status === 'error' || !['read', 'write', 'plan', 'trace', 'debug'].includes(action.kind)) return undefined
  // A look at everything is not a place.
  const nodes = [...new Set(action.targets ?? [])]
  return { files: [], does: [action.kind === 'write' ? 'map-write' : 'map'], ...(nodes.length && nodes.length <= 12 ? { nodes } : {}) }
}

/**
 * Whose pointer a map call moves: the conversation it names; else the one of
 * its agent that is calling Ambio right now, or was active last; else one of
 * its own, for an agent working outside Ambio. Ambio's own chat only ever
 * works inside it.
 */
export function actionCursorId(cursors: AgentCursors, action: Pick<AgentAction, 'agent' | 'threadId' | 'sessionId'>): string | undefined {
  if (action.threadId) return `thread:${action.threadId.replace(/^chat:/, '')}`
  const { id: agent } = agentIdentity(action.agent)
  const calling = (cursor: AgentCursor) => cursor.running.some(step => step.work.does.some(does => does === 'map' || does === 'map-write')) ? 1 : 0
  const own = Object.values(cursors).filter(cursor => cursor.id.startsWith('thread:') && cursor.agent === agent)
    .sort((a, b) => calling(b) - calling(a) || b.at - a.at)
  const live = own.find(cursor => !cursorOver(cursor)) ?? own[0]
  return live?.id ?? (agent === 'ambio-chat' ? undefined : `mcp:${action.sessionId || agent}`)
}

/**
 * Which agents wait for the person right now. Each has a pointer for as long
 * as it waits, where it was working; one that was answered goes back to work,
 * or says it is done if its turn is already over.
 */
export function applyWaitingToCursors(cursors: AgentCursors, waiting: readonly { threadId: string; client: string; rootPath?: string }[], working: ReadonlySet<string>, now: number): AgentCursors {
  let next = cursors
  const ids = new Set(waiting.map(item => `thread:${item.threadId}`))
  for (const cursor of Object.values(cursors)) {
    if (!cursor.asking || ids.has(cursor.id)) continue
    const answered: AgentCursor = { ...cursor, asking: undefined, verb: 'thinking', lead: 'Thinking', rest: '', files: [], since: now, heard: now, at: now }
    next = { ...next, [cursor.id]: answered }
    if (!working.has(cursor.id)) next = endCursor(next, cursor.id, 'completed', now)
  }
  for (const { threadId, client, rootPath } of waiting) {
    const id = `thread:${threadId}`
    if (next[id]?.asking) continue
    next = beginCursor(next, id, { agent: client, checkout: rootPath ? { rootPath } : undefined }, now)
    next = { ...next, [id]: { ...next[id], asking: true, since: now, at: now } }
  }
  return next
}

/**
 * Moves time forward: quiet agents are thinking, finished ones leave, and an
 * agent that went silent without saying it was done is let go. One whose turn
 * is still running (`working`, by pointer id) is never let go: a long think or
 * a long command is quiet, not over. One whose turn is known not to run
 * (`over`) says done and leaves, even if nothing ever told the pointer so.
 * With what it last did finished and something older still running, that is
 * what it is doing again (`stopFor` puts it in words).
 */
export function settleCursors(cursors: AgentCursors, now: number, working: ReadonlySet<string> = NONE, over: ReadonlySet<string> = NONE, stopFor?: (running: AgentCursor['running']) => AgentStop | undefined): AgentCursors {
  let next = cursors
  for (const [id, cursor] of Object.entries(cursors)) {
    const due = nextChange(cursor, working, over)
    if (!due || due.at > now) continue
    if (due.what === 'leave') {
      const { [id]: _gone, ...rest } = next
      next = rest
    } else if (due.what === 'end') next = endCursor(next, id, 'completed', now)
    else if (due.what === 'resume') {
      const items = cursor.running.map(step => step.itemId), stop = stopFor?.(cursor.running)
      next = stop ? arriveAt(next, id, stop, { items }, now) : { ...next, [id]: { ...cursor, saying: items } }
    }
    else next = { ...next, [id]: { ...cursor, verb: 'thinking', lead: 'Thinking', rest: '', sole: undefined, files: [], counts: [], saying: [], since: cursor.heard ?? cursor.at } }
  }
  return next
}

/** What a pointer does by itself next, and when. */
function nextChange(cursor: AgentCursor, working: ReadonlySet<string>, over: ReadonlySet<string>): { what: 'leave' | 'end' | 'think' | 'resume'; at: number } | undefined {
  if (cursorOver(cursor)) return { what: 'leave', at: cursor.at + CURSOR_DONE_LINGER_MS }
  if (cursor.asking) return undefined
  if (over.has(cursor.id)) return { what: 'end', at: cursor.at + CURSOR_OVER_MS }
  if (!cursor.running.length && cursor.lead === 'Starting') return { what: 'think', at: cursor.at + CURSOR_STARTING_MS }
  if (!cursor.running.length && cursor.verb !== 'thinking') return { what: 'think', at: cursor.at + CURSOR_THINKING_AFTER_MS }
  if (cursor.running.length && cursor.saying.length && !cursor.running.some(step => cursor.saying.includes(step.itemId))) return { what: 'resume', at: cursor.at + CURSOR_THINKING_AFTER_MS }
  if (working.has(cursor.id)) return undefined
  return { what: 'leave', at: cursor.at + (cursor.running.length ? CURSOR_RUNNING_STALE_MS : CURSOR_IDLE_FORGET_MS) }
}

/** How long until a pointer next changes by itself, for the store's timer. */
export function nextCursorChangeIn(cursors: AgentCursors, now: number, working: ReadonlySet<string> = NONE, over: ReadonlySet<string> = NONE): number | null {
  const due = Object.values(cursors).flatMap(cursor => nextChange(cursor, working, over)?.at ?? [])
  return due.length ? Math.max(0, Math.min(...due) - now) : null
}

/** Files a pointer was making have appeared on the map: it moves onto them. */
export function resolvePendingCursors(cursors: AgentCursors, stopAt: (pending: NonNullable<AgentCursor['pending']>) => AgentStop | undefined, now: number): AgentCursors {
  let next = cursors
  for (const cursor of Object.values(cursors)) {
    if (!cursor.pending || cursorOver(cursor) || cursor.asking) continue
    const stop = stopAt(cursor.pending)
    if (!stop?.place || stop.pending || stop.place === cursor.targets[0]) continue
    next = arriveAt(next, cursor.id, stop, { items: cursor.saying, counts: cursor.counts }, now)
  }
  return next
}
