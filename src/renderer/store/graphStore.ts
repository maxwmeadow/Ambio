import { decodeCanvasSnapshot } from './snapshotLoader.ts'
import { mergeFloorLayoutUpdates, mergeLayoutParents } from './floorLayoutUpdates.ts'
import { traceSync, beginPerfStage } from '../canvas/perfTrace.ts'
import { create } from 'zustand'
import { forgetFileSymbols } from '../canvas/symbolCache.ts'
import { createFrameWorkQueue } from '../canvas/frameWorkQueue.ts'
import { getPerfMetrics } from '../canvas/perfMetrics.ts'
import { shouldAnimateIndividualClassification } from '../canvas/canvasPerformance.ts'
import type {
  AgentAction,
  ProjectConfig,
  DbSystem,
  DbFile,
  DbInfraNode,
  InfraContent,
  InfraRequirement,
  InfraUnresolved,
  DbDependency,
  CanvasSnapshot,
  FloorLayout,
  DbGraphPatch,
  DeltaSummary,
  FileDeletePatch,
  FileUpdatePatch,
  LivingRelationshipChange,
  DeltaWorkSession,
  IndexingProgress,
} from '../../shared/types'
import { apiGetActiveWork, apiGetAgentActions } from '../canvas/arcdApi.ts'
import { HISTORY_REFRESH } from '../../shared/changeHistory.ts'
import { isCanvasSourceFile } from '../../shared/fileKinds.ts'
import { createLooseFileLookup, isShownSystem, visibleMapSystems } from '../../shared/floorPlacement.ts'
import {
  CASE_EVENT_TYPES,
  caseFromState,
  caseReplayFrames,
  caseReplayFrameIndex,
  reduceReplayCase,
  type CaseReplayFrame,
  emptyCase,
  reduceCase,
  traceStepsForRun,
  type CaseAnchor,
  type CaseFile,
  type CaseRun,
} from './caseFile.ts'
import {
  agentAttentionFor,
  expireAttention,
  mergeAttention,
  sameLiveStep,
  type AgentAttention,
} from '../canvas/agentActionVisual.ts'
import { checkoutAgentFile, nearAgentTarget, indexedAgentFile, type ObservedFileChange } from '../canvas/agentFileActivity.ts'
import type { PinnedQuestion } from '../../shared/agentQuestions.ts'
import { OFF_MAP, actionCursorId, agentIdentity, applyActionToCursors, applyQuestionToCursors, applyStepToCursors, applyWaitingToCursors, nextCursorChangeIn, resolvePendingCursors, settleCursors, type AgentCursors } from '../canvas/agentCursors.ts'
import { cursorArrived, cursorInFlight, cursorPresenting, layerDrawing, onCursorArrival } from '../canvas/cursorArrivals.ts'
import { useSourcePreviewStore } from './sourcePreviewStore.ts'
import { useAgentSessionStore } from './agentSessionStore.ts'
import { delegationMark } from '../../shared/teamTasks.ts'
import type { AgentFileStep } from '../../shared/agentFileActivity.ts'

// How long a read keeps a node lit. Long enough to notice an agent sweeping
// through a region, short enough that the map is not permanently glowing.
const AGENT_ATTENTION_MS = 2600
const AGENT_RUNNING_ATTENTION_MS = 15000
/** The cursors of conversations whose turn is running, their teams' included. */
function workingCursors(): ReadonlySet<string> {
  return new Set(useAgentSessionStore.getState().sessions.flatMap(session => [
    ...(session.working ? [session.id] : []),
    ...(session.team ?? []).flatMap(task => task.rowId && ['working', 'needs-you'].includes(delegationMark(task)) ? [task.rowId] : []),
  ]).map(id => `thread:${id}`))
}
let cursorSettleTimer: ReturnType<typeof setTimeout> | undefined
/** Wakes the store when a cursor next changes on its own (thinking, done, gone). */
function scheduleCursorSettle(): void {
  clearTimeout(cursorSettleTimer)
  const wait = nextCursorChangeIn(useGraphStore.getState().agentCursors, Date.now(), workingCursors())
  if (wait !== null) cursorSettleTimer = setTimeout(() => useGraphStore.getState().settleAgentCursors(), wait + 20)
}
// Recent actions kept in memory for the visual log; archd holds the full log.
const AGENT_LOG_WINDOW = 300
const FILE_ACTIVITY_WINDOW = 100

import { handleSheetPatch, refreshInbox, useSheetStore } from './sheetStore.ts'
import type { NodeFx } from '../canvas/sceneTypes'
import {
  editNodeFxKind,
  livingFlowEndpoints,
  relationshipVisual,
} from '../canvas/livingChoreography.ts'
import {
  activeLivingFlowDiagnostics,
  recordLivingFlowDiagnostic,
} from '../canvas/livingDiagnostics.ts'
import { archdApi, archdWs } from '../archdEndpoint.ts'

export interface CallTraceStep {
  callerFile: string
  callerSymbol: string
  calleeFile: string
  calleeSymbol: string
  callCount: number
  /** The callee is what the query or run is about; drawn with emphasis. */
  focus?: boolean
}

export type LivingRelationshipFx = LivingRelationshipChange & {
  key: number
  startedAt: number
  delayMs: number
  travelMs: number
  eventCount: number
}

// ─── Runtime layer types (mirror archd-go/internal/runtime) ─────────────────

export interface RuntimeValue {
  type: string
  value: string
}

export interface RuntimeWatch {
  id: string
  workspaceId: string
  fileId: string
  relPath: string
  symbol: string
  lineStart: number
  lineEnd: number
  callCount: number
  lastArgs?: Record<string, RuntimeValue>
  lastReturn?: RuntimeValue
  lastError?: string
  lastCallAt?: number
  rateLimited: boolean
}

export interface RuntimeEvent {
  kind: 'call' | 'return' | 'exception' | 'rate_limit'
  watchId: string
  traceId?: string
  parentTraceId?: string
  /** Present when this event happened inside a perturbed call subtree. */
  injectId?: string
  ts: number
  args?: Record<string, RuntimeValue>
  returnValue?: RuntimeValue
  durationMs?: number
  excType?: string
  message?: string
  fileId: string
  relPath: string
  symbol: string
  callCount: number
}

export interface RuntimeSession {
  id: string
  workspaceId: string
  language: string
  pid: number
  runtimeVersion: string
  connectedAt: number
}

/** One captured event in an investigation timeline (matches the Go CapturedEvent). */
export interface CapturedEvent {
  type: string
  offsetMs: number
  payload: unknown
}

/** A saved investigation document (matches the Go Investigation). */
export interface InvestigationDoc {
  id: string
  name: string
  commit: string
  branch: string
  createdAt: number
  durationMs: number
  events: CapturedEvent[]
  canvasSnapshot?: unknown
}

export interface ReplayState {
  id: string
  name: string
  commit: string
  branch: string
  /** When the captured investigation began - replayed events are placed on its clock. */
  startedAt: number
  events: CapturedEvent[]
  cursor: number   // index of the last-applied event; -1 = nothing applied yet
  frames: CaseReplayFrame[]
  frameCursor: number   // selected reader card; two cards can share one event
  playing: boolean
}

export interface RuntimeInjection {
  id: string
  workspaceId: string
  fileId: string
  relPath: string
  symbol: string
  paramName: string
  value: unknown
  once: boolean
  status: 'pending_confirm' | 'armed' | 'fired' | 'denied' | 'expired' | 'removed' | 'error'
  error?: string
  createdAt: number
  firedAt?: number
  originalValue?: RuntimeValue
  injectedValue?: RuntimeValue
}

/** Per-file aggregation of runtime activity, consumed by FileNode. */
export interface RuntimeNodeState {
  watchedSymbols: string[]
  callCount: number
  /** Incremented on every call - remounts the pulse ring to replay the animation. */
  pulseKey: number
  lastKind: RuntimeEvent['kind'] | null
  /** Compact human-readable summary of the last event, e.g. `validate(amount=-1.0)` */
  lastLabel: string
  rateLimited: boolean
  /** Perturbation: orange while an injection is pending/armed on this file. */
  injection: 'pending_confirm' | 'armed' | null
  /** Outcome of the last perturbed call touching this file: green or red. */
  verdict: 'pass' | 'fail' | null
  // Structured last-seen values for the hover tooltip.
  lastSymbol: string
  lastArgs: string
  lastReturn: string
  lastException: string
}

// ─── Store shape ──────────────────────────────────────────────────────────────

interface GraphState {
  // Project
  currentProject: ProjectConfig | null
  recentProjects: ProjectConfig[]

  // Graph data (matches Go CanvasSnapshot)
  systems: DbSystem[]
  files: DbFile[]
  /**
   * Assignments that arrived before the file did. An agent can place a file
   * archd has indexed while its watcher is still preparing the broadcast, so
   * `file:assigned` reaches the renderer first. The file takes this system
   * when it arrives, keyed by file ID.
   */
  pendingAssignments: Record<string, string | null>
  infraNodes: DbInfraNode[]
  /** Contract items, requirements and unattributed evidence (GET /api/infra). */
  infraContents: InfraContent[]
  infraRequirements: InfraRequirement[]
  infraUnresolved: InfraUnresolved[]
  /** Bumped when detection proposes infrastructure, so the tray can say so. */
  infraProposalKey: number
  infraRecordVersion: number
  infraConfirmation: { workspaceId: string; ids: ReadonlySet<string> } | null
  /** Hosts holding nothing that the person asked to see on the Floor, for this session. */
  shownHostIds: ReadonlySet<string>
  showHostOnMap: (id: string) => void
  infraDetailsWorkspaceId: string | null
  loadInfraDetails: (workspaceId: string) => Promise<void>
  dependencies: DbDependency[]
  floorLayouts: FloorLayout[]

  // Canvas expand/collapse state
  expandedSystemIds: Set<string>

  // UI state
  selectedNodeId: string | null
  inspectedNodeId: string | null
  infraPickerNodeId: string | null
  indexingProgress: IndexingProgress | null
  isIndexing: boolean
  connectionStatus: 'disconnected' | 'connecting' | 'connected'
  /** The project whose map has arrived. Until it is the open one, the daemon may not know the project yet: nothing else is worth asking it for. */
  mapLoadedFor: string | null
  selectionMode: boolean
  /** The Note tool: click the empty canvas for a default note or drag to size it. */
  placingNote: boolean
  agentActivities: { message: string; level: 'info' | 'warn' | 'success' | 'error'; timestamp: number }[]
  addAgentActivity: (activity: { message: string; level: 'info' | 'warn' | 'success' | 'error' }) => void
  clearAgentActivities: () => void

  // Call trace - set when an agent queries a call path; cleared after timeout or new trace
  activeTrace: CallTraceStep[] | null
  setActiveTrace: (trace: CallTraceStep[] | null) => void

  // Data-flow slice - set of file IDs in the current variable-reference slice
  dataFlow: { variable: string; fileIds: Set<string> } | null
  setDataFlow: (flow: { variable: string; fileIds: string[] } | null) => void

  // Live choreography - transient per-node animation intents (enter/edit) set
  // by applyDbPatch as the map changes, stamped onto nodes and auto-expired so
  // the canvas visibly reacts to real code edits. Not persisted.
  nodeFx: Record<string, NodeFx>
  clearNodeFx: (id: string, key: number) => void
  relationshipFx: LivingRelationshipFx[]
  clearRelationshipFx: (key: number) => void
  pendingFileDeletions: Record<string, number>
  finalizeFileDeletion: (id: string, key: number) => void
  /** A removed system stays briefly so it can dissolve; then it goes. */
  finalizeSystemDeletion: (id: string, key: number) => void
  /**
   * Set in the same update that moves a system or a file to a new parent, so
   * the canvas eases the move instead of jumping. Clears itself.
   */
  layoutGliding: number
  endLayoutGlide: (key: number) => void

  // The map changes of the Review Changes entry being looked at, which the
  // canvas frames. Review Changes is a history, not a queue: nothing here is
  // acknowledged (DECISIONS 2026-11-17).
  delta: DeltaSummary | null
  activeWorkSessions: DeltaWorkSession[]

  // Agent action log - everything an agent did, including reads. The log is
  // durable in archd; this holds the recent window for the visual log, plus
  // the transient attention signals the canvas renders. Attention is the ONLY
  // visual this stream owns; see agentActionVisual.ts for why.
  agentActions: AgentAction[]
  agentAttention: Record<string, AgentAttention>
  agentFileSteps: AgentFileStep[]
  observedFileChanges: ObservedFileChange[]
  applyAgentFileStep: (step: AgentFileStep) => void
  /** Plays an agent's file step on its cursor now (applyAgentFileStep queues it). */
  performAgentFileStep: (step: AgentFileStep) => void
  applyAgentAction: (action: AgentAction) => void
  /** Plays an agent's map call on its cursor now (applyAgentAction queues it on the session's timeline). */
  performAgentAction: (action: AgentAction) => void
  clearAgentAttention: (key: number) => void
  /** Each agent thread's cursor on the map: who is working where. See agentCursors.ts. */
  agentCursors: AgentCursors
  /** Sends an agent's cursor to the system it pins a question to. */
  showAgentAsking: (question: PinnedQuestion) => void
  /** The agents stopped until the person answers: each keeps a cursor while it waits. */
  showAgentsWaiting: (waiting: { threadId: string; client: string; rootPath?: string }[]) => void
  settleAgentCursors: () => void
  loadAgentActions: () => Promise<void>
  deltaReviewing: boolean
  deltaClaimId: string | null
  /** The agents working right now, by their own account. */
  loadActiveWork: () => Promise<void>
  /** Show an entry's map changes on the canvas, its first change framed; null stops. */
  showDelta: (summary: DeltaSummary | null, claimId?: string | null) => void
  selectDeltaClaim: (id: string | null) => void
  endDeltaReview: () => void
  applyWorkSession: (session: DeltaWorkSession) => void

