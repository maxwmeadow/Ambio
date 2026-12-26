// Sheets - curated diagrams over the live model (docs/history/UML_UX_PLAN.md U1) plus the
// canvas→agent message channel (U-C). The Floor (live master canvas) is
// activeSheetId === null.
import { handlePermissionPatch } from './agentPermissionStore.ts'
import { create } from 'zustand'
import { plannedFilename } from '../canvas/plannedFileIdentity.ts'
import type { SheetMember, SheetMemberLayout } from '../canvas/sheetFromSelection'
import { conversationKey, useConversationPreferences } from './conversationPreferences.ts'
import { workOrderNotice } from './workOrderNotice.ts'
import { conversationTitle, type ConversationRecord } from '../components/inboxModel.ts'
import type { CodeCheckResult, DeltaWorkSession, FloorLayout } from '../../shared/types'
import { raiseFailure, raiseInvitation, resolveInterruption } from './interruptionStore.ts'
import { archdApi } from '../archdEndpoint.ts'

let openSheetRequest = 0
let fetchSheetsRequest = 0
let sheetLayoutWriteSequence = 0
const pendingSheetLayoutWrites = new Map<string, number>()
// Optimistic state can advance immediately, but persistence for one sheet must
// reach the daemon in gesture order. Otherwise a slow older request can commit
// after a newer drag and broadcast stale geometry at a higher revision.
const sheetLayoutSaveQueues = new Map<string, Promise<void>>()

// archd refuses with {"error": "..."}. Surface that sentence - it is written for
// a person to read - and fall back to the status only when there isn't one.
async function refusalReason(res: Response, fallback: string): Promise<string> {
  const raw = (await res.text()).trim()
  try {
    const parsed = JSON.parse(raw) as { error?: string }
    if (parsed?.error) return parsed.error
  } catch {
    // Not JSON - a proxy or crash page. The raw text is still the best clue.
  }
  return raw || `${fallback} (${res.status})`
}

export interface Sheet {
  id: string
  workspaceId: string
  name: string
  purpose: string | null
  kind: 'structure' | 'class' | 'sequence' | 'intent'
  folder: string
  createdBy: 'user' | 'agent'
  revision: number
  viewport?: { x: number; y: number; zoom: number }
  createdAt: number
  updatedAt: number
  resolvedAt?: number
}

export interface SheetElement {
  id: string
  sheetId: string
  systemId: string | null
  fileId: string | null
  infraId: string | null
  symbolRef: string | null
  label: string
  positionX: number
  positionY: number
  width?: number | null
  height?: number | null
  scale?: number
  parentSystemId: string | null
  tombstoneAck: number
  designMetadata?: PlannedNodeMetadata | string
  ghost: number
  addedBy: string
  /** Set on a proposed move (the member under a new parent): pending until decided. */
  approvalStatus?: '' | 'pending' | 'approved' | 'rejected'
  /** A proposed new name for this system, with its own decision. */
  proposedName?: string
  renameStatus?: '' | 'pending' | 'approved' | 'rejected'
}

export interface SheetAnnotation {
  layout?: FloorLayout
  id: string
  workspaceId: string
  sheetId: string | null
  targetType: string | null
  targetId: string | null
  body: string
  kind: 'note' | 'flag' | 'decision' | 'reply'
  author: 'user' | 'agent'
  positionX: number | null
  positionY: number | null
  createdAt: number
  width: number
  height: number
  revision: number
  updatedAt: number
  updatedBy: 'user' | 'agent'
}

export interface CanvasMessage {
  id: string
  workspaceId: string
  /** The turn a setup mapping run was sent as: not a conversation. */
  mapping?: boolean
  deliveryMode?: 'open' | 'addressed'
  /** The conversation this turn belongs to; absent on older messages, which stand alone. */
  threadId?: string
  /** Sent with /plan: the agent plans without changing files. */
  plan?: boolean
  sheetId: string | null
  sentSheetName?: string
  sentSheetRevision?: number
  note: string
  selection: string
  changeSummary: string
  sheetContext: string
  buildSpec: string
  status: 'queued' | 'delivered' | 'answered' | 'cancelled'
  leaseExpiresAt?: number
  agent?: string
  reply?: WorkOrderReply
  priorReplies?: WorkOrderReply[]
  review?: { id: string; decision: 'accepted' | 'reopened'; note: string; createdAt: number }
  reviews?: { id: string; decision: 'accepted' | 'reopened'; note: string; createdAt: number }[]
  changes?: { kind: string; subjectLabel: string; objectLabel?: string; count: number; at: number }[]
  sessions?: DeltaWorkSession[]
  /** A make-the-code-match order's disagreements, re-checked by Ambio. */
  codeChecks?: CodeCheckResult[]
  deliveredTo: string | null
  answerAnnotationId: string | null
  createdAt: number
}

export interface WorkOrderReply {
  body: string
  agent: string
  createdAt: number
  result?: {
    commit?: string
    changedFiles?: string[]
    checks?: { command: string; outcome: string }[]
    remaining?: string[]
  }
}

export type PlannedNodeKind = 'system' | 'class' | 'file' | 'service' | 'data_store' | 'infra'
export type UmlVisibility = 'public' | 'private' | 'protected' | 'package'

export interface UmlParameter {
  name: string
  dataType: string
}

export interface UmlAttribute {
  visibility: UmlVisibility
  name: string
  dataType: string
}

export interface UmlMethod {
  visibility: UmlVisibility
  name: string
  parameters: UmlParameter[]
  returnType: string
}

/**
 * Structured authoring details carried by a node when a Sheet is sent to an
 * agent. Rows are metadata, not independent graph entities.
 */
export interface PlannedNodeMetadata {
  version: 1
  stereotype?: string
  classKind?: 'class' | 'interface' | 'abstract'
  role?: string
  description?: string
  path?: string
  language?: string
  attributes?: UmlAttribute[]
  methods?: UmlMethod[]
  exports?: string[]
  technology?: string
  entities?: string[]
  protocol?: string
  address?: string
  endpoints?: UmlMethod[]
  category?: string
  provider?: string
  service?: string
  subtype?: string
  configuration?: string[]
  config?: Record<string, string>
  environmentVariables?: Record<string, string>
  tables?: Array<{ name: string; schema?: string }>
  symbols?: Array<{ name: string; kind: string }>
  capabilities?: string[]
}

export interface PlannedMember {
  signature: string
  intent?: string
  realized: boolean
}

export interface PlannedNode {
  id: string
  sheetId: string
  workspaceId: string
  kind: PlannedNodeKind
  name: string
  declaredPath: string
  members: PlannedMember[] | string   // server sends json; normalize on read
  metadata: PlannedNodeMetadata | string
  status: 'planned' | 'partial' | 'realized' | 'flattened'
  approvalStatus: 'pending' | 'approved' | 'rejected'
  realizedFileId: string | null
  notes: string
  shape: '' | 'box' | 'folder' | 'cylinder' | 'hexagon'
  color: string
  positionX: number
  positionY: number
  width?: number | null
  height?: number | null
  scale?: number
  parentSystemId: string | null
  createdBy: string
}

export interface PlannedEdge {
  id: string
  sheetId: string
  kind: 'CALLS' | 'DEPENDS_ON' | 'CONTAINS'
  srcPlanned: string | null
  srcLive: string | null
  dstPlanned: string | null
  dstLive: string | null
  note: string
  /** An agent's relationship waits for the human like its planned nodes do. */
  approvalStatus?: 'pending' | 'approved' | 'rejected'
  createdBy?: string
}

/** Proposal-local geometry. */
export interface SheetLayout extends FloorLayout {
  sheetId: string
  presentationOnly?: boolean
}

/** A complete canonical row; identity/timestamps are supplied by the API. */
// Sheets never close gaps, so their rows do not say who placed them.
export type SheetLayoutMutation = Omit<SheetLayout, 'sheetId' | 'workspaceId' | 'updatedAt' | 'presentationOnly' | 'placedBy'>

export function plannedMembers(n: PlannedNode): PlannedMember[] {
  if (Array.isArray(n.members)) return n.members
  try { return JSON.parse(n.members || '[]') } catch { return [] }
}

