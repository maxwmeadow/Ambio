import { create } from 'zustand'
import type { CheckoutsSnapshot } from '../../shared/types'
import { apiGetCheckouts } from '../canvas/arcdApi.ts'
import { collisionsBySystem, type SystemCollisionBranch } from '../components/checkoutModel.ts'

/**
 * Every checkout of the open project, as GET /api/checkouts reports it. The
 * branch chip, the Checkouts popover and the Properties section all read this
 * one snapshot. Other branches' work is never drawn on the map.
 */
interface CheckoutState {
  workspaceId: string
  snapshot: CheckoutsSnapshot | null
  /** Derived once per snapshot, each entry kept by reference while it is
   *  unchanged, so a poll that finds nothing new re-renders no node. */
  bySystem: Map<string, SystemCollisionBranch[]>
  refresh: (workspaceId: string, options?: { fresh: boolean }) => Promise<void>
}

function keepUnchanged<T>(previous: Map<string, T>, next: Map<string, T>): Map<string, T> {
  for (const [key, value] of next) {
    const prior = previous.get(key)
    if (prior !== undefined && JSON.stringify(prior) === JSON.stringify(value)) next.set(key, prior)
  }
  return next
}

let inFlight: { workspaceId: string; request: Promise<void> } | null = null

export const useCheckoutStore = create<CheckoutState>((set, get) => ({
  workspaceId: '',
  snapshot: null,
  bySystem: new Map(),
  refresh: async (workspaceId, options) => {
    // A completed action needs a read started after the write. Never let
    // an earlier poll replace that result, or reopen a project we left.
    if (options?.fresh && get().workspaceId !== workspaceId) return
    if (get().workspaceId !== workspaceId) {
      set({
        workspaceId, snapshot: null, bySystem: new Map(),
      })
    }
    if (!workspaceId) return
    if (!options?.fresh && inFlight?.workspaceId === workspaceId) return inFlight.request
    const request = apiGetCheckouts(workspaceId)
      .then(snapshot => {
        const state = get()
        if (state.workspaceId === workspaceId && inFlight?.request === request) {
          set({ snapshot, bySystem: keepUnchanged(state.bySystem, collisionsBySystem(snapshot)) })
        }
      })
      .catch((error: unknown) => {
        console.warn('[checkouts] refresh failed:', error instanceof Error ? error.message : error)
      })
      .finally(() => {
        if (inFlight?.request === request) inFlight = null
        // A newer read replaced this one and holds the answer: whoever waited
        // here goes on only once that is in the snapshot.
        else if (inFlight?.workspaceId === workspaceId) return inFlight.request
      })
    inFlight = { workspaceId, request }
    return request
  },
}))

/** Asks the branch chip to open a branch's review: detail {rootId, name}. */
export const REVIEW_BRANCH = 'ambio:review-branch'

/** Dispatched when archd reports that checkouts, branches or heads changed. */
export const CHECKOUTS_CHANGED = 'ambio:checkouts-changed'
