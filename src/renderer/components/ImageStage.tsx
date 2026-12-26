import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'
import type { CanvasViewport, ScreenPoint } from '../canvas/viewportMath'
import { fitImage, fitScale, largestScale, placeImage, wheelZoom, zoomImage, type Extent } from './imageView'
import { InboxIcon } from './InboxIcon'

/** A button or a key zooms by this much. */
const STEP = 1.5
/** A drag starts after this many pixels, so a click stays a click. */
const SLOP = 3

/**
 * An image in the viewer: whole when it opens, then scrolling or pinching
 * zooms where the pointer is, dragging moves it, and a double-click goes
 * between the whole image and its own pixels. A click beside it closes.
 */
export function ImageStage({ src, label, held, onContextMenu, onClose }: {
  src: string; label: string
  /** A menu is over it, and takes the keys. */
  held?: boolean
  onContextMenu?: (event: MouseEvent) => void; onClose: () => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState<Extent>()
  const [image, setImage] = useState<Extent>()
  // Nothing chosen shows the whole image, through any change of the window's size.
  const [chosen, setChosen] = useState<CanvasViewport>()
  const [gliding, setGliding] = useState(false)
  const drag = useRef<{ id: number; x: number; y: number; from: CanvasViewport; moved: boolean; onImage: boolean }>()

  useLayoutEffect(() => {
    const element = stage.current!
    const measure = () => setRoom({ width: element.clientWidth, height: element.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => { setImage(undefined); setChosen(undefined); setGliding(false) }, [src])

  const ready = !!room && !!image && room.width > 0 && room.height > 0
  const view = ready ? chosen ? placeImage({ ...chosen, zoom: Math.max(chosen.zoom, fitScale(image, room)) }, image, room) : fitImage(image, room) : undefined
  const fitted = !!view && view.zoom <= fitScale(image!, room!) * 1.001
  const larger = !!view && (image!.width * view.zoom > room!.width + 1 || image!.height * view.zoom > room!.height + 1)

  const zoomTo = useCallback((scale: (from: CanvasViewport) => number, at?: ScreenPoint, glide = true) => {
    if (!room || !image) return
    setGliding(glide)
    setChosen(current => {
      const from = current ?? fitImage(image, room)
      const next = zoomImage(from, scale(from), at ?? { x: room.width / 2, y: room.height / 2 }, image, room)
      return next.zoom <= fitScale(image, room) ? undefined : next
    })
  }, [room, image])
  const point = (event: { clientX: number; clientY: number }): ScreenPoint => {
    const box = stage.current!.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }

  useEffect(() => {
    const element = stage.current!
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      if (event.deltaY && !drag.current) zoomTo(from => from.zoom * wheelZoom(event), point(event), false)
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [zoomTo])
  useEffect(() => {
    if (held) return
    const keys = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === '+' || event.key === '=') zoomTo(from => from.zoom * STEP)
      else if (event.key === '-') zoomTo(from => from.zoom / STEP)
      else if (event.key === '0') zoomTo(() => 0)
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  }, [held, zoomTo])

  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !view || drag.current) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: view, moved: false, onImage: event.target instanceof HTMLImageElement }
  }
  const move = (event: PointerEvent) => {
    const held = drag.current
    if (held?.id !== event.pointerId) return
    held.moved ||= Math.hypot(event.clientX - held.x, event.clientY - held.y) >= SLOP
    if (!held.moved || !larger) return
    setGliding(false)
    setChosen(placeImage({ zoom: held.from.zoom, x: held.from.x + event.clientX - held.x, y: held.from.y + event.clientY - held.y }, image!, room!))
  }
  const up = (event: PointerEvent) => {
    const held = drag.current
    if (held?.id !== event.pointerId) return
    drag.current = undefined
    if (event.type === 'pointerup' && !held.moved && !held.onImage) onClose()
  }

  return <>
    <div ref={stage} className="ambio-image-stage" data-larger={larger || undefined} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}
      onDoubleClick={event => {
        if (!view) return
        // A small image has nothing more at its own pixels, so it goes closer.
        const close = fitScale(image!, room!) < 0.8 ? 1 : 3
        zoomTo(() => fitted ? close : 0, point(event))
      }}>
      <img src={src} alt={label} draggable={false} onContextMenu={onContextMenu} data-gliding={gliding || undefined}
        onLoad={event => setImage({ width: event.currentTarget.naturalWidth || 1, height: event.currentTarget.naturalHeight || 1 })}
        style={view ? { width: image!.width * view.zoom, height: image!.height * view.zoom, transform: `translate(${view.x}px, ${view.y}px)` } : { visibility: 'hidden' }} />
    </div>
    {view && <div className="ambio-image-zoom" role="group" aria-label="Zoom">
      <button type="button" aria-label="Zoom out" title="Zoom out (-)" disabled={fitted} onClick={() => zoomTo(from => from.zoom / STEP)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 12h14" /></svg></button>
      <output aria-label="Zoom level">{Math.round(view.zoom * 100)}%</output>
      <button type="button" aria-label="Zoom in" title="Zoom in (+)" disabled={view.zoom >= largestScale(image!, room!) * 0.999} onClick={() => zoomTo(from => from.zoom * STEP)}><InboxIcon name="plus" size={14} /></button>
      <button type="button" disabled={fitted} title="Show the whole image (0)" onClick={() => zoomTo(() => 0)}>Fit</button>
    </div>}
  </>
}
