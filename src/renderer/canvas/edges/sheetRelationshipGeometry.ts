import type { Edge, Node } from '@xyflow/react'
import { absoluteRects, bodyRect, folderTabOf, nodeSize } from '../folderAnchors.ts'
import type { LivingRect, LivingPoint, LivingAnchorSide } from '../livingEdgeGeometry.ts'

export interface SheetRelationshipRoute {
  points: LivingPoint[]
  path: string
  sourceSide: LivingAnchorSide
  targetSide: LivingAnchorSide
  cornerRadius?: number
}
interface RouteOptions { sourceFraction?: number; targetFraction?: number; reserved?: readonly SheetRelationshipRoute[] }
interface Port { side: LivingAnchorSide; point: LivingPoint; stub: LivingPoint }
/** A card, or a folder's body or title tab, in a scene's order. */
interface Shape extends LivingRect { id: string; node: number; title: boolean }
const EPS = 1e-7
const distance = (a: LivingPoint, b: LivingPoint) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)

export function segmentCrossesRect(a: LivingPoint, b: LivingPoint, rect: LivingRect): boolean {
  if (Math.abs(a.x - b.x) < EPS) return a.x > rect.x + EPS && a.x < rect.x + rect.width - EPS &&
    Math.max(a.y, b.y) > rect.y + EPS && Math.min(a.y, b.y) < rect.y + rect.height - EPS
  return a.y > rect.y + EPS && a.y < rect.y + rect.height - EPS &&
    Math.max(a.x, b.x) > rect.x + EPS && Math.min(a.x, b.x) < rect.x + rect.width - EPS
}

function simplify(points: LivingPoint[]): LivingPoint[] {
  const result: LivingPoint[] = []
  for (const point of points) {
    if (result.length && distance(result.at(-1)!, point) < EPS) continue
    while (result.length > 1) {
      const a = result.at(-2)!, b = result.at(-1)!
      // Remove a collinear point only when it is between its neighbours.
      if (Math.abs(distance(a, b) + distance(b, point) - distance(a, point)) > EPS ||
        !(a.x === b.x && b.x === point.x || a.y === b.y && b.y === point.y)) break
      result.pop()
    }
    result.push(point)
  }
  return result
}

/**
 * What every route through one scene shares: each node's rect, its shapes in
 * scene order, those shapes bucketed by area, and their edges sorted for lane
 * picking. Prepared once per node array; a route then looks only at nearby
 * shapes instead of all of them. Showing every relationship on a large sheet
 * otherwise rebuilt and searched the whole scene once per line.
 */
interface Scene {
  rects: Map<string, LivingRect>
  byId: Map<string, Node>
  shapes: Shape[]
  shapesOf: Map<string, number[]>
  cell: number
  originX: number
  originY: number
  columns: number
  rows: number
  buckets: Map<number, number[]>
  /** The occupied cells, by row and by column, so a long path skips empty ones. */
  occupiedColumns: Map<number, number[]>
  occupiedRows: Map<number, number[]>
  large: number[]
  lanes: { x: Edges; y: Edges }
}
/** Shape indices sorted by their near and far edge on one axis. */
interface Edges { near: number[]; far: number[] }
const scenes = new WeakMap<readonly Node[], Scene>()
const LARGE_SHAPE_CELLS = 16

