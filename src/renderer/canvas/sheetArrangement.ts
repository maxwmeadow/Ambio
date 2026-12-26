import type { SiblingRect } from './incrementalFrameLayout'
import { placeNearest } from './packing.ts'

/** Where the Floor shows a sheet's top-level item (its middle), and whether the sheet closes the gaps the Floor's other systems leave around it. */
export interface SheetHome { x: number; y: number; gather: boolean }

interface Placed { x: number; y: number; width: number; height: number }

/** The smallest distance from `from` toward or past `to`, in steps of the whole way, at which a box clears everything placed. */
function firstClear(size: { width: number; height: number }, from: { x: number; y: number }, step: { x: number; y: number }, placed: readonly Placed[], gap: number): number {
  const blocked: Array<[number, number]> = []
  for (const other of placed) {
    let start = -Infinity, end = Infinity
    for (const axis of ['x', 'y'] as const) {
      const extent = axis === 'x' ? 'width' : 'height'
      const reach = (size[extent] + other[extent]) / 2 + gap
      const apart = other[axis] - from[axis]
      if (Math.abs(step[axis]) < 1e-9) {
        if (Math.abs(apart) >= reach - 1e-6) { start = Infinity; break }
        continue
      }
      const near = (apart - Math.sign(step[axis]) * reach) / step[axis]
      const far = (apart + Math.sign(step[axis]) * reach) / step[axis]
      start = Math.max(start, near); end = Math.min(end, far)
    }
    if (start < end - 1e-6) blocked.push([start, end])
  }
  blocked.sort((a, b) => a[0] - b[0])
  let at = 0
  for (const [start, end] of blocked) if (start < at + 1e-6 && end > at) at = end
  return at
}

/**
 * Bring a sheet's systems together. A sheet shows a few of the Floor's
 * systems, which would otherwise stand as far apart as the Floor's others
 * keep them. Each keeps the direction the Floor has it in from the middle and
 * comes in until it meets the ones already there, so nothing overlaps and the
 * sheet still reads like the Floor. Boxes and results are by their middles.
 */
export function gatherSheetRoots(items: ReadonlyArray<{ id: string; width: number; height: number; home: { x: number; y: number } }>, gap: number): Map<string, { x: number; y: number }> {
  const spots = new Map<string, { x: number; y: number }>()
  if (!items.length) return spots
  const middle = {
    x: items.reduce((sum, item) => sum + item.home.x, 0) / items.length,
    y: items.reduce((sum, item) => sum + item.home.y, 0) / items.length,
  }
  const away = (item: { home: { x: number; y: number } }) => Math.hypot(item.home.x - middle.x, item.home.y - middle.y)
  const placed: Placed[] = []
  for (const item of [...items].sort((a, b) => away(a) - away(b) || a.id.localeCompare(b.id))) {
    const step = { x: item.home.x - middle.x, y: item.home.y - middle.y }
    if (Math.hypot(step.x, step.y) < 1) { step.x = 1; step.y = 0 }
    const t = firstClear(item, middle, step, placed, gap)
    const spot = { x: middle.x + step.x * t, y: middle.y + step.y * t }
    // Coming in along the line can leave room on one axis: take that up too.
    for (const axis of ['y', 'x', 'y'] as const) {
      const left = middle[axis] - spot[axis]
      if (Math.abs(left) < 1) continue
      // Walk back out from the middle: the first clear place on this axis.
      const from = { ...spot, [axis]: middle[axis] }
      const back = { x: 0, y: 0, [axis]: -left }
      const clear = firstClear(item, from, back, placed, gap)
      if (clear < 1) spot[axis] = middle[axis] - left * clear
    }
    placed.push({ ...spot, width: item.width, height: item.height })
    spots.set(item.id, spot)
  }
  return spots
}

export interface SheetRoot { id: string; x: number; y: number; width: number; height: number; /** Placed on this sheet by a person or an agent: it stays. */ placed: boolean; home?: SheetHome; /** Where it was put before, when nothing else says. */ kept?: { x: number; y: number } }

/** Top-left corners for the top-level items a sheet may arrange. Those with nowhere on the Floor are left out when they have no earlier place; the caller finds them room. */
export function arrangeSheetRoots(roots: readonly SheetRoot[], gap: number): { spots: Map<string, { x: number; y: number }>; homeless: SheetRoot[]; occupied: SiblingRect[] } {
  // Items placed on this sheet still take part from their Floor place, so moving one by hand does not shift the rest.
  const gathered = gatherSheetRoots(roots.flatMap(root => root.home?.gather ? [{ id: root.id, width: root.width, height: root.height, home: root.home }] : []), gap)
  const occupied: SiblingRect[] = roots.filter(root => root.placed).map(({ x, y, width, height }) => ({ x, y, width, height }))
  const spots = new Map<string, { x: number; y: number }>()
  const homeless: SheetRoot[] = []
  const put = (root: SheetRoot, preferred: { x: number; y: number }) => {
    const spot = placeNearest(root, occupied, { baseGap: gap, preferred }) ?? preferred
    spots.set(root.id, spot)
    occupied.push({ ...spot, width: root.width, height: root.height })
  }
  for (const root of roots) {
    if (root.placed) continue
    const middle = gathered.get(root.id) ?? root.home
    if (middle) put(root, { x: middle.x - root.width / 2, y: middle.y - root.height / 2 })
  }
  for (const root of roots) {
    if (root.placed || root.home) continue
    if (root.kept) put(root, root.kept)
    else homeless.push(root)
  }
  return { spots, homeless, occupied }
}
