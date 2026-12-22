import React, { lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { STANDALONE_EDITOR } from '../../shared/editorFiles'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import type { SheetAnnotation, SheetLayerData } from '../store/sheetStore'
import { useHistoryStore } from '../store/historyStore'
import { ErrorBoundary } from './ErrorBoundary'
import { MemoryPanel } from './MemoryPanel'
import { useMemoryStore } from '../store/memoryStore'
import { NotePreview } from './NotePreview'
import { ReviewChangesPanel } from './ReviewChangesPanel'
import { SourceExplorer } from './SourceExplorer'
import { SourceTabs } from './SourceTabs'

const SourcePreviewDialog = lazy(() => import('./SourcePreviewDialog').then(module => ({ default: module.SourcePreviewDialog })))
const HistoryDiff = lazy(() => import('./HistoryDiff').then(module => ({ default: module.HistoryDiff })))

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
  const memoryOpen = useMemoryStore(state => state.open && state.workspaceId === workspaceId)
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
        hidden={!visible} data-tutorial-target="code-editor" onPointerDown={event => event.stopPropagation()}
        onWheel={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Delete' || event.key === 'Backspace') event.stopPropagation()
        }}>
        {/* Review Changes or Memory takes the sidebar while it is open; the explorer comes back when it closes. */}
        {!standalone && (historyOpen ? <ReviewChangesPanel placement="code" /> : memoryOpen ? <MemoryPanel placement="code" />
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
              id={`editor-panel-${tab.id}`} aria-labelledby={`editor-tab-${tab.id}`} hidden={!selected}
              data-tutorial-target={visible && selected ? 'source-content' : undefined}>
              <Suspense fallback={<div className="source-preview-empty" role="status">Loading editor…</div>}>
                {tab.kind === 'note' ? <NotePreview request={tab.request} tabId={tab.id} active={visible && selected} />
                  : tab.kind === 'diff' ? <HistoryDiff request={tab.request} active={visible && selected} />
                  : <SourcePreviewDialog tabId={tab.id} active={visible && selected} openedAt={tab.openedAt}
                    fileId={tab.request.fileId} diskFile={tab.request.diskFile} workspaceId={tab.request.workspaceId} symbol={tab.request} />}
              </Suspense>
            </div>
          })}
        </div>
      </section>
    </ErrorBoundary>,
    host,
  )
})
