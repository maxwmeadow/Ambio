import { useEffect, useRef } from 'react'
import { fileTarget, namedTarget, terminalTail, type ScreenReply, type ScreenRequest } from '../../shared/agentScreen'
import { isDocumentationFile } from '../../shared/fileKinds'
import { editorFileId, type EditorFile } from '../../shared/editorFiles'
import { TUTORIAL_PROJECT_ID } from '../../shared/tutorial'
import { useIsFileOnMap, useShowOnMap } from '../canvas/useShowOnMap'
import { openConversationChanges, openFileChange } from '../components/reviewDiffs'
import { useDrawerStore } from '../store/drawerStore'
import { useGraphStore } from '../store/graphStore'
import { useHistoryStore } from '../store/historyStore'
import { useSheetStore } from '../store/sheetStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { emitCommand } from './commands'
import { openDocumentId, openEditors, openTerminals, terminalTabs } from './onScreen'

const MOST_LISTED = 40
const SELECTED_CHARS = 8000

type Panels = readonly string[]

const slashed = (path: string) => path.replace(/\\/g, '/')

/** A system's parents by name, outermost first. */
function within(parentId: string | null): string {
  const { systems } = useGraphStore.getState()
  const names: string[] = [], seen = new Set<string>()
  for (let at = parentId; at && !seen.has(at);) {
    seen.add(at)
    const parent = systems.find(system => system.id === at)
    if (!parent) break
    names.unshift(parent.name)
    at = parent.parentId
  }
  return names.join(' > ')
}

/** One selected thing on the map, as the other Ambio tools name it. */
function selectedThing(id: string): Record<string, unknown> | undefined {
  const graph = useGraphStore.getState()
  const system = graph.systems.find(item => item.id === id)
  if (system) return { system: system.name, id, ...(system.parentId ? { in: within(system.parentId) } : {}) }
  const file = graph.files.find(item => item.id === id)
  if (file) return { file: slashed(file.relPath), id, ...(file.systemId ? { system: graph.systems.find(item => item.id === file.systemId)?.name } : {}) }
  const infra = graph.infraNodes.find(item => item.id === id)
  if (infra) return { infra: infra.name, id }
  const sheets = useSheetStore.getState()
  const plan = Object.values(sheets.layersById).flatMap(layer => layer.planned).find(item => `planned:${item.id}` === id)
  if (plan) return { planned: plan.name, id: plan.id, sheet: sheets.sheets.find(sheet => sheet.id === plan.sheetId)?.name }
  if (id.startsWith('note:')) {
    const note = [...sheets.floorNotes, ...Object.values(sheets.layersById).flatMap(layer => layer.annotations)].find(item => `note:${item.id}` === id)
    if (note) return { note: note.body.slice(0, 500), id: note.id }
  }
  return undefined
}