  // Runtime layer - live sessions, watches, per-file activity
  runtimeSessions: RuntimeSession[]
  runtimeWatches: Record<string, RuntimeWatch>
  runtimeNodes: Record<string, RuntimeNodeState>
  runtimeInjections: Record<string, RuntimeInjection>
  applyRuntimeSession: (session: RuntimeSession, status: 'connected' | 'disconnected') => void
  applyRuntimeWatch: (watch: RuntimeWatch) => void
  removeRuntimeWatch: (watch: RuntimeWatch) => void
  applyRuntimeEvents: (events: RuntimeEvent[]) => void
  applyRuntimeInject: (inject: RuntimeInjection) => void

  // Investigation replay (Phase 8) - re-feeds captured events through the live
  // render path so a saved investigation plays back on the canvas.
  /**
   * The recording happening right now, agent-started or human-started. The
   * canvas showed nothing while an agent recorded, so a watcher could not tell
   * a live investigation from an idle one.
   */
  activeInvestigation: {
    id: string
    name: string
    startedAt: number
    eventCount: number
    origin: string
  } | null
  replay: ReplayState | null
  /**
   * The investigation as the person watching sees it: hypotheses, runs and
   * their evidence, verdicts, notes, the conclusion, and the conversation.
   * Folded from investigation:* events (caseFile.ts), live or replayed.
   */
  caseFile: CaseFile | null
  /** The watcher closed the panel for this case id; it reopens for the next case. */
  caseDismissedId: string | null
  applyCaseEvent: (type: string, payload: unknown, at?: number) => void
  loadCase: (workspaceId: string) => Promise<void>
  dismissCase: () => void
  showCase: () => void
  sendCaseMessage: (text: string, anchor?: CaseAnchor, caseId?: string) => Promise<void>
  beginInvestigation: (
    id: string,
    name: string,
    startedAt?: number,
    eventCount?: number,
    origin?: string,
  ) => void
  endInvestigation: () => void
  countInvestigationEvent: () => void
  startReplay: (doc: InvestigationDoc) => void
  stopReplay: () => void
  replaySeek: (index: number) => void      // reset visuals + apply events[0..index]
  replaySeekFrame: (index: number) => void
  setReplayPlaying: (playing: boolean) => void
  replayNext: () => boolean                // apply next event incrementally; false at end
  resetRuntimeVisuals: () => void

  // Actions
  setCurrentProject: (p: ProjectConfig | null) => void
  setRecentProjects: (ps: ProjectConfig[]) => void
  applySnapshot: (snap: CanvasSnapshot) => void
  applyClassification: (snap: CanvasSnapshot) => void
  applyDbPatch: (patch: DbGraphPatch) => void
  /** Applies a graph patch at once, past the hold for an agent's cursor (applyDbPatch). */
  applyGraphPatchNow: (patch: DbGraphPatch) => void
  toggleSystemExpanded: (id: string) => void
  collapseAll: () => void
  setSelectedNode: (id: string | null) => void
  setInspectedNode: (id: string | null) => void
  setInfraPickerNode: (id: string | null) => void
  setIndexingProgress: (progress: IndexingProgress | null) => void
  beginIndexing: () => void
  setIndexingComplete: () => void
  setConnectionStatus: (s: 'disconnected' | 'connecting' | 'connected') => void
  setSelectionMode: (active: boolean) => void
  setPlacingNote: (active: boolean) => void
  /**
   * The documents browser is reachable from two places - the toolbar and the
   * documents bin on the canvas - so the flag lives here rather than in either
   * of them. Two local flags would let two browsers open at once.
   */
  documentsOpen: boolean
  setDocumentsOpen: (open: boolean) => void
  /** A specific document asked for from outside the reader (chat chip or search). */
  /** A document to show in the reader, and the heading to scroll to in it. */
  requestedDocument: { fileId: string; seq: number; anchor?: string } | null
  openDocument: (fileId: string, anchor?: string) => void
  /** A row of the Infrastructure list whose relationships are drawn out onto the canvas. */
  selectedInfraId: string | null
  setSelectedInfra: (id: string | null) => void
  /**
   * Bumped whenever an unplaced file arrives. A counter rather than a flag so
   * a second arrival during the first animation restarts it instead of being
   * swallowed - the bin should pulse once per file, not once per burst.
   */
  unsortedArrivalKey: number

  getFile: (id: string) => DbFile | undefined
  getSystem: (id: string) => DbSystem | undefined
}

/**
 * Infra reaches the Floor when it is confirmed, the way a file reaches it when
 * it is assigned. A confirmation (or a node created confirmed, by an agent or
 * a person) plays the arrival; a new proposal only bumps the tray, since
 * detection can propose a dozen services at once.
 */
function infraArrival(
  state: { nodeFx: Record<string, NodeFx>; infraProposalKey: number },
  before: readonly DbInfraNode[],
  after: readonly DbInfraNode[],
): { nodeFx?: Record<string, NodeFx>; infraProposalKey?: number } {
  const previous = new Map(before.map(node => [node.id, node]))
  let nodeFx: Record<string, NodeFx> | undefined
  let proposals = 0
  for (const node of after) {
    const was = previous.get(node.id)
    if (node.status === 'confirmed' && was?.status !== 'confirmed') {
      const key = nextFxKey()
      scheduleFxExpiry(node.id, key)
      nodeFx = { ...(nodeFx ?? state.nodeFx), [node.id]: { kind: 'enter', key } }
    } else if (node.status === 'proposed' && !was) {
      proposals++
    }
  }
  return {
    ...(nodeFx ? { nodeFx } : {}),
    ...(proposals > 0 ? { infraProposalKey: state.infraProposalKey + 1 } : {}),
  }
}

function hasShownSystem(systems: ReadonlyArray<{ id: string }>, systemId: string | null | undefined): systemId is string {
  return !!systemId && systems.some(system => system.id === systemId)
}

