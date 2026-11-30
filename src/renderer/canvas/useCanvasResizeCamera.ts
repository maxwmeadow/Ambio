import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import { useReactFlow } from '@xyflow/react'

/** Keep the map point at the horizontal center as workbench space changes. */
export function useCanvasResizeCamera(
  canvasRef: RefObject<HTMLDivElement>,
  enabled: boolean,
  shiftSavedViewport: (dx: number) => void,
) {
  const { getViewport, setViewport } = useReactFlow()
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

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!enabled || !canvas) return

    let appliedWidth = canvas.getBoundingClientRect().width
    let measuredWidth = appliedWidth
    const apply = () => {
      // An immediate setViewport would interrupt React Flow's active flight.
      // Apply the accumulated shift once that move or gesture finishes.
      if (moving.current || measuredWidth === appliedWidth) return
      const dx = (measuredWidth - appliedWidth) / 2
      appliedWidth = measuredWidth
      shiftSavedViewport(dx)
      const viewport = getViewport()
      applyingResize.current = true
      void setViewport({ ...viewport, x: viewport.x + dx })
      applyingResize.current = false
    }
    applyPendingResize.current = apply

    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width
      if (width <= 0) return
      if (appliedWidth <= 0) appliedWidth = width
      measuredWidth = width
      apply()
    })
    observer.observe(canvas)
    return () => {
      observer.disconnect()
      applyPendingResize.current = null
    }
  }, [canvasRef, enabled, getViewport, setViewport, shiftSavedViewport])

  return { handlers: enabled ? { onMoveStart, onMoveEnd } : undefined, applyingResize }
}
