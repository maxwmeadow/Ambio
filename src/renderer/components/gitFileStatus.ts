import type { CheckoutChange } from '../canvas/arcdApi.ts'

/** How a file stands against its last commit, as the editor explorer marks it. */
export type GitFileStatus = 'conflicted' | 'modified' | 'renamed' | 'added' | 'untracked' | 'ignored'

/** One repository's changes, as GET /api/checkouts/changes?ignored=1 reports them. */
export interface RepositoryChanges {
  /** The repository's folder inside the project; absent for the project's own checkout. */
  folder?: string
  files: CheckoutChange[]
  /** Ignored paths; a folder ignored as a whole ends in "/". */
  ignored?: string[]
}

/** The most pressing first: a branch takes the first of these found inside it. */
const RANK: GitFileStatus[] = ['conflicted', 'modified', 'renamed', 'added', 'untracked', 'ignored']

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

/** Each changed or ignored file's status, keyed by its path in the project. */
export function fileStatuses(repositories: RepositoryChanges[], relPaths: Iterable<string>): Map<string, GitFileStatus> {
  const statuses = new Map<string, GitFileStatus>()
  const ignored = new Set<string>()
  for (const repository of repositories) {
    const prefix = repository.folder ? `${repository.folder}/` : ''
    for (const change of repository.files) {
      const status = changeStatus(change)
      if (status) statuses.set(prefix + change.path, status)
    }
    for (const path of repository.ignored ?? []) ignored.add(prefix + path)
  }
  if (!ignored.size) return statuses
  for (const relPath of relPaths) {
    const path = relPath.replace(/\\/g, '/')
    if (statuses.has(path)) continue
    let hit = ignored.has(path)
    for (let slash = path.indexOf('/'); !hit && slash >= 0; slash = path.indexOf('/', slash + 1)) {
      hit = ignored.has(path.slice(0, slash + 1))
    }
    if (hit) statuses.set(path, 'ignored')
  }
  return statuses
}

/**
 * What each branch of an explorer tree shows for the files inside it: the most
 * pressing change at any depth, or ignored when every file inside is ignored.
 * `leaf` answers a file's status, null for an unchanged file, and undefined for
 * a row that is not a file.
 */
export function branchStatuses<T extends { id: string }>(
  tree: Map<string | null, T[]>,
  leaf: (entry: T) => GitFileStatus | null | undefined,
): Map<string, GitFileStatus> {
  const statuses = new Map<string, GitFileStatus>()
  const visiting = new Set<string | null>()
  const visit = (parent: string | null) => {
    const total = { rank: RANK.length, files: 0, ignored: 0 }
    if (visiting.has(parent)) return total
    visiting.add(parent)
    for (const entry of tree.get(parent) ?? []) {
      if (tree.has(entry.id)) {
        const inside = visit(entry.id)
        total.rank = Math.min(total.rank, inside.rank)
        total.files += inside.files
        total.ignored += inside.ignored
        continue
      }
      const status = leaf(entry)
      if (status === undefined) continue
      total.files++
      if (status === 'ignored') total.ignored++
      else if (status) total.rank = Math.min(total.rank, RANK.indexOf(status))
    }
    visiting.delete(parent)
    if (parent !== null) {
      if (total.rank < RANK.length) statuses.set(parent, RANK[total.rank])
      else if (total.files > 0 && total.ignored === total.files) statuses.set(parent, 'ignored')
    }
    return total
  }
  visit(null)
  return statuses
}