export function defaultPlannedMetadata(kind: PlannedNodeKind): PlannedNodeMetadata {
  const common: PlannedNodeMetadata = { version: 1 }
  switch (kind) {
    case 'class': return { ...common, attributes: [], methods: [] }
    case 'file': return { ...common, exports: [] }
    case 'service': return { ...common, protocol: 'HTTP', endpoints: [] }
    case 'data_store': return { ...common, entities: [] }
    case 'infra': return { ...common, category: 'api', provider: 'generic', configuration: [] }
    case 'system': return common
  }
}

export function plannedMetadata(n: PlannedNode): PlannedNodeMetadata {
  let parsed: PlannedNodeMetadata | null = null
  if (typeof n.metadata === 'object' && n.metadata !== null) parsed = n.metadata
  if (typeof n.metadata === 'string' && n.metadata) {
    try { parsed = JSON.parse(n.metadata) as PlannedNodeMetadata } catch { /* use defaults */ }
  }
  const metadata = { ...defaultPlannedMetadata(n.kind), ...(parsed ?? {}), version: 1 as const }
  if ((n.kind === 'class' || n.kind === 'file') && metadata.path === undefined) {
    metadata.path = n.declaredPath
  }
  // Preserve pre-metadata authored members as editable class/file methods.
  if (n.kind === 'class' && (!metadata.methods || metadata.methods.length === 0)) {
    const legacy = plannedMembers(n)
    if (legacy.length > 0) {
      metadata.methods = legacy.map(member => ({
        visibility: 'public', name: member.signature, parameters: [], returnType: '',
      }))
    }
  }
  return metadata
}

/** Context membership and canvas position are not architectural changes. */
export function sheetElementHasChange(element: SheetElement, floorParent: string | null, sheetParent: string | null): boolean {
  const moved = element.approvalStatus !== 'rejected' && sheetParent !== floorParent
  const renamed = Boolean(element.proposedName && (element.renameStatus === 'pending' || element.renameStatus === 'approved'))
  const metadata = sheetElementMetadata(element)
  const designed = metadata && Object.keys(metadata).some(key => key !== 'version')
  return Boolean(moved || renamed || designed)
}

export function sheetElementMetadata(element: SheetElement): PlannedNodeMetadata | undefined {
  const raw = element.designMetadata
  if (typeof raw === 'object' && raw !== null) return { ...raw, version: 1 }
  if (typeof raw === 'string' && raw) {
    try { return { ...(JSON.parse(raw) as PlannedNodeMetadata), version: 1 } } catch { /* invalid legacy metadata */ }
  }
  return undefined
}

export interface SheetLayerData {
  sheet: Sheet
  elements: SheetElement[]
  annotations: SheetAnnotation[]
  planned: PlannedNode[]
  plannedEdges: PlannedEdge[]
  layouts: SheetLayout[]
  /** Live nodes this sheet proposes taking out of the code. */
  removals?: SheetRemoval[]
}

/**
 * A sheet's proposal that a live node leave the code. It hides the node in
 * this sheet's picture only, stays listed until restored, and is done once
 * the code is gone (archd `db/sheet_removals.go`).
 */
export interface SheetRemoval {
  sheetId: string
  nodeId: string
  nodeType: 'file' | 'system' | 'infra'
  label: string
  createdBy: 'user' | 'agent'
  createdAt: number
  done: boolean
}

function withValidScale<T extends { scale?: number }>(item: T): T {
  return Number.isFinite(item.scale) && Number(item.scale) > 0
    ? item
    : { ...item, scale: 1 }
}

export async function fetchSheetLayer(workspaceId: string, sheetId: string): Promise<SheetLayerData | null> {
  const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}?workspace=${encodeURIComponent(workspaceId)}`)
  if (!res.ok) return null
  const data = await res.json() as SheetLayerData
  return {
    sheet: data.sheet,
    elements: (data.elements ?? []).map(withValidScale),
    annotations: data.annotations ?? [],
    planned: (data.planned ?? []).map(withValidScale),
    plannedEdges: data.plannedEdges ?? [],
    layouts: data.layouts ?? [],
    removals: data.removals ?? [],
  }
}

/** Propose that a live node leave the code, on this sheet only. */
export async function proposeSheetRemoval(workspaceId: string, sheetId: string, nodeId: string): Promise<void> {
  const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/removals`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspaceId, nodeId }),
  })
  if (!res.ok) throw new Error(await res.text())
  const removal = await res.json() as SheetRemoval
  useSheetStore.setState(st => {
    const layer = st.layersById[sheetId]
    if (!layer) return st
    const removals = [...(layer.removals ?? []).filter(item => item.nodeId !== nodeId), removal]
    return commitSheetLayer(st, sheetId, { ...layer, removals })
  })
}

/** Take a proposed removal back off the sheet. */
export async function restoreSheetRemoval(workspaceId: string, sheetId: string, nodeId: string): Promise<void> {
  const res = await fetch(
    `${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/removals/${encodeURIComponent(nodeId)}?workspace=${encodeURIComponent(workspaceId)}`,
    { method: 'DELETE' },
  )
  if (!res.ok) throw new Error(await res.text())
  useSheetStore.setState(st => {
    const layer = st.layersById[sheetId]
    if (!layer) return st
    return commitSheetLayer(st, sheetId, { ...layer, removals: (layer.removals ?? []).filter(item => item.nodeId !== nodeId) })
  })
}

interface SheetState {
  workspaceId: string | null
  sheets: Sheet[]
  activeSheetId: string | null           // null = The Floor (base layer only)
  visibleSheetIds: string[]              // bottom-to-top; primary always resolves last
  layersById: Record<string, SheetLayerData>
  elements: SheetElement[]               // active sheet's members
  annotations: SheetAnnotation[]         // active sheet's notes
  planned: PlannedNode[]                 // active sheet's planned elements
  plannedEdges: PlannedEdge[]
  layouts: SheetLayout[]                 // active sheet's canonical geometry opinions
  messages: CanvasMessage[]              // recent canvas→agent messages (chips)
  inboxError: string | null
  /** Every conversation of the project, whatever messages are read. */
  inboxConversations: ConversationRecord[]
  inboxAvailableCount: number
  selectedCanvasIds: string[]

  fetchSheets: (workspaceId: string) => Promise<void>
  openSheet: (workspaceId: string, sheetId: string | null, options?: { exclusive?: boolean }) => Promise<void>
  loadSheetContents: (workspaceId: string, sheetId: string) => Promise<void>
  toggleSheetVisibility: (workspaceId: string, sheetId: string) => Promise<void>
  /** Members are file ids or typed members (sheetFromSelection.ts). */
  createSheet: (workspaceId: string, name: string, purpose: string, members: Array<string | SheetMember>, layouts?: SheetMemberLayout[]) => Promise<Sheet>
  deleteSheet: (workspaceId: string, sheetId: string) => Promise<void>
  previewElementPosition: (elementId: string, x: number, y: number) => void
  updateElementLayout: (workspaceId: string, elementId: string, x: number, y: number, parentSystemId: string | null, width?: number, height?: number, scale?: number) => void
  updateElementMetadata: (workspaceId: string, elementId: string, metadata: PlannedNodeMetadata) => Promise<void>
  removeElement: (workspaceId: string, sheetId: string, elementId: string) => Promise<void>
  sendToAgent: (workspaceId: string, note: string, selection: string[], sheetId: string | null, id?: string, codeFitFileIds?: string[], turn?: { threadId?: string; plan?: boolean; open?: boolean; targetHost?: string }) => Promise<void>
  lastCreatedPlannedId: string | null   // node enters inline name-edit on mount
  createPlanned: (workspaceId: string, sheetId: string, n: Partial<PlannedNode>) => Promise<PlannedNode | null>
  updatePlanned: (workspaceId: string, n: PlannedNode) => Promise<void>
  setPlannedApproval: (workspaceId: string, id: string, decision: 'approved' | 'rejected', reason?: string) => Promise<void>
  reviewSheetProposals: (workspaceId: string, sheetId: string, revision: number, choices: Array<{ kind: string; id: string }>, decision: 'approved' | 'rejected', reason?: string) => Promise<void>
  /** Confirm or reject an agent's proposed move; rejecting puts it back where the Floor has it. */
  decideSheetMove: (workspaceId: string, sheetId: string, elementId: string, decision: 'approved' | 'rejected') => Promise<void>
  /** Confirm or reject a proposed rename; the map keeps the old name until the work is done. */
  decideSheetRename: (workspaceId: string, sheetId: string, elementId: string, decision: 'approved' | 'rejected') => Promise<void>
  /** Confirm or reject an agent's proposed relationship. */
  decideSheetRelationship: (workspaceId: string, sheetId: string, edgeId: string, decision: 'approved' | 'rejected') => Promise<void>
  previewPlannedPosition: (id: string, x: number, y: number) => void
  updatePlannedLayout: (workspaceId: string, id: string, x: number, y: number, parentSystemId: string | null, width?: number, height?: number, scale?: number) => void
  previewLayoutsBatch: (workspaceId: string, sheetId: string, layouts: SheetLayoutMutation[]) => void
  updateLayoutsBatch: (
    workspaceId: string,
    sheetId: string,
    layouts: SheetLayoutMutation[],
    rollbackLayouts?: SheetLayout[],
  ) => Promise<void>
  deletePlanned: (workspaceId: string, id: string) => Promise<void>
  createPlannedEdge: (workspaceId: string, sheetId: string, e: Partial<PlannedEdge>) => Promise<void>
  floorNotes: SheetAnnotation[]
  deletedNoteIds: Record<string, true>
  loadFloorNotes: (workspaceId: string) => Promise<void>
  loadSurfaceNotes: (workspaceId: string, sheetId: string | null) => Promise<void>
  createFloatingNote: (workspaceId: string, sheetId: string | null, body: string, x: number, y: number, size?: Pick<SheetAnnotation, 'width' | 'height'>) => Promise<SheetAnnotation>
  saveAnnotation: (workspaceId: string, id: string, revision: number, patch: Partial<Pick<SheetAnnotation, 'body' | 'positionX' | 'positionY' | 'width' | 'height'>>) => Promise<SheetAnnotation>
  deleteAnnotation: (workspaceId: string, id: string, revision: number) => Promise<void>
}

