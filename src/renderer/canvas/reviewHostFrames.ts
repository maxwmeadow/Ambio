import type { FloorLayout } from '../../shared/types'

/**
 * A host frame as the review canvas draws it. Review works these out instead of
 * saving them with the proposal, so an approval sends them along and archd
 * saves the host in the same transaction as the systems inside it.
 */
export interface ReviewHostFrame {
  hostId: string
  /** The host around this one, or '' on the open canvas. */
  parentHostId: string
  positionX: number
  positionY: number
  width: number
  height: number
  scale: number
  interiorScale: number
}

type CanvasRow = Omit<FloorLayout, 'workspaceId' | 'updatedAt'>

export function reviewHostFrames(rows: readonly CanvasRow[]): ReviewHostFrame[] {
  return rows.filter(row => row.nodeType === 'infra').map(row => ({
    hostId: row.nodeId,
    parentHostId: row.parentNodeId ?? '',
    positionX: row.positionX,
    positionY: row.positionY,
    width: row.width,
    height: row.height,
    scale: row.scale,
    interiorScale: row.interiorScale,
  }))
}

/**
 * Where a box inside a host sits on the open canvas. A dismissed host lets its
 * systems out; their saved positions are inside its frame, so without this
 * they would jump on top of whatever is near the canvas origin.
 */
export function liftOutOfHost<Box extends { positionX: number; positionY: number; scale: number }>(
  box: Box, hostId: string, frames: readonly ReviewHostFrame[],
): Box {
  const byId = new Map(frames.map(frame => [frame.hostId, frame]))
  const seen = new Set<string>()
  let lifted = box
  for (let frame = byId.get(hostId); frame && !seen.has(frame.hostId); frame = byId.get(frame.parentHostId)) {
    seen.add(frame.hostId)
    const content = frame.scale * frame.interiorScale
    lifted = {
      ...lifted,
      positionX: frame.positionX + lifted.positionX * content,
      positionY: frame.positionY + lifted.positionY * content,
      scale: lifted.scale * content,
    }
  }
  return lifted
}

/**
 * Whether a mapping review still has decisions to make. Until it finishes, the
 * live Floor behind it must not fill a new host from folder evidence: the
 * review decides what runs where, including what runs on no host at all.
 */
export function reviewDecidesHosting(
  proposal: { workspaceId: string; systems: readonly { decision: string }[] } | null,
  workspaceId: string | undefined,
): boolean {
  return !!proposal && proposal.workspaceId === workspaceId
    && proposal.systems.some(system => system.decision === 'pending')
}
