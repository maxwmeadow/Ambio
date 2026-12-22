import { useConversationPreferences } from '../store/conversationPreferences'
import { useCanvasFitView } from '../canvas/useCanvasFitView'
import { lazy, Suspense, useCallback, useEffect } from 'react'
import type { FitViewOptions } from '@xyflow/react'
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
import { CLOSE_TERMINAL_PANEL, MIN_WORKSPACE_WIDTH, useWorkbenchSidebars, WorkbenchSidebar } from './WorkbenchSidebars'
import { SidebarResizeHandle } from './SidebarResizeHandle'
import { usePanelStore } from '../store/panelStore'
import { Chevron } from './ui/Chevron'
import { DrawingsToggle } from './ui/DrawingsToggle'
import { InboxIcon } from './InboxIcon'
import { PROJECT_SEARCH_LABEL, COMMANDS, formatAccelerator } from '../../shared/appMenu'
import { STANDALONE_EDITOR } from '../../shared/editorFiles'
import { useSourcePreviewStore } from '../store/sourcePreviewStore'
import { useTutorialStore } from '../store/tutorialStore'
import { TUTORIAL_PROJECT_ID, TOUR_STOPS } from '../../shared/tutorial'
import { useMemoryStore } from '../store/memoryStore'
import { useHistoryStore } from '../store/historyStore'
import '../styles/terminal.css'
import '../styles/browser.css'
import { setBrowserPanelOpener } from '../browserLinks'

const TerminalPanel = lazy(() => import('./TerminalPanel'))
const BrowserPanel = lazy(() => import('./BrowserPanel'))

interface ToolbarProps {
  onSearch: () => void
  onManageAgentConnections: () => void
  covered?: boolean
}

