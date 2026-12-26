// ─── ASM Layer Hierarchy ───────────────────────────────────────────────────

export type Layer = 'INFRA' | 'SERVICE' | 'MODULE' | 'FILE' | 'SYMBOL'

export const LAYER_ORDER: Layer[] = ['INFRA', 'SERVICE', 'MODULE', 'FILE', 'SYMBOL']

/** Legacy zoom thresholds kept for minimap coloring - canvas now uses semanticDepth */
export const LAYER_ZOOM_THRESHOLDS: Record<Layer, [number, number]> = {
  INFRA:   [0,    0.15],
  SERVICE: [0.15, 0.4],
  MODULE:  [0.4,  0.8],
  FILE:    [0.8,  2.0],
  SYMBOL:  [2.0,  Infinity],
}

// ─── Semantic zoom thresholds per depth ────────────────────────────────────
// Each node has a `semanticDepth` (0 = top-level system, 1 = subsystem, etc.)
// These thresholds control when children fade in as you zoom into their parent.

export const DEPTH_REVEAL_ZOOM: number[] = [0.0, 0.25, 0.60, 1.30]
export const DEPTH_REVEAL_RANGE = 0.20   // transition window in zoom units
export const DEPTH_GHOST_ZOOM: number[]  = [99,  0.50, 1.00, 99  ]  // when parent bg ghostifies

// ─── ASM Core Types ────────────────────────────────────────────────────────

export type NodeType =
  | 'infra'
  | 'service'
  | 'module'
  | 'file'
  | 'symbol'

export type DependencyType =
  | 'IMPORTS'
  | 'CALLS'
  | 'EXPORTS'
  | 'DEPENDS_ON'
  | 'CONTAINS'
  | 'READS_DB'
  | 'EMITS_EVENT'
  | 'PUBLISHES_EVENT'
  | 'DATA_FLOW'       // agent-authored semantic data flow
  | 'INHERITS'        // class inheritance
  | 'IMPLEMENTS'      // interface implementation

export interface AsmNode {
  id: string
  type: NodeType
  layer: Layer
  label: string
  filePath?: string
  language?: string
  lineCount?: number
  childCount: number
  parentId?: string
  position: { x: number; y: number }
  metadata: Record<string, unknown>
  // Semantic zoom
  semanticDepth: number       // 0 = top-level system, 1 = subsystem, 2 = file, 3 = symbol
  // runtime
  agentAuthored?: boolean     // true if an AI agent created/placed this node
}

export interface AsmDependency {
  id: string
  src: string
  dst: string
  type: DependencyType
  weight: number
  active: boolean
  label?: string              // semantic description of the connection
  bundled?: boolean
  bundleCount?: number
  agentAuthored?: boolean
}

export interface AsmGraph {
  nodes: AsmNode[]
  dependencies: AsmDependency[]
  version: number
}

// ─── WebSocket message types ────────────────────────────────────────────────

export type WsMessage =
  // Legacy demo / TypeScript archd messages
  | { type: 'graph:snapshot'; payload: AsmGraph }
  | { type: 'classification:updated'; payload: CanvasSnapshot }
  | { type: 'graph:patch'; payload: GraphPatch }
  | { type: 'agent:activity'; payload: AgentActivity }
  | { type: 'indexing:progress'; payload: IndexingProgress }
  | { type: 'indexing:complete'; payload: { totalNodes: number } }
  | { type: 'indexing:agent_ready'; payload: { totalFiles: number; totalNodes: number; mcpEndpoint: string } }
  // Go archd messages
  | { type: 'indexing:complete'; payload: { workspaceId: string } }

export interface GraphPatch {
  addedNodes: AsmNode[]
  removedNodeIds: string[]
  updatedNodes: AsmNode[]
  addedDependencies: AsmDependency[]
  removedDependencyIds: string[]
}

export interface AgentActivity {
  touchedNodeIds: string[]
  query: string
  tool: string
  timestamp: number
  tokenCount: number
}

export interface IndexingProgress {
  /** Finding files (total still 0), reading them, then linking imports and calls. */
  phase?: 'finding' | 'reading' | 'linking'
  indexed: number
  total: number
}

// ─── GQP Protocol Types ────────────────────────────────────────────────────

export interface GqpQueryRequest {
  focus: string
  hops?: number
  layers?: Layer[]
  dependency_types?: DependencyType[]
  exclude?: string[]
  return?: string[]
}

