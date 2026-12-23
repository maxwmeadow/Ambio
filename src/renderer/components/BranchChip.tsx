import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CHECKOUTS_CHANGED, REVIEW_BRANCH, useCheckoutStore } from '../store/checkoutStore'
import { emitCommand, useCommandHandlers } from '../app/commands'
import { buildBranchChip, buildBranchRows, buildCheckoutRows, buildRepositoryRows, buildSync, checkoutName, focusedCheckout, type OverlayLens, type SyncState } from './checkoutModel'
import { GitIcon } from './GitIcon'
import { SectionLabel, ToolButton } from './SourceControlParts'
import { SourceControlChanges } from './SourceControlChanges'
import { Chevron } from './ui/Chevron'
import { apiDeleteBranch, apiFinishRunWorktree, apiFocusCheckout, apiGetBranchReview, apiInitGit, apiListBranches, apiManageRemote, apiReconnectRepository, apiReviewInterruptedWrite, apiSwitchBranch, apiSyncCheckout, type BranchListing, type CheckoutSyncAction } from '../canvas/arcdApi'
import { useGraphStore } from '../store/graphStore'
import { useShowOnMap } from '../canvas/useShowOnMap'
import type { BranchReview } from '../../shared/types'

const LENSES: Array<{ value: OverlayLens; label: string; title: string }> = [
  { value: 'off', label: 'Off', title: 'Draw no other branch on the Floor' },
  { value: 'agents', label: 'Agents only', title: 'Draw branches an agent is working in' },
  { value: 'all', label: 'All', title: 'Draw every other branch' },
]

/** The symbol for each situation the Floor's branch can be in. */
const STATE_ICON: Record<SyncState, React.ComponentProps<typeof GitIcon>['name'] | null> = {
  behind: 'pull', ahead: 'push', current: 'upToDate', diverged: 'diverged', unpublished: 'publish', local: 'cloudOff', unverified: 'cloudOff', other: null,
}

const REFRESH_MS = 5000
/** Opening the popover checks the remote unless it was checked this recently. */
const FETCH_FRESH_MS = 60_000
const MENU_WIDTH = 380
const VIEWPORT_GUTTER = 8

/** Keeps the checkout snapshot current while a project is open. */
function useCheckoutRefresh(workspaceId: string) {
  const refresh = useCheckoutStore(state => state.refresh)
  useEffect(() => {
    void refresh(workspaceId)
    if (!workspaceId) return
    const now = () => { void refresh(workspaceId) }
    const whenVisible = () => { if (!document.hidden) now() }
    // Deferred, not immediate: resolving during the canvas's first paint lands
    // a render inside React Flow's initial fitView window and moves the camera.
    const idle = window.requestIdleCallback
      ? window.requestIdleCallback(now, { timeout: 1000 })
      : window.setTimeout(now, 250)
    // Other checkouts are not watched file by file, so their changes and
    // collisions are polled while the window is visible.
    const interval = window.setInterval(whenVisible, REFRESH_MS)
    window.addEventListener('focus', now)
    window.addEventListener(CHECKOUTS_CHANGED, now)
    document.addEventListener('visibilitychange', whenVisible)
    return () => {
      if (window.cancelIdleCallback) window.cancelIdleCallback(idle)
      else window.clearTimeout(idle)
      window.clearInterval(interval)
      window.removeEventListener('focus', now)
      window.removeEventListener(CHECKOUTS_CHANGED, now)
      document.removeEventListener('visibilitychange', whenVisible)
    }
  }, [workspaceId, refresh])
}

/**
 * The branch the Floor shows, always in view, and the way to every other
 * checkout of the project. Replaces the floating Agent Lane, which opened
 * itself whenever a second worktree appeared.
 */
