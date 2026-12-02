import React from 'react'
import { getViewportForBounds, useReactFlow, useStore, useStoreApi, useViewport, type Node, type ReactFlowState } from '@xyflow/react'
import type { DbDependency, DbFile, DbSystem } from '../../shared/types'
import { infraLabel } from '../../shared/infraLabel'
import { absoluteRects, bodyRect, folderTabOf } from './folderAnchors.ts'
import type { LivingRect } from './livingEdgeGeometry.ts'
import { livingVisibilityIndex, type LivingVisibilityOptions } from './livingVisibility.ts'
import { infraLinks, type InfraLink } from './infraLinks.ts'
import { infraFramePadding } from './infraFraming.ts'
import { useGraphStore } from '../store/graphStore'

interface InfraSidebarLinksProps {
  nodes: Node[]
  dependencies: readonly DbDependency[]
  files: readonly DbFile[]
  systems: readonly DbSystem[]
  visibilityOptions: LivingVisibilityOptions
  containerRef: React.RefObject<HTMLDivElement | null>
}

type Side = 'left' | 'right' | 'top' | 'bottom'

interface Marker {
  side: Side
  x: number
  y: number
  count: number
  names: string[]
  bounds: { x: number; y: number; width: number; height: number }
}

const EDGE_INSET = 14

const MARKER_ANCHOR: Record<Side, string> = {
  left: 'translate(0, -50%)',
  right: 'translate(-100%, -50%)',
  top: 'translate(-50%, 0)',
  bottom: 'translate(-50%, -100%)',
}
const MARKER_ARROW: Record<Side, string> = { left: '←', right: '→', top: '↑', bottom: '↓' }

const ZOOM_STEPS = [0.1, 0.15, 0.25, 0.35, 0.5, 0.75, 1, 1.5, 2]
/** The nearest zoom step at or below the current zoom. */
const zoomStep = (state: ReactFlowState) => {
  const zoom = state.transform[2]
  return [...ZOOM_STEPS].reverse().find(step => step <= zoom) ?? ZOOM_STEPS[0]
}

/**
 * What a selected infrastructure row touches, highlighted on the canvas
 * (docs/INFRA.md, "Canvas placement"). The boxes that touch it are outlined,
 * the frames holding them stay lit and everything else dims. It is a style
 * rule keyed by node id, so panning and zooming cost nothing extra. Touching
 * boxes outside the view are counted on the view's edge; clicking a count
 * brings them into view. Nothing remains once the selection moves on.
 */
export function InfraSidebarLinks(props: InfraSidebarLinksProps) {
  // Only an open sidebar with a row selected highlights; nothing else should
  // re-render on every frame of a pan.
  const open = useGraphStore(s => s.infraSidebarOpen)
  const selectedInfraId = useGraphStore(s => s.selectedInfraId)
  if (!open || !selectedInfraId) return null
  return <ActiveInfraHighlight {...props} selectedInfraId={selectedInfraId} />
}

