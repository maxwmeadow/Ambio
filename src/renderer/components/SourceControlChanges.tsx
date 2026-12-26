import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { currentPlatform } from '../app/commands'
import { apiCommit, apiDiscardChanges, apiListChanges, apiStageChanges, type CheckoutChange } from '../canvas/arcdApi'
import { useCheckoutStore } from '../store/checkoutStore'
import { useGraphStore } from '../store/graphStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { GitIcon } from './GitIcon'
import { SectionLabel, ToolButton } from './SourceControlParts'

/** What each of Git's letters says, for the row's title and screen readers. */
const STATE_NAMES: Record<string, string> = {
  M: 'Modified', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Untracked',
}

/** A message stays with the repository and branch it was written for. */
const drafts = new Map<string, string>()

/**
 * The Floor's checkout as an editor's source control shows it
 * (docs/GIT_WORKFLOW.md stage 2): a message box and Commit, then Staged
 * Changes and Changes, each file with its state, its system on the map, and
 * stage, unstage and discard. Opening a file shows it in Ambio's editor.
 * `action`, the branch's Push, Pull or Publish, sits beside the Commit button;
 * `between` under them, when the branch's situation needs explaining.
 */
export function SourceControlChanges({ workspaceId, repository, readOnly, branch, uncommitted, action, between, onNotice, onOpenFile, onWriting }: {
  workspaceId: string
  repository?: string
  readOnly?: boolean
  branch: string
  /** The snapshot's count; when it changes the list is read again. */
  uncommitted: number
  action?: React.ReactNode
  between?: React.ReactNode
  onNotice: (text: string | null, done: boolean) => void
  onOpenFile: () => void
  /** A write began, or ended with its result in the checkout snapshot. */
  onWriting: (writing: boolean) => void
}) {
  const draftKey = JSON.stringify([workspaceId, repository, branch])
  const [review, setReview] = useState<{ files: CheckoutChange[]; revision?: string } | null>(null)
  const changes = review?.files
  const [paused, setPaused] = useState(false)
  const latest = useRef(0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [message, setMessageState] = useState(() => drafts.get(draftKey) ?? '')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null)
  const files = useGraphStore(state => state.files)
  const systems = useGraphStore(state => state.systems)
  const commitShortcut = currentPlatform() === 'darwin' ? '⌘Enter' : 'Ctrl+Enter'

  const setMessage = (value: string) => {
    setMessageState(value)
    if (value) drafts.set(draftKey, value)
    else drafts.delete(draftKey)
  }

  const load = useCallback((signal?: AbortSignal) => {
    const request = ++latest.current
    return apiListChanges(workspaceId, signal, repository)
      .then(result => {
        if (request !== latest.current || signal?.aborted) return
        setConfirmDiscard(null)
        const displayedBranch = branch.endsWith(' (detached)') ? '(detached)' : branch
        if (result.branch !== displayedBranch) {
          setReview(null)
          setLoadError('The branch changed. Review the current branch before continuing.')
          void useCheckoutStore.getState().refresh(workspaceId)
          return
        }
        setReview(result)
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error && error.name === 'AbortError')) {
          if (request !== latest.current) return
          setReview(null)
          setLoadError(error instanceof Error ? error.message : 'Could not read Git changes.')
        }
      })
  }, [workspaceId, repository, branch])

  useEffect(() => {
    const request = new AbortController()
    void load(request.signal)
    return () => request.abort()
  }, [load, uncommitted, branch])

  const fileByPath = useMemo(() => new Map(files.map(file => [file.relPath, file])), [files])
  const indexedPath = (path: string) => repository ? `${repository}/${path}` : path
  const systemName = useMemo(() => new Map(systems.map(system => [system.id, system.name])), [systems])

  const staged = (changes ?? []).filter(change => change.staged)
  const unstaged = (changes ?? []).filter(change => change.unstaged)
  const total = changes?.length ?? uncommitted
  const commitAll = staged.length === 0
  const canCommit = !readOnly && !!message.trim() && !!changes?.length && !paused && busy === null

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const act = async (key: string, work: () => Promise<string | null>) => {
    setBusy(key)
    onWriting(true)
    onNotice(null, false)
    try {
      const done = await work()
      if (done && mounted.current) onNotice(done, true)
    } catch (error) {
      if (mounted.current) {
        const reason = error instanceof Error ? error.message : 'Git refused without saying why.'
        if (reason.startsWith('Commit paused.')) setPaused(true)
        onNotice(reason, false)
      }
    } finally {
      if (mounted.current) {
        setBusy(null)
        await load()
      }
      await useCheckoutStore.getState().refresh(workspaceId, { fresh: true })
      onWriting(false)
    }
  }

  const stage = (paths: string[], to: boolean) => act(`${to ? 'stage' : 'unstage'}:${paths.join('\n')}`, async () => {
    await apiStageChanges(workspaceId, paths, to, repository, review?.revision)
    return null
  })

  const discard = (change: CheckoutChange) => act(`discard:${change.path}`, async () => {
    setConfirmDiscard(null)
    await apiDiscardChanges(workspaceId, [change.path], repository, review?.revision)
    return change.untracked ? `Deleted ${change.path}.` : `Discarded the changes to ${change.path}.`
  })

  const commit = () => {
    if (!canCommit) return
    void act('commit', async () => {
      const result = await apiCommit(workspaceId, message.trim(), commitAll, repository, review?.revision)
      setMessage('')
      return `Committed ${result.files} file${result.files === 1 ? '' : 's'} to ${result.branch} as ${result.commit}.`
    })
  }

  const row = (change: CheckoutChange, inIndex: boolean) => {
    const letter = change.conflicted ? '!' : (inIndex ? change.staged : change.unstaged) ?? ''
    const slash = change.path.lastIndexOf('/')
    const name = change.path.slice(slash + 1)
    const folder = slash > 0 ? change.path.slice(0, slash) : ''
    const file = fileByPath.get(indexedPath(change.path))
    const system = file?.systemId ? systemName.get(file.systemId) : undefined
    const state = change.conflicted ? 'Conflicted' : STATE_NAMES[letter] ?? letter
    const systemDescription = system ? `System: ${system}` : undefined
    const title = file ? `Open ${change.path}` : `${change.path} is not on the map`
    const key = `${inIndex ? 'staged' : 'changes'}:${change.path}`
    return (
      <li key={key} className="ambio-scm-file" data-state={change.conflicted ? 'conflict' : letter}>
        <button type="button" className="ambio-scm-file__open" disabled={!file}
          title={systemDescription ? `${title}\n${systemDescription}` : title}
          aria-label={`${change.path}, ${state}${inIndex ? ', staged' : ''}`}
          aria-description={systemDescription}
          onClick={() => {
            if (!file) return
            useSourcePreviewStore.getState().open({ fileId: file.id, workspaceId, name, lineStart: 1, wholeFile: true })
            onOpenFile()
          }}>
          <GitIcon name="file" size={15} />
          <span className="ambio-scm-file__name">{name}</span>
          {folder && <span className="ambio-scm-file__folder">{folder}</span>}
        </button>
        {!readOnly && <span className="ambio-scm-file__tools" role="toolbar" aria-label={`${change.path} actions`}>
          {!inIndex && <ToolButton icon="discard" label={change.untracked ? 'Delete file…' : 'Discard changes…'} danger
            hint="asks first" disabled={busy !== null} onClick={() => setConfirmDiscard(confirmDiscard === key ? null : key)} />}
          {inIndex
            ? <ToolButton icon="minus" label="Unstage" disabled={busy !== null} onClick={() => void stage([change.path], false)} />
            : <ToolButton icon="plus" label="Stage" disabled={busy !== null || change.conflicted} onClick={() => void stage([change.path], true)} />}
        </span>}
        <span className="ambio-scm-file__state" title={state} aria-hidden="true">{letter}</span>
        {confirmDiscard === key && (
          <div className="ambio-worktree__confirm ambio-scm-file__confirm" role="group" aria-label="Confirm discard">
            <span>{change.untracked
              ? `Delete ${name}? It was never committed, so it cannot be brought back.`
              : `Discard your changes to ${name}? They cannot be brought back.`}</span>
            <button type="button" data-danger disabled={busy !== null} onClick={() => void discard(change)}>{change.untracked ? 'Delete file' : 'Discard changes'}</button>
            <button type="button" onClick={() => setConfirmDiscard(null)}>Keep them</button>
          </div>
        )}
      </li>
    )
  }

  const count = commitAll ? total : staged.length
  const commitLabel = repository
    ? `Commit ${count} ${commitAll ? '' : 'staged '}file${count === 1 ? '' : 's'} to ${repository} / ${branch}`
    : commitAll ? `Commit all ${total}` : `Commit ${staged.length}`
  const commitBox = !readOnly && total > 0 && (
    <div className="ambio-scm-commit">
      {paused && <div className="ambio-worktree__confirm" role="alert">
        <span>Commit paused. The checkout changed.</span>
        <button type="button" disabled={busy !== null || !review} onClick={() => { setPaused(false); onNotice(null, false) }}>I reviewed the changes</button>
      </div>}
      <textarea
        className="ambio-scm-commit__message"
        aria-label="Commit message"
        aria-keyshortcuts="Control+Enter Meta+Enter"
        placeholder={`Commit message (${commitShortcut})`}
        value={message}
        rows={2}
        spellCheck
        onChange={event => setMessage(event.target.value)}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); commit() }
        }}
      />
      <div className="ambio-scm-actions">
      <button type="button" className="ambio-sync__action ambio-scm-commit__button" disabled={!canCommit}
        title={!message.trim() ? 'Write a message first' : commitAll ? 'Nothing is staged: stage and commit every change' : `Commit the ${staged.length} staged file${staged.length === 1 ? '' : 's'}`}
        onClick={commit}>
        <GitIcon name="clean" size={14} className={busy === 'commit' ? 'ambio-tool__pulse' : undefined} />
        <span>{busy === 'commit' ? 'Committing…' : commitLabel}</span>
      </button>
      {!repository && action}
      </div>
    </div>
  )

  const fileList = <div className="ambio-scm-file-list" role="region" aria-label="Changed files">
    {loadError && <p className="ambio-sync__error" role="alert">{loadError}</p>}
    {staged.length > 0 && <section>
      <SectionLabel count={staged.length} tools={!readOnly && (
        <ToolButton icon="minus" label="Unstage all" disabled={busy !== null} onClick={() => void stage(staged.map(change => change.path), false)} />
      )}>Staged changes</SectionLabel>
      <ul className="ambio-scm-files" aria-label="Staged changes">{staged.map(change => row(change, true))}</ul>
    </section>}
    <SectionLabel count={unstaged.length || undefined} tools={!readOnly && unstaged.length > 0 ? (
      <ToolButton icon="plus" label="Stage all" disabled={busy !== null}
        onClick={() => void stage(unstaged.filter(change => !change.conflicted).map(change => change.path), true)} />
    ) : undefined}>Changes</SectionLabel>
    {unstaged.length > 0
      ? <ul className="ambio-scm-files" aria-label="Changes">{unstaged.map(change => row(change, false))}</ul>
      : !loadError && (
        <div className="ambio-scm__row ambio-sync__tree">
          <GitIcon name="clean" size={14} />
          <span>{!changes && uncommitted > 0 ? 'Reading changes…' : staged.length > 0 ? 'Everything else is committed' : 'No uncommitted changes'}</span>
        </div>
      )}
  </div>

  return <>
    {commitBox}
    {!repository && <>{!commitBox && action && <div className="ambio-scm-actions">{action}</div>}{between}</>}
    {fileList}
    {repository && <>{action && <div className="ambio-scm-actions">{action}</div>}{between}</>}
  </>
}
