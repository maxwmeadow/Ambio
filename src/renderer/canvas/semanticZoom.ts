import type { Node } from '@xyflow/react'
import { sortSceneSteps } from './scene/sceneSteps.ts'

// A node reveals its contents once its on-screen geometric mean reaches this
// size. Keeping this size-relative makes semantic zoom independent of depth and
// of the world-space scale chosen by a layout.
export const REVEAL_CONTAINER_PX = 480

// On a smaller map a system fills the view long before it is 480 px, so it
// opens at the same share of the map instead: what 480 px is of a map with the
// whole window. Below the minimum its contents would be too small to read.
const REVEAL_MAP_SHARE = 0.41
const REVEAL_MIN_PX = 240

/** The on-screen size at which a system opens on a map `width` by `height` px. */
export function revealContainerPx(width: number, height: number): number {
  if (!(width > 0 && height > 0)) return REVEAL_CONTAINER_PX
  return Math.round(Math.min(REVEAL_CONTAINER_PX, Math.max(REVEAL_MIN_PX, Math.sqrt(width * height) * REVEAL_MAP_SHARE)))
}

/** Marks a node that semantic zoom has hidden; see global.css. */
export const HIDDEN_NODE_CLASS = 'ambio-node-hidden'

/**
 * Opening a system is sequenced: its centred name clears first, and only then
 * does what it holds fade in (its tab title, count and child nodes), so the two
 * are never on screen together. Closing runs the other way at once: the
 * children unmount immediately, so the name comes straight back.
 */
export const REVEAL_MOTION = {
  titleOutMs: 200,
  contentDelayMs: 200,
  contentInMs: 300,
  titleInMs: 240,
  contentOutMs: 120,
  easeIn: 'cubic-bezier(0.4, 0, 1, 1)',
  easeOut: 'cubic-bezier(0, 0, 0.2, 1)',
} as const

/** CSS transitions for a system's two title layers, by the state it is entering. */
export function revealCrossfade(open: boolean): { title: string; contents: string } {
  const m = REVEAL_MOTION
  return open
    ? { title: `opacity ${m.titleOutMs}ms ${m.easeIn}`, contents: `opacity ${m.contentInMs}ms ${m.easeOut} ${m.contentDelayMs}ms` }
    : { title: `opacity ${m.titleInMs}ms ${m.easeOut}`, contents: `opacity ${m.contentOutMs}ms ${m.easeIn}` }
}

/**
 * Where a node revealed at `revealedAt` is in its entrance, or null when it has
 * none to play (it was never revealed by zoom, or the entrance is over). A node
 * mounts some frames after the pass that revealed it; the entrance stays
 * anchored to the reveal, so siblings that mount late still arrive together.
 */
export function revealEntranceElapsed(revealedAt: unknown, now: number): number | null {
  if (typeof revealedAt !== 'number') return null
  const elapsed = now - revealedAt
  return elapsed >= 0 && elapsed < REVEAL_MOTION.contentDelayMs + REVEAL_MOTION.contentInMs ? elapsed : null
}

/**
 * Semantic zoom decides whether a node can be touched at all; it must not
 * grant a drag the scene withheld. A scene that locks a visible node (review's
 * approved and live nodes) sets `data.dragLocked`, and every visibility pass
 * keeps it undraggable.
 */
const canDrag = (node: Node, interactive: boolean) =>
  interactive && (node.data as Record<string, unknown>).dragLocked !== true

// A leaf reveals its detail once its effective zoom (viewport zoom times the
// node's world scale) reaches this value. Nodes consume the resolved boolean
// rather than the raw zoom: stamping a continuously changing number onto every
// node gave every node a new identity on every animation frame of a zoom,
// forcing the whole canvas to re-render ~60 times a second.
export const DETAIL_REVEAL_EFFECTIVE_ZOOM = (0.95 + 1.2) / 2

interface VisibilityIndex {
  order: number[]
  /** Zooms at which containers open, for `REVEAL_CONTAINER_PX`. */
  thresholds: number[]
  detailThresholds: number[]
  appliedTier?: string
  appliedDepth?: number
}
// A visibility pass changes presentation only. Carry the geometry index onto
// its result so easing frames between thresholds do no per-node work. A new
// scene array from editing/measurement invalidates it automatically.
const visibilityIndices = new WeakMap<Node[], VisibilityIndex>()

/** Only for immutable presentation stamps which preserve geometry, order,
 * hidden state and semantic detail. Ordinary edits must invalidate the index. */
export function rememberPresentationVisibility(source: Node[], nodes: Node[]): void {
  const index = visibilityIndices.get(source)
  if (index && source !== nodes) visibilityIndices.set(nodes, index)
}

function visibilityTier(thresholds: number[], zoom: number): number {
  let lo = 0, hi = thresholds.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (zoom >= thresholds[mid]) lo = mid + 1
    else hi = mid
  }
  return lo
}

