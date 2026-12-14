/** Shared layout for the desktop and phone team marks. */
export const BADGE_SIZE = 25
export const MAX_VISUAL_SLICES = 4
const EPS = 1e-6

interface Point {
  x: number
  y: number
}

export interface ClientSlice {
  clipPath: string
  xPct: number
  yPct: number
  sizePx: number
}

export interface SlashLine {
  x1: number
  y1: number
  x2: number
  y2: number
}

function clipHalfPlane(points: Point[], keep: (p: Point) => boolean, intersect: (a: Point, b: Point) => Point): Point[] {
  if (points.length === 0) return []
  const result: Point[] = []
  let prev = points[points.length - 1]
  let prevIn = keep(prev)
  for (const curr of points) {
    const currIn = keep(curr)
    if (currIn) {
      if (!prevIn) result.push(intersect(prev, curr))
      result.push(curr)
    } else if (prevIn) {
      result.push(intersect(prev, curr))
    }
    prev = curr
    prevIn = currIn
  }
  return result.filter((pt, idx) => {
    const next = result[(idx + 1) % result.length]
    return Math.hypot(pt.x - next.x, pt.y - next.y) > EPS
  })
}

const intersectSum = (c: number) => (a: Point, b: Point): Point => {
  const sa = a.x + a.y
  const sb = b.x + b.y
  const t = Math.abs(sb - sa) < EPS ? 0 : (c - sa) / (sb - sa)
  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }
}

const pct = (value: number) => `${Math.round(value * 1000) / 10}%`

/**
 * Compute diagonal `/` polygon slices across `[0, 1]^2` for `count` clients.
 * Splits along `x + y = 2k / count` so 2 clients split 50/50, 3 split into
 * thirds, and so on.
 */
export function diagonalSlices(count: number): ClientSlice[] {
  if (count <= 1) return [{ clipPath: 'none', xPct: 50, yPct: 50, sizePx: 17 }]
  const square: Point[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]
  const slices: ClientSlice[] = []
  for (let i = 0; i < count; i++) {
    const a = (2 * i) / count
    const b = (2 * (i + 1)) / count
    let poly = clipHalfPlane(square, p => p.x + p.y >= a - EPS, intersectSum(a))
    poly = clipHalfPlane(poly, p => p.x + p.y <= b + EPS, intersectSum(b))
    const cornerOffset = Math.max(0.16, 0.293 * (2 / count))
    const coord = i === 0
      ? cornerOffset
      : i === count - 1
        ? 1 - cornerOffset
        : ((a + b) / 2) / 2
    const scale = count === 2 ? 0.44 : count === 3 ? (i === 1 ? 0.4 : 0.36) : 0.31
    slices.push({
      clipPath: `polygon(${poly.map(pt => `${pct(pt.x)} ${pct(pt.y)}`).join(', ')})`,
      xPct: Math.round(coord * 1000) / 10,
      yPct: Math.round(coord * 1000) / 10,
      sizePx: Math.max(7, Math.round(BADGE_SIZE * scale)),
    })
  }
  return slices
}

/** Coordinates for `/` divider lines in a `25x25` badge SVG. */
export function diagonalSlashes(count: number): SlashLine[] {
  if (count <= 1) return []
  const lines: SlashLine[] = []
  for (let k = 1; k < count; k++) {
    const c = (2 * k) / count
    if (c <= 1) {
      lines.push({ x1: 0, y1: c * BADGE_SIZE, x2: c * BADGE_SIZE, y2: 0 })
    } else {
      const offset = (c - 1) * BADGE_SIZE
      lines.push({ x1: offset, y1: BADGE_SIZE, x2: BADGE_SIZE, y2: offset })
    }
  }
  return lines
}