function sceneOf(nodes: readonly Node[]): Scene {
  const known = scenes.get(nodes)
  if (known) return known
  const rects = absoluteRects(nodes)
  const byId = new Map(nodes.map(node => [node.id, node]))
  const shapes: Shape[] = []
  const shapesOf = new Map<string, number[]>()
  nodes.forEach((node, index) => {
    const rect = rects.get(node.id)
    if (!rect) return
    const tab = folderTabOf(node)
    const title = tab ? { x: rect.x, y: rect.y, width: tab.exposedFrom, height: bodyRect(rect, tab).y - rect.y } : null
    const own: number[] = []
    for (const [shape, isTitle] of title ? [[bodyRect(rect, tab), false], [title, true]] as const : [[rect, false]] as const) {
      own.push(shapes.length)
      shapes.push({ id: node.id, node: index, title: isTitle, x: shape.x, y: shape.y, width: shape.width, height: shape.height })
    }
    shapesOf.set(node.id, own)
  })
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const shape of shapes) {
    minX = Math.min(minX, shape.x); minY = Math.min(minY, shape.y)
    maxX = Math.max(maxX, shape.x + shape.width); maxY = Math.max(maxY, shape.y + shape.height)
  }
  // About one cell per shape, square whatever the scene's proportions: a
  // scene can be a long strip of roots side by side.
  const spanX = Number.isFinite(maxX - minX) ? maxX - minX : 0, spanY = Number.isFinite(maxY - minY) ? maxY - minY : 0
  const count = Math.max(1, shapes.length)
  const cell = spanX * spanY > 0 ? Math.sqrt(spanX * spanY / count) : Math.max(spanX, spanY) / count || 1
  const originX = Number.isFinite(minX) ? minX : 0, originY = Number.isFinite(minY) ? minY : 0
  const columns = Math.min(4 * count, Math.floor(spanX / cell) + 1), rows = Math.min(4 * count, Math.floor(spanY / cell) + 1)
  const buckets = new Map<number, number[]>(), large: number[] = []
  shapes.forEach((shape, index) => {
    const [x0, x1] = cellRange(shape.x, shape.x + shape.width, originX, cell, columns)
    const [y0, y1] = cellRange(shape.y, shape.y + shape.height, originY, cell, rows)
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > LARGE_SHAPE_CELLS) { large.push(index); return }
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const key = y * columns + x
      const bucket = buckets.get(key)
      if (bucket) bucket.push(index); else buckets.set(key, [index])
    }
  })
  const occupiedColumns = new Map<number, number[]>(), occupiedRows = new Map<number, number[]>()
  for (const key of buckets.keys()) {
    const x = key % columns, y = Math.floor(key / columns)
    const row = occupiedColumns.get(y); if (row) row.push(x); else occupiedColumns.set(y, [x])
    const column = occupiedRows.get(x); if (column) column.push(y); else occupiedRows.set(x, [y])
  }
  for (const list of [...occupiedColumns.values(), ...occupiedRows.values()]) list.sort((a, b) => a - b)
  const order = (value: (shape: Shape) => number) => shapes.map((_, index) => index).sort((a, b) => value(shapes[a]) - value(shapes[b]) || a - b)
  const scene: Scene = { rects, byId, shapes, shapesOf, cell, originX, originY, columns, rows, buckets, occupiedColumns, occupiedRows, large, lanes: {
    x: { near: order(shape => shape.x), far: order(shape => shape.x + shape.width) },
    y: { near: order(shape => shape.y), far: order(shape => shape.y + shape.height) },
  } }
  scenes.set(nodes, scene)
  return scene
}

function cellRange(from: number, to: number, origin: number, cell: number, count: number): [number, number] {
  const clamp = (value: number) => Math.min(count - 1, Math.max(0, Math.floor((value - origin) / cell)))
  return [clamp(from), clamp(to)]
}

/**
 * The lanes a route may use on one axis: the 32 distinct obstacle and
 * reserved edges nearest the middle, then the outermost two. Ties keep the
 * order the edges were listed in. Obstacles are the scene's shapes less the
 * ones `removed` for this route, grown by `clearance`.
 */
