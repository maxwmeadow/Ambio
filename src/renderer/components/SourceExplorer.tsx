import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { isDocumentationFile } from '../../shared/fileKinds'
import { projectAwaitsMapping } from '../../shared/projectLifecycle'
import type { DbFile } from '../../shared/types'
import { editorFileId, editorPathKey, type EditorDirectoryEntry, type EditorFile } from '../../shared/editorFiles'
import { apiCreateFile } from '../canvas/arcdApi'
import { openEditorFile, openFileCode } from '../canvas/openFileCode'
import { useShowOnMap } from '../canvas/useShowOnMap'
import { useGraphStore } from '../store/graphStore'
import { useSheetStore, type SheetAnnotation, type SheetLayerData } from '../store/sheetStore'
import { sourceTabId, useSourcePreviewStore } from '../store/sourcePreviewStore'
import { usePanelStore } from '../store/panelStore'
import { ContextMenu, type ContextMenuEntry } from './ContextMenu'
import { folderSystem, systemFolders } from './explorerNewFile'
import { ExplorerNewFileRow, type NewFileDraft } from './ExplorerNewFileRow'
import { copyText, openInExternalEditor, revealLabel } from './fileActions'
import { branchStatuses, GIT_STATUS_LETTERS, GIT_STATUS_NAMES } from './gitFileStatus'
import { canvasReference, codeReference } from './inboxModel'
import { InboxIcon } from './InboxIcon'
import { noteTitle } from './NoteMarkdown'
import { Chevron } from './ui/Chevron'
import { useGitFileStatuses } from './useGitFileStatuses'

type Entry = { id: string; label: string; parent: string | null } & (
  | { kind: 'system'; sheetId?: string }
  | { kind: 'group' }
  | { kind: 'folder'; relPath: string; path?: string }
  | { kind: 'file'; file: DbFile }
  | { kind: 'disk-file'; file: EditorFile }
  | { kind: 'note'; note: SheetAnnotation; sheetName?: string }
)

const UNSORTED = 'source-explorer:unsorted'
const DOCUMENTS = 'source-explorer:documents'
const NOTES = 'source-explorer:notes'
const EXPLORER_WIDTH_KEY = 'ambio:source-explorer-width'
const DEFAULT_EXPLORER_WIDTH = 250
const MIN_EXPLORER_WIDTH = 160
const MAX_EXPLORER_WIDTH = 520
const VIEWS = { systems: 'Systems', files: 'Files' } as const
type View = keyof typeof VIEWS
const views: View[] = ['systems', 'files']
type Tree = Map<string | null, Entry[]>
type Menu = { x: number; y: number; label: string; trigger: HTMLButtonElement; entries: ContextMenuEntry[] }
const kindOrder = { system: 0, folder: 0, file: 1, 'disk-file': 1, note: 2, group: 3 }
const entryIcons = { system: 'agent', folder: 'folder', file: 'code', 'disk-file': 'code', note: 'sheet', group: 'canvas' } as const

function addEntry(tree: Tree, entry: Entry) {
  const siblings = tree.get(entry.parent)
  if (siblings) siblings.push(entry)
  else tree.set(entry.parent, [entry])
}

function sortTree(tree: Tree) {
  for (const siblings of tree.values()) {
    siblings.sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.label.localeCompare(b.label))
  }
}

function ancestorsOf(parents: Map<string, string | null>, id: string | null) {
  const ancestors = new Set<string>()
  let parent = id ? parents.get(id) : null
  while (parent && !ancestors.has(parent)) {
    ancestors.add(parent)
    parent = parents.get(parent)
  }
  return ancestors
}