function activeLayerProjection(activeSheetId: string | null, layersById: Record<string, SheetLayerData>) {
  const active = activeSheetId ? layersById[activeSheetId] : null
  return {
    elements: active?.elements ?? [],
    annotations: active?.annotations ?? [],
    planned: active?.planned ?? [],
    plannedEdges: active?.plannedEdges ?? [],
    layouts: active?.layouts ?? [],
  }
}

function commitSheetLayer(state: SheetState, sheetId: string, layer: SheetLayerData): Partial<SheetState> {
  const layersById = { ...state.layersById, [sheetId]: layer }
  return {
    layersById,
    ...(state.activeSheetId === sheetId ? activeLayerProjection(state.activeSheetId, layersById) : {}),
  }
}

function pruneResolvedLayers(state: SheetState, sheets: Sheet[]): Partial<SheetState> {
  const resolved = new Set(sheets.filter(sheet => sheet.resolvedAt).map(sheet => sheet.id))
  const visibleSheetIds = state.visibleSheetIds.filter(id => !resolved.has(id))
  const activeSheetId = state.activeSheetId && resolved.has(state.activeSheetId) ? null : state.activeSheetId
  const entries = Object.entries(state.layersById).filter(([id]) => !resolved.has(id))
  // Polls must not invalidate the canvas's geometry when no layer was pruned.
  if (visibleSheetIds.length === state.visibleSheetIds.length && activeSheetId === state.activeSheetId && entries.length === Object.keys(state.layersById).length) return {}
  const layersById = Object.fromEntries(entries)
  return { visibleSheetIds, activeSheetId, layersById, ...activeLayerProjection(activeSheetId, layersById) }
}

function mergeSheetStates(incoming: Sheet[], previous: Sheet[]): Sheet[] {
  const known = new Map(previous.map(sheet => [sheet.id, sheet]))
  return incoming.map(sheet => {
    const old = known.get(sheet.id)
    return old && (old.revision > sheet.revision || (old.revision === sheet.revision && old.resolvedAt)) ? old : sheet
  })
}

function mergeNoteLayout<T extends FloorLayout>(rows: T[], note: T): T[] {
  const previous = rows.find(row => row.nodeId === note.nodeId && row.nodeType === 'note')
  if (previous && previous.updatedAt > note.updatedAt) return rows
  return [...rows.filter(row => row.nodeId !== note.nodeId || row.nodeType !== 'note'), note]
}

function previewSheetLayouts(layer: SheetLayerData, workspaceId: string, sheetId: string, layouts: SheetLayoutMutation[]): SheetLayout[] {
  const byId = new Map(layer.layouts.map(layout => [layout.nodeId, layout]))
  const updatedAt = Date.now()
  for (const layout of layouts) {
    const previous = byId.get(layout.nodeId)
    const presentationOnly = previous?.presentationOnly && previous.parentNodeId === layout.parentNodeId
    byId.set(layout.nodeId, { ...layout, sheetId, workspaceId, updatedAt, placedBy: 'hand', ...(presentationOnly && { presentationOnly }) })
  }
  return [...byId.values()]
}
async function acceptFloorNoteLayout(note: SheetAnnotation) {
  if (note.sheetId || !note.layout || useSheetStore.getState().workspaceId !== note.workspaceId) return
  const { useGraphStore } = await import('./graphStore.ts')
  useGraphStore.setState(state => state.currentProject?.id === note.workspaceId ? { floorLayouts: mergeNoteLayout(state.floorLayouts, note.layout!) } : {})
}

function annotationState(state: SheetState, note: SheetAnnotation): Partial<SheetState> {
  if (note.workspaceId !== state.workspaceId || state.deletedNoteIds?.[note.id]) return {}
  const merge = (notes: SheetAnnotation[]) => {
    const current = notes.find(item => item.id === note.id)
    if (current && (current.revision ?? 1) > (note.revision ?? 1)) return notes
    return current ? notes.map(item => item.id === note.id ? note : item) : [...notes, note]
  }
  if (!note.sheetId) return { floorNotes: merge(state.floorNotes ?? []) }
  const layer = state.layersById[note.sheetId]
  return layer ? commitSheetLayer(state, note.sheetId, { ...layer, annotations: merge(layer.annotations), layouts: note.layout ? mergeNoteLayout(layer.layouts, { ...note.layout, sheetId: note.sheetId }) : layer.layouts }) : {}
}

async function noteResponse(response: Response): Promise<SheetAnnotation> {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    if (data.current) useSheetStore.setState(state => annotationState(state, data.current))
    throw new Error(data.error || `Could not save this note (${response.status}).`)
  }
  return data as SheetAnnotation
}