function laneValues(scene: Scene, axis: 'x' | 'y', removed: ReadonlySet<number>, clearance: number, reserved: number[], middle: number): number[] {
  const { shapes } = scene, edges = scene.lanes[axis], size = axis === 'x' ? 'width' : 'height'
  // Each value comes from the same arithmetic the obstacle list used.
  const near = (index: number) => shapes[index][axis] - clearance
  const far = (index: number) => (shapes[index][axis] - clearance) + (shapes[index][size] + 2 * clearance)
  const order = (index: number, end: 0 | 1) => index * 2 + end
  interface Cursor { list: number[]; at: number; step: 1 | -1; value: (index: number) => number; end: 0 | 1 }
  const split = (list: number[], value: (index: number) => number) => {
    let lo = 0, hi = list.length
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (value(list[mid]) < middle) lo = mid + 1; else hi = mid }
    return lo
  }
  const nearSplit = split(edges.near, near), farSplit = split(edges.far, far)
  const cursors: Cursor[] = [
    { list: edges.near, at: nearSplit - 1, step: -1, value: near, end: 0 }, { list: edges.near, at: nearSplit, step: 1, value: near, end: 0 },
    { list: edges.far, at: farSplit - 1, step: -1, value: far, end: 1 }, { list: edges.far, at: farSplit, step: 1, value: far, end: 1 },
  ]
  const skip = (cursor: Cursor) => { while (cursor.at >= 0 && cursor.at < cursor.list.length && removed.has(cursor.list[cursor.at])) cursor.at += cursor.step }
  cursors.forEach(skip)
  const extra = reserved.map((value, index) => ({ value, order: Number.MAX_SAFE_INTEGER - reserved.length + index }))
    .sort((a, b) => Math.abs(a.value - middle) - Math.abs(b.value - middle))
  let extraAt = 0
  const chosen: number[] = [], seen = new Set<number>()
  while (chosen.length < 32) {
    let best = Infinity
    for (const cursor of cursors) if (cursor.at >= 0 && cursor.at < cursor.list.length) best = Math.min(best, Math.abs(cursor.value(cursor.list[cursor.at]) - middle))
    if (extraAt < extra.length) best = Math.min(best, Math.abs(extra[extraAt].value - middle))
    if (best === Infinity) break
    // Everything this far from the middle, ordered by where it was first listed.
    const tied = new Map<number, number>()
    const add = (value: number, first: number) => { if (!seen.has(value)) tied.set(value, Math.min(tied.get(value) ?? Infinity, first)) }
    for (const cursor of cursors) {
      while (cursor.at >= 0 && cursor.at < cursor.list.length && Math.abs(cursor.value(cursor.list[cursor.at]) - middle) === best) {
        const index = cursor.list[cursor.at]
        add(cursor.value(index), order(index, cursor.end))
        cursor.at += cursor.step
        skip(cursor)
      }
    }
    while (extraAt < extra.length && Math.abs(extra[extraAt].value - middle) === best) { add(extra[extraAt].value, extra[extraAt].order); extraAt++ }
    for (const [value] of [...tied].sort((a, b) => a[1] - b[1])) { if (chosen.length < 32) chosen.push(value); seen.add(value) }
  }
  const first = edges.near.find(index => !removed.has(index)), last = edges.far.findLast(index => !removed.has(index))
  const low = Math.min(first === undefined ? Infinity : near(first), ...reserved)
  const high = Math.max(last === undefined ? -Infinity : far(last), ...reserved)
  return [...new Set([...chosen, low, high])]
}

/** Route through free gutters, choosing endpoint faces as part of the route.
 * Ancestor containers are context; unrelated cards and frame tabs are obstacles. */