function look(workspaceId: string, panels: Panels): Record<string, unknown> {
  const graph = useGraphStore.getState(), sheets = useSheetStore.getState(), editor = useSourcePreviewStore.getState(), history = useHistoryStore.getState()
  const code = editor.visible && editor.workspaceId === workspaceId
  const sheet = sheets.sheets.find(item => item.id === sheets.activeSheetId)
  // A click selects one node; the canvas keeps the whole selection.
  const ids = [...new Set([...sheets.selectedCanvasIds, ...(graph.selectedNodeId && !sheets.selectedCanvasIds.length ? [graph.selectedNodeId] : []), ...(graph.selectedInfraId ? [graph.selectedInfraId] : [])])]
  const selected = ids.slice(0, MOST_LISTED).map(selectedThing).filter(item => item !== undefined)
  const tab = code ? editor.tabs.find(item => item.id === editor.active) : undefined
  const spot = tab ? openEditors.get(tab.id)?.() : undefined
  const pathOf = (item: typeof editor.tabs[number]) => item.kind === 'note' ? `note: ${item.request.name}` : item.kind === 'diff' ? `changes to ${item.request.path}` : slashed(item.path ?? item.request.name)
  const document = graph.documentsOpen && openDocumentId() ? graph.getFile(openDocumentId()!) : undefined
  return {
    view: code ? 'Code' : 'Map',
    map: sheet ? { sheet: sheet.name, id: sheet.id } : 'The Floor, the whole project\'s map',
    ...(selected.length ? { selectedOnMap: selected, ...(ids.length > MOST_LISTED ? { moreSelected: ids.length - MOST_LISTED } : {}) } : {}),
    ...(tab ? {
      open: pathOf(tab),
      ...(spot ? { line: spot.line, ...(spot.selected ? { selected: { lines: `${spot.selected.start}-${spot.selected.end}`, text: spot.selected.text.slice(0, SELECTED_CHARS) } } : {}) } : {}),
      ...(editor.dirty[tab.id] ? { unsaved: true } : {}),
    } : {}),
    ...(code && editor.tabs.length > 1 ? { otherTabs: editor.tabs.filter(item => item.id !== editor.active).map(pathOf) } : {}),
    ...(document ? { document: slashed(document.relPath) } : {}),
    ...(history.open ? { reviewChanges: true } : {}),
    ...(graph.caseFile ? { investigation: { name: graph.caseFile.name, id: graph.caseFile.id } } : {}),
    ...(panels.length ? { panels } : {}),
  }
}

function terminal(workspaceId: string, request: ScreenRequest): Record<string, unknown> {
  const open = terminalTabs(workspaceId)
  if (!open?.tabs.length) throw new Error('The person has no terminal open in Ambio.')
  const at = request.tab ? request.tab - 1 : Math.max(0, open.tabs.findIndex(tab => tab.id === open.active))
  const tab = open.tabs[at]
  if (!tab) throw new Error(`There is no terminal ${request.tab}. ${open.tabs.length === 1 ? 'There is one.' : `There are ${open.tabs.length}.`}`)
  const { text, earlier } = terminalTail(openTerminals.get(tab.id)?.() ?? [], request.lines)
  return {
    tab: at + 1, shell: tab.shell, ...(tab.exitCode === undefined ? {} : { exited: tab.exitCode }), text,
    ...(earlier ? { earlierLines: earlier } : {}),
    ...(open.tabs.length > 1 ? { tabs: open.tabs.map((item, index) => `${index + 1}. ${item.shell}${item.id === open.active ? ' (in front)' : ''}`) } : {}),
  }
}

/** Opening something must not take the keyboard from a message or command being typed. */
async function keepingFocus(act: () => Promise<void> | void): Promise<void> {
  const typing = document.activeElement as HTMLElement | null
  const editable = typing?.matches('input, textarea, [contenteditable="true"]') ? typing : null
  const giveBack = (event: FocusEvent) => { if (event.target !== editable && editable?.isConnected) editable.focus({ preventScroll: true }) }
  // A click of theirs moves the keyboard as it always does.
  const stop = () => { document.removeEventListener('focusin', giveBack); document.removeEventListener('pointerdown', stop, true); document.removeEventListener('keydown', onTab, true) }
  const onTab = (event: KeyboardEvent) => { if (event.key === 'Tab') stop() }
  if (editable) {
    document.addEventListener('focusin', giveBack)
    document.addEventListener('pointerdown', stop, true)
    document.addEventListener('keydown', onTab, true)
    setTimeout(stop, 2500)
  }
  await act()
}