function ActiveInfraHighlight({
  nodes, dependencies, files, systems, visibilityOptions, containerRef, selectedInfraId,
}: InfraSidebarLinksProps & { selectedInfraId: string }) {
  const infraNodes = useGraphStore(s => s.infraNodes)

  const fileSystem = React.useMemo(() => new Map(files.map(file => [file.id, file.systemId ?? null])), [files])
  const systemParent = React.useMemo(() => new Map(systems.map(system => [system.id, system.parentId ?? null])), [systems])
  const listedIds = React.useMemo(
    () => new Set(infraNodes.filter(node => node.status !== 'dismissed').map(node => node.id)),
    [infraNodes],
  )
  const infra = infraNodes.find(node => node.id === selectedInfraId)
  const infraName = infra ? infraLabel(infra) : 'this'

  const links = React.useMemo(() => {
    const visibility = livingVisibilityIndex(nodes, visibilityOptions)
    return infraLinks({
      selectedInfraId, selectedNodeId: null,
      dependencies, infraIds: listedIds, fileSystem, systemParent,
      visibleNodeId: visibility.visibleNodeId,
    })
  }, [selectedInfraId, nodes, visibilityOptions, dependencies, listedIds, fileSystem, systemParent])

  const linkByNode = React.useMemo(() => new Map(links.map(link => [link.nodeId, link])), [links])

  // The outline is drawn on the map, so it shrinks as you zoom out. It is
  // rescaled in steps, so a pan or a small zoom rewrites nothing.
  const scale = useStore(zoomStep)

  // The touching boxes and every frame that holds one stay lit.
  const css = React.useMemo(() => {
    if (links.length === 0) return ''
    const parentOf = new Map(nodes.map(node => [node.id, node.parentId ?? null]))
    const lit = new Set<string>()
    for (const link of links) {
      let id = parentOf.get(link.nodeId) ?? null
      while (id && !lit.has(id)) { lit.add(id); id = parentOf.get(id) ?? null }
    }
    const scope = '[data-ambio-canvas][data-infra-focus]'
    const select = (ids: Iterable<string>) => [...ids].map(id => `${scope} .react-flow__node[data-id="${CSS.escape(id)}"]`).join(',\n')
    const specific = links.filter(link => !link.generic).map(link => link.nodeId)
    const generic = links.filter(link => link.generic).map(link => link.nodeId)
    const px = (screen: number) => `${Math.round((screen / scale) * 10) / 10}px`
    const ring = (style: 'solid' | 'dashed', width: number) =>
      `{ opacity: 1 !important; outline: ${px(width)} ${style} var(--ambio-infra-focus); outline-offset: ${px(2)}; box-shadow: 0 0 0 ${px(9)} var(--ambio-infra-focus-halo); }`
    return [
      lit.size > 0 ? `${select(lit)} { opacity: 1 !important; }` : '',
      specific.length > 0 ? `${select(specific)} ${ring('solid', 3)}` : '',
      generic.length > 0 ? `${select(generic)} ${ring('dashed', 2)}` : '',
    ].join('\n')
  }, [links, nodes, scale])

  React.useEffect(() => {
    const root = containerRef.current
    if (!root || links.length === 0) return
    root.setAttribute('data-infra-focus', '')
    return () => root.removeAttribute('data-infra-focus')
  }, [containerRef, links.length])

  // Hovering a highlighted box says what it does with the resource.
  const [hover, setHover] = React.useState<{ link: InfraLink; x: number; y: number } | null>(null)
  React.useEffect(() => {
    const root = containerRef.current
    if (!root) return
    const over = (event: PointerEvent) => {
      const el = (event.target as Element | null)?.closest?.('.react-flow__node[data-id]') as HTMLElement | null
      const link = el ? linkByNode.get(el.dataset.id ?? '') : undefined
      if (!el || !link) { setHover(null); return }
      const box = root.getBoundingClientRect()
      const rect = el.getBoundingClientRect()
      setHover(current => current?.link === link ? current : { link, x: rect.left - box.left, y: rect.top - box.top })
    }
    const leave = () => setHover(null)
    root.addEventListener('pointerover', over)
    root.addEventListener('pointerleave', leave)
    root.addEventListener('wheel', leave, { passive: true })
    root.addEventListener('pointerdown', leave)
    return () => {
      root.removeEventListener('pointerover', over)
      root.removeEventListener('pointerleave', leave)
      root.removeEventListener('wheel', leave)
      root.removeEventListener('pointerdown', leave)
    }
  }, [containerRef, linkByNode])

  return (
    <>
      <style data-infra-focus-style="">{css}</style>
      <OffscreenMarkers links={links} nodes={nodes} files={files} systems={systems} containerRef={containerRef} infraName={infraName} />
      {hover && (
        <div className="ambio-infra-links" style={{ pointerEvents: 'none' }}>
          <div className="ambio-infra-links__hover" data-infra-link-label={hover.link.nodeId}
            style={{ transform: `translate(${hover.x}px, ${hover.y - 6}px) translateY(-100%)` }}>
            <strong>{infraName}</strong> {hover.link.label}
          </div>
        </div>
      )}
    </>
  )
}

/** Grows a box around its centre, so fitting one small file does not zoom right into it. */
function atLeast(bounds: Marker['bounds'], width: number, height: number): Marker['bounds'] {
  const w = Math.max(bounds.width, width)
  const h = Math.max(bounds.height, height)
  return { x: bounds.x + bounds.width / 2 - w / 2, y: bounds.y + bounds.height / 2 - h / 2, width: w, height: h }
}

/**
 * Touching boxes outside the view, counted on the edge they lie beyond. Only
 * this part follows the camera, and it reads the page once per frame.
 */