export const useSheetStore = create<SheetState>((set, get) => ({
  workspaceId: null,
  sheets: [],
  activeSheetId: null,
  visibleSheetIds: [],
  layersById: {},
  elements: [],
  annotations: [],
  floorNotes: [],
  deletedNoteIds: {},
  planned: [],
  plannedEdges: [],
  layouts: [],
  messages: [],
  inboxError: null,
  inboxConversations: [],
  inboxAvailableCount: 0,
  selectedCanvasIds: [],

  fetchSheets: async (workspaceId) => {
    if (get().workspaceId !== workspaceId) set({ workspaceId, floorNotes: [], deletedNoteIds: {}, messages: [], inboxError: null, inboxConversations: [], inboxAvailableCount: 0, selectedCanvasIds: [], sheets: [], activeSheetId: null, visibleSheetIds: [], layersById: {}, elements: [], annotations: [], planned: [], plannedEdges: [], layouts: [] })
    void refreshInbox(workspaceId)
    const request = ++fetchSheetsRequest
    try {
      const res = await fetch(`${archdApi()}/api/sheets?workspace=${encodeURIComponent(workspaceId)}`, {
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok || request !== fetchSheetsRequest) return
      const sheets = (await res.json()) ?? []
      if (request !== fetchSheetsRequest) return
      set(s => s.workspaceId === workspaceId
        ? { sheets: mergeSheetStates(sheets,s.sheets), ...pruneResolvedLayers(s, mergeSheetStates(sheets,s.sheets)) }
        : {
            workspaceId, floorNotes: [], deletedNoteIds: {}, sheets, activeSheetId: null, visibleSheetIds: [], layersById: {},
            elements: [], annotations: [], planned: [], plannedEdges: [], layouts: [],
          })
    } catch (err) {
      console.error('[sheets] fetch failed:', err)
    }
  },

  loadSheetContents: async (workspaceId, sheetId) => {
    if (get().workspaceId !== workspaceId || get().layersById[sheetId]) return
    const layer = await fetchSheetLayer(workspaceId, sheetId)
    if (!layer || layer.sheet.resolvedAt) throw new Error('This sheet is no longer available.')
    set(state => state.workspaceId !== workspaceId || state.layersById[sheetId]
      || !state.sheets.some(sheet => sheet.id === sheetId && !sheet.resolvedAt)
      ? state : commitSheetLayer(state, sheetId, layer))
  },

  openSheet: async (workspaceId, sheetId, options) => {
    const request = ++openSheetRequest
    if (sheetId === null) {
      set({ workspaceId, activeSheetId: null, visibleSheetIds: [], elements: [], annotations: [], planned: [], plannedEdges: [], layouts: [] })
      return
    }
    try {
      const current = get()
      const data = (current.workspaceId === workspaceId ? current.layersById[sheetId] : null)
        ?? await fetchSheetLayer(workspaceId, sheetId)
      if (!data || data.sheet.resolvedAt || request !== openSheetRequest) return
      if (get().sheets.find(sheet => sheet.id === sheetId)?.resolvedAt) return
      set(s => {
        const sameWorkspace = s.workspaceId === workspaceId
        const visibleSheetIds = sameWorkspace ? s.visibleSheetIds : []
        const layersById = sameWorkspace ? s.layersById : {}
        const nextLayers = { ...layersById, [sheetId]: data }
        return {
          workspaceId, activeSheetId: sheetId,
          visibleSheetIds: options?.exclusive ? [sheetId] : [...visibleSheetIds.filter(id => id !== sheetId), sheetId],
          layersById: nextLayers,
          ...activeLayerProjection(sheetId, nextLayers),
        }
      })
    } catch (err) {
      console.error('[sheets] open failed:', err)
    }
  },

  toggleSheetVisibility: async (workspaceId, sheetId) => {
    const state = get()
    const sameWorkspace = state.workspaceId === workspaceId
    if (sameWorkspace && state.visibleSheetIds.includes(sheetId)) {
      const visibleSheetIds = state.visibleSheetIds.filter(id => id !== sheetId)
      const activeSheetId = state.activeSheetId === sheetId
        ? (visibleSheetIds.at(-1) ?? null)
        : state.activeSheetId
      set({
        visibleSheetIds,
        activeSheetId,
        ...activeLayerProjection(activeSheetId, state.layersById),
      })
      return
    }
    try {
      const data = (sameWorkspace ? state.layersById[sheetId] : null) ?? await fetchSheetLayer(workspaceId, sheetId)
      if (!data) return
      if (get().workspaceId !== workspaceId) return
      set(s => {
        const currentWorkspace = s.workspaceId === workspaceId
        const visibleSheetIds = currentWorkspace ? s.visibleSheetIds : []
        const layersById = currentWorkspace ? s.layersById : {}
        return {
          workspaceId,
          visibleSheetIds: [...visibleSheetIds.filter(id => id !== sheetId), sheetId],
          layersById: { ...layersById, [sheetId]: data },
          ...(!currentWorkspace ? {
            activeSheetId: null, elements: [], annotations: [], planned: [], plannedEdges: [], layouts: [],
          } : {}),
        }
      })
    } catch (err) {
      console.error('[sheets] visibility toggle failed:', err)
    }
  },

  lastCreatedPlannedId: null,

  createPlanned: async (workspaceId, sheetId, n) => {
    const kind = n.kind ?? 'class'
    const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/planned`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId, createdBy: 'user', ...n, kind,
        members: n.members ?? [],
        metadata: n.metadata ?? defaultPlannedMetadata(kind),
      }),
    })
    if (!res.ok) throw new Error(await res.text())
    const created = withValidScale(await res.json() as PlannedNode)
    set(s => {
      const layer = s.layersById[sheetId]
      if (!layer) return s
      const planned = [...layer.planned.filter(p => p.id !== created.id), created]
      return {
        ...commitSheetLayer(s, sheetId, { ...layer, planned }),
        lastCreatedPlannedId: created.id,
      }
    })
    return created
  },

  updatePlanned: async (workspaceId, n) => {
    if (n.kind === 'file') n = { ...n, name: plannedFilename(n) }
    const previous = get().layersById[n.sheetId]?.planned.find(planned => planned.id === n.id)
    // optimistic - the node is the editor, edits must feel instant
    set(s => {
      const layer = s.layersById[n.sheetId]
      if (!layer) return s
      const planned = layer.planned.map(p => p.id === n.id ? n : p)
      return commitSheetLayer(s, n.sheetId, { ...layer, planned })
    })
    try {
      const res = await fetch(`${archdApi()}/api/planned/${encodeURIComponent(n.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...n, workspaceId,
          members: plannedMembers(n),
          metadata: plannedMetadata(n),
        }),
      })
      if (!res.ok) throw new Error(await res.text())
    } catch (error) {
      let reverted = false
      if (previous) set(s => {
        const layer = s.layersById[n.sheetId]
        if (!layer) return s
        const current = layer.planned.find(planned => planned.id === n.id)
        if (current !== n) return s
        const planned = layer.planned.map(item => item.id === n.id ? previous : item)
        reverted = true
        return commitSheetLayer(s, n.sheetId, { ...layer, planned })
      })
      console.error('[sheets] planned node update failed:', error)
      // Watching your own typing silently undo itself reads as the app
      // corrupting your work. Say who reverted it and why.
      if (reverted) {
        raiseFailure(
          `planned-update:${n.id}`,
          `Could not save changes to "${previous?.name ?? 'this element'}"`,
          `${error instanceof Error ? error.message : String(error)} - your edit was rolled back.`,
        )
      }
    }
  },

  reviewSheetProposals: async (workspaceId, sheetId, revision, choices, decision, reason) => {
    const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/review`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, revision, choices, decision, reason }),
    })
    if (!res.ok) {
      const error = await res.text()
      const layer = await fetchSheetLayer(workspaceId, sheetId)
      if (layer) set(state => state.workspaceId === workspaceId ? commitSheetLayer(state, sheetId, layer) : state)
      throw new Error(error)
    }
    const result = await res.json() as Pick<SheetLayerData, 'sheet' | 'planned' | 'plannedEdges'>
    set(state => {
      const layer = state.layersById[sheetId]
      if (!layer || state.workspaceId !== workspaceId) return state
      return commitSheetLayer(state, sheetId, { ...layer, sheet: result.sheet, planned: (result.planned ?? []).map(withValidScale), plannedEdges: result.plannedEdges ?? [] })
    })
  },

  setPlannedApproval: async (workspaceId, id, decision, reason) => {
    const planned = Object.values(get().layersById)
      .flatMap(layer => layer.planned)
      .find(node => node.id === id)
    if (!planned) throw new Error('Planned node is not loaded')
    const res = await fetch(`${archdApi()}/api/planned/${encodeURIComponent(id)}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The reason reaches later agent sessions, so the proposal is not made again.
      body: JSON.stringify({ workspaceId, decision, ...(reason?.trim() ? { reason: reason.trim() } : {}) }),
    })
    if (!res.ok) throw new Error(await res.text())
    const updated = withValidScale(await res.json() as PlannedNode)
    set(s => {
      const layer = s.layersById[updated.sheetId]
      if (!layer) return s
      const nodes = layer.planned.map(node => node.id === updated.id ? updated : node)
      return commitSheetLayer(s, updated.sheetId, { ...layer, planned: nodes })
    })
  },

  decideSheetMove: async (workspaceId, sheetId, elementId, decision) => {
    const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/elements/${encodeURIComponent(elementId)}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, decision }),
    })
    if (!res.ok) throw new Error(await res.text())
    const elements = (await res.json() as SheetElement[]).map(withValidScale)
    set(s => {
      const layer = s.layersById[sheetId]
      return layer ? commitSheetLayer(s, sheetId, { ...layer, elements }) : s
    })
  },

  decideSheetRename: async (workspaceId, sheetId, elementId, decision) => {
    const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/elements/${encodeURIComponent(elementId)}/rename-approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, decision }),
    })
    if (!res.ok) throw new Error(await res.text())
    const elements = (await res.json() as SheetElement[]).map(withValidScale)
    set(s => {
      const layer = s.layersById[sheetId]
      return layer ? commitSheetLayer(s, sheetId, { ...layer, elements }) : s
    })
  },

  decideSheetRelationship: async (workspaceId, sheetId, edgeId, decision) => {
    const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/planned-edges/${encodeURIComponent(edgeId)}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, decision }),
    })
    if (!res.ok) throw new Error(await res.text())
    const updated = await res.json() as PlannedEdge
    set(s => {
      const layer = s.layersById[sheetId]
      if (!layer) return s
      return commitSheetLayer(s, sheetId, { ...layer, plannedEdges: layer.plannedEdges.map(edge => edge.id === updated.id ? updated : edge) })
    })
  },

  createFloatingNote: async (workspaceId, sheetId, body, x, y, size) => {
    const response = await fetch(`${archdApi()}/api/annotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, sheetId, body, author: 'user', positionX: x, positionY: y, ...size }),
    })
    const note = await noteResponse(response)
    await acceptFloorNoteLayout(note)
    set(state => state.workspaceId === workspaceId ? annotationState(state, note) : {})
    return note
  },

  loadFloorNotes: async workspaceId => get().loadSurfaceNotes(workspaceId, null),

  loadSurfaceNotes: async (workspaceId, sheetId) => {
    const before = sheetId ? get().layersById[sheetId]?.annotations ?? [] : get().floorNotes
    const baseline = new Map(before.map(note => [note.id, note.revision]))
    const response = await fetch(`${archdApi()}/api/annotations?workspace=${encodeURIComponent(workspaceId)}&sheet=${encodeURIComponent(sheetId ?? 'floor')}`)
    if (!response.ok) throw new Error('Could not load notes for this surface.')
    const notes = await response.json() as SheetAnnotation[]
    await Promise.all(notes.map(acceptFloorNoteLayout))
    set(state => {
      if (state.workspaceId !== workspaceId) return {}
      const layer = sheetId ? state.layersById[sheetId] : null
      if (sheetId && !layer) return {}
      const current = sheetId ? layer!.annotations : state.floorNotes
      const byId = new Map(notes.filter(note => !state.deletedNoteIds[note.id]).map(note => [note.id, note]))
      for (const note of current) {
        if (state.deletedNoteIds[note.id]) continue
        if (byId.has(note.id) ? (byId.get(note.id)!.revision ?? 1) < (note.revision ?? 1) : baseline.get(note.id) !== note.revision) byId.set(note.id, note)
      }
      const annotations = [...byId.values()]
      return sheetId ? commitSheetLayer(state, sheetId, { ...layer!, annotations, layouts: annotations.reduce((rows, note) => note.layout ? mergeNoteLayout(rows, { ...note.layout, sheetId }) : rows, layer!.layouts) }) : { floorNotes: annotations }
    })
  },

  saveAnnotation: async (workspaceId, id, revision, patch) => {
    const response = await fetch(`${archdApi()}/api/annotations/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspaceId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...patch, revision, updatedBy: 'user' }),
    })
    if (response.status === 404 && get().workspaceId === workspaceId) handleSheetPatch({ type: 'annotation:deleted', payload: { id, workspaceId } })
    const note = await noteResponse(response)
    await acceptFloorNoteLayout(note)
    set(state => state.workspaceId === workspaceId ? annotationState(state, note) : {})
    return note
  },

  deleteAnnotation: async (workspaceId, id, revision) => {
    const response = await fetch(`${archdApi()}/api/annotations/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspaceId)}&revision=${revision}`, { method: 'DELETE' })
    if (!response.ok) { await noteResponse(response); return }
    if (get().workspaceId === workspaceId) handleSheetPatch({ type: 'annotation:deleted', payload: { id, workspaceId } })
  },

  previewPlannedPosition: (id, x, y) => {
    set(s => {
      const activeId = s.activeSheetId
      const layer = activeId ? s.layersById[activeId] : null
      if (!activeId || !layer) return s
      const planned = layer.planned.map(p => p.id === id ? { ...p, positionX: x, positionY: y } : p)
      return commitSheetLayer(s, activeId, { ...layer, planned })
    })
  },

  updatePlannedLayout: (workspaceId, id, x, y, parentSystemId, width, height, scale) => {
    const sheetId = get().activeSheetId
    if (!sheetId || !get().layersById[sheetId]?.planned.some(p => p.id === id)) {
      console.warn('[SheetDragTrace:store] planned layout rejected locally', { sheetId, id, x, y, parentSystemId })
      return
    }
    set(s => {
      const layer = s.layersById[sheetId]
      if (!layer) return s
      const planned = layer.planned.map(p => p.id === id ? {
        ...p, positionX: x, positionY: y, parentSystemId,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(scale !== undefined ? { scale } : {}),
      } : p)
      return commitSheetLayer(s, sheetId, { ...layer, planned })
    })
    void (async () => {
      try {
        const res = await fetch(`${archdApi()}/api/planned/${encodeURIComponent(id)}/layout`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId, x, y, parentSystemId, width, height, scale }),
        })
        if (!res.ok) throw new Error(await res.text())
        console.info('[SheetDragTrace:api] planned layout accepted', { sheetId, id, x, y, parentSystemId, width, height })
      } catch (err) {
        console.error('[sheets] planned layout update failed:', err)
        const restored = await fetchSheetLayer(workspaceId, sheetId).catch(() => null)
        if (restored) set(s => commitSheetLayer(s, sheetId, restored))
      }
    })()
  },

  previewLayoutsBatch: (workspaceId, sheetId, layouts) => {
    set(state => {
      const layer = state.layersById[sheetId]
      if (!layer) return state
      return commitSheetLayer(state, sheetId, { ...layer, layouts: previewSheetLayouts(layer, workspaceId, sheetId, layouts) })
    })
  },

  updateLayoutsBatch: async (workspaceId, sheetId, layouts, rollbackLayouts) => {
    if (layouts.length === 0) return
    const sequence = ++sheetLayoutWriteSequence
    const previous = new Map<string, SheetLayout | undefined>()
    const requestedIds = new Set(layouts.map(layout => layout.nodeId))
    const layerBefore = get().layersById[sheetId]
    const rollbackById = rollbackLayouts
      ? new Map(rollbackLayouts.map(layout => [layout.nodeId, layout]))
      : null
    for (const layout of layouts) {
      previous.set(
        layout.nodeId,
        rollbackById
          ? rollbackById.get(layout.nodeId)
          : layerBefore?.layouts.find(item => item.nodeId === layout.nodeId),
      )
      pendingSheetLayoutWrites.set(`${sheetId}:${layout.nodeId}`, sequence)
    }
    set(state => {
      const layer = state.layersById[sheetId]
      if (!layer) return state
      return commitSheetLayer(state, sheetId, { ...layer, layouts: previewSheetLayouts(layer, workspaceId, sheetId, layouts) })
    })
    const predecessor = sheetLayoutSaveQueues.get(sheetId) ?? Promise.resolve()
    let releaseQueue!: () => void
    const gate = new Promise<void>(resolve => { releaseQueue = resolve })
    const queueTail = predecessor.catch(() => {}).then(() => gate)
    sheetLayoutSaveQueues.set(sheetId, queueTail)
    await predecessor.catch(() => {})
    try {
      const response = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/layouts/batch`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId, layouts }),
      })
      if (!response.ok) throw new Error(await response.text())
      const result = await response.json() as { revision: number; layouts: SheetLayout[] }
      set(state => {
        const layer = state.layersById[sheetId]
        if (!layer) return state
        const byId = new Map(layer.layouts.map(layout => [layout.nodeId, layout]))
        for (const layout of result.layouts ?? []) {
          if (pendingSheetLayoutWrites.get(`${sheetId}:${layout.nodeId}`) === sequence) {
            byId.set(layout.nodeId, layout)
          }
        }
        const sheet = result.revision > layer.sheet.revision
          ? { ...layer.sheet, revision: result.revision }
          : layer.sheet
        return commitSheetLayer(state, sheetId, { ...layer, sheet, layouts: [...byId.values()] })
      })
      for (const id of requestedIds) {
        const key = `${sheetId}:${id}`
        if (pendingSheetLayoutWrites.get(key) === sequence) pendingSheetLayoutWrites.delete(key)
      }
    } catch (error) {
      console.error('[sheets] batch layout update failed:', error)
      set(state => {
        const layer = state.layersById[sheetId]
        if (!layer) return state
        const byId = new Map(layer.layouts.map(layout => [layout.nodeId, layout]))
        for (const id of requestedIds) {
          const key = `${sheetId}:${id}`
          if (pendingSheetLayoutWrites.get(key) !== sequence) continue
          const oldLayout = previous.get(id)
          if (oldLayout) byId.set(id, oldLayout)
          else byId.delete(id)
          pendingSheetLayoutWrites.delete(key)
        }
        return commitSheetLayer(state, sheetId, { ...layer, layouts: [...byId.values()] })
      })
      throw error
    } finally {
      releaseQueue()
      if (sheetLayoutSaveQueues.get(sheetId) === queueTail) {
        sheetLayoutSaveQueues.delete(sheetId)
      }
    }
  },

  deletePlanned: async (workspaceId, id) => {
    const response = await fetch(
      `${archdApi()}/api/planned/${encodeURIComponent(id)}?workspace=${encodeURIComponent(workspaceId)}`,
      { method: 'DELETE' },
    )
    if (!response.ok) throw new Error(await response.text())
    set(s => {
      const sheetId = s.activeSheetId
      const layer = sheetId ? s.layersById[sheetId] : null
      if (!sheetId || !layer) return s
      return commitSheetLayer(s, sheetId, {
        ...layer,
        planned: layer.planned.filter(p => p.id !== id),
        layouts: layer.layouts.filter(layout => layout.nodeId !== `planned:${id}`),
      })
    })
  },

  createPlannedEdge: async (workspaceId, sheetId, e) => {
    const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/planned-edges`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId, ...e }),
    })
    if (!res.ok) throw new Error(await res.text())
    const created = await res.json() as PlannedEdge
    set(s => {
      const layer = s.layersById[sheetId]
      if (!layer) return s
      const plannedEdges = [...layer.plannedEdges.filter(x => x.id !== created.id), created]
      return commitSheetLayer(s, sheetId, { ...layer, plannedEdges })
    })
  },

  // Throws on refusal. The server rejects duplicate names, and "a sheet named X
  // already exists" is the only useful thing to say at that moment - swallowing
  // it into a null would leave the caller guessing that archd was down.
  createSheet: async (workspaceId, name, purpose, members, layouts) => {
    const res = await fetch(`${archdApi()}/api/sheets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspaceId, name,
        purpose: purpose || null,
        createdBy: 'user',
        elements: members.map(member => typeof member === 'string' ? { fileId: member } : member),
        layouts,
      }),
    })
    if (!res.ok) throw new Error(await refusalReason(res, 'Create failed'))
    const sheet = await res.json() as Sheet
    await get().fetchSheets(workspaceId)
    return sheet
  },

  deleteSheet: async (workspaceId, sheetId) => {
    try {
      const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}?workspace=${encodeURIComponent(workspaceId)}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) throw new Error(await res.text())
      set(s => {
        const layersById = { ...s.layersById }
        delete layersById[sheetId]
        const visibleSheetIds = s.visibleSheetIds.filter(id => id !== sheetId)
        const activeSheetId = s.activeSheetId === sheetId ? (visibleSheetIds.at(-1) ?? null) : s.activeSheetId
        return {
          visibleSheetIds, layersById, activeSheetId,
          ...activeLayerProjection(activeSheetId, layersById),
        }
      })
      await get().fetchSheets(workspaceId)
    } catch (err) {
      console.error('[sheets] delete failed:', err)
      throw err
    }
  },

  previewElementPosition: (elementId, x, y) => {
    const sheetId = get().activeSheetId
    if (!sheetId || !get().layersById[sheetId]?.elements.some(e => e.id === elementId)) return
    set(s => {
      const layer = s.layersById[sheetId]
      if (!layer) return s
      const elements = layer.elements.map(e => e.id === elementId ? { ...e, positionX: x, positionY: y } : e)
      return commitSheetLayer(s, sheetId, { ...layer, elements })
    })
  },

  updateElementLayout: (workspaceId, elementId, x, y, parentSystemId, width, height, scale) => {
    const sheetId = get().activeSheetId
    if (!sheetId || !get().layersById[sheetId]?.elements.some(e => e.id === elementId)) {
      console.warn('[SheetDragTrace:store] element layout rejected locally', { sheetId, elementId, x, y, parentSystemId })
      return
    }
    set(s => {
      const layer = s.layersById[sheetId]
      if (!layer) return s
      const elements = layer.elements.map(e => e.id === elementId ? {
        ...e, positionX: x, positionY: y, parentSystemId,
        ...(width !== undefined ? { width } : {}),
        ...(height !== undefined ? { height } : {}),
        ...(scale !== undefined ? { scale } : {}),
      } : e)
      return commitSheetLayer(s, sheetId, { ...layer, elements })
    })
    void (async () => {
      try {
        const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/elements/${encodeURIComponent(elementId)}/layout`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspaceId, x, y, parentSystemId, width, height, scale }),
        })
        if (!res.ok) throw new Error(await res.text())
        console.info('[SheetDragTrace:api] element layout accepted', { sheetId, elementId, x, y, parentSystemId, width, height })
      } catch (err) {
        console.error('[sheets] element layout update failed:', err)
        const restored = await fetchSheetLayer(workspaceId, sheetId).catch(() => null)
        if (restored) set(s => commitSheetLayer(s, sheetId, restored))
      }
    })()
  },

  updateElementMetadata: async (workspaceId, elementId, metadata) => {
    const sheetId = get().activeSheetId
    if (!sheetId) return
    const previous = get().layersById[sheetId]?.elements.find(element => element.id === elementId)?.designMetadata
    set(s => {
      const layer = s.layersById[sheetId]
      if (!layer) return s
      const elements = layer.elements.map(element => element.id === elementId ? { ...element, designMetadata: metadata } : element)
      return commitSheetLayer(s, sheetId, { ...layer, elements })
    })
    try {
      const res = await fetch(`${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/elements/${encodeURIComponent(elementId)}/metadata`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, metadata }),
      })
      if (!res.ok) throw new Error(await res.text())
    } catch (error) {
      set(s => {
        const layer = s.layersById[sheetId]
        if (!layer) return s
        const elements = layer.elements.map(element => element.id === elementId
          ? { ...element, designMetadata: previous }
          : element)
        return commitSheetLayer(s, sheetId, { ...layer, elements })
      })
      throw error
    }
  },

  removeElement: async (workspaceId, sheetId, elementId) => {
    const response = await fetch(
      `${archdApi()}/api/sheets/${encodeURIComponent(sheetId)}/elements/${encodeURIComponent(elementId)}?workspace=${encodeURIComponent(workspaceId)}`,
      { method: 'DELETE' },
    )
    if (!response.ok) throw new Error(await response.text())
    set(s => {
      const layer = s.layersById[sheetId]
      if (!layer) return s
      const removed = layer.elements.find(e => e.id === elementId)
      const nodeId = removed?.systemId ?? removed?.fileId ?? removed?.infraId
      const elements = layer.elements.filter(e => e.id !== elementId)
      return commitSheetLayer(s, sheetId, {
        ...layer, elements,
        layouts: nodeId ? layer.layouts.filter(layout => layout.nodeId !== nodeId) : layer.layouts,
      })
    })
  },

  sendToAgent: async (workspaceId, note, selection, sheetId, id = crypto.randomUUID(), codeFitFileIds = [], turn = {}) => {
    const res = await fetch(`${archdApi()}/api/canvas/send`, {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // An open request is for a session already watching Ambio; any other
        // is addressed to the one agent the user hands its ID to.
        id, workspaceId, note, sheetId, deliveryMode: turn.open ? 'open' : 'addressed',
        selection: JSON.stringify(selection),
        // A turn continues a conversation, or starts one when it names none.
        ...(turn.threadId && turn.threadId !== id ? { threadId: turn.threadId } : {}),
        ...(turn.plan ? { plan: true } : {}),
        ...(turn.open && turn.targetHost ? { targetHost: turn.targetHost } : {}),
        // Ambio re-checks these files against the map after the reply.
        ...(codeFitFileIds.length > 0 ? { codeFitFileIds } : {}),
      }),
    })
    if (!res.ok) throw Object.assign(new Error(await res.text()), { status: res.status })
    // Keep the acknowledged turn visible if the history refresh is still catching up.
    const saved = await res.json().catch(() => null) as CanvasMessage | null
    if (saved?.id === id && saved.workspaceId === workspaceId) {
      set(state => state.workspaceId === workspaceId && !state.messages.some(message => message.id === id)
        ? { messages: [...state.messages, saved] }
        : state)
    }
    await refreshInbox(workspaceId)
  },
}))

