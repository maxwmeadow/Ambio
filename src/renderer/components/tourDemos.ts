// What the Getting Started tour opens for a stop, in the tutorial project, so
// the stop shows (and lets the person try) the real thing. Each opener
// returns how to put the app back, which runs when the person moves on or
// closes the tour.
//
// Openers and their undos run strictly one after another (a queue): paging
// quickly back and forth must never let one stop record another stop's sheet
// or panel as "what was open before", or undo out of order.
import { flushSync } from 'react-dom'
import { CLOSE_AGENT_PANEL, CLOSE_TERMINAL_PANEL } from './WorkbenchSidebars'
import { TUTORIAL_ASK, TUTORIAL_CHECKOUT_FILES, TUTORIAL_MOVE, TUTORIAL_SHEETS, type TourDemo } from '../../shared/tutorial'
import { emitCommand } from '../app/commands'
import { useConversationPreferences } from '../store/conversationPreferences'
import { useHistoryStore } from '../store/historyStore'
import { useDrawerStore, type MapDrawer } from '../store/drawerStore'
import { useGraphStore } from '../store/graphStore'
import { useMemoryStore } from '../store/memoryStore'
import { refreshInbox, useSheetStore } from '../store/sheetStore'
import { useTutorialStore } from '../store/tutorialStore'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'

/** Undo whatever a demo put on screen. */
export type UndoDemo = () => Promise<void>

export interface ShownDemo {
  undo: UndoDemo
  /**
   * What the stop expected was not there: the person changed Harbor (deleted
   * a sheet, decided the proposal, marked the changes reviewed).
   */
  missing?: boolean
}

const nothing: UndoDemo = async () => {}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

let queue: Promise<unknown> = Promise.resolve()
/** Run after everything the tour already asked for has finished. */
export function enqueueTourWork<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work)
  queue = next.catch(() => {})
  return next
}

/** Open what a stop shows, in turn. A stop with no demo still waits its turn. */
export function showDemo(demo: TourDemo | undefined, isActive: () => boolean): Promise<ShownDemo> {
  return enqueueTourWork(async () => {
    if (!demo || !isActive()) return { undo: nothing }
    try {
      return await open(demo)
    } catch {
      return { undo: nothing, missing: true }
    }
  })
}

async function open(demo: TourDemo): Promise<ShownDemo> {
  switch (demo) {
    case 'gift-cards-sheet': return showSheet(TUTORIAL_SHEETS.drawn, 1)
    case 'refunds-sheet': return showProposal()
    case 'loyalty-build': return showBuild()
    case 'agent-conversation': return showPracticeAgent()
    case 'move-file': return showMoveFile()
    case 'review-changes': return showReviewChanges()
    case 'drawings': return showDrawer('drawings')
    case 'sessions': return showSessions()
    case 'infrastructure': return showDrawer('infra')
    case 'memory': return showMemory()
    case 'code-editor': return showCodeEditor()
    case 'investigations': return showInvestigations()
  }
}

/** The panels never take this long to move; a stuck one must not hold the tour. */
const LAYOUT_SETTLE_MS = 1500
const SCENE_STILL_FRAMES = 5
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))

/**
 * Wait until the panels beside the map have stopped moving. A panel that
 * changes course midway cancels one animation and starts another, so look
 * again after each until none is left.
 */
async function waitForSidebarLayout() {
  const deadline = performance.now() + LAYOUT_SETTLE_MS
  await nextFrame(); await nextFrame()
  const workbench = document.querySelector('.ambio-project-workbench')
  for (let moving = workbench?.getAnimations() ?? []; moving.length && performance.now() < deadline; moving = workbench?.getAnimations() ?? []) {
    await Promise.race([Promise.allSettled(moving.map(animation => animation.finished)), sleep(deadline - performance.now())])
    await nextFrame()
  }
  // Let the canvas apply the last width change before measuring the next view.
  await nextFrame(); await nextFrame()
}

/**
 * Wait until a sheet just opened is on the map and its own opening camera move
 * is over. The canvas holds nothing while it prepares a sheet, and a frame
 * asked for then is dropped, leaving the view of the stop before.
 */
