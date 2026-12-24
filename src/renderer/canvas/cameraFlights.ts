import type { useStoreApi } from '@xyflow/react'

type FlowStore = ReturnType<typeof useStoreApi>
type SetViewport = (viewport: { x: number; y: number; zoom: number }, options?: { duration?: number }) => Promise<unknown>

/** How long past its own duration a flight may take to say it ended. */
const FLIGHT_GRACE_MS = 100

/** After a stall the last frame is still to draw when the time is up: let it, so the camera is at rest. */
const nextFrames = (then: () => void) => typeof requestAnimationFrame === 'undefined' ? then()
  : void requestAnimationFrame(() => requestAnimationFrame(then))

/**
 * React Flow reports an animated camera move only when it runs to its end. One
 * cut short, by a wheel turn or another move, never does: the fit that asked
 * for it stays in flight for good, and whatever waits for the camera to rest
 * waits with it. Here a move is over once its time is up, or once the move
 * that replaced it is over.
 */
export function endingFlights(setViewport: SetViewport): SetViewport {
  let latest: Promise<unknown> | undefined
  return async (viewport, options) => {
    const moved = setViewport(viewport, options)
    const duration = options?.duration ?? 0
    if (duration <= 0) return moved
    let timer: ReturnType<typeof setTimeout>
    const flight = Promise.race([moved, new Promise<void>(resolve => { timer = setTimeout(() => nextFrames(resolve), duration + FLIGHT_GRACE_MS) })])
      .finally(() => clearTimeout(timer))
    latest = flight
    await flight
    while (latest !== flight) {
      const newer: Promise<unknown> = latest
      await newer
      if (latest === newer) break
    }
    return viewport
  }
}

/** Ends interrupted flights on this surface, for each camera it makes. */
export function endInterruptedFlights(store: FlowStore): () => void {
  let camera: unknown
  const wrap = () => {
    const { panZoom } = store.getState()
    if (!panZoom || panZoom === camera) return
    camera = panZoom
    panZoom.setViewport = endingFlights(panZoom.setViewport as SetViewport) as typeof panZoom.setViewport
  }
  wrap()
  return store.subscribe(wrap)
}
