import { useConversationPreferences } from '../store/conversationPreferences'
import { useCanvasFitView } from '../canvas/useCanvasFitView'
import { lazy, Suspense, useCallback, useEffect } from 'react'
import { useReactFlow, type FitViewOptions } from '@xyflow/react'
import { useGraphStore } from '../store/graphStore'
import { SendToAgentDialog } from './SendToAgentDialog'
import { useSheetStore, refreshInbox } from '../store/sheetStore'
import { ChromeButton } from './ui/ChromeButton'
import { InvestigationsMenu } from './InvestigationsMenu'
import { RecordingControl } from './RecordingControl'
import { WindowControls } from './ui/WindowControls'
import { AppMenuBar } from '../app/AppMenuBar'
import { AmbioWordmark } from './ui/AmbioBrand'
import { currentPlatform, emitCommand, useCommandHandlers } from '../app/commands'
import { ProposalDraftProgress } from './ProposalDraftProgress'
import { ProjectActivity } from './ProjectActivity'
import { BranchChip } from './BranchChip'
import { SessionStrip, CLOSE_AGENT_PANEL } from './SessionStrip'
import { BranchMapNotices, BranchMapSync, FloorBranchLabel, MapSwitchVeil } from './BranchMaps'
import { ProjectSwitcher } from './ProjectSwitcher'
import { ErrorBoundary } from './ErrorBoundary'
import { CLOSE_TERMINAL_PANEL, useWorkbenchSidebars, WorkbenchSidebar } from './WorkbenchSidebars'
import { InboxIcon } from './InboxIcon'
import { PROJECT_SEARCH_LABEL, COMMANDS, formatAccelerator } from '../../shared/appMenu'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { useTutorialStore } from '../store/tutorialStore'
import { TUTORIAL_PROJECT_ID, TOUR_STOPS } from '../../shared/tutorial'
import { useHistoryStore } from '../store/historyStore'
import '../styles/terminal.css'

const TerminalPanel = lazy(() => import('./TerminalPanel'))

interface ToolbarProps {
  onSearch: () => void
  onManageAgentConnections: () => void
  covered?: boolean
}

