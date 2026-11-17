import { decodeCanvasSnapshot } from './store/snapshotLoader'
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { ReactFlowProvider } from '@xyflow/react'

import { AmbioCanvas } from './canvas/AmbioCanvas'
import { subscribeToDeltaRefresh } from './canvas/deltaRefresh'
import { Toolbar } from './components/Toolbar'
import { DetailPanel } from './components/DetailPanel'
import { DocumentsPanel } from './components/DocumentsPanel'
import { BinDragGhostLayer } from './components/BinDragGhostLayer'
import { SearchBar } from './components/SearchBar'
import { useSourcePreviewStore } from './store/sourcePreviewStore'
import { ModelExplorer } from './components/ModelExplorer'
import { InjectConfirmBanner } from './components/InjectConfirmBanner'
import { PaperTextureDefs } from './canvas/nodes/PaperTexture'
import { DeltaPanel } from './components/DeltaPanel'
import { ArchitectureProposalPanel } from './components/ArchitectureProposalPanel'
import { ReplayBar } from './components/ReplayBar'
import { CasePanel } from './components/CasePanel'
import { TourCard } from './components/TourCard'
import { TourWelcome } from './components/TourWelcome'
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

import { useGraphStore, connectToArchd, scheduleInfraDetails } from './store/graphStore'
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
import { SheetRail } from './components/SheetRail'
import { SheetMarkdown } from './components/SheetMarkdown'
import { usePanelStore } from './store/panelStore'
import type { ProjectConfig } from '../shared/types'
import {
  completeSourceBoundaries,
  projectHasEnteredWorkbench,
  projectSetupInProgress,
  projectUsesBlankSetup,
  resolveProjectSourceBoundaries,
  sourceBoundariesAreComplete,
} from '../shared/projectLifecycle'
import { useShallow } from 'zustand/react/shallow'

import { demoSnapshot } from './demo/demoGraph'
import { ErrorBoundary } from './components/ErrorBoundary'
import { archdApi, archdWs } from './archdEndpoint.ts'
import { canRedo, canUndo, clearUndo, redoNext, undoLast } from './canvas/undoStack.ts'

