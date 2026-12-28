import type { Node } from '@xyflow/react'
import { absoluteRects } from './folderAnchors.ts'
import type { LivingRect } from './livingEdgeGeometry.ts'
import { livingVisibilityIndex, type LivingVisibilityOptions } from './livingVisibility.ts'
import type { AgentCursor, AgentCursors } from './agentCursors.ts'

/**
 * Where each agent's pointer is on the map as drawn right now, and where its
 * label goes. Kept pure so it can be tested; AgentCursorLayer draws it.
 */

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }

export interface CursorPlan {
  cursor: AgentCursor
  /** Where its tip rests, in the map's own coordinates. Null while its place is not drawn. */
  at: Point | null
  /** Its place is the upper half of a closed system: its label goes above, off the system's name. */
  above: boolean
  /** How wide the place's own card is, in map units, when it is on the map with its name. */
  shownWidth?: number
}

/** The systems drawn closed: one name in the middle of a card, with everything else inside it hidden. */
export function closedSystems(nodes: readonly Node[], rects: ReadonlyMap<string, LivingRect>, options: LivingVisibilityOptions): LivingRect[] {
  const visible = livingVisibilityIndex(nodes as Node[], options)
  const open = new Set<string>()
  const parentOf = (node: Node) => options.semanticParentById?.get(node.id) ?? node.parentId
  for (const node of nodes) if (visible.visibleNodeId(node.id) === node.id) { const parent = parentOf(node); if (parent) open.add(parent) }
  return nodes.flatMap(node => node.type === 'system' && !open.has(node.id) && visible.visibleNodeId(node.id) === node.id && rects.has(node.id) ? [rects.get(node.id)!] : [])
}

/**
 * A pointer's tip on its place. On a file it rests off the centre, clear of
 * the name; on a system, low in the middle. Something inside a closed system
 * is pointed at where it really is in there, moved off the system's name.
 */
export function pointerSpot(rect: LivingRect, file: boolean, closed?: LivingRect): { at: Point; above: boolean } {
  const x = rect.x + rect.width * (file ? 0.7 : 0.5)
  let y = rect.y + rect.height * (file ? 0.62 : 0.74)
  if (!closed) return { at: { x, y }, above: false }
  const middle = closed.y + closed.height / 2, half = closed.height / 2
  if (Math.abs(y - middle) < half * 0.42) y = middle + half * (y < middle - half * 0.2 ? -0.62 : 0.55)
  return { at: { x, y }, above: y < middle }
}

const inside = (inner: LivingRect, outer: LivingRect) =>
  inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1

export function planCursors(cursors: AgentCursors, nodes: readonly Node[], options: LivingVisibilityOptions): { plans: CursorPlan[]; closed: LivingRect[] } {
  const list = Object.values(cursors)
  if (!list.length) return { plans: [], closed: [] }
  const rects = absoluteRects(nodes)
  const index = livingVisibilityIndex(nodes as Node[], options)
  const types = new Map(nodes.map(node => [node.id, node.type]))
  const closed = closedSystems(nodes, rects, options)
  const plans = list.map((cursor): CursorPlan => {
    const [target] = cursor.targets
    const visible = target ? index.visibleNodeId(target) : null
    const drawn = visible ? rects.get(visible) : undefined
    if (!target || !visible || !drawn) return { cursor, at: null, above: false }
    if (visible === target) return { cursor, ...pointerSpot(drawn, types.get(target) === 'file', closed.includes(drawn) ? drawn : undefined), shownWidth: drawn.width }
    const own = rects.get(target)
    // Hidden things keep their place inside their system; without one, the system stands for them.
    return own && own.width > 0 && inside(own, drawn) ? { cursor, ...pointerSpot(own, types.get(target) === 'file', drawn) } : { cursor, ...pointerSpot(drawn, false, drawn) }
  })
  return { plans, closed }
}

/** The room a closed system's name takes on screen. */
export function closedName(rect: LivingRect, camera: { x: number; y: number; zoom: number }): LivingRect {
  const width = rect.width * camera.zoom * 0.88
  return { x: (rect.x + rect.width / 2) * camera.zoom + camera.x - width / 2, y: (rect.y + rect.height / 2) * camera.zoom + camera.y - 11, width, height: 24 }
}

/** From the tip to its label. */
const RIGHT = 14, BELOW = 17, ABOVE = 5, LEFT = 20