export interface GqpTraceRequest {
  entry_point: string
  follow?: DependencyType[]
  max_depth?: number
}

export interface GqpSubgraph {
  nodes: AsmNode[]
  dependencies: AsmDependency[]
  totalNodes: number
  estimatedTokens: number
}

// ─── MutationIntent Types ──────────────────────────────────────────────────

export type MutationIntentType =
  | 'REROUTE_EDGE'
  | 'EXTRACT_MODULE'
  | 'DELETE_EDGE'
  | 'MOVE_FILE'
  | 'MERGE_MODULES'
  | 'CREATE_SYSTEM'
  | 'ASSIGN_FILE'

export interface MutationIntent {
  id: string
  type: MutationIntentType
  timestamp: number
  semantic_hint: string
  constraint?: string
  payload: Record<string, unknown>
}

// ─── Project Config ────────────────────────────────────────────────────────

export interface ProjectConfig {
  id: string
  name: string
  rootPath: string
  /** Which launcher action established this project record. */
  creationSource?: 'new-project' | 'open-codebase'
  /** Refreshed from disk when the project is created, opened, or listed. */
  rootIsEmpty?: boolean
  /** Refreshed from disk: the folder was moved, renamed, or deleted. */
  rootMissing?: boolean
  /** Hidden from the launcher's recents. The project and its map remain. */
  hiddenFromRecents?: boolean
  ignoredPaths: string[]
  // Explicitly distinguishes "reviewed and include everything" (an empty
  // ignoredPaths array) from "the source-boundary decision has never run".
  sourceBoundariesReviewedAt?: number
  /** Opened directly in Code with indexing defaults, independently of map review. */
  openedForCode?: boolean
  /** Durable entry marker. Reopening a project never repeats initial agent/review gates. */
  workbenchOpenedAt?: number
  /**
   * Stamped when a project first opens into its setup journey. With no
   * completion milestone after it, setup was left part-way and is resumed.
   * Projects from before this field have neither and open as they always did.
   */
  setupStartedAt?: number
  agentSetupCompletedAt?: number
  reviewCompletedAt?: number
  languageOverrides: Record<string, string>
  layoutPreferences: {
    zoom: number
    panX: number
    panY: number
  }
  openedAt: number
  indexedAt?: number
  agentReadyAt?: number       // timestamp when raw index finished and agent can start
}

/** A deleted project's map, kept in Recently Deleted for 30 days. */
export interface TrashedProject {
  trashId: string
  config: ProjectConfig
  deletedAt: number
  expiresAt: number
}

/** One automatic daily backup of a project's map. */
export interface MapBackup {
  name: string
  createdAt: number
  bytes: number
}

// ─── Go archd backend types ─────────────────────────────────────────────────
// These match the JSON structs in archd-go/internal/db/store.go exactly.

export interface DbWorkspace {
  id: string
  name: string
  openedAt: number
}

export interface DbRoot {
  id: string
  workspaceId: string
  path: string
  indexedAt: number | null
}

/** A semantic grouping of files. Systems form a tree via parentId. */
export interface DbSystem {
  id: string
  workspaceId: string
  name: string
  parentId: string | null
  source: 'repository' | 'user' | 'agent' | 'directory' | 'cluster'
  /** "repository": the frame holding one repository inside a project. */
  kind?: string
  color: string | null
  description: string | null
  agentNotes: string | null
  depth: number
  positionX: number
  positionY: number
  width?: number | null
  height?: number | null
  createdAt: number
  updatedAt: number
}

export interface DbFile {
  id: string
  /** The indexed file this entry shows when `id` is a preview node's own id (a
   * proposal's file during review). Symbols and source are read through it. */
  sourceFileId?: string
  rootId: string
  path: string
  relPath: string
  language: string
  systemId: string | null
  lineCount: number
  /** Inferred semantic shape ('' | 'class' | 'cylinder' | 'hexagon'); override wins. */
  shape?: string
  shapeOverride?: string
  /** Class-first title when the file IS its class. */
  displayName?: string
  positionX: number
  positionY: number
  width?: number | null
  height?: number | null
  indexedAt: number
}

export interface DbSymbol {
  id: string
  fileId: string
  name: string
  kind: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'method'
  lineStart: number
  lineEnd: number
}

