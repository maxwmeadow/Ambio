import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { useReactFlow, useStoreApi } from '@xyflow/react'
import { endInterruptedFlights } from './cameraFlights'

/** Keep the map point at the horizontal center as workbench space changes. */
export function useCanvasResizeCamera(
  canvasRef: RefObject<HTMLDivElement>,
  enabled: boolean,
  shiftSavedViewport: (dx: number) => void,
) {
  const { getViewport, setViewport } = useReactFlow()
  const flowStore = useStoreApi()
  const moving = useRef(false)
  const applyingResize = useRef(false)
  const applyPendingResize = useRef<(() => void) | null>(null)

  const onMoveStart = useCallback(() => {
    if (!applyingResize.current) moving.current = true
  }, [])
  const onMoveEnd = useCallback(() => {
    moving.current = false
    applyPendingResize.current?.()
  }, [])

  useLayoutEffect(() => endInterruptedFlights(flowStore), [flowStore])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!enabled || !canvas) return

    let appliedWidth = canvas.getBoundingClientRect().width
    let measuredWidth = appliedWidth
    let frame = 0
    const apply = () => {
      // An immediate setViewport would interrupt React Flow's active flight.
      // Apply the accumulated shift once that move or gesture finishes. An
      // animated fit only says it started on the next frame, so a width
      // change waits two frames first: one landing between a fit's call and
      // its start would otherwise cut the fit off before it ever finished.
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0
          applyNow()
        })
      })
    }
    const applyNow = () => {
      // An animated fit in flight (React Flow holds its resolver until the
      // fit lands): a viewport change now would cut it off. The shift waits
      // for it (see the subscription).
      if (moving.current || flowStore.getState().fitViewResolver || measuredWidth === appliedWidth) return
      const dx = (measuredWidth - appliedWidth) / 2
      appliedWidth = measuredWidth
      shiftSavedViewport(dx)
      const viewport = getViewport()
      applyingResize.current = true
      void setViewport({ ...viewport, x: viewport.x + dx })
      applyingResize.current = false
    }
    applyPendingResize.current = applyNow

    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      if (width <= 0) return
      if (appliedWidth <= 0) appliedWidth = width
      measuredWidth = width
      apply()
    })
    observer.observe(canvas)
    // A fit that finishes applies any width change that waited for it.
    const stopWatchingFits = flowStore.subscribe((state, previous) => {
      if (previous.fitViewResolver && !state.fitViewResolver) apply()
    })
    return () => {
      stopWatchingFits()
      observer.disconnect()
      cancelAnimationFrame(frame)
      applyPendingResize.current = null
    }
  }, [canvasRef, enabled, flowStore, getViewport, setViewport, shiftSavedViewport])

  return { handlers: enabled ? { onMoveStart, onMoveEnd } : undefined, applyingResize }
}
