import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useGraphStore } from '../store/graphStore'
import { entryFiles, isEmptyEntry, useHistoryStore } from '../store/historyStore'
import { conversationKey, useConversationPreferences } from '../store/conversationPreferences'
import { diffTabId, useSourcePreviewStore, type DiffRequest } from '../store/sourcePreviewStore'
import { buildDeltaReview, deltaHeadline, deltaWindow } from '../canvas/deltaReview.ts'
import { apiUndoArchitecture } from '../canvas/arcdApi.ts'
import { codeFitNoticeBody, openMakeCodeMatch } from '../canvas/codeFit.ts'
import { reviewMarkdown } from '../canvas/reviewMarkdown.ts'
import { raiseFailure, raiseNotice } from '../store/interruptionStore.ts'
import { lineCounts, type ChangedFile, type HistoryEntry } from '../../shared/changeHistory'
import type { DeltaClaim, DeltaSummary } from '../../shared/types'
import { Chevron } from './ui/Chevron'

/**
 * Review Changes: what changed in this checkout, newest first, each entry with
 * what it did to the map and to the code. Open it to look back; nothing in it
 * is waiting on you, and closing it changes nothing (DECISIONS 2026-11-17).
 *
 * The same panel floats over the Map and takes the Code workspace's sidebar,
 * so a map change and the lines behind it are one click apart.
 */

const OUTCOME_WORDS = { running: 'Working', stopped: 'Stopped', failed: 'Failed', interrupted: 'Cut off when Ambio closed' } as const
const STATUS_LETTERS = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' } as const
const STATUS_WORDS = { added: 'Added', modified: 'Changed', deleted: 'Deleted', renamed: 'Renamed' } as const

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