export function routeSheetRelationship(sourceId: string, targetId: string, nodes: readonly Node[], options: RouteOptions = {}): SheetRelationshipRoute | null {
  const scene = sceneOf(nodes)
  const { rects, byId, shapes } = scene
  const sourceRect = rects.get(sourceId), targetRect = rects.get(targetId)
  if (!sourceRect || !targetRect) return null
  const clearance = Math.max(0.01, Math.min(2, sourceRect.width / 25, sourceRect.height / 25, targetRect.width / 25, targetRect.height / 25))
  const lead = Math.max(clearance, Math.min(8, sourceRect.height * .08, targetRect.height * .08))
  const separation = Math.max(clearance * 2, lead * 2)
  const reserved = (options.reserved ?? []).slice(-32)
  const ancestors = new Set<string>()
  for (const id of [sourceId, targetId]) {
    let parent = byId.get(id)?.parentId
    while (parent && !ancestors.has(parent)) { ancestors.add(parent); parent = byId.get(parent)?.parentId }
  }
  // Ancestors are context: only a title tab that does not enclose an endpoint
  // stays in the way. Everything else in the scene is an obstacle.
  const removed = new Set<number>()
  for (const id of ancestors) for (const index of scene.shapesOf.get(id) ?? []) {
    const shape = shapes[index]
    // Very small/collapsed frames can overlap a forcibly revealed descendant.
    // Such chrome cannot be used to enclose the endpoint in an obstacle.
    const enclosesEndpoint = shape.title && [sourceRect, targetRect].some(endpoint => shape.x < endpoint.x + endpoint.width && endpoint.x < shape.x + shape.width && shape.y < endpoint.y + endpoint.height && endpoint.y < shape.y + shape.height)
    if (!shape.title || enclosesEndpoint) removed.add(index)
  }
  // segmentCrossesRect against the shape grown by clearance, without a rect per test.
  const crosses = (a: LivingPoint, b: LivingPoint, index: number) => {
    const shape = shapes[index]
    const x = shape.x - clearance, y = shape.y - clearance, width = shape.width + 2 * clearance, height = shape.height + 2 * clearance
    if (Math.abs(a.x - b.x) < EPS) return a.x > x + EPS && a.x < x + width - EPS &&
      Math.max(a.y, b.y) > y + EPS && Math.min(a.y, b.y) < y + height - EPS
    return a.y > y + EPS && a.y < y + height - EPS &&
      Math.max(a.x, b.x) > x + EPS && Math.min(a.x, b.x) < x + width - EPS
  }
  /** Whether a straight segment runs through any obstacle but the ones named. */
  const blocked = (a: LivingPoint, b: LivingPoint, ignore?: string, alsoIgnore?: string) => {
    const hit = (index: number) => !removed.has(index) && shapes[index].id !== ignore && shapes[index].id !== alsoIgnore && crosses(a, b, index)
    if (scene.large.some(hit)) return true
    const pad = clearance + EPS
    const [x0, x1] = cellRange(Math.min(a.x, b.x) - pad, Math.max(a.x, b.x) + pad, scene.originX, scene.cell, scene.columns)
    const [y0, y1] = cellRange(Math.min(a.y, b.y) - pad, Math.max(a.y, b.y) + pad, scene.originY, scene.cell, scene.rows)
    // Walk the shorter side of the box; along the longer one visit occupied cells only.
    const wide = x1 - x0 >= y1 - y0
    const [from, to, low, high, occupied] = wide ? [y0, y1, x0, x1, scene.occupiedColumns] : [x0, x1, y0, y1, scene.occupiedRows]
    for (let line = from; line <= to; line++) {
      const cells = occupied.get(line)
      if (!cells) continue
      let lo = 0, hi = cells.length
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (cells[mid] < low) lo = mid + 1; else hi = mid }
      for (let i = lo; i < cells.length && cells[i] <= high; i++) {
        if (scene.buckets.get(wide ? line * scene.columns + cells[i] : cells[i] * scene.columns + line)!.some(hit)) return true
      }
    }
    return false
  }
  const ports = (id: string, rect: LivingRect, fraction = .5): Port[] => {
    const tab = folderTabOf(byId.get(id)!)
    const body = bodyRect(rect, tab)
    return (['top', 'right', 'bottom', 'left'] as const).map(side => {
      const point = side === 'top' ? { x: rect.x + (tab ? tab.exposedFrom + (rect.width - tab.exposedFrom) * fraction : rect.width * fraction), y: body.y }
        : side === 'bottom' ? { x: rect.x + rect.width * fraction, y: rect.y + rect.height }
        : { x: side === 'left' ? rect.x : rect.x + rect.width, y: body.y + body.height * fraction }
      const stub = { x: point.x + (side === 'left' ? -lead : side === 'right' ? lead : 0), y: point.y + (side === 'top' ? -lead : side === 'bottom' ? lead : 0) }
      return { side, point, stub }
    }).filter(port => !blocked(port.point, port.stub, id))
  }
  const starts = ports(sourceId, sourceRect, options.sourceFraction), ends = ports(targetId, targetRect, options.targetFraction)
  const clear = (a: LivingPoint, b: LivingPoint) => !blocked(a, b)
  const finish = (start: Port, end: Port, middle: LivingPoint[]): SheetRelationshipRoute | null => {
    const points = shape(start, end, middle)
    return points && draw(start, end, points)
  }
  const draw = (start: Port, end: Port, points: LivingPoint[]): SheetRelationshipRoute =>
    ({ points, path: points.map((point, i) => `${i ? 'L' : 'M'}${point.x} ${point.y}`).join(''), sourceSide: start.side, targetSide: end.side, cornerRadius: clearance })
  /** The route's corners, or null when its ends or corners are not allowed. */
  const shape = (start: Port, end: Port, middle: LivingPoint[]): LivingPoint[] | null => {
    const points = simplify([start.point, ...middle, end.point])
    // A terminal must approach its face normally, and no corner may double
    // back on itself. Tiny reverse stubs make arrowheads appear to bend.
    const normal = (side: LivingAnchorSide, a: LivingPoint, b: LivingPoint) => side === 'left' ? b.x < a.x && b.y === a.y : side === 'right' ? b.x > a.x && b.y === a.y : side === 'top' ? b.y < a.y && b.x === a.x : b.y > a.y && b.x === a.x
    if (points.length < 2 || !normal(start.side, points[0], points[1]) || !normal(end.side, points.at(-1)!, points.at(-2)!)) return null
    for (let i = 1; i < points.length - 1; i++) {
      const a = points[i - 1], b = points[i], c = points[i + 1]
      if ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) < -EPS) return null
    }
    return points
  }
  const xs = laneValues(scene, 'x', removed, clearance, reserved.flatMap(route => route.points.flatMap(p => [p.x - separation, p.x + separation])), (sourceRect.x + targetRect.x) / 2)
  const ys = laneValues(scene, 'y', removed, clearance, reserved.flatMap(route => route.points.flatMap(p => [p.y - separation, p.y + separation])), (sourceRect.y + targetRect.y) / 2)
  /** Infinity as soon as `floor` plus the congestion so far exceeds `limit`. */
  // A reserved route or segment farther than `separation` from a segment adds
  // nothing to it. Each box is left, right, top, bottom, grown by separation.
  const reachOf = (a: LivingPoint, b: LivingPoint, into: Float64Array, at: number) => {
    into[at] = Math.min(a.x, b.x) - separation; into[at + 1] = Math.max(a.x, b.x) + separation
    into[at + 2] = Math.min(a.y, b.y) - separation; into[at + 3] = Math.max(a.y, b.y) + separation
  }
  const reach = reserved.map(route => {
    const xs = route.points.map(p => p.x), ys = route.points.map(p => p.y)
    const segments = new Float64Array(route.points.length * 4)
    for (let j = 1; j < route.points.length; j++) reachOf(route.points[j - 1], route.points[j], segments, j * 4)
    return { left: Math.min(...xs) - separation, right: Math.max(...xs) + separation, top: Math.min(...ys) - separation, bottom: Math.max(...ys) + separation, segments }
  })
  const congestion = (points: LivingPoint[], floor = 0, limit = Infinity) => {
    let cost = 0
    for (let i = 1; i < points.length; i++) for (let k = 0; k < reserved.length; k++) {
      const a = points[i - 1], b = points[i], box = reach[k]
      if (Math.max(a.x, b.x) < box.left || Math.min(a.x, b.x) > box.right || Math.max(a.y, b.y) < box.top || Math.min(a.y, b.y) > box.bottom) continue
      const route = reserved[k], segments = box.segments
      const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x), top = Math.min(a.y, b.y), bottom = Math.max(a.y, b.y)
      for (let j = 1; j < route.points.length; j++) {
      if (right < segments[j * 4] || left > segments[j * 4 + 1] || bottom < segments[j * 4 + 2] || top > segments[j * 4 + 3]) continue
      const c = route.points[j - 1], d = route.points[j]
      const vertical = a.x === b.x, otherVertical = c.x === d.x
      if (vertical === otherVertical) {
        const apart = Math.abs(vertical ? a.x - c.x : a.y - c.y)
        const overlap = Math.min(Math.max(vertical ? a.y : a.x, vertical ? b.y : b.x), Math.max(vertical ? c.y : c.x, vertical ? d.y : d.x)) - Math.max(Math.min(vertical ? a.y : a.x, vertical ? b.y : b.x), Math.min(vertical ? c.y : c.x, vertical ? d.y : d.x))
        if (apart < separation && overlap > 0) cost += overlap * 10 * (1 - apart / separation)
      } else {
        const v0 = vertical ? a : c, v1 = vertical ? b : d, h0 = vertical ? c : a, h1 = vertical ? d : b
        if (v0.x > Math.min(h0.x, h1.x) + EPS && v0.x < Math.max(h0.x, h1.x) - EPS && h0.y > Math.min(v0.y, v1.y) + EPS && h0.y < Math.max(v0.y, v1.y) - EPS) cost += lead * 6
      }
      if (floor + cost > limit) return Infinity
      }
    }
    return cost
  }
  // The cheapest clear candidate wins; the first listed wins a tie. Length and
  // bends cost nothing to work out, and congestion only adds to them, so
  // candidates are tried cheapest first and the clearance checks, the
  // expensive part, stop once nothing left can win.
  interface Candidate { start: Port; end: Port; middle: LivingPoint[]; direct: boolean; points: LivingPoint[]; floor: number; order: number }
  const candidates: Candidate[] = []
  for (const start of starts) for (const end of ends) {
    if (sourceId === targetId && start.side === end.side) continue
    const a = start.stub, b = end.stub
    const direct = start.point.x === end.point.x || start.point.y === end.point.y
    const middles = [...direct ? [[]] : [],
      [a, { x: a.x, y: b.y }, b], [a, { x: b.x, y: a.y }, b],
      ...xs.map(x => [a, { x, y: a.y }, { x, y: b.y }, b]),
      ...ys.map(y => [a, { x: a.x, y }, { x: b.x, y }, b]),
    ]
    middles.forEach((middle, i) => {
      const points = shape(start, end, middle)
      if (!points) return
      const length = points.reduce((sum, point, i) => sum + (i ? distance(points[i - 1], point) : 0), 0)
      candidates.push({ start, end, middle, direct: direct && i === 0, points, floor: length + (points.length - 2) * lead * 3, order: candidates.length })
    })
  }
  candidates.sort((a, b) => a.floor - b.floor || a.order - b.order)
  let best: Candidate | null = null, bestCost = Infinity, bestOrder = Infinity
  for (const candidate of candidates) {
    if (candidate.floor > bestCost || candidate.floor === bestCost && candidate.order > bestOrder) break
    const cost = candidate.floor + congestion(candidate.points, candidate.floor, bestCost)
    if (cost === Infinity) continue
    if (candidate.direct ? blocked(candidate.start.point, candidate.end.point, sourceId, targetId)
      : candidate.middle.some((point, i) => i > 0 && !clear(candidate.middle[i - 1], point))) continue
    if (cost < bestCost || cost === bestCost && candidate.order < bestOrder) { best = candidate; bestCost = cost; bestOrder = candidate.order }
  }
  if (best) return draw(best.start, best.end, best.points)
  // A visibility grid is the uncommon fallback for several staggered obstacles.
  // Bound the search; never fall back to drawing through a card.
  const gridX = [...new Set([...xs, ...starts.map(p => p.stub.x), ...ends.map(p => p.stub.x)])].sort((a, b) => a - b)
  const gridY = [...new Set([...ys, ...starts.map(p => p.stub.y), ...ends.map(p => p.stub.y)])].sort((a, b) => a - b)
  const cell = (p: LivingPoint) => gridY.indexOf(p.y) * gridX.length + gridX.indexOf(p.x)
  const point = (index: number): LivingPoint => ({ x: gridX[index % gridX.length], y: gridY[Math.floor(index / gridX.length)] })
  const queue: { cell: number; cost: number; origin: number }[] = []
  const push = (value: typeof queue[number]) => {
    queue.push(value)
    let index = queue.length - 1
    while (index > 0) {
      const parent = (index - 1) >> 1
      if (queue[parent].cost <= value.cost) break
      queue[index] = queue[parent]; index = parent
    }
    queue[index] = value
  }
  const pop = () => {
    const first = queue[0], last = queue.pop()!
    if (queue.length) {
      let index = 0
      while (index * 2 + 1 < queue.length) {
        let child = index * 2 + 1
        if (child + 1 < queue.length && queue[child + 1].cost < queue[child].cost) child++
        if (queue[child].cost >= last.cost) break
        queue[index] = queue[child]; index = child
      }
      queue[index] = last
    }
    return first
  }
  const costs = new Map<number, number>(), previous = new Map<number, number>()
  starts.forEach((start, origin) => { const key = cell(start.stub); push({ cell: key, cost: 0, origin }); costs.set(key, 0) })
  let steps = 0
  while (queue.length && steps++ < 10000) {
    const current = pop()
    if (costs.get(current.cell) !== current.cost) continue
    const start = starts[current.origin]
    const end = ends.find(end => cell(end.stub) === current.cell && !(sourceId === targetId && start.side === end.side))
    if (end) {
      const middle = [point(current.cell)]
      let cursor = current.cell
      while (previous.has(cursor)) { cursor = previous.get(cursor)!; middle.unshift(point(cursor)) }
      const route = finish(start, end, middle)
      if (route) return route
    }
    const x = current.cell % gridX.length, y = Math.floor(current.cell / gridX.length)
    const neighbours = [x > 0 ? current.cell - 1 : -1, x + 1 < gridX.length ? current.cell + 1 : -1,
      y > 0 ? current.cell - gridX.length : -1, y + 1 < gridY.length ? current.cell + gridX.length : -1]
    for (const next of neighbours) {
      if (next < 0 || !clear(point(current.cell), point(next))) continue
      const cost = current.cost + distance(point(current.cell), point(next))
      if (cost >= (costs.get(next) ?? Infinity)) continue
      costs.set(next, cost); previous.set(next, current.cell)
      push({ cell: next, cost, origin: current.origin })
    }
  }
  return null
}

