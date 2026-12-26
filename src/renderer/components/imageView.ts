import { zoomViewportAroundPoint, type CanvasViewport, type ScreenPoint } from '../canvas/viewportMath.ts'

/** Where an image sits in the viewer: its top left corner and scale. Pure, so it is tested without a window. */
export interface Extent { width: number; height: number }

/** The scale that shows the whole image, never larger than its own pixels. */
export const fitScale = (image: Extent, stage: Extent) => Math.min(1, stage.width / image.width, stage.height / image.height)

/** Far enough in to see single pixels, and for a tiny image, until it fills the viewer. */
export const largestScale = (image: Extent, stage: Extent) => Math.max(8, 2 * Math.min(stage.width / image.width, stage.height / image.height))

/** An image smaller than the viewer sits in its middle; a larger one can be moved until its edge meets the viewer's. */
export function placeImage(view: CanvasViewport, image: Extent, stage: Extent): CanvasViewport {
  const along = (offset: number, size: number, room: number) => size <= room ? (room - size) / 2 : Math.min(0, Math.max(room - size, offset))
  return { zoom: view.zoom, x: along(view.x, image.width * view.zoom, stage.width), y: along(view.y, image.height * view.zoom, stage.height) }
}

export const fitImage = (image: Extent, stage: Extent) => placeImage({ x: 0, y: 0, zoom: fitScale(image, stage) }, image, stage)

/** Zooms with the same spot of the image staying under the point. */
export function zoomImage(view: CanvasViewport, scale: number, point: ScreenPoint, image: Extent, stage: Extent): CanvasViewport {
  const next = Math.min(largestScale(image, stage), Math.max(fitScale(image, stage), scale))
  return placeImage(zoomViewportAroundPoint(view, point, next), image, stage)
}

/** How much one wheel event zooms: a mouse's notch by about a fifth, a trackpad smoothly with its pinch or scroll. */
export function wheelZoom(event: Pick<WheelEvent, 'deltaY' | 'deltaMode' | 'ctrlKey'>) {
  const pixels = event.deltaMode === 1 ? event.deltaY * 33 : event.deltaMode === 2 ? event.deltaY * 100 : event.deltaY
  return Math.exp(-Math.max(-120, Math.min(120, pixels)) * (event.ctrlKey && Math.abs(pixels) < 50 ? 0.01 : 0.0018))
}
