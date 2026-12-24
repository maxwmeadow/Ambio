import { decodeCanvasSnapshot } from './store/snapshotLoader'
import React, { lazy, Suspense, useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { ReactFlowProvider } from '@xyflow/react'

import { AmbioCanvas } from './canvas/AmbioCanvas'
import { subscribeToDeltaRefresh } from './canvas/deltaRefresh'
import { Toolbar } from './components/Toolbar'
import { DetailPanel } from './components/DetailPanel'
import { SystemColorWheelHost } from './components/SystemColorPicker'
import { BinDragGhostLayer } from './components/BinDragGhostLayer'
import { SearchBar } from './components/SearchBar'
import { useSourcePreviewStore } from './store/sourcePreviewStore'
import { openEditorFile } from './canvas/openFileCode'
import { SourcePreviewHost } from './components/SourcePreviewHost'
import { WorkbenchTitleBar } from './components/ui/WorkbenchTitleBar'
import { STANDALONE_EDITOR, type EditorOpenRequest } from '../shared/editorFiles'
import { ModelExplorer } from './components/ModelExplorer'
import { InjectConfirmBanner } from './components/InjectConfirmBanner'
import { PaperTextureDefs } from './canvas/nodes/PaperTexture'
import { ReviewChangesPanel } from './components/ReviewChangesPanel'
import { MemoryPanel } from './components/MemoryPanel'
import { useMemoryStore } from './store/memoryStore'
import { useHistoryStore } from './store/historyStore'
import { HISTORY_REFRESH } from '../shared/changeHistory'
import { ArchitectureProposalPanel } from './components/ArchitectureProposalPanel'
import { CasePanel } from './components/CasePanel'
import { TourCard } from './components/TourCard'
import { TourWelcome } from './components/TourWelcome'
import { PreviewNotice } from './components/PreviewNotice'
import { FirstRunCurtain } from './components/FirstRunCurtain'
import { InterruptionLane } from './components/InterruptionLane'
import { EmptyIndexNotice } from './components/EmptyIndexNotice'
import { HomeScreen } from './screens/HomeScreen'
import { ProjectSetupScreen } from './screens/ProjectSetupScreen'
import { ProjectReviewScreen } from './screens/ProjectReviewScreen'
import { ConnectAgentScreen } from './screens/ConnectAgentScreen'
import { isCanvasSourceFile } from '../shared/fileKinds'
import {
  migrateLegacyProjectLifecycle,
} from './projectLocalState'

import { useGraphStore, connectToArchd, disconnectFromArchd } from './store/graphStore'
import { useTutorialStore } from './store/tutorialStore'
import { TOUR_STOPS, TUTORIAL_PROJECT_ID } from '../shared/tutorial'
import { raiseDecision, raiseFailure, raiseInvitation, raiseNotice, resolveInterruption, useInterruptionStore } from './store/interruptionStore.ts'
import { useUpdateStatus } from './useUpdateStatus'
import { emitCommand, useCommandHandlers, useOpenRecent } from './app/commands'
import { useConversationPreferences } from './store/conversationPreferences'
import { useSheetStore } from './store/sheetStore'
import { resumeDecision } from '../shared/sessionResume.ts'
import { useRegistryStore } from './store/registryStore'
import { useProposalStore } from './store/architectureProposalStore'
import { MapDrawer } from './components/MapDrawer'
import { SheetMarkdown } from './components/SheetMarkdown'
import { usePanelStore } from './store/panelStore'
import { useDrawerStore } from './store/drawerStore'
import type { ProjectConfig } from '../shared/types'
import {
  completeSourceBoundaries,
  projectAwaitsMapping,
  projectHasEnteredWorkbench,
  projectSetupInProgress,
  projectUsesBlankSetup,
  resolveProjectSourceBoundaries,
  sourceBoundariesAreComplete,
} from '../shared/projectLifecycle'
import { useShallow } from 'zustand/react/shallow'

import { demoSnapshot } from './demo/demoGraph'
import { ErrorBoundary } from './components/ErrorBoundary'
import { archdApi, waitForArchdPorts } from './archdEndpoint.ts'
import { canRedo, canUndo, clearUndo, redoNext, undoLast } from './canvas/undoStack.ts'

// The document reader parses HTML and emoji; it loads when Documents opens.
const DocumentsPanel = lazy(() => import('./components/DocumentsPanel').then(module => ({ default: module.DocumentsPanel })))

const APP_PARAMS = new URLSearchParams(window.location.search)
const E2E_MODE = APP_PARAMS.get('e2e') === '1'
const E2E_HOME = E2E_MODE && APP_PARAMS.get('home') === '1'
const E2E_SETUP = E2E_MODE && APP_PARAMS.get('setup') === '1'
const E2E_CONNECT = E2E_MODE && APP_PARAMS.get('connect') === '1'
const E2E_REVIEW = E2E_MODE && APP_PARAMS.get('review') === '1'
const E2E_BLANK_PROJECT = E2E_MODE && APP_PARAMS.get('blank') === '1'
const E2E_EDITOR_LAUNCH = E2E_MODE && APP_PARAMS.get('editorLaunch') === '1'
const E2E_PROJECT_BASE: ProjectConfig = {
  id: 'demo',
  name: 'Ambio Canvas Fixture',
  // The suite passes a real fixture folder; without one nothing is browsable.
  rootPath: APP_PARAMS.get('root') ?? '/ambio-e2e',
  ignoredPaths: [],
  languageOverrides: {},
  layoutPreferences: { zoom: 1, panX: 0, panY: 0 },
  openedAt: 0,
}
const E2E_PROJECTS: Record<string, ProjectConfig> = {
  commerce: { ...E2E_PROJECT_BASE, id: 'fixture-commerce', name: 'Harbor Checkout', rootPath: '/fixtures/harbor-checkout' },
  service: { ...E2E_PROJECT_BASE, id: 'fixture-service', name: 'Northstar API', rootPath: '/fixtures/northstar-api' },
  operations: { ...E2E_PROJECT_BASE, id: 'fixture-operations', name: 'Relay Operations', rootPath: '/fixtures/relay-operations' },
}
const E2E_FIXTURE = APP_PARAMS.get('fixture') ?? ''
const E2E_PROJECT = E2E_PROJECTS[E2E_FIXTURE] ?? E2E_PROJECT_BASE
const E2E_FIXTURE_SYSTEMS: Record<string, Record<string, string>> = {
  commerce: { sys_canvas: 'Checkout', sys_daemon: 'Payments API', sys_mcp: 'Retry Worker', sys_shared: 'Shared Contracts', sys_nodes: 'Cart UI', sys_db: 'Payment Store' },
  service: { sys_canvas: 'Public API', sys_daemon: 'Request Handler', sys_mcp: 'Job Queue', sys_shared: 'API Contracts', sys_nodes: 'Auth Middleware', sys_db: 'Event Store' },
  operations: { sys_canvas: 'Incident Console', sys_daemon: 'Routing API', sys_mcp: 'Job Queue', sys_shared: 'Event Contracts', sys_nodes: 'Alert Views', sys_db: 'Audit Store' },
}
const E2E_FIXTURE_FILES: Record<string, string[]> = {
  commerce: ['src/checkout/Checkout.tsx', 'src/checkout/cart.ts', 'src/checkout/retry.ts', 'src/cart/Cart.tsx', 'src/cart/Item.tsx', 'src/cart/Price.tsx', 'api/payments/main.go', 'api/payments/charge.go', 'api/payments/retry.go', 'api/payments/watch.go', 'api/store/db.go', 'api/store/payments.go', 'workers/retry.ts', 'src/shared/contracts.ts'],
  service: ['src/api/PublicApi.ts', 'src/api/routes.ts', 'src/api/timeout.ts', 'src/auth/Auth.ts', 'src/auth/token.ts', 'src/auth/policy.ts', 'api/handler/main.go', 'api/handler/request.go', 'api/handler/response.go', 'api/handler/watch.go', 'api/events/db.go', 'api/events/store.go', 'jobs/worker.ts', 'src/shared/contracts.ts'],
  operations: ['src/incidents/Console.tsx', 'src/incidents/routes.ts', 'src/incidents/alerts.ts', 'src/alerts/Alert.tsx', 'src/alerts/Status.tsx', 'src/alerts/Timeline.tsx', 'api/routing/main.go', 'api/routing/incident.go', 'api/routing/escalation.go', 'api/routing/watch.go', 'api/audit/db.go', 'api/audit/store.go', 'jobs/queue.ts', 'src/shared/events.ts'],
}
// The deterministic canvas fixture predates inferred-system filtering. Its
// six named systems are authored test data, not classifier guesses; stamp that
// explicitly so E2E continues to exercise the full Floor rather than silently
// turning into a one-system fixture.
const E2E_SNAPSHOT = {
  ...demoSnapshot,
  workspaceId: E2E_PROJECT.id,
  systems: demoSnapshot.systems.map(system => ({ ...system, workspaceId: E2E_PROJECT.id, name: E2E_FIXTURE_SYSTEMS[E2E_FIXTURE]?.[system.id] ?? system.name, source: 'user' as const })),
  files: demoSnapshot.files.map((file, index) => {
    const relPath = E2E_FIXTURE_FILES[E2E_FIXTURE]?.[index] ?? file.relPath
    return { ...file, rootId: E2E_FIXTURE_FILES[E2E_FIXTURE] ? `root-${E2E_FIXTURE}` : file.rootId, relPath, path: E2E_FIXTURE_FILES[E2E_FIXTURE] ? `${E2E_PROJECT.rootPath}/${relPath}` : file.path }
  }),
  infraNodes: demoSnapshot.infraNodes.map(infra => ({ ...infra, workspaceId: E2E_PROJECT.id, name: E2E_FIXTURE === 'commerce' && infra.id === 'infra_sqlite' ? 'Payments DB' : E2E_FIXTURE === 'service' && infra.id === 'infra_sqlite' ? 'Events DB' : E2E_FIXTURE === 'operations' && infra.id === 'infra_sqlite' ? 'Audit DB' : infra.name })),
  dependencies: demoSnapshot.dependencies.map(dependency => ({ ...dependency, workspaceId: E2E_PROJECT.id })),
}

// Which project was open when we last closed. Absent means the user backed out
// to the launcher on purpose, which the next launch has to respect.
const RESUME_KEY = 'ambio_resume_project'

async function rememberOpenProject(projectId: string) {
  if (window.ambio) {
    await window.ambio.setResumeProjectId(projectId)
    return
  }
  try {
    localStorage.setItem(RESUME_KEY, projectId)
  } catch {
    // Storage refused; resume degrades to the launcher, which is the old
    // behavior and never wrong, only slower.
  }
}

async function forgetOpenProject() {
  if (window.ambio) {
    await window.ambio.setResumeProjectId(null)
    return
  }
  try {
    localStorage.removeItem(RESUME_KEY)
  } catch { /* see rememberOpenProject */ }
}

/** Setup finished according to the journey that created this project. */
function projectIsReady(config: ProjectConfig): boolean {
  // A moved folder cannot resume; the launcher asks where it went.
  if (config.rootMissing) return false
  config = migrateLegacyProjectLifecycle(config)
  return (config.openedForCode || sourceBoundariesAreComplete(config)) && projectHasEnteredWorkbench(config)
}


/**
 * Edit → Undo / Redo. A text field keeps its own history; anywhere else the
 * canvas's map changes are stepped (canvas/undoStack.ts).
 */
async function stepHistory(direction: 'undo' | 'redo'): Promise<void> {
  const focused = document.activeElement as HTMLElement | null
  const tag = focused?.tagName?.toLowerCase()
  if (tag === 'input' || tag === 'textarea' || focused?.isContentEditable) {
    document.execCommand(direction)
    return
  }
  try {
    const label = direction === 'undo' ? await undoLast() : await redoNext()
    if (label) raiseNotice(`history-${direction}`, `${direction === 'undo' ? 'Undid' : 'Redid'}: ${label}`)
    else raiseNotice(`history-${direction}`, direction === 'undo' ? 'Nothing to undo' : 'Nothing to redo')
  } catch (error) {
    raiseFailure(`history-${direction}`, direction === 'undo' ? "Couldn't undo" : "Couldn't redo",
      error instanceof Error ? error.message : String(error))
  }
}

export default function App() {
  const [searchOpen, setSearchOpen] = useState(false)
  useEffect(() => useTutorialStore.subscribe((state, previous) => {
    if (!previous.open || (state.open && state.stop === previous.stop)) return
    const id = TOUR_STOPS[previous.stop].id
    if (id === 'find') setSearchOpen(false)
    if (id === 'zoom' || id === 'find') useSourcePreviewStore.getState().hide()
  }), [])
  const detailPanelShown = usePanelStore(s => s.detailPanel)
  const mapDrawer = useDrawerStore(s => s.map)
  const [explorerOpen, setExplorerOpen] = useState(false)
  // Shared with the canvas documents bin, so both entry points open one browser.
  const documentsOpen = useGraphStore(state => state.documentsOpen)
  const setDocumentsOpen = useGraphStore(state => state.setDocumentsOpen)
  const [currentProject, setCurrentProject] = useState<ProjectConfig | null>(
    E2E_MODE && !E2E_HOME && !E2E_SETUP ? E2E_PROJECT : null
  )
  const codeOpen = useSourcePreviewStore(state => state.visible && state.workspaceId === currentProject?.id)
  const standaloneOpen = useSourcePreviewStore(state => state.visible && state.workspaceId === STANDALONE_EDITOR)
  // Pending project awaiting setup configuration before indexing starts
  const [pendingSetup, setPendingSetup] = useState<ProjectConfig | null>(
    E2E_SETUP ? E2E_PROJECT : null
  )
  const [reviewActive, setReviewActive] = useState(E2E_REVIEW)
  // Gates the launcher until the resume decision is known, so a resuming
  // launch never flashes the project list on its way into the workbench.
  const [resumeChecked, setResumeChecked] = useState(E2E_MODE && !E2E_EDITOR_LAUNCH)
  // The very first launch (the tour never offered) goes from the startup
  // splash straight into Harbor: the splash holds while Harbor is set up
  // then covers the workbench until its map has drawn.
  const [firstRun, setFirstRun] = useState<'checking' | 'installing' | null>(() => (E2E_MODE || useTutorialStore.getState().offered ? null : 'checking'))
  // A project created through New Project is deliberately an empty folder, so
  // it must never be diagnosed as misconfigured for being empty.
  const [createdProjectId, setCreatedProjectId] = useState<string | null>(null)

  const { files: graphFiles, systems: graphSystems, isIndexing: graphIndexing } =
    useGraphStore(useShallow(s => ({
      files: s.files,
      systems: s.systems,
      isIndexing: s.isIndexing,
    })))
  const [completedAgentSetupId, setCompletedAgentSetupId] = useState<string | null>(null)
  const [initialJourneyProjectId, setInitialJourneyProjectId] = useState<string | null>(null)
  const [browsingWithoutAgent, setBrowsingWithoutAgent] = useState<string | null>(null)
  const [agentSetupOpen, setAgentSetupOpen] = useState(false)
  const [mappingFromWorkbench, setMappingFromWorkbench] = useState(false)
  const activeMapSheetId = useSheetStore(state => state.activeSheetId)
  // This lifecycle decision needs only authored-system presence. Computing the
  // full authorship summary would classify and count every file on cold load.
  const architectureIsAuthored = useMemo(
    () => graphSystems.some(system => system.source === 'user' || system.source === 'agent'),
    [graphSystems],
  )
  // Setup needs an exact source count, but the canvas does not. Keep it lazy
  // and memoized so setup status updates do not repeatedly classify the files.
  const getSourceGraphFileCount = useMemo(() => {
    let count: number | undefined
    return () => count ??= graphFiles.reduce((total, file) => total + Number(isCanvasSourceFile(file)), 0)
  }, [graphFiles])

  const {
    applySnapshot,
    beginIndexing,
    setConnectionStatus,
    setCurrentProject: setStoreProject,
    setIndexingComplete,
  } = useGraphStore(
    useShallow(s => ({
      applySnapshot: s.applySnapshot,
      beginIndexing: s.beginIndexing,
      setConnectionStatus: s.setConnectionStatus,
      setCurrentProject: s.setCurrentProject,
      setIndexingComplete: s.setIndexingComplete,
    }))
  )

  // In browser mode, connect to archd WebSocket on mount
  useEffect(() => {
    if (E2E_MODE) {
      if (E2E_HOME || E2E_SETUP) {
        setStoreProject(null)
        setConnectionStatus('connected')
        return
      }
      setStoreProject(E2E_PROJECT)
      setConnectionStatus('connected')
      applySnapshot(E2E_SNAPSHOT)
      // E2E-only affordance: expose the store so tests can drive live patches
      // (graph:patch choreography) deterministically without a real daemon.
      ;(window as unknown as { __ambioGraphStore?: unknown }).__ambioGraphStore = useGraphStore
      ;(window as unknown as { __ambioConnectToArchd?: unknown }).__ambioConnectToArchd = connectToArchd
      ;(window as unknown as { __ambioDecodeSnapshot?: unknown }).__ambioDecodeSnapshot = decodeCanvasSnapshot
      ;(window as unknown as { __ambioDrawerStore?: unknown }).__ambioDrawerStore = useDrawerStore
      ;(window as unknown as { __ambioSourcePreviewStore?: unknown }).__ambioSourcePreviewStore = useSourcePreviewStore
      ;(window as unknown as { __ambioHistoryStore?: unknown }).__ambioHistoryStore = useHistoryStore
      // A move reaches Edit → Undo once it is saved, a beat after it shows,
      // and an undo reaches Redo once its own save returns.
      ;(window as unknown as { __ambioCanUndo?: unknown }).__ambioCanUndo = canUndo
      ;(window as unknown as { __ambioCanRedo?: unknown }).__ambioCanRedo = canRedo
      return
    }
    if (!window.ambio) {
      connectToArchd()
      void useRegistryStore.getState().fetchRegistry()
    }
  }, [applySnapshot, setConnectionStatus, setStoreProject])

  // archd is restarted by the main process when it dies. Say so while it
  // happens, and say plainly when it will not come back.
  useEffect(() => {
    if (E2E_MODE || !window.ambio?.onArchdStatus) return
    return window.ambio.onArchdStatus(status => {
      if (status.state === 'restarting') {
        useInterruptionStore.getState().raise({ id: 'archd-status', kind: 'progress', title: 'Restoring map updates…',
          body: 'Your last map is still visible. Ambio is reconnecting automatically.', createdAt: Date.now() })
      } else if (status.state === 'running') {
        resolveInterruption('archd-status')
        resolveInterruption('archd-failed')
      } else {
        resolveInterruption('archd-status')
        raiseFailure('archd-failed', 'Your map isn’t updating', 'Ambio could not reconnect. Try again, or copy diagnostics from Help if the problem continues.', [{
          label: 'Try again',
          primary: true,
          run: () => {
            resolveInterruption('archd-failed')
            void window.ambio.restartArchd()
          },
        }, {
          label: 'Report a bug',
          run: () => { void window.ambio.reportBug() },
        }])
      }
    })
  }, [])

  // A stopped index and an exhausted file-watch limit each get an explanation
  // and a way forward, instead of a map that is quietly partial or stale.
  useEffect(() => {
    const onCancelled = (event: Event) => {
      const detail = (event as CustomEvent<{ indexed?: number; total?: number }>).detail ?? {}
      raiseInvitation('indexing-cancelled', 'Indexing stopped',
        `Read ${detail.indexed ?? 0} of ${detail.total ?? 0} files. Exclude generated or third-party folders, then re-index.`,
        [{ label: 'Project Settings', primary: true, run: () => emitCommand('project.settings') }])
    }
    const onLimited = () => {
      const linux = window.ambio?.platform === 'linux'
      raiseFailure('watcher-limited', 'Live updates are off for part of this project',
        linux
          ? 'Linux limits how many folders one user can watch, and this project needs more. Raise the limit (copy the command and run it in a terminal), or exclude large folders in Project Settings, then reopen the project.'
          : 'The system refused to watch more folders. Exclude large folders in Project Settings, then reopen the project.',
        [
          ...(linux ? [{
            label: 'Copy command',
            primary: true,
            run: () => { void window.ambio?.copyText('echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-ambio-watches.conf && sudo sysctl --system') },
          }] : []),
          { label: 'Project Settings', run: () => emitCommand('project.settings') },
        ])
    }
    window.addEventListener('ambio:indexing-cancelled', onCancelled)
    window.addEventListener('ambio:watcher-limited', onLimited)
    return () => {
      window.removeEventListener('ambio:indexing-cancelled', onCancelled)
      window.removeEventListener('ambio:watcher-limited', onLimited)
    }
  }, [])

  // An update never interrupts work: it waits in the lane until chosen.
  const updateStatus = useUpdateStatus()
  const workbenchOpen = currentProject !== null
  useEffect(() => {
    if (!workbenchOpen || updateStatus.state === 'idle') return
    if (updateStatus.state === 'ready') {
      raiseInvitation('app-update', `Ambio ${updateStatus.version} is ready`,
        'It installs when you restart Ambio. Your projects reopen where you left them.',
        [{ label: 'Restart to update', primary: true, run: () => { void window.ambio.installUpdate() } }],
        undefined, 'It will also install the next time you quit Ambio.')
    } else {
      raiseInvitation('app-update', `Ambio ${updateStatus.version} is available`,
        'Download it from the release page and replace this copy.',
        [{ label: 'Download', primary: true, run: () => { void window.ambio.installUpdate() } }])
    }
  }, [workbenchOpen, updateStatus])

  // A delta:ready event covers project open. Focus refresh covers the other
  // daily path: Ambio stayed open while an agent changed the architecture.
  useEffect(() => {
    if (E2E_MODE) return
    return subscribeToDeltaRefresh(window, () => {
      void useGraphStore.getState().loadActiveWork()
      window.dispatchEvent(new Event(HISTORY_REFRESH))
    })
  }, [])

  useEffect(() => {
    if (!currentProject) return
    const onProposal = (event: Event) => {
      const notice = (event as CustomEvent<{ workspaceId: string; proposalId: string }>).detail
      if (notice.workspaceId !== currentProject.id) return
      // Decision and layout writes update their own store. A new proposal
      // refreshes the invitation even when Ambio was already open.
      const proposalStore = useProposalStore.getState()
      if (proposalStore.pinned?.workspaceId === currentProject.id && proposalStore.pinned.id !== notice.proposalId) return
      if (proposalStore.proposal?.id !== notice.proposalId) void proposalStore.load(currentProject.id)
    }
    const refreshProposal = async () => {
      try {
        const response = await fetch(`${archdApi()}/api/architecture-proposals?workspace=${encodeURIComponent(currentProject.id)}`)
        if (!response.ok) return
        const proposals = await response.json() as Array<{ id: string }>
        if (useProposalStore.getState().pinned?.workspaceId === currentProject.id) return
        const head = proposals[0]
        if (head && useProposalStore.getState().proposal?.id !== head.id) {
          await useProposalStore.getState().load(currentProject.id)
        }
      } catch { /* the daemon can reconnect before its API is ready */ }
    }
    window.addEventListener('ambio:proposal', onProposal)
    window.addEventListener('ambio:proposal-refresh', refreshProposal)
    return () => {
      window.removeEventListener('ambio:proposal', onProposal)
      window.removeEventListener('ambio:proposal-refresh', refreshProposal)
    }
  }, [currentProject?.id])


  // Command shortcuts live in GlobalCommands; Escape still closes search.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSearchOpen(false)
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  const projectOpenGeneration = useRef(0)
  const openProject = useCallback(async (incomingConfig: ProjectConfig, editImmediately = false) => {
    const generation = ++projectOpenGeneration.current
    const isCurrent = () => generation === projectOpenGeneration.current
    // Undo history belongs to the project it was made in.
    clearUndo()
    let config = migrateLegacyProjectLifecycle(incomingConfig)
    const switchingProjects = useGraphStore.getState().currentProject?.id !== config.id
    if (editImmediately && (!projectHasEnteredWorkbench(config) || projectSetupInProgress(config)) && !projectUsesBlankSetup(config)) {
      config = { ...config, openedForCode: true }
    }
    const codeFirst = config.openedForCode && !config.reviewCompletedAt
    // Setup that was started and not finished is resumed, however far the
    // project got: it has been opened and indexed, but nobody has organised
    // it, and the bare canvas is not where to leave someone.
    const resumingSetup = !codeFirst && projectSetupInProgress(config)
    let returning = editImmediately || !!codeFirst || !resumingSetup && projectHasEnteredWorkbench(config)
    // Older builds did not persist this milestone. Their existing index is
    // durable evidence that opening should go straight to the workbench.
    if (!returning && !resumingSetup && window.ambio) {
      try {
        await waitForArchdPorts()
        const scope = await fetch(`${archdApi()}/api/workspace-scope/${encodeURIComponent(config.id)}?rootPath=${encodeURIComponent(config.rootPath)}`)
        if (scope.ok && ((await scope.json()) as { indexed?: boolean }).indexed) returning = true
      } catch { /* a genuinely new project still follows its initial journey */ }
    }
    if (!isCurrent()) return
    config = {
      ...config,
      workbenchOpenedAt: config.workbenchOpenedAt || Date.now(),
      // Recorded with the project, so the journey survives closing the app.
      ...(returning ? {} : { setupStartedAt: config.setupStartedAt || Date.now() }),
    }
    const showProject = () => {
      setCurrentProject(config)
      setStoreProject(config)
    }
    // Questions and failures belong to the project that raised them. A new
    // workspace starts with an empty lane.
    useInterruptionStore.getState().clear()
    const isBlankProject = projectUsesBlankSetup(config)
    setInitialJourneyProjectId(returning ? null : config.id)
    setReviewActive(!returning && !isBlankProject && !config.reviewCompletedAt)
    setCreatedProjectId(isBlankProject ? config.id : null)

    if (window.ambio) {
      // Save to recent projects list via IPC. Failing here used to leave the
      // workbench mounted against a project that never actually opened, so the
      // user got an empty canvas with no way to tell it had failed.
      try {
        await window.ambio.openProject(config)
      } catch (err) {
        if (!isCurrent()) return
        disconnectFromArchd()
        console.error('[openProject] could not record the project:', err)
        void forgetOpenProject()
        setCurrentProject(null)
        setStoreProject(null)
        raiseFailure(
          'project-open',
          `Could not open ${config.name}`,
          err instanceof Error ? err.message : String(err),
        )
        return
      }
      if (!isCurrent()) return
      if (config.id !== TUTORIAL_PROJECT_ID) void rememberOpenProject(config.id).catch(error =>
        raiseFailure('resume-save', 'Could not save project resume state', String(error)))
      // Register workspace with archd and start indexing
      console.log('[openProject] posting workspace:', { workspaceId: config.id, rootPath: config.rootPath, ignoredPaths: config.ignoredPaths })
      // The app starts archd and can open the last project in the same
      // second, before archd is listening. One refused connection then raised
      // a permanent "could not reach archd" over a canvas that loaded moments
      // later. Retry while the daemon starts; only a daemon that never
      // answers is a failure.
      const registerWorkspace = async (): Promise<Response | null> => {
        await portsReady
        let lastError: unknown
        for (let attempt = 0; attempt < 12; attempt++) {
          if (!isCurrent()) return null
          try {
            return await fetch(`${archdApi()}/api/workspace`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                workspaceId: config.id,
                name: config.name,
                rootPath: config.rootPath,
                ignoredPaths: config.ignoredPaths,
                sourceBoundariesReviewedAt: config.sourceBoundariesReviewedAt,
              }),
            })
          } catch (err) {
            lastError = err
            await new Promise(resolve => setTimeout(resolve, Math.min(400 * (attempt + 1), 2000)))
          }
        }
        throw lastError
      }
      const portsReady = waitForArchdPorts()
      const registered = registerWorkspace().then(async response => {
        if (!isCurrent() || !response) return false
        // archd answered but refused the project - for instance a database
        // written by a newer Ambio. Say exactly that, not "unreachable".
        if (!response.ok) {
          setIndexingComplete()
          let detail = `archd answered ${response.status}.`
          let damaged: { backups?: Array<{ name: string; createdAt: number }> } | undefined
          try {
            const body = await response.json() as { error?: string; damaged?: typeof damaged }
            if (body.error) detail = body.error
            damaged = body.damaged
          } catch { /* keep the status line */ }
          if (!isCurrent()) return false
          // A damaged map is not opened; its newest backup is offered instead.
          const newest = damaged?.backups?.[0]
          if (damaged && newest && window.ambio) {
            const id = 'map-damaged'
            raiseDecision(id, `${config.name}'s map is damaged`,
              `It cannot be opened as it is. Restore the backup from ${new Date(newest.createdAt).toLocaleString()}? The damaged map is kept aside, and your code is untouched.`, [
                {
                  label: 'Restore Backup',
                  primary: true,
                  run: async () => {
                    try {
                      if (await window.ambio!.restoreBackup(config.id, newest.name)) {
                        resolveInterruption(id)
                        void openProject(config)
                      }
                    } catch (error) {
                      raiseFailure('map-restore', "Couldn't restore the backup", String(error))
                    }
                  },
                },
                { label: 'Not Now', run: () => resolveInterruption(id) },
              ])
            return false
          }
          raiseFailure('workspace-register', `Could not open ${config.name}`,
            `${detail} Your code is untouched.`)
          return false
        }
        void useRegistryStore.getState().fetchRegistry()
        return true
      }).catch(err => {
        if (!isCurrent()) return false
        setIndexingComplete()
        console.error('[openProject] archd workspace error:', err)
        raiseFailure('workspace-register', 'Could not reach archd to open this project', String(err), [{
          label: 'Retry',
          primary: true,
          run: () => { void openProjectRef.current?.(config) },
        }])
        return false
      })
      showProject()
      beginIndexing()
      if (switchingProjects && (editImmediately || codeFirst)) useSourcePreviewStore.getState().showEditor(config.id)
      const connect = () => {
        if (!isCurrent()) return
        resolveInterruption('snapshot-cold-load')
        connectToArchd(undefined, {
          registered,
          onSnapshot: () => resolveInterruption('snapshot-cold-load'),
          onTimeout: () => raiseFailure('snapshot-cold-load', 'Could not load this project from archd',
            'Ambio is still trying to reconnect to the map.', [{ label: 'Retry', primary: true, run: connect }]),
        })
      }
      void portsReady.then(connect, () => { /* registration reports the failure */ })
    } else {
      showProject()
      // Browser demo: load fake data
      setConnectionStatus('connected')
      setTimeout(() => {
        applySnapshot(demoSnapshot)
      }, 800)
    }
  }, [applySnapshot, beginIndexing, setConnectionStatus, setIndexingComplete, setStoreProject])

  // Lets a Retry action re-run the open without making openProject depend on
  // itself, which useCallback cannot express.
  const openProjectRef = useRef(openProject)
  useEffect(() => { openProjectRef.current = openProject }, [openProject])

  // Opening a folder goes through project setup unless boundaries are already
  // decided. Only file launches (or resuming a file-opened session) enter Code directly.
  const routeProjectBySourceBoundaryState = useCallback(async (
    config: ProjectConfig,
    options?: { preferSetup?: boolean },
  ) => {
    const preferSetup = options?.preferSetup ?? false
    if ((!preferSetup && config.openedForCode) || sourceBoundariesAreComplete(config)) {
      await openProject(config)
      return
    }

    // Migrate projects indexed before explicit completion state existed. The
    // backend is authoritative because projects.json/localStorage can be
    // cleared independently from the per-project index.
    try { await waitForArchdPorts() }
    catch { setPendingSetup(config); return }
    const scopeUrl =
      `${archdApi()}/api/workspace-scope/${encodeURIComponent(config.id)}?rootPath=${encodeURIComponent(config.rootPath)}`
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const response = await fetch(scopeUrl)
      if (response.ok) {
        const status = await response.json() as {
          indexed: boolean
          ignoredPaths?: string[]
          sourceBoundariesReviewedAt?: number | null
        }
        const completed = resolveProjectSourceBoundaries(config, status)
        if (completed) {
          await openProject(completed)
          return
        }
      }
      } catch {
        // archd may still be starting directly after the Electron window.
      }
      if (attempt < 3) {
        await new Promise(resolve => setTimeout(resolve, 200))
      }
    }

    setPendingSetup(config)
  }, [openProject])

  const openRequested = useRef<(request: EditorOpenRequest) => Promise<void>>(async () => {})
  const openQueue = useRef(Promise.resolve())
  const receivedOpen = useRef(false)
  const drainOpenRequests = useCallback(() => {
    const task = openQueue.current.then(async () => {
      const requests = await window.ambio?.takeOpenRequest?.() ?? []
      for (const request of requests) {
        receivedOpen.current = true
        try { await openRequested.current(request) }
        catch (error) { raiseFailure('open-request', 'Could not open that item', String(error)) }
      }
    })
    openQueue.current = task.catch(error => raiseFailure('open-request', 'Could not receive the open request', String(error)))
    return openQueue.current
  }, [])

  // Resume where you were. Ambio opened on the launcher every single time, so
  // reaching your own codebase cost a click through a list you had already
  // chosen from yesterday - the wrong first impression for a tool meant to be
  // opened every morning. Runs once per launch, before anything is open.
  useEffect(() => {
    if (resumeChecked) return
    if (!window.ambio) { setResumeChecked(true); return }
    let active = true
    void (async () => {
      try {
        // Launched to open something (`ambio .`, a dock drop, a link): that
        // wins over resuming yesterday's project.
        await drainOpenRequests()
        if (!active || receivedOpen.current) return
        const storedResume = await window.ambio!.getResumeProjectId()
        if (!active || receivedOpen.current) return
        const legacyResume = localStorage.getItem(RESUME_KEY)
        if (legacyResume) localStorage.removeItem(RESUME_KEY)
        const id = storedResume ?? legacyResume
        if (!id) return
        const target = await window.ambio!.getRecentProject(id)
        if (!active || receivedOpen.current || !target) return
        const decision = resumeDecision({
          resumeProjectId: id,
          recentIds: [target.id],
          readyIds: new Set(projectIsReady(target) ? [target.id] : []),
        })
        if (decision.kind === 'resume') await openProject(target)
      } catch {
        // A failed resume must never trap the user on a blank screen: fall
        // through to the launcher, which always works.
      } finally {
        if (active) setResumeChecked(true)
      }
    })()
    return () => { active = false }
  }, [resumeChecked, openProject, drainOpenRequests])

  // The Getting Started tour runs in the tutorial project (Harbor), which the
  // main process installs on first use, so it never touches the person's own
  // code or map. Opening it from another project closes that project first.
  const startupTourSkipped = useRef(false)
  const openTutorial = useCallback(async ({ fresh = false, then }: { fresh?: boolean; then: 'welcome' | 'tour' }): Promise<boolean> => {
    const requestedAt = projectOpenGeneration.current
    const skipped = () => then === 'welcome' && startupTourSkipped.current
    try {
      const { project } = await window.ambio.openTutorial(fresh)
      if (skipped() || requestedAt !== projectOpenGeneration.current) return false
      await openProject(project)
      if (skipped() || useGraphStore.getState().currentProject?.id !== TUTORIAL_PROJECT_ID) return false
      const tour = useTutorialStore.getState()
      if (then === 'welcome') tour.showWelcome()
      else tour.start(fresh || tour.stop === TOUR_STOPS.length - 1 ? 0 : tour.stop, fresh)
      return true
    } catch (error) {
      if (skipped()) return false
      console.error('[tutorial] Could not open Harbor:', error)
      raiseFailure('tutorial-open', 'Could not open the tutorial project', error instanceof Error ? error.message : String(error))
      return false
    }
  }, [openProject])

  // Leaving a project. Deliberate, so the next launch honours it rather than
  // resuming straight back into what was just left. archd keeps the project
  // indexed; this closes the view, not the workspace.
  const closeProject = useCallback(async () => {
    if (useGraphStore.getState().currentProject?.id !== TUTORIAL_PROJECT_ID) {
      try { await forgetOpenProject() }
      catch (error) {
        raiseFailure('resume-clear', 'Could not clear project resume state', String(error))
        return
      }
    }
    projectOpenGeneration.current++
    disconnectFromArchd()
    useInterruptionStore.getState().clear()
    useSourcePreviewStore.getState().leaveProject()
    setCurrentProject(null)
    setStoreProject(null)
    setPendingSetup(null)
    setCompletedAgentSetupId(null)
    setInitialJourneyProjectId(null)
    setBrowsingWithoutAgent(null)
    setAgentSetupOpen(false)
    setMappingFromWorkbench(false)
    setReviewActive(false)
    setDocumentsOpen(false)
    setSearchOpen(false)
    setExplorerOpen(false)
  }, [setStoreProject, setDocumentsOpen])

  const openProjectDialog = useCallback(async () => {
    if (window.ambio) {
      const config = await window.ambio.openProjectDialog()
      if (config) {
        await routeProjectBySourceBoundaryState(config, { preferSetup: true })
      }
    }
  }, [routeProjectBySourceBoundaryState])

  // Opening takes a moment (it asks archd about the project first). The setup
  // screen stays up until the project is open, so the launcher never shows
  // through between the two.
  const confirmingSetup = useRef<string | null>(null)
  const confirmSetup = useCallback((config: ProjectConfig) => {
    if (confirmingSetup.current === config.id) return
    confirmingSetup.current = config.id
    // Starting setup from a previously file-opened project commits to the
    // mapping journey rather than bouncing back into Code.
    const prepared: ProjectConfig = config.openedForCode && !config.reviewCompletedAt
      ? { ...config, openedForCode: false, workbenchOpenedAt: undefined, setupStartedAt: config.setupStartedAt || Date.now() }
      : config
    void openProject(prepared).catch(() => {}).finally(() => {
      confirmingSetup.current = null
      setPendingSetup(current => (current?.id === config.id ? null : current))
    })
  }, [openProject])

  const cancelSetup = useCallback(() => {
    setPendingSetup(null)
  }, [])

  // The very first time Ambio opens, it opens the tutorial project and
  // offers the tour, before anyone has to choose a folder or an agent.
  // Decided once, when startup has settled: a launch that resumed a project
  // is not a first launch, and the tutorial never springs open later.
  const finishFirstRun = useCallback(() => setFirstRun(null), [])
  const skipFirstRun = useCallback(() => {
    startupTourSkipped.current = true
    projectOpenGeneration.current++
    const tour = useTutorialStore.getState()
    tour.markOffered()
    tour.dismissWelcome()
    finishFirstRun()
    if (useGraphStore.getState().currentProject?.id === TUTORIAL_PROJECT_ID) void closeProject()
    tour.showPreviewNotice()
  }, [closeProject, finishFirstRun])
  const firstRunDecided = useRef(false)
  useEffect(() => {
    if (E2E_MODE || !resumeChecked || firstRunDecided.current) return
    firstRunDecided.current = true
    const tour = useTutorialStore.getState()
    void (async () => {
      const projects = await window.ambio?.listRecentProjects().catch(() => undefined)
      const first = !tour.offered && !currentProject && !receivedOpen.current && projects?.length === 0
      if (!first) { tour.markOffered(); finishFirstRun(); return }
      setFirstRun('installing')
      // On failure the launcher shows, with the reason in the lane.
      if (!(await openTutorial({ then: 'welcome' }))) finishFirstRun()
    })()
  }, [resumeChecked, currentProject, openTutorial, finishFirstRun])

  // Finishing or closing the tour leaves the tutorial project for the
  // launcher, where the person opens their own code.
  const currentProjectId = currentProject?.id
  useEffect(() => useTutorialStore.subscribe((state, previous) => {
    if (previous.open && !state.open && currentProjectId === TUTORIAL_PROJECT_ID) {
      void closeProject()
      state.showPreviewNotice()
    }
  }), [currentProjectId, closeProject])

  // The tour belongs to the tutorial project: opening another project ends it.
  useEffect(() => {
    if (currentProjectId !== TUTORIAL_PROJECT_ID) useTutorialStore.getState().close()
  }, [currentProjectId])

  // Asks the launcher to open its New Project dialog, even when the command
  // came from inside a project.
  const [launcherRequest, setLauncherRequest] = useState<{ kind: 'new'; nonce: number } | null>(null)
  // Project Settings, for the open project or one chosen on the launcher.
  const [projectSettingsFor, setProjectSettingsFor] = useState<ProjectConfig | null>(null)
  const beginMapping = () => {
    if (!currentProject) return
    setMappingFromWorkbench(true)
    if (sourceBoundariesAreComplete(currentProject)) setAgentSetupOpen(true)
    else setPendingSetup(currentProject)
  }
  const leaveMapping = () => {
    setMappingFromWorkbench(false)
    setPendingSetup(null)
    setAgentSetupOpen(false)
    setReviewActive(false)
  }

  useCommandHandlers({
    'view.panelDetail': () => usePanelStore.getState().toggle('detailPanel'),
    'project.new': () => {
      void (async () => {
        if (currentProject) await closeProject()
        setPendingSetup(null)
        setLauncherRequest({ kind: 'new', nonce: Date.now() })
      })()
    },
    'project.open': () => { void openProjectDialog() },
    'project.openFile': () => { void window.ambio?.openEditorFiles().catch(error => raiseFailure('open-file', 'Could not open the file picker', String(error))) },
    'project.map': beginMapping,
    'project.settings': () => { if (currentProject) setProjectSettingsFor(currentProject) },
    'project.reindex': () => {
      if (!currentProject) return
      void fetch(`${archdApi()}/api/workspace-reindex`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: currentProject.id }),
      }).then(async response => {
        if (response.ok) {
          raiseNotice('reindex', 'Re-reading every file', 'Systems and layout stay as they are. Anything that really changed shows up in your review.')
        } else {
          const body = await response.json().catch(() => ({})) as { error?: string }
          raiseFailure('reindex', 'Could not re-index this project', body.error ?? `archd answered ${response.status}.`)
        }
      }).catch(error => raiseFailure('reindex', 'Could not re-index this project', String(error)))
    },
    'edit.undo': () => { void stepHistory('undo') },
    'edit.redo': () => { void stepHistory('redo') },
    'project.reveal': () => { if (currentProject) window.ambio?.showInFolder(currentProject.rootPath) },
    'project.exportMap': () => { if (currentProject) void exportMap(currentProject) },
    'project.importMap': () => { void importMap() },
    'project.close': () => { if (currentProject) void closeProject() },
    'view.search': () => { if (currentProject) setSearchOpen(open => !open) },
    'view.explorer': () => { if (currentProject) setExplorerOpen(open => !open) },
    'view.documents': () => { if (currentProject) setDocumentsOpen(!useGraphStore.getState().documentsOpen) },
    // A history to look back on, in whichever view is showing: Map frames an
    // entry's map changes, Code opens its files as diffs.
    'view.reviewChanges': () => {
      const workspaceId = useGraphStore.getState().currentProject?.id
      if (workspaceId) useHistoryStore.getState().toggle(workspaceId)
    },
    'view.memory': () => {
      const workspaceId = useGraphStore.getState().currentProject?.id
      if (workspaceId) useMemoryStore.getState().toggle(workspaceId)
    },
    'agent.message': () => { window.dispatchEvent(new Event('ambio:open-agent-dispatch')) },
    'agent.guidedSetup': () => { if (currentProject) setAgentSetupOpen(true) },
    // Resume where it was left, unless it was finished: then start over.
    'help.tour': () => { void openTutorial({ then: 'tour' }) },
    'help.tourReset': () => { void openTutorial({ fresh: true, then: 'tour' }) },
    'project.clearRecent': () => {
      void window.ambio?.clearRecentProjects()
        .then(() => raiseNotice('recent-cleared', 'Recent list cleared', 'Every project is still under Show all on the project list.'))
    },
    'go.floor': () => {
      if (currentProject) {
        useSourcePreviewStore.getState().hide()
        void useSheetStore.getState().openSheet(currentProject.id, null)
      }
    },
    'go.nextSheet': () => stepSheet(1),
    'go.previousSheet': () => stepSheet(-1),
  })

  // Next/previous walk the Floor followed by each sheet, wrapping around.
  function stepSheet(direction: 1 | -1) {
    if (!currentProject) return
    useSourcePreviewStore.getState().hide()
    const { sheets, activeSheetId, openSheet } = useSheetStore.getState()
    const order: Array<string | null> = [null, ...sheets.map(sheet => sheet.id)]
    if (order.length < 2) return
    const index = Math.max(0, order.indexOf(activeSheetId))
    void openSheet(currentProject.id, order[(index + direction + order.length) % order.length])
  }

  async function exportMap(project: ProjectConfig) {
    try {
      const path = await window.ambio.exportMap(project.id)
      if (path) raiseNotice('map-exported', 'Map exported', `Saved to ${path}. Import it on any computer with File → Import Map.`)
    } catch (error) {
      raiseFailure('map-exported', 'Could not export the map', error instanceof Error ? error.message : String(error))
    }
  }

  // An imported map may replace the one that is open, so always reopen.
  async function importMap() {
    try {
      const config = await window.ambio.importMap()
      if (!config) return
      if (currentProject) await closeProject()
      setProjectSettingsFor(null)
      await routeProjectBySourceBoundaryState(config)
    } catch (error) {
      raiseFailure('map-imported', 'Could not import the map', error instanceof Error ? error.message : String(error))
    }
  }

  openRequested.current = async request => {
    const liveProject = useGraphStore.getState().currentProject
    const { project, file } = request
    if (project?.id === liveProject?.id && !file) return
    setProjectSettingsFor(null)
    leaveMapping()
    if (project && project.id !== liveProject?.id) {
      if (liveProject) await closeProject()
      if (file) await openProject(project, true)
      else await routeProjectBySourceBoundaryState(project, { preferSetup: true })
    }
    if (!file) return
    const openedProject = useGraphStore.getState().currentProject
    if (project && openedProject?.id !== project.id) return
    setInitialJourneyProjectId(null)
    openEditorFile(openedProject?.id ?? STANDALONE_EDITOR, file)
  }
  useEffect(() => window.ambio?.onOpenConversation?.(requested => useConversationPreferences.setState({ requested })), [])
  useEffect(() => window.ambio?.onAgentFileStep?.(step => useGraphStore.getState().applyAgentFileStep(step)), [])
  useEffect(() => window.ambio?.onOpenRequest?.(() => { void drainOpenRequests() }), [drainOpenRequests])
  useEffect(() => { if (E2E_MODE && !E2E_EDITOR_LAUNCH) void drainOpenRequests() }, [drainOpenRequests])

  // Drop a folder (or a file inside a project) anywhere on the window.
  useEffect(() => {
    if (!window.ambio?.openDroppedFiles) return
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = useTutorialStore.getState().open ? 'none' : 'copy'
    }
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (useTutorialStore.getState().open) return
      const files = event.dataTransfer?.files
      if (files?.length) void window.ambio.openDroppedFiles(Array.from(files))
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // The toolbar switcher and both File menus share the project open flow.
  useOpenRecent(projectId => {
    void (async () => {
      const project = await window.ambio?.getRecentProject(projectId)
      if (!project) return
      if (currentProject?.id === project.id) return
      if (currentProject) await closeProject()
      setProjectSettingsFor(null)
      await routeProjectBySourceBoundaryState(project)
    })()
  })

  let projectSurface: React.ReactNode = null
  if (projectSettingsFor) {
    const editingOpenProject = currentProject?.id === projectSettingsFor.id
    projectSurface = (
      <ErrorBoundary resetKey={`settings:${projectSettingsFor.id}`} leave={{ label: editingOpenProject ? 'Back to canvas' : 'Back to projects', onLeave: () => setProjectSettingsFor(null) }}>
        <ProjectSetupScreen
          key={projectSettingsFor.id}
          mode="edit"
          baseConfig={projectSettingsFor}
          backLabel={editingOpenProject ? 'Canvas' : 'Projects'}
          onReindex={editingOpenProject ? () => { setProjectSettingsFor(null); emitCommand('project.reindex') } : undefined}
          onBackupRestored={() => {
            const restored = projectSettingsFor
            setProjectSettingsFor(null)
            // The open map was swapped underneath the canvas; reopen it.
            if (editingOpenProject) void closeProject().then(() => routeProjectBySourceBoundaryState(restored))
            else raiseNotice('backup-restored', 'Backup restored', `${restored.name} opens with the restored map.`)
          }}
          onCancel={() => setProjectSettingsFor(null)}
          onConfirm={updated => {
            setProjectSettingsFor(null)
            if (editingOpenProject) {
              // Re-registering with archd applies the new scope as a quiet re-scan.
              void openProject(updated)
              return
            }
            void window.ambio?.updateProject(updated.id, {
              name: updated.name,
              ignoredPaths: updated.ignoredPaths,
              sourceBoundariesReviewedAt: updated.sourceBoundariesReviewedAt,
            }).catch(error => raiseFailure('project-settings', 'Could not save project settings', String(error)))
          }}
        />
      </ErrorBoundary>
    )
  }

  // Project setup configuration screen (after folder picked, before indexing)
  if (!projectSurface && pendingSetup && (currentProject?.id !== pendingSetup.id || mappingFromWorkbench)) {
    const cancel = mappingFromWorkbench ? leaveMapping : cancelSetup
    projectSurface = (
      <ErrorBoundary resetKey={`setup:${pendingSetup.id}`} leave={{ label: mappingFromWorkbench ? 'Back to canvas' : 'Back to projects', onLeave: cancel }}>
        <ProjectSetupScreen
          key={pendingSetup.id}
          baseConfig={pendingSetup}
          backLabel={mappingFromWorkbench ? 'Canvas' : 'Projects'}
          onConfirm={mappingFromWorkbench ? updated => {
            setPendingSetup(null)
            setAgentSetupOpen(true)
            void openProject(updated)
          } : confirmSetup}
          onCancel={cancel}
        />
      </ErrorBoundary>
    )
  }
  if (projectSurface && !currentProject) return projectSurface

  // Keep the static splash while deciding whether to resume. Once Harbor is
  // being prepared, the interactive splash offers an immediate way to skip.
  if (!currentProject && firstRun === 'installing') {
    return <FirstRunCurtain waiting onDone={finishFirstRun} onSkip={skipFirstRun} />
  }
  if (!currentProject && (!resumeChecked || firstRun)) return <div className="ambio-resume-hold" hidden />

  // Home screen when no project is open
  if (!currentProject) {
    if (standaloneOpen) return (
      <ReactFlowProvider>
        <div className="ambio-standalone-code">
          <WorkbenchTitleBar />
          <div className="ambio-standalone-actions">
            <button type="button" className="source-preview-button" onClick={() => useSourcePreviewStore.getState().hide()}>Projects</button>
            <button type="button" className="source-preview-button" onClick={() => emitCommand('project.openFile')}>Open File…</button>
          </div>
          <div className="ambio-workspace">
            <div id="ambio-code-workspace" className="ambio-code-workspace" />
            <SourcePreviewHost layers={[]} onOpenNote={() => {}} canShowFileOnMap={() => false} />
            <div className="ambio-workspace-overlays"><InterruptionLane /></div>
          </div>
        </div>
      </ReactFlowProvider>
    )
    return (
      <ErrorBoundary resetKey="home">
        <HomeScreen
          request={launcherRequest}
          onEditProject={setProjectSettingsFor}
          onOpenProject={(config, options) => {
            void routeProjectBySourceBoundaryState(config, options)
          }}
          onCreateProject={(config) => {
            // A brand-new project has no source boundaries to choose, but it still
            // needs a live agent before the user begins on its empty Floor.
            const completed = completeSourceBoundaries({
              ...config,
              creationSource: 'new-project',
              rootIsEmpty: true,
            }, [])
            setCreatedProjectId(completed.id)
            openProject(completed)
          }}
        />
        <InterruptionLane />
        <PreviewNotice />
      </ErrorBoundary>
    )
  }

  const blankProject = currentProject
    ? E2E_BLANK_PROJECT || projectUsesBlankSetup(currentProject)
    : false
  const blankAgentSetupComplete = currentProject
    ? completedAgentSetupId === currentProject.id || (currentProject.agentSetupCompletedAt ?? 0) > 0
    : false
  const needsAgentSetup = currentProject && initialJourneyProjectId === currentProject.id && (blankProject
    ? !blankAgentSetupComplete
    : !architectureIsAuthored && browsingWithoutAgent !== currentProject.id)
  if (!projectSurface && (E2E_CONNECT || agentSetupOpen || (!E2E_MODE && needsAgentSetup))) {
    const backFromAgent = mappingFromWorkbench ? leaveMapping : agentSetupOpen ? () => setAgentSetupOpen(false) : closeProject
    projectSurface = (
      <ErrorBoundary resetKey={`connect:${currentProject.id}`} leave={agentSetupOpen
        ? { label: 'Back to canvas', onLeave: backFromAgent }
        : { label: 'Back to projects', onLeave: () => { void closeProject() } }}>
        <ConnectAgentScreen
          project={currentProject}
          fileCount={getSourceGraphFileCount()}
          indexing={graphIndexing}
          blankProject={blankProject && !mappingFromWorkbench}
          optionalMapping={mappingFromWorkbench}
          backLabel={agentSetupOpen ? '← Canvas' : '← Projects'}
          onComplete={() => {
            void window.ambio?.completeProjectLifecycle(currentProject.id, 'agentSetupCompletedAt')
              .then(updated => setCurrentProject(current => current?.id === updated.id ? updated : current))
              .catch(error => raiseFailure('agent-setup-save', 'Could not save agent setup', String(error)))
            setCompletedAgentSetupId(currentProject.id)
            setAgentSetupOpen(false)
            if (mappingFromWorkbench) setMappingFromWorkbench(false)
          }}
          onReview={() => {
            setBrowsingWithoutAgent(currentProject.id)
            setAgentSetupOpen(false)
            setReviewActive(true)
          }}
          onSkip={() => {
            if (mappingFromWorkbench) { leaveMapping(); return }
            setBrowsingWithoutAgent(currentProject.id)
            setAgentSetupOpen(false)
            void window.ambio?.completeProjectLifecycle(currentProject.id, 'reviewCompletedAt')
              .then(updated => setCurrentProject(current => current?.id === updated.id ? updated : current))
              .catch(error => raiseFailure('review-save', 'Could not save review completion', String(error)))
            setReviewActive(false)
          }}
          onBack={backFromAgent}
        />
      </ErrorBoundary>
    )
  }

  const documentsPanel = documentsOpen && <Suspense fallback={null}><DocumentsPanel onClose={() => setDocumentsOpen(false)} /></Suspense>

  if (!projectSurface && reviewActive) {
    projectSurface = (
      <ErrorBoundary resetKey={`review:${currentProject.id}`} leave={mappingFromWorkbench
        ? { label: 'Back to canvas', onLeave: leaveMapping }
        : { label: 'Back to projects', onLeave: () => { void closeProject() } }}>
        <ProjectReviewScreen
          project={currentProject}
          onFinishReview={() => {
            void window.ambio?.completeProjectLifecycle(currentProject.id, 'reviewCompletedAt')
              .then(updated => {
                setCurrentProject(current => current?.id === updated.id ? updated : current)
                if (useGraphStore.getState().currentProject?.id === updated.id) useGraphStore.setState({ currentProject: updated })
              })
              .catch(error => raiseFailure('review-save', 'Could not save review completion', String(error)))
            leaveMapping()
          }}
          onBack={() => {
            setBrowsingWithoutAgent(null)
            if (mappingFromWorkbench) setAgentSetupOpen(true)
          }}
        />
        {documentsPanel}
      </ErrorBoundary>
    )
  }

  const unmapped = !activeMapSheetId && projectAwaitsMapping(currentProject, architectureIsAuthored)
  return (
    <>
    <ReactFlowProvider>
      <div className="ambio-project-workbench" data-drawer-open={mapDrawer !== null || undefined} data-covered={!!projectSurface || undefined}
        ref={element => { if (element) element.inert = !!projectSurface }}>
        {/* Top toolbar */}
        <Toolbar
          covered={!!projectSurface}
          onSearch={() => setSearchOpen(true)}
          onManageAgentConnections={() => emitCommand('agent.connect')}
        />

        <div className="ambio-workspace">
        {/* Keep the map measured and mounted while the editor is in front. */}
        <div className="ambio-map-workspace" style={{ visibility: codeOpen ? 'hidden' : undefined }}
          aria-hidden={codeOpen || undefined} ref={element => { if (element) element.inert = codeOpen }}>
          <MapDrawer />
          <SheetMarkdown />
          {/* Follow the visible edge of the right sidebars, and of the properties panel, as they move. */}
          <div data-tutorial-target="canvas" style={{ flex: 1, position: 'relative', overflow: 'hidden', marginRight: 'calc(var(--workbench-sidebar-inset, 0px) + var(--detail-panel-inset, 0px))' }}>
          {/* REVISION 2: sheets are layers over the live canvas, not separate
              views - AmbioCanvas renders the base layer + active sheet overlay. */}
          <ErrorBoundary>
            <AmbioCanvas keepCenterOnResize />
          </ErrorBoundary>
          {unmapped && <aside className="ambio-unmapped-project" aria-label="Unmapped project">
            <div><strong>This project is unmapped</strong><p>Indexed source files are in Unsorted.</p></div>
            <button type="button" className="source-preview-button" onClick={() => emitCommand('project.map')}>Map Project</button>
          </aside>}

          {/* Beside the canvas, not inside it: the ghost that carries a node
              between the Floor and the unsorted bin must be able to appear
              without re-rendering the canvas that owns the drag. */}
          <BinDragGhostLayer />

          {/* Paint servers every node references. Defined once; renders nothing. */}
          <PaperTextureDefs />

          {/* Review Changes: what each turn and commit changed, on the map and in the code */}
          <ReviewChangesPanel placement="map" />
          {/* Memory: what each client remembers and the files that instruct it */}
          <MemoryPanel placement="map" />

          {/* The architecture an agent proposed, for you to confirm */}
          <ArchitectureProposalPanel />

          {/* Detail panel (right side) */}
          {detailPanelShown && <DetailPanel />}
          <SystemColorWheelHost />

          {/* Raises a decision when an agent asks to override a runtime value */}
          <InjectConfirmBanner />

          {/* Recovers the "indexed nothing, blank Floor, nothing to click" trap */}
          <EmptyIndexNotice
            onReconfigure={() => setProjectSettingsFor(currentProject)}
            hasExclusions={(currentProject.ignoredPaths?.length ?? 0) > 0}
            suppress={createdProjectId === currentProject.id}
          />

          {/* Agent activity log - everything the agent is doing, live */}

          {/* The agent's investigation: hypotheses, runs and their evidence,
              verdicts, the conclusion, and a way to talk back. It also plays
              back saved investigations. */}
          <ErrorBoundary>
            <CasePanel />
          </ErrorBoundary>

          </div>
        </div>
        {/* The primary canvas supplies the editor's live notes and map actions;
            its host portals here so the shell owns the workspace geometry. */}
        <div id="ambio-code-workspace" className="ambio-code-workspace" hidden={!codeOpen} />
        <div className="ambio-workspace-overlays" style={{ left: codeOpen ? 0 : 'var(--drawer-inset)' }}>
          <InterruptionLane />
        </div>
        {!projectSurface && documentsPanel}
        {searchOpen && <SearchBar onClose={() => setSearchOpen(false)} />}
        {explorerOpen && <ModelExplorer onClose={() => setExplorerOpen(false)} />}
        </div>

        {currentProject.id === TUTORIAL_PROJECT_ID && <>
          <TourCard />
          <TourWelcome covered={firstRun === 'installing'} onSkip={() => { void closeProject(); useTutorialStore.getState().showPreviewNotice() }} />
          {firstRun === 'installing' && <FirstRunCurtain onDone={finishFirstRun} onSkip={skipFirstRun} />}
        </>}
      </div>
    </ReactFlowProvider>
    {projectSurface && <div className="ambio-project-surface">{projectSurface}</div>}
    </>
  )
}