/** Separate incident ports and retain routed gutters across camera/selection
 * changes. The complete topology supplies stable slots; only requested edges
 * are solved. Cached routes reserve their lanes for subsequent connections. */
export function createSheetRelationshipRouter() {
  let signature = ''
  const cache = new Map<string, SheetRelationshipRoute | null>()
  // The routes found so far, in order: each new route keeps clear of the last few.
  let found: SheetRelationshipRoute[] = []
  let slots = new Map<string, number>()
  return (edges: Edge[], nodes: readonly Node[], topology: Edge[] = edges) => {
    const geometry = nodes.map(node => {
      const size = nodeSize(node)
      return [node.id, node.parentId, node.type, node.position.x, node.position.y, size.width, size.height,
        node.data.depth, node.data.name, node.data.umlKind, node.data.presentationScale].join(':')
    }).join('|')
    const topologyKey = topology.map(edge => `${edge.id}:${edge.source}:${edge.target}`).sort().join('|')
    const nextSignature = `${geometry}#${topologyKey}`
    if (signature !== nextSignature) {
      signature = nextSignature; cache.clear(); found = []; slots = new Map()
      const { rects } = sceneOf(nodes)
      const incidents = new Map<string, Array<{ key: string; other: string }>>()
      for (const edge of topology) for (const [id, other, end] of [[edge.source, edge.target, 'source'], [edge.target, edge.source, 'target']]) {
        const list = incidents.get(id) ?? []; list.push({ key: `${edge.id}:${end}`, other }); incidents.set(id, list)
      }
      for (const list of incidents.values()) {
        list.sort((a, b) => {
          const ar = rects.get(a.other), br = rects.get(b.other)
          return (ar?.y ?? 0) - (br?.y ?? 0) || (ar?.x ?? 0) - (br?.x ?? 0) || a.key.localeCompare(b.key)
        })
        list.forEach((item, index) => slots.set(item.key, (index + 1) / (list.length + 1)))
      }
    }
    const routed = new Map<string, SheetRelationshipRoute | null>()
    for (const edge of [...edges].sort((a, b) => a.id.localeCompare(b.id))) {
      const key = `${edge.id}\0${edge.source}\0${edge.target}`
      if (!cache.has(key)) {
        // Room for every connection on the sheet: an evicted route was solved
        // again on the next render, against different neighbours.
        if (cache.size >= Math.max(512, topology.length)) {
          cache.delete(cache.keys().next().value!)
          found = [...cache.values()].filter((route): route is SheetRelationshipRoute => route !== null)
        }
        const route = routeSheetRelationship(edge.source, edge.target, nodes, {
          sourceFraction: slots.get(`${edge.id}:source`), targetFraction: slots.get(`${edge.id}:target`),
          reserved: found.slice(-32),
        })
        cache.set(key, route)
        if (route) found.push(route)
      }
      routed.set(edge.id, cache.get(key)!)
    }
    return edges.map(edge => {
      const route = routed.get(edge.id)
      return { ...edge, sourceHandle: route ? `source-${route.sourceSide}` : edge.sourceHandle,
        targetHandle: route ? `target-${route.targetSide}` : edge.targetHandle,
        data: { ...edge.data, sheetRelationship: true, sheetRoute: route } }
    })
  }
}