/**
 * What an agent draws must not go unnoticed (docs/PRODUCT.md §1): one
 * invitation per sheet, replaced rather than stacked while the agent works.
 */
function announceAgentDrawing(sheetId: string, title: string, body: string) {
  // The person is already looking at it; the sheet rail shows what is new.
  if (useSheetStore.getState().visibleSheetIds.includes(sheetId)) return
  raiseInvitation(`agent-drawing-${sheetId}`, title, body, [{
    label: 'Open Sheet',
    primary: true,
    run: () => {
      const workspaceId = useSheetStore.getState().workspaceId
      if (workspaceId) void useSheetStore.getState().openSheet(workspaceId, sheetId)
    },
  }])
}

// handleSheetPatch routes sheet/annotation/canvas WebSocket patches into the
// sheet store. Called from graphStore's patch pipeline (one-way dependency).
export function handleSheetPatch(patch: { type: string; payload: unknown }): void {
  const s = useSheetStore.getState()
  const workspace = (patch.payload as { workspaceId?: string } | null)?.workspaceId
  if (workspace && workspace !== s.workspaceId) return
  if (handlePermissionPatch(patch, s.workspaceId)) return
  switch (patch.type) {
    case 'sheet:upserted': {
      const sheet = patch.payload as Sheet
      if (sheet.createdBy === 'agent' && !sheet.resolvedAt && !s.sheets.some(item => item.id === sheet.id)) {
        announceAgentDrawing(sheet.id, `An agent drew a sheet: ${sheet.name}`, 'Open it to see what it proposes, then confirm or reject each part.')
      }
      if (sheet.resolvedAt) {
        useSheetStore.setState(st => {
          const previous = st.sheets.find(item => item.id === sheet.id)
          if (previous && previous.revision > sheet.revision) return st
          const sheets = [...st.sheets.filter(item => item.id !== sheet.id), sheet]
          return { sheets, ...pruneResolvedLayers(st, sheets) }
        })
        break
      }
      useSheetStore.setState(st => ({
        sheets: st.sheets.some(x => x.id === sheet.id)
          ? st.sheets.map(x => x.id === sheet.id ? mergeSheetStates([sheet],[x])[0] : x)
          : [...st.sheets, sheet],
        layersById: st.layersById[sheet.id] && sheet.revision >= st.layersById[sheet.id].sheet.revision
          ? { ...st.layersById, [sheet.id]: { ...st.layersById[sheet.id], sheet } }
          : st.layersById,
      }))
      break
    }
    case 'sheet:deleted': {
      const { id } = patch.payload as { id: string }
      useSheetStore.setState(st => {
        const layersById = { ...st.layersById }
        delete layersById[id]
        const visibleSheetIds = st.visibleSheetIds.filter(x => x !== id)
        const activeSheetId = st.activeSheetId === id ? (visibleSheetIds.at(-1) ?? null) : st.activeSheetId
        return {
          sheets: st.sheets.filter(x => x.id !== id), layersById, visibleSheetIds, activeSheetId,
          ...(st.activeSheetId === id ? activeLayerProjection(activeSheetId, layersById) : {}),
        }
      })
      break
    }
    case 'sheet:removals': {
      const { sheetId, removals } = patch.payload as { sheetId: string; removals?: SheetRemoval[] }
      if (!s.layersById[sheetId]) break
      useSheetStore.setState(st => {
        const layer = st.layersById[sheetId]
        return layer ? commitSheetLayer(st, sheetId, { ...layer, removals: removals ?? [] }) : st
      })
      break
    }
    case 'sheet:elements': {
      const { sheetId, added, removed, replace } = patch.payload as {
        sheetId: string
        added?: SheetElement[]
        removed?: string[]
        replace?: boolean
      }
      if (!s.layersById[sheetId]) break
      useSheetStore.setState(st => {
        const layer = st.layersById[sheetId]
        if (!layer) return st
        const elements = replace
          ? (added ?? []).map(withValidScale)
          : [
              ...layer.elements.filter(e => !(removed ?? []).includes(e.id) && !(added ?? []).some(a => a.id === e.id)),
              ...(added ?? []).map(withValidScale),
            ]
        return commitSheetLayer(st, sheetId, { ...layer, elements })
      })
      break
    }
    case 'sheet:layouts': {
      const { sheetId, layouts, revision, replace } = patch.payload as {
        sheetId: string
        layouts?: SheetLayout[]
        revision?: number
        replace?: boolean
      }
      if (!s.layersById[sheetId]) break
      useSheetStore.setState(st => {
        const layer = st.layersById[sheetId]
        if (!layer) return st
        if (revision !== undefined && revision < layer.sheet.revision) return st
        const byId = new Map((replace
          ? layer.layouts.filter(layout => pendingSheetLayoutWrites.has(`${sheetId}:${layout.nodeId}`))
          : layer.layouts
        ).map(layout => [layout.nodeId, layout]))
        for (const layout of layouts ?? []) {
          if (!pendingSheetLayoutWrites.has(`${sheetId}:${layout.nodeId}`)) {
            byId.set(layout.nodeId, layout)
          }
        }
        const sheet = revision !== undefined && revision > layer.sheet.revision
          ? { ...layer.sheet, revision }
          : layer.sheet
        return commitSheetLayer(st, sheetId, { ...layer, sheet, layouts: [...byId.values()] })
      })
      break
    }
    case 'annotation:upserted': {
      const a = patch.payload as SheetAnnotation
      void acceptFloorNoteLayout(a)
      useSheetStore.setState(st => annotationState(st, a))
      break
    }
    case 'annotation:deleted': {
      const { id } = patch.payload as { id: string }
      void import('./graphStore.ts').then(({ useGraphStore }) => useGraphStore.setState(state => state.currentProject?.id === s.workspaceId ? { floorLayouts: state.floorLayouts.filter(row => row.nodeId !== `note:${id}`) } : {}))
      useSheetStore.setState(st => {
        const layersById = Object.fromEntries(Object.entries(st.layersById).map(([sheetId, layer]) => [
          sheetId, { ...layer, annotations: layer.annotations.filter(x => x.id !== id), layouts: layer.layouts.filter(row => row.nodeId !== `note:${id}`) },
        ]))
        return { layersById, floorNotes: st.floorNotes.filter(note => note.id !== id), deletedNoteIds: { ...st.deletedNoteIds, [id]: true as const }, ...activeLayerProjection(st.activeSheetId, layersById) }
      })
      break
    }
    case 'planned:upserted': {
      const p = withValidScale(patch.payload as PlannedNode)
      const known = Object.values(s.layersById).some(layer => layer.planned.some(node => node.id === p.id))
      if (p.createdBy === 'agent' && p.approvalStatus === 'pending' && !known) {
        const sheetName = s.sheets.find(sheet => sheet.id === p.sheetId)?.name ?? 'a sheet'
        announceAgentDrawing(p.sheetId, `An agent proposed ${p.name}`, `On ${sheetName}. Confirm or reject it in the sheet rail.`)
      }
      if (!s.layersById[p.sheetId]) break
      useSheetStore.setState(st => {
        const layer = st.layersById[p.sheetId]
        const planned = layer.planned.some(x => x.id === p.id)
          ? layer.planned.map(x => x.id === p.id ? p : x)
          : [...layer.planned, p]
        return commitSheetLayer(st, p.sheetId, { ...layer, planned })
      })
      break
    }
    case 'planned:deleted': {
      const { id } = patch.payload as { id: string }
      useSheetStore.setState(st => {
        const layersById = Object.fromEntries(Object.entries(st.layersById).map(([sheetId, layer]) => [
          sheetId, {
            ...layer,
            planned: layer.planned.filter(x => x.id !== id),
            layouts: layer.layouts.filter(layout => layout.nodeId !== `planned:${id}`),
          },
        ]))
        return { layersById, ...activeLayerProjection(st.activeSheetId, layersById) }
      })
      break
    }
    case 'planned:edge': {
      const e = patch.payload as PlannedEdge
      if (!s.layersById[e.sheetId]) break
      useSheetStore.setState(st => {
        const layer = st.layersById[e.sheetId]
        const plannedEdges = layer.plannedEdges.some(x => x.id === e.id)
          ? layer.plannedEdges.map(x => x.id === e.id ? e : x)
          : [...layer.plannedEdges, e]
        return commitSheetLayer(st, e.sheetId, { ...layer, plannedEdges })
      })
      break
    }
    case 'planned:edge-deleted': {
      const { id } = patch.payload as { id: string }
      useSheetStore.setState(st => {
        const layersById = Object.fromEntries(Object.entries(st.layersById).map(([sheetId, layer]) => [
          sheetId, { ...layer, plannedEdges: layer.plannedEdges.filter(x => x.id !== id) },
        ]))
        return { layersById, ...activeLayerProjection(st.activeSheetId, layersById) }
      })
      break
    }
    case 'canvas:conversation-deleted': {
      inboxRequest++; inboxDeletions++
      const { workspaceId, threadId } = patch.payload as { workspaceId: string; threadId: string }
      useSheetStore.setState(state => withoutConversation(state, workspaceId, threadId))
      break
    }
    case 'canvas:message': {
      const m = patch.payload as CanvasMessage
      if (m.workspaceId === s.workspaceId) {
        // Told outside the window only while you are elsewhere (workOrderNotice.ts).
        const threadId = m.threadId?.startsWith('chat:') ? m.threadId.slice(5) : (m.threadId || m.id)
        const title = useConversationPreferences.getState().items[conversationKey(m.workspaceId, threadId)]?.title
        const notice = workOrderNotice(s.messages.find(message => message.id === m.id), m, title)
        if (notice && typeof document !== 'undefined' && !document.hasFocus()) void window.ambio?.notify?.({ ...notice, workspaceId: m.workspaceId, threadId })
        void readAgain(m.workspaceId)
      }
      break
    }
  }
}