export const useGraphStore = create<GraphState>((set, get) => ({
  currentProject: null,
  recentProjects: [],
  systems: [],
  files: [],
  pendingAssignments: {},
  infraNodes: [],
  infraContents: [],
  infraConfirmation: null,
  shownHostIds: new Set<string>(),
  showHostOnMap: id => set(state => ({ shownHostIds: new Set([...state.shownHostIds, id]) })),
  infraDetailsWorkspaceId: null,
  infraRequirements: [],
  infraUnresolved: [],
  infraProposalKey: 0,
  infraRecordVersion: 0,
  loadInfraDetails: async (workspaceId) => {
    try {
      const response = await fetch(`${archdApi()}/api/infra?workspace=${encodeURIComponent(workspaceId)}`)
      if (!response.ok) return
      const body = await response.json() as {
        contents?: InfraContent[]; requirements?: InfraRequirement[]; unresolved?: InfraUnresolved[]
      }
      if (get().currentProject?.id !== workspaceId) return
      set({
        infraDetailsWorkspaceId: workspaceId,
        infraContents: body.contents ?? [],
        infraRequirements: body.requirements ?? [],
        infraUnresolved: body.unresolved ?? [],
      })
    } catch {
      // archd unreachable - the inspector shows what it has
    }
  },
  dependencies: [],
  floorLayouts: [],
  expandedSystemIds: new Set(),
  selectedNodeId: null,
  inspectedNodeId: null,
  infraPickerNodeId: null,
  indexingProgress: null,
  isIndexing: false,
  connectionStatus: 'disconnected',
  mapLoadedFor: null,
  selectionMode: false,
  placingNote: false,
  agentActivities: [],
  addAgentActivity: (act) => set((state) => ({
    agentActivities: [...state.agentActivities, { ...act, timestamp: Date.now() }].slice(-100),
  })),
  clearAgentActivities: () => set({ agentActivities: [] }),

  activeTrace: null,
  setActiveTrace: (trace) => set({ activeTrace: trace }),

  delta: null,
  activeWorkSessions: [],
  agentActions: [],
  agentAttention: {},
  agentFileSteps: [],
  observedFileChanges: [],
  applyAgentFileStep: step => {
    const state = get()
    // A thought, a step from no conversation, a replay: as it comes. Anything
    // else plays on its session's timeline, at a pace you can follow.
    if (state.currentProject?.id !== step.workspaceId || state.replay || step.mapping || step.thought || !step.threadId) {
      get().performAgentFileStep(step)
      return
    }
    enqueueAgentStep(step)
  },
  performAgentFileStep: step => { set(state => {
    // Setup mapping shows its own progress; the Floor is not where it works.
    if (state.currentProject?.id !== step.workspaceId || state.replay || step.mapping) return state
    // A file in the Unsorted bin is not on the map: the cursor works in the open.
    const onMap = (file: DbFile | undefined) => file && hasShownSystem(state.systems, file.systemId) ? file : undefined
    const agentCursors = applyStepToCursors(state.agentCursors, step, path => onMap(checkoutAgentFile(state.files, path, step.rootPath)), nextFxKey(), Date.now(),
      path => nearAgentTarget(state.files.filter(file => hasShownSystem(state.systems, file.systemId)), path, step.rootPath))
    const color = agentIdentity(step.agent).color
    const running = step.phase === 'running'
    const failed = step.phase === 'failed'
    const key = nextFxKey()
    const agentAttention = { ...state.agentAttention }
    for (const [id, signal] of Object.entries(agentAttention)) {
      if (sameLiveStep(signal.step, step)) delete agentAttention[id]
    }
    let markedFile = false
    if (!failed) for (const target of step.targets) {
      if (target.operation !== 'read' && !running) continue
      const file = indexedAgentFile(state.files, target.path)
      if (!file || (!running && agentAttention[file.id]?.step?.phase === 'running')) continue
      const prior = state.agentAttention[file.id]
      const operation = target.operation === 'read' ? 'read' : 'write'
      agentAttention[file.id] = {
        key, targets: [file.id], step, operation, tool: operation, color,
        summary: operation === 'read' ? file.relPath : `Changing ${file.relPath}`,
        pulseKey: sameLiveStep(prior?.step, step) ? prior.pulseKey ?? prior.key : key,
      }
      markedFile = true
    }
    if (markedFile) window.setTimeout(() => get().clearAgentAttention(key), running ? AGENT_RUNNING_ATTENTION_MS : AGENT_ATTENTION_MS)
    const write = !step.phase && step.targets.some(target => target.operation !== 'read')
    return { agentAttention, agentCursors,
      agentFileSteps: write ? [step, ...state.agentFileSteps].slice(0, FILE_ACTIVITY_WINDOW) : state.agentFileSteps }
  }); scheduleCursorSettle() },
  applyAgentAction: (action) => {
    if (action.mapping) return
    if (get().replay) { get().performAgentAction(action); return }
    enqueueAgentAction(action)
  },
  performAgentAction: (action) => { if (action.mapping) return; set(state => {
    const found = agentAttentionFor(action, nextFxKey())
    const attention = found && { ...found, color: agentIdentity(action.agent).color }
    const labelOf = (id: string) => state.systems.find(system => system.id === id)?.name
      ?? state.files.find(file => file.id === id)?.relPath.split('/').at(-1)
      ?? state.infraNodes.find(node => node.id === id)?.name
    const agentCursors = state.replay ? state.agentCursors : applyActionToCursors(state.agentCursors, action, labelOf, nextFxKey(), Date.now())
    if (attention) {
      // Attention is transient: it says "the agent is looking here NOW".
      window.setTimeout(
        () => useGraphStore.getState().clearAgentAttention(attention.key),
        AGENT_ATTENTION_MS,
      )
    }
    return {
      agentActions: [action, ...state.agentActions].slice(0, AGENT_LOG_WINDOW),
      agentAttention: mergeAttention(state.agentAttention, attention),
      agentCursors,
    }
  }); scheduleCursorSettle() },
  agentCursors: {},
  showAgentAsking: question => {
    const { about } = question
    if (about?.kind !== 'system') return
    set(state => state.replay || !state.systems.some(system => system.id === about.id) ? state
      : { agentCursors: applyQuestionToCursors(state.agentCursors, { ...question, about, threadId: question.threadId.replace(/^chat:/, '') }, nextFxKey(), Date.now()) })
    scheduleCursorSettle()
  },
  showAgentsWaiting: waiting => {
    set(state => {
      const agentCursors = state.replay ? state.agentCursors : applyWaitingToCursors(state.agentCursors, waiting, workingCursors(), nextFxKey(), Date.now())
      return agentCursors === state.agentCursors ? state : { agentCursors }
    })
    scheduleCursorSettle()
  },
  settleAgentCursors: () => {
    set(state => {
      const agentCursors = settleCursors(state.agentCursors, Date.now(), workingCursors())
      return agentCursors === state.agentCursors ? state : { agentCursors }
    })
    scheduleCursorSettle()
  },

  clearAgentAttention: (key) => set(state => {
    const remaining = expireAttention(state.agentAttention, key)
    return remaining === state.agentAttention ? state : { agentAttention: remaining }
  }),
  loadAgentActions: async () => {
    const workspaceId = get().currentProject?.id
    if (!workspaceId) return
    try {
      set({ agentActions: await apiGetAgentActions(workspaceId) })
    } catch (error) {
      // The log is an observability aid, never a blocker.
      console.error('[agent-log] load failed', error)
    }
  },
  deltaReviewing: false,
  deltaClaimId: null,
  loadActiveWork: async () => {
    const workspaceId = get().currentProject?.id
    if (!workspaceId) return
    try {
      const sessions = await apiGetActiveWork(workspaceId)
      if (get().currentProject?.id === workspaceId) set({ activeWorkSessions: sessions.filter(session => session.endedAt === 0) })
    } catch (error) {
      // Who is working is context, never a blocker for opening the project.
      console.error('[work] load failed', error)
    }
  },
  showDelta: (summary, claimId) => set(summary
    // With no change chosen the canvas shows the whole entry, not its first change.
    ? { delta: summary, deltaReviewing: true, deltaClaimId: claimId ?? null }
    : { delta: null, deltaReviewing: false, deltaClaimId: null }),
  selectDeltaClaim: id => set({ deltaClaimId: id }),
  endDeltaReview: () => set({ delta: null, deltaReviewing: false, deltaClaimId: null }),
  applyWorkSession: (session) => set(state => {
    if (state.currentProject?.id !== session.workspaceId) return state
    const remaining = state.activeWorkSessions.filter(item => item.id !== session.id)
    return {
      activeWorkSessions: session.endedAt === 0
        ? [...remaining, session].sort((a, b) => a.startedAt - b.startedAt)
        : remaining,
    }
  }),

  dataFlow: null,
  setDataFlow: (flow) => set({
    dataFlow: flow ? { variable: flow.variable, fileIds: new Set(flow.fileIds) } : null,
  }),

  activeInvestigation: null,
  replay: null,
  caseFile: null,
  caseDismissedId: null,
  applyCaseEvent: (type, payload, at) => {
    const before = get().caseFile
    const next = get().replay && replayDispatching && before
      ? reduceReplayCase(before, type, payload, at ?? Date.now())
      : reduceCase(before, type, payload, at ?? Date.now())
    if (next === before) return
    set({ caseFile: next })
    if (type === 'investigation:run' && next) {
      const run = next.runs.at(-1)
      if (run) applyRunVisuals(run)
    }
  },
  loadCase: async (workspaceId) => {
    if (get().replay) return
    try {
      const res = await fetch(`${archdApi()}/api/investigation/case?workspace=${encodeURIComponent(workspaceId)}`)
      if (!res.ok) return
      const body = await res.json() as { case?: unknown }
      const hydrated = caseFromState(body.case)
      // Keep a closed case on screen: the watcher may not have read it yet.
      if (hydrated || get().caseFile?.status !== 'closed') set({ caseFile: hydrated })
    } catch {
      // archd unreachable - the panel simply stays as it was
    }
  },
  dismissCase: () => {
    const c = get().caseFile
    if (!c) return
    if (c.status === 'closed') set({ caseFile: null, caseDismissedId: null })
    else set({ caseDismissedId: c.id })
  },
  showCase: () => set({ caseDismissedId: null }),
  sendCaseMessage: async (text, anchor, caseId) => {
    const workspaceId = get().currentProject?.id
    if (!workspaceId || !text.trim()) return
    const target = get().caseFile
    if (caseId && (target?.id !== caseId || target.status !== 'live')) throw new Error('This investigation has ended or changed. Your draft is kept.')
    const res = await fetch(`${archdApi()}/api/investigation/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, caseId, text, fileId: anchor?.fileId, symbol: anchor?.symbol }),
    })
    if (!res.ok) {
      let message = await res.text()
      try { message = JSON.parse(message).error ?? message } catch { /* plain text */ }
      throw new Error(message)
    }
    const result = await res.json() as { message?: unknown }
    if (get().currentProject?.id === workspaceId && get().caseFile?.id === target?.id && result.message) {
      get().applyCaseEvent('investigation:message', {message:result.message})
    }
  },
  resetRuntimeVisuals: () => set({
    runtimeSessions: [], runtimeWatches: {}, runtimeNodes: {}, runtimeInjections: {},
    activeTrace: null, dataFlow: null,
  }),
  beginInvestigation: (id, name, startedAt, eventCount, origin) => set({
    activeInvestigation: {
      id,
      name,
      origin: origin ?? 'agent',
      // Defaults are for a recording that starts now, via the live broadcast.
      // Reconciling with archd passes the real values instead.
      startedAt: startedAt ?? Date.now(),
      eventCount: eventCount ?? 0,
    },
  }),
  endInvestigation: () => set({ activeInvestigation: null }),
  countInvestigationEvent: () => set(state => (state.activeInvestigation
    ? {
        activeInvestigation: {
          ...state.activeInvestigation,
          eventCount: state.activeInvestigation.eventCount + 1,
        },
      }
    : {})),
  startReplay: (doc) => {
    const startedAt = doc.createdAt ?? Date.now()
    get().resetRuntimeVisuals()
    set({
      replay: {
        id: doc.id, name: doc.name, commit: doc.commit, branch: doc.branch,
        startedAt,
        events: doc.events ?? [], cursor: -1, playing: false, frameCursor:-1,
        frames:caseReplayFrames(doc.id, doc.name, startedAt, doc.events ?? []),
      },
      caseFile: emptyCase(doc.id, doc.name, 'replay', 'agent', startedAt),
      caseDismissedId: null,
    })
    if (get().replay!.frames.length) get().replaySeekFrame(0)
  },
  stopReplay: () => {
    get().resetRuntimeVisuals()
    set({ replay: null, caseFile: null })
    const workspaceId = get().currentProject?.id
    if (workspaceId) void get().loadCase(workspaceId)
  },
  replayNext: () => {
    const rp = get().replay
    if (!rp) return false
    // A finding and its fix share a captured event, but each gets reading time.
    const nextFrame = rp.frames[rp.frameCursor + 1]
    if (nextFrame && nextFrame.eventIndex <= rp.cursor) {
      set({replay:{...rp, frameCursor:rp.frameCursor + 1, playing:rp.cursor >= rp.events.length - 1 && rp.frameCursor + 1 >= rp.frames.length - 1 ? false : rp.playing}})
      return true
    }
    if (rp.cursor >= rp.events.length - 1) return false
    const next = rp.cursor + 1
    dispatchReplayEvent(rp.events[next])
    const frameCursor = caseReplayFrameIndex(rp.frames,next)
    set({ replay: { ...rp, cursor:next, frameCursor, playing:next >= rp.events.length - 1 && frameCursor >= rp.frames.length - 1 ? false : rp.playing } })
    return true
  },
  replaySeek: (index) => {
    const rp = get().replay
    if (!rp) return
    const target = Math.max(-1, Math.min(index, rp.events.length - 1))
    // Reset map/runtime state and rebuild exactly the selected event prefix.
    get().resetRuntimeVisuals()
    set({ caseFile:emptyCase(rp.id,rp.name,'replay','agent',rp.startedAt) })
    for (let i = 0; i <= target; i++) dispatchReplayEvent(rp.events[i])
    set({ replay:{...get().replay!,cursor:target,frameCursor:caseReplayFrameIndex(rp.frames,target),playing:false} })
  },
  replaySeekFrame: (index) => {
    const rp = get().replay
    if (!rp || !rp.frames.length) return
    const target = Math.max(0,Math.min(index,rp.frames.length - 1))
    get().replaySeek(rp.frames[target].eventIndex)
    set({replay:{...get().replay!,frameCursor:target}})
  },
  setReplayPlaying: (playing) => {
    const rp = get().replay
    if (rp) set({replay:{...rp,playing:playing && !(rp.cursor >= rp.events.length - 1 && rp.frameCursor >= rp.frames.length - 1)}})
  },

  runtimeSessions: [],
  runtimeWatches: {},
  runtimeNodes: {},
  runtimeInjections: {},
  nodeFx: {},
  relationshipFx: [],
  pendingFileDeletions: {},
  layoutGliding: 0,

  applyRuntimeSession: (session, status) => set((state) => ({
    runtimeSessions: status === 'connected'
      ? [...state.runtimeSessions.filter(s => s.id !== session.id), session]
      : state.runtimeSessions.filter(s => s.id !== session.id),
  })),

  applyRuntimeWatch: (watch) => set((state) => {
    const watches = { ...state.runtimeWatches, [watch.id]: watch }
    return { runtimeWatches: watches, runtimeNodes: rebuildNodeWatches(state.runtimeNodes, watches) }
  }),

  removeRuntimeWatch: (watch) => set((state) => {
    const watches = { ...state.runtimeWatches }
    delete watches[watch.id]
    return { runtimeWatches: watches, runtimeNodes: rebuildNodeWatches(state.runtimeNodes, watches) }
  }),

  applyRuntimeEvents: (events) => set((state) => {
    const watches = { ...state.runtimeWatches }
    const nodes = { ...state.runtimeNodes }
    for (const ev of events) {
      const w = watches[ev.watchId]
      if (w) {
        watches[ev.watchId] = {
          ...w,
          callCount: ev.kind === 'call' ? ev.callCount : w.callCount,
          lastArgs: ev.kind === 'call' && ev.args ? ev.args : w.lastArgs,
          lastReturn: ev.kind === 'return' && ev.returnValue ? ev.returnValue : w.lastReturn,
          lastError: ev.kind === 'exception' ? `${ev.excType}: ${ev.message}` : w.lastError,
          lastCallAt: ev.kind === 'call' ? ev.ts : w.lastCallAt,
          rateLimited: ev.kind === 'rate_limit' ? true : w.rateLimited,
        }
      }
      const prev = nodes[ev.fileId] ?? emptyNodeState()
      // Verdict: an event inside a perturbed subtree colors this node -
      // clean return = green, exception = red.
      let verdict = prev.verdict
      if (ev.injectId) {
        if (ev.kind === 'return') verdict = 'pass'
        else if (ev.kind === 'exception') verdict = 'fail'
      }
      nodes[ev.fileId] = {
        ...prev,
        watchedSymbols: prev.watchedSymbols.length ? prev.watchedSymbols : nodeSymbols(watches, ev.fileId),
        callCount: ev.kind === 'call' ? prev.callCount + 1 : prev.callCount,
        pulseKey: ev.kind === 'call' || ev.kind === 'exception' ? prev.pulseKey + 1 : prev.pulseKey,
        lastKind: ev.kind,
        lastLabel: eventLabel(ev),
        rateLimited: ev.kind === 'rate_limit' ? true : prev.rateLimited,
        verdict,
        lastSymbol: ev.symbol || prev.lastSymbol,
        lastArgs: ev.kind === 'call' ? formatArgs(ev.args) : prev.lastArgs,
        lastReturn: ev.kind === 'return' ? (ev.returnValue?.value ?? '') : prev.lastReturn,
        lastException: ev.kind === 'exception' ? `${ev.excType}: ${ev.message}` : prev.lastException,
      }
    }
    return { runtimeWatches: watches, runtimeNodes: nodes }
  }),

  applyRuntimeInject: (inject) => set((state) => {
    const injections = { ...state.runtimeInjections, [inject.id]: inject }
    const nodes = { ...state.runtimeNodes }
    // Recompute the perturbation marker for the affected file.
    const active = Object.values(injections).filter(i => i.fileId === inject.fileId)
    const pending = active.some(i => i.status === 'pending_confirm')
    const armed = active.some(i => i.status === 'armed')
    const prev = nodes[inject.fileId] ?? emptyNodeState()
    nodes[inject.fileId] = {
      ...prev,
      injection: pending ? 'pending_confirm' : armed ? 'armed' : null,
      // A newly armed injection starts a fresh experiment - clear the verdict.
      verdict: inject.status === 'armed' ? null : prev.verdict,
    }
    return { runtimeInjections: injections, runtimeNodes: nodes }
  }),

  setCurrentProject: (project) => set((state) => {
    const switchedWorkspace = state.currentProject?.id !== project?.id
    if (!switchedWorkspace) {
      return {
        currentProject: project,
        selectedNodeId: null,
        inspectedNodeId: null,
        infraPickerNodeId: null,
        selectedInfraId: null,
      }
    }
    useSheetStore.setState({ workspaceId: project?.id ?? null, floorNotes: [], deletedNoteIds: {}, messages: [], inboxError: null, inboxConversations: [], inboxAvailableCount: 0, selectedCanvasIds: [], sheets: [], activeSheetId: null, visibleSheetIds: [], layersById: {}, elements: [], annotations: [], planned: [], plannedEdges: [], layouts: [] })
    return {
      currentProject: project,
      mapLoadedFor: null,
      systems: [],
      files: [],
      pendingAssignments: {},
      infraNodes: [],
      infraContents: [],
      infraConfirmation: null,
      infraDetailsWorkspaceId: null,
      dependencies: [],
      floorLayouts: [],
      indexingProgress: null,
      isIndexing: false,
      expandedSystemIds: new Set<string>(),
      selectedNodeId: null,
      inspectedNodeId: null,
      infraPickerNodeId: null,
      selectedInfraId: null,
      nodeFx: {},
      relationshipFx: [],
      pendingFileDeletions: {},
      delta: null,
      activeWorkSessions: [],
      agentAttention: {},
      agentCursors: {},
      agentFileSteps: [],
      observedFileChanges: [],
      deltaReviewing: false,
      deltaClaimId: null,
    }
  }),
  setRecentProjects: (ps) => set({ recentProjects: ps }),

  applySnapshot: (snap) => traceSync('snapshot.store', () => {
    const systems = snap.systems ?? []
    const files = snap.files ?? []
    const fileIds = new Set(files.map(file => file.id))
    set(state => ({
      mapLoadedFor: state.currentProject?.id ?? null,
      systems: visibleMapSystems(systems, files),
      files,
      // Membership in the snapshot is newer than anything held for its files.
      pendingAssignments: Object.fromEntries(Object.entries(state.pendingAssignments)
        .filter(([fileId]) => !fileIds.has(fileId))),
      infraNodes: snap.infraNodes ?? [],
      dependencies: snap.dependencies ?? [],
      floorLayouts: snap.floorLayouts ?? [],
      // Start with all top-level systems collapsed
      expandedSystemIds: new Set(),
      // A full snapshot is the resting baseline - drop any pending enter/edit
      // intents so a reload doesn't animate the whole map as if freshly built.
      nodeFx: {},
      relationshipFx: [],
      pendingFileDeletions: {},
    }))
  }, (snap.systems?.length ?? 0) + (snap.files?.length ?? 0)),

  applyClassification: (snap) => set((state) => {
    const previousSystems = new Map(state.systems.map(system => [system.id, system]))
    const previousFiles = new Map(state.files.map(file => [file.id, file]))
    const nextFx = { ...state.nodeFx }
    const pendingDeletionIds = new Set(Object.keys(state.pendingFileDeletions))
    const systems = snap.systems ?? []
    const nextFiles = (snap.files ?? []).filter(file => !pendingDeletionIds.has(file.id))
    // The snapshot reads membership after every assignment it could be
    // holding for, so a file it brings needs nothing held.
    const snapshotFileIds = new Set(nextFiles.map(file => file.id))
    const pendingAssignments = Object.fromEntries(Object.entries(state.pendingAssignments)
      .filter(([fileId]) => !snapshotFileIds.has(fileId)))
    const nextDependencies = (snap.dependencies ?? state.dependencies)
      .filter(dependency => !pendingDeletionIds.has(dependency.src) && !pendingDeletionIds.has(dependency.dst))
    const nextFloorLayouts = (snap.floorLayouts ?? state.floorLayouts)
      .filter(layout => !(layout.nodeType === 'file' && pendingDeletionIds.has(layout.nodeId)))
    const classificationMoveCount = nextFiles.reduce((count, file) => {
      const previous = previousFiles.get(file.id)
      return count + (previous && previous.systemId !== file.systemId ? 1 : 0)
    }, 0)
    const animateIndividualFiles = shouldAnimateIndividualClassification(classificationMoveCount)

    // Apply the same system visibility rule to the watcher batch as to a snapshot.
    const shownSystems = visibleMapSystems(systems, nextFiles)
    for (const system of shownSystems) {
      if (previousSystems.has(system.id)) continue
      const key = nextFxKey()
      nextFx[system.id] = { kind: 'enter', key }
      scheduleFxExpiry(system.id, key)
    }

    for (const file of nextFiles) {
      const previous = previousFiles.get(file.id)
      if (!previous || previous.systemId === file.systemId) continue
      // Moved into a withheld system: it went to Unsorted, not onto the canvas.
      if (!hasShownSystem(shownSystems, file.systemId)) continue
      // A baseline reconciliation can move hundreds of files at once. Their
      // new systems still receive the enter choreography above, but revealing
      // every hidden file for its own settle animation defeats semantic-zoom
      // virtualization during the most expensive frame of project startup.
      if (!animateIndividualFiles) continue
      // Do not cut off the stronger green creation signal when classification
      // lands during the same write burst.
      if (nextFx[file.id]?.kind === 'enter') continue
      const key = nextFxKey()
      nextFx[file.id] = { kind: 'classify', key }
      scheduleFxExpiry(file.id, key)
    }

    const nextSystemIds = new Set(shownSystems.map(system => system.id))
    return {
      systems: shownSystems,
      files: nextFiles,
      pendingAssignments,
      infraNodes: snap.infraNodes ?? state.infraNodes,
      dependencies: nextDependencies,
      floorLayouts: nextFloorLayouts,
      expandedSystemIds: new Set(
        [...state.expandedSystemIds].filter(id => nextSystemIds.has(id))
      ),
      nodeFx: nextFx,
    }
  }),

  finalizeSystemDeletion: (id, key) => set((state) => {
    if (state.nodeFx[id]?.key !== key) return state
    const { [id]: _dropped, ...rest } = state.nodeFx
    return { systems: state.systems.filter(system => system.id !== id), nodeFx: rest }
  }),

  endLayoutGlide: key => set(state => state.layoutGliding === key ? { layoutGliding: 0 } : state),

  clearNodeFx: (id, key) => set((state) => {
    const current = state.nodeFx[id]
    if (!current || current.key !== key) return state  // superseded by a newer intent
    const { [id]: _dropped, ...rest } = state.nodeFx
    return { nodeFx: rest }
  }),

  clearRelationshipFx: (key) => set((state) => {
    const event = state.relationshipFx.find(candidate => candidate.key === key)
    if (event) {
      const endpoints = livingFlowEndpoints(event)
      recordLivingFlowDiagnostic('renderer-expired', {
        traceId: event.traceId ?? 'legacy',
        key,
        route: `${endpoints.source}->${endpoints.target}`,
        semanticRoute: `${event.src}->${event.dst}`,
        relationship: event.relationship,
        change: event.change,
        eventCount: event.eventCount,
        active: activeLivingFlowDiagnostics(
          state.relationshipFx.filter(candidate => candidate.key !== key),
        ),
      })
    }
    return { relationshipFx: state.relationshipFx.filter(event => event.key !== key) }
  }),

  finalizeFileDeletion: (id, key) => set((state) => {
    if (state.pendingFileDeletions[id] !== key) return state
    const { [id]: _dropped, ...restFx } = state.nodeFx
    const { [id]: _finished, ...remainingDeletions } = state.pendingFileDeletions
    return {
      files: state.files.filter(file => file.id !== id),
      dependencies: state.dependencies.filter(dep => dep.src !== id && dep.dst !== id),
      floorLayouts: state.floorLayouts.filter(layout => !(layout.nodeType === 'file' && layout.nodeId === id)),
      relationshipFx: state.relationshipFx.filter(event => event.src !== id && event.dst !== id),
      selectedNodeId: state.selectedNodeId === id ? null : state.selectedNodeId,
      inspectedNodeId: state.inspectedNodeId === id ? null : state.inspectedNodeId,
      nodeFx: restFx,
      pendingFileDeletions: remainingDeletions,
    }
  }),

  applyDbPatch: (patch) => {
    // Sheet/annotation/canvas patches live in the sheet store (one-way dep).
    handleSheetPatch(patch as { type: string; payload: unknown })
    // A change an agent is making waits for its cursor to get there.
    if (holdForCursor(patch)) return
    applyAndVeil(patch)
  },

  applyGraphPatchNow: (patch) => {
    set((state) => {
      switch (patch.type) {
        case 'system:upserted': {
          const sys = patch.payload as DbSystem
          const exists = state.systems.some(system => system.id === sys.id)
          if (!isShownSystem(sys) || (sys.source === 'repository' && !sys.parentId &&
            !state.systems.some(child => child.parentId === sys.id) && !state.files.some(file => file.systemId === sys.id))) {
            return exists ? { systems: state.systems.filter(system => system.id !== sys.id) } : state
          }
          const systems = exists
            ? state.systems.map(s => s.id === sys.id ? sys : s)
            : [...state.systems, sys]
          // Reparenting discards geometry relative to the previous parent.
          // Keep a drag's optimistic layout when it already uses the new parent.
          const staleLayout = state.floorLayouts.find(layout =>
            layout.nodeType === 'system' && layout.nodeId === sys.id &&
            layout.parentNodeType !== 'infra' && layout.containmentKind !== 'hosted_by' &&
            layout.parentNodeId !== (sys.parentId ?? null))
          const floorLayouts = staleLayout
            ? state.floorLayouts.filter(layout => layout !== staleLayout)
            : state.floorLayouts
          // A brand-new system materializes in. An existing one shows what
          // happened to it: a new name types in over the old one, and a move
          // glides it into its new parent, which takes it in with a pulse.
          if (exists) {
            const before = state.systems.find(s => s.id === sys.id)!
            const renamed = before.name !== sys.name
            const moved = (before.parentId ?? null) !== (sys.parentId ?? null)
            // Brought back while it was dissolving (an undo): it stays.
            let nodeFx = state.nodeFx
            if (nodeFx[sys.id]?.kind === 'dissolve') {
              nodeFx = { ...nodeFx }
              delete nodeFx[sys.id]
            }
            if (!renamed && !moved) return { systems, floorLayouts, nodeFx }
            if (renamed) {
              const key = nextFxKey()
              scheduleFxExpiry(sys.id, key, SYSTEM_RENAME_MS)
              nodeFx = { ...nodeFx, [sys.id]: { kind: 'rename', key, fromName: before.name } }
            }
            if (moved && sys.parentId) nodeFx = receiveFx(nodeFx, sys.parentId)
            return { systems, floorLayouts, nodeFx, ...(moved ? beginLayoutGlide() : {}) }
          }
          const key = nextFxKey()
          scheduleFxExpiry(sys.id, key)
          return { systems, floorLayouts, nodeFx: { ...state.nodeFx, [sys.id]: { kind: 'enter', key } } }
        }
        case 'system:deleted': {
          const { id } = patch.payload as { id: string }
          const next = new Set(state.expandedSystemIds)
          next.delete(id)
          // Whatever was inside has already moved out (archd sends removals
          // last), so the empty frame dissolves where it stood, then goes.
          if (!state.systems.some(s => s.id === id) || prefersReducedMotion()) {
            return { systems: state.systems.filter(s => s.id !== id), expandedSystemIds: next }
          }
          const key = nextFxKey()
          setTimeout(() => useGraphStore.getState().finalizeSystemDeletion(id, key), SYSTEM_DISSOLVE_MS)
          return {
            expandedSystemIds: next,
            nodeFx: { ...state.nodeFx, [id]: { kind: 'dissolve', key } },
            ...beginLayoutGlide(),
          }
        }
        case 'file:updated': {
          const payload = patch.payload as DbFile | FileUpdatePatch
          const wrapped = 'file' in payload
          const sent = wrapped ? payload.file : payload
          // Its symbols may have changed with it; the card fetches them again.
          if (state.currentProject) forgetFileSymbols(state.currentProject.id, sent.id)
          const exists = state.files.some(f => f.id === sent.id)
          // An assignment saved while the watcher was still preparing this
          // file is newer than the membership the watcher read.
          const held = !exists && sent.id in state.pendingAssignments
          const file = held ? { ...sent, systemId: state.pendingAssignments[sent.id] } : sent
          const pendingAssignments = held
            ? Object.fromEntries(Object.entries(state.pendingAssignments).filter(([fileId]) => fileId !== file.id))
            : state.pendingAssignments
          const files = exists
            ? state.files.map(f => f.id === file.id ? file : f)
            : [...state.files, file]
          // The watcher proves whether content changed. Attribution is
          // irrelevant: every real edit gets the same visible canvas signal.
          const fxKind = editNodeFxKind(exists, wrapped && payload.animate)
          const traceId = wrapped ? payload.traceId : undefined
          if (!fxKind) return { files, pendingAssignments }
          const key = nextFxKey()
          const observedFileChanges = !state.replay && wrapped && payload.animate
            ? [{ key, fileId: file.id, path: file.path, operation: payload.change === 'created' ? 'add' as const : 'edit' as const, at: Date.now() }, ...state.observedFileChanges].slice(0, FILE_ACTIVITY_WINDOW)
            : state.observedFileChanges
          // A file nobody has placed does not appear on the Floor - it lands in
          // the unsorted bin. Playing the arrival on a node the canvas is not
          // drawing spends the signal on nothing, so the bin gets it instead.
          // The bin is where the file actually went, and that is what the
          // animation is for: telling you where to look.
          if (fxKind === 'enter' && isCanvasSourceFile(file) && !hasShownSystem(state.systems, file.systemId) &&
              !createLooseFileLookup(state.floorLayouts).has(file.id)) {
            return { files, pendingAssignments, observedFileChanges, unsortedArrivalKey: state.unsortedArrivalKey + 1 }
          }
          scheduleFxExpiry(file.id, key)
          return {
            files,
            pendingAssignments,
            observedFileChanges,
            nodeFx: {
              ...state.nodeFx,
              [file.id]: {
                kind: fxKind,
                key,
                traceId,
              },
            },
          }
        }
        case 'file:deleted': {
          const { id, traceId } = patch.payload as FileDeletePatch
          const file = state.files.find(file => file.id === id)
          if (!file) return state
          const key = nextFxKey()
          scheduleFileDeletion(id, key)
          return {
            observedFileChanges: state.replay ? state.observedFileChanges : [{ key, fileId: file.id, path: file.path, operation: 'delete' as const, at: Date.now() }, ...state.observedFileChanges].slice(0, FILE_ACTIVITY_WINDOW),
            nodeFx: { ...state.nodeFx, [id]: { kind: 'exit', key, traceId } },
            pendingFileDeletions: { ...state.pendingFileDeletions, [id]: key },
          }
        }
        case 'relationship:changed': {
          const relationship = patch.payload as LivingRelationshipChange
          const traceId = relationship.traceId ?? 'legacy'
          const visualEndpoints = livingFlowEndpoints(relationship)
          const route = `${visualEndpoints.source}->${visualEndpoints.target}`
          recordLivingFlowDiagnostic('renderer-intake', {
            traceId,
            route,
            semanticRoute: `${relationship.src}->${relationship.dst}`,
            relationship: relationship.relationship,
            change: relationship.change,
            reason: relationship.animate ? 'animate=true' : 'animate=false',
            active: activeLivingFlowDiagnostics(state.relationshipFx),
          })
          let dependencies = state.dependencies
          if (relationship.dependency && relationship.change !== 'removed') {
            const dep = relationship.dependency
            const exists = dependencies.some(item => item.id === dep.id ||
              (item.src === dep.src && item.dst === dep.dst && item.dependencyType === dep.dependencyType))
            dependencies = exists
              ? dependencies.map(item =>
                  item.id === dep.id ||
                  (item.src === dep.src && item.dst === dep.dst && item.dependencyType === dep.dependencyType)
                    ? dep : item)
              : [...dependencies, dep]
          } else if (relationship.change === 'removed' && relationship.dependencyId) {
            dependencies = dependencies.filter(item => item.id !== relationship.dependencyId)
          }
          if (!relationship.animate) {
            recordLivingFlowDiagnostic('renderer-ignored', {
              traceId,
              route,
              semanticRoute: `${relationship.src}->${relationship.dst}`,
              relationship: relationship.relationship,
              change: relationship.change,
              reason: 'animate=false',
              active: activeLivingFlowDiagnostics(state.relationshipFx),
            })
            return { dependencies }
          }
          const now = Date.now()
          // A save may report several symbol changes and more than one semantic
          // relationship for the same pair. Those updates all reach the graph
          // above, but the human sees one causal route per save. Coalescing by
          // backend trace prevents stacked pulses and stacked arrival flashes.
          // Legacy senders without a trace retain a narrow burst window.
          const duplicate = state.relationshipFx.findLast(event =>
            sameLivingSave(event, relationship, now) &&
            sameLivingRoute(event, visualEndpoints)
          )
          if (duplicate) {
            const preferIncoming =
              livingRelationshipPriority(relationship.relationship) >
              livingRelationshipPriority(duplicate.relationship)
            recordLivingFlowDiagnostic('renderer-coalesced', {
              traceId,
              key: duplicate.key,
              route,
              semanticRoute: `${relationship.src}->${relationship.dst}`,
              relationship: preferIncoming
                ? relationship.relationship
                : duplicate.relationship,
              change: mergedLivingChange(duplicate.change, relationship.change),
              eventCount: duplicate.eventCount + 1,
              reason: preferIncoming
                ? 'same-save-route/preferred-incoming'
                : 'same-save-route/retained-existing',
              active: activeLivingFlowDiagnostics(state.relationshipFx),
            })
            return {
              dependencies,
              relationshipFx: state.relationshipFx.map(event =>
                event.key === duplicate.key
                  ? {
                      ...event,
                      ...(preferIncoming ? relationship : {}),
                      change: mergedLivingChange(event.change, relationship.change),
                      key: event.key,
                      startedAt: event.startedAt,
                      delayMs: event.delayMs,
                      travelMs: event.travelMs,
                      eventCount: event.eventCount + 1,
                    }
                  : event
              ),
            }
          }
          const key = nextFxKey()
          const sameTraceFlowCount = relationship.traceId
            ? state.relationshipFx.filter(event => event.traceId === relationship.traceId).length
            : state.relationshipFx.length
          const delayMs = LIVING_FLOW_LEAD_IN_MS +
            Math.min(sameTraceFlowCount, 5) * LIVING_FLOW_STAGGER_MS
          const event: LivingRelationshipFx = {
            ...relationship,
            key,
            startedAt: now,
            delayMs,
            travelMs: LIVING_FLOW_TRAVEL_MS,
            eventCount: 1,
          }
          recordLivingFlowDiagnostic('renderer-scheduled', {
            traceId,
            key,
            route,
            semanticRoute: `${relationship.src}->${relationship.dst}`,
            relationship: relationship.relationship,
            change: relationship.change,
            eventCount: 1,
            reason: `trace-route-index=${sameTraceFlowCount}`,
            active: activeLivingFlowDiagnostics([...state.relationshipFx, event]),
            delayMs,
            travelMs: LIVING_FLOW_TRAVEL_MS,
          })
          scheduleRelationshipFxExpiry(key, delayMs)
          scheduleRelationshipArrival(
            visualEndpoints.target,
            key,
            delayMs,
            relationship.traceId,
          )
          return {
            dependencies,
            relationshipFx: [...state.relationshipFx, event],
          }
        }
        case 'file:assigned': {
          const { fileId, systemId } = patch.payload as { fileId: string; systemId: string | null }
          const previous = state.files.find(file => file.id === fileId)
          // The file is not here yet: hold the assignment for its arrival.
          if (!previous) return { pendingAssignments: { ...state.pendingAssignments, [fileId]: systemId } }
          const files = state.files.map(file => file.id === fileId ? { ...file, systemId } : file)
          // Match archd: geometry tied to the previous owner is removed,
          // while hosting and an optimistic drop into the new owner stay put.
          const staleLayout = state.floorLayouts.find(layout =>
            layout.nodeType === 'file' && layout.nodeId === fileId && layout.containmentKind !== 'hosted_by'
            && (layout.containmentKind === 'part_of' && layout.parentNodeType === 'system' ? layout.parentNodeId : null) !== systemId)
          const floorLayouts = staleLayout ? state.floorLayouts.filter(layout => layout !== staleLayout) : state.floorLayouts
          if (previous.systemId === systemId || !hasShownSystem(state.systems, systemId)) {
            return { files, floorLayouts }
          }
          // Assignment is when a new file reaches the canvas: it waited in
          // Unsorted until an agent (or you) gave it a home. Leaving the bin
          // plays the arrival; moving between systems is a quieter re-file.
          const fromBin = !hasShownSystem(state.systems, previous.systemId)
          const key = nextFxKey()
          scheduleFxExpiry(fileId, key)
          return {
            files,
            floorLayouts,
            nodeFx: receiveFx({ ...state.nodeFx, [fileId]: { kind: fromBin ? 'enter' : 'classify', key } }, systemId),
            // A file moving between systems glides there; one leaving the bin
            // already has its arrival.
            ...(fromBin ? {} : beginLayoutGlide()),
          }
        }
        case 'infra:upserted': {
          const node = patch.payload as DbInfraNode
          const previous = state.infraNodes.find(n => n.id === node.id)
          const infraNodes = previous
            ? state.infraNodes.map(n => n.id === node.id ? node : n)
            : [...state.infraNodes, node]
          return { infraNodes, ...infraArrival(state, previous ? [previous] : [], [node]) }
        }
        case 'infra:refreshed': {
          const { nodes, edges } = patch.payload as { nodes: DbInfraNode[] | null; edges: DbDependency[] | null }
          const next = nodes ?? []
          return {
            infraNodes: next,
            dependencies: [
              ...state.dependencies.filter(d => d.dstType !== 'infra' && d.srcType !== 'infra'),
              ...(edges ?? []),
            ],
            ...infraArrival(state, state.infraNodes, next),
          }
        }
        case 'infra:record': {
          const { workspaceId } = patch.payload as { workspaceId: string }
          return workspaceId === state.currentProject?.id ? { infraRecordVersion: state.infraRecordVersion + 1 } : {}
        }
        case 'infra:edge_status': {
          const { id, status } = patch.payload as { id: string; status: DbDependency['status'] }
          return { dependencies: state.dependencies.map(d => d.id === id ? { ...d, status } : d) }
        }
        case 'infra:deleted': {
          const { id } = patch.payload as { id: string }
          return {
            infraNodes: state.infraNodes.filter(n => n.id !== id),
            // the daemon's trigger removed the edges; mirror that locally
            dependencies: state.dependencies.filter(d => d.src !== id && d.dst !== id),
          }
        }
        case 'infra:connected': {
          const dep = patch.payload as DbDependency
          const matches = (edge: DbDependency) => edge.id === dep.id ||
            (edge.src === dep.src && edge.dst === dep.dst && edge.dependencyType === dep.dependencyType &&
              (edge.targetItem ?? '') === (dep.targetItem ?? ''))
          return {
            dependencies: state.dependencies.some(matches)
              ? state.dependencies.map(edge => matches(edge) ? dep : edge)
              : [...state.dependencies, dep],
          }
        }
        case 'infra:disconnected': {
          const { id } = patch.payload as { id: string }
          return { dependencies: state.dependencies.filter(d => d.id !== id) }
        }
        case 'floor:layouts': {
          const { layouts } = patch.payload as { revision: number; layouts: FloorLayout[] }
          const byKey = new Map(layouts.map(layout => [`${layout.nodeType}:${layout.nodeId}`, layout]))
          return {
            floorLayouts: mergeFloorLayoutUpdates(state.floorLayouts, layouts),
            systems: mergeLayoutParents(state.systems, byKey, 'system'),
            files: mergeLayoutParents(state.files, byKey, 'file'),
          }
        }
        default:
          return state
      }
    })
  },

  toggleSystemExpanded: (id) => set((state) => {
    const next = new Set(state.expandedSystemIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return { expandedSystemIds: next }
  }),

  collapseAll: () => set((state) =>
    state.expandedSystemIds.size === 0 ? state : { expandedSystemIds: new Set() }
  ),

  // Selecting on the canvas replaces a sidebar selection: one thing's lines at a time.
  setSelectedNode: (id) => set(state => ({
    selectedNodeId: id,
    selectedInfraId: id ? null : state.selectedInfraId,
  })),
  setInspectedNode: (id) => set({ inspectedNodeId: id }),
  setInfraPickerNode: (id) => set({ infraPickerNodeId: id }),

  setIndexingProgress: (progress) => set({
    indexingProgress: progress,
    isIndexing: progress !== null,
  }),

  // Project registration starts indexing before the first progress event can
  // arrive. Mark that boundary explicitly so a large raw snapshot cannot be
  // painted as a temporary file-only Floor in the gap.
  beginIndexing: () => set({ indexingProgress: null, isIndexing: true }),

  setIndexingComplete: () => set({ indexingProgress: null, isIndexing: false }),

  setConnectionStatus: (s) => set({ connectionStatus: s }),

  // Select, Lasso and Note are one tool switch: choosing one leaves the others.
  setSelectionMode: (active) => set(active ? { selectionMode: true, placingNote: false } : { selectionMode: false }),
  setPlacingNote: (active) => set(active ? { placingNote: true, selectionMode: false } : { placingNote: false }),
  documentsOpen: false,
  setDocumentsOpen: (open) => set(open ? { documentsOpen: true } : { documentsOpen: false, requestedDocument: null }),
  requestedDocument: null,
  openDocument: (fileId, anchor) => set({ documentsOpen: true, requestedDocument: { fileId, seq: nextFxKey(), anchor } }),
  selectedInfraId: null,
  setSelectedInfra: (id) => set({ selectedInfraId: id }),
  unsortedArrivalKey: 0,

  getFile: (id) => get().files.find(f => f.id === id),
  getSystem: (id) => get().systems.find(s => s.id === id),
}))

// ─── Runtime helpers ─────────────────────────────────────────────────────────

function emptyNodeState(): RuntimeNodeState {
  return {
    watchedSymbols: [], callCount: 0, pulseKey: 0, lastKind: null,
    lastLabel: '', rateLimited: false, injection: null, verdict: null,
    lastSymbol: '', lastArgs: '', lastReturn: '', lastException: '',
  }
}

function nodeSymbols(watches: Record<string, RuntimeWatch>, fileId: string): string[] {
  return Object.values(watches).filter(w => w.fileId === fileId).map(w => w.symbol)
}

/** Recompute each file's watched symbols after the watch set changes,
 *  pruning node state for files that no longer have any watch. */
function rebuildNodeWatches(
  nodes: Record<string, RuntimeNodeState>,
  watches: Record<string, RuntimeWatch>,
): Record<string, RuntimeNodeState> {
  const out: Record<string, RuntimeNodeState> = {}
  const fileIds = new Set(Object.values(watches).map(w => w.fileId))
  for (const fileId of fileIds) {
    const prev = nodes[fileId] ?? emptyNodeState()
    out[fileId] = { ...prev, watchedSymbols: nodeSymbols(watches, fileId) }
  }
  return out
}

function formatArgs(args?: Record<string, RuntimeValue>): string {
  if (!args) return ''
  return Object.entries(args).map(([k, v]) => `${k}=${v.value}`).join(', ')
}

function eventLabel(ev: RuntimeEvent): string {
  switch (ev.kind) {
    case 'call':      return `${ev.symbol}(${formatArgs(ev.args)})`
    case 'return':    return `${ev.symbol} → ${ev.returnValue?.value ?? 'None'}`
    case 'exception': return `${ev.symbol} ✗ ${ev.excType}: ${ev.message}`
    case 'rate_limit': return `${ev.symbol} rate-limited (watch auto-disabled)`
  }
}

// Live-choreography key: monotonic so a repeat edit on the same node bumps the
// key and re-fires its animation. Expiry removes the intent after the animation
// window so the node returns to rest (a newer intent supersedes an older one).
let fxKeyCounter = 0
function nextFxKey(): number { return ++fxKeyCounter }
export const LIVING_FLOW_TRAVEL_MS = 1250
export const LIVING_FLOW_STAGGER_MS = 90
export const LIVING_FLOW_LEAD_IN_MS = 240
// The destination surfaces only when the travelling segment reaches the
// destination perimeter. Revealing it earlier reads like the flow jumped from
// the edge into the middle of the card.
export const LIVING_FLOW_ARRIVAL_FRACTION = 0.96
export const LIVING_NODE_SIGNAL_MS = 1900
export const LIVING_ARRIVAL_MS = 1350
// Exit durations are the single source of truth for both the unmount timer and
// the CSS fade: the components publish them as custom properties, so the
// stylesheet can never drift out of sync and unmount an element mid-fade. The
// aperture outlasts the card inside it so the window is the last thing to close.
export const LIVING_FILE_SIGNAL_CLOSE_MS = 340
export const LIVING_WINDOW_CLOSE_MS = 440
// A deleted file has to outlive its own severed relationships: archd emits the
// fuse flows before the tombstone, and they radiate outward from this node. The
// card must stay solid while they burn and dissolve exactly as it unmounts,
// which is why the node's red exit animation is driven by this same number.
export const LIVING_FILE_DELETE_MS =
  LIVING_FLOW_TRAVEL_MS + LIVING_FLOW_STAGGER_MS * 5 + 250

function sameLivingSave(
  event: LivingRelationshipFx,
  incoming: LivingRelationshipChange,
  now: number,
): boolean {
  if (incoming.traceId) return event.traceId === incoming.traceId
  return !event.traceId && now - event.startedAt <= 140
}

function sameLivingRoute(
  event: LivingRelationshipFx,
  incomingEndpoints: { source: string; target: string },
): boolean {
  const existingEndpoints = livingFlowEndpoints(event)
  return existingEndpoints.source === incomingEndpoints.source &&
    existingEndpoints.target === incomingEndpoints.target
}

function livingRelationshipPriority(relationship: string): number {
  if (relationship === 'CALLS') return 3
  if (relationship === 'IMPORTS') return 2
  return 1
}

function mergedLivingChange(
  existing: LivingRelationshipChange['change'],
  incoming: LivingRelationshipChange['change'],
): LivingRelationshipChange['change'] {
  return existing === incoming ? existing : 'updated'
}

/** How long a system's own motion (rename, receive) plays. */
const SYSTEM_MOTION_MS = 900
/** Long enough for the split-flap board to turn over and settle (SplitFlapTitle). */
const SYSTEM_RENAME_MS = 1800
/** How long a removed system takes to dissolve before it leaves the canvas. */
export const SYSTEM_DISSOLVE_MS = 480
/** How long the canvas eases a live move: the layout transition's length, plus a frame. */
const LAYOUT_GLIDE_MS = 560

function prefersReducedMotion(): boolean {
  return typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Turn on the canvas's layout transition for one live move, unless motion is reduced. */
function beginLayoutGlide(): { layoutGliding?: number } {
  if (prefersReducedMotion()) return {}
  const key = nextFxKey()
  setTimeout(() => useGraphStore.getState().endLayoutGlide(key), LAYOUT_GLIDE_MS)
  return { layoutGliding: key }
}

/** A system taking in a new member pulses once, unless it is already showing something. */
function receiveFx(nodeFx: Record<string, NodeFx>, systemId: string): Record<string, NodeFx> {
  if (nodeFx[systemId]) return nodeFx
  const key = nextFxKey()
  scheduleFxExpiry(systemId, key, SYSTEM_MOTION_MS)
  return { ...nodeFx, [systemId]: { kind: 'receive', key } }
}

function scheduleFxExpiry(id: string, key: number, durationMs = LIVING_NODE_SIGNAL_MS): void {
  setTimeout(() => useGraphStore.getState().clearNodeFx(id, key), durationMs)
}
function scheduleRelationshipFxExpiry(key: number, delayMs = 0): void {
  setTimeout(
    () => useGraphStore.getState().clearRelationshipFx(key),
    delayMs + LIVING_FLOW_TRAVEL_MS + 250,
  )
}
function scheduleRelationshipArrival(
  id: string,
  key: number,
  delayMs: number,
  traceId?: string,
): void {
  setTimeout(() => {
    useGraphStore.setState((state) => {
      const event = state.relationshipFx.find(event => event.key === key)
      if (!event) {
        recordLivingFlowDiagnostic('renderer-arrival-skipped', {
          traceId: traceId ?? 'legacy',
          key,
          reason: 'flow-no-longer-active',
          active: activeLivingFlowDiagnostics(state.relationshipFx),
        })
        return state
      }
      const endpoints = livingFlowEndpoints(event)
      if (state.pendingFileDeletions[id] !== undefined) {
        recordLivingFlowDiagnostic('renderer-arrival-skipped', {
          traceId: event.traceId ?? traceId ?? 'legacy',
          key,
          route: `${endpoints.source}->${endpoints.target}`,
          semanticRoute: `${event.src}->${event.dst}`,
          relationship: event.relationship,
          change: event.change,
          reason: 'target-pending-deletion',
          active: activeLivingFlowDiagnostics(state.relationshipFx),
        })
        return state
      }
      const kind = relationshipVisual(event).targetKind
      recordLivingFlowDiagnostic('renderer-arrival', {
        traceId: event.traceId ?? traceId ?? 'legacy',
        key,
        route: `${endpoints.source}->${endpoints.target}`,
        semanticRoute: `${event.src}->${event.dst}`,
        relationship: event.relationship,
        change: event.change,
        eventCount: event.eventCount,
        reason: `target=${id};kind=${kind}`,
        active: activeLivingFlowDiagnostics(state.relationshipFx),
      })
      return { nodeFx: { ...state.nodeFx, [id]: { kind, key, traceId } } }
    })
    scheduleFxExpiry(id, key, LIVING_ARRIVAL_MS)
  }, delayMs + LIVING_FLOW_TRAVEL_MS * LIVING_FLOW_ARRIVAL_FRACTION)
}
function scheduleFileDeletion(id: string, key: number): void {
  // Relationship removals are broadcast before the tombstone. Keep the
  // endpoint in the React Flow model until the longest staggered exit has
  // completed, while pendingFileDeletions independently guarantees cleanup.
  setTimeout(
    () => useGraphStore.getState().finalizeFileDeletion(id, key),
    LIVING_FILE_DELETE_MS,
  )
}

// Runtime events can arrive at up to 100/sec per watch. Batch them and flush
// on a short interval so the canvas re-renders at most ~12 times per second.
let pendingRuntimeEvents: RuntimeEvent[] = []
let runtimeFlushTimer: ReturnType<typeof setTimeout> | null = null
let dataFlowClearTimer: ReturnType<typeof setTimeout> | null = null
let traceClearTimer: ReturnType<typeof setTimeout> | null = null

function queueRuntimeEvent(ev: RuntimeEvent): void {
  pendingRuntimeEvents.push(ev)
  if (runtimeFlushTimer === null) {
    runtimeFlushTimer = setTimeout(() => {
      const batch = pendingRuntimeEvents
      pendingRuntimeEvents = []
      runtimeFlushTimer = null
      useGraphStore.getState().applyRuntimeEvents(batch)
    }, 80)
  }
}

// ─── WebSocket connection ────────────────────────────────────────────────────

let ws: WebSocket | null = null
// Each connectToArchd call invalidates previous sockets' reconnect loops -
// otherwise every remount would spawn another loop that reconnects forever.
let wsGeneration = 0
let snapshotAbort: AbortController | undefined
let connectionCleanup: (() => void) | undefined

export function disconnectFromArchd(): void {
  ++wsGeneration
  connectionCleanup?.()
  connectionCleanup = undefined
  snapshotAbort?.abort()
  snapshotAbort = undefined
  if (ws) {
    try { ws.close() } catch { /* already closed */ }
    ws = null
  }
}

interface ProjectConnection {
  registered: Promise<boolean>
  onSnapshot: () => void
  onTimeout: () => void
}

async function fetchCanvasBaseline(workspaceId: string, signal: AbortSignal) {
  const finishFetch = beginPerfStage('snapshot.fetch')
  let response: Response
  try { response = await fetch(`${archdApi()}/api/snapshot/${workspaceId}`, { signal }) } finally { finishFetch() }
  if (!response.ok) throw new Error(`snapshot ${response.status}`)
  const indexing = response.headers?.get('X-Ambio-Indexing')
  return { snapshot: await decodeCanvasSnapshot(response, signal), indexing }
}

export function connectToArchd(wsUrl?: string, project?: ProjectConnection): void {
  disconnectFromArchd()
  const generation = wsGeneration
  const store = useGraphStore.getState()
  store.setConnectionStatus('connecting')
  let snapshotReceived = false
  let socketOpen = false
  let registrationFinished = false
  let fallback: AbortController | undefined
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  const cancelFallback = () => {
    clearTimeout(fallbackTimer)
    fallbackTimer = undefined
    fallback?.abort()
    fallback = undefined
  }
  connectionCleanup = () => {
    cancelFallback()
    clearTimeout(reconnectTimer)
    clearTimeout(timeout)
  }
  const connectionWorkspace = store.currentProject?.id
  const adopt = ({ snapshot, indexing }: Awaited<ReturnType<typeof fetchCanvasBaseline>>) => {
    const current = useGraphStore.getState()
    current.applySnapshot(snapshot)
    if (indexing === 'false') current.setIndexingComplete()
    scheduleInfraDetails()
    if (current.currentProject?.id) void refreshInbox(current.currentProject.id)
    if (!snapshotReceived) {
      snapshotReceived = true
      clearTimeout(timeout)
      project?.onSnapshot()
    }
  }
  // A project can still display its map over HTTP if live updates are down.
  // The socket owns the normal baseline and cancels this fallback on open.
  const pullWithoutSocket = async (attempt: number) => {
    if (generation !== wsGeneration || socketOpen || !connectionWorkspace) return
    const loading = new AbortController()
    fallback = loading
    try {
      const baseline = await fetchCanvasBaseline(connectionWorkspace, loading.signal)
      if (loading.signal.aborted || useGraphStore.getState().currentProject?.id !== connectionWorkspace) return
      adopt(baseline)
      if (baseline.indexing !== 'true') return
    } catch { /* allow the socket or next pull to recover */ }
    finally { if (fallback === loading) fallback = undefined }
    if (!loading.signal.aborted && attempt < 9) queueFallback(attempt + 1)
  }
  const queueFallback = (attempt: number) => {
    if (socketOpen || fallbackTimer || fallback) return
    fallbackTimer = setTimeout(() => {
      fallbackTimer = undefined
      void pullWithoutSocket(attempt)
    }, 1500)
  }
  if (project) void project.registered.then(registered => {
    if (generation !== wsGeneration) return
    if (!registered) {
      disconnectFromArchd()
      store.setConnectionStatus('disconnected')
    } else if (!snapshotReceived) {
      registrationFinished = true
      timeout = setTimeout(project.onTimeout, 15_000)
      queueFallback(0)
    }
  })

  const tryConnect = () => {
    if (generation !== wsGeneration) return
    const scopedUrl = new URL(wsUrl ?? `${archdWs()}/ws`)
    const workspaceId = useGraphStore.getState().currentProject?.id
    if (workspaceId) scopedUrl.searchParams.set('workspace', workspaceId)
    const socket = new WebSocket(scopedUrl.toString())
    let lastSeq: number | null = null
    let resyncing = false
    let resyncAgain = false
    let startedSnapshot = false
    let buffered: Array<{ type: string; payload: unknown; seq?: number }> = []
    const background = createFrameWorkQueue({
      schedule: run => requestAnimationFrame(run), cancel: id => cancelAnimationFrame(id), now: () => performance.now(),
      onBatch: (count, pending) => {
        const metrics = getPerfMetrics()
        if (count) metrics.backgroundBatches++
        metrics.maxBackgroundBatch = Math.max(metrics.maxBackgroundBatch, count)
        metrics.pendingBackgroundMessages = pending
      },
      onError: error => console.error('[ws] background update failed', error),
    })
    const dispatch = (message: { type: string; payload: unknown; seq?: number }) => {
      if (typeof requestAnimationFrame !== 'function') { handleWsMessage(message); return true }
      return background.push(() => { if (generation === wsGeneration) handleWsMessage(message) })
    }

    const resyncSnapshot = async (reason: string) => {
      if (generation !== wsGeneration) return
      if (resyncing) { resyncAgain = true; return }
      const workspaceId = useGraphStore.getState().currentProject?.id
      if (!workspaceId) return
      resyncing = true
      startedSnapshot = true
      background.clear()
      const loading = new AbortController()
      snapshotAbort = loading
      try {
        const baseline = await fetchCanvasBaseline(workspaceId, loading.signal)
        if (loading.signal.aborted || generation !== wsGeneration || useGraphStore.getState().currentProject?.id !== workspaceId) return
        adopt(baseline)
        const pending = buffered
        buffered = []
        resyncing = false
        for (const message of pending) {
          if (!dispatch(message)) { resyncAgain = true; break }
        }
        if (resyncAgain) { resyncAgain = false; void resyncSnapshot('changes-during-resync') }
      } catch (error) {
        if (loading.signal.aborted) return
        console.error(`[ws] ${reason} resync failed:`, error)
        resyncing = false
        socket.close()
      }
    }
    ws = socket

    socket.onopen = () => {
      if (generation !== wsGeneration) return
      socketOpen = true
      cancelFallback()
      useGraphStore.getState().setConnectionStatus('connected')
      void (async () => {
        if (project && !await project.registered) return
        if (generation !== wsGeneration || ws !== socket) return
        await resyncSnapshot('connection')
        if (generation !== wsGeneration || ws !== socket || typeof window === 'undefined') return
        window.dispatchEvent(new Event('ambio:proposal-draft'))
        window.dispatchEvent(new Event('ambio:proposal-refresh'))
      })()
    }

    socket.onmessage = (event) => {
      if (generation !== wsGeneration) return
      try {
        const msg = JSON.parse(event.data) as { type: string; payload: unknown; seq?: number }
        const sequenceGap = typeof msg.seq === 'number' &&
          lastSeq !== null &&
          msg.seq !== lastSeq + 1
        if (typeof msg.seq === 'number') lastSeq = msg.seq
        if (project && !startedSnapshot) {
          // The baseline will already include persisted graph changes made
          // before its request. Retain progress and other live-only signals.
          if (!['graph:snapshot', 'graph:patch', 'classification:updated', 'workspace:invalidate'].includes(msg.type)) buffered.push(msg)
          return
        }
        if (msg.type === 'workspace:invalidate') {
          void resyncSnapshot('workspace-change')
          return
        }
        if (sequenceGap) {
          console.warn('[ws] message sequence gap; restoring graph snapshot', { received: msg.seq })
          buffered.push(msg)
          void resyncSnapshot('sequence-gap')
          return
        }
        if (resyncing) {
          buffered.push(msg)
          return
        }
        if (!dispatch(msg)) void resyncSnapshot('background-overload')
      } catch {
        console.error('ws: failed to parse message', event.data)
      }
    }

    socket.onclose = () => {
      background.clear()
      if (generation !== wsGeneration) return
      socketOpen = false
      ws = null
      snapshotAbort?.abort()
      useGraphStore.getState().setConnectionStatus('disconnected')
      if (registrationFinished && !snapshotReceived) queueFallback(0)
      // archd may still be starting or publishing a fallback port on cold open.
      reconnectTimer = setTimeout(tryConnect, snapshotReceived ? 2000 : 250)
    }

    socket.onerror = () => socket.close()
  }

  tryConnect()
}

// While a replay is loaded, live runtime/trace/flow/note events are ignored so
// they don't clobber the played-back frame. Replay's own dispatches set this
// flag so they pass through.
let replayDispatching = false
const LIVE_GATED_TYPES = new Set([
  'runtime:call', 'runtime:return', 'runtime:exception', 'runtime:rate_limit',
  'runtime:watch', 'runtime:unwatch', 'runtime:session', 'runtime:inject',
  'runtime:inject_pending', 'call:trace', 'data:flow', 'agent:activity',
  'investigation:note', ...CASE_EVENT_TYPES,
])

function dispatchReplayEvent(ev: CapturedEvent): void {
  replayDispatching = true
  try {
    const startedAt = useGraphStore.getState().replay?.startedAt ?? 0
    handleWsMessage({ type: ev.type, payload: ev.payload, at: startedAt + (ev.offsetMs ?? 0) })
  } finally {
    replayDispatching = false
  }
}

// A run's evidence, drawn on the map with the same visuals as live runtime
// watches: the cross-file calls that actually happened animate as a trace, and
// each watched function's file carries its call count and last real values.
let runTraceClearTimer: ReturnType<typeof setTimeout> | null = null
function applyRunVisuals(run: CaseRun): void {
  const store = useGraphStore.getState()
  const steps = traceStepsForRun(run)
  if (steps.length > 0) {
    store.setActiveTrace(steps)
    if (runTraceClearTimer) clearTimeout(runTraceClearTimer)
    runTraceClearTimer = setTimeout(() => {
      if (useGraphStore.getState().activeTrace === steps) useGraphStore.getState().setActiveTrace(null)
      runTraceClearTimer = null
    }, 45_000)
  }
  if (run.watched.length === 0) return
  const nodes = { ...store.runtimeNodes }
  for (const w of run.watched) {
    const fileId = w.anchor?.fileId
    if (!fileId) continue
    const prev = nodes[fileId]
    const last = w.samples?.at(-1)
    const finding = run.findings.find(f => f.anchor?.fileId === fileId && f.severity !== 'info')
    nodes[fileId] = {
      watchedSymbols: [...new Set([...(prev?.watchedSymbols ?? []), w.anchor.symbol ?? ''])].filter(Boolean),
      callCount: w.calls,
      pulseKey: (prev?.pulseKey ?? 0) + 1,
      lastKind: w.errors > 0 ? 'exception' : 'return',
      lastLabel: finding ? finding.text.replace(/`/g, '') : `${w.anchor.symbol} ×${w.calls}`,
      rateLimited: false,
      injection: null,
      verdict: null,
      lastSymbol: w.anchor.symbol ?? '',
      lastArgs: last?.args ?? '',
      lastReturn: last?.returned ?? '',
      lastException: last?.threw ?? '',
    }
  }
  useGraphStore.setState({ runtimeNodes: nodes })
}

let infraDetailsTimer: ReturnType<typeof setTimeout> | null = null

/** Refetch contracts and requirements once a burst of infra changes settles. */
export function scheduleInfraDetails(): void {
  if (infraDetailsTimer) clearTimeout(infraDetailsTimer)
  infraDetailsTimer = setTimeout(() => {
    infraDetailsTimer = null
    const workspaceId = useGraphStore.getState().currentProject?.id
    if (workspaceId) void useGraphStore.getState().loadInfraDetails(workspaceId)
  }, 250)
}

export function handleWsMessage(msg: { type: string; payload: unknown; at?: number }): void {
  const store = useGraphStore.getState()
  const envelope = msg.payload as { workspaceId?: string; payload?: { workspaceId?: string } } | null
  const eventWorkspace = envelope?.workspaceId ?? envelope?.payload?.workspaceId
  if (eventWorkspace && eventWorkspace !== store.currentProject?.id) return
  // Gate live dynamic events during replay (graph/indexing events still apply).
  if (store.replay && !replayDispatching && (LIVE_GATED_TYPES.has(msg.type) || msg.type === 'investigation:started' || msg.type === 'investigation:stopped')) {
    return
  }
  // These are precisely the types archd records, so the live count matches
  // what the capture will contain.
  if (store.activeInvestigation && !replayDispatching && LIVE_GATED_TYPES.has(msg.type)) {
    store.countInvestigationEvent()
  }
  switch (msg.type) {
    case 'graph:snapshot':
      store.applySnapshot(msg.payload as CanvasSnapshot)
      scheduleInfraDetails()
      break
    case 'classification:updated':
      store.applyClassification(msg.payload as CanvasSnapshot)
      break
    case 'graph:patch':
      store.applyDbPatch(msg.payload as DbGraphPatch)
      if ((msg.payload as DbGraphPatch).type !== 'infra:record' &&
        String((msg.payload as DbGraphPatch).type).startsWith('infra:')) scheduleInfraDetails()
      break
    case 'indexing:progress':
      store.setIndexingProgress(msg.payload as IndexingProgress)
      break
    case 'indexing:complete':
      store.setIndexingComplete()
      break
    // The user stopped a full index, or the OS refused to watch more folders.
    // App turns both into something the user can act on.
    case 'indexing:cancelled':
      store.setIndexingComplete()
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ambio:indexing-cancelled', { detail: msg.payload }))
      break
    // A worktree came or went, a checkout's branch or HEAD moved, or another
    // checkout's changes moved (archd polls Git for those).
    // A branch's map changed, or the Floor moved to another branch's map.
    case 'branchmaps:changed':
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ambio:branch-maps-changed', { detail: msg.payload }))
      break
    case 'roots:changed':
    case 'checkouts:changed':
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ambio:checkouts-changed'))
      break
    case 'watcher:limited':
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('ambio:watcher-limited', { detail: msg.payload }))
      break
    // archd has finished baseline/reconciliation, so the journal is settled
    // and the Morning Delta can be read without racing the catch-up pass.
    case 'delta:ready':
      // Existing projects reconcile instead of running the full indexer, so
      // they do not emit indexing:complete. delta:ready is the shared terminal
      // event for both paths and closes the explicit beginIndexing boundary.
      store.setIndexingComplete()
      void store.loadActiveWork()
      if (typeof window !== 'undefined') window.dispatchEvent(new Event(HISTORY_REFRESH))
      break
    case 'investigation:started': {
      const started = msg.payload as { id?: string; name?: string; origin?: string }
      if (!replayDispatching) store.beginInvestigation(
        started?.id ?? '',
        started?.name ?? 'Investigation',
        undefined,
        undefined,
        started?.origin,
      )
      // An adopted auto-recording keeps its id; everything else is a new case.
      if (store.caseFile?.id !== started?.id || store.caseFile?.status !== 'live') {
        store.applyCaseEvent(msg.type, msg.payload, msg.at)
      } else if (started?.name) {
        useGraphStore.setState({ caseFile: { ...store.caseFile, name: started.name } })
      }
      break
    }
    case 'investigation:stopped':
      if (!replayDispatching) store.endInvestigation()
      store.applyCaseEvent(msg.type, msg.payload, msg.at)
      break
    case 'investigation:note':
    case 'investigation:hypothesis':
    case 'investigation:verdict':
    case 'investigation:run_started':
    case 'investigation:run':
    case 'investigation:conclusion':
    case 'investigation:message':
    case 'investigation:message_delivered':
      store.applyCaseEvent(msg.type, msg.payload, msg.at)
      break
    case 'agent:action':
      store.applyAgentAction(msg.payload as AgentAction)
      break
    case 'work:session':
      store.applyWorkSession(msg.payload as DeltaWorkSession)
      break
    case 'agent:activity':
      store.addAgentActivity(msg.payload as { message: string; level: 'info' | 'warn' | 'success' | 'error' })
      break
    case 'architecture:proposal-draft': {
      const draft = msg.payload as { workspaceId: string; status: string; systems?: number; chunks?: number }
      if (draft.workspaceId !== store.currentProject?.id) break
      if (draft.status === 'open' && (draft.chunks ?? 0) > 0) {
        store.addAgentActivity({ message: `Architecture mapping: ${draft.systems ?? 0} systems in ${draft.chunks} chunks`, level: 'info' })
      }
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('ambio:proposal-draft'))
      break
    }
    case 'architecture:proposal': {
      const notice = msg.payload as { workspaceId: string; proposalId: string }
      if (notice.workspaceId !== store.currentProject?.id) break
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ambio:proposal', { detail: notice }))
      }
      break
    }
    case 'data:flow': {
      const { variable, fileIds } = msg.payload as { variable: string; fileIds: string[] }
      store.setDataFlow({ variable, fileIds: fileIds ?? [] })
      store.addAgentActivity({
        message: `Data-flow slice: "${variable}" spans ${fileIds?.length ?? 0} file(s)`,
        level: 'info',
      })
      // Auto-clear the overlay after 30s so it doesn't linger.
      if (dataFlowClearTimer) clearTimeout(dataFlowClearTimer)
      dataFlowClearTimer = setTimeout(() => {
        const cur = useGraphStore.getState().dataFlow
        if (cur && cur.variable === variable) useGraphStore.getState().setDataFlow(null)
        dataFlowClearTimer = null
      }, 30_000)
      break
    }
    case 'call:trace': {
      const { steps } = msg.payload as { steps: CallTraceStep[] }
      store.setActiveTrace(steps ?? null)
      // Auto-clear after 30 seconds so the trace doesn't linger forever
      if (traceClearTimer) clearTimeout(traceClearTimer)
      traceClearTimer = setTimeout(() => {
        if (useGraphStore.getState().activeTrace === steps) {
          useGraphStore.getState().setActiveTrace(null)
        }
        traceClearTimer = null
      }, 30_000)
      break
    }

    // ── Runtime layer ──────────────────────────────────────────────────────
    case 'runtime:session': {
      const { session, status } = msg.payload as { session: RuntimeSession; status: 'connected' | 'disconnected' }
      store.applyRuntimeSession(session, status)
      store.addAgentActivity({
        message: status === 'connected'
          ? `Runtime adapter connected: ${session.language} (pid ${session.pid})`
          : `Runtime adapter disconnected (pid ${session.pid})`,
        level: status === 'connected' ? 'success' : 'warn',
      })
      break
    }
    case 'runtime:watch': {
      const { watch } = msg.payload as { watch: RuntimeWatch }
      store.applyRuntimeWatch(watch)
      break
    }
    case 'runtime:unwatch': {
      const { watch } = msg.payload as { watch: RuntimeWatch }
      store.removeRuntimeWatch(watch)
      break
    }
    case 'runtime:call':
    case 'runtime:return':
    case 'runtime:exception':
    case 'runtime:rate_limit': {
      const ev = msg.payload as RuntimeEvent
      if (ev.kind === 'rate_limit') {
        store.addAgentActivity({
          message: `Watch on ${ev.symbol} (${ev.relPath}) auto-disabled: >100 calls/sec`,
          level: 'warn',
        })
      }
      queueRuntimeEvent(ev)
      break
    }
    case 'runtime:inject_pending': {
      const { inject } = msg.payload as { inject: RuntimeInjection }
      store.applyRuntimeInject(inject)
      store.addAgentActivity({
        message: `⚠ Agent wants to inject ${inject.paramName}=${JSON.stringify(inject.value)} into ${inject.symbol} (${inject.relPath}) - confirm on canvas`,
        level: 'warn',
      })
      break
    }
    case 'runtime:inject': {
      const { inject } = msg.payload as { inject: RuntimeInjection }
      store.applyRuntimeInject(inject)
      if (inject.status === 'fired') {
        store.addAgentActivity({
          message: `Injection fired: ${inject.symbol}(${inject.paramName}: ${inject.originalValue?.value ?? '?'} → ${inject.injectedValue?.value ?? '?'})`,
          level: 'warn',
        })
      } else if (inject.status === 'error') {
        store.addAgentActivity({ message: `Injection failed: ${inject.error}`, level: 'error' })
      }
      break
    }
    case 'runtime:target_start': {
      const { target } = msg.payload as { target: { command: string[]; pid: number } }
      store.addAgentActivity({
        message: `Target launched: ${target.command.join(' ')} (pid ${target.pid})`,
        level: 'success',
      })
      break
    }
    case 'runtime:target_exit': {
      const { exitCode } = msg.payload as { exitCode: number }
      store.addAgentActivity({ message: `Target exited with code ${exitCode}`, level: exitCode === 0 ? 'info' : 'error' })
      break
    }
  }
}

