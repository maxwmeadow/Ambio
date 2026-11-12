import React, { memo, useRef, useState } from 'react'
import { Panel } from '@xyflow/react'
import { emitCommand } from '../app/commands'

type SliderPointer = React.PointerEvent<HTMLInputElement>

interface DepthDrag {
  pointerId: number
  startY: number
  grabOffset: number | null
  level: number
  moved: boolean
}

export const CanvasViewControls = memo(function CanvasViewControls({ depth, maxDepth, onDepthChange }: {
  depth?: number
  maxDepth: number
  onDepthChange: (depth: number | undefined) => void
}) {
  const railRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLSpanElement>(null)
  const dragRef = useRef<DepthDrag | null>(null)
  const [dragPosition, setDragPosition] = useState<number | null>(null)
  const level = depth === undefined ? -1 : Math.min(depth, maxDepth)
  const valueText = level === -1 ? 'Auto (follow zoom)' : level === 0 ? 'Level 0 (top level)' : `Level ${level}`
  const stops = maxDepth + 1
  const position = dragPosition ?? (level + 1) / stops
  const hasDepth = maxDepth > 0

  const choose = (next: number) => onDepthChange(next === -1 ? undefined : next)
  const stepsAt = (y: number) => {
    const rail = railRef.current!.getBoundingClientRect()
    return stops * Math.max(0, Math.min(1, (y - rail.top) / Math.max(1, rail.height)))
  }

  const beginDrag = (event: SliderPointer) => {
    if (!event.isPrimary || event.button !== 0) return
    const thumb = thumbRef.current!.getBoundingClientRect()
    const onThumb = event.clientY >= thumb.top && event.clientY <= thumb.bottom &&
      event.clientX >= thumb.left && event.clientX <= thumb.right
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      grabOffset: onThumb ? event.clientY - (thumb.top + thumb.height / 2) : null,
      level,
      moved: false,
    }
  }
  const moveDrag = (event: SliderPointer) => {
    const drag = dragRef.current
    if (drag?.pointerId !== event.pointerId || (!drag.moved && Math.abs(event.clientY - drag.startY) < 3)) return
    drag.moved = true
    const steps = stepsAt(event.clientY - (drag.grabOffset ?? 0))
    const stop = Math.round(steps)
    // Pull gently near each detent. The thumb stays continuous while the
    // canvas receives just the discrete levels crossed by the gesture.
    const offset = steps - stop
    const pull = 0.55 * Math.max(0, 1 - Math.abs(offset) / 0.4)
    setDragPosition((steps - offset * pull) / stops)
    if (stop - 1 !== drag.level) {
      drag.level = stop - 1
      choose(drag.level)
    }
  }
  const clearDrag = (event: SliderPointer) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    setDragPosition(null)
  }
  const finishDrag = (event: SliderPointer) => {
    const drag = dragRef.current
    if (drag?.pointerId !== event.pointerId) return
    if (drag.moved || drag.grabOffset === null) {
      const next = Math.round(stepsAt(event.clientY - (drag.grabOffset ?? 0))) - 1
      if (next !== drag.level) choose(next)
    }
    clearDrag(event)
  }

  return <Panel position="top-right" className="ambio-canvas-view nopan nodrag nowheel"
    role="group" aria-label="Canvas view" data-has-depth={hasDepth}>
    {hasDepth && <>
      <span className="ambio-canvas-view__label" aria-hidden="true">Depth</span>
      <div className="ambio-canvas-view__fader" data-dragging={dragPosition !== null}
        style={{ height: Math.max(68, 20 + stops * 5) }}>
        <div className="ambio-canvas-view__rail" ref={railRef} aria-hidden="true"
          style={{ '--depth-position': `${position * 100}%` } as React.CSSProperties}>
          <div className="ambio-canvas-view__ticks">
            {Array.from({ length: stops + 1 }, (_, index) => <span key={index} data-active={index === level + 1} />)}
          </div>
          <div className="ambio-canvas-view__thumb-travel">
            <span className="ambio-canvas-view__thumb" ref={thumbRef} data-auto={level === -1}>
              {level === -1 ? 'Auto' : `L${level}`}
            </span>
          </div>
        </div>
        <input type="range" min={-1} max={maxDepth} step={1} value={level}
          aria-label="Canvas nesting depth" aria-orientation="vertical" aria-valuetext={valueText}
          title={valueText}
          onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={finishDrag}
          onPointerCancel={clearDrag} onLostPointerCapture={clearDrag}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            event.preventDefault()
            const next = Math.max(-1, Math.min(maxDepth, level + (event.key === 'ArrowDown' ? 1 : -1)))
            if (next !== level) choose(next)
          }}
          onChange={event => choose(event.currentTarget.valueAsNumber)} />
      </div>
    </>}
    <button type="button" className="ambio-canvas-view__fit" aria-label="Fit view" title="Fit map to window"
      onClick={() => emitCommand('view.fitView')}>
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>
      </svg>
      <span>Fit</span>
    </button>
  </Panel>
})