export function Toolbar({
  onSearch, onManageAgentConnections, covered = false,
}: ToolbarProps) {
  const { getNodes } = useReactFlow()
  const fitView = useCanvasFitView()
  const reviewingChanges = useHistoryStore(s => s.open)
  const selectionMode = useGraphStore(s => s.selectionMode)
  const setSelectionMode = useGraphStore(s => s.setSelectionMode)
  const placingNote = useGraphStore(s => s.placingNote)
  const setPlacingNote = useGraphStore(s => s.setPlacingNote)
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const codeOpen = useSourcePreviewStore(s => s.visible && s.workspaceId === workspaceId)
  const tutorialProject = workspaceId === TUTORIAL_PROJECT_ID
  const tutorialStop = useTutorialStore(state => tutorialProject && state.open ? TOUR_STOPS[state.stop] : undefined)
  const tutorialAgent = tutorialStop?.practice === 'agent'
  const projectName = useGraphStore(s => s.currentProject?.name)
  const { stackRef, agentOpen, terminalOpen, terminalMounted, order, setOpen, reset, panel } = useWorkbenchSidebars()
  const closeAgent = useCallback(() => setOpen('agent', false), [setOpen])
  const closeTerminal = useCallback(() => setOpen('terminal', false), [setOpen])
  const requestedConversation = useConversationPreferences(s => s.requested)
  // A session square folds the panel away when its conversation is the one open.
  useEffect(() => {
    const close = () => setOpen('agent', false)
    window.addEventListener(CLOSE_AGENT_PANEL, close)
    window.addEventListener(CLOSE_TERMINAL_PANEL, closeTerminal)
    return () => {
      window.removeEventListener(CLOSE_AGENT_PANEL, close)
      window.removeEventListener(CLOSE_TERMINAL_PANEL, closeTerminal)
    }
  }, [closeTerminal, setOpen])
  const queuedMsgs = useConversationPreferences(s => s.attention[workspaceId] ?? 0)

  useEffect(() => {
    reset(useConversationPreferences.getState().requested?.workspaceId === workspaceId)
    if (!workspaceId) return
    void refreshInbox(workspaceId)
    const timer = setInterval(() => { void useSheetStore.getState().fetchSheets(workspaceId) }, 5000)
    return () => clearInterval(timer)
  }, [workspaceId, reset])
  useEffect(() => {
    if (requestedConversation?.workspaceId === workspaceId) setOpen('agent', true)
  }, [requestedConversation, workspaceId, setOpen])

  useCommandHandlers(covered ? {} : {
    'view.map': () => useSourcePreviewStore.getState().hide(),
    'view.code': () => { if (workspaceId) useSourcePreviewStore.getState().showEditor(workspaceId) },
    'view.terminal': () => {
      if (!tutorialStop || tutorialStop.id === 'tools') setOpen('terminal')
    },
    'view.fitView': () => fitView({ padding: 0.15, duration: 850 }),
    // Frames what is selected; with nothing selected it frames the inspected node.
    'view.zoomSelection': () => {
      const selected = getNodes().filter(node => node.selected).map(node => ({ id: node.id }))
      const fallback = useGraphStore.getState().selectedNodeId
      const nodes = selected.length > 0 ? selected : fallback ? [{ id: fallback }] : []
      if (nodes.length > 0) void fitView({ nodes, padding: 0.3, duration: 600, maxZoom: 1.6 })
    },
    'map.lasso': () => setSelectionMode(!useGraphStore.getState().selectionMode),
  })

  useEffect(() => {
    const openDispatch = () => setOpen('agent', true)
    window.addEventListener('ambio:open-agent-dispatch', openDispatch)
    return () => window.removeEventListener('ambio:open-agent-dispatch', openDispatch)
  }, [setOpen])
  useEffect(() => { if (!covered) void window.ambio?.setTitleBarHeight?.(34) }, [covered])
  useEffect(() => {
    const frame = (event: Event) => {
      const options = (event as CustomEvent<FitViewOptions>).detail
      void fitView({ ...options, duration: 0 })
    }
    window.addEventListener('ambio:tour-fit', frame)
    return () => window.removeEventListener('ambio:tour-fit', frame)
  }, [fitView])

  return (
    <>
      <header className="ambio-toolbar" data-tour-agent-layout={tutorialAgent || tutorialStop?.id === 'compare' || undefined}>
      <div className="ambio-title-strip">
        <div className="ambio-title-strip__identity">
          <AmbioWordmark reversed />
          <AppMenuBar />
        </div>
        <WindowControls />
      </div>

      <div className="ambio-command-strip">
        {/* Project and view tools on the left, search and panel controls on the right. */}
        <div className="ambio-command-strip__start">
          <div className="ambio-location" aria-label="Where you are">
            {projectName && <ProjectSwitcher key={workspaceId} workspaceId={workspaceId} projectName={projectName} />}
            {/* Boundaried: a malformed checkouts response once blanked the whole
                workbench through the panel this replaced. */}
            <ErrorBoundary fallback={null}>
              <BranchChip workspaceId={workspaceId} />
            </ErrorBoundary>
          </div>

          <div className="ambio-command-separator" />

          <div className="ambio-command-group ambio-segmented" role="group" aria-label="Workspace view">
            <ChromeButton onClick={() => emitCommand('view.map')} label={COMMANDS['view.map'].label} tutorialTarget="map" active={!codeOpen} ariaPressed={!codeOpen}>
              <InboxIcon name="map" size={14} />
            </ChromeButton>
            <ChromeButton onClick={() => emitCommand('view.code')} label={COMMANDS['view.code'].label} tutorialTarget="code" active={codeOpen} ariaPressed={codeOpen}>
              <InboxIcon name="code" size={14} />
            </ChromeButton>
          </div>

          {!codeOpen && <>
          <div className="ambio-command-group ambio-segmented" role="group" aria-label="Canvas tool">
            <ChromeButton
              onClick={() => { setSelectionMode(false); setPlacingNote(false) }}
              label="Select"
              active={!selectionMode && !placingNote}
              ariaPressed={!selectionMode && !placingNote}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M5 3l14 8-6 2-3 6z"/>
              </svg>
            </ChromeButton>
            <ChromeButton
              onClick={() => setSelectionMode(!selectionMode)}
              label="Lasso Select"
              visualLabel="Lasso"
              active={selectionMode}
              ariaPressed={selectionMode}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 3"/>
              </svg>
            </ChromeButton>
            <ChromeButton
              onClick={() => setPlacingNote(!placingNote)}
              label="Note: click to place or drag to size"
              tutorialTarget="add-note"
              visualLabel="Note"
              active={placingNote}
              ariaPressed={placingNote}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M4 4h16v11l-5 5H4z"/><path d="M15 20v-5h5"/>
              </svg>
            </ChromeButton>
          </div>

          <div className="ambio-command-separator" />

          <div className="ambio-command-group">
            <RecordingControl workspaceId={workspaceId} />
            <ChromeButton
              onClick={() => emitCommand('view.reviewChanges')}
              label="Review Changes"
              tutorialTarget="review-changes"
              active={reviewingChanges}
              ariaExpanded={reviewingChanges}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M9 5H5v16h14V5h-4M9 3h6v4H9zM8 14l3 3 5-6"/>
              </svg>
            </ChromeButton>
            <InvestigationsMenu workspaceId={workspaceId} trigger />
          </div>
          </>}
        </div>

        <div className="ambio-command-strip__end">
          <div className="ambio-command-group ambio-command-group--search">
            <ChromeButton onClick={onSearch} label={PROJECT_SEARCH_LABEL} tutorialTarget="search" ariaHasPopup="dialog"
              shortcut={formatAccelerator(COMMANDS['view.search'].accelerator!, currentPlatform())}>
              <InboxIcon name="search" size={14} />
            </ChromeButton>
          </div>
          <div className="ambio-command-group ambio-segmented" role="group" aria-label="Right panels">
            <ChromeButton onClick={() => emitCommand('view.terminal')} label="Terminal" tutorialTarget="terminal" active={terminalOpen} ariaExpanded={terminalOpen}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m4 5 6 6-6 6M12 19h8" /></svg>
            </ChromeButton>
            <ChromeButton
              onClick={() => setOpen('agent')}
              label={queuedMsgs > 0 ? `Message agent (${queuedMsgs} ${queuedMsgs === 1 ? 'unread conversation' : 'unread conversations'})` : 'Message agent'}
              visualLabel="Message agent"
              tutorialTarget="message-agent"
              active={agentOpen || queuedMsgs > 0}
              ariaExpanded={agentOpen}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
              </svg>
              {queuedMsgs > 0 && <span className="ambio-command-badge">{queuedMsgs}</span>}
            </ChromeButton>
          </div>
        </div>
      </div>

      </header>
      <ProjectActivity key={workspaceId} workspaceId={workspaceId} />
      <BranchMapSync workspaceId={workspaceId} />
      <SessionStrip />
      <MapSwitchVeil />
      <FloorBranchLabel />
      <BranchMapNotices />
      <ProposalDraftProgress key={`draft:${workspaceId}`} workspaceId={workspaceId} />
      <div className="ambio-workbench-sidebars" ref={stackRef} data-code-view={codeOpen || undefined}>
        {order.map(sidebar => {
          const resize = panel(sidebar)
          return <WorkbenchSidebar key={sidebar} sidebar={sidebar} open={sidebar === 'agent' ? agentOpen : terminalOpen} width={resize.width}>
            {visible => sidebar === 'agent'
              ? <SendToAgentDialog key={workspaceId} isOpen={agentOpen} visible={visible} onClose={closeAgent} tutorial={tutorialAgent}
                  onManageConnections={onManageAgentConnections} resize={resize} />
              // Harbor's practice shell must release the sample folder when the panel closes.
              : (tutorialProject ? visible : terminalMounted) && <ErrorBoundary resetKey={workspaceId} fallback={
                  <aside className="ambio-terminal" aria-label="Terminal" data-tutorial-target="terminal-panel" hidden={!visible}>
                    <header className="ambio-workbench-sidebar__header ambio-terminal__header">
                      <div className="ambio-terminal__tabs"><span className="ambio-terminal__idle">Terminal</span></div>
                      <div className="ambio-terminal__actions">
                        <button type="button" className="ambio-workbench-sidebar__action" aria-label="Hide terminal" onClick={closeTerminal}>
                          <InboxIcon name="close" />
                        </button>
                      </div>
                    </header>
                    <p role="alert" className="ambio-terminal__error">Terminal could not open. Restart Ambio and try again.</p>
                  </aside>
                }>
                  <Suspense fallback={null}>
                    <TerminalPanel key={workspaceId} workspaceId={workspaceId} open={terminalOpen} visible={visible}
                      resize={resize} onClose={closeTerminal} />
                  </Suspense>
                </ErrorBoundary>}
          </WorkbenchSidebar>
        })}
      </div>
    </>
  )
}
