// The one queue every attention-seeking surface goes through.
//
// Before this, each banner owned its own visibility and decided independently
// when to appear. Nothing could rank them, nothing could tell you how many were
// waiting, and two of them rendered at the same coordinates. Routing everything
// through one store means the ordering rules in shared/interruptions.ts are the
// only ordering rules, and adding a surface cannot reintroduce a collision.
import { create } from 'zustand'
import type { Interruption, InterruptionAction } from '../../shared/interruptions.ts'
import { plainReason } from '../../shared/plainReason.ts'

/** How long a plain confirmation stays on screen before removing itself. */
const NOTICE_TTL_MS = 4000
/** How long a failed action's notice is seen before it goes. See Interruption.seenForMs. */
const FAILURE_SEEN_MS = 12_000

interface InterruptionState {
  items: Interruption[]
  /**
   * Add or replace by id. Replacement is the point: a retry that fails ten
   * times is one interruption, and a condition that re-fires should refresh
   * its entry rather than stack duplicates.
   */
  raise: (item: Interruption) => void
  /** The user set it aside. */
  dismiss: (id: string) => void
  /**
   * The underlying condition resolved on its own - an agent withdrew a request,
   * a failed fetch finally succeeded. Distinct from dismiss so callers do not
   * have to pretend the user acted.
   */
  resolve: (id: string) => void
  /** Drop everything about the open project. Used when switching projects: a new workspace inherits nothing of it. */
  clear: () => void
}

// Each expiring entry owns its own removal timer.
//
// The lane used to schedule one timer at the soonest expiry and re-read on
// fire. That looked economical and was wrong: firing did not change `items`,
// so the effect never re-armed and only the FIRST of several notices ever
// expired. Per-entry timers cannot chain-fail, and they keep the store - not
// the component - the authority on what is still live.
const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Removing an id that is not present must return the SAME state object.
 *
 * Callers resolve unconditionally - "whatever I might have raised, it no longer
 * applies" is the honest way to write those effects, and they run on every
 * render pass. Rebuilding `items` with filter() each time produced a new array
 * even when nothing was removed, so zustand notified every subscriber. During
 * mount that extra render lands inside React Flow's fitView window and shifts
 * the camera a few pixels - which is how a "no-op" cleanup call ended up
 * changing what the canvas looked like.
 */
function removeById(state: { items: Interruption[] }, id: string) {
  if (!state.items.some(item => item.id === id)) return state
  return { items: state.items.filter(item => item.id !== id) }
}

function cancelExpiry(id: string) {
  const timer = expiryTimers.get(id)
  if (timer !== undefined) {
    clearTimeout(timer)
    expiryTimers.delete(id)
  }
}

export const useInterruptionStore = create<InterruptionState>((set, get) => ({
  items: [],

  raise: (item) => {
    cancelExpiry(item.id)
    if (item.expiresAt !== undefined) {
      const delay = Math.max(item.expiresAt - Date.now(), 0)
      expiryTimers.set(item.id, setTimeout(() => {
        expiryTimers.delete(item.id)
        get().resolve(item.id)
      }, delay))
    }
    set(state => ({
      items: [...state.items.filter(existing => existing.id !== item.id), item],
    }))
  },

  dismiss: (id) => {
    cancelExpiry(id)
    set(state => removeById(state, id))
  },

  resolve: (id) => {
    cancelExpiry(id)
    set(state => removeById(state, id))
  },

  clear: () => {
    const { items } = get()
    for (const item of items) if (!item.everywhere) cancelExpiry(item.id)
    if (items.some(item => !item.everywhere)) set({ items: items.filter(item => item.everywhere) })
  },
}))

// ─── Raising helpers ────────────────────────────────────────────────────────
// Call sites are usually a catch block, and a catch block should not have to
// think about kinds, timestamps, or TTLs to be honest about what happened.

/**
 * Something broke and the user needs to know. `cause` is whatever was caught;
 * it is put in plain words here (plainReason), so no call site shows a raw
 * error.
 *
 * One action that failed is over once it has been seen, so its notice goes by
 * itself after enough time on screen. One with a way out, or `standing` (it
 * still holds), stays until it is resolved or dismissed.
 */
export function raiseFailure(
  id: string,
  title: string,
  cause?: unknown,
  actions?: InterruptionAction[],
  { standing = false }: { standing?: boolean } = {},
) {
  useInterruptionStore.getState().raise({
    id, kind: 'failure', title, body: plainReason(cause), actions,
    createdAt: Date.now(),
    ...(standing || actions?.length ? {} : { seenForMs: FAILURE_SEEN_MS }),
  })
}

/**
 * A plain answer to what was just pressed, when nothing was done and nothing
 * went wrong. It never reads as a confirmation, and goes like one.
 */
export function raiseInfo(id: string, title: string, body?: string) {
  const now = Date.now()
  useInterruptionStore.getState().raise({
    id, kind: 'info', title, body, createdAt: now,
    // More to read takes longer to read.
    expiresAt: now + (body ? NOTICE_TTL_MS * 2.5 : NOTICE_TTL_MS),
  })
}

/**
 * An offer to act. Valuable, never urgent, always dismissible.
 *
 * `onDismiss` is how an invitation makes "not now" mean something durable -
 * see Interruption.onDismiss. Pass it rather than adding a second button that
 * duplicates the × sitting right beside it.
 */
export function raiseInvitation(
  id: string,
  title: string,
  body?: string,
  actions?: InterruptionAction[],
  onDismiss?: () => void | Promise<void>,
  dismissHint?: string,
) {
  useInterruptionStore.getState().raise({
    id, kind: 'invitation', title, body, actions, onDismiss, dismissHint,
    createdAt: Date.now(),
  })
}

/**
 * Confirmation that something worked. Removes itself; one with an action
 * (Undo) stays long enough to reach for it.
 */
export function raiseNotice(id: string, title: string, body?: string, actions?: InterruptionAction[]) {
  const now = Date.now()
  useInterruptionStore.getState().raise({
    id, kind: 'notice', title, body, actions,
    createdAt: now,
    expiresAt: now + (actions?.length ? NOTICE_TTL_MS * 2.5 : NOTICE_TTL_MS),
  })
}

/** Work is blocked until the user answers. Never dismissible; see isDismissible. */
export function raiseDecision(
  id: string,
  title: string,
  body: string | undefined,
  actions: InterruptionAction[],
  more: Pick<Interruption, 'agent' | 'code' | 'open'> & { createdAt?: number } = {},
) {
  useInterruptionStore.getState().raise({
    id, kind: 'decision', title, body, actions,
    createdAt: Date.now(), ...more,
  })
}

export function resolveInterruption(id: string) {
  useInterruptionStore.getState().resolve(id)
}
