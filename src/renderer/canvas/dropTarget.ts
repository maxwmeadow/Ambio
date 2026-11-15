/** A frame a dragged node could land in, in canvas coordinates. */
export interface DropFrame {
  id: string
  x: number
  y: number
  width: number
  height: number
  /** Not drawn at this zoom or nesting depth: it sits inside a closed frame. */
  hidden?: boolean
}

/**
 * The frame the cursor is dropping into: the smallest one under it that is on
 * screen. A frame nobody can see is not a target, so a drop on a closed system
 * lands in that system and never in something folded away inside it.
 */
export function dropFrameAt(frames: readonly DropFrame[], cursor: { x: number; y: number }): string | null {
  let best: DropFrame | null = null
  for (const frame of frames) {
    if (frame.hidden) continue
    if (cursor.x < frame.x || cursor.x > frame.x + frame.width || cursor.y < frame.y || cursor.y > frame.y + frame.height) continue
    if (!best || frame.width * frame.height < best.width * best.height) best = frame
  }
  return best?.id ?? null
}
