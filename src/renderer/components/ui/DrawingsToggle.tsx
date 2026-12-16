import type { Ref } from 'react'

export function DrawingsToggle({ open, contentsId, buttonRef, onClick }: {
  open: boolean
  contentsId?: string
  buttonRef?: Ref<HTMLButtonElement>
  onClick: () => void
}) {
  const label = open ? 'Collapse Drawings' : 'Expand Drawings'
  return (
    <div className="ambio-sheet-rail__toggle-slot">
      <button
        ref={buttonRef}
        type="button"
        className="ambio-sheet-rail__toggle"
        aria-label={label}
        aria-expanded={open}
        aria-controls={contentsId}
        title={label}
        onClick={onClick}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          {open && <path d="M5.5 2.5H3A1.5 1.5 0 0 0 1.5 4v8A1.5 1.5 0 0 0 3 13.5h2.5z" fill="currentColor" fillOpacity=".65" />}
          <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" />
          <path d="M5.5 3v10" stroke="currentColor" />
        </svg>
      </button>
    </div>
  )
}