let inboxRequest = 0
/** Counts deletions, so a page read before one does not bring the conversation back. */
let inboxDeletions = 0
const inboxLoads = new Map<string, Promise<void>>()
/** Conversations on screen, which keep every message read of them. `whole` reads them to their first. */
let openThreads: readonly OpenThread[] = []
export interface OpenThread { id: string; whole?: boolean }

const messageOrder = (a: CanvasMessage, b: CanvasMessage) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const threadOf = (message: CanvasMessage) => message.threadId || message.id

interface InboxPage { messages: CanvasMessage[]; nextCursor: string; availableCount: number; conversations?: (Omit<ConversationRecord, 'title'> & { note: string })[] }
async function inboxPage(workspaceId: string, signal: AbortSignal, thread = '', before = ''): Promise<InboxPage> {
  const query = new URLSearchParams({ workspace: workspaceId, before, ...(thread ? { thread, limit: '50' } : {}) })
  const response = await fetch(`${archdApi()}/api/canvas/history?${query}`, { signal })
  if (!response.ok) throw new Error(await response.text())
  return await response.json() as InboxPage
}

/**
 * Reads the project's list of conversations, its newest messages, and the
 * conversations on screen. The newest messages alone never say which
 * conversations there are: one busy conversation can fill the page.
 */
