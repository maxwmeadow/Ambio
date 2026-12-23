import type { LivingRect } from './livingEdgeGeometry.ts'

/** Where a question's tag goes on its system, and how it moves there. Kept free of the page so it can be tested. */

export const TAG_WIDTH = 260
export const TAG_HEIGHT = 50
export const SLIP_HEIGHT = 34
export const MARK = { width: 28, height: 26 }
/** A system narrower than this on screen has room for the mark only. */
export const TAG_MIN_NODE = 150
const EDGE = 8
/** Clearance a tag keeps, and the larger one it needs before a mark grows back, so it never flickers. */
const KEEP = 4, GROW = 12

export type TagPlace = 'top' | 'bottom' | 'mark'

/** Where the tag hangs, for a system's box and its body's top edge (all in screen pixels). */
export function tagRect(place: 'top' | 'bottom', node: LivingRect, shoulder: number, left: number): LivingRect {
  return { x: node.x + left, y: place === 'top' ? shoulder - TAG_HEIGHT : node.y + node.height, width: TAG_WIDTH, height: TAG_HEIGHT }
}

const near = (a: LivingRect, b: LivingRect, by: number) =>
  a.x < b.x + b.width + by && a.x + a.width > b.x - by && a.y < b.y + b.height + by && a.y + a.height > b.y - by

/**
 * The form a tag takes now: on the top edge, else under the bottom one, else
 * the mark. It shrinks at once when its room goes; it grows back or changes
 * sides only while the map is `still`.
 */
export function nextPlace(now: TagPlace, at: { node: LivingRect; shoulder: number; left: number }, view: { width: number; height: number }, solids: readonly LivingRect[], still: boolean): TagPlace {
  if (at.node.width < TAG_MIN_NODE) return 'mark'
  const by = now === 'mark' ? GROW : KEEP
  const clear = (place: 'top' | 'bottom') => {
    const rect = tagRect(place, at.node, at.shoulder, at.left)
    return rect.x >= EDGE && rect.y >= EDGE && rect.x + rect.width <= view.width - EDGE && rect.y + rect.height <= view.height - EDGE
      && !solids.some(solid => near(rect, solid, by))
  }
  if (still) return clear('top') ? 'top' : clear('bottom') ? 'bottom' : 'mark'
  return now === 'mark' || clear(now) ? now : 'mark'
}

/** One eased value on its way somewhere. */
export interface Tween { v: number; from: number; to: number; at: number; ms: number }
export const tween = (v = 0): Tween => ({ v, from: v, to: v, at: 0, ms: 1 })
export function aim(t: Tween, to: number, ms: number, now: number): void {
  if (t.to === to) return
  Object.assign(t, { from: t.v, to, at: now, ms })
  if (ms <= 0) t.v = t.from = to
}
/** Moves it on; true while it still moves. */
export function advance(t: Tween, now: number): boolean {
  if (t.v === t.to) return false
  const p = Math.max(0, Math.min(1, (now - t.at) / Math.max(1, t.ms)))
  t.v = p >= 1 ? t.to : t.from + (t.to - t.from) * (1 - Math.pow(1 - p, 3.4))
  return p < 1
}