function OffscreenMarkers({ links, nodes, files, systems, containerRef, infraName }: {
  links: readonly InfraLink[]
  nodes: Node[]
  files: readonly DbFile[]
  systems: readonly DbSystem[]
  containerRef: React.RefObject<HTMLDivElement | null>
  infraName: string
}) {
  const { x: vx, y: vy, zoom } = useViewport()
  const { setViewport } = useReactFlow()
  const flow = useStoreApi()
  const bringIntoView = (bounds: Marker['bounds']) => {
    const { width, height, minZoom, maxZoom } = flow.getState()
    void setViewport(getViewportForBounds(atLeast(bounds, 720, 480), width, height, minZoom, maxZoom, infraFramePadding()), { duration: 500 })
  }

  const nameOf = React.useMemo(() => {
    const names = new Map<string, string>()
    for (const system of systems) names.set(system.id, system.name)
    for (const file of files) names.set(file.id, file.relPath.split('/').pop() ?? file.relPath)
    return names
  }, [files, systems])

  // World-space boxes, recomputed only when the scene changes, not per frame.
  const worldRects = React.useMemo(() => {
    if (links.length === 0) return new Map<string, LivingRect>()
    const rects = absoluteRects(nodes)
    const byId = new Map(nodes.map(node => [node.id, node]))
    const out = new Map<string, LivingRect>()
    for (const link of links) {
      const rect = rects.get(link.nodeId)
      const node = byId.get(link.nodeId)
      if (rect && node) out.set(link.nodeId, bodyRect(rect, folderTabOf(node)))
    }
    return out
  }, [links, nodes])

  const [markers, setMarkers] = React.useState<Marker[]>([])
  React.useLayoutEffect(() => {
    const container = containerRef.current
    const sidebar = container?.querySelector('.ambio-infra-sidebar')?.getBoundingClientRect()
    if (!container || !sidebar || worldRects.size === 0) {
      setMarkers(current => current.length === 0 ? current : [])
      return
    }
    // Side panels on the right (Properties, Terminal, Message agent) take
    // their width from the canvas, so the view ends at the canvas's edge.
    const box = container.getBoundingClientRect()
    const region = {
      left: sidebar.right - box.left + EDGE_INSET,
      top: EDGE_INSET,
      right: box.width - EDGE_INSET,
      bottom: box.height - EDGE_INSET,
    }
    const sides = new Map<Side, { ids: string[]; along: number[]; bounds: Marker['bounds'] }>()
    for (const [id, rect] of worldRects) {
      const screen = { x: rect.x * zoom + vx, y: rect.y * zoom + vy, width: rect.width * zoom, height: rect.height * zoom }
      const inView = screen.x + screen.width > region.left + 8 && screen.x < region.right - 8
        && screen.y + screen.height > region.top + 8 && screen.y < region.bottom - 8
      if (inView) continue
      const cx = screen.x + screen.width / 2
      const cy = screen.y + screen.height / 2
      const side: Side = cx > region.right ? 'right' : cx < region.left ? 'left' : cy < region.top ? 'top' : 'bottom'
      const entry = sides.get(side) ?? { ids: [], along: [], bounds: { ...rect } }
      entry.ids.push(id)
      entry.along.push(side === 'left' || side === 'right' ? cy : cx)
      const b = entry.bounds
      const right = Math.max(b.x + b.width, rect.x + rect.width)
      const bottom = Math.max(b.y + b.height, rect.y + rect.height)
      b.x = Math.min(b.x, rect.x)
      b.y = Math.min(b.y, rect.y)
      b.width = right - b.x
      b.height = bottom - b.y
      sides.set(side, entry)
    }
    const next: Marker[] = []
    for (const [side, entry] of sides) {
      const mean = entry.along.reduce((sum, value) => sum + value, 0) / entry.along.length
      const vertical = side === 'left' || side === 'right'
      const along = vertical
        ? Math.min(region.bottom - 16, Math.max(region.top + 16, mean))
        : Math.min(region.right - 80, Math.max(region.left + 80, mean))
      next.push({
        side,
        x: vertical ? (side === 'left' ? region.left : region.right) : along,
        y: vertical ? along : side === 'top' ? region.top : region.bottom,
        count: entry.ids.length,
        names: entry.ids.map(id => nameOf.get(id) ?? 'Off screen'),
        bounds: entry.bounds,
      })
    }
    setMarkers(next)
  }, [worldRects, vx, vy, zoom, containerRef, nameOf])

  if (markers.length === 0) return null
  return (
    <div className="ambio-infra-links">
      {markers.map(marker => {
        const shown = marker.names.slice(0, 8).join(', ') + (marker.names.length > 8 ? ` and ${marker.names.length - 8} more` : '')
        return (
          <button key={marker.side} type="button" className="ambio-infra-links__marker"
            data-infra-link-marker={marker.side}
            data-side={marker.side}
            style={{ transform: `translate(${marker.x}px, ${marker.y}px) ${MARKER_ANCHOR[marker.side]}` }}
            title={`Also uses ${infraName}: ${shown}. Click to bring ${marker.count === 1 ? 'it' : 'them'} into view.`}
            onClick={() => bringIntoView(marker.bounds)}>
            {marker.side === 'left' && <span aria-hidden="true">{MARKER_ARROW.left}</span>}
            <span>{marker.count === 1 ? marker.names[0] : `${marker.count} more`}</span>
            {marker.side !== 'left' && <span aria-hidden="true">{MARKER_ARROW[marker.side]}</span>}
          </button>
        )
      })}
    </div>
  )
}
