import React from 'react'
import { createPortal } from 'react-dom'
import { unifiedMergeView } from '@codemirror/merge'
import { Compartment, EditorState, type Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { openSearchPanel } from '@codemirror/search'
import { selectAll } from '@codemirror/commands'
import { apiGetCommittedSource, apiGetFileSource, apiSaveFileSource, type FileSource } from '../canvas/arcdApi'
import { fetchFileSymbols } from '../canvas/symbolCache'
import { useShowOnMap } from '../canvas/useShowOnMap'
import { useGraphStore } from '../store/graphStore'
import { useSourcePreviewStore, type SourcePreviewRequest } from '../store/sourcePreviewStore'
import { ago, baselineText, chunkAt, revertSpec, setBaseline } from './sourceChanges'
import { ContextMenu, type ContextMenuEntry } from './ContextMenu'
import { codeReference } from './inboxModel'
import { detectIndent, languageFor, languageName, nameAt, pointedAt, replaceWithin, revealLine, sourceEditorState } from './sourceEditor'
import { definitionInFile, enclosingSymbols, outlineField, outlineFromSymbols, setOutline, type OutlineSymbol } from './sourceOutline'
import { resolveSymbol } from './symbolLookup'
import { NotePreview } from './NotePreview'
import { useSheetStore, type SheetAnnotation, type SheetLayerData } from '../store/sheetStore'
import { SourceExplorer } from './SourceExplorer'
import { HistoryDiff } from './HistoryDiff'
import { ReviewChangesPanel } from './ReviewChangesPanel'
import { useHistoryStore } from '../store/historyStore'
import { ErrorBoundary } from './ErrorBoundary'
import { SourceTabs } from './SourceTabs'
import { Chevron } from './ui/Chevron'
import { editorPathKey, MAX_EDITOR_FILE_BYTES, STANDALONE_EDITOR, type EditorFile, type SaveSourceResult } from '../../shared/editorFiles'

interface SourcePreviewDialogProps {
  fileId: string
  workspaceId: string
  diskFile?: EditorFile
  /** A symbol (with its kind), or a plain line range someone pointed at (without). */
  symbol: { name: string; kind?: string; lineStart: number; lineEnd?: number; wholeFile?: boolean }
  tabId: string
  /** The tab in front: the others stay mounted, hidden, so their edits, undo and scroll survive. */
  active: boolean
  /** Changes each time this file is opened, so the editor shows the lines again. */
  openedAt: number
}

/** Larger files open read-only; archd refuses to save them from Ambio. */
const MAX_EDITABLE = MAX_EDITOR_FILE_BYTES

/** The lines to highlight and open at; none when the file itself was opened. */
function highlightedRange(symbol: SourcePreviewDialogProps['symbol']): { start: number; end: number } | null {
  if (symbol.wholeFile) return null
  const start = Math.max(1, symbol.lineStart)
  const kind = symbol.kind?.toLowerCase()
  const spansDefinition = !kind || kind === 'function' || kind === 'method' || kind === 'class' ||
    kind === 'interface' || kind === 'type'
  return { start, end: spansDefinition ? Math.max(start, symbol.lineEnd ?? start) : start }
}

/** The app-wide editor. Inactive panels stay mounted to keep their edits and scroll. */
export const SourcePreviewHost = React.memo(function SourcePreviewHost({ layers, onOpenNote, canShowFileOnMap }: {
  layers: SheetLayerData[]
  onOpenNote: (note: SheetAnnotation) => void
  canShowFileOnMap: (id: string) => boolean
}) {
  const tabs = useSourcePreviewStore(state => state.tabs)
  const workspaceId = useSourcePreviewStore(state => state.workspaceId)
  const activeId = useSourcePreviewStore(state => state.active)
  const visible = useSourcePreviewStore(state => state.visible)
  const historyOpen = useHistoryStore(state => state.open)
  const active = tabs.find(tab => tab.id === activeId)
  const store = useSourcePreviewStore.getState()
  const [host, setHost] = React.useState<HTMLElement | null>(null)
  React.useLayoutEffect(() => { setHost(document.getElementById('ambio-code-workspace')) }, [])
  React.useEffect(() => {
    if (!visible) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return
      // Tab cycling belongs to the editor, never a terminal or chat input.
      const target = event.target as HTMLElement | null
      if (!target?.closest('.source-preview-dialog') || !event.ctrlKey) return
      const next = event.key === 'Tab' ? (event.shiftKey ? -1 : 1)
        : event.key === 'PageDown' ? 1 : event.key === 'PageUp' ? -1 : 0
      if (next) {
        event.preventDefault()
        store.cycle(next)
        if (target.matches('[role="tab"]') && target.closest('.source-preview-tabs')) {
          document.getElementById(`editor-tab-${useSourcePreviewStore.getState().active}`)?.focus({ preventScroll: true })
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [visible, store.cycle])
  if (!host || !workspaceId || (!active && !visible)) return null
  const label = !active ? 'Code editor' : active.kind === 'note' ? 'Sticky note'
    : active.kind === 'diff' ? `Changes to ${active.request.path}`
      : `${active.request.name} in ${active.path ?? active.request.fileId}`
  const activeEntryId = !active ? null : active.kind === 'note' ? `note:${active.request.noteId}`
    : active.kind === 'diff' ? active.request.fileId ?? null : active.request.fileId
  const standalone = workspaceId === STANDALONE_EDITOR
  return createPortal(
    <ErrorBoundary resetKey={workspaceId} leave={{ label: standalone ? 'Back to projects' : 'Back to map', onLeave: store.hide }}>
      <section className="source-preview-dialog nodrag nopan nowheel" role="region" aria-label={label}
        hidden={!visible} onPointerDown={event => event.stopPropagation()}
        onWheel={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Delete' || event.key === 'Backspace') event.stopPropagation()
        }}>
        {/* Review Changes takes the sidebar while it is open; the explorer comes back when it closes. */}
        {!standalone && (historyOpen ? <ReviewChangesPanel placement="code" />
          : <SourceExplorer key={workspaceId} workspaceId={workspaceId} activeId={activeEntryId}
            activeFile={active?.kind === 'file' ? active.request.diskFile : undefined}
            layers={layers} onOpenNote={onOpenNote} canShowFileOnMap={canShowFileOnMap} />)}
        <div className="source-preview-workspace">
          <SourceTabs />
          {!active && !standalone && <div className="source-preview-empty">
            <p>Choose a file, document or note from the sidebar.</p>
          </div>}
          {tabs.map(tab => {
            const selected = tab.id === activeId
            return <div key={tab.id} className="source-preview-panel" role="tabpanel"
              id={`editor-panel-${tab.id}`} aria-labelledby={`editor-tab-${tab.id}`} hidden={!selected}>
              {tab.kind === 'note' ? <NotePreview request={tab.request} tabId={tab.id} active={visible && selected} />
                : tab.kind === 'diff' ? <HistoryDiff request={tab.request} active={visible && selected} />
                : <SourcePreviewDialog tabId={tab.id} active={visible && selected} openedAt={tab.openedAt}
                  fileId={tab.request.fileId} diskFile={tab.request.diskFile} workspaceId={tab.request.workspaceId} symbol={tab.request} />}
            </div>
          })}
        </div>
      </section>
    </ErrorBoundary>,
    host,
  )
})

function displayError(error: unknown): string {
  if (!(error instanceof Error)) return 'Unable to load this source file.'
  try {
    const payload = JSON.parse(error.message) as { error?: string }
    return payload.error || error.message
  } catch {
    return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  }
}

/** Unsaved edits, kept so a crash, reload or quit does not lose them. */
interface Draft { content: string; baseHash: string; savedAt: number }
const draftKey = (workspaceId: string, fileId: string) => `ambio.sourceDraft.${workspaceId}.${fileId}`
function readDraft(key: string): Draft | null {
  try {
    const draft = JSON.parse(localStorage.getItem(key) ?? 'null') as Draft | null
    return draft && typeof draft.content === 'string' && typeof draft.baseHash === 'string' ? draft : null
  } catch { return null }
}
function writeDraft(key: string, draft: Draft | null) {
  try {
    if (draft) localStorage.setItem(key, JSON.stringify(draft))
    else localStorage.removeItem(key)
  } catch { /* storage full or refused: the draft lives only in the editor */ }
}

type SaveStatus = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'failed'; message: string }
/** The file on disk differs from what the editor is based on: found by a refused save, or by watching. */
interface Conflict { current: FileSource; onSave: boolean }

/**
 * A project file in an editor, opened at the lines someone pointed at. Edits
 * save with Ctrl+S (or Save) only over the version they were made against.
 * When an agent or another editor changes the file, an untouched editor
 * reloads it; one with edits says so at once and shows the differences.
 */
/** A loaded file always names its path: the map's, or its id, when the response leaves it out. */
function withPath(source: FileSource, fileId: string): FileSource {
  const relPath = source.relPath || useGraphStore.getState().files.find(file => file.id === fileId)?.relPath || fileId || ''
  return { ...source, relPath: relPath.replace(/\\/g, '/') }
}

export function SourcePreviewDialog({ fileId, workspaceId, diskFile, symbol, tabId, active, openedAt }: SourcePreviewDialogProps) {
  const [source, setSource] = React.useState<FileSource | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [dirty, setDirty] = React.useState(false)
  const [status, setStatus] = React.useState<SaveStatus>({ kind: 'idle' })
  const [conflict, setConflict] = React.useState<Conflict | null>(null)
  const [showDiff, setShowDiff] = React.useState(false)
  /** What to do once the person has decided about unsaved changes. */
  const [leaving, setLeaving] = React.useState<{ then: () => void } | null>(null)
  const [draftOffer, setDraftOffer] = React.useState<Draft | null>(null)
  const [notice, setNotice] = React.useState('')
  const [cursor, setCursor] = React.useState({ line: 1, column: 1, selected: 0, crumbs: [] as OutlineSymbol[] })
  const hostRef = React.useRef<HTMLDivElement | null>(null)
  const viewRef = React.useRef<EditorView | null>(null)
  /** The version on disk the editor's text is based on. */
  const baseRef = React.useRef<{ hash: string; text: Text | null }>({ hash: '', text: null })
  const dirtyRef = React.useRef(false)
  dirtyRef.current = dirty
  const slots = React.useMemo(() => ({ language: new Compartment(), readOnly: new Compartment(), diff: new Compartment(), target: new Compartment() }), [])
  const { wholeFile, lineStart, lineEnd, kind } = symbol
  const range = React.useMemo(() => highlightedRange({ name: '', wholeFile, lineStart, lineEnd, kind }), [wholeFile, lineStart, lineEnd, kind])
  const editable = !!source && source.editable && source.content.length <= MAX_EDITABLE
  const storageKey = draftKey(diskFile?.kind === 'standalone' ? STANDALONE_EDITOR : workspaceId, fileId)
  const showOnMap = useShowOnMap()
  const history = useSourcePreviewStore(state => state.history)
  const diskPath = diskFile?.kind === 'project' ? editorPathKey(diskFile.path) : null
  const fileRecord = useGraphStore(state => state.files.find(file => file.id === fileId || diskPath && editorPathKey(file.path) === diskPath))
  const indexedFileId = diskFile ? fileRecord?.id : fileId
  const readSource = React.useCallback((signal?: AbortSignal) => diskFile
    ? window.ambio.readEditorFile(workspaceId, diskFile)
    : apiGetFileSource(fileId, workspaceId, signal), [diskFile, fileId, workspaceId])

  React.useEffect(() => {
    const controller = new AbortController()
    setSource(null)
    setError(null)
    void readSource(controller.signal)
      .then(loaded => { if (!controller.signal.aborted) setSource(withPath(loaded, fileId)) })
      .catch(fetchError => {
        if (!controller.signal.aborted) setError(displayError(fetchError))
      })
    return () => controller.abort()
  }, [fileId, readSource])

  const say = React.useCallback((text: string) => {
    setNotice(text)
    window.setTimeout(() => setNotice(current => current === text ? '' : current), 4000)
  }, [])

  /** The comparison with the last commit, and the outline, for the text as it is now. */
  const refreshContext = React.useCallback((view: EditorView, isCurrent: () => boolean) => {
    if (!indexedFileId) return
    void apiGetCommittedSource(indexedFileId, workspaceId).then(committed => {
      if (!isCurrent() || !committed.repository) return
      const text = baselineText(committed.tracked ? committed.content : '', view.state.lineBreak)
      view.dispatch({ effects: setBaseline.of({ text, tracked: committed.tracked, authors: committed.authors ?? [] }) })
    }).catch(() => { /* The editor can still open when Git is unavailable. */ })
    void fetchFileSymbols(workspaceId, indexedFileId).then(rows => {
      if (isCurrent()) view.dispatch({ effects: setOutline.of(outlineFromSymbols(view.state.doc, rows)) })
    }).catch(() => { /* Definition lookup still works across the project. */ })
  }, [indexedFileId, workspaceId])

  const save = React.useCallback(async (baseHash?: string): Promise<boolean> => {
    const view = viewRef.current
    if (!view || !editable) return false
    const text = view.state.doc
    // Nothing to write: Ctrl+S on an unchanged file is not a save.
    if (!baseHash && baseRef.current.text && text.eq(baseRef.current.text)) return true
    setStatus({ kind: 'saving' })
    // sliceDoc joins lines with the file's own separator; doc.toString() would turn CRLF into LF.
    const hash = baseHash ?? baseRef.current.hash
    let result: SaveSourceResult
    try {
      result = diskFile
        ? await window.ambio.saveEditorFile(workspaceId, diskFile, view.state.sliceDoc(), hash)
        : await apiSaveFileSource(fileId, workspaceId, view.state.sliceDoc(), hash)
    } catch (error) { result = { status: 'failed', error: displayError(error) } }
    if (result.status === 'saved') {
      baseRef.current = { hash: result.source.hash, text }
      // Typing during the save leaves those keystrokes unsaved.
      const stillDirty = !view.state.doc.eq(text)
      setDirty(stillDirty)
      writeDraft(storageKey, stillDirty ? { content: view.state.sliceDoc(), baseHash: result.source.hash, savedAt: Date.now() } : null)
      setConflict(null)
      setShowDiff(false)
      setStatus({ kind: 'saved' })
      return true
    }
    if (result.status === 'conflict') {
      setConflict({ current: result.current, onSave: true })
      setStatus({ kind: 'idle' })
      return false
    }
    setStatus({ kind: 'failed', message: result.error })
    return false
  }, [diskFile, editable, fileId, workspaceId, storageKey])
  const saveRef = React.useRef(save)
  saveRef.current = save

  /** Step aside, keeping the tabs and their edits for the next time a file opens. */
  const stepAside = React.useCallback((then?: () => void) => {
    useSourcePreviewStore.getState().hide()
    then?.()
  }, [])

  // The store asks this tab to close: with unsaved changes, the person decides here.
  const closing = useSourcePreviewStore(state => state.closing?.tabId === tabId ? state.closing : null)
  React.useEffect(() => {
    if (closing) setLeaving({ then: () => useSourcePreviewStore.getState().closeTab(tabId) })
  }, [closing, tabId])
  React.useEffect(() => { useSourcePreviewStore.getState().setDirty(tabId, dirty) }, [tabId, dirty])
  const loadedPath = source?.relPath
  React.useEffect(() => { if (loadedPath) useSourcePreviewStore.getState().setPath(tabId, loadedPath) }, [tabId, loadedPath])

  /** This file at a position, for Back to return to. */
  const here = (position: number): SourcePreviewRequest => {
    const line = viewRef.current ? viewRef.current.state.doc.lineAt(position).number : range?.start ?? 1
    return { fileId, diskFile, workspaceId, name: source?.relPath ?? symbol.name, lineStart: line, lineEnd: line }
  }

  const goTo = (position: number) => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center' }) })
    view.focus()
  }

  /** Ctrl+click or F12: this file's own definition first, then the one definition in the project. */
  const openDefinition = async (name: string, position: number) => {
    const view = viewRef.current
    if (!view || !source) return
    const local = definitionInFile(view.state.field(outlineField), name, position, view.state.doc)
    if (local) {
      if (view.state.doc.lineAt(local.from).number === view.state.doc.lineAt(position).number) say(`This is where ${name} is defined.`)
      else goTo(local.from)
      return
    }
    if (diskFile?.kind === 'standalone') { say(`No definition of ${name} found in this file.`); return }
    const paths = new Set(useGraphStore.getState().files.map(file => file.relPath.replace(/\\/g, '/')))
    const root = useGraphStore.getState().currentProject?.rootPath
    const found = await resolveSymbol(workspaceId, name, { nearby: [source.relPath], message: [] }, paths, root, true)
    if (!found) { say(`No single definition of ${name} found in the project.`); return }
    if (found.fileId === indexedFileId) { goTo(view.state.doc.line(Math.min(found.lineStart, view.state.doc.lines)).from); return }
    const from = here(position)
    useSourcePreviewStore.getState().follow({ fileId: found.fileId, workspaceId, name: found.name, kind: found.kind, lineStart: found.lineStart, lineEnd: found.lineEnd }, from)
  }
  const definitionRef = React.useRef(openDefinition)
  definitionRef.current = openDefinition

  /**
   * Attach what is in front of the person to a message for the agent, as a
   * chip beside it (like a file or sheet), leaving the text for their
   * question: the selected lines, else the lines this viewer was opened at,
   * else the file itself.
   */
  const attachedLines = (state: EditorState) => {
    const selection = state.selection.main
    return !selection.empty
      ? { start: state.doc.lineAt(selection.from).number, end: state.doc.lineAt(selection.to === selection.from ? selection.to : selection.to - 1).number }
      : range ? { start: Math.min(range.start, state.doc.lines), end: Math.min(range.end, state.doc.lines) } : undefined
  }
  const askAgent = () => {
    const view = viewRef.current
    if (!view || !source || !indexedFileId) return
    const lines = attachedLines(view.state)
    window.dispatchEvent(new CustomEvent('ambio:open-agent-dispatch', { detail: { code: [codeReference(indexedFileId, source.relPath, lines)] } }))
  }
  const askRef = React.useRef(askAgent)
  askRef.current = askAgent

  const [menu, setMenu] = React.useState<{ x: number; y: number; entries: ContextMenuEntry[] } | null>(null)
  const closeMenu = React.useCallback(() => setMenu(null), [])
  /**
   * Right-click: the usual editing commands, and this viewer's own. A click
   * outside the selection moves the cursor there first, as editors do.
   */
  const openMenu = (event: React.MouseEvent) => {
    const view = viewRef.current
    if (!view || !source) return
    event.preventDefault()
    const at = view.posAtCoords({ x: event.clientX, y: event.clientY })
    const before = view.state.selection.main
    if (at !== null && (at < before.from || at > before.to)) view.dispatch({ selection: { anchor: at } })
    const { state } = view
    const position = at ?? state.selection.main.head
    const selected = !state.selection.main.empty
    const writable = !state.readOnly
    const name = nameAt(state, position)
    const change = chunkAt(state, position)
    const mod = window.ambio?.platform === 'darwin' ? '⌘' : 'Ctrl+'
    const lines = attachedLines(state)
    const reference = lines ? `${source.relPath}:${lines.start === lines.end ? lines.start : `${lines.start}-${lines.end}`}` : source.relPath
    const copy = (text: string) => { if (window.ambio?.copyText) void window.ambio.copyText(text); else void navigator.clipboard?.writeText(text) }
    const selectedText = () => state.selection.ranges.map(part => state.sliceDoc(part.from, part.to)).join(state.lineBreak)
    view.focus()
    setMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        { label: name ? `Go to Definition of ${name}` : 'Go to Definition', shortcut: 'F12', disabled: !name, run: () => { if (name) void openDefinition(name, position) } },
        ...(indexedFileId ? [{ label: 'Ask Agent About This', shortcut: `${mod}I`, run: askAgent }] : []),
        { label: 'Save', shortcut: `${mod}S`, disabled: !editable || !dirty || status.kind === 'saving', run: () => { void save() } },
        'separator',
        { label: 'Cut', shortcut: `${mod}X`, disabled: !selected || !writable, run: () => {
          copy(selectedText())
          view.dispatch(view.state.replaceSelection(''), { userEvent: 'delete.cut' })
          view.focus()
        } },
        { label: 'Copy', shortcut: `${mod}C`, disabled: !selected, run: () => { copy(selectedText()); view.focus() } },
        { label: 'Paste', shortcut: `${mod}V`, disabled: !writable || !window.ambio?.pasteIntoFocus, run: () => { view.focus(); void window.ambio?.pasteIntoFocus() } },
        { label: 'Select All', shortcut: `${mod}A`, run: () => { selectAll(view); view.focus() } },
        'separator',
        { label: 'Find', shortcut: `${mod}F`, run: () => { openSearchPanel(view) } },
        { label: lines ? `Copy Reference (${reference.split('/').pop()})` : 'Copy Path', run: () => { copy(reference); say(`Copied ${reference}`); view.focus() } },
        ...(change && writable ? [{ label: 'Revert This Change', run: () => {
          const spec = revertSpec(view.state, change)
          if (spec) view.dispatch(spec)
          view.focus()
        } }] : []),
        ...(fileRecord ? ['separator' as const, { label: 'Show on Map', run: () => stepAside(() => showOnMap(fileRecord.id)) }] : []),
      ],
    })
  }

  /**
   * Show the file as it is on disk and make that the version edits are based
   * on. The base is set before the change lands, so the reload itself never
   * counts as an unsaved edit.
   */
  function adoptDiskVersion(view: EditorView, disk: FileSource) {
    const transaction = view.state.update(replaceWithin(view.state, disk.content))
    baseRef.current = { hash: disk.hash, text: transaction.state.doc }
    view.dispatch(transaction)
  }

  const draftTimer = React.useRef(0)
  function flushDraft(view: EditorView) {
    if (!draftTimer.current) return
    window.clearTimeout(draftTimer.current)
    draftTimer.current = 0
    const { hash, text } = baseRef.current
    writeDraft(storageKey, text && !view.state.doc.eq(text) ? { content: view.state.sliceDoc(), baseHash: hash, savedAt: Date.now() } : null)
  }
  const onChange = (state: EditorState) => {
    const changed = !state.doc.eq(baseRef.current.text!)
    setDirty(changed)
    window.clearTimeout(draftTimer.current)
    draftTimer.current = window.setTimeout(() => {
      if (viewRef.current) flushDraft(viewRef.current)
    }, 600)
  }
  const onChangeRef = React.useRef(onChange)
  onChangeRef.current = onChange

  // The editor is made once, from the version first loaded; saves and reloads keep it.
  const opened = source !== null
  React.useEffect(() => {
    const host = hostRef.current
    if (!opened || !host || !source) return
    baseRef.current = { hash: source.hash, text: null }
    const report = (state: EditorState) => {
      const head = state.selection.main.head
      const line = state.doc.lineAt(head)
      setCursor({
        line: line.number,
        column: head - line.from + 1,
        selected: state.selection.ranges.reduce((total, part) => total + part.to - part.from, 0),
        crumbs: enclosingSymbols(state.field(outlineField), head),
      })
    }
    const view = new EditorView({
      parent: host,
      state: sourceEditorState({
        content: source.content,
        range: null,
        dynamic: [
          slots.target.of(pointedAt(range)),
          slots.language.of([]),
          slots.readOnly.of([EditorState.readOnly.of(!editable)]),
          slots.diff.of([]),
          // The outline arrives after the editor; the breadcrumb follows it.
          EditorView.updateListener.of(update => { if (update.transactions.some(tr => tr.effects.some(effect => effect.is(setOutline)))) report(update.state) }),
        ],
        onSave: () => { void saveRef.current(); return true },
        onAsk: () => { askRef.current(); return true },
        onChange: state => onChangeRef.current(state),
        onCursor: report,
        onDefinition: (name, position) => { void definitionRef.current(name, position) },
      }),
    })
    baseRef.current.text = view.state.doc
    viewRef.current = view
    if (range) revealLine(view, range.start)
    let current = true
    if (!diskFile) refreshContext(view, () => current)
    const draft = readDraft(storageKey)
    if (draft && draft.content !== source.content && editable) setDraftOffer(draft)
    else if (draft) writeDraft(storageKey, null)
    return () => {
      current = false
      flushDraft(view)
      view.destroy()
      viewRef.current = null
    }
    // Only a newly opened file makes a new editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened])

  // A disk tab can open while the project is indexing. Add the map's context
  // when its file record arrives, keeping the same editor instance and buffer.
  React.useEffect(() => {
    const view = viewRef.current
    if (!diskFile || !opened || !view) return
    let current = true
    refreshContext(view, () => current)
    return () => { current = false }
  }, [diskFile, opened, refreshContext])

  const languagePath = source?.relPath
  const indexedLanguage = source?.language
  React.useEffect(() => {
    const view = viewRef.current
    if (!view || !languagePath) return
    let current = true
    void languageFor(languagePath, indexedLanguage).then(language => {
      if (current) view.dispatch({ effects: slots.language.reconfigure(language) })
    })
    return () => { current = false }
  }, [languagePath, indexedLanguage, slots])

  // Opened again (a chip, a search result, Back): show the new lines in this tab, keeping its edits.
  const firstOpen = React.useRef(openedAt)
  React.useEffect(() => {
    const view = viewRef.current
    if (!view || openedAt === firstOpen.current) return
    firstOpen.current = openedAt
    view.dispatch({ effects: slots.target.reconfigure(pointedAt(range)) })
    if (range) revealLine(view, range.start)
  }, [openedAt, range, slots])

  // New and returning editors measure and take the keyboard. Tab-strip
  // navigation keeps its roving focus on the selected tab instead.
  React.useEffect(() => {
    const view = viewRef.current
    if (!active || !view) return
    view.requestMeasure()
    const focused = document.activeElement
    if (focused?.matches('[role="tab"]') && focused.closest('.source-preview-tabs')) return
    view.focus()
  }, [active, opened])

  // The watcher reindexed this file: an agent or another editor wrote it.
  const lastRecord = React.useRef(fileRecord)
  React.useEffect(() => {
    if (!diskFile && lastRecord.current === fileRecord) return
    lastRecord.current = fileRecord
    const view = viewRef.current
    if (!view || (diskFile ? !active : !fileRecord)) return
    let current = true
    let pending = false
    const refresh = async () => {
      if (pending) return
      pending = true
      try {
        const disk = withPath(await readSource(), fileId)
        if (!current || disk.hash === baseRef.current.hash) return
        if (dirtyRef.current) {
          setConflict({ current: disk, onSave: false })
          return
        }
        adoptDiskVersion(view, disk)
        setSource(disk)
        say(`${disk.relPath} changed on disk; showing it now.`)
        refreshContext(view, () => current)
      } catch { /* The save check still guards against overwriting it. */ }
      finally { pending = false }
    }
    void refresh()
    const timer = diskFile ? window.setInterval(() => { if (document.hasFocus()) void refresh() }, 2500) : undefined
    if (diskFile) window.addEventListener('focus', refresh)
    return () => {
      current = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [active, diskFile, fileRecord, fileId, opened, readSource, refreshContext, say])

  React.useEffect(() => {
    viewRef.current?.dispatch({ effects: slots.diff.reconfigure(showDiff && conflict ? unifiedMergeView({ original: conflict.current.content, mergeControls: false, gutter: true }) : []) })
  }, [showDiff, conflict, slots])

  const takeDiskVersion = () => {
    const view = viewRef.current
    if (!view || !conflict) return
    adoptDiskVersion(view, conflict.current)
    writeDraft(storageKey, null)
    setSource(conflict.current)
    setDirty(false)
    setConflict(null)
    setShowDiff(false)
    setStatus({ kind: 'idle' })
  }

  const restoreDraft = () => {
    const view = viewRef.current
    if (!view || !draftOffer) return
    // The person's own edits: marked as theirs, saved over the version they were made against.
    view.dispatch({ ...replaceWithin(view.state, draftOffer.content), userEvent: 'input.restore' })
    baseRef.current = { ...baseRef.current, hash: draftOffer.baseHash }
    setDraftOffer(null)
  }

  const keepEditing = () => {
    setLeaving(null)
    useSourcePreviewStore.getState().cancelClose()
    viewRef.current?.focus()
  }

  const finishLeaving = (then: () => void) => {
    window.clearTimeout(draftTimer.current)
    draftTimer.current = 0
    writeDraft(storageKey, null)
    setLeaving(null)
    then()
  }

  const title = source?.relPath ?? fileId
  const indent = React.useMemo(() => source ? detectIndent(source.content).label : '', [source])
  const statusText = !source ? ''
    : !source.editable ? 'read-only: not UTF-8 text'
      : !editable ? 'read-only: too large to edit here'
        : status.kind === 'saving' ? 'saving…'
          : status.kind === 'failed' ? `not saved: ${status.message}`
            : status.kind === 'saved' && !dirty ? 'saved' : ''

  const currentSymbol = cursor.crumbs.at(-1)

  return <>
        {draftOffer && !conflict && (
          <div className="source-preview-bar" role="alert">
            <span>You have unsaved changes to {title} from {ago(draftOffer.savedAt)}{draftOffer.baseHash !== source?.hash ? '; the file has changed since, so saving them will show the differences first' : ''}.</span>
            <button type="button" className="source-preview-button" onClick={restoreDraft}>Restore them</button>
            <button type="button" className="source-preview-button" onClick={() => { writeDraft(storageKey, null); setDraftOffer(null) }}>Discard them</button>
          </div>
        )}
        {conflict && (
          <div className="source-preview-bar" role="alert">
            <span>{conflict.current.relPath} changed on disk while you were editing.{conflict.onSave ? ' Nothing was saved.' : ''}</span>
            <button type="button" className="source-preview-button" onClick={() => setShowDiff(shown => !shown)}>{showDiff ? 'Hide differences' : 'Show differences'}</button>
            <button type="button" className="source-preview-button" onClick={() => { void save(conflict.current.hash) }}>Keep mine</button>
            <button type="button" className="source-preview-button" onClick={takeDiskVersion}>Use the file on disk</button>
          </div>
        )}
        {leaving && (
          <div className="source-preview-bar" role="alert">
            <span>Save your changes to {title}?</span>
            <button type="button" className="source-preview-button" onClick={() => { void save().then(saved => { if (saved) finishLeaving(leaving.then); else keepEditing() }) }}>Save and close</button>
            <button type="button" className="source-preview-button" onClick={() => finishLeaving(leaving.then)}>Discard</button>
            <button type="button" className="source-preview-button" onClick={keepEditing}>Keep editing</button>
          </div>
        )}
        <div className="source-preview-code" aria-busy={!source && !error}>
          {!source && !error && <div className="source-preview-message">Loading source…</div>}
          {error && <div className="source-preview-message source-preview-error">{error}</div>}
          <div ref={hostRef} className="source-preview-editor" hidden={!source} onContextMenu={openMenu} />
        </div>
        {source && (
          <footer className="source-preview-statusline">
            {history.length > 0 && <button type="button" onClick={() => useSourcePreviewStore.getState().back()}
              title="Back to where you followed this definition from"><Chevron direction="left" size={10} />Back</button>}
            <span>Ln {cursor.line}, Col {cursor.column}{cursor.selected ? ` (${cursor.selected} selected)` : ''}</span>
            {currentSymbol && <nav aria-label="Where the cursor is">
              <button type="button" onClick={() => goTo(currentSymbol.from)}
                title={cursor.crumbs.map(crumb => crumb.name).join(' / ')}>{currentSymbol.name}</button>
            </nav>}
            {range && range.start > (viewRef.current?.state.doc.lines ?? Infinity) && <span className="source-preview-notice">
              Requested line {range.start} is past the end of the file
            </span>}
            {statusText && <span role="status" className="source-preview-notice" data-error={status.kind === 'failed' || undefined}
              title={statusText}>{statusText}</span>}
            <span className="source-preview-notice" aria-live="polite" title={notice}>{notice}</span>
            <div className="source-preview-format" title={`${languageName(source.relPath)}, ${viewRef.current?.state.lineBreak === '\r\n' ? 'CRLF' : 'LF'}, ${indent}`}>
              <span>{languageName(source.relPath)}</span>
              <span>{viewRef.current?.state.lineBreak === '\r\n' ? 'CRLF' : 'LF'}</span>
              <span>{indent}</span>
            </div>
          </footer>
        )}
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={closeMenu} label="Code" />}
    </>
}