/** Include the actual gutter path, not just its two endpoint boxes. */
export function sheetRelationshipBounds(route: SheetRelationshipRoute, source: LivingRect, target: LivingRect): LivingRect {
  const xs = [source.x, source.x + source.width, target.x, target.x + target.width, ...route.points.map(p => p.x)]
  const ys = [source.y, source.y + source.height, target.y, target.y + target.height, ...route.points.map(p => p.y)]
  const x = Math.min(...xs), y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

export function sheetRelationshipInk(route: SheetRelationshipRoute, zoom: number) {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const tip = route.points.at(-1)!, before = route.points.at(-2)!
  const length = Math.max(EPS, distance(tip, before))
  const dx = (tip.x - before.x) / length, dy = (tip.y - before.y) / length
  const arrowLength = Math.min(8 / scale, length * .8)
  const halfWidth = Math.min(3.5 / scale, arrowLength * .4375)
  const back = { x: tip.x - dx * arrowLength, y: tip.y - dy * arrowLength }
  return { strokeWidth: 1.25 / scale, dash: `${5 / scale} ${4 / scale}`, interactionWidth: 10 / scale, arrowLength,
    arrow: `M${tip.x} ${tip.y}L${back.x - dy * halfWidth} ${back.y + dx * halfWidth}L${back.x + dy * halfWidth} ${back.y - dx * halfWidth}Z` }
}
