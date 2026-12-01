/**
 * Which agent cursors have reached where they were going. The cursor layer
 * says so as each one lands (AgentCursorLayer), and the graph store holds a
 * file's or system's change until the cursor working on it gets there, so a
 * change appears where the agent is (DECISIONS 2026-11-30).
 */

const arrived = new Map<string, string>()
/** When the layer last moved each cursor: a cursor nothing draws (Code in front) stops counting as travelling. */
const movedAt = new Map<string, number>()
const listeners = new Set<() => void>()

/** The key of a set of targets, order aside. */
export const targetsKey = (targets: readonly string[]) => [...targets].sort().join('\u0000')

export function markCursorArrived(cursorId: string, targets: readonly string[]): void {
  const key = targetsKey(targets)
  if (arrived.get(cursorId) === key) return
  arrived.set(cursorId, key)
  for (const listener of listeners) listener()
}

export function markCursorMoving(cursorId: string): void {
  arrived.delete(cursorId)
  movedAt.set(cursorId, Date.now())
}

/** When the cursor layer last drew a frame at all. */
let frameAt = 0

export function markLayerFrame(now = Date.now()): void {
  frameAt = now
}

/**
 * Whether the layer has drawn a frame lately. While it has not (the map
 * preparing a scene, the window hidden), a cursor's journey is paused, not
 * over: what it brings waits for it rather than appearing without it.
 */
export function layerDrawing(now = Date.now()): boolean {
  return now - frameAt < 250
}

/** Whether the layer is drawing this cursor in flight right now. */
export function cursorInFlight(cursorId: string, now = Date.now()): boolean {
  return now - (movedAt.get(cursorId) ?? 0) < 250
}

/** Whether the cursor is resting on exactly these targets. */
export function cursorArrived(cursorId: string, targets: readonly string[]): boolean {
  return arrived.get(cursorId) === targetsKey(targets)
}

/**
 * A cursor busy showing what it landed on (its card folding open, held, and
 * folding shut): its timeline waits, so the next move starts only once the
 * card is closed. `ms` caps the wait, in case the layer goes away mid-way.
 */
const presenting = new Map<string, number>()

export function holdCursor(cursorId: string, ms: number): void {
  presenting.set(cursorId, Date.now() + ms)
}

export function releaseCursor(cursorId: string): void {
  if (!presenting.delete(cursorId)) return
  for (const listener of listeners) listener()
}

export function cursorPresenting(cursorId: string, now = Date.now()): boolean {
  const until = presenting.get(cursorId)
  return until !== undefined && now < until
}

export function onCursorArrival(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
