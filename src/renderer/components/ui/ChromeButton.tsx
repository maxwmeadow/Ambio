import type { AriaAttributes, PropsWithChildren } from 'react'

type ChromeButtonProps = PropsWithChildren<{
  onClick: () => void
  label: string
  visualLabel?: string
  shortcut?: string
  active?: boolean
  ariaControls?: string
  ariaExpanded?: boolean
  ariaPressed?: boolean
  ariaHasPopup?: AriaAttributes['aria-haspopup']
  /** What the Getting Started tour calls this button when it points at it. */
  tutorialTarget?: string
}>

export function ChromeButton({
  onClick,
  label,
  visualLabel,
  shortcut,
  active = false,
  ariaControls,
  ariaExpanded,
  ariaPressed,
  ariaHasPopup,
  tutorialTarget,
  children,
}: ChromeButtonProps) {
  return (
    <button
      type="button"
      className={active ? 'ambio-chrome-button ambio-chrome-button--active' : 'ambio-chrome-button'}
      onClick={onClick}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      aria-controls={ariaControls}
      aria-expanded={ariaExpanded}
      aria-pressed={ariaPressed}
      aria-haspopup={ariaHasPopup}
      data-tutorial-target={tutorialTarget}
    >
      {children}
      <span className="ambio-chrome-button__label">{visualLabel ?? label}</span>
      {shortcut && <kbd className="ambio-chrome-button__shortcut">{shortcut}</kbd>}
    </button>
  )
}
