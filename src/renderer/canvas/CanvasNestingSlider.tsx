import React, { memo } from 'react'
import { Panel } from '@xyflow/react'

export const CanvasNestingSlider = memo(function CanvasNestingSlider({ depth, maxDepth, onChange }: {
  depth?: number
  maxDepth: number
  onChange: (depth: number | undefined) => void
}) {
  const level = depth === undefined ? -1 : Math.min(depth, maxDepth)
  const valueText = level === -1 ? 'Auto (follow zoom)' : level === 0 ? 'Level 0 (top level)' : `Level ${level}`
  return <Panel position="top-right" className="ambio-canvas-nesting nopan nodrag nowheel" data-auto={level === -1}
    style={{ height: Math.max(100, 36 + (maxDepth + 1) * 5) }}>
    <span className="ambio-canvas-nesting__label" aria-hidden="true">Depth</span>
    <div className="ambio-canvas-nesting__fader">
      <div className="ambio-canvas-nesting__ticks" aria-hidden="true">
        {Array.from({ length: maxDepth + 2 }, (_, index) => <span key={index} data-active={index === level + 1} />)}
      </div>
      <input type="range" min={-1} max={maxDepth} step={1} value={level}
        aria-label="Canvas nesting depth" aria-orientation="vertical" aria-valuetext={valueText}
        title={`Canvas nesting depth: ${valueText}`}
        onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          const next = Math.max(-1, Math.min(maxDepth, level + (event.key === 'ArrowDown' ? 1 : -1)))
          if (next !== level) onChange(next < 0 ? undefined : next)
        }}
        onChange={event => {
          const next = event.currentTarget.valueAsNumber
          onChange(next < 0 ? undefined : next)
        }} />
    </div>
    <span className="ambio-canvas-nesting__value" aria-hidden="true">{level === -1 ? 'AUTO' : `L${level}`}</span>
  </Panel>
})