export function refreshInbox(workspaceId: string): Promise<void> {
  const existing = inboxLoads.get(workspaceId)
  if (existing) return existing
  const promise = loadInbox(workspaceId).finally(() => {
    if (inboxLoads.get(workspaceId) === promise) inboxLoads.delete(workspaceId)
  })
  inboxLoads.set(workspaceId, promise)
  return promise
}

/** Says which conversations are on screen, and reads the messages they lack. */
export function showInboxThreads(workspaceId: string, threads: readonly OpenThread[]): void {
  openThreads = threads
  if (threads.length) void readAgain(workspaceId)
}

/** A refresh that starts after now, not one already under way. */
function readAgain(workspaceId: string): Promise<void> {
  const running = inboxLoads.get(workspaceId)
  return running ? running.then(() => refreshInbox(workspaceId)) : refreshInbox(workspaceId)
}

/** How many messages of a conversation are read. A mapping turn is not part of one. */
export const loadedTurns = (messages: readonly CanvasMessage[], threadId: string): number =>
  messages.filter(message => threadOf(message) === threadId && !message.mapping).length

/** Reads the page before the oldest message read of one conversation. */
export async function loadEarlierInbox(workspaceId: string, threadId: string): Promise<void> {
  const deletions = inboxDeletions
  try {
    const oldest = useSheetStore.getState().messages.find(message => message.workspaceId === workspaceId && threadOf(message) === threadId)
    const page = await inboxPage(workspaceId, AbortSignal.timeout(15000), threadId, oldest?.id)
    if (deletions !== inboxDeletions || useSheetStore.getState().workspaceId !== workspaceId) return
    useSheetStore.setState(state => {
      const byId = new Map([...page.messages, ...state.messages].map(message => [message.id, message]))
      return { messages: [...byId.values()].sort(messageOrder), inboxError: null }
    })
  } catch (error) {
    if (useSheetStore.getState().workspaceId === workspaceId) useSheetStore.setState({ inboxError: error instanceof Error ? error.message : 'Could not load messages' })
  }
}