export interface DbDependency {
  id: string
  workspaceId: string
  src: string
  dst: string
  srcType: 'file' | 'system' | 'infra'
  dstType: 'file' | 'system' | 'infra'
  /** Structural kinds plus category-typed infra kinds (READS, WRITES, PUBLISHES, ...). */
  dependencyType: string
  weight: number
  createdBy: 'parser' | 'agent' | 'user' | 'runtime'
  /** file:line justifying an infra edge. */
  evidence?: string | null
  /** Infra edges: the contents item it is about (table, topic, key pattern...). */
  targetItem?: string
  /** Infra edges: detected relationships stay proposed until someone decides. */
  status?: 'proposed' | 'confirmed' | 'dismissed'
}

/** Infra category - the semantic role that defines edge kinds and silhouette. */
export type InfraCategory =
  | 'database' | 'cache' | 'queue' | 'storage' | 'search' | 'llm'
  | 'api' | 'auth' | 'platform' | 'observability' | 'email'
  | 'scheduler' | 'flags' | 'realtime' | 'secrets'

export interface DbInfraNode {
  id: string
  workspaceId: string
  name: string
  /** Which of several nodes of one service ("llm-manager" for a Docker container). */
  subtitle?: string
  /** @deprecated superseded by category/provider/service */
  infraType: string
  category: InfraCategory
  provider: string
  /** Registry service id ('aws/rds'); '' = unassigned generic node. */
  service: string
  subtype: string
  status: 'proposed' | 'confirmed' | 'dismissed'
  detectedBy?: unknown
  config?: Record<string, unknown>
  positionX: number
  positionY: number
  /** What fills the role in each environment (docs/INFRA.md "Model"). */
  implementations?: InfraImplementation[]
  policies?: InfraPolicies
}

export interface InfraImplementation {
  environment: string
  kind: 'in-process' | 'local-service' | 'emulator' | 'vendor'
  /** A file id or path, a compose service, an emulator name, or a host. */
  ref: string
  evidence?: string
}

/** An item of an infra node's contract: a table, topic, cache key, schedule... */
export interface InfraContent {
  id: string
  workspaceId: string
  infraId: string
  kind: string
  name: string
  detail?: Record<string, unknown>
  evidence?: string
  source: 'parser' | 'agent' | 'user' | 'runtime'
}

/** Something running the code needs; env vars by name only. */
export interface InfraRequirement {
  id: string
  workspaceId: string
  kind: 'env' | 'secret'
  name: string
  infraId?: string
  evidence?: string
  present: boolean
  source: string
}

/** A package detection saw but could not attribute to one service. */
export interface InfraUnresolved {
  Package: string
  Candidates: string[] | null
  Evidence: string
  /** What was seen when there are no candidates: a client for a service Ambio does not know. */
  Detail?: string
}

export interface InfraPolicies {
  costs_money?: boolean
  external_side_effects?: boolean
  never_in_tests?: boolean
  confirm_before_running?: boolean
}

export type FloorNodeType = 'system' | 'file' | 'infra' | 'note'
export type LayoutContainmentKind = 'root' | 'part_of' | 'hosted_by'
export type FloorPlacedBy = 'auto' | 'hand'

/** Visual Floor geometry, intentionally independent from semantic ownership. */
export interface FloorLayout {
  workspaceId: string
  nodeId: string
  nodeType: FloorNodeType
  parentNodeId: string | null
  parentNodeType: 'system' | 'infra' | null
  containmentKind: LayoutContainmentKind
  positionX: number
  positionY: number
  width: number
  height: number
  /** This frame's own size in its parent's coordinate space. */
  scale: number
  /**
   * How much this frame compresses its CONTENTS, independent of its own size.
   * A container that runs out of room shrinks its interior by moving this
   * number alone - its own geometry, chrome, and presentation scale are not
   * expressed in terms of it, so they cannot react to interior compression.
   *
   * Required rather than optional on purpose: a layout write is a full row
   * replacement, so an omitted value silently resets a container's compression
   * to 1. Making it mandatory turns that data loss into a compile error. The
   * daemon still normalizes a missing value to 1 for older clients.
   */
  interiorScale: number
  /**
   * Who set this position and size. `hand`: you dragged or resized it, and
   * Ambio never moves it. `auto`: Ambio placed it, so it closes up when a
   * member leaves its frame (archd layout_reflow.go). Required for the same
   * reason as `interiorScale`: a write replaces the whole row.
   */
  placedBy: FloorPlacedBy
  updatedAt: number
}

