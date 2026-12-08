import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import '../../styles/infoPopover.css'

/** Top-layer help anchored to its button, independent of scroll-container layout. */
export function InfoPopover({ label, title, className, panelClassName, beside, children }: {
  label: string
  title: string
  className?: string
  panelClassName?: string
  /** A selector for the enclosing panel to open beside (to its right), so the help never covers it. */
  beside?: string
  children: ReactNode
}) {
  const id = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const position = () => {
    const button = anchor.current, panel = popup.current
    if (!button || !panel || !panel.matches(':popover-open')) return
    const bounds = button.getBoundingClientRect()
    const margin = 12, gap = 10
    const width = Math.min(320, window.innerWidth - margin * 2)
    const frame = beside ? button.closest(beside)?.getBoundingClientRect() : undefined
    if (frame && window.innerWidth - frame.right - gap - margin >= width) {
      panel.style.width = `${width}px`
      panel.style.maxHeight = `${window.innerHeight - margin * 2}px`
      const height = panel.getBoundingClientRect().height
      const top = Math.max(margin, Math.min(bounds.top - 14, window.innerHeight - margin - height))
      panel.style.left = `${frame.right + gap}px`
      panel.style.top = `${top}px`
      panel.style.setProperty('--info-arrow-y', `${Math.max(12, Math.min(height - 12, bounds.top + bounds.height / 2 - top))}px`)
      panel.dataset.side = 'right'
      panel.style.visibility = 'visible'
      return
    }
    const above = bounds.top - margin - gap
    const below = window.innerHeight - bounds.bottom - margin - gap
    const side = above >= Math.min(160, below) ? 'top' : 'bottom'
    panel.style.width = `${width}px`
    panel.style.maxHeight = `${Math.max(0, side === 'top' ? above : below)}px`
    const height = panel.getBoundingClientRect().height
    const left = Math.max(margin, Math.min(bounds.right - width, window.innerWidth - margin - width))
    panel.style.left = `${left}px`
    panel.style.top = `${side === 'top' ? bounds.top - height - gap : bounds.bottom + gap}px`
    panel.style.setProperty('--info-arrow-x', `${Math.max(12, Math.min(width - 12, bounds.left + bounds.width / 2 - left))}px`)
    panel.dataset.side = side
    panel.style.visibility = 'visible'
  }
  useLayoutEffect(() => {
    const panel = popup.current
    if (!panel) return
    // React 18 predates typed popover props; use the native DOM properties.
    panel.popover = 'auto'
    anchor.current?.setAttribute('popovertarget', id)
    const toggle = () => {
      const shown = panel.matches(':popover-open')
      if (shown) position()
      else panel.style.visibility = 'hidden'
      setOpen(shown)
    }
    panel.addEventListener('toggle', toggle)
    return () => panel.removeEventListener('toggle', toggle)
  }, [id])
  // Escape closes the help, and only the help. Listening all the time and
  // asking the popover itself: its `toggle` event (and so `open`) can arrive
  // after an Escape pressed right after opening it.
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !popup.current?.matches(':popover-open')) return
      event.preventDefault(); event.stopPropagation()
      popup.current.hidePopover()
      anchor.current?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [])
  useEffect(() => {
    if (!open) return
    const observer = new ResizeObserver(position)
    if (anchor.current) observer.observe(anchor.current)
    if (popup.current) observer.observe(popup.current)
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
    }
  }, [open])
  return <>
    <button ref={anchor} type="button" className={className} aria-label={label} aria-expanded={open} aria-controls={id}>i</button>
    <div ref={popup} id={id} role="region" aria-label={title} className={`ambio-info-popover${panelClassName ? ` ${panelClassName}` : ''}`}>
      <div className="ambio-info-popover__content">{children}</div>
    </div>
  </>
}
