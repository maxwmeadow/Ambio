import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Panel, useStore, useStoreApi, type SetViewport } from '@xyflow/react'
import { useShallow } from 'zustand/react/shallow'
import { CANVAS_MINIMAP_HEIGHT, minimapScene, minimapView, minimapWidth, type MinimapRect } from './minimapGeometry'
import { nextWheelZoomTarget } from './viewportMath'
import { canvasHue } from './canvasInk'

const KEY_PAN: Partial<Record<string, [number, number]>> = {
  ArrowLeft: [-0.2, 0], ArrowRight: [0.2, 0], ArrowUp: [0, -0.2], ArrowDown: [0, 0.2],
}
const WHEEL_GESTURE_GAP_MS = 220
const MINIMAP_HINT = 'Click to center the map. Drag or use the arrow keys to pan. Scroll to zoom.'

interface MinimapDrag {
  pointerId: number
  inverse: DOMMatrix
  startX: number
  startY: number
  offsetX: number
  offsetY: number
  moved: boolean
}

const Marks = React.memo(function Marks({ rects }: { rects: MinimapRect[] }) {
  return <>{rects.map(rect => <rect key={rect.id}
    className={`react-flow__minimap-node${rect.selected ? ' selected' : ''}`}
    x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx={5} ry={5}
    style={{ fill: canvasHue(rect.color) }} shapeRendering="crispEdges" />)}</>
})

/** The canvas's minimap, with one store subscription for the surface.
 * The upstream MiniMap creates a subscribed component even for every hidden
 * node. Keep its geometry while materializing only admitted marks. */
export function CanvasMiniMap({ setViewport }: { setViewport: SetViewport }) {
  const store = useStoreApi()
  const panel = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const drag = useRef<MinimapDrag | null>(null)
  const wheelAnchor = useRef<{ clientX: number; clientY: number; time: number; point: DOMPoint }>()
  const [dragView, setDragView] = useState<ReturnType<typeof minimapView> | null>(null)
  const { nodes, transform, width, height, label } = useStore(useShallow(state => ({
    nodes: state.nodes, transform: state.transform, width: state.width, height: state.height,
    label: state.ariaLabelConfig['minimap.ariaLabel'],
  })))
  const scene = useMemo(() => minimapScene(nodes, id => {
    const node = store.getState().nodeLookup.get(id)
    if (!node) return
    return { ...node.internals.positionAbsolute,
      width: node.measured.width ?? node.width ?? node.initialWidth ?? 0,
      height: node.measured.height ?? node.height ?? node.initialHeight ?? 0 }
  }), [nodes, store])
  const z = Math.max(.0001, transform[2])
  const viewport = { x: -transform[0] / z, y: -transform[1] / z, width: width / z, height: height / z }
  const view = dragView ?? minimapView(scene.bounds, viewport, minimapWidth({ width, height }))

  const moveCamera = useCallback((x: number, y: number, zoom: number) => {
    panel.current?.dispatchEvent(new Event('ambio:camera-navigation', { bubbles: true }))
    void setViewport({ x, y, zoom })
  }, [setViewport])

  const centerCamera = useCallback((point: DOMPoint, zoom: number) => {
    const { width, height } = store.getState()
    moveCamera(width / 2 - point.x * zoom, height / 2 - point.y * zoom, zoom)
  }, [moveCamera, store])

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current || !event.isPrimary || event.button !== 0) return
    const inverse = svg.current?.getScreenCTM()?.inverse()
    if (!inverse) return
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse)
    const inside = point.x >= viewport.x && point.x <= viewport.x + viewport.width &&
      point.y >= viewport.y && point.y <= viewport.y + viewport.height

    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    wheelAnchor.current = undefined
    drag.current = {
      pointerId: event.pointerId, inverse, startX: event.clientX, startY: event.clientY,
      offsetX: inside ? viewport.x + viewport.width / 2 - point.x : 0,
      offsetY: inside ? viewport.y + viewport.height / 2 - point.y : 0,
      moved: false,
    }
    // The viewport contributes to the viewBox. Keep it and the minimap's shape
    // steady while the viewport moves so the map does not shift out from under
    // the pointer.
    setDragView(view)
  }

  const panFromPointer = (event: React.PointerEvent<HTMLDivElement>, release: boolean) => {
    const gesture = drag.current
    if (gesture?.pointerId !== event.pointerId) return
    gesture.moved ||= Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) >= 3
    if (!gesture.moved && !release) return
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(gesture.inverse)
    if (gesture.moved) {
      point.x += gesture.offsetX
      point.y += gesture.offsetY
    }
    centerCamera(point, store.getState().transform[2])
  }

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return
    drag.current = null
    setDragView(null)
  }

  useEffect(() => {
    const element = panel.current
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      if (!event.deltaY || drag.current) return
      const zoom = store.getState().transform[2]
      const nextZoom = nextWheelZoomTarget(zoom, event.deltaY)
      if (nextZoom === zoom) return

      // Recentering and semantic zoom can move the world under the pointer.
      // A wheel burst at a stationary pointer keeps its original target.
      const { clientX, clientY, timeStamp } = event
      const anchor = wheelAnchor.current
      if (anchor && anchor.clientX === clientX && anchor.clientY === clientY && timeStamp - anchor.time < WHEEL_GESTURE_GAP_MS) {
        anchor.time = timeStamp
        centerCamera(anchor.point, nextZoom)
        return
      }
      const inverse = svg.current?.getScreenCTM()?.inverse()
      if (!inverse) return
      const point = new DOMPoint(clientX, clientY).matrixTransform(inverse)
      wheelAnchor.current = { clientX, clientY, time: timeStamp, point }
      centerCamera(point, nextZoom)
    }
    element?.addEventListener('wheel', wheel, { passive: false })
    return () => element?.removeEventListener('wheel', wheel)
  }, [centerCamera, store])

  return <Panel ref={panel} position="top-right" className="react-flow__minimap ambio-canvas-minimap nopan nodrag nowheel"
    role="group" aria-label={label || 'Minimap'} aria-description={MINIMAP_HINT} title={MINIMAP_HINT} tabIndex={0}
    data-dragging={dragView ? 'true' : undefined}
    onPointerDown={beginDrag} onPointerMove={event => panFromPointer(event, false)}
    onPointerUp={event => { panFromPointer(event, true); finishDrag(event) }}
    onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}
    onKeyDown={event => {
      const direction = KEY_PAN[event.key]
      if (!direction || drag.current || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      event.stopPropagation()
      wheelAnchor.current = undefined
      const { transform: [x, y, zoom], width, height } = store.getState()
      moveCamera(x - width * direction[0], y - height * direction[1], zoom)
    }}
    style={{ width: view.panelWidth, height: CANVAS_MINIMAP_HEIGHT }}>
    <svg ref={svg} width={view.panelWidth} height={CANVAS_MINIMAP_HEIGHT} viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
      className="react-flow__minimap-svg" aria-hidden="true">
      <Marks rects={scene.rects} />
      <path className="react-flow__minimap-mask" fillRule="evenodd" pointerEvents="none"
        style={{ fill: 'rgba(49,62,58,0.38)' }}
        d={`M${view.x - view.offset},${view.y - view.offset}h${view.width + view.offset * 2}v${view.height + view.offset * 2}h${-view.width - view.offset * 2}z M${viewport.x},${viewport.y}h${viewport.width}v${viewport.height}h${-viewport.width}z`} />
    </svg>
  </Panel>
}
