import type { FrameGeometry } from './frameGeometry.ts'
import { placeNearest } from './packing.ts'

export interface FramePlacementCandidate {
  id: string
  parentId: string | null
  /**
   * Persisted geometry must be registered before other authored positions,
   * and every authored position must be registered before an incoming node is
   * packed into the remaining space. A spot already given to a node that is
   * not saved yet (2) is taken too, so it comes before the nodes that still
   * need one (3): otherwise two that arrive one after the other share a spot.
   */
  placementPriority: 0 | 1 | 2 | 3
}

export function canPersistGeneratedFrame(
  nodeType: 'system' | 'file' | 'infra',
  semanticParentId: string | null,
): boolean {
  return nodeType !== 'file' || semanticParentId !== null
}

/**
 * Produce a deterministic placement order without relying on API/database
 * insertion order. This is essential for incremental indexing: an incoming
 * node must see every persisted sibling as occupied even when that sibling
 * appears later in the semantic snapshot.
 */
export function orderFramePlacementCandidates<T extends FramePlacementCandidate>(
  candidates: readonly T[],
): T[] {
  return [...candidates].sort((left, right) => {
    const leftParent = left.parentId ?? ''
    const rightParent = right.parentId ?? ''
    return leftParent.localeCompare(rightParent) ||
      left.placementPriority - right.placementPriority ||
      left.id.localeCompare(right.id)
  })
}

/**
 * Containers keep their authored dimensions as a minimum, but grow when a
 * newly indexed child would otherwise be clipped or stacked outside them.
 * Existing children never cause a persisted frame to shrink or move.
 */
export function growFrameToContainChildren(
  frame: FrameGeometry,
  children: readonly FrameGeometry[],
  padding: number,
): FrameGeometry {
  // Children are authored in the frame's CONTENT space; the frame's own width
  // and height are in its own. A compressed interior genuinely occupies less of
  // the frame, so the child extents convert before they are compared.
  const interior = frame.interiorScale > 0 ? frame.interiorScale : 1
  let right = 0
  let bottom = 0
  for (const child of children) {
    right = Math.max(right, (child.x + child.width * child.scale) * interior)
    bottom = Math.max(bottom, (child.y + child.height * child.scale) * interior)
  }
  return {
    ...frame,
    width: Math.max(frame.width, right + padding),
    height: Math.max(frame.height, bottom + padding),
  }
}

/**
 * Keep a frame's size and shrink everything inside it until its children fit.
 *
 * Used when a child outgrows a frame whose own size is settled: growing the
 * frame would push its neighbours and every frame above it, so the frame's
 * interior compresses instead (Max, 2026-11-11). The children keep their
 * arrangement. The shrink is anchored at the top-left of the children, not the
 * frame's corner, so the first child stays exactly where it is and clear of
 * the frame's title; the rest close in toward it. Returns undefined when the
 * children already fit.
 */
export function compressFrameToContainChildren(
  frame: FrameGeometry,
  children: readonly FrameGeometry[],
  padding: number,
): { frame: FrameGeometry; children: FrameGeometry[] } | undefined {
  if (children.length === 0) return undefined
  const interior = frame.interiorScale > 0 ? frame.interiorScale : 1
  // Children in content units; the frame shows them at interiorScale.
  let left = Infinity, top = Infinity, right = 0, bottom = 0
  for (const child of children) {
    left = Math.min(left, child.x)
    top = Math.min(top, child.y)
    right = Math.max(right, child.x + child.width * child.scale)
    bottom = Math.max(bottom, child.y + child.height * child.scale)
  }
  const roomX = frame.width - padding
  const roomY = frame.height - padding
  // A hair of tolerance: saved sizes carry rounding (269.29999...).
  if (right * interior <= roomX + 0.5 && bottom * interior <= roomY + 0.5) return undefined
  // Where the children start, as shown, stays put; the span after it shrinks.
  const shownLeft = left * interior, shownTop = top * interior
  const fit = Math.min(
    interior,
    right > left ? (roomX - shownLeft) / (right - left) : interior,
    bottom > top ? (roomY - shownTop) / (bottom - top) : interior,
  )
  if (!(fit > 0) || fit >= interior) return undefined
  // shown = stored * fit: a child's stored position keeps the anchor fixed and
  // its distance from the anchor, which the new scale shrinks.
  const moved = children.map(child => ({
    ...child,
    x: shownLeft / fit + (child.x - left),
    y: shownTop / fit + (child.y - top),
  }))
  return { frame: { ...frame, interiorScale: fit }, children: moved }
}

