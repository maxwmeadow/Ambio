import type { LivingRect } from './livingEdgeGeometry.ts'

/**
 * The room questions pinned on the map take, or are about to, in the map's own
 * pixels: agents' thought bubbles keep clear of it (AgentCursorLayer).
 */
let rects: readonly LivingRect[] = []
const listeners = new Set<() => void>()

export const questionSpace = () => rects
export function setQuestionSpace(next: readonly LivingRect[]): void {
  if (next.length === rects.length && next.every((rect, i) => Math.abs(rect.x - rects[i].x) + Math.abs(rect.y - rects[i].y) + Math.abs(rect.width - rects[i].width) + Math.abs(rect.height - rects[i].height) < 0.5)) return
  rects = next
  for (const listener of listeners) listener()
}
export function onQuestionSpace(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