function sameVisibility(node: Node, next: {
  hidden: boolean
  opacity: number
  pointerEvents: 'all' | 'none'
  childrenVisible: number
  selfScale: number
  selfBlur: number
  detailRevealed: boolean
}): boolean {
  const style = node.style ?? {}
  const data = node.data as Record<string, unknown>
  const interactive = next.pointerEvents === 'all'
  return node.hidden === next.hidden &&
    style.opacity === next.opacity &&
    style.pointerEvents === next.pointerEvents &&
    style.transition === undefined &&
    node.draggable === canDrag(node, interactive) &&
    node.selectable === interactive &&
    (node.className ?? '') === (interactive ? '' : HIDDEN_NODE_CLASS) &&
    data.childrenVisible === next.childrenVisible &&
    data.selfScale === next.selfScale &&
    data.selfBlur === next.selfBlur &&
    data.detailRevealed === next.detailRevealed
}

export function applyZoomVisibility(nodes: Node[], zoom: number, now = performance.now(), depth?: number, revealPx = REVEAL_CONTAINER_PX): Node[] {
  const steps = zoomVisibilitySteps(nodes, zoom, now, depth, revealPx)
  for (;;) { const result = steps.next(); if (result.done) return result.value }
}
export function* zoomVisibilitySteps(nodes: Node[], zoom: number, now = performance.now(), depth?: number, revealPx = REVEAL_CONTAINER_PX): Generator<void, Node[]> {
  let work = 0
  let index = visibilityIndices.get(nodes)
  if (!index) {
    const thresholds = new Set<number>()
    const detailThresholds = new Set<number>()
    const order: number[] = [], depths: number[] = []
    let depthOrdered = true
    for (let i = 0; i < nodes.length; i++) {
      if ((++work & 255) === 0) yield
      const node = nodes[i], depth = Number(node.data.depth ?? 0)
      order.push(i); depths.push(depth)
      if (i > 0 && depths[i - 1] > depth) depthOrdered = false
      const w = Number(node.style?.width ?? node.measured?.width ?? 0)
      const h = Number(node.style?.height ?? node.measured?.height ?? 0)
      if (w > 0 && h > 0) thresholds.add(REVEAL_CONTAINER_PX / Math.sqrt(w * h))
      const scale = Number(node.data.worldScale ?? 1)
      if (scale > 0) {
        detailThresholds.add(DETAIL_REVEAL_EFFECTIVE_ZOOM / scale)
      }
    }
    index = {
      order: depthOrdered ? order : yield* sortSceneSteps(order, (a, b) => depths[a] - depths[b]),
      thresholds: yield* sortSceneSteps([...thresholds], (a, b) => a - b),
      detailThresholds: yield* sortSceneSteps([...detailThresholds], (a, b) => a - b),
    }
    visibilityIndices.set(nodes, index)
  }
  const openZoom = zoom * REVEAL_CONTAINER_PX / revealPx
  const tier = `${depth === undefined ? visibilityTier(index.thresholds, openZoom) : ''}/${visibilityTier(index.detailThresholds, zoom)}`
  if (index.appliedTier === tier && index.appliedDepth === depth) return nodes

  const childrenVisibleByNode = new Map<string, number>()
  let changed = false
  const updatedNodes = [...nodes]
  for (const position of index.order) {
    if ((++work & 255) === 0) yield
    const node = nodes[position]
    const selfVisibility = node.parentId
      ? (childrenVisibleByNode.get(node.parentId) ?? 0)
      : 1

    let open: boolean
    if (depth === undefined) {
      const worldWidth = Number(node.style?.width ?? node.measured?.width ?? 0)
      const worldHeight = Number(node.style?.height ?? node.measured?.height ?? 0)
      const measurable = worldWidth > 0 && worldHeight > 0
      open = !measurable || openZoom >= REVEAL_CONTAINER_PX / Math.sqrt(worldWidth * worldHeight)
    } else {
      open = node.data.directChildCount !== 0 && Number(node.data.depth ?? 0) < depth
    }
    const childrenVisibility = open ? selfVisibility : 0

    childrenVisibleByNode.set(node.id, childrenVisibility)

    const next = {
      // React Flow uses `hidden` as a true render boundary: hidden nodes are
      // omitted from the DOM, viewport culling, and minimap. Opacity alone
      // left every descendant mounted and made a zoomed-out large project pay
      // the full layout/paint cost for hundreds of invisible file cards.
      hidden: selfVisibility <= 0.1,
      opacity: selfVisibility,
      pointerEvents: selfVisibility > 0.1 ? ('all' as const) : ('none' as const),
      childrenVisible: childrenVisibility,
      selfScale: 0.92 + 0.08 * selfVisibility,
      selfBlur: (1 - selfVisibility) * 3,
      detailRevealed:
        zoom * Number((node.data as Record<string, unknown>).worldScale ?? 1) >=
        DETAIL_REVEAL_EFFECTIVE_ZOOM,
    }
    // Referential stability is the whole point: React Flow re-renders a node
    // only when its object identity changes, so an untouched node must come
    // back as the exact same object.
    if (sameVisibility(node, next)) continue

    changed = true
    updatedNodes[position] = {
      ...node,
      hidden: next.hidden,
      // CSS alone cannot make a hidden node untouchable: `pointer-events: none`
      // on the wrapper is overridden by any descendant that sets `auto`, and
      // file nodes do for their editable chrome. So an invisible child stayed
      // grabbable and stole drags aimed at the container around it. React
      // Flow's own flags settle it above the DOM.
      draggable: canDrag(node, next.pointerEvents === 'all'),
      selectable: next.pointerEvents === 'all',
      // Descendants can re-enable pointer events on themselves, so the class
      // below kills them for the whole subtree. Without it a hidden node still
      // SWALLOWS the pointer: the click neither drags it nor reaches the
      // visible node beneath, and lands on whatever is behind instead.
      className: next.pointerEvents === 'all' ? '' : HIDDEN_NODE_CLASS,
      style: {
        ...node.style,
        opacity: next.opacity,
        pointerEvents: next.pointerEvents,
        // Deliberately no inline `transition`. An inline transition replaces
        // the whole property, which wiped the stylesheet's transform easing
        // and made nodes jump to new positions instead of gliding. The opacity
        // easing lives in global.css alongside the transform easing so every
        // node type animates identically.
        transition: undefined,
      },
      data: {
        ...node.data,
        childrenVisible: next.childrenVisible,
        selfScale: next.selfScale,
        selfBlur: next.selfBlur,
        detailRevealed: next.detailRevealed,
        // Only a node this pass brings out of hiding plays an entrance; a
        // scene's first projection has no previous state and appears as is.
        ...(node.hidden === true && !next.hidden ? { revealedAt: now } : {}),
      },
    }
  }
  // A smooth zoom has many animation frames but only a handful of semantic
  // thresholds. Returning the input array between thresholds lets React and
  // React Flow bail out instead of reconciling the entire scene every frame.
  const result = changed ? updatedNodes : nodes
  visibilityIndices.set(result, { ...index, appliedTier: tier, appliedDepth: depth })
  return result
}