/** One entry of the infra service registry (GET /api/registry/services). */
export interface InfraService {
  id: string
  name: string
  category: InfraCategory
  subtype?: string
  provider: string
  brand: { icon: string; color: string; darkColor?: string }
  configFields?: string[]
  capabilities?: string[]
  layer?: 'embedded' | 'user' | 'workspace'
}

export interface InfraRegistry {
  categories: { id: InfraCategory; edgeKinds: string[] }[]
  services: InfraService[]
}

/** Full graph snapshot sent by Go archd over WebSocket on connect or full refresh. */
export interface CanvasSnapshot {
  workspaceId: string
  systems: DbSystem[]
  files: DbFile[]
  infraNodes: DbInfraNode[]
  dependencies: DbDependency[]
  floorLayouts?: FloorLayout[]
}

export interface FileUpdatePatch {
  file: DbFile
  change: 'created' | 'updated'
  animate: boolean
  traceId?: string
}

export interface FileDeletePatch {
  id: string
  relPath: string
  traceId?: string
}

/** An import that came or went; what a selection draws is kept current from it. */
export interface RelationshipChange {
  src: string
  dst: string
  /** File whose watcher event caused this change. */
  originId?: string
  relationship: string
  change: 'added' | 'removed'
  /** The import, when added. */
  dependency?: DbDependency
  /** The import that went, when removed. */
  dependencyId?: string
}

// ─── Morning Delta ───────────────────────────────────────────────────────────
// The net architectural diff since the user last acknowledged the structural
// journal. Mirrors archd's internal/delta package; net effect, not event log,
// so transient churn (created then deleted) never appears here.

export type DeltaChange = 'created' | 'updated' | 'deleted' | 'added' | 'removed'
export type DeltaActor = 'human' | 'agent' | 'both'

export interface DeltaFileChange {
  id: string
  relPath: string
  change: 'created' | 'updated' | 'deleted'
  actor: DeltaActor
  saves: number
  ts: number
  systemId?: string
  systemName?: string
  language?: string
}

export interface DeltaEdgeChange {
  srcId: string
  dstId: string
  srcLabel: string
  dstLabel: string
  change: 'added' | 'removed'
  relationship: string
  callerSymbol?: string
  calleeSymbol?: string
  srcSystem?: string
  dstSystem?: string
  /** The relationship crossed a system boundary when it changed. */
  cross: boolean
  actor: DeltaActor
  ts: number
}

export interface DeltaSystemChange {
  id: string
  name: string
  change: 'created' | 'deleted'
  actor: DeltaActor
  ts: number
}

export interface DeltaCounts {
  filesCreated: number
  filesUpdated: number
  filesDeleted: number
  edgesAdded: number
  edgesRemoved: number
  systemsAdded: number
  systemsRemoved: number
  crossBoundary: number
  agentFiles: number
  humanFiles: number
}

/**
 * A claim is the unit of architectural review: the smallest statement that
 * changes your understanding of the architecture. Call sites, imports and
 * individual files are EVIDENCE nested under the claim they support - twenty
 * files newly importing one module is one claim, never twenty rows.
 */
export type DeltaClaimKind =
  | 'system.coupling'
  | 'system.decoupling'
  | 'system.hub'
  | 'system.orphaned'
  | 'system.added'
  | 'system.removed'
  | 'system.membership'
  | 'file.unclassified'
  | 'system.internal'
  | 'meaning.moved'
  | 'meaning.renamed'
  | 'meaning.nested'
  | 'meaning.merged'
  | 'meaning.ungrouped'
  | 'meaning.grouped'
  | 'infra.linked'
  | 'infra.unlinked'

export interface DeltaEvidence {
  kind: string
  label: string
  detail?: string
  fileIds?: string[]
}