// A file an agent was creating has been indexed: the cursor waiting on it
// moves onto it, so it appears where the agent is.
useGraphStore.subscribe((state, previous) => {
  if (state.files === previous.files || !Object.values(state.agentCursors).some(cursor => cursor.pending)) return
  const agentCursors = resolvePendingCursors(state.agentCursors, (path, rootPath) => checkoutAgentFile(state.files, path, rootPath)?.id, nextFxKey())
  if (agentCursors !== state.agentCursors) useGraphStore.setState({ agentCursors })
})

// ─── An agent's work plays on its session's timeline (DECISIONS 2026-11-30) ──
//
// Everything a session does joins its queue: a file it reads or edits, a map
// call it makes. A player takes one beat at a time: it flies the cursor to the
// beat's targets, then shows what the beat brings there (the edit, its new
// connections, a system materialising or dissolving), then pauses briefly
// before the next. An agent faster than that is never slowed; its queue fills,
// reads fold together and pauses shorten, and the map catches up beat by beat.
//
// The changes themselves arrive from the daemon on their own schedule. One a
// queued beat will bring waits for that beat to land (CURSOR_HOLD_MS at most);
// something new is placed at once but veiled, so the cursor can fly to it, and
// enters as it lands. A change no beat claims shows within CURSOR_CLAIM_MS.