const withoutConversation = (state: Pick<SheetState, 'messages' | 'inboxConversations'>, workspaceId: string, threadId: string) => ({
  messages: state.messages.filter(message => message.workspaceId !== workspaceId || threadOf(message) !== threadId),
  inboxConversations: state.inboxConversations.filter(conversation => conversation.id !== threadId),
})

async function loadInbox(workspaceId: string): Promise<void> {
  const request = ++inboxRequest
  const current = () => request === inboxRequest && useSheetStore.getState().workspaceId === workspaceId
  try {
    const signal = AbortSignal.timeout(15000)
    const newest = await inboxPage(workspaceId, signal)
    if (!current()) return
    const records = newest.conversations ?? []
    const shown = openThreads
    // A conversation on screen is read back to the oldest message it shows, so
    // one answered late is seen and nothing is missing between two pages.
    const threads = await Promise.all(shown.map(async ({ id, whole }) => {
      const record = records.find(item => item.id === id)
      if (record && loadedTurns(newest.messages, id) >= record.turns) return []
      const oldest = useSheetStore.getState().messages.find(message => message.workspaceId === workspaceId && threadOf(message) === id)
      const messages: CanvasMessage[] = []
      let cursor = ''
      do {
        const page = await inboxPage(workspaceId, signal, id, cursor)
        messages.push(...page.messages)
        if (!page.nextCursor || !page.messages.length) break
        if (cursor === page.nextCursor) throw new Error('Inbox history cursor did not advance')
        cursor = page.nextCursor
      } while (whole || (oldest && messageOrder(messages[messages.length - 1], oldest) > 0))
      return messages
    }))
    if (!current()) return
    const last = newest.nextCursor ? newest.messages[newest.messages.length - 1] : undefined
    const open = new Set(shown.map(thread => thread.id))
    useSheetStore.setState(state => {
      // Older messages of a conversation no longer on screen are let go: it
      // could have a gap by now, and opening it reads it again.
      const kept = state.messages.filter(message => message.workspaceId === workspaceId && (!last || open.has(threadOf(message)) || messageOrder(message, last) > 0))
      const byId = new Map([...kept, ...threads.flat(), ...newest.messages].map(message => [message.id, message]))
      return {
        messages: [...byId.values()].sort(messageOrder), inboxError: null,
        inboxConversations: records.map(({ note, ...record }) => ({ ...record, title: conversationTitle(note) })),
        inboxAvailableCount: newest.availableCount ?? newest.messages.filter(message => message.status === 'queued').length,
      }
    })
  } catch (error) {
    if (current()) useSheetStore.setState({ inboxError: error instanceof Error ? error.message : 'Could not load messages' })
  }
}

export async function cancelInboxMessage(workspaceId: string, msgId: string): Promise<void> {
  const response = await fetch(`${archdApi()}/api/canvas/cancel`, { method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, msgId }) })
  if (!response.ok) throw new Error(await response.text())
  await refreshInbox(workspaceId)
}

// However a sheet is opened - the invitation, the sheet rail, a link - its
// "an agent drew this" invitation has done its job once the sheet is on screen.
useSheetStore.subscribe((state, previous) => {
  if (state.visibleSheetIds === previous.visibleSheetIds) return
  for (const sheetId of state.visibleSheetIds) resolveInterruption(`agent-drawing-${sheetId}`)
})

export async function deleteInboxConversation(workspaceId: string, threadId: string): Promise<void> {
  inboxRequest++; inboxDeletions++
  const response = await fetch(`${archdApi()}/api/canvas/conversation`, { method: 'DELETE', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId, threadId }) })
  if (!response.ok) throw new Error(await refusalReason(response, "Couldn't delete conversation"))
  void window.ambio?.forgetConversation?.(threadId).catch(() => {})
  useSheetStore.setState(state => withoutConversation(state, workspaceId, threadId))
  await refreshInbox(workspaceId)
}