/** Answers the `screen` tool for the project in this window. Mounted once, with the workbench. */
export function useAgentScreen(workspaceId: string, covered: boolean, panels: Panels): void {
  const showOnMap = useShowOnMap(false)
  const isFileOnMap = useIsFileOnMap()

  const open = async (request: ScreenRequest): Promise<Record<string, unknown>> => {
    const graph = useGraphStore.getState(), sheets = useSheetStore.getState(), editor = useSourcePreviewStore.getState()
    const target = request.target ?? ''
    switch (request.kind) {
      case 'system': {
        const system = namedTarget(graph.systems.map(item => ({ id: item.id, name: item.name, within: within(item.parentId) })), target, 'system')
        showOnMap(system.id)
        return { opened: `${system.name} on the map` }
      }
      case 'sheet': {
        await sheets.fetchSheets(workspaceId)
        const sheet = namedTarget(useSheetStore.getState().sheets, target, 'sheet')
        emitCommand('view.map')
        await useSheetStore.getState().openSheet(workspaceId, sheet.id)
        return { opened: `the sheet ${sheet.name}` }
      }
      case 'infra': {
        const infra = namedTarget(graph.infraNodes.filter(item => item.status !== 'dismissed'), target, 'infrastructure')
        emitCommand('view.map')
        useDrawerStore.getState().setMap('infra')
        useGraphStore.getState().setSelectedInfra(infra.id)
        return { opened: `${infra.name} in Infrastructure` }
      }
      case 'file_on_map': {
        const file = fileTarget(graph.files, target)
        if (!file) throw new Error(`This project has no file ${target}.`)
        if (!isFileOnMap(file)) throw new Error('That file is not on the map. Use kind file to open its code.')
        showOnMap(file.id)
        return { opened: `${slashed(file.relPath)} on the map` }
      }
      case 'file': {
        const file = fileTarget(graph.files, target)
        const line = request.line, lineEnd = line && request.endLine && request.endLine >= line ? request.endLine : undefined
        if (file) {
          if (!line && isDocumentationFile(file)) graph.openDocument(file.id)
          else editor.open({ fileId: file.id, workspaceId, name: slashed(file.relPath), lineStart: line ?? 1, lineEnd, wholeFile: !line })
          return { opened: slashed(file.relPath), ...(line ? { line } : {}) }
        }
        // One the map leaves out, such as a config file, still opens from disk.
        const root = slashed(graph.currentProject?.rootPath ?? '').replace(/\/+$/, '')
        const disk: EditorFile = { kind: 'project', path: `${root}/${target}`, relPath: target }
        const source = await window.ambio.readEditorFile(workspaceId, disk).catch(() => null)
        if (!source) throw new Error(`This project has no file ${target} that Ambio can open.`)
        editor.open({ fileId: editorFileId(disk), diskFile: disk, workspaceId, name: target, lineStart: line ?? 1, lineEnd, wholeFile: !line })
        return { opened: target, ...(line ? { line } : {}) }
      }
      case 'changes': {
        if (target) return { opened: `the changes to ${await openFileChange(workspaceId, target, request.threadId)}` }
        return { opened: await openConversationChanges(workspaceId, request.threadId) }
      }
      default: throw new Error('That cannot be opened.')
    }
  }

  const answer = async (request: ScreenRequest): Promise<ScreenReply> => {
    try {
      // Nothing about another project is said, not even its name.
      if (!workspaceId || request.workspaceId !== workspaceId) return { error: 'The person has another project open in Ambio, so this one is not on screen.' }
      if (request.op === 'terminal') return { result: terminal(workspaceId, request) }
      if (covered) return { error: 'The person is on another page of Ambio, over the map and code.' }
      if (request.op === 'look') return { result: look(workspaceId, panels) }
      if (workspaceId === TUTORIAL_PROJECT_ID) return { error: 'The person is in the tutorial. Say in your reply where to look.' }
      let result: Record<string, unknown> = {}
      await keepingFocus(async () => { result = await open(request) })
      return { result }
    } catch (error) { return { error: error instanceof Error ? error.message : String(error) } }
  }
  const latest = useRef(answer)
  latest.current = answer
  useEffect(() => window.ambio?.onAgentScreen?.(request => {
    void latest.current(request).then(reply => window.ambio.answerAgentScreen(request.ticket, reply))
  }), [])
}