/** A safety net for a stalled timeline: a change whose beat is still queued
 *  waits for it, however long the queue, but never longer than this. */
export const CURSOR_HOLD_MS = 30000
/** How long a change no beat claims waits to see whether one will. */
const CURSOR_CLAIM_MS = 600
/** A safety net only: a drawn cursor lands well before this, waiting for a new node included.
 *  Counted in drawn time: a stall in drawing pauses the journey, it does not use it up. */
const TRAVEL_MAX_MS = 3000
/** Frames are drawn but this cursor is not among them for this long: nothing will draw it. */
const UNDRAWN_MS = 1500
/** No frames at all for this long: the map is not on screen, so nobody is watching for it. */
const DARK_MS = 4000
const SHOW_WAIT_MS = 900
const DWELL_MS = 450
const DWELL_MIN_MS = 120
const QUEUE_LIMIT = 14
/** More connection lines than this from one file at once just say "busy". */
const LINES_PER_FILE = 6

const pathKey = (path: string | undefined) => path ? `path:${path.replace(/\\/g, '/').toLowerCase()}` : ''

interface Beat { step?: AgentFileStep; action?: AgentAction; keys: Set<string>; read: boolean; write: boolean }
interface Playing { beat: Beat; phase: 'travel' | 'show' | 'dwell'; since: number; targets: string[]; drawn: number; tick: number }
interface Timeline { queue: Beat[]; playing?: Playing }
const timelines = new Map<string, Timeline>()
let timelineTimer = 0
/** When a change last applied, by node and path key: an edit beat waits for its file's. */
const changedAt = new Map<string, number>()

