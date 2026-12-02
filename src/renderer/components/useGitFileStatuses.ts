import { useEffect, useMemo, useState } from 'react'
import { apiListChanges } from '../canvas/arcdApi'
import { CHECKOUTS_CHANGED, useCheckoutStore } from '../store/checkoutStore'
import { useGraphStore } from '../store/graphStore'
import { fileStatuses, type GitFileStatus, type RepositoryChanges } from './gitFileStatus'

const NONE = new Map<string, GitFileStatus>()
/** Long enough for a burst of saves or an index to settle into one read. */
const SETTLE_MS = 400

/**
 * Each indexed file's Git status in the Floor's checkout, keyed by its path in
 * the project. Read again when files change on disk, when a checkout's branch,
 * commit or change count moves, and when the window regains focus.
 */
export function useGitFileStatuses(workspaceId: string): Map<string, GitFileStatus> {
  const snapshot = useCheckoutStore(state => state.workspaceId === workspaceId ? state.snapshot : null)
  const files = useGraphStore(state => state.files)
  const [changes, setChanges] = useState<RepositoryChanges[]>([])

  // The repositories to ask, and everything about them whose movement means their changes moved.
  const repositories = useMemo(() => {
    if (snapshot?.vcs !== 'git' && snapshot?.vcs !== 'repos') return ''
    const focused = snapshot.vcs === 'git' ? snapshot.checkouts.find(checkout => checkout.isFocused) : undefined
    const own = snapshot.vcs === 'git' ? [['', focused?.branch, focused?.headCommit, focused?.changedFiles]] : []
    const inside = (snapshot.repositories ?? []).filter(repository => !repository.error)
      .map(repository => [repository.folder, repository.branch, repository.headCommit, repository.changedFiles])
    return own.length + inside.length ? JSON.stringify([...own, ...inside]) : ''
  }, [snapshot])

  useEffect(() => {
    if (!repositories) {
      setChanges([])
      return
    }
    const folders = (JSON.parse(repositories) as Array<[string]>).map(([folder]) => folder)
    let request: AbortController | null = null
    const read = () => {
      request?.abort()
      const current = request = new AbortController()
      void Promise.all(folders.map(folder => apiListChanges(workspaceId, current.signal, folder || undefined, true)
        // A malformed answer marks nothing rather than taking the explorer down.
        .then(result => ({ folder: folder || undefined, files: Array.isArray(result?.files) ? result.files : [], ignored: Array.isArray(result?.ignored) ? result.ignored : [] }))
        // One repository that cannot be read leaves the others marked.
        .catch(() => null)))
        .then(results => {
          if (!current.signal.aborted) setChanges(results.filter(result => result !== null))
        })
    }
    const timer = window.setTimeout(read, SETTLE_MS)
    window.addEventListener('focus', read)
    window.addEventListener(CHECKOUTS_CHANGED, read)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', read)
      window.removeEventListener(CHECKOUTS_CHANGED, read)
      request?.abort()
    }
  }, [workspaceId, repositories, files])

  return useMemo(
    () => changes.length ? fileStatuses(changes, files.map(file => file.relPath)) : NONE,
    [changes, files],
  )
}
