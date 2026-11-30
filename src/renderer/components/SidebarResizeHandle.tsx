import { useRef } from 'react'

export interface SidebarResize {
  width: number
  min: number
  max: number
  onResize: (width: number, snap?: boolean) => void
}

export function SidebarResizeHandle({ label, width, min, max, onResize }: SidebarResize & { label: string }) {
  const drag = useRef<{ pointerId: number; x: number; width: number }>()
  return <div className="ambio-workbench-sidebar__resize" role="separator" aria-label={label}
    aria-orientation="vertical" aria-valuenow={width} aria-valuemin={min} aria-valuemax={max}
    title="Drag to resize" tabIndex={0}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { pointerId: event.pointerId, x: event.clientX, width }
    }}
    onPointerMove={event => {
      const start = drag.current
      if (start?.pointerId === event.pointerId) onResize(start.width + start.x - event.clientX, true)
    }}
    onLostPointerCapture={event => {
      if (drag.current?.pointerId === event.pointerId) drag.current = undefined
    }}
    onKeyDown={event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      onResize(width + (event.key === 'ArrowLeft' ? 32 : -32))
    }}
    onDoubleClick={() => onResize(560)} />
}