/**
 * Children shown inside a frame's title band or left edge (a compression that
 * scaled their positions toward the frame's corner) move together until the
 * first of them clears it again; their arrangement is kept. `insets` are in the
 * frame's own units, as frameContentInsets gives them.
 */
export function clearFrameChrome(
  frame: FrameGeometry,
  children: readonly FrameGeometry[],
  insets: { left: number; top: number },
): FrameGeometry[] | undefined {
  // Only a compressed interior scales its children toward the corner.
  if (children.length === 0 || !(frame.interiorScale > 0 && frame.interiorScale < 0.999)) return undefined
  const interior = frame.interiorScale
  let left = Infinity, top = Infinity
  for (const child of children) {
    left = Math.min(left, child.x)
    top = Math.min(top, child.y)
  }
  const dx = left * interior < insets.left - 0.5 ? insets.left / interior - left : 0
  const dy = top * interior < insets.top - 0.5 ? insets.top / interior - top : 0
  if (!dx && !dy) return undefined
  return children.map(child => ({ ...child, x: child.x + dx, y: child.y + dy }))
}

export interface SiblingRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Below this a frame's contents stop being worth compressing: moving clear of
 * its neighbours is the lesser harm than files too small to read.
 */
export const LIVE_FIT_MIN_INTERIOR_SCALE = 0.4

/**
 * Make room for children that arrived live - an agent assigning a batch of
 * files to a system - without landing on the frame's neighbours.
 *
 * Growth is tried first, and kept when the grown frame still clears every
 * sibling. When it would not, the frame keeps its size and compresses its
 * interior instead, which the canvas contract defines as touching nothing
 * outside the frame. Siblings are never moved: their positions are authored.
 * When compression would pass the legibility floor, the frame grows and moves
 * to the nearest place clear of its siblings: frames never overlap.
 */
export function fitFrameAmongSiblings(
  frame: FrameGeometry,
  children: readonly FrameGeometry[],
  padding: number,
  siblings: readonly SiblingRect[],
  gap = 0,
  /** Where a nested frame's container starts, below its title: the frame may
   *  not move past it. The container then makes room for its contents. */
  within?: { left: number; top: number },
): FrameGeometry {
  const grown = growFrameToContainChildren(frame, children, padding)
  if (grown.width === frame.width && grown.height === frame.height) return grown
  const scale = frame.scale > 0 ? frame.scale : 1
  const footprint = {
    x: grown.x - gap,
    y: grown.y - gap,
    width: grown.width * scale + gap * 2,
    height: grown.height * scale + gap * 2,
  }
  const collides = siblings.some(sibling =>
    footprint.x < sibling.x + sibling.width && sibling.x < footprint.x + footprint.width &&
    footprint.y < sibling.y + sibling.height && sibling.y < footprint.y + footprint.height)
  if (!collides) return grown

  // Children in content units; the frame shows them at interiorScale.
  let right = 0
  let bottom = 0
  for (const child of children) {
    right = Math.max(right, child.x + child.width * child.scale)
    bottom = Math.max(bottom, child.y + child.height * child.scale)
  }
  const fit = Math.min(
    frame.interiorScale > 0 ? frame.interiorScale : 1,
    right > 0 ? (frame.width - padding) / right : 1,
    bottom > 0 ? (frame.height - padding) / bottom : 1,
  )
  if (!(fit >= LIVE_FIT_MIN_INTERIOR_SCALE)) return moveFrameClear(grown, siblings, gap, within)
  return { ...frame, interiorScale: fit }
}

/** The frame at the nearest place that keeps the gap from every sibling. */
export function moveFrameClear(frame: FrameGeometry, siblings: readonly SiblingRect[], gap: number, within?: { left: number; top: number }): FrameGeometry {
  const spot = placeNearest(
    { id: 'grown', width: frame.width * frame.scale, height: frame.height * frame.scale },
    siblings, {
      baseGap: gap, preferred: { x: frame.x, y: frame.y },
      bounds: within ? { x: Math.min(frame.x, within.left), y: Math.min(frame.y, within.top), width: Infinity, height: Infinity } : null,
    },
  )
  return spot ? { ...frame, x: spot.x, y: spot.y } : frame
}

