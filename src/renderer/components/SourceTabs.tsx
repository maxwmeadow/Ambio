import React from 'react'
import { createPortal } from 'react-dom'
import { useSourcePreviewStore, type SourceTab } from '../store/sourcePreviewStore'
import { useGraphStore } from '../store/graphStore'
import { useSheetStore } from '../store/sheetStore'
import { ContextMenu, type ContextMenuEntry } from './ContextMenu'
import { noteTitle } from './NoteMarkdown'
import { Chevron } from './ui/Chevron'
import { InboxIcon } from './InboxIcon'

/** A tab's label: the file name, with its folder when another open file has the same name. */
function tabLabels(tabs: Extract<SourceTab, { kind: 'file' }>[], paths: Map<string, string>): Map<string, { name: string; path: string }> {
  type FileTab = typeof tabs[number]
  const pathOf = (tab: FileTab) => tab.path ?? paths.get(tab.request.fileId) ?? tab.request.name
  const nameOf = (path: string) => path.split('/').pop() || path
  const counts = new Map<string, number>()
  for (const tab of tabs) counts.set(nameOf(pathOf(tab)), (counts.get(nameOf(pathOf(tab))) ?? 0) + 1)
  return new Map(tabs.map(tab => {
    const path = pathOf(tab)
    const name = nameOf(path)
    const folder = path.split('/').slice(-2, -1)[0]
    return [tab.id, { path, name: (counts.get(name) ?? 0) > 1 && folder ? `${name}, ${folder}` : name }]
  }))
}

/**
 * File and note tabs sit against the editor and stay open when Map is shown.
 */
export function SourceTabs() {
  const current = useSourcePreviewStore(state => state.active)
  const tabs = useSourcePreviewStore(state => state.tabs)
  const dirty = useSourcePreviewStore(state => state.dirty)
  const files = useGraphStore(state => state.files)
  const floorNotes = useSheetStore(state => state.floorNotes)
  const layers = useSheetStore(state => state.layersById)
  const labels = React.useMemo(() => tabLabels(tabs.filter(tab => tab.kind === 'file'), new Map(files.map(file => [file.id, file.relPath.replace(/\\/g, '/')]))), [tabs, files])
  const strip = React.useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = React.useState(false)
  const [menu, setMenu] = React.useState<{ x: number; y: number; entries: ContextMenuEntry[] } | null>(null)
  const menuTrigger = React.useRef<HTMLButtonElement>(null)
  const [showingFiles, setShowingFiles] = React.useState(false)
  const closeMenu = React.useCallback(() => setMenu(null), [])
  const store = useSourcePreviewStore.getState()
  const nameOf = (tab: SourceTab) => {
    const note = tab.kind === 'note' ? (tab.request.sheetId ? layers[tab.request.sheetId]?.annotations : floorNotes)
      ?.find(note => note.id === tab.request.noteId) : undefined
    if (tab.kind === 'diff') return tab.request.path.split('/').pop() || tab.request.path
    return note ? noteTitle(note.body) : labels.get(tab.id)?.name ?? tab.request.name
  }
  React.useLayoutEffect(() => {
    const rail = strip.current
    if (!rail?.parentElement) return
    const row = rail.parentElement
    const measure = () => {
      setOverflow(rail.scrollWidth > row.clientWidth)
      rail.querySelector('[aria-selected="true"]')?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(rail)
    for (const tab of rail.children) observer.observe(tab)
    return () => observer.disconnect()
  }, [current, tabs])
  const openMenu = (event: React.MouseEvent, tab: SourceTab, path?: string) => {
    event.preventDefault()
    setShowingFiles(false)
    const others = tabs.filter(other => other.id !== tab.id).map(other => other.id)
    setMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        { label: 'Close', run: () => store.requestClose([tab.id]) },
        { label: 'Close Others', disabled: !others.length, run: () => store.requestClose(others) },
        { label: 'Close All', run: () => store.requestClose(tabs.map(each => each.id)) },
        ...(path ? ['separator', { label: 'Copy Relative Path', run: () => { if (window.ambio?.copyText) void window.ambio.copyText(path); else void navigator.clipboard?.writeText(path) } }] as ContextMenuEntry[] : []),
      ],
    })
  }
  return (
    <div className="source-tab-rail">
      <div ref={strip} className="source-preview-tabs" role="tablist" aria-label={tabs.some(tab => tab.kind === 'note') ? 'Open files and notes' : 'Open files'}
        onKeyDown={event => {
          if (!(event.target as HTMLElement).matches('[role="tab"]')) return
          const index = tabs.findIndex(tab => tab.id === current)
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
            : event.key === 'ArrowRight' ? (index + 1) % tabs.length
            : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length : -1
          if (next < 0 || !tabs.length) return
          event.preventDefault()
          store.activate(tabs[next].id)
          document.getElementById(`editor-tab-${tabs[next].id}`)?.focus({ preventScroll: true })
        }}>
        {menu && createPortal(<ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={closeMenu}
          onEscape={showingFiles ? () => menuTrigger.current?.focus() : undefined} label={showingFiles ? 'Open files' : 'Tab'} />, document.body)}
        {tabs.map(tab => {
          const label = labels.get(tab.id)
          const name = nameOf(tab)
          const path = tab.kind === 'diff' ? tab.request.path : label?.path
          const selected = tab.id === current
          return (
            <div key={tab.id} className={`source-preview-tab${tab.kind === 'note' ? ' source-preview-tab--note' : ''}${tab.kind === 'diff' ? ' source-preview-tab--diff' : ''}${selected ? ' source-preview-tab-active' : ''}`}
              title={tab.kind === 'diff' ? `Changes to ${tab.request.path}, ${tab.request.origin}` : path ?? name}
              onContextMenu={event => openMenu(event, tab, path)}
              onAuxClick={event => { if (event.button === 1) { event.preventDefault(); store.requestClose([tab.id]) } }}>
              <button type="button" role="tab" id={`editor-tab-${tab.id}`} aria-controls={`editor-panel-${tab.id}`}
                aria-selected={selected} tabIndex={selected ? 0 : -1} onClick={() => store.activate(tab.id)}>
                <InboxIcon name={tab.kind === 'note' ? 'sheet' : tab.kind === 'diff' ? 'diff' : 'code'} size={13} />
                <span>{name}</span>
              </button>
              {dirty[tab.id] && <span className="source-preview-unsaved" role="img" aria-label="Unsaved changes" />}
              <button type="button" className="source-preview-tab-close" aria-label={`Close ${name}`} title="Close this tab (middle-click)" onClick={() => store.requestClose([tab.id])}>×</button>
            </div>
          )
        })}
      </div>
      {(overflow || (!!menu && showingFiles)) && <button ref={menuTrigger} type="button" className="source-tabs-menu" aria-label="List open files" title="List open files"
        aria-haspopup="menu" aria-expanded={!!menu && showingFiles} onClick={() => {
          if (menu && showingFiles) { closeMenu(); return }
          const rect = menuTrigger.current!.getBoundingClientRect()
          setShowingFiles(true)
          setMenu({ x: rect.right, y: rect.bottom + 4, entries: tabs.map(tab => ({
            label: `${nameOf(tab)}${dirty[tab.id] ? ' (unsaved)' : ''}`,
            run: () => { store.activate(tab.id); requestAnimationFrame(() => document.getElementById(`editor-tab-${tab.id}`)?.focus()) },
          })) })
        }}><Chevron direction="down" size={13} /></button>}
    </div>
  )
}