/** Browse project files by architecture or by their paths in the current checkout. */
export function SourceExplorer({ workspaceId, activeId, activeFile, layers, onOpenNote, canShowFileOnMap }: {
  workspaceId: string
  activeId: string | null
  activeFile?: EditorFile
  layers: SheetLayerData[]
  onOpenNote: (note: SheetAnnotation) => void
  canShowFileOnMap: (id: string) => boolean
}) {
  const project = useGraphStore(state => state.currentProject)
  const projectId = project?.id
  const rootPath = projectId === workspaceId ? project?.rootPath : undefined
  const [diskDirectories, setDiskDirectories] = useState<Record<string, EditorDirectoryEntry[]>>({})
  const systems = useGraphStore(state => state.systems)
  const files = useGraphStore(state => state.files)
  const floorLayouts = useGraphStore(state => state.floorLayouts)
  const noteWorkspaceId = useSheetStore(state => state.workspaceId)
  const floorNotes = useSheetStore(state => state.floorNotes)
  const deletedNotes = useSheetStore(state => state.deletedNoteIds)
  const showOnMap = useShowOnMap(false)

  const { systemsTree, parents } = useMemo(() => {
    const parents = new Map<string, string | null>()
    const systemsTree: Tree = new Map()
    const add = (entry: Entry) => {
      parents.set(entry.id, entry.parent)
      addEntry(systemsTree, entry)
    }
    if (projectId !== workspaceId) return { systemsTree, parents }

    const branches: Array<{ id: string; label: string; parent: string | null; sheetId?: string }> =
      systems.map(system => ({ id: system.id, label: system.name, parent: system.parentId }))
    for (const layer of layers) {
      for (const system of layer.planned) {
        if (system.kind === 'system' && system.status !== 'flattened') {
          branches.push({ id: `planned:${system.id}`, label: system.name, parent: system.parentSystemId, sheetId: layer.sheet.id })
        }
      }
    }
    const branchIds = new Set(branches.map(branch => branch.id))
    const waitingForMap = projectAwaitsMapping(project, systems.some(system => system.source === 'user' || system.source === 'agent'))
    const repositoryIds = waitingForMap ? new Set(systems.filter(system => system.kind === 'repository').map(system => system.id)) : null
    const systemParent = (id: string | null | undefined) => id && branchIds.has(id) ? id : null
    for (const branch of branches) add({ ...branch, kind: 'system', parent: systemParent(branch.parent) })

    for (const file of files) {
      const label = file.relPath.split(/[/\\]/).pop() || file.relPath
      const parent = isDocumentationFile(file) ? DOCUMENTS : repositoryIds?.has(file.systemId ?? '') ? UNSORTED : systemParent(file.systemId) ?? UNSORTED
      add({ id: file.id, kind: 'file', label, parent, file })
    }
    if (noteWorkspaceId === workspaceId) {
      const addNotes = (notes: SheetAnnotation[], layouts: typeof floorLayouts, sheetName?: string) => {
        const owners = new Map(layouts.filter(layout => layout.nodeType === 'note').map(layout => [layout.nodeId, layout]))
        for (const note of notes) {
          if (note.kind !== 'note' || deletedNotes[note.id]) continue
          const id = `note:${note.id}`
          const parent = systemParent((owners.get(id) ?? note.layout)?.parentNodeId) ?? NOTES
          add({ id, kind: 'note', label: noteTitle(note.body), parent, note, sheetName })
        }
      }
      addNotes(floorNotes, floorLayouts)
      for (const layer of layers) addNotes(layer.annotations, layer.layouts, layer.sheet.name)
    }
    if (systemsTree.has(UNSORTED)) add({ id: UNSORTED, kind: 'group', label: 'Unsorted', parent: null })
    if (systemsTree.has(DOCUMENTS)) add({ id: DOCUMENTS, kind: 'group', label: 'Documents', parent: null })
    if (systemsTree.has(NOTES)) add({ id: NOTES, kind: 'group', label: 'Notes', parent: null })
    sortTree(systemsTree)
    return { systemsTree, parents }
  }, [project, projectId, workspaceId, systems, files, layers, noteWorkspaceId, floorNotes, floorLayouts, deletedNotes])

  const { filesTree, fileParents } = useMemo(() => {
    const tree: Tree = new Map()
    const fileParents = new Map<string, string | null>()
    if (projectId !== workspaceId) return { filesTree: tree, fileParents }
    const folders = new Set<string>()
    const indexedPaths = new Set<string>()
    for (const file of files) {
      const segments = file.relPath.split(/[/\\]/).filter(Boolean)
      const label = segments.pop() || file.relPath
      const relPath = [...segments, label].join('/')
      const rootLength = file.path.replace(/\\/g, '/').endsWith(`/${relPath}`) ? file.path.length - relPath.length : 0
      let folderPath = ''
      let parent: string | null = null
      for (const folder of segments) {
        folderPath += folderPath ? `/${folder}` : folder
        const id = `folder:${folderPath}`
        if (!folders.has(id)) {
          folders.add(id)
          fileParents.set(id, parent)
          addEntry(tree, { id, kind: 'folder', label: folder, parent, relPath: folderPath,
            path: rootLength ? file.path.slice(0, rootLength + folderPath.length) : undefined })
        }
        parent = id
      }
      fileParents.set(file.id, parent)
      addEntry(tree, { id: file.id, kind: 'file', label, parent, file })
      indexedPaths.add(editorPathKey(file.path))
    }
    for (const [directory, entries] of Object.entries(diskDirectories)) {
      const parent = directory || null
      for (const { file, name, isDirectory } of entries) {
        if (isDirectory) {
          const relPath = file.relPath.replace(/\\/g, '/')
          const id = `folder:${relPath}`
          if (folders.has(id)) continue
          folders.add(id)
          fileParents.set(id, parent)
          addEntry(tree, { id, kind: 'folder', label: name, parent, relPath, path: file.path })
        } else if (!indexedPaths.has(editorPathKey(file.path))) {
          const id = editorFileId(file)
          fileParents.set(id, parent)
          addEntry(tree, { id, kind: 'disk-file', label: name, parent, file })
        }
      }
    }
    sortTree(tree)
    return { filesTree: tree, fileParents }
  }, [diskDirectories, files, projectId, workspaceId])

  // A file carries its own Git status; a system or folder carries the most pressing one inside it.
  const gitFiles = useGitFileStatuses(workspaceId)
  const gitFile = useCallback((file: DbFile) => gitFiles.get(file.relPath.replace(/\\/g, '/')), [gitFiles])
  const gitBranches = useMemo(() => {
    const leaf = (entry: Entry) => entry.kind === 'file' ? gitFile(entry.file) ?? null
      : entry.kind === 'disk-file' ? gitFiles.get(entry.file.relPath.replace(/\\/g, '/')) ?? null : undefined
    return { systems: branchStatuses(systemsTree, leaf), files: branchStatuses(filesTree, leaf) }
  }, [gitFile, gitFiles, systemsTree, filesTree])

  // Start near the first opened item. After that, expansion belongs to the explorer.
  const [expanded, setExpanded] = useState<Record<View, Set<string>>>(() => ({
    systems: ancestorsOf(parents, activeId), files: new Set(),
  }))
  const [view, setView] = useState<View>(() => activeFile || project?.openedForCode && !project.reviewCompletedAt ? 'files' : 'systems')
  const codeVisible = useSourcePreviewStore(state => state.visible)
  const expandedFiles = expanded.files
  useEffect(() => {
    if (!codeVisible || view !== 'files' || !rootPath || !window.ambio?.listEditorDirectory) return
    let current = true
    let running = false
    const load = async () => {
      if (running) return
      running = true
      const targets = ['', ...expandedFiles]
      const results = await Promise.allSettled(targets.map(id => window.ambio.listEditorDirectory(
        workspaceId, id ? `${rootPath}/${id.slice('folder:'.length)}` : rootPath,
      )))
      running = false
      if (!current) return
      setDiskDirectories(previous => {
        const next = { ...previous }
        let changed = false
        results.forEach((result, index) => {
          const id = targets[index]
          const entries = result.status === 'fulfilled' ? result.value : []
          const before = previous[id] ?? []
          if (entries.length === before.length && entries.every((entry, i) => entry.file.path === before[i].file.path && entry.isDirectory === before[i].isDirectory)) return
          next[id] = entries
          changed = true
        })
        return changed ? next : previous
      })
    }
    void load()
    const timer = window.setInterval(() => { if (document.hasFocus()) void load() }, 3500)
    window.addEventListener('focus', load)
    return () => { current = false; window.clearInterval(timer); window.removeEventListener('focus', load) }
  }, [codeVisible, expandedFiles, rootPath, view, workspaceId])
  const visible = useSourcePreviewStore(state => state.explorerOpen)
  const setVisible = useSourcePreviewStore(state => state.setExplorerOpen)
  useEffect(() => { setVisible(true) }, [workspaceId, setVisible])
  const explorer = useRef<HTMLElement>(null)
  const dragStart = useRef({ x: 0, width: 0 })
  const [space, setSpace] = useState<number | null>(null)
  const [preferredWidth, setPreferredWidth] = useState(() => {
    try { return Number(localStorage.getItem(EXPLORER_WIDTH_KEY)) || null } catch { return null }
  })
  // Leave room for the editor even when the right panel is wide. Keep the
  // preferred width so it returns when the workspace has room again.
  const available = space ?? 1200
  const maxWidth = Math.min(MAX_EXPLORER_WIDTH, Math.round(Math.max(available * .4, available - 280)))
  const minWidth = Math.min(MIN_EXPLORER_WIDTH, maxWidth)
  const defaultWidth = Math.min(DEFAULT_EXPLORER_WIDTH, Math.round(available * .21))
  const width = Math.max(minWidth, Math.min(maxWidth, preferredWidth ?? defaultWidth))
  const resize = (next: number) => setPreferredWidth(Math.max(minWidth, Math.min(maxWidth, next)))
  useLayoutEffect(() => {
    const workspace = explorer.current?.parentElement
    if (!workspace) return
    const measure = () => { if (workspace.clientWidth) setSpace(workspace.clientWidth) }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(workspace)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (preferredWidth === null) return
    try { localStorage.setItem(EXPLORER_WIDTH_KEY, String(preferredWidth)) } catch { /* session only */ }
  }, [preferredWidth])
  const [menu, setMenu] = useState<Menu | null>(null)
  const [revealed, setRevealed] = useState<{ panel: View; id: string } | null>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  const returnToMenuRow = useCallback(() => menu?.trigger.focus({ preventScroll: true }), [menu])
  const id = useId()
  const activeRow = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [])
  useLayoutEffect(() => {
    if (!revealed) return
    const row = document.getElementById(`${id}-row-${revealed.panel}-${revealed.id}`)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [id, revealed])

  const openFile = (file: DbFile) => {
    const store = useSourcePreviewStore.getState()
    const tabId = sourceTabId({ workspaceId, fileId: file.id })
    if (store.tabs.some(tab => tab.id === tabId)) store.activate(tabId)
    else openFileCode(workspaceId, file)
  }

  const setBranches = (panel: View, ids: Iterable<string>, open: boolean) => {
    setExpanded(current => {
      const next = new Set(current[panel])
      for (const branchId of ids) {
        if (open) next.add(branchId)
        else next.delete(branchId)
      }
      return { ...current, [panel]: next }
    })
  }

  // A file being named. Its row sits inside the branch it was started from.
  const [draft, setDraft] = useState<NewFileDraft | null>(null)
  const [created, setCreated] = useState<{ panel: View; id: string } | null>(null)
  const startFile = (panel: View, parent: string | null, folders: string[], systemId: string | null) => {
    if (parent) setBranches(panel, [parent], true)
    setRevealed(null)
    setDraft({ panel, parent, folders, systemId })
  }
  const createFile = async (relPath: string) => {
    if (!draft) return
    const file = await apiCreateFile(workspaceId, relPath, draft.systemId)
    // archd announces the file as well; whichever arrives first puts it in the trees.
    useGraphStore.getState().applyDbPatch({ type: 'file:updated', payload: file })
    setDraft(null)
    openFile(file)
    setCreated({ panel: draft.panel, id: file.id })
  }
  // Once the new file is in the tree, open the way to it and put focus on its row.
  useEffect(() => {
    if (!created) return
    const ancestry = created.panel === 'files' ? fileParents : parents
    if (!ancestry.has(created.id)) return
    setBranches(created.panel, ancestorsOf(ancestry, created.id), true)
    setRevealed(created)
    setCreated(null)
  }, [created, parents, fileParents])

  const revealFile = (file: DbFile, panel: View) => {
    setBranches(panel, ancestorsOf(panel === 'files' ? fileParents : parents, file.id), true)
    setView(panel)
    setRevealed({ panel, id: file.id })
  }

  const mapTarget = async (nodeId: string, inspect: boolean, sheetId?: string | null) => {
    const sheets = useSheetStore.getState()
    if (sheetId !== undefined && sheetId !== sheets.activeSheetId) {
      await sheets.openSheet(workspaceId, sheetId)
      if (useSheetStore.getState().activeSheetId !== sheetId) return
    }
    const graph = useGraphStore.getState()
    if (graph.currentProject?.id !== workspaceId) return
    useSourcePreviewStore.getState().hide()
    if (inspect) {
      const panels = usePanelStore.getState()
      if (!panels.detailPanel) panels.toggle('detailPanel')
      graph.setSelectedNode(nodeId)
      graph.setInspectedNode(nodeId)
    } else showOnMap(nodeId)
  }

  const askAgent = (reference: string) => {
    useSourcePreviewStore.getState().hide()
    window.dispatchEvent(new CustomEvent('ambio:open-agent-dispatch', { detail: { code: [reference] } }))
  }

  const menuEntries = (entry: Entry, panel: View, tree: Tree): ContextMenuEntry[] => {
    if (entry.kind === 'disk-file') {
      const { file } = entry
      return [
        { label: 'Open', run: () => openEditorFile(workspaceId, file) },
        { label: revealLabel(), run: () => window.ambio?.showInFolder(file.path) },
        'separator',
        { label: 'Copy Path', run: () => copyText(file.path) },
        { label: 'Copy Relative Path', run: () => copyText(file.relPath) },
      ]
    }
    if (entry.kind === 'file') {
      const { file } = entry
      const target = panel === 'systems' ? 'files' : 'systems'
      return [
        { label: 'Open', run: () => openFile(file) },
        { label: 'New File Beside This', run: () => startFile(panel, entry.parent,
          [file.relPath.replace(/\\/g, '/').split('/').slice(0, -1).join('/')], file.systemId) },
        { label: `Show in ${VIEWS[target]}`, run: () => revealFile(file, target) },
        ...(canShowFileOnMap(file.id) ? [
          { label: 'Show on Map', run: () => void mapTarget(file.id, false) },
          { label: 'Properties', run: () => void mapTarget(file.id, true) },
        ] : []),
        'separator',
        { label: 'Open in External Editor', run: () => openInExternalEditor(file.path) },
        { label: revealLabel(), run: () => window.ambio?.showInFolder(file.path) },
        'separator',
        { label: 'Copy Path', run: () => copyText(file.path) },
        { label: 'Copy Relative Path', run: () => copyText(file.relPath) },
        { label: 'Ask Agent About This…', run: () => askAgent(codeReference(file.id, file.relPath)) },
      ]
    }
    if (entry.kind === 'note') {
      return [
        { label: 'Open Note', run: () => onOpenNote(entry.note) },
        { label: 'Show on Map', run: () => void mapTarget(entry.id, false, entry.note.sheetId) },
        { label: 'Copy Markdown', run: () => {
          const tab = useSourcePreviewStore.getState().tabs.find(tab => tab.kind === 'note' && tab.request.noteId === entry.note.id)
          copyText(tab?.kind === 'note' ? tab.request.editor.getSnapshot().body : entry.note.body)
        } },
      ]
    }
    const branches = new Set<string>()
    const visit = (branchId: string) => {
      const children = tree.get(branchId)
      if (!children || branches.has(branchId)) return
      branches.add(branchId)
      for (const child of children) visit(child.id)
    }
    visit(entry.id)
    const open = expanded[panel].has(entry.id)
    const entries: ContextMenuEntry[] = branches.size || entry.kind === 'folder' ? [
      { label: open ? 'Collapse' : 'Expand', run: () => setBranches(panel, [entry.id], !open) },
    ] : []
    if (branches.size > 1) entries.push(
      { label: 'Expand All', run: () => setBranches(panel, branches, true) },
      { label: 'Collapse All', run: () => setBranches(panel, branches, false) },
    )
    if (entry.kind === 'group') return entries
    if (entry.kind === 'folder') {
      entries.unshift({ label: 'New File', run: () => startFile(panel, entry.id, [entry.relPath], folderSystem(files, entry.relPath)) })
    } else if (!entry.sheetId) {
      entries.unshift({ label: 'New File', run: () => startFile(panel, entry.id, systemFolders(files, systems, entry.id), entry.id) })
    }
    if (entries.length) entries.push('separator')
    if (entry.kind === 'folder') {
      const { path, relPath } = entry
      if (path) entries.push(
        { label: revealLabel(), run: () => window.ambio?.showInFolder(path) },
        { label: 'Copy Path', run: () => copyText(path) },
      )
      entries.push({ label: 'Copy Relative Path', run: () => copyText(relPath) })
    } else {
      entries.push(
        { label: 'Show on Map', run: () => void mapTarget(entry.id, false, entry.sheetId) },
        { label: 'Properties', run: () => void mapTarget(entry.id, true, entry.sheetId) },
        { label: 'Copy Name', run: () => copyText(entry.label) },
      )
      if (!entry.sheetId) entries.push({ label: 'Ask Agent About This…', run: () => askAgent(canvasReference('system', entry.id, entry.label)) })
    }
    return entries
  }

  const openMenu = (trigger: HTMLButtonElement, entry: Entry, panel: View, tree: Tree, x: number, y: number) => {
    const entries = menuEntries(entry, panel, tree).map(item => item === 'separator' ? item : {
      ...item,
      run: () => {
        trigger.focus({ preventScroll: true })
        item.run()
      },
    })
    setMenu({ x, y, label: entry.label, trigger, entries })
  }

  const renderEntries = (tree: Tree, panel: View, parent: string | null, depth: number) => (
    <ul className="source-explorer__list" data-nested={depth > 0 || undefined}
      style={{ '--source-explorer-indent': `${depth * 16}px` } as CSSProperties}>
      {draft?.panel === panel && draft.parent === parent && <li>
        <ExplorerNewFileRow key={`${parent}:${draft.folders[0]}`} draft={draft} onCreate={createFile} onCancel={() => setDraft(null)} />
      </li>}
      {(tree.get(parent) ?? []).map(entry => {
        const branch = entry.kind !== 'file' && entry.kind !== 'disk-file' && entry.kind !== 'note'
        const expandable = branch && (entry.kind === 'folder' || tree.has(entry.id))
        const drafting = draft?.panel === panel && draft.parent === entry.id
        const open = (expandable && expanded[panel].has(entry.id)) || drafting
        const selected = entry.id === activeId || !!activeFile && (entry.kind === 'file' || entry.kind === 'disk-file') &&
          editorPathKey(entry.file.path) === editorPathKey(activeFile.path)
        const located = revealed?.panel === panel && revealed.id === entry.id
        const git = entry.kind === 'file' ? gitFile(entry.file)
          : entry.kind === 'disk-file' ? gitFiles.get(entry.file.relPath.replace(/\\/g, '/')) : branch ? gitBranches[panel].get(entry.id) : undefined
        const gitName = git && (branch && git !== 'ignored' ? `Contains ${GIT_STATUS_NAMES[git].toLowerCase()} files` : GIT_STATUS_NAMES[git])
        const title = (entry.kind === 'file' || entry.kind === 'disk-file' ? entry.file.relPath
          : entry.kind === 'note' && entry.sheetName ? `${entry.label} (${entry.sheetName})` : entry.label)
          + (gitName ? `, ${gitName}` : '')
        const document = entry.id === DOCUMENTS || (entry.kind === 'file' && isDocumentationFile(entry.file))
        const icon = document ? 'sheet' : entry.kind === 'system' && open ? 'system-open' : entryIcons[entry.kind]
        return <li key={entry.id}>
          <button type="button" className="source-explorer__row" data-kind={entry.kind} data-revealed={located || undefined}
            data-git={git}
            id={`${id}-row-${panel}-${entry.id}`}
            ref={selected && panel === 'systems' ? activeRow : undefined}
            title={title} aria-current={selected ? 'true' : undefined}
            aria-expanded={expandable ? open : undefined} aria-disabled={branch && !expandable || undefined}
            onContextMenu={event => {
              event.preventDefault()
              event.stopPropagation()
              openMenu(event.currentTarget, entry, panel, tree, event.clientX, event.clientY)
            }}
            onKeyDown={event => {
              if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
              event.preventDefault()
              const rect = event.currentTarget.getBoundingClientRect()
              openMenu(event.currentTarget, entry, panel, tree, rect.left + 8, rect.bottom)
            }}
            onClick={() => {
              setRevealed(null)
              if (entry.kind === 'file') openFile(entry.file)
              else if (entry.kind === 'disk-file') openEditorFile(workspaceId, entry.file)
              else if (entry.kind === 'note') onOpenNote(entry.note)
              else if (expandable) setBranches(panel, [entry.id], !open)
            }}>
            <span className="source-explorer__twisty">{expandable && <Chevron size={10} expanded={open} />}</span>
            <InboxIcon size={14} name={icon} />
            <span className="source-explorer__label">{entry.label}</span>
            {git && git !== 'ignored' && <span className="source-explorer__git" data-contains={branch || undefined}
              role="img" aria-label={gitName}>{branch ? '' : GIT_STATUS_LETTERS[git]}</span>}
          </button>
          {open && renderEntries(tree, panel, entry.id, depth + 1)}
        </li>
      })}
    </ul>
  )

  return <aside ref={explorer} className="source-explorer" aria-label="Editor explorer" data-collapsed={!visible || undefined}
    style={visible ? { flexBasis: width } : undefined}>
    {visible && <div className="source-explorer__resize" role="separator" aria-label="Editor explorer width"
      aria-orientation="vertical" aria-valuenow={width} aria-valuemin={minWidth} aria-valuemax={maxWidth}
      tabIndex={0} title="Drag to resize"
      onPointerDown={event => {
        if (event.button !== 0) return
        event.preventDefault()
        dragStart.current = { x: event.clientX, width }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          resize(dragStart.current.width + event.clientX - dragStart.current.x)
        }
      }}
      onDoubleClick={() => {
        setPreferredWidth(null)
        try { localStorage.removeItem(EXPLORER_WIDTH_KEY) } catch { /* session only */ }
      }}
      onKeyDown={event => {
        const next = event.key === 'ArrowLeft' ? width - 24 : event.key === 'ArrowRight' ? width + 24
          : event.key === 'Home' ? minWidth : event.key === 'End' ? maxWidth : null
        if (next === null) return
        event.preventDefault()
        resize(next)
      }} />}
    <div className="source-explorer__header">
      <button className="source-explorer__toggle" type="button" aria-expanded={visible}
        aria-label={visible ? 'Hide editor explorer' : 'Show editor explorer'}
        title={visible ? 'Hide explorer' : 'Show explorer'} onClick={() => setVisible(!visible)}>
        <InboxIcon name="canvas" size={15} />
      </button>
      {visible && <div className="source-explorer__tabs" role="tablist" aria-label="Explorer views"
        onKeyDown={event => {
          const next = event.key === 'Home' ? 'systems' : event.key === 'End' ? 'files'
            : event.key === 'ArrowLeft' || event.key === 'ArrowRight' ? (view === 'systems' ? 'files' : 'systems') : null
          if (!next) return
          event.preventDefault()
          setView(next)
          setRevealed(null)
          event.currentTarget.querySelector<HTMLButtonElement>(`[data-view="${next}"]`)?.focus()
        }}>
        {views.map(panel => <button key={panel} className="source-explorer__tab" type="button" role="tab"
          id={`${id}-tab-${panel}`} aria-controls={`${id}-panel-${panel}`} aria-selected={view === panel}
          tabIndex={view === panel ? 0 : -1} data-view={panel} onClick={() => { setView(panel); setRevealed(null) }}>
          {VIEWS[panel]}
        </button>)}
      </div>}
    </div>
    {views.map(panel => {
      const tree = panel === 'systems' ? systemsTree : filesTree
      return <div key={panel} className="source-explorer__scroll" role="tabpanel"
        id={`${id}-panel-${panel}`} aria-labelledby={`${id}-tab-${panel}`} hidden={!visible || view !== panel} onScroll={closeMenu}>
        {tree.has(null) ? renderEntries(tree, panel, null, 0) : <p className="source-explorer__empty">
          {panel === 'systems' ? 'No files or notes on the map.' : 'No files in this folder.'}
        </p>}
      </div>
    })}
    {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} label={menu.label}
      onClose={closeMenu} onEscape={returnToMenuRow} />}
  </aside>
}