export interface SeparableRect extends SiblingRect {
  id: string
  /** Lower keeps its place first: what a person placed, then what Ambio did. */
  rank: number
  /** Within a rank, higher keeps its place. */
  weight: number
}

/** Saved positions carry rounding; touching borders are not an overlap. */
const OVERLAP_TOLERANCE = 0.5

export function overlaps(a: SiblingRect, b: SiblingRect): boolean {
  return a.x + a.width - b.x > OVERLAP_TOLERANCE && b.x + b.width - a.x > OVERLAP_TOLERANCE &&
    a.y + a.height - b.y > OVERLAP_TOLERANCE && b.y + b.height - a.y > OVERLAP_TOLERANCE
}

/**
 * The new places that leave no two members of one frame overlapping. Members
 * that overlap nothing never move. Of those that do, the first by rank and
 * weight keeps its place and the others go to the nearest place clear of
 * everything. Placing with a gap and testing without one makes the result
 * settled: running this on it again moves nothing.
 */
export function* separateOverlappingSteps(
  members: readonly SeparableRect[],
  gap: number,
  within?: { left: number; top: number },
): Generator<void, Map<string, { x: number; y: number }>, void> {
  const moved = new Map<string, { x: number; y: number }>()
  let work = 0
  // Sweep left to right, so a large frame does not compare every pair.
  const byLeft = [...members].sort((a, b) => a.x - b.x || a.id.localeCompare(b.id))
  const contested = new Set<SeparableRect>()
  for (let index = 0; index < byLeft.length; index++) {
    const left = byLeft[index]
    for (let next = index + 1; next < byLeft.length; next++) {
      if ((++work & 255) === 0) yield
      const right = byLeft[next]
      if (right.x >= left.x + left.width) break
      if (overlaps(left, right)) { contested.add(left); contested.add(right) }
    }
  }
  if (contested.size === 0) return moved
  const settled: SiblingRect[] = members.filter(member => !contested.has(member))
  const order = [...contested].sort((a, b) => a.rank - b.rank || b.weight - a.weight || a.id.localeCompare(b.id))
  for (const member of order) {
    if ((++work & 15) === 0) yield
    if (!settled.some(other => overlaps(member, other))) { settled.push(member); continue }
    const spot = placeNearest(member, settled, {
      baseGap: gap, preferred: { x: member.x, y: member.y },
      bounds: within ? { x: within.left, y: within.top, width: Infinity, height: Infinity } : null,
    })
    if (!spot) { settled.push(member); continue }
    settled.push({ ...spot, width: member.width, height: member.height })
    moved.set(member.id, spot)
  }
  return moved
}

/**
 * Where infrastructure goes when nobody has placed it: a band below
 * everything else on the Floor, stores first, then messaging, external
 * services, and hosting last (docs/INFRA.md L3). Code in the middle,
 * what it depends on underneath - the order is stable, so the band reads the
 * same in every project.
 */
export const INFRA_BAND_ORDER = [
  'database', 'cache', 'search', 'storage', 'queue', 'realtime', 'llm', 'api',
  'email', 'auth', 'secrets', 'flags', 'observability', 'scheduler', 'platform',
]

export function placeInfraBand(
  items: ReadonlyArray<{ id: string; category: string; width: number; height: number }>,
  occupied: readonly SiblingRect[],
  gap: number,
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  if (items.length === 0) return out
  let left = 80
  let bottom = 80 - gap * 2
  let right = left
  if (occupied.length > 0) {
    left = Math.min(...occupied.map(rect => rect.x))
    bottom = Math.max(...occupied.map(rect => rect.y + rect.height))
    right = Math.max(...occupied.map(rect => rect.x + rect.width))
  }
  const rank = (category: string) => {
    const index = INFRA_BAND_ORDER.indexOf(category)
    return index < 0 ? INFRA_BAND_ORDER.length : index
  }
  const ordered = [...items].sort((a, b) => rank(a.category) - rank(b.category) || a.id.localeCompare(b.id))
  const rowWidth = Math.max(right - left, 4 * (260 + gap))
  let x = left
  let y = bottom + gap * 2
  let rowHeight = 0
  for (const item of ordered) {
    if (x > left && x + item.width > left + rowWidth) {
      x = left
      y += rowHeight + gap
      rowHeight = 0
    }
    out.set(item.id, { x, y })
    x += item.width + gap
    rowHeight = Math.max(rowHeight, item.height)
  }
  return out
}
