import { useCallback, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import type { Point } from '../frameGeometry'
import { draggedNote, type NoteSize } from '../noteGeometry'

export function useNotePlacement(
  armed: boolean,
  surface: string,
  getZoom: () => number,
  place: (origin: Point, size?: NoteSize) => void,
) {
  const previewRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<() => void>()

  useLayoutEffect(() => () => cancelRef.current?.(), [armed, surface])

  const start = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const preview = previewRef.current
    if (!armed || !preview || cancelRef.current || !event.isPrimary || event.button !== 0) return false

    const canvas = event.currentTarget
    const pointerId = event.pointerId
    const origin = { x: event.clientX, y: event.clientY }
    event.preventDefault()
    event.stopPropagation()

    const measure = (pointer: PointerEvent) => {
      const bounds = canvas.getBoundingClientRect()
      const end = {
        x: Math.max(bounds.left, Math.min(bounds.right, pointer.clientX)),
        y: Math.max(bounds.top, Math.min(bounds.bottom, pointer.clientY)),
      }
      const zoom = getZoom()
      return { bounds, zoom, drawing: draggedNote(origin, end, zoom) }
    }
    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      const { bounds, zoom, drawing } = measure(pointer)
      preview.hidden = !drawing
      if (!drawing) return
      preview.style.left = `${drawing.origin.x - bounds.left}px`
      preview.style.top = `${drawing.origin.y - bounds.top}px`
      preview.style.width = `${drawing.size.width * zoom}px`
      preview.style.height = `${drawing.size.height * zoom}px`
    }
    const finish = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return
      const { drawing } = measure(pointer)
      cleanup()
      place(drawing?.origin ?? origin, drawing?.size)
    }
    const cancel = (pointer: PointerEvent) => {
      if (pointer.pointerId === pointerId) cleanup()
    }
    const lostCapture = (pointer: PointerEvent) => {
      if (pointer.target === canvas) cancel(pointer)
    }
    const cleanup = () => {
      cancelRef.current = undefined
      preview.hidden = true
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', cancel, true)
      window.removeEventListener('blur', cleanup)
      canvas.removeEventListener('lostpointercapture', lostCapture)
      if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId)
    }
    cancelRef.current = cleanup
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', cancel, true)
    window.addEventListener('blur', cleanup)
    canvas.addEventListener('lostpointercapture', lostCapture)
    try { canvas.setPointerCapture(pointerId) } catch { /* Window listeners still track the gesture. */ }
    return true
  }, [armed, getZoom, place])

  return { previewRef, start }
}