export interface DeltaClaim {
  id: string
  kind: DeltaClaimKind
  title: string
  subtitle: string
  severity: number
  score: number
  actor: DeltaActor
  ts: number
  /** A new coupling that closes a dependency loop between systems. */
  createsCycle: boolean
  /** Churn inside one system; hidden until the user asks for it. */
  internal: boolean
  /** For a boundary claim the boundary IS the claim - frame both systems. */
  focusSystemIds?: string[]
  focusFileIds?: string[]
  evidence: DeltaEvidence[]
  /** The declared work this change belongs to; empty means unexplained. */
  sessionId?: string
  /** Whether agent work matched an immutable build spec dispatched first. */
  intentStatus?: 'expected' | 'unexpected'
  intentIds?: string[]
  /** A change to meaning (moved, renamed, nested...) can be undone from here. */
  undoEventIds?: number[]
  /** Where the code still disagrees with the files this change placed. */
  codeFit?: CodeFitFinding[]
}

/**
 * Where the code disagrees with where the map puts a file (archd
 * `db/code_fit.go`): it lives outside its system's folder, or its imports
 * mostly connect to another system.
 */
export interface CodeFitFinding {
  kind: 'folder' | 'coupling'
  fileId: string
  filePath: string
  systemId: string
  systemName: string
  suggestedPath?: string
  otherSystemName?: string
  summary: string
  ask: string
}

/** A make-the-code-match work order's disagreement, re-checked by Ambio. */
export interface CodeCheckResult {
  sent: CodeFitFinding
  state: 'agrees' | 'disagrees' | 'map-changed' | 'file-gone'
  now: string
}

/**
 * An agent's own account of what it set out to do. Structural facts are true
 * but thin - "Handlers now depends on Record" says the topology moved without
 * saying why. Narration is the bidirectional half: the agent writes intent
 * into the map rather than leaving the map to infer meaning it cannot know.
 */
export interface DeltaSessionNote {
  ts: number
  text: string
}

export interface DeltaWorkSession {
  id: string
  workspaceId: string
  messageId?: string
  agent?: string
  goal: string
  summary?: string
  notes: DeltaSessionNote[]
  focusSystemIds: string[]
  focusFileIds: string[]
  startedAt: number
  endedAt: number
}

export interface DeltaSummary {
  since: number
  until: number
  files: DeltaFileChange[]
  edges: DeltaEdgeChange[]
  systems: DeltaSystemChange[]
  claims: DeltaClaim[]
  sessions: DeltaWorkSession[]
  counts: DeltaCounts
  empty: boolean
}


// ─── Agent action log ────────────────────────────────────────────────────────
// Everything an agent DID, including reads. Distinct from the structural
// journal, which only records changes to the architecture.

export type AgentActionKind = 'read' | 'trace' | 'write' | 'plan' | 'debug' | 'narrate'

export interface AgentAction {
  id: number
  workspaceId: string
  ts: number
  sessionId?: string
  agent?: string
  tool: string
  kind: AgentActionKind
  summary: string
  /** Canvas node IDs this action touched, so the map can show it happening. */
  targets: string[]
  detail?: string
  durationMs: number
  status: 'ok' | 'error'
  error?: string
}

/** Incremental patch sent by Go archd when a single entity changes. */
export interface DbGraphPatch {
  type:
    | 'system:upserted' | 'system:deleted'
    | 'file:updated'    | 'file:assigned' | 'file:deleted'
    | 'relationship:changed'
    | 'infra:upserted'  | 'infra:deleted'
    | 'infra:connected' | 'infra:disconnected'
    | 'infra:refreshed' | 'infra:edge_status'
    | 'infra:contents'  | 'infra:requirements' | 'infra:record'
    | 'floor:layouts'
  payload:
    | DbSystem | DbFile | FileUpdatePatch | FileDeletePatch
    | RelationshipChange
    | DbInfraNode | DbDependency | { id: string }
    | { fileId: string; systemId: string }
    | { revision: number; layouts: FloorLayout[] }
    | { nodes: DbInfraNode[] | null; edges: DbDependency[] | null }
    | { id: string; status: DbDependency['status'] }
    | Record<string, unknown>
}

// ─── Trustworthy realization ────────────────────────────────────────────────
// Appended as declaration merging so concurrent work can keep the original
// DeltaClaim definition stable while the review API moves beyond binary drift.

export type RealizationState = 'MATCHED' | 'FLEXED' | 'DRIFTED' | 'MISSING' | 'UNKNOWN'

export interface DeltaClaim {
  /** True only when the indexer produced the structural facts behind a claim. */
  corroborated?: boolean
  realizationState?: RealizationState
  realizationEvidence?: DeltaEvidence[]
}

