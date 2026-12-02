import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

export interface ContextMenuItem {
  label: string
  run: () => void
  danger?: boolean
  disabled?: boolean
  /** The keyboard shortcut that does the same, shown beside the label. */
  shortcut?: string
}
export type ContextMenuEntry = ContextMenuItem | 'separator'
export interface ContextMenuCustomRow {
  kind: 'custom'
  render: () => ReactNode
}
export type AnyContextMenuEntry = ContextMenuEntry | ContextMenuCustomRow

function isCustomRow(entry: AnyContextMenuEntry): entry is ContextMenuCustomRow {
  return typeof entry === 'object' && 'kind' in entry && entry.kind === 'custom'
}

/** A right-click menu at a point, kept inside the window; Escape, a click elsewhere or scrolling closes it. */
export function ContextMenu({ x, y, entries, onClose, onEscape, label, preserveFocus }: {
  x: number; y: number; entries: AnyContextMenuEntry[]; onClose: () => void; onEscape?: () => void; label?: string
  preserveFocus?: boolean
}) {
  const menu = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })
  const [activeItem, setActiveItem] = useState(-1)

  useLayoutEffect(() => {
    const element = menu.current
    if (!preserveFocus || !element) return
    // Text menus also open inside native dialogs and above app overlays.
    element.popover = 'manual'
    element.showPopover()
    return () => element.hidePopover()
  }, [preserveFocus])

  useLayoutEffect(() => {
    const rect = menu.current?.getBoundingClientRect()
    if (!rect) return
    setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    })
  }, [x, y])

  useEffect(() => {
    if (!preserveFocus) menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return
      if (event instanceof MouseEvent && menu.current?.contains(event.target as Node)) return
      // Escape closes the menu, not what the menu was opened over.
      if (event instanceof KeyboardEvent) {
        event.preventDefault()
        event.stopPropagation()
        onEscape?.()
      }
      onClose()
    }
    window.addEventListener('mousedown', close, true)
    window.addEventListener('keydown', close, true)
    window.addEventListener('wheel', onClose, { passive: true })
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('mousedown', close, true)
      window.removeEventListener('keydown', close, true)
      window.removeEventListener('wheel', onClose)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose, onEscape, preserveFocus])

  useEffect(() => {
    if (!preserveFocus) return
    // Moving DOM focus would commit inline renames and lose the editor's selection.
    const navigate = (event: KeyboardEvent) => {
      if (event.key === 'Tab') { onClose(); return }
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) return
      const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
      if (!buttons.length) return
      event.preventDefault()
      event.stopPropagation()
      const index = buttons.findIndex(button => Number(button.dataset.menuIndex) === activeItem)
      if (event.key === 'Enter' || event.key === ' ') { buttons[Math.max(0, index)].click(); return }
      const last = buttons.length - 1
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
        : event.key === 'ArrowDown' ? (index + 1) % buttons.length : index <= 0 ? last : index - 1
      setActiveItem(Number(buttons[next].dataset.menuIndex))
      buttons[next].scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener('keydown', navigate, true)
    return () => window.removeEventListener('keydown', navigate, true)
  }, [activeItem, onClose, preserveFocus])

  if (entries.length === 0) return null
  return (
    <div
      ref={menu}
      className="ambio-context-menu"
      role="menu"
      aria-label={label}
      style={{ left: position.left, top: position.top }}
      onContextMenu={event => event.preventDefault()}
      onPointerDown={preserveFocus ? event => event.stopPropagation() : undefined}
      onMouseDown={preserveFocus ? event => { event.preventDefault(); event.stopPropagation() } : undefined}
      onPointerMove={preserveFocus ? () => setActiveItem(-1) : undefined}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        const buttons = [...(menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next = buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]
        next?.focus()
      }}
    >
      {entries.map((entry, index) => entry === 'separator'
        ? <hr key={`separator-${index}`} />
        : isCustomRow(entry)
          ? <div key={`custom-${index}`}>{entry.render()}</div>
          : (
            <button
              key={index}
              type="button"
              role="menuitem"
              disabled={entry.disabled}
              tabIndex={preserveFocus ? -1 : undefined}
              data-menu-index={preserveFocus ? index : undefined}
              data-active={activeItem === index ? 'true' : undefined}
              className={entry.danger ? 'ambio-context-menu__danger' : undefined}
              onClick={() => { onClose(); entry.run() }}
            >
              <span>{entry.label}</span>
              {entry.shortcut && <kbd className="ambio-context-menu__shortcut">{entry.shortcut}</kbd>}
            </button>
          ))}
      {preserveFocus && <span className="ambio-context-menu__announcement" role="status">
        {activeItem >= 0 && (() => {
          const active = entries[activeItem]
          return active && active !== 'separator' && !isCustomRow(active) ? active.label : undefined
        })()}
      </span>}
    </div>
  )
}
