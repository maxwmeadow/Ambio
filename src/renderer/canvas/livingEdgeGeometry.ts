export interface LivingRect {
  x: number
  y: number
  width: number
  height: number
}

export type LivingAnchorSide = 'top' | 'right' | 'bottom' | 'left'

export interface LivingAnchorPair {
  sourceSide: LivingAnchorSide
  targetSide: LivingAnchorSide
  sourceHandle: string
  targetHandle: string
}

export interface LivingBoundaryAnchors extends LivingAnchorPair {
  source: LivingPoint
  target: LivingPoint
}

export interface LivingPoint {
  x: number
  y: number
}

export function livingAnchorPoint(rect: LivingRect, side: LivingAnchorSide): LivingPoint {
  if (side === 'top') return { x: rect.x + rect.width / 2, y: rect.y }
  if (side === 'right') return { x: rect.x + rect.width, y: rect.y + rect.height / 2 }
  if (side === 'bottom') return { x: rect.x + rect.width / 2, y: rect.y + rect.height }
  return { x: rect.x, y: rect.y + rect.height / 2 }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function closestAxisPoints(
  sourceMin: number,
  sourceMax: number,
  targetMin: number,
  targetMax: number,
): { source: number; target: number; gap: number } {
  if (sourceMax <= targetMin) {
    return { source: sourceMax, target: targetMin, gap: targetMin - sourceMax }
  }
  if (targetMax <= sourceMin) {
    return { source: sourceMin, target: targetMax, gap: sourceMin - targetMax }
  }

  const overlapMidpoint =
    (Math.max(sourceMin, targetMin) + Math.min(sourceMax, targetMax)) / 2
  return { source: overlapMidpoint, target: overlapMidpoint, gap: 0 }
}

/**
 * Finds the shortest pair of points on two axis-aligned node boundaries.
 * Side-midpoint routing can visibly travel past the nearest part of an offset
 * card and read like it is entering the card. Aligned nodes meet at the
 * midpoint of their overlapping span; diagonal nodes meet at their nearest
 * corners. The returned points are always clamped to the authored perimeter.
 */
export function chooseClosestLivingBoundaryAnchors(
  sourceRect: LivingRect,
  targetRect: LivingRect,
): LivingBoundaryAnchors {
  const x = closestAxisPoints(
    sourceRect.x,
    sourceRect.x + sourceRect.width,
    targetRect.x,
    targetRect.x + targetRect.width,
  )
  const y = closestAxisPoints(
    sourceRect.y,
    sourceRect.y + sourceRect.height,
    targetRect.y,
    targetRect.y + targetRect.height,
  )

  // Overlapping rectangles have no external shortest segment. Preserve the
  // established opposing-face fallback instead of creating a zero-length path
  // in the middle of both nodes.
  if (x.gap === 0 && y.gap === 0) {
    const pair = chooseLivingAnchorPair(sourceRect, targetRect)
    return {
      ...pair,
      source: livingAnchorPoint(sourceRect, pair.sourceSide),
      target: livingAnchorPoint(targetRect, pair.targetSide),
    }
  }

  let sourceSide: LivingAnchorSide
  let targetSide: LivingAnchorSide
  if (x.gap > 0 && (y.gap === 0 || x.gap >= y.gap)) {
    const targetIsRight = targetRect.x >= sourceRect.x + sourceRect.width
    sourceSide = targetIsRight ? 'right' : 'left'
    targetSide = targetIsRight ? 'left' : 'right'
  } else {
    const targetIsBelow = targetRect.y >= sourceRect.y + sourceRect.height
    sourceSide = targetIsBelow ? 'bottom' : 'top'
    targetSide = targetIsBelow ? 'top' : 'bottom'
  }

  return {
    sourceSide,
    targetSide,
    sourceHandle: `source-${sourceSide}`,
    targetHandle: `target-${targetSide}`,
    source: {
      x: clamp(x.source, sourceRect.x, sourceRect.x + sourceRect.width),
      y: clamp(y.source, sourceRect.y, sourceRect.y + sourceRect.height),
    },
    target: {
      x: clamp(x.target, targetRect.x, targetRect.x + targetRect.width),
      y: clamp(y.target, targetRect.y, targetRect.y + targetRect.height),
    },
  }
}

/**
 * Chooses opposing nearest faces using normalized center separation. Unlike a
 * fixed first-handle fallback, this never sends a leftward flow out the right
 * side or a vertical flow sideways along a node boundary.
 */
export function chooseLivingAnchorPair(source: LivingRect, target: LivingRect): LivingAnchorPair {
  const sourceCenter = {
    x: source.x + source.width / 2,
    y: source.y + source.height / 2,
  }
  const targetCenter = {
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
  }
  const dx = targetCenter.x - sourceCenter.x
  const dy = targetCenter.y - sourceCenter.y
  const normalizedX = Math.abs(dx) / Math.max(1, (source.width + target.width) / 2)
  const normalizedY = Math.abs(dy) / Math.max(1, (source.height + target.height) / 2)

  let sourceSide: LivingAnchorSide
  let targetSide: LivingAnchorSide
  if (normalizedX >= normalizedY) {
    sourceSide = dx >= 0 ? 'right' : 'left'
    targetSide = dx >= 0 ? 'left' : 'right'
  } else {
    sourceSide = dy >= 0 ? 'bottom' : 'top'
    targetSide = dy >= 0 ? 'top' : 'bottom'
  }

  return {
    sourceSide,
    targetSide,
    sourceHandle: `source-${sourceSide}`,
    targetHandle: `target-${targetSide}`,
  }
}