// ─── Parallel agents (Track A) ───────────────────────────────────────────────
// Worktree, branch, and cross-branch types belong below this line. Keeping them
// in one appended block means the parallel-agents worktree and the workbench-
// spine worktree can both touch this file without colliding in its middle.

export interface DeltaWorkSession {
  rootId?: string
  branch?: string
}

export interface DeltaSummary {
  rootId?: string
  branch?: string
}

export interface AgentAction {
  rootId?: string
  branch?: string
  /** Made by a setup mapping run: shown on the mapping screen, never on the Floor. */
  mapping?: boolean
  /** The conversation an agent Ambio runs made the call in. */
  threadId?: string
}

export interface CollisionBranch {
  rootId: string
  branch: string
  files: string[]
  claims: DeltaClaim[]
}

export interface BranchCollision {
  systemId: string
  systemName: string
  branches: CollisionBranch[]
}

/** Where a checkout's HEAD is: on a commit, detached, a new repository with no
 *  commits yet, or no Git at all (a plain folder). */
export type CheckoutHeadState = 'commit' | 'detached' | 'unborn' | 'none'

/** One configured Git remote (GET /api/checkouts). */
export interface CheckoutRemote {
  name: string
  url: string
}

/** One working copy of the project (GET /api/checkouts). */
export interface CheckoutStatus {
  rootId: string
  path: string
  branch: string
  headCommit: string
  headState: CheckoutHeadState
  isPrimary: boolean
  /** The checkout the Floor shows. */
  isFocused: boolean
  /** A worktree Ambio made for an agent run: it can be applied or discarded. */
  isAmbioRun?: boolean
  changedFiles: number
  upstream?: string
  ahead: number
  behind: number
  /** When the repository last heard from a remote (ms); the Floor's checkout only. */
  fetchedAt?: number
  remoteUnverified?: boolean
  /** Where a branch with no upstream would be published; the Floor's checkout only. */
  publishRemote?: string
  /** Configured remotes for the Floor's checkout. */
  remotes?: CheckoutRemote[]
  remoteRevision?: string
  agents: Array<{ sessionId: string; agent?: string; goal: string; startedAt: number }>
  touchedSystems: number
  collidingSystems: number
  error?: string
  /** What this checkout changes against its merge base with the Floor's
   *  checkout; empty for the Floor's own. */
  overlay: CheckoutOverlayFile[]
  overlayTruncated?: number
}

export interface CheckoutOverlayFile {
  path: string
  change: 'added' | 'modified' | 'deleted'
  /** The Floor file this changes or deletes. */
  fileId?: string
  /** Where it lives on the Floor; for a new file, the system owning its folder. */
  systemId?: string
}

/** A branch's architecture against its base (GET /api/checkouts/review). */
export interface BranchReview {
  workspaceId: string
  rootId: string
  branch: string
  headCommit: string
  /** What it is compared with, and where the two diverged. */
  base: string
  baseCommit: string
  files: number
  truncated?: number
  claims: DeltaClaim[]
  /** Why the review is empty, when it is. */
  message?: string
}

/** A repository inside the project's folder: one of several under a parent
 *  folder, or a submodule. */
export interface RepositoryStatus {
  /** Relative to the Floor's folder. */
  folder: string
  frameId?: string
  path?: string
  branch: string
  headCommit: string
  headState: CheckoutHeadState
  changedFiles: number
  upstream?: string
  ahead: number
  behind: number
  fetchedAt?: number
  remoteUnverified?: boolean
  publishRemote?: string
  remotes?: CheckoutRemote[]
  remoteRevision?: string
  submodule?: boolean
  worktrees?: CheckoutStatus[]
  error?: string
}

export interface CheckoutsSnapshot {
  workspaceId: string
  /** "repos": a folder that is not a checkout but holds several repositories. */
  vcs: 'git' | 'none' | 'repos'
  checkouts: CheckoutStatus[]
  /** Systems more than one checkout is changing. */
  collisions: BranchCollision[]
  repositories?: RepositoryStatus[]
  recovery?: {
    action: string
    branch: string
    before: string
    current: string
    originals?: string
    problem?: string
    gitDir: string
    locks: string[]
    revision: string
  }
  repositoryIssues?: Array<{
    folder: string
    replaced: boolean
    choices: Array<{ folder: string; branch: string; revision: string }>
    /** Approves going on without a repository that is no longer there. */
    release?: string
  }>
}
