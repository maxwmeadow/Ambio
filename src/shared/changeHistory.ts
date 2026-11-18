/**
 * Change history: what changed in a checkout, turn by turn, in the code and on
 * the map. It is a record to look back on, never a queue to work through
 * (DECISIONS 2026-11-17): nothing in it is acknowledged, counted or deferred.
 *
 * Turns are the agent turns Ambio ran (Ambio chat and every CLI it starts):
 * Ambio snapshots the checkout when each starts and ends, so edits made by a
 * script or the shell count as much as an edit tool's. Work Ambio did not run
 * appears as the commits that recorded it, and as what is not committed yet.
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

export type HistoryEntry = HistoryTurn | HistoryCommit | HistoryWorking

export interface HistoryList {
  /** The checkout is a Git repository; without one there are no code changes. */
  git: boolean
  /** The checkout the history describes: the one the Floor shows. */
  rootPath: string
  entries: HistoryEntry[]
}

export type HistorySource = { kind: 'turn'; id: string } | { kind: 'commit'; id: string } | { kind: 'working' }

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
  /** Time inside the window that belongs to another entry (a turn). */
  exclude?: Array<[number, number]>
}

/** The span of time whose map changes belong to an entry. */
export function entryWindow(entry: HistoryEntry, now = Date.now()): { since: number; until: number } {
  if (entry.kind === 'turn') return { since: entry.mapSince ?? entry.startedAt, until: entry.mapUntil ?? entry.endedAt ?? now }
  if (entry.kind === 'commit') return { since: entry.parentAt ?? entry.at - 24 * 60 * 60 * 1000, until: entry.at }
  return { since: entry.since, until: now }
}

/** The windows to ask archd about: turns own their time, so the rest leave it out. */
export function historyWindows(entries: HistoryEntry[], now = Date.now()): HistoryWindow[] {
  const turns = entries.filter((entry): entry is HistoryTurn => entry.kind === 'turn').map(entry => {
    const window = entryWindow(entry, now)
    return [window.since, window.until] as [number, number]
  })
  return entries.map(entry => {
    const window = entryWindow(entry, now)
    if (entry.kind === 'turn') return { id: entry.id, ...window }
    const exclude = turns.filter(([since, until]) => until > window.since && since < window.until)
    return { id: entry.id, ...window, ...(exclude.length ? { exclude } : {}) }
  })
}

/** "+12 −3" for a set of files; empty when no lines changed. */
export function lineCounts(files: ChangedFile[]): { additions: number; deletions: number } {
  return files.reduce((total, file) => ({ additions: total.additions + file.additions, deletions: total.deletions + file.deletions }), { additions: 0, deletions: 0 })
}
