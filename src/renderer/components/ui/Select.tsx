import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Chevron } from './Chevron'
import '../../styles/select.css'

/**
 * A dropdown that looks like the rest of Ambio. A native <select> opens the
 * operating system's own list, which no stylesheet reaches.
 */
export interface SelectOption<T extends string = string> {
  value: T
  label: string
  /** Quieter words after the label, in the list and on the button. */
  detail?: string
  /** Options with the same group sit under its heading, in the order given. */
  group?: string
  disabled?: boolean
  /** A small mark before the label (a client's logo), in the list and on the button. */
  icon?: ReactNode
}

export function Select<T extends string>({ value, options, onChange, label, placeholder = 'Choose', disabled, className, renderValue, action }: {
  value: T
  options: Array<SelectOption<T>>
  onChange: (value: T) => void
  /** Names the control for assistive technology. */
  label: string
  placeholder?: string
  disabled?: boolean
  className?: string
  /** What the closed button shows; the chosen option's label and detail by default. */
  renderValue?: (option: SelectOption<T> | undefined) => ReactNode
  /** An action in the popup that keeps the selected value and list open. */
  action?: { label: string; run: () => void; busy?: boolean; error?: string }
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<T>()
  const [place, setPlace] = useState<{ left: number; top: number; width: number; maxHeight: number; above: boolean } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const actionButton = useRef<HTMLButtonElement>(null)
  const typed = useRef({ text: '', at: 0 })
  const id = useId()
  const chosen = options.find(option => option.value === value)
  const enabled = useMemo(() => options.map((option, index) => option.disabled ? -1 : index).filter(index => index >= 0), [options])
  const activeIndex = options.findIndex(option => option.value === active && !option.disabled)

  const show = (at = options.indexOf(chosen!)) => {
    if (disabled) return
    setActive(options[at >= 0 && !options[at]?.disabled ? at : enabled[0]]?.value)
    setOpen(true)
  }
  const close = (focus = true) => { setOpen(false); if (focus) trigger.current?.focus() }
  const pick = (index: number) => {
    const option = options[index]
    if (!option || option.disabled) return
    if (option.value !== value) onChange(option.value)
    close()
  }
  const step = (by: number) => {
    if (!enabled.length) return
    const at = enabled.indexOf(activeIndex)
    setActive(options[enabled[Math.max(0, Math.min(enabled.length - 1, at < 0 ? 0 : at + by))]]?.value)
  }
  const seek = (key: string) => {
    // Typing a name jumps to it, as a native list does.
    const now = Date.now()
    typed.current = { text: now - typed.current.at < 700 ? typed.current.text + key.toLowerCase() : key.toLowerCase(), at: now }
    const found = options.findIndex(option => !option.disabled && option.label.toLowerCase().startsWith(typed.current.text))
    if (found >= 0) { if (open) setActive(options[found].value); else if (options[found].value !== value) onChange(options[found].value) }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (disabled) return
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) { event.preventDefault(); show() }
      else if (event.key.length === 1 && /\S/.test(event.key)) seek(event.key)
      return
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    else if (event.key === 'Tab') {
      if (actionButton.current && !event.shiftKey) { event.preventDefault(); actionButton.current.focus() }
      else close(false)
    }
    else if (event.key === 'ArrowDown') { event.preventDefault(); step(1) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); step(-1) }
    else if (event.key === 'Home') { event.preventDefault(); setActive(options[enabled[0]]?.value) }
    else if (event.key === 'End') { event.preventDefault(); setActive(options[enabled.at(-1) ?? -1]?.value) }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(activeIndex) }
    else if (event.key.length === 1 && /\S/.test(event.key)) seek(event.key)
  }

  // The list floats above everything (Settings scrolls and clips), below the
  // button or above it when there is no room, and follows it while open.
  useLayoutEffect(() => {
    if (!open) return
    const measure = () => {
      const box = trigger.current?.getBoundingClientRect()
      if (!box) return
      const below = window.innerHeight - box.bottom - 8
      const above = box.top - 8
      const flip = below < 180 && above > below
      setPlace({ left: box.left, top: flip ? box.top : box.bottom, width: box.width, maxHeight: Math.max(120, Math.min(320, flip ? above : below)), above: flip })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => { window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true) }
  }, [open])
  useEffect(() => {
    if (!open) return
    const away = (event: PointerEvent) => {
      const target = event.target as Node
      if (!trigger.current?.contains(target) && !popup.current?.contains(target)) close(false)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open])
  useEffect(() => {
    if (open && activeIndex >= 0) list.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeIndex])

  let lastGroup: string | undefined
  return <>
    <button ref={trigger} type="button" className={className ? `ambio-select ${className}` : 'ambio-select'}
      role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-activedescendant={open && activeIndex >= 0 ? `${id}-${activeIndex}` : undefined}
      data-value={value} disabled={disabled}
      onClick={() => open ? close() : show()} onKeyDown={onKeyDown}>
      <span className="ambio-select__value">
        {renderValue ? renderValue(chosen) : chosen
          ? <>{chosen.icon}{chosen.label}{chosen.detail && <small>{chosen.detail}</small>}</>
          : <span className="ambio-select__placeholder">{placeholder}</span>}
      </span>
      <Chevron direction="down" size={11} />
    </button>
    {open && place && createPortal(
      <div ref={popup} className="ambio-select__popup" data-above={place.above || undefined}
        style={{ left: place.left, top: place.top, minWidth: place.width, maxHeight: place.maxHeight }}>
        <ul ref={list} id={id} role="listbox" aria-label={label} className="ambio-select__list" onMouseDown={event => event.preventDefault()}>
          {options.map((option, index) => {
            const heading = option.group && option.group !== lastGroup ? option.group : undefined
            lastGroup = option.group
            return [
              heading && <li key={`group-${index}`} role="presentation" className="ambio-select__group">{heading}</li>,
              <li key={option.value} id={`${id}-${index}`} data-index={index} role="option"
                aria-selected={option.value === value} aria-disabled={option.disabled || undefined}
                data-active={index === activeIndex || undefined} data-grouped={option.group ? true : undefined}
                onPointerMove={() => { if (!option.disabled && active !== option.value) setActive(option.value) }}
                onClick={() => pick(index)}>
                <span>{option.icon}{option.label}{option.detail && <small>{option.detail}</small>}</span>
                {option.value === value && <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 6.2 2.3 2.3 4.7-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>}
              </li>,
            ]
          })}
        </ul>
        {action && <div className="ambio-select__action">
          <button type="button" tabIndex={-1} ref={actionButton} aria-disabled={action.busy || undefined}
            onClick={() => { if (!action.busy) action.run() }} onKeyDown={event => {
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
              if (event.key === 'Tab') {
                if (event.shiftKey) { event.preventDefault(); trigger.current?.focus() }
                else close()
              }
            }}>{action.label}</button>
          {action.error && <p role="alert">{action.error}</p>}
        </div>}
      </div>,
      document.body,
    )}
  </>
}