function stepBeat(step: AgentFileStep): Beat {
  const files = useGraphStore.getState().files
  const keys = new Set<string>()
  for (const target of step.targets) {
    if (target.path) keys.add(pathKey(target.path))
    const file = checkoutAgentFile(files, target.path, step.rootPath)
    if (file) keys.add(file.id)
  }
  const read = !step.ended && step.targets.length > 0 && step.targets.every(target => target.operation === 'read')
  return { step, keys, read, write: !step.ended && step.targets.some(target => target.operation !== 'read') }
}

function enqueue(cursorId: string, beat: Beat): void {
  const timeline = timelines.get(cursorId) ?? { queue: [] }
  const last = timeline.queue.at(-1)
  // Reads one after another are one look at several files.
  if (beat.read && last?.read && last.step && beat.step) {
    last.step = { ...beat.step, targets: [...last.step.targets, ...beat.step.targets] }
    for (const key of beat.keys) last.keys.add(key)
  } else timeline.queue.push(beat)
  // Far behind: the oldest reads go; a change never does.
  while (timeline.queue.length > QUEUE_LIMIT) {
    const index = timeline.queue.findIndex(item => item.read)
    if (index < 0) break
    timeline.queue.splice(index, 1)
  }
  timelines.set(cursorId, timeline)
  scheduleTimelines(0)
}

