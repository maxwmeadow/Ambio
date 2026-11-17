// What the Getting Started tour opens for a stop, in the tutorial project, so
// the stop shows (and lets the person try) the real thing. Each opener
// returns how to put the app back, which runs when the person moves on or
// closes the tour.
import { TUTORIAL_SHEETS, type TourDemo } from '../../shared/tutorial'
import { emitCommand } from '../app/commands'
import { useConversationPreferences } from '../store/conversationPreferences'
import { useGraphStore } from '../store/graphStore'
import { useSheetStore } from '../store/sheetStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'

/** Undo whatever a demo put on screen. */
export type UndoDemo = () => Promise<void>

const nothing: UndoDemo = async () => {}

export function showDemo(demo: TourDemo): Promise<UndoDemo> {
  switch (demo) {
    case 'gift-cards-sheet': return showSheet(TUTORIAL_SHEETS.drawn)
    case 'refunds-sheet': return showSheet(TUTORIAL_SHEETS.proposed)
    case 'loyalty-build': return showBuild()
    case 'agent-conversation': return Promise.resolve(showConversation('ask'))
    case 'review-changes': return showReviewChanges()
    case 'infrastructure': return Promise.resolve(showInfrastructure())
    case 'code-editor': return Promise.resolve(showCodeEditor())
    case 'investigations': return Promise.resolve(showInvestigations())
  }
}

/** Lay one of Harbor's sheets over the Floor; whatever was showing comes back afterwards. */
async function showSheet(name: string): Promise<UndoDemo> {
  const workspaceId = useGraphStore.getState().currentProject?.id
  const before = useSheetStore.getState()
  const sheet = before.sheets.find(item => item.name === name)
  if (!workspaceId || !sheet) return nothing
  if (before.activeSheetId === sheet.id) return nothing
  const visible = before.visibleSheetIds.filter(id => id !== before.activeSheetId)
  const active = before.activeSheetId
  await before.openSheet(workspaceId, sheet.id, { exclusive: true })
  return async () => {
    await useSheetStore.getState().openSheet(workspaceId, null)
    for (const id of [...visible, ...(active ? [active] : [])]) await useSheetStore.getState().openSheet(workspaceId, id)
  }
}

/** Loyalty points laid over the Floor, with the work order that built it open beside it. */
async function showBuild(): Promise<UndoDemo> {
  const undoSheet = await showSheet(TUTORIAL_SHEETS.built)
  const undoConversation = showConversation('build')
  return async () => { await undoConversation(); await undoSheet() }
}

/** Message agent, open on one of Harbor's conversations: the question about checkout, or the Loyalty build. */
function showConversation(mode: 'ask' | 'build'): UndoDemo {
  const workspaceId = useGraphStore.getState().currentProject?.id
  if (!workspaceId) return nothing
  const wasOpen = document.documentElement.dataset.workbenchSidebarState === 'open'
  const question = useSheetStore.getState().messages.find(message => message.mode === mode)
  if (question) useConversationPreferences.setState({ requested: { workspaceId, threadId: question.threadId ?? question.id } })
  else window.dispatchEvent(new Event('ambio:open-agent-dispatch'))
  return async () => { if (!wasOpen) window.dispatchEvent(new Event('ambio:close-agent-dispatch')) }
}

/** Review Changes, open on what changed since Harbor's map was last reviewed. */
async function showReviewChanges(): Promise<UndoDemo> {
  const graph = useGraphStore.getState()
  if (graph.deltaReviewing) return nothing
  if (!(await graph.loadDelta())) return nothing
  const latest = useGraphStore.getState()
  if (!latest.delta?.claims?.length) return nothing
  latest.startDeltaReview()
  // Leaving without a decision keeps the changes unreviewed, for the next look.
  return async () => { if (useGraphStore.getState().deltaReviewing) useGraphStore.getState().endDeltaReview(false) }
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
