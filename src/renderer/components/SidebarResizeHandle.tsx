import { useEffect, useRef } from 'react'

const SNAP_DISTANCE = 12
const SNAP_RELEASE_DISTANCE = 24

export interface SidebarResize {
  width: number
  min: number
  max: number
  besideMap?: boolean
  snapWidths: number[]
  onPreviewResize: (width: number) => number | undefined
  onResize: (width: number) => void
}

interface ResizeDrag {
  pointerId: number
  x: number
  width: number
  snappedWidth?: number
  pendingWidth?: number
  frame?: number
}

export function SidebarResizeHandle({ label, width, min, max, snapWidths, onPreviewResize, onResize, besideMap, rail }: SidebarResize & { label: string; rail?: boolean }) {
  const drag = useRef<ResizeDrag>()
  useEffect(() => () => {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame)
  }, [])

  const finish = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (start?.pointerId !== event.pointerId) return
    if (start.frame !== undefined) cancelAnimationFrame(start.frame)
    drag.current = undefined
    event.currentTarget.removeAttribute('data-snapped')
    if (start.pendingWidth !== undefined) {
      event.currentTarget.setAttribute('aria-valuenow', String(width))
      onResize(start.pendingWidth)
    }
  }

  return <div className="ambio-workbench-sidebar__resize" role="separator" aria-label={label}
      aria-orientation="vertical" aria-valuenow={width} aria-valuemin={min} aria-valuemax={max}
      title={rail ? 'Drag right to show the map' : 'Drag to resize'} tabIndex={rail ? -1 : 0} aria-hidden={rail || undefined}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointerId: event.pointerId, x: event.clientX, width }
      }}
      onPointerMove={event => {
        const start = drag.current
        if (start?.pointerId !== event.pointerId) return
        const proposed = start.width + start.x - event.clientX
        start.snappedWidth = snapWidths.find(target => {
          const distance = target === start.snappedWidth ? SNAP_RELEASE_DISTANCE : SNAP_DISTANCE
          return Math.abs(target - proposed) <= distance
        })
        start.pendingWidth = start.snappedWidth ?? proposed
        if (start.frame !== undefined) return
        const handle = event.currentTarget
        start.frame = requestAnimationFrame(() => {
          start.frame = undefined
          const next = onPreviewResize(start.pendingWidth!)
          if (next !== undefined && handle.getAttribute('aria-valuenow') !== String(next)) handle.setAttribute('aria-valuenow', String(next))
          handle.toggleAttribute('data-snapped', next !== undefined && next === start.snappedWidth)
        })
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDown={event => {
        if (besideMap && event.key === 'End') { event.preventDefault(); onResize(max); return }
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        onResize(width + (event.key === 'ArrowLeft' ? 32 : -32))
      }}
      onDoubleClick={() => onResize(560)} />
}