function enqueueAgentStep(step: AgentFileStep): void {
  enqueue(`thread:${step.threadId}`, stepBeat(step))
}

function enqueueAgentAction(action: AgentAction): void {
  const state = useGraphStore.getState()
  // Which session's cursor it moves, decided now, so it plays in that queue.
  const id = actionCursorId(state.agentCursors, action, Date.now())
  const named = id.startsWith('thread:') ? { ...action, threadId: id.slice('thread:'.length) } : action
  const keys = new Set(action.targets ?? [])
  enqueue(id, { action: named, keys, read: action.kind === 'read', write: action.kind === 'write' })
}

function scheduleTimelines(delay = 60): void {
  if (timelineTimer && delay > 0) return
  if (timelineTimer) window.clearTimeout(timelineTimer)
  timelineTimer = window.setTimeout(runTimelines, delay)
}

function beatChanged(beat: Beat, since: number): boolean {
  for (const key of beat.keys) if ((changedAt.get(key) ?? 0) >= since) return true
  return false
}

function runTimelines(): void {
  timelineTimer = 0
  const now = Date.now()
  for (const [id, timeline] of timelines) {
    if (!timeline.playing) {
      const beat = timeline.queue.shift()
      if (!beat) { timelines.delete(id); continue }
      if (beat.step) useGraphStore.getState().performAgentFileStep(beat.step)
      else if (beat.action) useGraphStore.getState().performAgentAction(beat.action)
      let cursor = useGraphStore.getState().agentCursors[id]
      // Behind: it flies faster rather than skipping the flight.
      if (cursor) {
        const pace = timeline.queue.length > 3 ? 1.8 : timeline.queue.length > 1 ? 1.35 : 1
        if (cursor.pace !== pace) {
          cursor = { ...cursor, pace }
          useGraphStore.setState({ agentCursors: { ...useGraphStore.getState().agentCursors, [id]: cursor } })
        }
      }
      timeline.playing = { beat, phase: 'travel', since: now, targets: cursor?.targets ?? [], drawn: 0, tick: now }
    }
    const playing = timeline.playing
    const backlog = timeline.queue.length
    if (playing.phase === 'travel') {
      const off = !playing.targets.length || playing.targets.includes(OFF_MAP)
      // Landed, or nothing is drawing it (Code in front): only then does the
      // beat show. A cursor in flight is never cut short; it flies faster.
      const codeOpen = useSourcePreviewStore.getState().visible
      const drawing = layerDrawing(now)
      if (drawing) playing.drawn += now - playing.tick
      playing.tick = now
      const lost = drawing && !cursorInFlight(id, now) && playing.drawn > UNDRAWN_MS
      const dark = !drawing && now - playing.since > DARK_MS
      const undrawn = codeOpen || lost || dark
      if (off || cursorArrived(id, playing.targets) || undrawn || playing.drawn > TRAVEL_MAX_MS) {
        playing.phase = 'show'
        playing.since = now
        releaseHeldPatches()
      }
    }
    if (playing.phase === 'show') {
      // An edit stays while its file's change arrives and shows.
      const waiting = playing.beat.write && !beatChanged(playing.beat, playing.since - 2000) && now - playing.since < SHOW_WAIT_MS
      if (!waiting) { playing.phase = 'dwell'; playing.since = now }
    }
    // A card it opened on landing closes before it moves on.
    if (playing.phase === 'dwell' && !cursorPresenting(id, now) && now - playing.since >= Math.max(DWELL_MIN_MS, DWELL_MS - backlog * 70)) timeline.playing = undefined
  }
  releaseHeldPatches()
  if (timelines.size || heldPatches.length || pendingReveals.length) scheduleTimelines()
}