async function waitForSheetScene() {
  const deadline = performance.now() + LAYOUT_SETTLE_MS
  const view = () => {
    const canvas = document.querySelector('[data-tutorial-target="canvas"]')
    const nodes = canvas?.querySelectorAll('.react-flow__node').length ?? 0
    return nodes ? `${nodes} ${canvas?.querySelector('.react-flow__viewport')?.getAttribute('style')}` : ''
  }
  // The Floor is still up for the first frames after a sheet opens.
  await nextFrame(); await nextFrame()
  for (let last = '', still = 0; still < SCENE_STILL_FRAMES && performance.now() < deadline;) {
    await nextFrame()
    const now = view()
    still = now && now === last ? still + 1 : 0
    last = now
  }
}

/**
 * Close Message agent and wait for the map to take its room back. The map
 * moves with its edge while the panel slides, so a stop that framed it sooner
 * would see its frame pushed off the side.
 */
async function closeAgentPanel() {
  window.dispatchEvent(new Event(CLOSE_AGENT_PANEL))
  await waitForSidebarLayout()
}

function workspace() {
  return useGraphStore.getState().currentProject?.id ?? null
}

/** Show only `sheetId` (or the Floor, for null); returns how to bring back what was showing. */
async function showOnly(workspaceId: string, sheetId: string | null): Promise<UndoDemo> {
  const before = useSheetStore.getState()
  const visible = before.visibleSheetIds.filter(id => id !== before.activeSheetId)
  const active = before.activeSheetId
  if (active === sheetId && visible.length === 0) return nothing
  await before.openSheet(workspaceId, null)
  if (sheetId) await useSheetStore.getState().openSheet(workspaceId, sheetId, { exclusive: true })
  return async () => {
    if (workspaceId !== workspace()) return
    await useSheetStore.getState().openSheet(workspaceId, null)
    for (const id of [...visible, ...(active ? [active] : [])]) {
      if (useSheetStore.getState().sheets.some(sheet => sheet.id === id)) await useSheetStore.getState().openSheet(workspaceId, id)
    }
  }
}

/** Lay one of Harbor's sheets over the Floor. */
async function showSheet(name: string, depth?: number): Promise<ShownDemo> {
  const workspaceId = workspace()
  if (!workspaceId) return { undo: nothing, missing: true }
  const findSheet = () => useSheetStore.getState().sheets.find(item => item.name === name)
  if (!findSheet()) await useSheetStore.getState().fetchSheets(workspaceId)
  const sheet = findSheet()
  if (!sheet || workspaceId !== workspace()) return { undo: nothing, missing: true }
  window.dispatchEvent(new Event('ambio:tour-clear-selection'))
  const undoSheet = await showOnly(workspaceId, sheet.id)
  if (depth === undefined || workspaceId !== workspace()) {
    await waitForSheetScene()
    return { undo: undoSheet }
  }
  // Keep the example visible inside Commerce when fit would close the parent.
  window.dispatchEvent(new CustomEvent('ambio:tour-depth', { detail: depth }))
  await waitForSheetScene()
  return { undo: async () => {
    if (workspaceId === workspace()) window.dispatchEvent(new CustomEvent('ambio:tour-depth'))
    await undoSheet()
  } }
}

/** Refunds, with the agent's proposal still waiting under To review. */
async function showProposal(): Promise<ShownDemo> {
  // To review is part of Drawings. Next waits for the approval, so the list
  // must be on screen however the person left the drawer.
  const drawer = await showDrawer('drawings')
  const sheetShown = await showSheet(TUTORIAL_SHEETS.proposed, 1)
  const shown: ShownDemo = { ...sheetShown, undo: async () => { await sheetShown.undo(); await drawer.undo() } }
  if (shown.missing) return shown
  const sheet = useSheetStore.getState().sheets.find(item => item.name === TUTORIAL_SHEETS.proposed)
  const layer = sheet ? useSheetStore.getState().layersById[sheet.id] : undefined
  if (layer?.planned.some(node => node.name === 'Refunds' && node.approvalStatus === 'approved')) {
    useTutorialStore.getState().completePractice('approve')
    return shown
  }
  const pending = !!layer && (layer.planned.some(node => node.approvalStatus === 'pending')
    || layer.plannedEdges.some(edge => edge.approvalStatus === 'pending'))
  return { ...shown, missing: !pending }
}

/**
 * Message agent, open on Harbor's saved build with no sheet showing. The
 * message box attaches whatever
 * sheet is open to the person's draft, and the tour must not leave one there.
 */
