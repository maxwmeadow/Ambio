import React from 'react'
import { EdgeText, type EdgeProps, getSmoothStepPath, useStore } from '@xyflow/react'
import { ClippedDashedEdge } from './ClippedDashedEdge'
import { sheetRelationshipInk, type SheetRelationshipRoute } from './sheetRelationshipGeometry'

function SheetRelationship({ id, route, style }: { id: string; route: SheetRelationshipRoute | null; style?: React.CSSProperties }) {
  // Subscribe only to zoom; panning leaves the route and its ink untouched.
  const zoom = useStore(state => state.transform[2])
  if (!route || route.points.length < 2) return null
  const ink = sheetRelationshipInk(route, zoom)
  const stroke = String(style?.stroke ?? 'var(--accent)')
  const first = route.points[0]
  return <>
    <ClippedDashedEdge id={id} path={route.path} interactionWidth={ink.interactionWidth} cornerRadius={Math.min(5 / zoom, route.cornerRadius ?? 5 / zoom)} terminalReserve={ink.arrowLength} haloWidth={3.5 / zoom}
      style={{ ...style, vectorEffect: undefined, stroke, strokeWidth: ink.strokeWidth, strokeDasharray: ink.dash, strokeLinecap: 'round', strokeLinejoin: 'round' }} />
    <circle className="ambio-sheet-relationship-source" cx={first.x} cy={first.y} r={2 / zoom} fill="var(--bg-surface)" stroke={stroke} strokeWidth={ink.strokeWidth} style={{ opacity: style?.opacity }} pointerEvents="none" />
    <path className="ambio-sheet-relationship-arrow" d={ink.arrow} fill={stroke} stroke="var(--bg-surface)" strokeWidth={1.5 / zoom} strokeLinejoin="round" style={{ opacity: style?.opacity, paintOrder: 'stroke fill' }} pointerEvents="none" />
  </>
}

/**
 * Hard-corner stepped edge that respects the actual source and target faces.
 * Static diagram edges and transient living flows share the path primitive,
 * while living flows add their one-shot travelling pulse.
 */
export function OrthogonalEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  style,
  data,
  label,
  labelStyle,
  labelShowBg,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
}: EdgeProps) {
  if (data?.sheetRelationship) return <SheetRelationship id={id} route={data.sheetRoute as SheetRelationshipRoute | null} style={style} />
  const [pathD, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 0,
    offset: 18,
  })

  const isTraced = !!(data as any)?.isTraced
  const isSliced = !!(data as any)?.sliced
  const stroke = isSliced
    ? '#a855f7'
    : isTraced
      ? 'var(--trace-color)'
      // A static edge may carry its own colour (a sheet's proposed relationship).
      : String(style?.stroke ?? 'var(--border)')

  return (
    <>
      {!isTraced && !isSliced && style?.strokeDasharray ? <ClippedDashedEdge
        id={id} path={pathD} markerEnd={markerEnd}
        style={{ ...style, stroke, transition: 'stroke 0.2s ease, stroke-width 0.2s ease' }} /> : <>
      <path
        id={id}
        d={pathD}
        className="react-flow__edge-path"
        fill="none"
        markerEnd={markerEnd}
        strokeWidth={isTraced || isSliced ? 2 : 1}
        strokeDasharray={isTraced ? '8 4' : undefined}
        style={{
          ...style,
          stroke,
          animation: isTraced ? 'traceFlow 0.6s steps(12) infinite' : undefined,
          filter: isTraced ? 'drop-shadow(0 0 4px var(--trace-color))' : undefined,
          transition: 'stroke 0.2s ease, stroke-width 0.2s ease',
        }}
      />
      <path
        d={pathD}
        className="react-flow__edge-interaction"
        fill="none"
        stroke="transparent"
        strokeWidth={12}
        style={{ cursor: 'pointer' }}
      />
      </>}
      {label != null && (
        <EdgeText
          x={labelX}
          y={labelY}
          label={label}
          labelStyle={labelStyle}
          labelShowBg={labelShowBg}
          labelBgStyle={labelBgStyle}
          labelBgPadding={labelBgPadding}
          labelBgBorderRadius={labelBgBorderRadius}
        />
      )}
    </>
  )
}
