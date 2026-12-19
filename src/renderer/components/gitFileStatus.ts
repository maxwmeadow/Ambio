import { changeStatus, type CheckoutChange, type GitFileStatus } from '../../shared/checkoutChange.ts'
export { changeStatus, GIT_STATUS_LETTERS, GIT_STATUS_NAMES, type GitFileStatus } from '../../shared/checkoutChange.ts'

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