async function openBuildConversation(): Promise<ShownDemo> {
  const workspaceId = workspace()
  if (!workspaceId) return { undo: nothing, missing: true }
  if (useSheetStore.getState().workspaceId !== workspaceId) await useSheetStore.getState().fetchSheets(workspaceId)
  await refreshInbox(workspaceId)
  if (workspaceId !== workspace()) return { undo: nothing, missing: true }
  const message = useSheetStore.getState().messages.find(item => !item.plan && item.sentSheetName === TUTORIAL_SHEETS.built)
  if (!message) return { undo: nothing, missing: true }
  const undoSheets = await showOnly(workspaceId, null)
  emitCommand('agent.message')
  useConversationPreferences.setState({ requested: { workspaceId, threadId: message.threadId ?? message.id } })
  await waitForSidebarLayout()
  return {
    undo: async () => {
      await closeAgentPanel()
      await undoSheets()
    },
  }
}

async function showPracticeAgent(): Promise<ShownDemo> {
  const workspaceId = workspace()
  if (!workspaceId) return { undo: nothing, missing: true }
  const undoSheets = await showOnly(workspaceId, null)
  emitCommand('agent.message')
  window.dispatchEvent(new Event('ambio:tour-clear-selection'))
  window.dispatchEvent(new CustomEvent('ambio:tour-depth', { detail: 3 }))
  await waitForSidebarLayout()
  const { files, systems } = useGraphStore.getState()
  // The files the agent visits, and the system its question hangs on.
  const nodes = [
    ...files.filter(file => TUTORIAL_CHECKOUT_FILES.some(path => path === file.relPath)),
    ...systems.filter(system => system.name === TUTORIAL_ASK.system),
  ].map(({ id }) => ({ id }))
  window.dispatchEvent(new CustomEvent('ambio:tour-fit', {
    detail: { nodes, maxZoom: 0.9, padding: { top: '145px', right: '42px', bottom: '195px', left: '34px' } },
  }))
  return { undo: async () => {
    await closeAgentPanel()
    window.dispatchEvent(new CustomEvent('ambio:tour-depth'))
    await undoSheets()
  } }
}

async function showMoveFile(): Promise<ShownDemo> {
  const workspaceId = workspace()
  if (!workspaceId) return { undo: nothing, missing: true }
  const undoSheets = await showOnly(workspaceId, null)
  const targetIds = () => {
    const { files, systems } = useGraphStore.getState()
    return [files.find(file => file.relPath === TUTORIAL_MOVE.file)?.id,
      systems.find(system => system.name === TUTORIAL_MOVE.system)?.id]
  }
  for (let attempt = 0; attempt < 30 && targetIds().some(id => !id); attempt++) await sleep(100)
  const [file, system] = targetIds()
  if (!file || !system || workspaceId !== workspace()) return { undo: undoSheets, missing: true }
  if (useGraphStore.getState().files.find(item => item.id === file)?.systemId === system) {
    useTutorialStore.getState().completePractice('move-file')
  }
  window.dispatchEvent(new Event('ambio:tour-clear-selection'))
  window.dispatchEvent(new CustomEvent('ambio:tour-depth', { detail: 3 }))
  const fit = () => window.dispatchEvent(new CustomEvent('ambio:tour-fit', {
    detail: {
      nodes: [{ id: file }, { id: system }],
      padding: { top: '136px', right: '42px', bottom: '196px', left: '42px' },
      maxZoom: 1.1,
    },
  }))
  await sleep(150)
  fit()
  window.addEventListener('resize', fit)
  return { undo: async () => {
    window.removeEventListener('resize', fit)
    window.dispatchEvent(new CustomEvent('ambio:tour-depth'))
    // The file just moved is still selected.
    window.dispatchEvent(new Event('ambio:tour-clear-selection'))
    await undoSheets()
  } }
}

/** The Loyalty work order open beside the completed system on the Floor. */
async function showBuild(): Promise<ShownDemo> {
  const conversation = await openBuildConversation()
  if (conversation.missing) return conversation
  window.dispatchEvent(new Event('ambio:tour-clear-selection'))
  window.dispatchEvent(new CustomEvent('ambio:tour-depth', { detail: 1 }))
  const commerce = useGraphStore.getState().systems.find(system => system.name === 'Commerce')
  const fit = () => {
    const compact = window.innerWidth <= 1200
    window.dispatchEvent(new CustomEvent('ambio:tour-fit', {
      detail: { nodes: commerce ? [{ id: commerce.id }] : undefined, maxZoom: 0.9,
        padding: { top: compact ? '108px' : '140px', right: '36px', bottom: compact ? '286px' : '330px', left: '36px' } },
    }))
  }
  fit()
  window.addEventListener('resize', fit)
  return { undo: async () => {
    window.removeEventListener('resize', fit)
    window.dispatchEvent(new CustomEvent('ambio:tour-depth'))
    await conversation.undo()
  } }
}

