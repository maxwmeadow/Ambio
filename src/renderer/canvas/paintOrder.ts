import type { Node } from '@xyflow/react'

/** Above every card, below the sheet's planned nodes (10000). */
export const ANIMATING_CARD_Z = 9000

/**
 * A file card playing an effect (an edit pulse, a change's signal) paints
 * last. The browser lifts an animating element onto a layer of its own, and
 * then has to lift every card painted over it too: one edit used to put
 * dozens of cards on layers and cost every frame milliseconds of compositing.
 * Painted last, nothing is over it. A file card sits inside its system and
 * overlaps no other card, so the order is never seen.
 */
export function liftAnimatingCards(nodes: Node[]): Node[] {
  let changed = false
  const next = nodes.map(node => {
    if (node.type !== 'file' || !(node.data as { fx?: unknown } | undefined)?.fx || node.zIndex === ANIMATING_CARD_Z) return node
    changed = true
    return { ...node, zIndex: ANIMATING_CARD_Z }
  })
  return changed ? next : nodes
}
