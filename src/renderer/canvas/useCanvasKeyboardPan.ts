import { useEffect } from 'react'
import { CANVAS_PAN_KEYS } from '../../shared/appMenu'

interface Viewport {
  x: number
  y: number
  zoom: number
}

/** Marks a canvas root that can own keyboard panning. */
export const CANVAS_SCOPE_ATTR = 'data-ambio-canvas'
const PAN_SPEED = 8
const wasdKeys = new Set<string>(Object.values(CANVAS_PAN_KEYS).map(([letter]) => letter))
const arrowKeys = new Set<string>(Object.values(CANVAS_PAN_KEYS).map(([, arrow]) => arrow))

/**
 * What the pointer is over. Shared by every canvas, because the answer
 * is a property of the document, not of any one surface.
 *
 * Tracked rather than read from `:hover`, because canvases nest: the bin window
 * is a DOM descendant of the Floor, so both match `:hover` at once and the
 * question "which one is the user pointing at?" has no answer in CSS.
 */
let pointerTarget: Element | null = null
let pointerTracked = false

function trackPointer() {
  if (pointerTracked) return
  pointerTracked = true
  const track = (event: PointerEvent) => {
    pointerTarget = event.target instanceof Element ? event.target : null
  }
  window.addEventListener('pointermove', track, { passive: true })
  // Boundary events also follow a surface appearing beneath a stationary
  // pointer. The browser already hit-tests these; repeating elementFromPoint
  // in the camera loop forces a style/layout flush after every transform.
  window.addEventListener('pointerover', track, { passive: true })
  window.addEventListener('pointerout', event => {
    pointerTarget = event.relatedTarget instanceof Element ? event.relatedTarget : null
  }, { passive: true })
  window.addEventListener('blur', () => { pointerTarget = null })
}

/**
 * The canvas under the pointer, from browser pointer events rather than CSS hover, so the
 * innermost surface wins when canvases overlap.
 */
function canvasUnderPointer(): Element | null {
  return pointerTarget?.isConnected
    ? pointerTarget.closest(`[${CANVAS_SCOPE_ATTR}]`)
    : null
}

interface KeyboardPanScope {
  /** This canvas's focus target and pointer scope. */
  element: () => Element | null
  /**
   * Whether this canvas answers when the pointer is over no canvas at all -
   * hovering a toolbar or a side panel. Without one designated fallback, WASD
   * would simply stop working anywhere off-canvas, which reads as broken.
   */
  fallback: boolean
}

/** The one keyboard-panning implementation shared by every Ambio canvas. */
export function useCanvasKeyboardPan(
  getViewport: () => Viewport,
  setViewport: (viewport: Viewport) => void | Promise<boolean>,
  scope: KeyboardPanScope,
) {
  useEffect(() => {
    trackPointer()
    const heldKeys = new Set<string>()
    let frame: number | null = null

    const usableCanvas = () => {
      const mine = scope.element()
      return mine?.closest('[inert]') ? null : mine
    }

    const ownsWasd = (mine: Element) => {
      const hovered = canvasUnderPointer()
      return hovered ? hovered === mine : scope.fallback
    }

    const pan = () => {
      const mine = usableCanvas()
      if (mine) {
        const wasd = ownsWasd(mine)
        const arrows = document.activeElement === mine
        const held = ([letter, arrow]: readonly [string, string]) =>
          Number((wasd && heldKeys.has(letter)) || (arrows && heldKeys.has(arrow)))
        const dx = PAN_SPEED * (held(CANVAS_PAN_KEYS.left) - held(CANVAS_PAN_KEYS.right))
        const dy = PAN_SPEED * (held(CANVAS_PAN_KEYS.up) - held(CANVAS_PAN_KEYS.down))
        if (dx || dy) {
          const viewport = getViewport()
          void setViewport({ x: viewport.x + dx, y: viewport.y + dy, zoom: viewport.zoom })
        }
      }
      frame = requestAnimationFrame(pan)
    }

    const keyName = (event: KeyboardEvent) => event.key.length === 1 ? event.key.toLowerCase() : event.key

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const tag = target?.tagName?.toLowerCase()
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return
      const key = keyName(event)
      const arrow = arrowKeys.has(key)
      if (!arrow && !wasdKeys.has(key)) return
      const mine = usableCanvas()
      if (!mine) return
      if (arrow) {
        if (target !== mine || document.activeElement !== mine || event.defaultPrevented ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      } else if (!ownsWasd(mine)) return
      event.preventDefault()
      heldKeys.add(key)
      if (frame !== null) return
      // A quick arrow tap still moves the camera before the next frame.
      if (arrow) pan()
      else frame = requestAnimationFrame(pan)
    }

    const stopPan = () => {
      heldKeys.clear()
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (heldKeys.delete(keyName(event)) && !heldKeys.size) stopPan()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', stopPan)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', stopPan)
      stopPan()
    }
  }, [getViewport, setViewport, scope])
}
