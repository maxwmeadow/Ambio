import { create } from 'zustand'
import { apiFocusCheckout } from '../canvas/arcdApi.ts'
import {
  apiBranchMaps, apiDismissBranchMap, apiMergeBranchMap, apiResolveBranchMap,
  type BranchMapConflict, type BranchMapsView, type BranchMergeResult,
} from '../canvas/branchMapApi.ts'
import { checkoutMapKey, type ElsewhereMark } from '../components/branchMapModel.ts'

/**
 * The project's branch maps as archd reports them, what other branches are
 * doing on the Floor's map (elsewhere), and the switch the Floor is making
 * to another branch's map, if any.
 */

export interface MapSwitch {
  rootId: string
  branch: string
  from: string
  at: number
  /** Set once the Floor shows the branch's map; the veil fades from then. */
  arrivedAt?: number
  error?: string
}

interface BranchMapState {
  workspaceId: string
  view: BranchMapsView | null
  elsewhere: Map<string, ElsewhereMark[]>
  switching: MapSwitch | null
  /** A merge that just landed on the Floor's map, said once. */
  merged: BranchMergeResult & { at: number } | null
  error: string
  refresh: (workspaceId: string) => Promise<void>
  setElsewhere: (marks: Map<string, ElsewhereMark[]>) => void
  showCheckout: (workspaceId: string, rootId: string, branch: string) => Promise<void>
  merge: (branch: string, into?: string, revision?: string) => Promise<BranchMergeResult | null>
  resolve: (conflict: BranchMapConflict, choice: 'ours' | 'theirs') => Promise<void>
  dismiss: (branch: string, revision?: string) => Promise<void>
  clearSwitch: () => void
}

/** Dispatched when archd says a branch's map changed (branchmaps:changed). */
export const BRANCH_MAPS_CHANGED = 'ambio:branch-maps-changed'

/** How long the Floor waits for another branch's map before saying so. */
export const MAP_SWITCH_TIMEOUT_MS = 12_000
/** How long the arrived veil stays before it is gone. */
export const MAP_SWITCH_SETTLE_MS = 900

let inFlight: Promise<void> | null = null
let again = false

function keepUnchanged<T>(previous: Map<string, T>, next: Map<string, T>): Map<string, T> {
  if (previous.size === next.size && [...next].every(([key, value]) => JSON.stringify(previous.get(key)) === JSON.stringify(value))) return previous
  for (const [key, value] of next) {
    const prior = previous.get(key)
    if (prior !== undefined && JSON.stringify(prior) === JSON.stringify(value)) next.set(key, prior)
  }
  return next
}

export const useBranchMapStore = create<BranchMapState>((set, get) => ({
  workspaceId: '',
  view: null,
  elsewhere: new Map(),
  switching: null,
  merged: null,
  error: '',
  refresh: async (workspaceId: string) => {
    if (get().workspaceId !== workspaceId) set({ workspaceId, view: null, elsewhere: new Map(), switching: null, merged: null, error: '' })
    if (!workspaceId) return
    if (inFlight) { again = true; return inFlight }
    inFlight = (async () => {
      do {
        again = false
        try {
          const view = await apiBranchMaps(workspaceId)
          if (get().workspaceId !== workspaceId) return
          const switching = get().switching
          const arrived = switching && !switching.arrivedAt && view.live === switching.branch
          set({ view, ...(arrived ? { switching: { ...switching, arrivedAt: Date.now() } } : {}) })
          if (arrived) window.setTimeout(() => { if (get().switching?.at === switching.at) set({ switching: null }) }, MAP_SWITCH_SETTLE_MS)
        } catch (error) {
          console.warn('[branch maps] refresh failed:', error instanceof Error ? error.message : error)
        }
      } while (again)
    })().finally(() => { inFlight = null })
    return inFlight
  },
  setElsewhere: marks => {
    const next = keepUnchanged(get().elsewhere, marks)
    if (next !== get().elsewhere) set({ elsewhere: next })
  },
  showCheckout: async (workspaceId, rootId, branch) => {
    branch = checkoutMapKey(get().view, rootId, branch)
    const current = get().view?.live ?? ''
    if (current === branch && !get().switching) return
    const switching: MapSwitch = { rootId, branch, from: current, at: Date.now() }
    set({ switching, error: '' })
    window.setTimeout(() => {
      const still = get().switching
      if (still?.at === switching.at && !still.arrivedAt) set({ switching: { ...still, error: 'The map is taking longer than usual. It will appear when the checkout finishes loading.' } })
    }, MAP_SWITCH_TIMEOUT_MS)
    try {
      await apiFocusCheckout(workspaceId, rootId)
      void get().refresh(workspaceId)
    } catch (error) {
      if (get().switching?.at === switching.at) set({ switching: { ...switching, error: error instanceof Error ? error.message : String(error) } })
    }
  },
  merge: async (branch, into, revision) => {
    const { workspaceId } = get()
    try {
      const result = await apiMergeBranchMap(workspaceId, branch, into, revision)
      set({ merged: { ...result, at: Date.now() }, error: '' })
      void get().refresh(workspaceId)
      return result
    } catch (error) {
      set({ merged: null, error: error instanceof Error ? error.message : String(error) })
      void get().refresh(workspaceId)
      return null
    }
  },
  resolve: async (conflict, choice) => {
    const { workspaceId } = get()
    try {
      await apiResolveBranchMap(workspaceId, conflict, choice)
      set({ error: '' })
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
    }
    void get().refresh(workspaceId)
  },
  dismiss: async (branch, revision) => {
    const { workspaceId } = get()
    try {
      await apiDismissBranchMap(workspaceId, branch, revision)
      set({ error: '' })
    } catch (error) {
      set({ error: error instanceof Error ? error.message : String(error) })
    }
    void get().refresh(workspaceId)
  },
  clearSwitch: () => set({ switching: null }),
}))
