import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Panel, useStore } from '@xyflow/react'
import { emitCommand } from '../app/commands'
import { CANVAS_MINIMAP_HEIGHT, minimapWidth } from './minimapGeometry'

const AUTO_DEPTH = -1
const TICK_SPACING = 17
const FIT_SIZE = 26
const CONTROL_GAP = 2
const RULER_HEIGHT = CANVAS_MINIMAP_HEIGHT - FIT_SIZE - CONTROL_GAP
const RULER_INSET = 10
const FAST_DRAG_SPEED = 0.5
const DEPTH_KEY_OFFSETS: Readonly<Record<string, number>> = {
  ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, PageDown: 5, PageUp: -5,
}

type SliderPointer = React.PointerEvent<HTMLInputElement>

interface DepthDrag {
  pointerId: number
  startY: number
  y: number
  time: number
  velocity: number
  moved: boolean
  fast: boolean
}

interface DepthProps {
  depth?: number
  maxDepth: number
  onDepthChange: (depth: number | undefined) => void
}

function DepthRuler({ depth, maxDepth, onDepthChange }: DepthProps) {
  const locked = maxDepth <= 0
  const maxSelectable = locked ? AUTO_DEPTH : maxDepth
  const level = locked ? AUTO_DEPTH : Math.min(depth ?? AUTO_DEPTH, maxDepth)
  const travel = RULER_HEIGHT - RULER_INSET * 2
  const spacing = Math.max(TICK_SPACING, travel / Math.max(1, maxDepth - AUTO_DEPTH))
  // Scroll only while the ruler can fill the window. Near either end, the
  // ruler stops and the badge covers the remaining distance to the endpoint.
  const badgeY = (value: number) => Math.max(
    RULER_HEIGHT - RULER_INSET - (Math.max(0, maxDepth) - value) * spacing,
    Math.min(RULER_HEIGHT / 2, RULER_INSET + (value - AUTO_DEPTH) * spacing),
  )
  const ruler = useRef<HTMLDivElement>(null)
  const drag = useRef<DepthDrag | null>(null)
  const currentLevel = useRef(depth ?? AUTO_DEPTH)
  const currentPosition = useRef(level)
  const frame = useRef(0)
  const wheelTimer = useRef(0)
  const [position, setPosition] = useState(level)
  const [dragging, setDragging] = useState(false)
  const clamp = (next: number) => Math.max(AUTO_DEPTH, Math.min(maxSelectable, next))
  const paint = (next: number) => {
    currentPosition.current = next
    setPosition(next)
  }
  const choose = (next: number) => {
    if (locked || next === currentLevel.current) return
    currentLevel.current = next
    onDepthChange(next === AUTO_DEPTH ? undefined : next)
  }
  const stopMotion = () => {
    cancelAnimationFrame(frame.current)
    window.clearTimeout(wheelTimer.current)
    wheelTimer.current = 0
  }

  const settle = (target: number, coasting = false) => {
    stopMotion()
    const next = Math.round(clamp(target))
    const from = currentPosition.current
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || next === from) {
      choose(next)
      paint(next)
      return
    }
    if (!coasting) choose(next)
    const started = performance.now()
    const duration = coasting ? 360 : 200
    const advance = (time: number) => {
      const fraction = Math.min(1, (time - started) / duration)
      paint(from + (next - from) * (1 - (1 - fraction) ** 3))
      if (fraction < 1) frame.current = requestAnimationFrame(advance)
      else if (coasting) choose(next)
    }
    frame.current = requestAnimationFrame(advance)
  }

  useLayoutEffect(() => {
    // Acknowledge a depth chosen here without interrupting its animation.
    const chosen = depth ?? AUTO_DEPTH
    if (chosen === currentLevel.current) return
    stopMotion()
    currentLevel.current = chosen
    paint(level)
  }, [depth, level])
  useLayoutEffect(() => {
    stopMotion()
    if (locked) {
      drag.current = null
      setDragging(false)
    }
    paint(level)
    return stopMotion
  }, [maxDepth, locked])

  const beginDrag = (event: SliderPointer) => {
    if (locked || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    stopMotion()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = {
      pointerId: event.pointerId, startY: event.clientY, y: event.clientY,
      time: event.timeStamp, velocity: 0, moved: false, fast: false,
    }
    setDragging(true)
  }
  const moveDrag = (event: SliderPointer) => {
    const gesture = drag.current
    if (gesture?.pointerId !== event.pointerId) return
    const distance = gesture.y - event.clientY
    if (!gesture.moved && Math.abs(distance) < 3) return
    const time = event.timeStamp
    const speed = distance / Math.max(8, time - gesture.time)
    gesture.velocity = gesture.velocity * 0.35 + speed * 0.65
    gesture.fast ||= Math.abs(event.clientY - gesture.startY) > spacing * 1.5 &&
      Math.abs(gesture.velocity) > FAST_DRAG_SPEED
    gesture.moved = true
    gesture.y = event.clientY
    gesture.time = time
    const gain = gesture.fast ? 1 + Math.min(3, Math.max(0, Math.abs(gesture.velocity) - FAST_DRAG_SPEED) * 2.5) : 1
    const next = clamp(currentPosition.current + distance * gain / spacing)
    paint(next)
    if (!gesture.fast) choose(Math.round(next))
  }
  const finishDrag = (event: SliderPointer, cancelled = false) => {
    const gesture = drag.current
    if (gesture?.pointerId !== event.pointerId) return
    drag.current = null
    setDragging(false)
    if (cancelled) { settle(currentLevel.current); return }
    if (!gesture.moved) {
      const rect = event.currentTarget.getBoundingClientRect()
      const position = currentPosition.current
      settle(position + (event.clientY - rect.top - badgeY(position)) / spacing)
      return
    }
    const coast = gesture.fast && event.timeStamp - gesture.time < 100 && Math.abs(gesture.velocity) > FAST_DRAG_SPEED &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
      ? Math.max(-14, Math.min(14, gesture.velocity * 6))
      : 0
    settle(currentPosition.current + coast, coast !== 0)
  }

  const handleWheel = useRef<(event: WheelEvent) => void>()
  handleWheel.current = event => {
    if (locked || event.ctrlKey || !event.deltaY || drag.current) return
    event.preventDefault()
    // Mouse detents can arrive as line deltas or large pixel deltas scaled
    // by the display. Small trackpad deltas accumulate before snapping.
    if (event.deltaMode !== 0 || Math.abs(event.deltaY) >= 80) {
      settle(clamp(currentLevel.current) + Math.sign(event.deltaY))
      return
    }
    cancelAnimationFrame(frame.current)
    const from = wheelTimer.current ? currentPosition.current : level
    paint(clamp(from + event.deltaY / 24))
    window.clearTimeout(wheelTimer.current)
    wheelTimer.current = window.setTimeout(() => settle(currentPosition.current), 110)
  }
  useEffect(() => {
    const element = ruler.current
    const wheel = (event: WheelEvent) => handleWheel.current?.(event)
    element?.addEventListener('wheel', wheel, { passive: false })
    return () => element?.removeEventListener('wheel', wheel)
  }, [])

  const valueText = level === AUTO_DEPTH ? 'Auto (follow zoom)' : level === 0 ? 'Level 0 (top level)' : 'Level ' + level
  const titleText = locked ? 'Auto (no nested levels)' : valueText
  const shownPosition = locked ? AUTO_DEPTH : position
  const base = Math.floor(shownPosition)
  const preview = Math.round(shownPosition)
  // Recycle the same seven marks regardless of how deep the loaded map gets.
  return <div ref={ruler} className="ambio-canvas-view__fader" data-dragging={dragging} data-locked={locked}
    title={locked ? titleText : undefined}
    style={{ '--depth-badge-y': badgeY(shownPosition) + 'px' } as React.CSSProperties}>
    <div className="ambio-canvas-view__rail" aria-hidden="true">
      {Array.from({ length: 7 }, (_, index) => {
        const tick = base + index - 3
        return <span key={index} className="ambio-canvas-view__tick" hidden={tick < AUTO_DEPTH || tick > maxSelectable}
          style={{ transform: 'translateY(' + (tick - shownPosition) * spacing + 'px)' }} />
      })}
    </div>
    <span className="ambio-canvas-view__thumb" aria-hidden="true" data-auto={preview === AUTO_DEPTH}>
      {preview === AUTO_DEPTH ? 'Auto' : 'L' + preview}
    </span>
    <input type="range" min={AUTO_DEPTH} max={maxSelectable} step={1} value={level} disabled={locked}
      aria-label="Canvas nesting depth" aria-orientation="vertical" aria-valuetext={valueText}
      title={titleText}
      onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={event => finishDrag(event)}
      onPointerCancel={event => finishDrag(event, true)} onLostPointerCapture={event => finishDrag(event, true)}
      onKeyDown={event => {
        if (locked) return
        const offset = DEPTH_KEY_OFFSETS[event.key]
        const next = event.key === 'Home' ? AUTO_DEPTH : event.key === 'End' ? maxDepth : clamp(currentLevel.current) + offset
        if (event.key !== 'Home' && event.key !== 'End' && !offset) return
        event.preventDefault()
        settle(next)
      }}
      onChange={event => { if (!locked) settle(event.currentTarget.valueAsNumber) }} />
  </div>
}

export const CanvasViewControls = memo(function CanvasViewControls({ depth, maxDepth, onDepthChange }: DepthProps) {
  const besideMinimap = useStore(minimapWidth) + 8
  return <Panel position="top-right" className="ambio-canvas-view nopan nodrag nowheel"
    role="group" aria-label="Canvas view"
    style={{ height: CANVAS_MINIMAP_HEIGHT, right: besideMinimap, gap: CONTROL_GAP }}>
    <DepthRuler depth={depth} maxDepth={maxDepth} onDepthChange={onDepthChange} />
    <button type="button" className="ambio-canvas-view__fit" aria-label="Fit view" title="Fit map to window"
      style={{ height: FIT_SIZE }} onClick={() => emitCommand('view.fitView')}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>
      </svg>
    </button>
  </Panel>
})
