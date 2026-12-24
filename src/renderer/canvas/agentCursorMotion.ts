import type { LivingRect } from './livingEdgeGeometry.ts'

/** Motion geometry for agent cursors, kept pure so it can be tested. */

export interface CursorMotion { x: number; y: number; vx: number; vy: number }
export interface Point { x: number; y: number }

/**
 * Spring stiffness. Critically damped, it covers a move in about 0.7 s:
 * quick enough to keep up with an agent, slow enough to follow with the eye.
 */
export const CURSOR_STIFFNESS = 48
const CURSOR_DAMPING = 2 * Math.sqrt(CURSOR_STIFFNESS)

/** The sides a thought bubble tries, per reach: right below, right above, left below, left above, under, over. */
const BUBBLE_SIDES = 6
const BUBBLE_REACH = [16, 40, 72, 112, 160]
const BUBBLE_MARGIN = 8
const BUBBLE_PAD = 6

/**
 * Where a cursor's thought bubble goes, as its top-left corner from the
 * cursor in screen pixels: the first clear spot of the sides above, nearest
 * first, inside the view and off everything in `blocked` (other bubbles,
 * cursors, the strip and minimap). The side it had (`previous`) wins while it
 * is still clear, so a bubble does not hop between equal sides. With nowhere
 * clear, the spot that covers least.
 */
export function bubblePlacement(
  cursor: Point, size: { width: number; height: number }, view: { width: number; height: number },
  blocked: readonly LivingRect[], previous?: number,
): { x: number; y: number; side: number; clear: boolean } {
  const { width: w, height: h } = size
  const offset = (side: number) => {
    const g = BUBBLE_REACH[Math.floor(side / BUBBLE_SIDES)]
    switch (side % BUBBLE_SIDES) {
      case 0: return { x: g, y: g * 0.5 }
      case 1: return { x: g, y: -h - g * 0.5 }
      case 2: return { x: -w - g, y: g * 0.5 }
      case 3: return { x: -w - g, y: -h - g * 0.5 }
      case 4: return { x: -w / 2, y: g + 6 }
      default: return { x: -w / 2, y: -h - g - 6 }
    }
  }
  const cost = (side: number) => {
    const { x, y } = offset(side)
    const left = cursor.x + x, top = cursor.y + y
    const outside = Math.max(0, BUBBLE_MARGIN - left) + Math.max(0, left + w - view.width + BUBBLE_MARGIN)
      + Math.max(0, BUBBLE_MARGIN - top) + Math.max(0, top + h - view.height + BUBBLE_MARGIN)
    let covered = 0
    for (const rect of blocked) {
      const ox = Math.min(left + w, rect.x + rect.width + BUBBLE_PAD) - Math.max(left, rect.x - BUBBLE_PAD)
      const oy = Math.min(top + h, rect.y + rect.height + BUBBLE_PAD) - Math.max(top, rect.y - BUBBLE_PAD)
      if (ox > 0 && oy > 0) covered += ox * oy
    }
    return outside * h * 4 + covered
  }
  const count = BUBBLE_REACH.length * BUBBLE_SIDES
  let best = 0, bestCost = Infinity
  for (let side = 0; side < count; side++) {
    const c = cost(side)
    if (c === 0) {
      // Its old side, if clear at the same reach, keeps it from hopping; a
      // nearer reach coming clear draws it back in.
      const ring = Math.floor(side / BUBBLE_SIDES)
      const keep = previous !== undefined && Math.floor(previous / BUBBLE_SIDES) === ring && previous < count && cost(previous) === 0
      const chosen = keep ? previous : side
      return { ...offset(chosen), side: chosen, clear: true }
    }
    if (c < bestCost) { best = side; bestCost = c }
  }
  return { ...offset(best), side: best, clear: false }
}

/**
 * Where a cursor sits on what it is working on, in flow coordinates.
 * On one visible file it rests just inside the bottom-right corner, clear of
 * the name, a fixed distance on screen at any zoom. On a container holding a
 * hidden file, and between several files, it sits at their middle.
 */
export function cursorAnchor(spots: readonly LivingRect[], hidden: boolean, zoom: number): Point | null {
  if (!spots.length) return null
  if (spots.length === 1) {
    const rect = spots[0]
    if (hidden) return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    const insetX = Math.min(20 / zoom, rect.width / 2)
    const insetY = Math.min(16 / zoom, rect.height / 2)
    return { x: rect.x + rect.width - insetX, y: rect.y + rect.height - insetY }
  }
  const x = spots.reduce((sum, rect) => sum + rect.x + rect.width / 2, 0) / spots.length
  const y = spots.reduce((sum, rect) => sum + rect.y + rect.height / 2, 0) / spots.length
  return { x, y }
}

/**
 * Advances the spring one frame toward `target`. Velocity carries across a
 * change of target, so a new step mid-flight curves rather than snaps.
 * Returns true once it has settled (and snaps the last fraction of a pixel).
 */
export function cursorSpring(motion: CursorMotion, target: Point, dt: number, zoom: number): boolean {
  motion.vx += (CURSOR_STIFFNESS * (target.x - motion.x) - CURSOR_DAMPING * motion.vx) * dt
  motion.vy += (CURSOR_STIFFNESS * (target.y - motion.y) - CURSOR_DAMPING * motion.vy) * dt
  motion.x += motion.vx * dt
  motion.y += motion.vy * dt
  const distance = Math.hypot(target.x - motion.x, target.y - motion.y) * zoom
  const speed = Math.hypot(motion.vx, motion.vy) * zoom
  if (distance < 0.35 && speed < 3) {
    Object.assign(motion, { x: target.x, y: target.y, vx: 0, vy: 0 })
    return true
  }
  return false
}

/**
 * A cursor off screen is pinned to the edge, on the line from the middle of
 * the view toward it, pointing the way. Null while it is on screen.
 */
export function edgePoint(at: Point, width: number, height: number, margin = 16): { point: Point; angle: number } | null {
  if (at.x >= margin && at.x <= width - margin && at.y >= margin && at.y <= height - margin) return null
  const cx = width / 2, cy = height / 2
  const dx = at.x - cx, dy = at.y - cy
  const sx = dx === 0 ? Infinity : (width / 2 - margin) / Math.abs(dx)
  const sy = dy === 0 ? Infinity : (height / 2 - margin) / Math.abs(dy)
  const scale = Math.min(sx, sy)
  return { point: { x: cx + dx * scale, y: cy + dy * scale }, angle: Math.atan2(dy, dx) }
}

