export interface CheckoutChange {
  /** Relative to the checkout's folder, as the map's files are. */
  path: string
  /** A rename's original path. */
  from?: string
  /** The index against HEAD: M, A, D, R, C; absent when nothing is staged. */
  staged?: string
  /** The working tree against the index; U for untracked or conflicted. */
  unstaged?: string
  untracked?: boolean
  conflicted?: boolean
}

/** How a file stands against its last commit, as the editor explorer marks it. */
export type GitFileStatus = 'conflicted' | 'modified' | 'renamed' | 'added' | 'untracked' | 'ignored'

export const GIT_STATUS_NAMES: Record<GitFileStatus, string> = {
  conflicted: 'Conflicted', modified: 'Modified', renamed: 'Renamed', added: 'Added', untracked: 'Untracked', ignored: 'Ignored',
}

/** The letter a file row carries, as the Git changes list writes them. */
export const GIT_STATUS_LETTERS: Record<GitFileStatus, string> = {
  conflicted: '!', modified: 'M', renamed: 'R', added: 'A', untracked: 'U', ignored: '',
}

/** A changed file that still exists; a deleted one has no row to mark. */
export function changeStatus(change: CheckoutChange): GitFileStatus | null {
  if (change.conflicted) return 'conflicted'
  if (change.untracked) return 'untracked'
  if (change.unstaged === 'D' || (change.staged === 'D' && !change.unstaged)) return null
  if (change.staged === 'A' || change.staged === 'C') return 'added'
  if (change.staged === 'R') return 'renamed'
  return 'modified'
}
