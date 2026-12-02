import { create } from 'zustand'
import type { DeltaSummary } from '../../shared/types'
import { HISTORY_REFRESH, historyWindows, type ChangedFile, type HistoryEntry, type HistoryList } from '../../shared/changeHistory.ts'
import { apiHistoryMap } from '../canvas/arcdApi.ts'
import { canvasChanges, canvasSummary } from '../canvas/canvasChanges.ts'
import { useGraphStore } from './graphStore.ts'

/**
 * Review Changes: what changed in the Floor's checkout, newest first. One
 * entry per agent conversation Ambio ran (its net change across its turns),
 * then the commits that recorded other work,
 * then what is not committed yet. Each has a code half (files, opened as
 * diffs) and a map half (archd's claims for its window of time).
 *
 * A history to look back on, never a queue (DECISIONS 2026-11-17): opening it
 * marks nothing, closing it acknowledges nothing, and nothing counts what is
 * "left".
 */
interface HistoryStore {
  open: boolean
  workspaceId: string | null
  loading: boolean
  error: string | null
  list: HistoryList | null
  /** Each entry's map changes, by entry id; absent while loading or when archd is away. */
  maps: Record<string, DeltaSummary>
  mapError: string | null
  /** A commit's files, read when it is first expanded. */
  commitFiles: Record<string, ChangedFile[] | 'loading' | 'error'>
  /** The entry being looked at: its map changes are what the canvas frames. */
  selected: string | null
  /** One half of one entry, opened from its Map or Code choice; null shows the list. */
  detail: { entryId: string; side: 'map' | 'code' } | null
  toggle: (workspaceId: string) => void
  close: () => void
  load: (workspaceId: string) => Promise<void>
  select: (entryId: string | null, claimId?: string | null) => void
  showDetail: (entryId: string, side: 'map' | 'code') => void
  back: () => void
  loadCommitFiles: (commitId: string) => Promise<void>
}

let loadToken = 0

export const useHistoryStore = create<HistoryStore>((set, get) => ({
  open: false,
  workspaceId: null,
  loading: false,
  error: null,
  list: null,
  maps: {},
  mapError: null,
  commitFiles: {},
  selected: null,
  detail: null,
  toggle: workspaceId => {
    if (get().open && get().workspaceId === workspaceId) { get().close(); return }
    set({ open: true })
    void get().load(workspaceId)
  },
  close: () => {
    set({ open: false, selected: null, detail: null })
    useGraphStore.getState().endDeltaReview()
  },
  load: async workspaceId => {
    const token = ++loadToken
    const fresh = get().workspaceId !== workspaceId
    set({ workspaceId, loading: true, error: null, ...(fresh ? { list: null, maps: {}, commitFiles: {}, selected: null, detail: null } : {}) })
    try {
      if (!window.ambio?.changeHistory) throw new Error('Review Changes needs the Ambio app.')
      const list = await window.ambio.changeHistory(workspaceId)
      if (token !== loadToken) return
      set({ list, loading: false })
      try {
        const maps = await apiHistoryMap(workspaceId, list.rootPath, historyWindows(list.entries))
        if (token !== loadToken) return
        set({ maps, mapError: null })
        // The entry on the canvas follows its refreshed map changes.
        const selected = get().selected
        if (selected && get().open && useGraphStore.getState().deltaReviewing) useGraphStore.getState().showDelta(onCanvas(maps[selected]), useGraphStore.getState().deltaClaimId)
      } catch (error) {
        if (token === loadToken) set({ mapError: error instanceof Error ? error.message : String(error) })
      }
    } catch (error) {
      if (token === loadToken) set({ loading: false, error: error instanceof Error ? error.message : String(error) })
    }
  },
  select: (entryId, claimId) => {
    set({ selected: entryId })
    useGraphStore.getState().showDelta(onCanvas(entryId ? get().maps[entryId] : undefined), claimId)
  },
  showDetail: (entryId, side) => set({ detail: { entryId, side } }),
  back: () => set({ detail: null }),
  loadCommitFiles: async commitId => {
    const workspaceId = get().workspaceId
    const current = get().commitFiles[commitId]
    if (!workspaceId || (current && current !== 'error')) return
    set(state => ({ commitFiles: { ...state.commitFiles, [commitId]: 'loading' } }))
    try {
      const files = await window.ambio.changeHistoryFiles(workspaceId, { kind: 'commit', id: commitId })
      set(state => ({ commitFiles: { ...state.commitFiles, [commitId]: files } }))
    } catch {
      set(state => ({ commitFiles: { ...state.commitFiles, [commitId]: 'error' } }))
    }
  },
}))

// An open history follows the work: a turn starting or ending, the map
// settling, the window coming back into focus.
if (typeof window !== 'undefined') {
  const refresh = (workspaceId?: string) => {
    const state = useHistoryStore.getState()
    if (state.open && state.workspaceId && (!workspaceId || workspaceId === state.workspaceId)) void state.load(state.workspaceId)
  }
  window.ambio?.onChangeHistory?.(workspaceId => refresh(workspaceId))
  window.addEventListener(HISTORY_REFRESH, () => refresh())
  // Another project has another history.
  useGraphStore.subscribe((state, previous) => {
    if (state.currentProject?.id !== previous.currentProject?.id && useHistoryStore.getState().open) useHistoryStore.getState().close()
  })
}

/** The files an entry changed, as far as they are known yet. */
export function entryFiles(entry: HistoryEntry, commitFiles: HistoryStore['commitFiles']): ChangedFile[] | 'loading' | 'error' | undefined {
  return entry.kind === 'commit' ? commitFiles[entry.id] : entry.files
}

/** An entry with nothing in it: a conversation that only answered, clean uncommitted work. */
export function isEmptyEntry(entry: HistoryEntry, map: DeltaSummary | undefined): boolean {
  if (entry.kind === 'commit') return false
  if (entry.kind === 'conversation' && entry.outcome === 'running') return false
  return entry.files.length === 0 && canvasChanges(map).length === 0
}

/** An entry's map changes as the canvas frames them: only what appeared, changed or left on it. */
function onCanvas(map: DeltaSummary | undefined): DeltaSummary | null {
  if (!map) return null
  const changes = canvasChanges(map, fileId => {
    const graph = useGraphStore.getState()
    const systemId = graph.files.find(file => file.id === fileId)?.systemId
    return systemId ? graph.systems.find(system => system.id === systemId)?.name : undefined
  })
  return changes.length ? canvasSummary(map, changes) : null
}