const APP_PARAMS = new URLSearchParams(window.location.search)
const E2E_MODE = APP_PARAMS.get('e2e') === '1'
const E2E_HOME = E2E_MODE && APP_PARAMS.get('home') === '1'
const E2E_SETUP = E2E_MODE && APP_PARAMS.get('setup') === '1'
const E2E_CONNECT = E2E_MODE && APP_PARAMS.get('connect') === '1'
const E2E_REVIEW = E2E_MODE && APP_PARAMS.get('review') === '1'
const E2E_BLANK_PROJECT = E2E_MODE && APP_PARAMS.get('blank') === '1'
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
  return sourceBoundariesAreComplete(config) && projectHasEnteredWorkbench(config)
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
  const panels = {
    sheetRail: usePanelStore(s => s.sheetRail),
    detailPanel: usePanelStore(s => s.detailPanel),
  }
  const [explorerOpen, setExplorerOpen] = useState(false)
  // Shared with the canvas documents bin, so both entry points open one browser.
  const documentsOpen = useGraphStore(state => state.documentsOpen)
  const setDocumentsOpen = useGraphStore(state => state.setDocumentsOpen)
  const [currentProject, setCurrentProject] = useState<ProjectConfig | null>(
    E2E_MODE && !E2E_HOME && !E2E_SETUP ? E2E_PROJECT : null
  )
  // Pending project awaiting setup configuration before indexing starts
  const [pendingSetup, setPendingSetup] = useState<ProjectConfig | null>(
    E2E_SETUP ? E2E_PROJECT : null
  )
  const [reviewActive, setReviewActive] = useState(E2E_REVIEW)
  // Gates the launcher until the resume decision is known, so a resuming
  // launch never flashes the project list on its way into the workbench.
  const [resumeChecked, setResumeChecked] = useState(E2E_MODE)
  // The very first launch (the tour never offered) goes from the startup
  // splash straight into Harbor: the splash holds while Harbor is set up
  // ('pending'), then covers the workbench until its map has drawn.
  const [firstRun, setFirstRun] = useState<'pending' | null>(() => (E2E_MODE || useTutorialStore.getState().offered ? null : 'pending'))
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
      ;(window as unknown as { __ambioSourcePreviewStore?: unknown }).__ambioSourcePreviewStore = useSourcePreviewStore
      // A move reaches Edit → Undo once it is saved, a beat after it shows,
      // and an undo reaches Redo once its own save returns.
      ;(window as unknown as { __ambioCanUndo?: unknown }).__ambioCanUndo = canUndo
      ;(window as unknown as { __ambioCanRedo?: unknown }).__ambioCanRedo = canRedo
      return
    }
    if (!window.ambio) {
      connectToArchd()
    }
    // Infra service registry - one fetch, shared by canvas nodes and dialogs
    void useRegistryStore.getState().fetchRegistry()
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
    return subscribeToDeltaRefresh(window, () => { void useGraphStore.getState().loadDelta() })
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

  const openProject = useCallback(async (incomingConfig: ProjectConfig) => {
    // Undo history belongs to the project it was made in.
    clearUndo()
    let config = migrateLegacyProjectLifecycle(incomingConfig)
    // Setup that was started and not finished is resumed, however far the
    // project got: it has been opened and indexed, but nobody has organised
    // it, and the bare canvas is not where to leave someone.
    const resumingSetup = projectSetupInProgress(config)
    let returning = !resumingSetup && projectHasEnteredWorkbench(config)
    // Older builds did not persist this milestone. Their existing index is
    // durable evidence that opening should go straight to the workbench.
    if (!returning && !resumingSetup && window.ambio) {
      try {
        const scope = await fetch(`${archdApi()}/api/workspace-scope/${encodeURIComponent(config.id)}?rootPath=${encodeURIComponent(config.rootPath)}`)
        if (scope.ok && ((await scope.json()) as { indexed?: boolean }).indexed) returning = true
      } catch { /* a genuinely new project still follows its initial journey */ }
    }
    config = {
      ...config,
      workbenchOpenedAt: config.workbenchOpenedAt || Date.now(),
      // Recorded with the project, so the journey survives closing the app.
      ...(returning ? {} : { setupStartedAt: config.setupStartedAt || Date.now() }),
    }
    setCurrentProject(config)
    setStoreProject(config)
    // Questions and failures belong to the project that raised them. A new
    // workspace starts with an empty lane.
    useInterruptionStore.getState().clear()
    const isBlankProject = projectUsesBlankSetup(config)
    setInitialJourneyProjectId(returning ? null : config.id)
    setReviewActive(!returning && !isBlankProject && !config.reviewCompletedAt)
    setCreatedProjectId(isBlankProject ? config.id : null)

    if (window.ambio) {
      beginIndexing()
      // Save to recent projects list via IPC. Failing here used to leave the
      // workbench mounted against a project that never actually opened, so the
      // user got an empty canvas with no way to tell it had failed.
      try {
        await window.ambio.openProject(config)
      } catch (err) {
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
      void rememberOpenProject(config.id).catch(error =>
        raiseFailure('resume-save', 'Could not save project resume state', String(error)))
      // Connect to archd WebSocket for real-time graph updates
      connectToArchd(`${archdWs()}/ws`)
      // Register workspace with archd and start indexing
      console.log('[openProject] posting workspace:', { workspaceId: config.id, rootPath: config.rootPath, ignoredPaths: config.ignoredPaths })
      // The app starts archd and can open the last project in the same
      // second, before archd is listening. One refused connection then raised
      // a permanent "could not reach archd" over a canvas that loaded moments
      // later. Retry while the daemon starts; only a daemon that never
      // answers is a failure.
      const registerWorkspace = async (): Promise<Response> => {
        let lastError: unknown
        for (let attempt = 0; attempt < 12; attempt++) {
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
      registerWorkspace().then(async response => {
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
            return
          }
          raiseFailure('workspace-register', `Could not open ${config.name}`,
            `${detail} Your code is untouched.`)
          return
        }
        // Snapshot is pushed over WS on open, but if the socket connects a
        // beat late the broadcast is missed and the canvas stays empty - pull
        // it explicitly, retrying while indexing warms up.
        let tries = 0
        const pull = async () => {
          tries++
          // A WebSocket patch may beat this cold-load fallback. Once live data
          // exists, never replace it with a snapshot that would clear node FX.
          const live = useGraphStore.getState()
          if (live.systems.length > 0 || live.files.length > 0 || live.infraNodes.length > 0) {
            return
          }
          try {
            const res = await fetch(`${archdApi()}/api/snapshot/${config.id}`)
            if (res.ok) {
              const snap = await res.json()
              const hasGraph = (snap.systems?.length ?? 0) > 0 ||
                (snap.files?.length ?? 0) > 0 ||
                (snap.infraNodes?.length ?? 0) > 0
              if (hasGraph || tries >= 10) {
                const latest = useGraphStore.getState()
                if (latest.systems.length > 0 || latest.files.length > 0 || latest.infraNodes.length > 0) {
                  return
                }
                applySnapshot(snap)
                scheduleInfraDetails()
                return
              }
            }
          } catch { /* archd still starting */ }
          if (tries < 10) {
            setTimeout(pull, 1500)
            return
          }
          // Giving up silently left the user staring at a blank canvas with
          // nothing to read and nothing to click. Say what happened, and make
          // retrying one button rather than a restart.
          raiseFailure(
            'snapshot-cold-load',
            'Could not load this project from archd',
            'The daemon did not answer after 15 seconds. Your code is untouched - this is the map, not the repository.',
            [{
              label: 'Retry',
              primary: true,
              run: () => {
                useInterruptionStore.getState().resolve('snapshot-cold-load')
                tries = 0
                void pull()
              },
            }],
          )
        }
        void pull()
      }).catch(err => {
        setIndexingComplete()
        console.error('[openProject] archd workspace error:', err)
        // The retry above only exists once the workspace POST resolves. When
        // the POST itself rejects - archd not listening, port taken, refused
        // - nothing downstream ever runs, so this was the path that actually
        // produced the silent blank canvas.
        raiseFailure(
          'workspace-register',
          'Could not reach archd to open this project',
          `${err instanceof Error ? err.message : String(err)} - your code is untouched; this is the map, not the repository.`,
          [{
            label: 'Retry',
            primary: true,
            run: () => {
              useInterruptionStore.getState().resolve('workspace-register')
              void openProjectRef.current?.(config)
            },
          }],
        )
      })
    } else {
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

  const routeProjectBySourceBoundaryState = useCallback(async (config: ProjectConfig) => {
    if (sourceBoundariesAreComplete(config)) {
      await openProject(config)
      return
    }

    // Migrate projects indexed before explicit completion state existed. The
    // backend is authoritative because projects.json/localStorage can be
    // cleared independently from the per-project index.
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
        const requested = await window.ambio!.takeOpenRequest?.()
        if (requested) {
          await routeProjectBySourceBoundaryState(requested)
          return
        }
        const recent = await window.ambio!.listRecentProjects()
        if (!active) return
        const storedResume = await window.ambio!.getResumeProjectId()
        const legacyResume = localStorage.getItem(RESUME_KEY)
        if (legacyResume) localStorage.removeItem(RESUME_KEY)
        const decision = resumeDecision({
          resumeProjectId: storedResume ?? legacyResume,
          recentIds: recent.map(project => project.id),
          readyIds: new Set(recent.filter(projectIsReady).map(project => project.id)),
        })
        if (decision.kind === 'resume') {
          const target = recent.find(project => project.id === decision.projectId)
          if (target) await openProject(target)
        }
      } catch {
        // A failed resume must never trap the user on a blank screen: fall
        // through to the launcher, which always works.
      } finally {
        if (active) setResumeChecked(true)
      }
    })()
    return () => { active = false }
  }, [resumeChecked, openProject, routeProjectBySourceBoundaryState])

  // The Getting Started tour runs in the tutorial project (Harbor), which the
  // main process installs on first use, so it never touches the person's own
  // code or map. Opening it from another project closes that project first.
  const openTutorial = useCallback(async ({ fresh = false, then }: { fresh?: boolean; then: 'welcome' | 'tour' }): Promise<boolean> => {
    try {
      const { project } = await window.ambio.openTutorial(fresh)
      await openProject(project)
      const tour = useTutorialStore.getState()
      if (then === 'welcome') tour.showWelcome()
      else tour.start(fresh || tour.stop === TOUR_STOPS.length - 1 ? 0 : tour.stop)
      return true
    } catch (error) {
      raiseFailure('tutorial-open', 'Could not open the tutorial project', error instanceof Error ? error.message : String(error))
      return false
    }
  }, [openProject])

  // Leaving a project. Deliberate, so the next launch honours it rather than
  // resuming straight back into what was just left. archd keeps the project
  // indexed; this closes the view, not the workspace.
  const closeProject = useCallback(async () => {
    try { await forgetOpenProject() }
    catch (error) {
      raiseFailure('resume-clear', 'Could not clear project resume state', String(error))
      return
    }
    useInterruptionStore.getState().clear()
    useSourcePreviewStore.getState().leaveProject()
    setCurrentProject(null)
    setStoreProject(null)
    setCompletedAgentSetupId(null)
    setInitialJourneyProjectId(null)
    setBrowsingWithoutAgent(null)
    setAgentSetupOpen(false)
    setReviewActive(false)
    setDocumentsOpen(false)
  }, [setStoreProject])

  const openProjectDialog = useCallback(async () => {
    if (window.ambio) {
      const config = await window.ambio.openProjectDialog()
      if (config) {
        await routeProjectBySourceBoundaryState(config)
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
    void openProject(config).catch(() => {}).finally(() => {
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
  const firstRunDecided = useRef(false)
  useEffect(() => {
    if (E2E_MODE || !resumeChecked || firstRunDecided.current) return
    firstRunDecided.current = true
    const tour = useTutorialStore.getState()
    const first = !tour.offered && !currentProject
    tour.markOffered()
    if (!first) { setFirstRun(null); return }
    // On failure the launcher shows, with the reason in the lane.
    void openTutorial({ then: 'welcome' }).then(opened => { if (!opened) setFirstRun(null) })
  }, [resumeChecked, currentProject, openTutorial])

  // Finishing or closing the tour leaves the tutorial project for the
  // launcher, where the person opens their own code.
  const currentProjectId = currentProject?.id
  useEffect(() => useTutorialStore.subscribe((state, previous) => {
    if (previous.open && !state.open && currentProjectId === TUTORIAL_PROJECT_ID) void closeProject()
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

  useCommandHandlers({
    'view.panelSheetRail': () => usePanelStore.getState().toggle('sheetRail'),
    'view.panelDetail': () => usePanelStore.getState().toggle('detailPanel'),
    'project.new': () => {
      void (async () => {
        if (currentProject) await closeProject()
        setPendingSetup(null)
        setLauncherRequest({ kind: 'new', nonce: Date.now() })
      })()
    },
    'project.open': () => { void openProjectDialog() },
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
    'view.reviewChanges': async () => {
      const store = useGraphStore.getState()
      if (store.deltaReviewing) {
        store.endDeltaReview(false)
        return
      }
      const workspaceId = store.currentProject?.id
      if (!workspaceId) return
      const loaded = await store.loadDelta()
      const latest = useGraphStore.getState()
      if (latest.currentProject?.id !== workspaceId || latest.deltaReviewing) return
      if (!loaded) raiseFailure('delta-load', 'Could not load Review Changes', 'Open Review Changes again to retry.')
      else if (latest.delta?.claims?.length) latest.startDeltaReview()
      else raiseNotice('no-delta', 'Nothing to review', 'No architectural changes since your last review.')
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
    'go.floor': () => { if (currentProject) void useSheetStore.getState().openSheet(currentProject.id, null) },
    'go.nextSheet': () => stepSheet(1),
    'go.previousSheet': () => stepSheet(-1),
  })

  // Next/previous walk the Floor followed by each sheet, wrapping around.
  function stepSheet(direction: 1 | -1) {
    if (!currentProject) return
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

  // Something asked Ambio to open a project while it was running.
  const openRequested = useRef<(config: ProjectConfig) => Promise<void>>(async () => {})
  openRequested.current = async config => {
    if (currentProject?.id === config.id) return
    if (currentProject) await closeProject()
    setProjectSettingsFor(null)
    await routeProjectBySourceBoundaryState(config)
  }
  useEffect(() => window.ambio?.onOpenConversation?.(requested => useConversationPreferences.setState({ requested })), [])
  useEffect(() => window.ambio?.onOpenRequest?.(() => {
    void window.ambio.takeOpenRequest().then(config => { if (config) void openRequested.current(config) })
  }), [])

  // Drop a folder (or a file inside a project) anywhere on the window.
  useEffect(() => {
    if (!window.ambio?.pathForFile) return
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      const file = event.dataTransfer?.files?.[0]
      if (!file) return
      const path = window.ambio.pathForFile(file)
      if (path) void window.ambio.openPath(path)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // File → Open Recent, from the native menu or the title-bar menu.
  useOpenRecent(projectId => {
    void (async () => {
      const project = (await window.ambio?.listRecentProjects())?.find(candidate => candidate.id === projectId)
      if (!project) return
      if (currentProject?.id === project.id) return
      if (currentProject) await closeProject()
      setProjectSettingsFor(null)
      await routeProjectBySourceBoundaryState(project)
    })()
  })

  if (projectSettingsFor) {
    const editingOpenProject = currentProject?.id === projectSettingsFor.id
    return (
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
  if (pendingSetup && currentProject?.id !== pendingSetup.id) {
    return (
      <ErrorBoundary resetKey={`setup:${pendingSetup.id}`} leave={{ label: 'Back to projects', onLeave: cancelSetup }}>
        <ProjectSetupScreen
          baseConfig={pendingSetup}
          onConfirm={confirmSetup}
          onCancel={cancelSetup}
        />
      </ErrorBoundary>
    )
  }

  // Keep the splash in index.html visible while we decide whether to resume.
  if (!currentProject && (!resumeChecked || firstRun)) {
    // The startup splash (index.html) stays up; on a first launch it says
    // what it is doing.
    return <div className={firstRun ? 'ambio-resume-hold ambio-firstrun-hold' : 'ambio-resume-hold'} hidden />
  }

  // Home screen when no project is open
  if (!currentProject) {
    return (
      <ErrorBoundary resetKey="home">
        <HomeScreen
          request={launcherRequest}
          onEditProject={setProjectSettingsFor}
          onOpenProject={(config) => {
            void routeProjectBySourceBoundaryState(config)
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
  if (currentProject && (E2E_CONNECT || (!E2E_MODE && (agentSetupOpen || needsAgentSetup)))) {
    return (
      <ErrorBoundary resetKey={`connect:${currentProject.id}`} leave={agentSetupOpen
        ? { label: 'Back to canvas', onLeave: () => setAgentSetupOpen(false) }
        : { label: 'Back to projects', onLeave: () => { void closeProject() } }}>
        <ConnectAgentScreen
          project={currentProject}
          fileCount={getSourceGraphFileCount()}
          indexing={graphIndexing}
          blankProject={blankProject}
          backLabel={agentSetupOpen ? '← Canvas' : '← Projects'}
          onComplete={() => {
            void window.ambio?.completeProjectLifecycle(currentProject.id, 'agentSetupCompletedAt')
              .then(updated => setCurrentProject(current => current?.id === updated.id ? updated : current))
              .catch(error => raiseFailure('agent-setup-save', 'Could not save agent setup', String(error)))
            setCompletedAgentSetupId(currentProject.id)
            setAgentSetupOpen(false)
          }}
          onReview={() => { setBrowsingWithoutAgent(currentProject.id); setAgentSetupOpen(false) }}
          onSkip={() => {
            setBrowsingWithoutAgent(currentProject.id)
            setAgentSetupOpen(false)
            void window.ambio?.completeProjectLifecycle(currentProject.id, 'reviewCompletedAt')
              .then(updated => setCurrentProject(current => current?.id === updated.id ? updated : current))
              .catch(error => raiseFailure('review-save', 'Could not save review completion', String(error)))
            setReviewActive(false)
          }}
          onBack={agentSetupOpen ? () => setAgentSetupOpen(false) : closeProject}
        />
      </ErrorBoundary>
    )
  }

  const documentsPanel = documentsOpen && <DocumentsPanel onClose={() => setDocumentsOpen(false)} />

  if (currentProject && reviewActive) {
    return (
      <ErrorBoundary resetKey={`review:${currentProject.id}`} leave={{ label: 'Back to projects', onLeave: () => { void closeProject() } }}>
        <ProjectReviewScreen
          project={currentProject}
          onFinishReview={() => {
            void window.ambio?.completeProjectLifecycle(currentProject.id, 'reviewCompletedAt')
              .then(updated => setCurrentProject(current => current?.id === updated.id ? updated : current))
              .catch(error => raiseFailure('review-save', 'Could not save review completion', String(error)))
            setReviewActive(false)
          }}
          onBack={() => setBrowsingWithoutAgent(null)}
        />
        {documentsPanel}
      </ErrorBoundary>
    )
  }

  return (
    <ReactFlowProvider>
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', overflow: 'hidden' }}>
        {/* Top toolbar */}
        <Toolbar
          onSearch={() => setSearchOpen(true)}
          onManageAgentConnections={() => emitCommand('agent.connect')}
        />

        {/* Sheet rail + canvas area */}
        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
          {panels.sheetRail && <SheetRail />}
          <SheetMarkdown />
          {/* The shared sidebar slot reserves one stable width for either panel. */}
          <div data-tutorial-target="canvas" style={{ flex: 1, position: 'relative', overflow: 'hidden', marginRight: 'var(--workbench-sidebar-inset, 0px)' }}>
          {/* REVISION 2: sheets are layers over the live canvas, not separate
              views - AmbioCanvas renders the base layer + active sheet overlay. */}
          <ErrorBoundary>
            <AmbioCanvas />
          </ErrorBoundary>

          {/* Beside the canvas, not inside it: the ghost that carries a node
              between the Floor and the unsorted bin must be able to appear
              without re-rendering the canvas that owns the drag. */}
          <BinDragGhostLayer />

          {documentsPanel}

          {/* Paint servers every node references. Defined once; renders nothing. */}
          <PaperTextureDefs />

          {/* Morning Delta - what changed while you weren't watching */}
          <DeltaPanel />

          {/* The architecture an agent proposed, for you to confirm */}
          <ArchitectureProposalPanel />

          {/* Detail panel (right side) */}
          {panels.detailPanel && <DetailPanel />}

          {/* Search overlay */}
          {searchOpen && <SearchBar onClose={() => setSearchOpen(false)} />}
          {explorerOpen && <ModelExplorer onClose={() => setExplorerOpen(false)} />}

          {/* The one surface anything is allowed to interrupt you through.
              Everything below raises into it and renders nothing itself. */}
          <InterruptionLane />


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
              verdicts, the conclusion, and a way to talk back. Before the
              replay bar so the transport can move out from under it. */}
          <ErrorBoundary>
            <CasePanel />
          </ErrorBoundary>

          {/* Investigation Capture replay controls */}
          <ReplayBar />

          {currentProject.id === TUTORIAL_PROJECT_ID && <TourCard />}
          {currentProject.id === TUTORIAL_PROJECT_ID && <TourWelcome onSkip={() => { void closeProject() }} />}
          {firstRun && <FirstRunCurtain onDone={() => setFirstRun(null)} />}

          </div>
        </div>

      </div>
    </ReactFlowProvider>
  )
}
