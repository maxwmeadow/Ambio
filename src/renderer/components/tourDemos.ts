// What the Getting Started tour puts on screen so a stop shows the real thing
// instead of describing it. The person never has to do anything: the tour
// opens it, and closes or removes it again when they move on or close the
// tour, leaving the app as it was.
import type { TourDemo } from '../../shared/tutorial'
import { untakenSheetName } from '../../shared/sheetNames'
import { emitCommand } from '../app/commands'
import { useGraphStore } from '../store/graphStore'
import { useSheetStore } from '../store/sheetStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'

/** How an example sheet is recognised, including one left behind by a quit mid-tour. */
export const EXAMPLE_SHEET_PURPOSE = 'Made by the Getting Started tour. It is removed when the tour moves on.'

/** Undo whatever a demo put on screen. */
export type UndoDemo = () => Promise<void>

const nothing: UndoDemo = async () => {}

export function showDemo(demo: TourDemo): Promise<UndoDemo> {
  switch (demo) {
    case 'example-sheet': return showExampleSheet('user')
    case 'proposal-sheet': return showExampleSheet('agent')
    case 'agent-panel': return Promise.resolve(showAgentPanel())
    case 'infrastructure': return Promise.resolve(showInfrastructure())
    case 'code-editor': return Promise.resolve(showCodeEditor())
    case 'investigations': return Promise.resolve(showInvestigations())
  }
}

/**
 * Open a small example sheet with one planned system on it: drawn by the
 * person, or proposed by an agent so it waits under To review. Whatever
 * sheets were showing come back afterwards.
 */
async function showExampleSheet(by: 'user' | 'agent'): Promise<UndoDemo> {
  const workspaceId = useGraphStore.getState().currentProject?.id
  if (!workspaceId) return nothing
  const before = useSheetStore.getState()
  const visible = before.visibleSheetIds.filter(id => id !== before.activeSheetId)
  const active = before.activeSheetId

  // A quit in the middle of a stop leaves its example behind; clear it now.
  for (const sheet of before.sheets.filter(item => item.purpose === EXAMPLE_SHEET_PURPOSE)) {
    await before.deleteSheet(workspaceId, sheet.id).catch(() => {})
  }

  const store = useSheetStore.getState()
  const sheet = await store.createSheet(workspaceId, untakenSheetName(store.sheets, 'Example plan'), EXAMPLE_SHEET_PURPOSE, [])
  await useSheetStore.getState().openSheet(workspaceId, sheet.id, { exclusive: true })
  // Without a position it is placed in free space, as an agent's proposal is.
  await useSheetStore.getState().createPlanned(workspaceId, sheet.id, by === 'agent'
    ? { name: 'Payments', kind: 'system', shape: 'folder', createdBy: 'agent' }
    : { name: 'Billing', kind: 'system', shape: 'folder' }).catch(() => null)

  return async () => {
    const latest = useSheetStore.getState()
    await latest.deleteSheet(workspaceId, sheet.id).catch(() => {})
    await useSheetStore.getState().openSheet(workspaceId, null)
    for (const id of [...visible, ...(active ? [active] : [])]) {
      if (useSheetStore.getState().sheets.some(item => item.id === id)) await useSheetStore.getState().openSheet(workspaceId, id)
    }
  }
}

/** Message agent, unless the right-hand slot is already showing something. */
function showAgentPanel(): UndoDemo {
  if (document.documentElement.dataset.workbenchSidebarState === 'open') return nothing
  window.dispatchEvent(new Event('ambio:open-agent-dispatch'))
  return async () => { window.dispatchEvent(new Event('ambio:close-agent-dispatch')) }
}

function showInfrastructure(): UndoDemo {
  const graph = useGraphStore.getState()
  if (graph.infraSidebarOpen) return nothing
  graph.setInfraSidebarOpen(true)
  return async () => { useGraphStore.getState().setInfraSidebarOpen(false) }
}

function showCodeEditor(): UndoDemo {
  const workspaceId = useGraphStore.getState().currentProject?.id
  const editor = useSourcePreviewStore.getState()
  if (!workspaceId || (editor.visible && editor.workspaceId === workspaceId)) return nothing
  editor.showEditor(workspaceId)
  return async () => { useSourcePreviewStore.getState().hide() }
}

/** The saved investigations list, opened and closed by its own toggle command. */
function showInvestigations(): UndoDemo {
  const isOpen = () => document.querySelector('[data-tutorial-target="investigations-menu"]') !== null
  if (isOpen()) return nothing
  emitCommand('investigation.browse')
  return async () => { if (isOpen()) emitCommand('investigation.browse') }
}