export function BranchChip({ workspaceId }: { workspaceId: string }) {
  useCheckoutRefresh(workspaceId)
  const snapshot = useCheckoutStore(state => (state.workspaceId === workspaceId ? state.snapshot : null))
  const chip = useMemo(() => buildBranchChip(snapshot), [snapshot])
  const repositories = useMemo(() => buildRepositoryRows(snapshot), [snapshot])
  const [repository, setRepository] = useState<string>()
  const [confirmBinding, setConfirmBinding] = useState<string>()
  const issue = snapshot?.repositoryIssues?.[0]
  const recovery = snapshot?.recovery
  const selectedRepository = snapshot?.repositories?.find(entry => entry.folder === repository)
  const systems = useGraphStore(state => state.systems)
  const frameIds = useMemo(() => new Set(systems.filter(system => system.kind === 'repository').map(system => system.id)), [systems])
  const showOnMap = useShowOnMap(false)
  // A folder of repositories has no checkout of its own worth a row.
  const rows = useMemo(() => (chip.repositories && !repository ? [] : buildCheckoutRows(snapshot, repository)), [snapshot, chip.repositories, repository])
  const lens = useCheckoutStore(state => state.lens)
  const setLens = useCheckoutStore(state => state.setLens)
  const unplaced = useCheckoutStore(state => state.unplaced)
  const [showing, setShowing] = useState<string | null>(null)
  // The branch name in the header opens the repository's local branches in
  // place, under it; what is typed finds a branch or names a new one.
  const [branches, setBranches] = useState<{ current: string; branches: BranchListing[] } | null>(null)
  const [query, setQuery] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null)
  const [remoteForm, setRemoteForm] = useState<{ mode: 'add' | 'edit'; name: string; url: string } | null>(null)
  const [confirmRemoveRemote, setConfirmRemoveRemote] = useState<string | null>(null)
  // "Review this branch" swaps the popover's list for that branch's claims.
  const [reviewing, setReviewing] = useState<{ rootId?: string; repository?: string; name: string } | null>(null)
  const [review, setReview] = useState<BranchReview | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)
  // Checking the remote when the popover opens, and why that failed.
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState<string | null>(null)
  const focused = useMemo(() => focusedCheckout(snapshot), [snapshot])
  const syncTarget = repository ? selectedRepository : focused
  const sync = useMemo(() => buildSync(checkError && syncTarget ? { ...syncTarget, remoteUnverified: true } : syncTarget), [syncTarget, checkError])
  const upToDate = sync.state === 'current' && !checking && busy !== 'sync:fetch'
  const floorRow = rows.find(row => row.focused)
  const selectedRow = selectedRepository ? {
    rootId: '',
    name: checkoutName(selectedRepository),
    canSwitch: selectedRepository.headState !== 'none' && !selectedRepository.submodule,
    agents: [],
  } : repository ? undefined : floorRow
  const branchList = useMemo(() => buildBranchRows(branches, query), [branches, query])
  const fetchedAt = syncTarget?.fetchedAt
  const listOpen = branches !== null
  // When the remote had last been fetched as the open list was read.
  const listedAfterFetch = useRef<number | undefined>(undefined)
  const others = rows.filter(row => !row.focused)
  // The branch menu proper, as opposed to a review, a folder of repositories
  // or a folder without Git. Its header stays put while the branch list is
  // open under it.
  const mainView = !chip.plain && !reviewing && (!!selectedRepository || (!chip.repositories && !repository))
  const picking = mainView && branches !== null
  const setSelectedNode = useGraphStore(state => state.setSelectedNode)
  const setInspectedNode = useGraphStore(state => state.setInspectedNode)

  useEffect(() => {
    setReview(null)
    setReviewError(null)
    if (!reviewing) return
    const request = new AbortController()
    apiGetBranchReview(workspaceId, reviewing.rootId, undefined, request.signal, reviewing.repository, reviewing.repository ? reviewing.name : undefined)
      .then(setReview)
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.name === 'AbortError')) {
          setReviewError(error instanceof Error ? error.message : 'Ambio could not review that branch.')
        }
      })
    return () => request.abort()
  }, [reviewing, workspaceId])
  const [open, setOpen] = useState(false)
  useEffect(() => { setConfirmBinding(undefined) }, [open, workspaceId, issue?.folder])
  const [notice, setNotice] = useState<string | null>(null)
  // A notice is an error unless an action reports what it did.
  const [noticeDone, setNoticeDone] = useState(false)
  const [position, setPosition] = useState({ left: 0, top: 0 })
  const anchorRef = useRef<HTMLButtonElement>(null)

  const updatePosition = useCallback(() => {
    const bounds = anchorRef.current?.getBoundingClientRect()
    if (!bounds) return
    const left = Math.max(VIEWPORT_GUTTER, Math.min(bounds.left, window.innerWidth - MENU_WIDTH - VIEWPORT_GUTTER))
    setPosition({ left, top: bounds.bottom + 5 })
  }, [])

  // Opening the popover asks the remote what is new, so "3 to pull" is true
  // now rather than as of the last fetch someone happened to run. A fetch
  // changes only remote-tracking refs (docs/GIT_WORKFLOW.md principle 3).
  const checkRemote = useCallback(async (signal: AbortSignal) => {
    const fresh = useCheckoutStore.getState().snapshot
    if (signal.aborted || fresh?.workspaceId !== workspaceId || fresh.repositoryIssues?.length || fresh.recovery) return
    const floor = repository ? fresh.repositories?.find(entry => entry.folder === repository) : focusedCheckout(fresh)
    if (!floor || ('submodule' in floor && floor.submodule) || (floor.headState !== 'commit' && floor.headState !== 'unborn') || !(floor.upstream || floor.publishRemote || floor.remotes?.length)) return
    if (!floor.remoteUnverified && floor.fetchedAt && Date.now() - floor.fetchedAt < FETCH_FRESH_MS) return
    setChecking(true)
    setCheckError(null)
    try {
      await apiSyncCheckout(workspaceId, 'fetch', repository)
    } catch (error) {
      if (!signal.aborted) setCheckError(error instanceof Error ? error.message : 'Ambio could not reach the remote.')
    } finally {
      if (!signal.aborted) await useCheckoutStore.getState().refresh(workspaceId, { fresh: true })
      if (!signal.aborted) setChecking(false)
    }
  }, [workspaceId, repository])

  const toggle = useCallback(() => {
    setNotice(null)
    setOpen(current => !current)
  }, [])

  // Opening refreshes and checks the remote once. This is an effect, not part
  // of the state update: React may run an updater twice (StrictMode does),
  // which started two fetches and the second was refused as already running.
  useEffect(() => {
    if (!open) return
    const request = new AbortController()
    updatePosition()
    setChecking(false)
    void useCheckoutStore.getState().refresh(workspaceId).then(() => checkRemote(request.signal))
    return () => request.abort()
  }, [open, updatePosition, workspaceId, checkRemote])

  useCommandHandlers({ 'view.checkouts': toggle })

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
    window.addEventListener('resize', updatePosition)
    return () => window.removeEventListener('resize', updatePosition)
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || busy !== null || checking) return
      if (confirmRemoveRemote) setConfirmRemoveRemote(null)
      else if (remoteForm) setRemoteForm(null)
      else if (reviewing) setReviewing(null)
      else if (branches) closeBranches()
      else if (repository) setRepository(undefined)
      else setOpen(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [open, busy, checking, confirmRemoveRemote, remoteForm, branches, repository, reviewing])

  useEffect(() => { setOpen(false); setRepository(undefined) }, [workspaceId])
  useEffect(() => {
    const reviewBranch = (event: Event) => {
      const detail = (event as CustomEvent<{ rootId: string; name: string }>).detail
      if (!detail?.rootId) return
      updatePosition()
      setOpen(true)
      setReviewing(detail)
    }
    window.addEventListener(REVIEW_BRANCH, reviewBranch)
    return () => window.removeEventListener(REVIEW_BRANCH, reviewBranch)
  }, [updatePosition])
  useEffect(() => { if (!open) { setReviewing(null); closeBranches(); setConfirmDiscard(null); setRemoteForm(null); setConfirmRemoveRemote(null); setCheckError(null) } }, [open])

  const selectRepository = (folder?: string) => {
    closeBranches()
    setReviewing(null)
    setNotice(null)
    setRemoteForm(null)
    setConfirmRemoveRemote(null)
    setCheckError(null)
    setRepository(folder)
  }

  useLayoutEffect(() => {
    if (open && repository && !reviewing && !picking) {
      const row = document.querySelector<HTMLElement>('#ambio-checkouts .ambio-repo[data-active]')
      if (row?.parentElement) row.parentElement.scrollTop += row.getBoundingClientRect().top - row.parentElement.getBoundingClientRect().top
    }
  }, [open, repository, reviewing, picking])

  const showOnFloor = async (rootId: string) => {
    setShowing(rootId)
    setNotice(null)
    setNoticeDone(false)
    try {
      await apiFocusCheckout(workspaceId, rootId)
      await useCheckoutStore.getState().refresh(workspaceId)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Ambio could not show that checkout.')
    } finally {
      setShowing(null)
    }
  }

  const act = async (key: string, work: () => Promise<string | null>) => {
    setBusy(key)
    setNotice(null)
    try {
      const done = await work()
      await useCheckoutStore.getState().refresh(workspaceId, { fresh: true })
      setNotice(done)
      setNoticeDone(true)
    } catch (error) {
      setNoticeDone(false)
      setNotice(error instanceof Error ? error.message : 'Ambio could not do that.')
    } finally {
      setBusy(null)
    }
  }

  const finishRun = (rootId: string, action: 'apply' | 'discard') => act(`${action}:${rootId}`, async () => {
    setConfirmDiscard(null)
    const result = await apiFinishRunWorktree(workspaceId, rootId, action)
    if (action === 'discard') return 'The run and its worktree are gone.'
    if (result.mapError) throw new Error(`The code is in ${result.into} as uncommitted changes. Check the map before continuing. ${result.mapError}`)
    return result.conflicted
      ? `The run's work is in ${result.into} with conflicts to resolve; its worktree stays until you do.`
      : `The run's work is in ${result.into} as uncommitted changes. Review and commit it there.`
  })

  function closeBranches() {
    setBranches(null)
    setQuery('')
    setConfirmDelete(null)
  }

  const toggleBranches = () => {
    if (branches) { closeBranches(); setNotice(null); return }
    listedAfterFetch.current = fetchedAt
    void act('branches', async () => {
      setBranches(await apiListBranches(workspaceId, repository))
      return null
    })
  }

  // A fetch that finishes while the list is open (the one opening the popover
  // starts, or Check for updates) can add or drop remote branches: list again.
  useEffect(() => {
    if (!listOpen || fetchedAt === listedAfterFetch.current) return
    listedAfterFetch.current = fetchedAt
    let current = true
    apiListBranches(workspaceId, repository)
      .then(listing => { if (current) setBranches(open => open ? listing : open) })
      .catch(() => {})
    return () => { current = false }
  }, [fetchedAt, listOpen, workspaceId, repository])

  const switchTo = (branch: { name: string; rootId?: string; worktreePath?: string; remote?: string }) => act(`switch:${branch.name}`, async () => {
    if (branch.worktreePath) return `${branch.name} is checked out in ${branch.worktreePath}.`
    if (branch.rootId) {
      // Git keeps a branch in one worktree at a time: show that one instead.
      await apiFocusCheckout(workspaceId, branch.rootId)
    } else {
      await apiSwitchBranch(workspaceId, branch.name, false, repository, branch.remote, syncTarget)
    }
    closeBranches()
    return branch.remote ? `Checked out ${branch.name} from ${branch.remote}. The Floor is on it now.` : null
  })

  const createBranch = (name: string) => act(`create:${name}`, async () => {
    const from = branches?.current
    await apiSwitchBranch(workspaceId, name, true, repository, undefined, syncTarget)
    closeBranches()
    return from ? `Created ${name} from ${from}. The Floor is on it now.` : `Created ${name}.`
  })

  const deleteBranch = (name: string) => act(`delete:${name}`, async () => {
    setConfirmDelete(null)
    await apiDeleteBranch(workspaceId, name, repository)
    setBranches(await apiListBranches(workspaceId, repository))
    return `Deleted ${name}.`
  })

  const copyName = (name: string) => {
    void navigator.clipboard?.writeText(name)
    setNoticeDone(true)
    setNotice(`Copied ${name}.`)
  }

  const onFindKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      // Escape clears what was typed, then closes the list, before it closes the menu.
      event.stopPropagation()
      if (query) setQuery('')
      else closeBranches()
    } else if (event.key === 'Enter' && busy === null) {
      const only = branchList.rows.length === 1 ? branchList.rows[0] : null
      if (only && !only.current && !only.worktreePath) void switchTo(only)
      else if (branchList.create && branchList.rows.length === 0) void createBranch(branchList.create)
    }
  }

  const SYNCING: Record<CheckoutSyncAction, string> = { fetch: 'Checking…', pull: 'Pulling…', push: 'Pushing…', publish: 'Publishing…' }
  const runSync = (kind: CheckoutSyncAction, remote?: string) => act(`sync:${kind}`, async () => {
    const floor = syncTarget
    setCheckError(null)
    try {
      await apiSyncCheckout(workspaceId, kind, repository, remote, floor)
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : 'Ambio could not reach the remote.')
      return null
    }
    const count = (n: number) => `${n} commit${n === 1 ? '' : 's'}`
    if (kind === 'pull' && floor) return `Pulled ${count(floor.behind)}. Review Changes shows what they changed on the map.`
    if (kind === 'push' && floor) return `Pushed ${count(floor.ahead)} to ${floor.upstream}.`
    if (kind === 'publish' && floor) return `Published ${floor.branch} to ${remote || floor.publishRemote}; it now tracks it.`
    return null
  })

  const initGit = () => act('init', async () => {
    const result = await apiInitGit(workspaceId)
    return `Initialized Git repository on ${result.branch || 'main'}.`
  })

  const openRemoteForm = (mode: 'add' | 'edit', remote?: { name: string; url: string }) => {
    setConfirmRemoveRemote(null)
    setNotice(null)
    if (mode === 'edit' && remote) {
      setRemoteForm({ mode: 'edit', name: remote.name, url: remote.url })
      return
    }
    const existing = new Set(sync.remotes.map(entry => entry.name))
    setRemoteForm({ mode: 'add', name: existing.has('origin') ? '' : 'origin', url: '' })
  }

  const saveRemote = async () => {
    if (!remoteForm || busy !== null) return
    const name = remoteForm.name.trim()
    const url = remoteForm.url.trim()
    if (!name || !url) return
    const action = remoteForm.mode === 'edit' ? 'set-url' : 'add'
    let saved = false
    await act(`remote:${action}:${name}`, async () => {
      await apiManageRemote(workspaceId, { action, name, url, repository })
      saved = true
      setRemoteForm(null)
      return action === 'add' ? `Linked remote ${name}.` : `Updated ${name}.`
    })
    if (!saved) return
    setChecking(true)
    setCheckError(null)
    try {
      await apiSyncCheckout(workspaceId, 'fetch', repository)
      await useCheckoutStore.getState().refresh(workspaceId)
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : 'Ambio could not reach the remote.')
    } finally {
      setChecking(false)
    }
  }

  const removeRemote = (name: string) => act(`remote:remove:${name}`, async () => {
    setConfirmRemoveRemote(null)
    await apiManageRemote(workspaceId, { action: 'remove', name, repository })
    return `Removed remote ${name}.`
  })

  // The tracked remote entry matching sync.remote (e.g. "origin/main" -> "origin").
  const primaryRemote = useMemo(() => {
    if (!sync.remote) return undefined
    const exact = sync.remotes.find(entry => entry.name === sync.remote)
    if (exact) return exact
    return [...sync.remotes]
      .sort((a, b) => b.name.length - a.name.length)
      .find(entry => sync.remote!.startsWith(`${entry.name}/`))
  }, [sync.remote, sync.remotes])
  const extraRemotes = useMemo(
    () => (primaryRemote ? sync.remotes.filter(entry => entry.name !== primaryRemote.name) : sync.remotes),
    [primaryRemote, sync.remotes],
  )

  const openCheckout = async (rootId: string, how: 'reveal' | 'editor', repositoryFolder?: string) => {
    const result = await window.ambio?.openCheckout?.(workspaceId, rootId, how, repositoryFolder)
    setNoticeDone(false)
    setNotice(result && !result.ok ? result.detail : null)
  }

  const grouped = !!chip.repositories && !!selectedRepository
  const activeIndex = repositories.findIndex(row => row.folder === repository)
  const repositoryRow = (row: typeof repositories[number]) => {
    const active = row.folder === repository
    const count = snapshot?.repositories?.find(entry => entry.folder === row.folder)?.changedFiles ?? 0
    const simpleCount = count > 0 && row.state === `${count} uncommitted`
    return <article className="ambio-checkout ambio-repo" data-active={active || undefined} key={row.folder}>
      <div className="ambio-repo__heading">
        <button type="button" className="ambio-repo__pick" aria-label={row.folder} title={row.folder}
          aria-expanded={active} disabled={busy !== null || checking} onClick={() => selectRepository(active ? undefined : row.folder)}>
          <Chevron expanded={active} /><strong>{row.folder}</strong>
          {(!active || !selectedRow?.canSwitch) && <span className="ambio-repo__ref"><GitIcon name="branch" size={13} />{row.name}</span>}
        </button>
        {active && selectedRow?.canSwitch && (
          <button type="button" className="ambio-checkouts__branch" aria-label="Switch branch…" title={`Switch branch in ${row.folder}`}
            aria-expanded={false} disabled={busy !== null} onClick={toggleBranches}>
            <GitIcon name="branch" size={13} /><span>{row.name}</span><Chevron direction="down" />
          </button>
        )}
        {simpleCount && <span className="ambio-repo__count" title={row.state}>{count} {count === 1 ? 'change' : 'changes'}</span>}
        {row.frameId && frameIds.has(row.frameId) && <ToolButton icon="eye" label={`Show ${row.folder} on the Floor`} onClick={() => {
          setOpen(false)
          showOnMap(row.frameId!)
        }} />}
      </div>
      {!simpleCount && row.state && <div className="ambio-repo__state" data-dirty={count > 0 || undefined}>{row.state}</div>}
    </article>
  }

  if (!chip.visible) return null
  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className="ambio-branch-chip"
        data-tutorial-target="branch-chip"
        data-plain={chip.plain || undefined}
        data-colliding={chip.collisions > 0 || undefined}
        title={chip.title}
        aria-label={`Branches and worktrees: ${chip.title}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="ambio-checkouts"
        onClick={toggle}
      >
        <span className="ambio-branch-chip__kicker">{chip.plain ? 'Version control' : chip.repositories ? 'Repositories' : 'Branch'}</span>
        <span className="ambio-branch-chip__line">
          {!chip.plain && (
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
              <circle cx="6" cy="5" r="2.2" /><circle cx="6" cy="19" r="2.2" /><circle cx="18" cy="8" r="2.2" />
              <path d="M6 7.2v9.6M18 10.2c0 4-6 3.4-11 7" />
            </svg>
          )}
          <strong>{recovery ? 'Review Git operation' : issue ? 'Review checkout' : chip.label}</strong>
          {chip.dirty && <span className="ambio-branch-chip__dirty" aria-label="uncommitted changes" />}
          {chip.ahead > 0 && <span className="ambio-branch-chip__count">↑{chip.ahead}</span>}
          {chip.behind > 0 && <span className="ambio-branch-chip__count">↓{chip.behind}</span>}
          {chip.others > 0 && <span className="ambio-branch-chip__count">+{chip.others} worktree{chip.others === 1 ? '' : 's'}</span>}
          {chip.collisions > 0 && <span className="ambio-branch-chip__collisions">{chip.collisions} shared</span>}
        </span>
      </button>

      {open && createPortal(
        <>
          <div className="ambio-checkouts-scrim" onPointerDown={() => setOpen(false)} />
          <section
            className="ambio-checkouts"
            id="ambio-checkouts"
            role="dialog"
            aria-label="Branches and worktrees"
            style={{ '--ambio-checkouts-left': `${position.left}px`, '--ambio-checkouts-top': `${position.top}px` } as React.CSSProperties}
          >
            {recovery ? <>
              <header className="ambio-scm__titlebar">Source control</header>
              <div className="ambio-checkouts__body ambio-reconnect">
                <h2>Review interrupted {recovery.action}{recovery.branch && ` on ${recovery.branch}`}</h2>
                <p>Indexing and Git writes are paused. Git directory <code>{recovery.gitDir}</code></p>
                {recovery.problem && <p role="alert">{recovery.problem}</p>}
                {recovery.action === 'commit' && <p>Git may have created the commit. Check <code>git log -1</code> before retrying. Previous commit {recovery.before.slice(0, 10) || 'none'}, current commit {recovery.current.slice(0, 10) || 'none'}.</p>}
                {recovery.originals && <p>Compare the saved originals with your current files and copy back anything you need from <code>{recovery.originals}</code>.</p>}
                <p>Review <code>git status</code> and <code>git diff --cached</code>. Resuming keeps your files, staging and any backups as they are.</p>
                {recovery.locks.length > 0 && <p>Git locks found in the Git directory ({recovery.locks.join(', ')}). Wait for running commands to finish. Only remove a lock yourself if you’re sure it’s stale.</p>}
                {recovery.revision && recovery.locks.length === 0 && <button className="ambio-sync__action" disabled={busy !== null} onClick={() => void act('review', async () => {
                  await apiReviewInterruptedWrite(workspaceId, recovery.revision)
                  return 'Git operation reviewed.'
                })}>I’ve reviewed the checkout, resume</button>}
                <button className="ambio-sync__action" data-secondary disabled={busy !== null} onClick={() => void act('refresh', async () => null)}>Check again</button>
                {notice && <p className="ambio-checkouts__notice" data-done={noticeDone || undefined} role="status">{notice}</p>}
              </div>
            </> : issue ? <>
              <header className="ambio-scm__titlebar">Source control</header>
              <div className="ambio-checkouts__body ambio-reconnect">
                <h2>{issue.replaced ? 'Different checkout' : 'Checkout missing'}</h2>
                <p>Ambio can’t verify <strong>{issue.folder || 'the project repository'}</strong>. Indexing and Git writes are paused to protect your map.</p>
                <p>Restore the original folder{issue.choices.length > 0 ? ' or choose where its map belongs' : ' and reopen the project'}.</p>
                {issue.choices.map(choice => (
                  <div key={choice.revision}>
                    {confirmBinding === choice.revision ? <>
                      <p>Use the saved map and file assignments for <strong>{choice.folder || 'this project folder'} / {choice.branch}</strong>? Only continue if this is the same repository.</p>
                      <button className="ambio-sync__action" disabled={busy !== null} onClick={() => void act('reconnect', async () => {
                        await apiReconnectRepository(workspaceId, choice.revision)
                        setConfirmBinding(undefined)
                        selectRepository(undefined)
                        return 'Repository reconnected.'
                      })}>Reconnect map</button>
                      <button className="ambio-sync__action" data-secondary disabled={busy !== null} onClick={() => setConfirmBinding(undefined)}>Cancel</button>
                    </> : <button className="ambio-sync__action" data-secondary disabled={busy !== null}
                      onClick={() => setConfirmBinding(choice.revision)}>Review {choice.folder || 'this project folder'}…</button>}
                  </div>
                ))}
                {issue.release && (confirmBinding === issue.release ? <>
                  <p>Go on without <strong>{issue.folder || 'Git'}</strong>? Your map stays. Other branches saved for this repository won’t come back, even if you restore it.</p>
                  <button className="ambio-sync__action" disabled={busy !== null} onClick={() => void act('reconnect', async () => {
                    await apiReconnectRepository(workspaceId, issue.release!)
                    setConfirmBinding(undefined)
                    selectRepository(undefined)
                    return 'Repository removed from this project.'
                  })}>Continue without it</button>
                  <button className="ambio-sync__action" data-secondary disabled={busy !== null} onClick={() => setConfirmBinding(undefined)}>Cancel</button>
                </> : <button className="ambio-sync__action" data-secondary disabled={busy !== null}
                  onClick={() => setConfirmBinding(issue.release)}>I removed this repository…</button>)}
                {notice && <p className="ambio-checkouts__notice" data-done={noticeDone || undefined} role="status">{notice}</p>}
              </div>
            </> : <>
            <header className="ambio-checkouts__header">
              <div className="ambio-scm__titlebar">
                <span>Source control</span>
                {(mainView || chip.plain) && selectedRow && <div className="ambio-scm__title-tools">
                  {repository && !grouped && <button type="button" className="ambio-checkouts__back" disabled={busy !== null || checking} onClick={() => selectRepository()}>← Parent repository</button>}
                  {mainView && sync.canCheck && !selectedRepository?.submodule && (
                    <ToolButton icon="refresh" label="Check for updates" hint="fetch from the remote; changes no files"
                      disabled={checking || busy !== null} spinning={checking || busy === 'sync:fetch'} onClick={() => void runSync('fetch')} />
                  )}
                  {mainView && selectedRepository?.headState === 'commit' && <ToolButton icon="review" label="Review this branch"
                    onClick={() => setReviewing({ name: selectedRepository.branch, repository })} />}
                  <ToolButton icon="folder" label="Reveal folder" onClick={() => void openCheckout(selectedRow.rootId, 'reveal', repository)} />
                  <ToolButton icon="code" label="Open in editor" hint="Show Ambio’s Code workspace" onClick={() => {
                    setOpen(false)
                    emitCommand('view.code')
                  }} />
                </div>}
              </div>
              {grouped && !reviewing && !picking ? null : mainView && selectedRow ? (
                <div className="ambio-scm__branch" data-picking={picking || undefined}>
                  <div className="ambio-scm__branch-identity">
                    {repository && <strong className="ambio-scm__repository-name" title={repository}>{repository}</strong>}
                    {selectedRow.canSwitch ? (
                      <button type="button" className="ambio-checkouts__branch" aria-label="Switch branch…" title={`On ${selectedRow.name}. Switch branch…`}
                        aria-expanded={picking} data-open={picking || undefined}
                        disabled={busy === 'branches'} onClick={toggleBranches}>
                        <GitIcon name="branch" size={14} /><span>{selectedRow.name}</span><Chevron direction={picking ? 'up' : 'down'} />
                      </button>
                    ) : <span className="ambio-checkouts__branch"><GitIcon name="branch" size={14} /><span>{selectedRow.name}</span></span>}
                  </div>
                  {picking && (
                    <label className="ambio-branches__find">
                      <GitIcon name="search" size={13} />
                      <input autoFocus value={query} placeholder="Find or create" aria-label="Find or create a branch" aria-controls="ambio-branch-results"
                        onChange={event => { setQuery(event.target.value); setConfirmDelete(null) }} onKeyDown={onFindKey} />
                    </label>
                  )}
                  {selectedRepository?.submodule && <span className="ambio-checkouts__floor-tag">Pinned by parent repository</span>}
                  {!picking && !repository && others.length > 0 && <span className="ambio-checkouts__floor-tag">on the Floor</span>}
                  {upToDate && (
                    <span className="ambio-scm__up-to-date" title={sync.detail}>
                      <GitIcon name="upToDate" size={14} />{sync.headline}
                    </span>
                  )}
                </div>
              ) : !chip.plain ? (
                <div className="ambio-scm__view">
                  <div>
                    <h2>{reviewing ? `Review ${reviewing.name}` : chip.repositories ? 'Repositories' : 'Branches and worktrees'}</h2>
                    {reviewing ? <p>{reviewing.repository && `${reviewing.repository} `}
                      {review ? `Against ${review.base || 'its base'}, ${review.files} file${review.files === 1 ? '' : 's'}` : 'Reading the branch…'}</p>
                      : chip.repositories ? <p>Each repository in this folder</p> : null}
                  </div>
                  {chip.repositories > 0 && <output>{chip.repositories}</output>}
                  {reviewing && <button type="button" className="ambio-checkouts__back" onClick={() => setReviewing(null)}>← Back</button>}
                </div>
              ) : null}
              {picking && notice && (
                <p className="ambio-checkouts__notice" data-done={noticeDone || undefined} role={noticeDone ? 'status' : 'alert'}>{notice}</p>
              )}
            </header>
            {picking && branches ? (
              <div className="ambio-checkouts__body ambio-branches" id="ambio-branch-results" role="group" aria-label="Branches">
                {branchList.create && (
                  <button type="button" className="ambio-branches__create" disabled={busy !== null} onClick={() => void createBranch(branchList.create!)}>
                    <GitIcon name="plus" size={15} />
                    <span>Create branch <code>{branchList.create}</code> from <code>{branches.current}</code></span>
                  </button>
                )}
                <ul className="ambio-branches__list">
                  {branchList.rows.map(row => (
                    <li key={row.name} className="ambio-branches__row" data-current={row.current || undefined}>
                      <button
                        type="button"
                        className="ambio-branches__pick"
                        disabled={busy !== null || row.current || !!row.worktreePath}
                        aria-current={row.current || undefined}
                        title={row.current ? `The Floor is on ${row.name}` : row.rootId ? `Show ${row.name}'s worktree on the Floor`
                        : row.remote ? `Check out ${row.name} from ${row.onRemote} and switch the Floor to it` : `Switch the Floor to ${row.name}`}
                        onClick={() => void switchTo(row)}
                      >
                        <GitIcon name={row.current ? 'clean' : 'branch'} size={15} className="ambio-branches__icon" />
                        <span className="ambio-branches__text">
                          <span className="ambio-branches__name">{row.name}</span>
                          <span className="ambio-branches__meta">
                            {row.current ? <span className="ambio-branches__where">on the Floor</span>
                              : row.rootId || row.worktreePath ? <span className="ambio-branches__where">in a worktree</span> : null}
                            {row.remote ? <span className="ambio-branches__where">on {row.onRemote}</span>
                              : row.gone ? <span>gone from the remote</span>
                              : row.upstream ? sync.state !== 'unverified' && (row.behind > 0 || row.ahead > 0) && (
                                <span className="ambio-branches__counts" aria-label={`${row.behind} to pull, ${row.ahead} to push from ${row.upstream}`}>
                                  {row.behind > 0 && <span><GitIcon name="pull" size={11} />{row.behind}</span>}
                                  {row.ahead > 0 && <span><GitIcon name="push" size={11} />{row.ahead}</span>}
                                </span>
                              ) : <span>not published</span>}
                            {row.last && <span className="ambio-branches__last">{row.last}</span>}
                          </span>
                        </span>
                      </button>
                      <div className="ambio-branches__tools" role="toolbar" aria-label={`${row.name} actions`}>
                        {row.rootId && <ToolButton icon="review" label="Review this branch" hint="what it changes in the architecture"
                          onClick={() => { closeBranches(); setReviewing({ rootId: row.rootId!, name: row.name }) }} />}
                        {row.worktreePath && repository && <ToolButton icon="review" label="Review this branch" hint={row.worktreePath}
                          onClick={() => { closeBranches(); setReviewing({ repository, name: row.name }) }} />}
                        {row.rootId && <ToolButton icon="folder" label="Reveal folder" hint="its worktree" onClick={() => void openCheckout(row.rootId!, 'reveal')} />}
                        <ToolButton icon="copy" label="Copy name" onClick={() => copyName(row.name)} />
                        {!row.current && !row.rootId && !row.worktreePath && !row.remote && (
                          <ToolButton icon="trash" label="Delete branch…" hint="asks first; Git keeps a branch whose commits are nowhere else" danger
                            disabled={busy !== null} onClick={() => setConfirmDelete(confirmDelete === row.name ? null : row.name)} />
                        )}
                      </div>
                      {confirmDelete === row.name && (
                        <div className="ambio-worktree__confirm ambio-branches__confirm" role="group" aria-label="Confirm delete">
                          <span>Delete {row.name}? Only this computer's copy goes{row.upstream && !row.gone ? `; ${row.upstream} stays` : ''}.</span>
                          <button type="button" data-danger disabled={busy !== null} onClick={() => void deleteBranch(row.name)}>Delete branch</button>
                          <button type="button" onClick={() => setConfirmDelete(null)}>Keep it</button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {branchList.rows.length === 0 && !branchList.create && <p className="ambio-checkouts__unplaced">No branches yet.</p>}
              </div>
            ) : reviewing ? (
              <div className="ambio-checkouts__body ambio-checkouts__review">
                {reviewError && <p className="ambio-checkouts__notice" role="alert">{reviewError}</p>}
                {review?.message && <p className="ambio-checkouts__unplaced">{review.message}</p>}
                {review && review.claims.length > 0 && (
                  <ul className="ambio-delta__claims">
                    {review.claims.filter(claim => !claim.internal).map(claim => (
                      <li key={claim.id} className="ambio-delta__claim" data-cycle={claim.createsCycle || undefined}>
                        <button
                          type="button"
                          className="ambio-delta__claim-head"
                          onClick={() => {
                            const systemId = claim.focusSystemIds?.[0]
                            if (systemId) { setSelectedNode(systemId); setInspectedNode(systemId) }
                          }}
                        >
                          <span className="ambio-delta__claim-title">
                            {claim.createsCycle && <span className="ambio-delta__cycle">CYCLE</span>}
                            {claim.title}
                          </span>
                          <span className="ambio-delta__claim-meta">
                            <span className="ambio-delta__claim-sub">{claim.subtitle}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {review?.truncated ? <p className="ambio-checkouts__unplaced">{review.truncated} more changed files were not read.</p> : null}
              </div>
            ) : (<>
            <div className="ambio-checkouts__body">
              {grouped && repositories.slice(0, activeIndex + 1).map(repositoryRow)}
              {chip.plain && (
                <div className="ambio-scm__plain">
                  <div className="ambio-sync__status">
                    <GitIcon name="branch" size={15} />
                    <p className="ambio-sync__headline">This folder is not a Git repository.</p>
                  </div>
                  <button
                    type="button"
                    className="ambio-sync__action"
                    disabled={busy !== null}
                    onClick={() => void initGit()}
                  >
                    <GitIcon name="plus" size={14} className={busy === 'init' ? 'ambio-tool__pulse' : undefined} />
                    <span>{busy === 'init' ? 'Initializing…' : 'Initialize Git repository'}</span>
                  </button>
                </div>
              )}
              {!chip.plain && selectedRow && (
                <article className="ambio-checkout ambio-sync" data-focused data-state={sync.state}>
                  <SourceControlChanges key={JSON.stringify([workspaceId, repository, selectedRow.name])} workspaceId={workspaceId} repository={repository}
                    readOnly={selectedRepository?.submodule} branch={selectedRow.name} uncommitted={sync.uncommitted}
                    onOpenFile={() => setOpen(false)}
                    onNotice={(text, done) => { setNotice(text); setNoticeDone(done) }}
                    between={<>
                      {sync.action && !selectedRepository?.submodule && (
                        <button
                          type="button"
                          className="ambio-sync__action"
                          data-secondary={sync.uncommitted > 0 || undefined}
                          disabled={busy !== null || checking}
                          onClick={() => void runSync(sync.action!.kind)}
                        >
                          <GitIcon name={sync.action.kind} size={14} className={busy === `sync:${sync.action.kind}` ? 'ambio-tool__pulse' : undefined} />
                          <span>{busy === `sync:${sync.action.kind}` ? SYNCING[sync.action.kind] : sync.action.label}</span>
                        </button>
                      )}
                      {/* With an action, the button is the status; the situation is
                          spelled out only when there is nothing to press or it needs
                          explaining. */}
                      {sync.state !== 'current' && (!sync.action || sync.state === 'unpublished') && <div className="ambio-sync__status">
                        {STATE_ICON[sync.state] && <GitIcon name={STATE_ICON[sync.state]!} size={15} />}
                        <div>
                          <p className="ambio-sync__headline">{sync.headline}</p>
                          {sync.detail && <p className="ambio-sync__detail">{sync.detail}</p>}
                        </div>
                      </div>}
                    </>} />
                  {checkError && !checking && <p className="ambio-sync__error" role="alert">{checkError}</p>}
                  {!selectedRepository?.submodule && (syncTarget?.headState === 'commit' || syncTarget?.headState === 'unborn') && (
                    <section className="ambio-sync__remotes" aria-label="Remote">
                      <SectionLabel tools={(sync.remotes.length > 0 || !!sync.remote) && !remoteForm ? (
                        <ToolButton icon="plus" label="Add remote…" disabled={busy !== null || checking} onClick={() => openRemoteForm('add')} />
                      ) : undefined}>Remote</SectionLabel>
                      {!sync.remote && sync.remotes.length === 0 && !remoteForm && (
                        <button
                          type="button"
                          className="ambio-sync__action"
                          data-secondary={sync.state !== 'local' || sync.uncommitted > 0 || undefined}
                          disabled={busy !== null || checking}
                          onClick={() => openRemoteForm('add')}
                        >
                          <GitIcon name="cloud" size={14} />
                          <span>Link remote…</span>
                        </button>
                      )}
                      {sync.remote && (
                        <div className="ambio-scm__row ambio-sync__remote">
                          <GitIcon name="cloud" size={14} />
                          <span className="ambio-sync__upstream" title={primaryRemote ? `${sync.remote}\n${primaryRemote.url}` : sync.remote}>{sync.remote}</span>
                          {sync.state !== 'unpublished' && sync.state !== 'unverified' && (
                            <span className="ambio-sync__counts" aria-label={`${sync.behind} to pull, ${sync.ahead} to push`}>
                              <span data-some={sync.behind > 0 || undefined}><GitIcon name="pull" size={11} />{sync.behind}</span>
                              <span data-some={sync.ahead > 0 || undefined}><GitIcon name="push" size={11} />{sync.ahead}</span>
                            </span>
                          )}
                          <span className="ambio-sync__checked">{checking || busy === 'sync:fetch' ? 'Checking…' : checkError ? 'Check failed' : sync.checked}</span>
                          {primaryRemote && (
                            <span className="ambio-sync__remote-tools" role="toolbar" aria-label={`${primaryRemote.name} remote actions`}>
                              <ToolButton icon="edit" label="Edit remote URL…" disabled={busy !== null || checking} onClick={() => openRemoteForm('edit', primaryRemote)} />
                              <ToolButton icon="trash" label="Remove remote…" danger disabled={busy !== null || checking} onClick={() => setConfirmRemoveRemote(confirmRemoveRemote === primaryRemote.name ? null : primaryRemote.name)} />
                            </span>
                          )}
                        </div>
                      )}
                      {extraRemotes.map(entry => (
                        <div className="ambio-scm__row ambio-sync__remote" key={entry.name}>
                          <GitIcon name="cloud" size={14} />
                          <span className="ambio-sync__upstream" title={entry.url}>{entry.name}</span>
                          <span className="ambio-sync__remote-url" title={entry.url}>{entry.url}</span>
                          {syncTarget?.headState === 'unborn' && sync.remotes.length === 1 && (
                            <span className="ambio-sync__checked">{checking || busy === 'sync:fetch' ? 'Checking…' : checkError ? 'Check failed' : sync.checked}</span>
                          )}
                          {syncTarget?.headState === 'commit' && !syncTarget.upstream && !sync.action && sync.state !== 'unverified' && (
                            <button
                              type="button"
                              className="ambio-checkouts__back"
                              disabled={busy !== null || checking}
                              onClick={() => void runSync('publish', entry.name)}
                            >
                              Publish
                            </button>
                          )}
                          <span className="ambio-sync__remote-tools" role="toolbar" aria-label={`${entry.name} remote actions`}>
                            <ToolButton icon="edit" label="Edit remote URL…" disabled={busy !== null || checking} onClick={() => openRemoteForm('edit', entry)} />
                            <ToolButton icon="trash" label="Remove remote…" danger disabled={busy !== null || checking} onClick={() => setConfirmRemoveRemote(confirmRemoveRemote === entry.name ? null : entry.name)} />
                          </span>
                        </div>
                      ))}
                      {confirmRemoveRemote && (
                        <div className="ambio-worktree__confirm ambio-sync__confirm" role="group" aria-label="Confirm remove remote">
                          <span>Remove remote {confirmRemoveRemote}? Only its link in this repository is removed.</span>
                          <button type="button" data-danger disabled={busy !== null} onClick={() => void removeRemote(confirmRemoveRemote)}>Remove remote</button>
                          <button type="button" onClick={() => setConfirmRemoveRemote(null)}>Keep it</button>
                        </div>
                      )}
                      {remoteForm && (
                        <form
                          className="ambio-scm-remote-form"
                          onSubmit={event => { event.preventDefault(); void saveRemote() }}
                          onKeyDown={event => {
                            if (event.key === 'Escape') {
                              event.stopPropagation()
                              setRemoteForm(null)
                            }
                          }}
                        >
                          {remoteForm.mode === 'add' ? (
                            <label className="ambio-scm-remote-form__field">
                              <span>Name</span>
                              <input
                                value={remoteForm.name}
                                placeholder="origin"
                                aria-label="Remote name"
                                disabled={busy !== null}
                                onChange={event => setRemoteForm(current => current ? { ...current, name: event.target.value } : null)}
                              />
                            </label>
                          ) : (
                            <div className="ambio-scm-remote-form__heading">Remote <code>{remoteForm.name}</code></div>
                          )}
                          <label className="ambio-scm-remote-form__field">
                            <span>URL</span>
                            <input
                              autoFocus
                              value={remoteForm.url}
                              placeholder="https://github.com/user/repo.git"
                              aria-label="Remote URL"
                              disabled={busy !== null}
                              onChange={event => setRemoteForm(current => current ? { ...current, url: event.target.value } : null)}
                            />
                          </label>
                          <div className="ambio-scm-remote-form__actions">
                            <button
                              type="submit"
                              className="ambio-sync__action"
                              disabled={busy !== null || !remoteForm.name.trim() || !remoteForm.url.trim()}
                            >
                              {busy?.startsWith('remote:') ? 'Saving…' : remoteForm.mode === 'edit' ? 'Save URL' : 'Link remote'}
                            </button>
                            <button type="button" className="ambio-checkouts__back" disabled={busy !== null} onClick={() => setRemoteForm(null)}>
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}
                    </section>
                  )}
                  {selectedRow.agents.length > 0 && (
                    <ul className="ambio-checkout__agents">
                      {selectedRow.agents.map(agent => (
                        <li key={agent.id} title={agent.goal}><GitIcon name="agent" size={13} /><span>{agent.name}</span> {agent.goal}</li>
                      ))}
                    </ul>
                  )}
                </article>
              )}
              {others.length > 0 && (
                <section className="ambio-checkouts__others" aria-label="Other worktrees">
                  <div className="ambio-checkouts__lens">
                    <SectionLabel count={others.length}>Worktrees</SectionLabel>
                    <div role="radiogroup" aria-label="Other branches on the Floor">
                      {LENSES.map(option => (
                        <button
                          key={option.value}
                          type="button"
                          role="radio"
                          aria-checked={lens === option.value}
                          title={option.title}
                          onClick={() => setLens(option.value)}
                        >{option.label}</button>
                      ))}
                    </div>
                  </div>
                  {others.map(row => (
                    <article className="ambio-checkout ambio-worktree" key={row.rootId}>
                      <div className="ambio-worktree__head">
                        <GitIcon name="branch" size={14} className="ambio-worktree__icon" />
                        <strong title={`${row.name}\n${row.path}`}>{row.name}</strong>
                        {row.ambioRun && <span className="ambio-checkout__tag ambio-checkout__tag--quiet">Ambio run</span>}
                      </div>
                      <p className="ambio-worktree__meta">
                        {row.state && <span>{row.state}</span>}
                        {row.overlay && <span className="ambio-checkout__overlay" style={{ color: row.tint }}><span className="ambio-checkout__swatch" aria-hidden="true" />{row.overlay} on its branch</span>}
                        {row.touchedSystems > 0 && <span>{row.touchedSystems} system{row.touchedSystems === 1 ? '' : 's'} changing</span>}
                        {row.collidingSystems > 0 && <span data-colliding>{row.collidingSystems} shared with another branch</span>}
                      </p>
                      {row.agents.length > 0 && (
                        <ul className="ambio-checkout__agents">
                          {row.agents.map(agent => (
                            <li key={agent.id} title={agent.goal}><GitIcon name="agent" size={13} /><span>{agent.name}</span> {agent.goal}</li>
                          ))}
                        </ul>
                      )}
                      <div className="ambio-worktree__tools" role="toolbar" aria-label={`${row.name} actions`}>
                        {row.canShow && <ToolButton icon="eye" label="Show on the Floor" disabled={showing !== null} spinning={showing === row.rootId} onClick={() => void showOnFloor(row.rootId)} />}
                        {row.canReview && <ToolButton icon="review" label="Review this branch" hint="what it changes in the architecture" onClick={() => setReviewing({ rootId: row.rootId, repository, name: row.name })} />}
                        {row.ambioRun && <ToolButton icon="apply" label={`Apply to ${chip.label}`} hint="bring this run's work in as uncommitted changes" disabled={busy !== null} spinning={busy === `apply:${row.rootId}`} onClick={() => void finishRun(row.rootId, 'apply')} />}
                        {row.ambioRun && <ToolButton icon="trash" label="Discard…" hint="asks before anything is removed" danger disabled={busy !== null} onClick={() => setConfirmDiscard(confirmDiscard === row.rootId ? null : row.rootId)} />}
                        <ToolButton icon="folder" label="Reveal folder" onClick={() => void openCheckout(row.rootId, 'reveal', repository)} />
                        <ToolButton icon="code" label="Open in external editor" onClick={() => void openCheckout(row.rootId, 'editor', repository)} />
                      </div>
                      {confirmDiscard === row.rootId && (
                        <div className="ambio-worktree__confirm" role="group" aria-label="Confirm discard">
                          <span>Remove this run, its worktree and its branch?</span>
                          <button type="button" data-danger disabled={busy !== null} onClick={() => void finishRun(row.rootId, 'discard')}>Discard its work</button>
                          <button type="button" onClick={() => setConfirmDiscard(null)}>Keep it</button>
                        </div>
                      )}
                    </article>
                  ))}
                </section>
              )}
              {!selectedRepository && repositories.length > 0 && (
                <section className="ambio-checkouts__repositories" aria-label="Repositories in this folder">
                  {!chip.repositories && <SectionLabel count={repositories.length}>Inside this repository</SectionLabel>}
                  {repositories.map(repositoryRow)}
                </section>
              )}
              {grouped && repositories.slice(activeIndex + 1).map(repositoryRow)}
              {unplaced > 0 && (
                <p className="ambio-checkouts__unplaced">
                  {unplaced} new file{unplaced === 1 ? '' : 's'} on other branches {unplaced === 1 ? 'is' : 'are'} in folders no system owns yet.
                </p>
              )}
              {notice && <p className="ambio-checkouts__notice" data-done={noticeDone || undefined} role="status">{notice}</p>}
            </div>
            </>)}
            </>}
          </section>
        </>,
        document.body,
      )}
    </>
  )
}

