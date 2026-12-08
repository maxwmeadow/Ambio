/**
 * Judging a conversation's work from another device (docs/REMOTE_AND_MOBILE_PLAN.md
 * §5.3): the architecture claim first, then the files and their diffs. The
 * host reads these from the same change history and map history Review
 * Changes uses, and answers with only what a client shows.
 */
import type { LineDiff } from '../lineDiff.ts'

export interface ReviewFile {
  /** Relative to the checkout, with forward slashes. */
  path: string
  previousPath?: string
  status: 'added' | 'modified' | 'deleted' | 'renamed'
  additions: number
  deletions: number
  binary?: boolean
}

/** One statement about the architecture, as archd words it, with the evidence under it. */
export interface ReviewClaim {
  id: string
  title: string
  subtitle: string
  /** A new coupling that closes a dependency loop between systems. */
  createsCycle: boolean
  evidence: Array<{ label: string; detail?: string }>
}

/** An agent's own account of the work, as it wrote it on the map. */
export interface ReviewNote {
  agent?: string
  goal: string
  summary?: string
  notes: string[]
}

export interface ReviewView {
  /** Ambio recorded the code before the first turn (a Git checkout); without it there are no file changes. */
  recorded: boolean
  /** The agent had a worktree of its own. */
  ownCheckout: boolean
  /** A turn is still running: the comparison is with the checkout now. */
  running: boolean
  files: ReviewFile[]
  /** What changed on the map, most important first; churn inside one system is left out. */
  claims: ReviewClaim[]
  notes: ReviewNote[]
  /** The map's half could not be read; the files still were. */
  mapUnavailable?: boolean
}

/** One file's change, as hunks; the host diffs, so a client never holds both versions. */
export interface ReviewFileDiff {
  path: string
  diff?: LineDiff
  binary?: boolean
  /** Too large to show. */
  tooLarge?: boolean
  /** More changed than is sent; the rest is on the computer. */
  truncated?: boolean
}