export function Toolbar({
  onSearch, onManageAgentConnections, covered = false,
}: ToolbarProps) {
  const fitView = useCanvasFitView()
  const reviewingChanges = useHistoryStore(s => s.open)
  const memoryOpen = useMemoryStore(s => s.open)
  const selectionMode = useGraphStore(s => s.selectionMode)
  const setSelectionMode = useGraphStore(s => s.setSelectionMode)
  const placingNote = useGraphStore(s => s.placingNote)
  const setPlacingNote = useGraphStore(s => s.setPlacingNote)
  const workspaceId = useGraphStore(s => s.currentProject?.id ?? '')
  const codeOpen = useSourcePreviewStore(s => s.visible && s.workspaceId === workspaceId)
  const explorerOpen = useSourcePreviewStore(s => s.explorerOpen)
  const standaloneCode = useSourcePreviewStore(s => s.workspaceId === STANDALONE_EDITOR)
  const tutorialProject = workspaceId === TUTORIAL_PROJECT_ID
  const tutorialStop = useTutorialStore(state => tutorialProject && state.open ? TOUR_STOPS[state.stop] : undefined)
  const tutorialAgent = tutorialStop?.practice === 'agent'
  const projectName = useGraphStore(s => s.currentProject?.name)
  const minWorkspaceWidth = !codeOpen ? MIN_WORKSPACE_WIDTH
    : standaloneCode ? 320
    : reviewingChanges || memoryOpen ? 580
    : explorerOpen ? 530 : 320
  const { stackRef, agentOpen, terminalOpen, browserOpen, terminalMounted, browserMounted, order, setOpen, reset, panel, restoreMap, mapCollapsed, leading } = useWorkbenchSidebars(minWorkspaceWidth)
  const closeAgent = useCallback(() => setOpen('agent', false), [setOpen])
  const closeTerminal = useCallback(() => setOpen('terminal', false), [setOpen])
  const closeBrowser = useCallback(() => setOpen('browser', false), [setOpen])
  const requestedConversation = useConversationPreferences(s => s.requested)
  // Local links opened anywhere in Ambio show in the Browser panel.
  useEffect(() => {
    setBrowserPanelOpener(() => setOpen('browser', true))
    return () => setBrowserPanelOpener(undefined)
  }, [setOpen])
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
    'view.map': () => { restoreMap(); useSourcePreviewStore.getState().hide() },
    'view.search': restoreMap,
    'view.panelSheetRail': restoreMap,
    'view.infrastructure': restoreMap,
    'view.reviewChanges': restoreMap,
    'map.tidy': restoreMap,
    'view.code': () => { if (workspaceId) useSourcePreviewStore.getState().showEditor(workspaceId) },
    'view.terminal': () => {
      if (!tutorialStop || tutorialStop.id === 'tools') setOpen('terminal')
    },
    'view.browser': () => {
      if (!tutorialStop) setOpen('browser')
    },
    'map.lasso': () => { restoreMap(); setSelectionMode(!useGraphStore.getState().selectionMode) },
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
            <ChromeButton onClick={() => emitCommand('view.map')} label={COMMANDS['view.map'].label} tutorialTarget="map" active={!codeOpen && !mapCollapsed} ariaPressed={!codeOpen && !mapCollapsed}>
              <InboxIcon name="map" size={14} />
            </ChromeButton>
            <ChromeButton onClick={() => emitCommand('view.code')} label={COMMANDS['view.code'].label} tutorialTarget="code" active={codeOpen} ariaPressed={codeOpen}>
              <InboxIcon name="code" size={14} />
            </ChromeButton>
          </div>

          {!codeOpen && !mapCollapsed && <>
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
            <ChromeButton onClick={() => emitCommand('view.memory')} label="Memory" active={memoryOpen} ariaExpanded={memoryOpen}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M6 3h12v18l-6-4.5L6 21z" />
              </svg>
            </ChromeButton>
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
            <ChromeButton onClick={() => emitCommand('view.browser')} label="Browser" active={browserOpen} ariaExpanded={browserOpen}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
              </svg>
            </ChromeButton>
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
        {leading && !codeOpen && (
          <div className="ambio-map-rail">
            <SidebarResizeHandle {...panel(leading)} rail label="Resize map" />
            <div className="ambio-sheet-rail__titlebar">
              <DrawingsToggle open={false} onClick={() => {
                restoreMap()
                if (!usePanelStore.getState().sheetRail) emitCommand('view.panelSheetRail')
              }} />
            </div>
            <button type="button" className="ambio-map-rail__infra" aria-label="Open infrastructure" title="Open infrastructure"
              onClick={() => { restoreMap(); useGraphStore.getState().setInfraSidebarOpen(true) }}>
              <Chevron /><span className="ambio-infra-sidebar-tab__label">Infrastructure</span>
            </button>
            <button type="button" className="ambio-map-rail__restore" aria-label="Restore map" title="Restore map or drag the rail right"
              onClick={restoreMap}><Chevron size={15} /></button>
          </div>
        )}
        {order.map(sidebar => {
          const resize = panel(sidebar)
          const open = sidebar === 'agent' ? agentOpen : sidebar === 'terminal' ? terminalOpen : browserOpen
          return <WorkbenchSidebar key={sidebar} sidebar={sidebar} open={open} width={resize.width}>
            {visible => sidebar === 'browser'
              ? browserMounted && <ErrorBoundary resetKey={workspaceId} fallback={
                  <aside className="ambio-browser" aria-label="Browser" hidden={!visible}>
                    <header className="ambio-workbench-sidebar__header">
                      <div className="ambio-browser__tabs"><span className="ambio-terminal__idle">Browser</span></div>
                      <div className="ambio-browser__actions">
                        <button type="button" className="ambio-workbench-sidebar__action" aria-label="Hide browser" onClick={closeBrowser}>
                          <InboxIcon name="close" />
                        </button>
                      </div>
                    </header>
                    <p role="alert" className="ambio-browser__error">The browser could not open. Restart Ambio and try again.</p>
                  </aside>
                }>
                  <Suspense fallback={null}>
                    <BrowserPanel key={workspaceId} workspaceId={workspaceId} open={browserOpen} visible={visible}
                      resize={resize} onClose={closeBrowser} />
                  </Suspense>
                </ErrorBoundary>
              : sidebar === 'agent'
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
