/**
 * Change history: what changed in a checkout, turn by turn, in the code and on
 * the map. It is a record to look back on, never a queue to work through
 * (DECISIONS 2026-11-17): nothing in it is acknowledged, counted or deferred.
 *
 * Turns are the agent turns Ambio ran (Ambio chat and every CLI it starts):
 * Ambio snapshots the checkout when each starts and ends, so edits made by a
 * script or the shell count as much as an edit tool's. The history lists them
 * by conversation, each with its net change from before its first turn to
 * after its last, so what a later turn undid or rewrote never shows. Work Ambio
 * did not run appears as the commits that recorded it, and as what is not
 * committed yet.
 */

/** Window event: something changed that Review Changes, when open, should show. */
export const HISTORY_REFRESH = 'ambio:history-refresh'

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed'

export interface ChangedFile {
  /** Relative to the checkout, with forward slashes. */
  path: string
  /** The path before a rename. */
  previousPath?: string
  status: ChangeStatus
  additions: number
  deletions: number
  binary?: boolean
}

export type TurnOutcome = 'running' | 'completed' | 'stopped' | 'failed' | 'interrupted'

export interface HistoryTurn {
  kind: 'turn'
  id: string
  workspaceId: string
  /** The checkout the agent worked in. */
  rootPath: string
  conversationId: string
  /** What was asked, as the person wrote it. */
  title: string
  /** The agent, as a person names it: "Claude Code", "Ambio chat". */
  agent: string
  model?: string
  startedAt: number
  endedAt?: number
  outcome: TurnOutcome
  /** When archd saved the map at the start and end, for the turn's map changes. */
  mapSince?: number
  mapUntil?: number
  /** The checkout before and after, as commits Ambio keeps; absent without Git. */
  before?: string
  after?: string
  files: ChangedFile[]
  /** The agent had a worktree of its own, so every change in it is the agent's. */
  ownCheckout?: boolean
}

/**
 * One conversation's turns as one entry: the code and the map as they were
 * before its first turn against how its latest turn left them. What happened
 * between turns is not shown, only where the conversation ended up.
 */
export interface HistoryConversation {
  kind: 'conversation'
  /** The conversation's id. */
  id: string
  workspaceId: string
  rootPath: string
  /** The first request, as the person wrote it. */
  title: string
  /** The agent of the latest turn, as a person names it. */
  agent: string
  model?: string
  /** When the first turn started. */
  startedAt: number
  /** When the latest turn started: where the conversation sits in the history. */
  lastAt: number
  /** When the latest turn ended; absent while it runs. */
  endedAt?: number
  /** How the latest turn went. */
  outcome: TurnOutcome
  turns: number
  /** When archd saved the map before the first turn and after the latest. */
  mapSince?: number
  mapUntil?: number
  /** The checkout before the first turn and after the latest; without after, the checkout now. */
  before?: string
  after?: string
  /** The net change across every turn. */
  files: ChangedFile[]
  ownCheckout?: boolean
}

export interface HistoryCommit {
  kind: 'commit'
  /** The commit hash. */
  id: string
  subject: string
  author: string
  at: number
  /** When its first parent was committed: where its map changes begin. */
  parentAt?: number
}

export interface HistoryWorking {
  kind: 'working'
  id: 'working'
  /** When the commit it is compared with was made, or when the last agent turn ended. */
  since: number
  /** Compared with the checkout as the last agent turn left it, not with the last commit. */
  afterTurn?: boolean
  files: ChangedFile[]
}

export type HistoryEntry = HistoryConversation | HistoryCommit | HistoryWorking

export interface HistoryList {
  /** The checkout is a Git repository; without one there are no code changes. */
  git: boolean
  /** The checkout the history describes: the one the Floor shows. */
  rootPath: string
  entries: HistoryEntry[]
}

export type HistorySource = { kind: 'conversation'; id: string } | { kind: 'turn'; id: string } | { kind: 'commit'; id: string } | { kind: 'working' }

export interface HistoryFileVersions {
  path: string
  /** null when the file did not exist on that side. */
  before: string | null
  after: string | null
  binary?: boolean
  tooLarge?: boolean
}

/** One window of map changes the renderer asks archd about. */
export interface HistoryWindow {
  id: string
  since: number
  until: number
  /** Time inside the window that belongs to another entry (a conversation). */
  exclude?: Array<[number, number]>
}

/**
 * The span of time whose map changes belong to an entry. A commit has none:
 * the map lives with Ambio on this computer, not in Git, so the map changes
 * Ambio saw are a conversation's or the uncommitted work's, never a commit's.
 */
export function entryWindow(entry: HistoryConversation | HistoryWorking, now = Date.now()): { since: number; until: number } {
  if (entry.kind === 'conversation') return { since: entry.mapSince ?? entry.startedAt, until: entry.outcome === 'running' ? now : entry.mapUntil ?? entry.endedAt ?? now }
  return { since: entry.since, until: now }
}

/** The windows to ask archd about: conversations own their time, so uncommitted work leaves it out. */
export function historyWindows(entries: HistoryEntry[], now = Date.now()): HistoryWindow[] {
  const owned = entries.filter((entry): entry is HistoryConversation => entry.kind === 'conversation').map(entry => {
    const window = entryWindow(entry, now)
    return [window.since, window.until] as [number, number]
  })
  return entries.filter((entry): entry is HistoryConversation | HistoryWorking => entry.kind !== 'commit').map(entry => {
    const window = entryWindow(entry, now)
    if (entry.kind === 'conversation') return { id: entry.id, ...window }
    const exclude = owned.filter(([since, until]) => until > window.since && since < window.until)
    return { id: entry.id, ...window, ...(exclude.length ? { exclude } : {}) }
  })
}

/** "+12 −3" for a set of files; empty when no lines changed. */
export function lineCounts(files: ChangedFile[]): { additions: number; deletions: number } {
  return files.reduce((total, file) => ({ additions: total.additions + file.additions, deletions: total.deletions + file.deletions }), { additions: 0, deletions: 0 })
}