/**
 * Make a node itself visible and interactive, whatever semantic zoom says. A
 * dragged node needs this to receive its own pointerup. It does not open the
 * node: a container zoomed out to its centred title keeps that title while it
 * is dragged. Navigation that must show what is inside passes open.
 */
export function makeFullyVisible(node: Node, { open = false }: { open?: boolean } = {}): Node {
  const style = node.style ?? {}
  const data = node.data as Record<string, unknown>
  const draggable = canDrag(node, true)
  // Returning a fresh object for an already-visible node defeats React Flow's
  // per-node identity boundary and restamps the node component for nothing.
  if (node.hidden === false &&
      node.draggable === draggable &&
      node.selectable === true &&
      (node.className ?? '') === '' &&
      style.opacity === 1 &&
      style.pointerEvents === 'all' &&
      data.selfScale === 1 &&
      data.selfBlur === 0 &&
      (!open || data.childrenVisible === 1)) {
    return node
  }
  return {
    ...node,
    hidden: false,
    draggable,
    selectable: true,
    className: '',
    style: { ...node.style, opacity: 1, pointerEvents: 'all' as const },
    data: { ...node.data, selfScale: 1, selfBlur: 0, ...(open ? { childrenVisible: 1 } : {}) },
  }
}

/**
 * Explicit navigation (search, activity log, inspector links) may target a
 * node below the current semantic tier. Materialize only that node and its
 * ancestor path so React Flow can focus it without restoring every hidden
 * sibling to the DOM.
 */
export function revealNodePath(nodes: Node[], nodeId: string | null): Node[] {
  if (!nodeId) return nodes
  const target = nodes.find(node => node.id === nodeId)
  // A visible root has no hidden ancestry to resolve. Ordinary root selection
  // must not allocate a complete project index for this no-op.
  if (!target || (!target.parentId && !target.hidden)) return nodes
  const byId = new Map(nodes.map(node => [node.id, node]))
  if (!byId.has(nodeId)) return nodes

  const path = new Set<string>()
  let currentId: string | undefined = nodeId
  while (currentId && !path.has(currentId)) {
    path.add(currentId)
    currentId = byId.get(currentId)?.parentId
  }

  let changed = false
  const revealed = nodes.map(node => {
    if (!path.has(node.id) || (!node.hidden && (node.id === nodeId || node.data.childrenVisible === 1))) return node
    changed = true
    return makeFullyVisible(node, { open: true })
  })
  return changed ? revealed : nodes
}