/** Open the checkout’s Map and Code history. */
async function showReviewChanges(): Promise<ShownDemo> {
  const workspaceId = workspace()
  if (!workspaceId) return { undo: nothing, missing: true }
  const history = useHistoryStore.getState()
  if (history.open) return { undo: nothing }
  useHistoryStore.setState({ open: true })
  await history.load(workspaceId)
  return { undo: async () => history.close() }
}

/**
 * One of the left drawer's lists, whichever the person last left open (or
 * none), and that choice back again afterwards.
 */
async function showDrawer(drawer: MapDrawer): Promise<ShownDemo> {
  const before = useDrawerStore.getState().map
  if (before === drawer) return { undo: nothing }
  useDrawerStore.getState().setMap(drawer)
  // The map is as wide as the drawer leaves it: whatever frames it next
  // must measure the settled width.
  await waitForSidebarLayout()
  return { undo: async () => {
    // The person may have picked another list meanwhile; that one stays.
    if (useDrawerStore.getState().map !== drawer) return
    useDrawerStore.getState().setMap(before)
    await waitForSidebarLayout()
  } }
}

/** Harbor's conversations, listed beside the whole Floor. */
async function showSessions(): Promise<ShownDemo> {
  const workspaceId = workspace()
  if (!workspaceId) return { undo: nothing, missing: true }
  const undoSheets = await showOnly(workspaceId, null)
  const drawer = await showDrawer('sessions')
  return { undo: async () => {
    // Opening a session opens its conversation on the right.
    await closeAgentPanel()
    await drawer.undo()
    await undoSheets()
  } }
}

async function showMemory(): Promise<ShownDemo> {
  const workspaceId = workspace()
  if (!workspaceId) return { undo: nothing, missing: true }
  const memory = useMemoryStore.getState()
  if (!memory.open || memory.workspaceId !== workspaceId) memory.toggle(workspaceId)
  await useMemoryStore.getState().load()
  return { undo: async () => useMemoryStore.getState().close() }
}

async function closeTutorialTerminal() {
  if (!document.querySelector('.ambio-workbench-sidebar[data-sidebar="terminal"]:not([hidden])')) return
  window.dispatchEvent(new Event(CLOSE_TERMINAL_PANEL))
  await waitForSidebarLayout()
}

async function showCodeEditor(): Promise<ShownDemo> {
  const workspaceId = workspace()
  const editor = useSourcePreviewStore.getState()
  if (!workspaceId) return { undo: nothing, missing: true }
  const wasShowing = editor.visible && editor.workspaceId === workspaceId
  if (!wasShowing) {
    const pricing = useGraphStore.getState().files.find(file => file.relPath === 'src/orders/pricing.ts')
    if (pricing) editor.open({ fileId: pricing.id, workspaceId, name: 'pricing.ts', wholeFile: true, lineStart: 1, lineEnd: 1 })
    else editor.showEditor(workspaceId)
  }
  return { undo: async () => {
    if (workspaceId !== workspace()) return
    await closeTutorialTerminal()
    if (!wasShowing && workspaceId === workspace()) flushSync(() => useSourcePreviewStore.getState().hide())
  } }
}

/** The saved investigations list, opened and closed by its own toggle command. */
async function showInvestigations(): Promise<ShownDemo> {
  const isOpen = () => document.querySelector('[data-tutorial-target="investigations-menu"]') !== null
  const workspaceId = workspace()
  await closeTutorialTerminal()
  if (!workspaceId || workspaceId !== workspace()) return { undo: nothing }
  // The toolbar's Investigations trigger is mounted on the Map.
  const editor = useSourcePreviewStore.getState()
  if (editor.visible && editor.workspaceId === workspaceId) flushSync(editor.hide)
  if (!isOpen()) flushSync(() => emitCommand('investigation.browse'))
  // Commit the popover's removal before the next lesson measures its spotlight.
  return { undo: async () => { if (isOpen()) flushSync(() => emitCommand('investigation.browse')) } }
}