export type LabelSide = 'right' | 'left' | 'right-up' | 'left-up'
const SIDES: LabelSide[] = ['right', 'left', 'right-up', 'left-up']

/** Where a label on this side of its pointer is. */
export function labelRect(tip: Point, size: Size, side: LabelSide): LivingRect {
  const up = side.endsWith('up'), left = side.startsWith('left')
  return { x: left ? tip.x - size.width + LEFT : tip.x + RIGHT, y: up ? tip.y - size.height - ABOVE : tip.y + BELOW, ...size }
}

const overlap = (a: LivingRect, b: LivingRect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

export interface LabelSpace {
  view: Size
  /** Other pointers' labels. */
  labels: readonly LivingRect[]
  /** What the app itself draws over the map: the minimap, buttons, questions. */
  chrome: readonly LivingRect[]
  /** The names of closed systems. */
  names: readonly LivingRect[]
}

/**
 * The side of its pointer a label takes: inside the map, then off other
 * labels, off the app's own controls, and off the systems' names. The side it
 * has stays while no other is better, so it does not hop.
 */
export function labelSide(tip: Point, size: Size, space: LabelSpace, prefer: 'below' | 'above' | 'beside', current?: LabelSide): LabelSide {
  const order: LabelSide[] = prefer === 'beside' ? ['left-up', 'left', 'right-up', 'right'] : prefer === 'above' ? ['right-up', 'left-up', 'right', 'left'] : SIDES
  const cost = (side: LabelSide) => {
    const rect = labelRect(tip, size, side)
    const out = Math.max(0, -rect.x) + Math.max(0, rect.x + rect.width - space.view.width) + Math.max(0, -rect.y) + Math.max(0, rect.y + rect.height - space.view.height)
    const over = (rects: readonly LivingRect[]) => rects.reduce((sum, other) => sum + overlap(rect, other), 0)
    return out * 1e5 + over(space.labels) * 100 + over(space.chrome) * 50 + over(space.names)
  }
  let best = order[0], least = Infinity
  for (const side of current ? [current, ...order.filter(side => side !== current)] : order) {
    const price = cost(side)
    if (price < least) { best = side; least = price }
  }
  // Clear where it would rather be: it goes back there.
  return best === current && least === cost(order[0]) ? order[0] : best
}

export type Edge = 'left' | 'right' | 'top' | 'bottom'

/** The side of the map a pointer's place is past, if it is off screen. */
export function edgeOf(at: Point, view: Size): Edge | undefined {
  return at.x < 4 ? 'left' : at.x > view.width - 8 ? 'right' : at.y < 4 ? 'top' : at.y > view.height - 8 ? 'bottom' : undefined
}

/** An off-screen pointer's label, held at the edge toward its place and clear of what is already there. */
export function edgeLabel(at: Point, edge: Edge, size: Size, view: Size, blocked: readonly LivingRect[]): LivingRect {
  const gap = 12, side = edge === 'left' || edge === 'right'
  const most = side ? view.height - size.height - gap : view.width - size.width - gap
  const want = Math.max(gap, Math.min(most, side ? at.y - size.height / 2 : at.x - size.width / 2))
  const place = (along: number): LivingRect => side
    ? { x: edge === 'left' ? gap : view.width - size.width - gap, y: along, ...size }
    : { x: along, y: edge === 'top' ? gap : view.height - size.height - gap, ...size }
  let best = place(want), least = Infinity
  for (let step = 0; step <= Math.max(want - gap, most - want); step += 8) for (const along of step ? [want - step, want + step] : [want]) {
    if (along < gap || along > most) continue
    const rect = place(along), over = blocked.reduce((sum, other) => sum + overlap(rect, other), 0)
    if (!over) return rect
    if (over < least) { best = rect; least = over }
  }
  return best
}

/** How long a flight takes: longer for further, never slow. */
export const flightMs = (distance: number) => 260 + Math.min(320, distance * 0.5)

/** Quick off the mark and soft to land: cubic-bezier(.3,.7,.2,1). */
export function flightEase(t: number): number {
  if (t <= 0) return 0
  if (t >= 1) return 1
  const bezier = (a: number, b: number, at: number) => 3 * (1 - at) ** 2 * at * a + 3 * (1 - at) * at ** 2 * b + at ** 3
  let low = 0, high = 1
  for (let i = 0; i < 18; i++) { const mid = (low + high) / 2; if (bezier(0.3, 0.2, mid) < t) low = mid; else high = mid }
  return bezier(0.7, 1, (low + high) / 2)
}
