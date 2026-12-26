import type { Point, Rect } from './frameGeometry'

/** Where the database puts a note written without a place (archd's note_layouts.go). */
export const UNPLACED_NOTE_AT = 40
export const NOTE_DEFAULT_WIDTH = 260
export const NOTE_DEFAULT_HEIGHT = 180
// Canvas geometry normalizes authored dimensions to at least one unit.
export const NOTE_MIN_SIZE = 1
export const NOTE_MAX_SIZE = 2000

export type NoteSize = Pick<Rect, 'width' | 'height'>

/** Size in canvas units, with a screen-space origin at the dragged corner. */
export function draggedNote(start: Point, end: Point, zoom: number): { origin: Point; size: NoteSize } | null {
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (Math.hypot(dx, dy) < 4) return null
  const width = Math.min(NOTE_MAX_SIZE, Math.max(NOTE_MIN_SIZE, Math.abs(dx) / zoom))
  const height = Math.min(NOTE_MAX_SIZE, Math.max(NOTE_MIN_SIZE, Math.abs(dy) / zoom))
  return {
    origin: { x: dx < 0 ? start.x - width * zoom : start.x, y: dy < 0 ? start.y - height * zoom : start.y },
    size: { width, height },
  }
}
