import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const SNAP_DISTANCE = 12
const SNAP_RELEASE_DISTANCE = 24

export interface SidebarResize {
  width: number
  min: number
  max: number
  snapPoints: { x: number; width: number; label: string }[]
  onResize: (width: number) => void
}

export function SidebarResizeHandle({ label, width, min, max, snapPoints, onResize }: SidebarResize & { label: string }) {
  const drag = useRef<{ pointerId: number; x: number; width: number; snappedAt?: number }>()
  const [preview, setPreview] = useState<number | 'free' | null>(null)

  return <>
    <div className="ambio-workbench-sidebar__resize" role="separator" aria-label={label}
      aria-orientation="vertical" aria-valuenow={width} aria-valuemin={min} aria-valuemax={max}
      title="Drag to resize" tabIndex={0}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { pointerId: event.pointerId, x: event.clientX, width }
        setPreview('free')
      }}
      onPointerMove={event => {
        const start = drag.current
        if (start?.pointerId !== event.pointerId) return
        const proposed = start.width + start.x - event.clientX
        const snap = snapPoints.find(point => {
          const distance = point.x === start.snappedAt ? SNAP_RELEASE_DISTANCE : SNAP_DISTANCE
          return Math.abs(point.width - proposed) <= distance
        })
        start.snappedAt = snap?.x
        setPreview(snap?.x ?? 'free')
        onResize(snap?.width ?? proposed)
      }}
      onLostPointerCapture={event => {
        if (drag.current?.pointerId !== event.pointerId) return
        drag.current = undefined
        setPreview(null)
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        onResize(width + (event.key === 'ArrowLeft' ? 32 : -32))
      }}
      onDoubleClick={() => onResize(560)} />
    {preview !== null && createPortal(
      <div className="ambio-sidebar-snap-guides">
        {snapPoints.map(point => <div key={point.label} className="ambio-sidebar-snap-guide"
          style={{ left: point.x }} data-snapped={preview === point.x || undefined} aria-hidden="true">
          <span>{point.label}</span>
        </div>)}
        {snapPoints.length === 0 && <div className="ambio-sidebar-snap-guide__hint" role="status">
          Narrow the other sidebar to reach a snap point.
        </div>}
      </div>, document.body,
    )}
  </>
}