/** The keys a change waits on: what a beat that brings it would name. */
function cursorChangeNodes(patch: DbGraphPatch, state: GraphState): string[] {
  switch (patch.type) {
    case 'file:updated': {
      const payload = patch.payload as DbFile | FileUpdatePatch
      if (!('file' in payload) || !payload.animate) return []
      return [payload.file.id, pathKey(payload.file.path)].filter(Boolean)
    }
    case 'file:deleted': {
      const { id } = patch.payload as FileDeletePatch
      const file = state.files.find(candidate => candidate.id === id)
      return [id, ...(file?.path ? [pathKey(file.path)] : [])]
    }
    case 'relationship:changed': {
      const relationship = patch.payload as LivingRelationshipChange
      if (!relationship.animate) return []
      const origin = relationship.originId ?? relationship.src
      const file = state.files.find(candidate => candidate.id === origin)
      return [origin, ...(file?.path ? [pathKey(file.path)] : [])]
    }
    // Removed: the cursor goes to it first, then it dissolves.
    case 'system:deleted': {
      const { id } = patch.payload as { id: string }
      return state.systems.some(system => system.id === id) ? [id] : []
    }
    default:
      return []
  }
}

/** What a change must stay behind: earlier held changes to the same thing. */
function orderKeys(patch: DbGraphPatch): string[] {
  const payload = patch.payload as Record<string, any>
  switch (patch.type) {
    case 'file:updated': return [('file' in payload ? payload.file : payload).id]
    case 'file:deleted': return [payload.id]
    case 'file:assigned': return [payload.fileId]
    case 'relationship:changed': return [payload.originId ?? payload.src]
    case 'system:upserted': return [payload.id]
    case 'system:deleted': return [payload.id]
    default: return []
  }
}

interface HeldPatch { patch: DbGraphPatch; keys: string[]; order: string[]; since: number }
const heldPatches: HeldPatch[] = []

const activeAgents = (state: GraphState) => Object.values(state.agentCursors).filter(cursor => cursor.verb !== 'done')

function holdForCursor(patch: DbGraphPatch): boolean {
  const state = useGraphStore.getState()
  if (state.replay) return false
  const keys = cursorChangeNodes(patch, state)
  const order = orderKeys(patch)
  const behind = order.length > 0 && heldPatches.some(held => held.order.some(key => order.includes(key)))
  if (!behind && (!keys.length || (!activeAgents(state).length && !timelines.size))) return false
  heldPatches.push({ patch, keys, order, since: Date.now() })
  scheduleTimelines()
  return true
}

/** Whether a change may show: its beat has landed, or no beat will bring it. */
function claimReady(keys: readonly string[], since: number, now: number): boolean {
  const names = (beat: Beat) => keys.some(key => beat.keys.has(key))
  for (const timeline of timelines.values()) {
    if (timeline.playing && timeline.playing.phase !== 'travel' && names(timeline.playing.beat)) return true
  }
  const waited = now - since
  const coming = [...timelines.values()].some(timeline =>
    (timeline.playing?.phase === 'travel' && names(timeline.playing.beat)) || timeline.queue.some(names))
  if (coming) return waited >= CURSOR_HOLD_MS
  return waited >= CURSOR_CLAIM_MS || (!activeAgents(useGraphStore.getState()).length && !timelines.size)
}

// Something new on the map (a system, a file leaving the bin) cannot be held
// back: the cursor needs it in place to fly to. It is placed at once but
// veiled, and enters as its beat lands.
interface PendingReveal { id: string; since: number }
const pendingReveals: PendingReveal[] = []

function applyAndVeil(patch: DbGraphPatch): void {
  const before = useGraphStore.getState().nodeFx
  useGraphStore.getState().applyGraphPatchNow(patch)
  const now = Date.now()
  for (const key of [...cursorChangeNodes(patch, useGraphStore.getState()), ...orderKeys(patch)]) changedAt.set(key, now)
  const state = useGraphStore.getState()
  if (state.replay || (!activeAgents(state).length && !timelines.size)) return
  let nodeFx = state.nodeFx
  for (const [id, fx] of Object.entries(state.nodeFx)) {
    if (fx.kind !== 'enter' || before[id] === fx) continue
    nodeFx = { ...nodeFx, [id]: { kind: 'veiled', key: nextFxKey() } }
    pendingReveals.push({ id, since: now })
  }
  if (nodeFx !== state.nodeFx) {
    useGraphStore.setState({ nodeFx })
    scheduleTimelines()
  }
}

function revealArrivals(now: number): void {
  for (let index = pendingReveals.length - 1; index >= 0; index--) {
    const reveal = pendingReveals[index]
    const state = useGraphStore.getState()
    if (state.nodeFx[reveal.id]?.kind !== 'veiled') { pendingReveals.splice(index, 1); continue }
    if (!claimReady([reveal.id], reveal.since, now)) continue
    pendingReveals.splice(index, 1)
    const key = nextFxKey()
    useGraphStore.setState({ nodeFx: { ...state.nodeFx, [reveal.id]: { kind: 'enter', key } } })
    scheduleFxExpiry(reveal.id, key)
  }
}

function releaseHeldPatches(): void {
  const now = Date.now()
  // Each thing keeps its own order; different things do not wait for each other.
  const blocked = new Set<string>()
  const linesFrom = new Map<string, number>()
  for (let index = 0; index < heldPatches.length;) {
    const held = heldPatches[index]
    const waits = held.order.some(key => blocked.has(key)) || (held.keys.length > 0 && !claimReady(held.keys, held.since, now))
    if (waits) {
      for (const key of held.order) blocked.add(key)
      index++
      continue
    }
    heldPatches.splice(index, 1)
    let patch = held.patch
    // A burst of connection lines from one file: the first few run, the rest
    // land quietly, so a big re-index reads as one change, not a storm.
    if (patch.type === 'relationship:changed') {
      const relationship = patch.payload as LivingRelationshipChange
      const origin = relationship.originId ?? relationship.src
      const count = (linesFrom.get(origin) ?? 0) + 1
      linesFrom.set(origin, count)
      if (count > LINES_PER_FILE && relationship.animate) patch = { ...patch, payload: { ...relationship, animate: false } }
    }
    applyAndVeil(patch)
  }
  revealArrivals(now)
}

onCursorArrival(() => scheduleTimelines(0))