function dayLabel(at: number, now = new Date()): string {
  const day = new Date(at)
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const days = Math.round((start(now) - start(day)) / 86400000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return day.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
}

const entryTime = (entry: HistoryEntry) => entry.kind === 'conversation' ? entry.lastAt : entry.kind === 'commit' ? entry.at : Date.now()

function entryTitle(entry: HistoryEntry): string {
  if (entry.kind === 'conversation') return entry.title || 'Agent conversation'
  if (entry.kind === 'commit') return entry.subject || 'Commit'
  return 'Not committed yet'
}

/** Who and when, as a person says it. */
function entryOrigin(entry: HistoryEntry): string {
  if (entry.kind === 'conversation') return [entry.agent, entry.model, entry.turns > 1 ? `${entry.turns} turns` : '', clock(entry.lastAt)].filter(Boolean).join(', ')
  if (entry.kind === 'commit') return `Commit ${entry.id.slice(0, 7)} by ${entry.author}, ${clock(entry.at)}`
  if (!entry.since) return 'Since the repository was created'
  return `Since the last ${entry.afterTurn ? 'agent turn' : 'commit'}, ${dayLabel(entry.since).toLowerCase()} at ${clock(entry.since)}`
}

/** Evidence worth reading: the same line once, and nothing that only says there was nothing to compare with. */
function readableEvidence(claim: DeltaClaim) {
  const seen = new Set<string>()
  return [...(claim.realizationEvidence ?? []), ...claim.evidence].filter(item => {
    if (item.kind === 'realization.unknown') return false
    const key = `${item.label}\n${item.detail ?? ''}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function FileRow({ file, onOpen, active }: { file: ChangedFile; onOpen: () => void; active?: boolean }) {
  const name = file.path.split('/').pop() ?? file.path
  const folder = file.path.slice(0, file.path.length - name.length).replace(/\/$/, '')
  return <li>
    <button type="button" className="review-changes__file" onClick={onOpen} aria-current={active ? 'true' : undefined}
      title={`${STATUS_WORDS[file.status]}: ${file.previousPath ? `${file.previousPath} to ${file.path}` : file.path}`}>
      <span className="review-changes__status" data-status={file.status} aria-label={STATUS_WORDS[file.status]}>{STATUS_LETTERS[file.status]}</span>
      <span className="review-changes__file-name">{name}</span>
      {folder && <span className="review-changes__file-folder">{folder}</span>}
      {!file.binary && (file.additions > 0 || file.deletions > 0) && <span className="review-changes__lines">
        {file.additions > 0 && <span data-sign="add">+{file.additions}</span>}
        {file.deletions > 0 && <span data-sign="remove">−{file.deletions}</span>}
      </span>}
    </button>
  </li>
}

type UndoState = { status: 'working' | 'done' } | { status: 'error'; message: string }

function ClaimRow({ claim, active, onSelect, undo, onUndo, actionLabel }: {
  claim: DeltaClaim
  active: boolean
  onSelect: () => void
  undo?: UndoState
  onUndo: () => void
  actionLabel: string
}) {
  const [expanded, setExpanded] = useState(false)
  const evidence = readableEvidence(claim)
  return <li className="ambio-delta__claim" data-active={active || undefined} data-cycle={claim.createsCycle || undefined} aria-current={active ? 'true' : undefined}>
    <button type="button" className="ambio-delta__claim-head" onClick={onSelect} title={actionLabel}>
      <span className="ambio-delta__claim-title">
        {claim.createsCycle && <span className="ambio-delta__cycle">CYCLE</span>}
        {claim.title}
      </span>
      {!claim.internal && claim.subtitle && <span className="ambio-delta__claim-meta"><span>{claim.subtitle}</span></span>}
    </button>
    {!!claim.undoEventIds?.length && <div className="ambio-delta__undo-row">
      {undo?.status === 'done' ? <span className="ambio-delta__undone">Undone</span>
        : <button type="button" className="ambio-delta__undo" disabled={undo?.status === 'working'} onClick={onUndo}
          title="Put the map back the way it was before this change">{undo?.status === 'working' ? 'Undoing…' : 'Undo'}</button>}
      {undo?.status === 'error' && <span className="ambio-delta__undo-error" role="alert">{undo.message}</span>}
    </div>}
    {!!claim.codeFit?.length && undo?.status !== 'done' && <div className="ambio-delta__code-fit">
      <span>{codeFitNoticeBody(claim.codeFit)}</span>
      <button type="button" className="ambio-delta__undo" onClick={() => openMakeCodeMatch(claim.codeFit!)}
        title="Send an agent the work that makes the code agree with the map">Make the Code Match…</button>
    </div>}
    {evidence.length > 0 && <button type="button" className="ambio-delta__evidence-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <Chevron expanded={expanded} /> Evidence ({evidence.length})
    </button>}
    {expanded && <ul className="ambio-delta__evidence">{evidence.map((item, index) => <li key={`${claim.id}:${index}`}>
      <span className="ambio-delta__evidence-label">{item.label}</span>
      {item.detail && <span className="ambio-delta__evidence-detail">{item.detail}</span>}
    </li>)}</ul>}
  </li>
}

/** Most diffs one Code choice opens as tabs; the rest wait in the sidebar's list. */
const CODE_TABS = 8

function diffRequest(entry: HistoryEntry, file: ChangedFile, workspaceId: string): DiffRequest {
  const source = entry.kind === 'working' ? { kind: 'working' as const } : { kind: entry.kind, id: entry.id }
  const fileId = useGraphStore.getState().files.find(item => item.relPath.replace(/\\/g, '/') === file.path)?.id
  return { workspaceId, source, path: file.path, ...(file.previousPath ? { previousPath: file.previousPath } : {}), status: file.status, origin: entryOrigin(entry), ...(fileId ? { fileId } : {}) }
}

/** Open an entry's files as diff tabs in Code, the first one in front. */
function openCode(entry: HistoryEntry, files: ChangedFile[], workspaceId: string) {
  const preview = useSourcePreviewStore.getState()
  const requests = files.slice(0, CODE_TABS).map(file => diffRequest(entry, file, workspaceId))
  for (const request of requests) preview.openDiff(request)
  if (requests.length) preview.activate(diffTabId(requests[0]))
}

type Review = ReturnType<typeof buildDeltaReview>

function copyEntry(entry: HistoryEntry, map: DeltaSummary | undefined, review: Review, code: ChangedFile[] | 'loading' | 'error' | undefined) {
  const window_ = map ? deltaWindow(map.since, map.until) : ''
  const text = [
    `### ${entryTitle(entry)}`, '', entryOrigin(entry), '',
    ...(map && review.claims.length ? [reviewMarkdown({ headline: deltaHeadline(review), window: window_, claims: [...review.claims, ...review.internalClaims], sessions: review.sessionList, projectName: useGraphStore.getState().currentProject?.name }), ''] : []),
    ...(Array.isArray(code) && code.length ? ['**Files**', '', ...code.map(file => `- ${STATUS_WORDS[file.status]} \`${file.path}\`${file.binary ? '' : ` (+${file.additions} −${file.deletions})`}`)] : []),
  ].join('\n')
  const copied = globalThis.window.ambio?.copyText ? globalThis.window.ambio.copyText(text) : navigator.clipboard.writeText(text)
  void copied.then(() => raiseNotice('review-copied', 'Copied as Markdown'), error => raiseFailure('review-copied', "Couldn't copy these changes", String(error)))
}

function useReview(map: DeltaSummary | undefined): Review {
  const files = useGraphStore(state => state.files)
  const systems = useGraphStore(state => state.systems)
  const known = useMemo(() => new Set([...files.map(file => file.id), ...systems.map(system => system.id)]), [files, systems])
  return useMemo(() => buildDeltaReview(map ?? null, known), [map, known])
}

/** What an open entry offers: its map changes or its code, one at a time. */
function EntryChoices({ entry, map, gitRepo, inCode }: { entry: HistoryEntry; map: DeltaSummary | undefined; gitRepo: boolean; inCode: boolean }) {
  const { workspaceId, commitFiles, mapError, select, showDetail, loadCommitFiles } = useHistoryStore()
  const review = useReview(map)
  const code = entryFiles(entry, commitFiles)
  useEffect(() => { if (entry.kind === 'commit') void loadCommitFiles(entry.id) }, [entry, loadCommitFiles])

  const claimCount = review.claims.length
  const internalCount = review.internalClaims.length
  const mapLine = !map ? (mapError ? 'Unavailable right now' : 'Reading the map…')
    : claimCount ? `${claimCount} ${claimCount === 1 ? 'change' : 'changes'}`
      : internalCount ? `${internalCount} inside systems`
        : 'No changes to the architecture'
  const files = Array.isArray(code) ? code : []
  const lines = lineCounts(files)
  const noCopy = entry.kind === 'conversation' && !entry.before
  const codeLine = !gitRepo ? 'Not a Git repository'
    : code === 'loading' || code === undefined ? 'Reading the commit…'
      : code === 'error' ? "Couldn't read this commit's files"
        : noCopy ? 'No copy of the code was kept'
          : files.length === 0 ? 'No files changed'
            : <>{files.length} {files.length === 1 ? 'file' : 'files'}{!!(lines.additions || lines.deletions) && <> <span data-sign="add">+{lines.additions}</span> <span data-sign="remove">−{lines.deletions}</span></>}</>

  const openMap = () => {
    if (inCode) useSourcePreviewStore.getState().hide()
    select(entry.id)
    showDetail(entry.id, 'map')
  }
  const openFiles = () => {
    if (!workspaceId) return
    openCode(entry, files, workspaceId)
    showDetail(entry.id, 'code')
  }
  return <div className="review-changes__choices">
    <button type="button" className="review-changes__choice" disabled={!claimCount && !internalCount} onClick={openMap}>
      <span className="review-changes__choice-name">Map</span>
      <span className="review-changes__choice-line">{mapLine}</span>
      <Chevron />
    </button>
    <button type="button" className="review-changes__choice" disabled={!gitRepo || noCopy || files.length === 0} onClick={openFiles}>
      <span className="review-changes__choice-name">Code</span>
      <span className="review-changes__choice-line">{codeLine}</span>
      <Chevron />
    </button>
  </div>
}

/** One entry's map changes, each framed on the canvas when chosen. */
function MapDetail({ entry, map, inCode }: { entry: HistoryEntry; map: DeltaSummary | undefined; inCode: boolean }) {
  const claimId = useGraphStore(state => state.deltaClaimId)
  const { workspaceId, commitFiles, select } = useHistoryStore()
  const review = useReview(map)
  // With nothing but changes inside systems, those are what there is to see.
  const [showInternal, setShowInternal] = useState(!review.claims.length)
  const [undos, setUndos] = useState<Record<string, UndoState>>({})
  const claims = showInternal ? [...review.claims, ...review.internalClaims] : review.claims

  const undo = useCallback(async (claim: DeltaClaim) => {
    if (!workspaceId || !claim.undoEventIds?.length) return
    setUndos(current => ({ ...current, [claim.id]: { status: 'working' } }))
    try {
      await apiUndoArchitecture(workspaceId, claim.undoEventIds)
      setUndos(current => ({ ...current, [claim.id]: { status: 'done' } }))
    } catch (error) {
      setUndos(current => ({ ...current, [claim.id]: { status: 'error', message: `Can't undo: ${error instanceof Error ? error.message : String(error)}` } }))
    }
  }, [workspaceId])

  const showClaim = (claim: DeltaClaim) => {
    if (inCode) useSourcePreviewStore.getState().hide()
    select(entry.id, claim.id)
  }
  return <>
    {!claims.length && <p className="review-changes__quiet">No changes to the architecture.</p>}
    {claims.length > 0 && <ol className="ambio-delta__claims">{claims.map(claim => <ClaimRow key={claim.id} claim={claim}
      active={claim.id === claimId && !inCode} onSelect={() => showClaim(claim)} undo={undos[claim.id]} onUndo={() => void undo(claim)}
      actionLabel={inCode ? 'Show on Map' : 'Frame on the map'} />)}</ol>}
    {review.internalClaims.length > 0 && review.claims.length > 0 && <button type="button" className="ambio-delta__evidence-toggle" aria-pressed={showInternal} onClick={() => setShowInternal(!showInternal)}>
      <Chevron expanded={showInternal} /> Changes inside systems ({review.internalClaims.length})
    </button>}
    <div className="review-changes__entry-actions">
      <button type="button" className="ambio-delta__button" onClick={() => copyEntry(entry, map, review, entryFiles(entry, commitFiles))}>Copy as Markdown</button>
    </div>
  </>
}

/** One entry's files; the one in front in Code is marked, and any other opens on a click. */
function CodeDetail({ entry, map }: { entry: HistoryEntry; map: DeltaSummary | undefined }) {
  const { workspaceId, commitFiles } = useHistoryStore()
  const active = useSourcePreviewStore(state => state.visible ? state.active : null)
  const review = useReview(map)
  const code = entryFiles(entry, commitFiles)
  const files = Array.isArray(code) ? code : []
  return <>
    <ul className="review-changes__files">{files.map(file => {
      const request = workspaceId ? diffRequest(entry, file, workspaceId) : null
      return <FileRow key={file.path} file={file} active={!!request && active === diffTabId(request)}
        onOpen={() => { if (request) useSourcePreviewStore.getState().openDiff(request) }} />
    })}</ul>
    <div className="review-changes__entry-actions">
      <button type="button" className="ambio-delta__button" onClick={() => copyEntry(entry, map, review, code)}>Copy as Markdown</button>
    </div>
  </>
}

/** An entry's map or code half in the panel's place, with the way back to the list. */
function EntryDetail({ entry, side, map, inCode }: { entry: HistoryEntry; side: 'map' | 'code'; map: DeltaSummary | undefined; inCode: boolean }) {
  const back = useHistoryStore(state => state.back)
  return <div className="review-changes__detail" data-side={side}>
    <button type="button" className="review-changes__back" onClick={back}>
      <Chevron direction="left" /> All changes
    </button>
    <div className="review-changes__detail-head">
      <span className="review-changes__detail-side">{side === 'map' ? 'Map' : 'Code'}</span>
      <span className="review-changes__entry-title">{entryTitle(entry)}</span>
      <span className="review-changes__entry-meta"><span>{entryOrigin(entry)}</span></span>
    </div>
    {side === 'map' ? <MapDetail key={entry.id} entry={entry} map={map} inCode={inCode} /> : <CodeDetail entry={entry} map={map} />}
  </div>
}

/** A commit node on a line: what Git recorded, as against a conversation Ambio ran. */
function CommitMark() {
  return <svg className="review-changes__commit-mark" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <circle cx="7" cy="7" r="2.75" /><path d="M0.5 7h3.75M9.75 7h3.75" strokeLinecap="round" />
  </svg>
}

/** A commit's files once they have been read, however long that takes. */
function commitFilesWhenRead(commitId: string): Promise<ChangedFile[] | 'error'> {
  return new Promise(resolve => {
    let stop = () => {}
    const check = () => {
      const files = useHistoryStore.getState().commitFiles[commitId]
      if (Array.isArray(files) || files === 'error') { stop(); resolve(files) }
    }
    stop = useHistoryStore.subscribe(check)
    void useHistoryStore.getState().loadCommitFiles(commitId)
    check()
  })
}

/**
 * A commit is Git's record, and the map is not in Git, so a commit has code
 * and nothing else: it looks unlike a conversation and opens straight to its
 * files.
 */
function CommitRow({ entry, gitRepo }: { entry: Extract<HistoryEntry, { kind: 'commit' }>; gitRepo: boolean }) {
  const { workspaceId, loadCommitFiles, showDetail } = useHistoryStore()
  const files = useHistoryStore(state => state.commitFiles[entry.id])
  useEffect(() => { void loadCommitFiles(entry.id) }, [entry.id, loadCommitFiles])
  const read = Array.isArray(files) ? files : null
  const lines = read ? lineCounts(read) : null
  const open = async () => {
    if (!workspaceId) return
    const found = await commitFilesWhenRead(entry.id)
    if (Array.isArray(found)) openCode(entry, found, workspaceId)
    showDetail(entry.id, 'code')
  }
  return <li className="review-changes__entry review-changes__commit" data-kind="commit" data-history-entry={entry.id}>
    <button type="button" className="review-changes__entry-head" disabled={!gitRepo} onClick={() => void open()} title="Open this commit's files in Code">
      <CommitMark />
      <span className="review-changes__entry-text">
        <span className="review-changes__entry-title">{entryTitle(entry)}</span>
        <span className="review-changes__entry-meta">
          <span className="review-changes__hash">{entry.id.slice(0, 7)}</span>
          <span>{entry.author}, {clock(entry.at)}</span>
        </span>
        <span className="review-changes__entry-counts">
          {files === 'error' ? <span>Couldn't read its files</span>
            : read && <span>{read.length} {read.length === 1 ? 'file' : 'files'}{lines && (lines.additions || lines.deletions) ? <> <span data-sign="add">+{lines.additions}</span> <span data-sign="remove">−{lines.deletions}</span></> : null}</span>}
        </span>
      </span>
    </button>
  </li>
}

function EntryRow({ entry, map, expanded, onToggle, gitRepo, inCode, selected }: {
  entry: HistoryEntry
  selected: boolean
  map: DeltaSummary | undefined
  expanded: boolean
  onToggle: () => void
  gitRepo: boolean
  inCode: boolean
}) {
  const files = entry.kind === 'commit' ? undefined : entry.files
  const lines = files ? lineCounts(files) : null
  // Changes inside systems wait behind their own toggle, so they don't count here.
  const mapCount = map?.claims?.filter(claim => !claim.internal).length ?? 0
  const outcome = entry.kind === 'conversation' && entry.outcome !== 'completed' ? OUTCOME_WORDS[entry.outcome] : ''
  return <li className="review-changes__entry" data-kind={entry.kind} data-expanded={expanded || undefined}
    data-history-entry={entry.id} data-selected={selected || undefined}>
    <button type="button" className="review-changes__entry-head" aria-expanded={expanded} onClick={onToggle}>
      <Chevron expanded={expanded} />
      <span className="review-changes__entry-text">
        <span className="review-changes__entry-title">{entryTitle(entry)}</span>
        <span className="review-changes__entry-meta">
          <span>{entryOrigin(entry)}</span>
          {outcome && <span data-outcome={entry.kind === 'conversation' ? entry.outcome : undefined}>{outcome}</span>}
          {entry.kind === 'conversation' && entry.ownCheckout && <span>In its own worktree</span>}
        </span>
        <span className="review-changes__entry-counts">
          {files && files.length > 0 && <span>{files.length} {files.length === 1 ? 'file' : 'files'}{lines && (lines.additions || lines.deletions) ? <> <span data-sign="add">+{lines.additions}</span> <span data-sign="remove">−{lines.deletions}</span></> : null}</span>}
          {mapCount > 0 && <span>{mapCount} map {mapCount === 1 ? 'change' : 'changes'}</span>}
        </span>
      </span>
    </button>
    {expanded && <EntryChoices entry={entry} map={map} gitRepo={gitRepo} inCode={inCode} />}
  </li>
}

export function ReviewChangesPanel({ placement }: { placement: 'map' | 'code' }) {
  const { open, loading, error, list, maps, selected, select, close, load, workspaceId, detail, back } = useHistoryStore()
  const codeVisible = useSourcePreviewStore(state => state.visible)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const inCode = placement === 'code'
  const shown = open && (inCode ? codeVisible : !codeVisible)
  // A conversation the person renamed is called by their name here too.
  const renamed = useConversationPreferences(state => state.items)
  const entries = useMemo(() => (list?.entries ?? []).filter(entry => !isEmptyEntry(entry, maps[entry.id])).map(entry => {
    const title = entry.kind === 'conversation' && workspaceId ? renamed[conversationKey(workspaceId, entry.id)]?.title : undefined
    return title ? { ...entry, title } : entry
  }), [list, maps, renamed, workspaceId])
  const groups = useMemo(() => {
    const byDay: Array<{ label: string; entries: HistoryEntry[] }> = []
    for (const entry of entries) {
      const label = entry.kind === 'working' ? 'Now' : dayLabel(entryTime(entry))
      const last = byDay[byDay.length - 1]
      if (last?.label === label) last.entries.push(entry)
      else byDay.push({ label, entries: [entry] })
    }
    return byDay
  }, [entries])
  const detailEntry = detail ? entries.find(entry => entry.id === detail.entryId) : undefined
  // Conversations and uncommitted work open in place; a commit opens its files instead.
  const openable = useMemo(() => entries.filter(entry => entry.kind !== 'commit'), [entries])

  // The newest entry opens with the panel, once: usually the conversation just worked in.
  // After that, what is open is the person's choice, closing the last one included.
  const opened = useRef(false)
  useEffect(() => {
    if (!shown || opened.current || !openable.length) return
    opened.current = true
    setExpanded(new Set([openable[0].id]))
    if (!inCode && !selected) select(openable[0].id)
  }, [shown, openable, inCode, selected, select])
  useEffect(() => { if (!open) { opened.current = false; setExpanded(new Set()) } }, [open])

  // j / k move between entries on the Map, as they moved between changes before.
  useEffect(() => {
    if (!shown || inCode) return
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      if (event.key === 'Escape') { if (detail) back(); else close(); return }
      if (detail || (event.key !== 'j' && event.key !== 'k')) return
      const index = openable.findIndex(entry => entry.id === selected)
      const next = openable[Math.max(0, Math.min(openable.length - 1, index + (event.key === 'j' ? 1 : -1)))]
      if (!next) return
      event.preventDefault()
      setExpanded(current => new Set(current).add(next.id))
      select(next.id)
      document.querySelector(`[data-history-entry="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [shown, inCode, openable, selected, select, close, detail, back])

  if (!shown) return null
  const toggle = (entry: HistoryEntry) => {
    const opening = !expanded.has(entry.id)
    setExpanded(current => {
      const next = new Set(current)
      if (opening) next.add(entry.id)
      else next.delete(entry.id)
      return next
    })
    if (opening && !inCode) select(entry.id)
  }

  return <aside className={`review-changes ${inCode ? 'review-changes--code' : 'ambio-delta ambio-delta--panel'}`} aria-label="Review Changes">
    <header className="ambio-delta__header">
      <h2>Review Changes</h2>
      <button type="button" className="ambio-delta__close" aria-label="Close Review Changes" onClick={close}>×</button>
    </header>
    <div className="ambio-delta__body">
      {error && <div className="review-changes__problem" role="alert">
        <p>{error}</p>
        <button type="button" className="ambio-delta__button" onClick={() => { if (workspaceId) void load(workspaceId) }}>Try again</button>
      </div>}
      {!error && !list && loading && <p className="ambio-delta__empty">Reading the history…</p>}
      {!error && list && !entries.length && <p className="ambio-delta__empty">Nothing has changed here yet. Each agent conversation that changes something, and each commit, shows up here.</p>}
      {detailEntry && detail ? <EntryDetail entry={detailEntry} side={detail.side} map={maps[detailEntry.id]} inCode={inCode} />
        : groups.map(group => <section key={group.label} className="review-changes__day" aria-label={group.label}>
        <h3>{group.label}</h3>
        <ol>{group.entries.map(entry => entry.kind === 'commit' ? <CommitRow key={entry.id} entry={entry} gitRepo={list?.git ?? false} />
          : <EntryRow key={entry.id} entry={entry} map={maps[entry.id]} expanded={expanded.has(entry.id)}
            onToggle={() => toggle(entry)} gitRepo={list?.git ?? false} inCode={inCode} selected={entry.id === selected && !inCode} />)}</ol>
      </section>)}
    </div>
  </aside>
}
