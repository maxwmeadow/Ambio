// The welcome the very first time Ambio opens: it opens in Harbor, the
// tutorial project, and offers the tour. A modal on purpose: a notice in the
// lane was too easy to miss (Max, 2026-11-16).
import { useEffect, useId, useRef } from 'react'
import { useTutorialStore } from '../store/tutorialStore'

export function TourWelcome({ covered, onSkip }: { covered: boolean; onSkip: () => void }) {
  const open = useTutorialStore(s => s.welcome)
  const start = useTutorialStore(s => s.start)
  const dismiss = useTutorialStore(s => s.dismissWelcome)
  const primary = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  useEffect(() => { if (open && !covered) primary.current?.focus() }, [open, covered])
  if (!open) return null

  const take = () => { dismiss(); start(0) }
  const skip = () => { dismiss(); onSkip() }

  return (
    <div className="ambio-welcome-backdrop" aria-hidden={covered || undefined} ref={node => { if (node) node.inert = covered }}>
      <section
        className="ambio-welcome"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); skip() }
          if (event.key === 'Tab') {
            const buttons = [...event.currentTarget.querySelectorAll('button')]
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
            event.preventDefault()
            buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus()
          }
        }}
      >
        <MapSketch />
        <h2 id={titleId} className="ambio-welcome__title">Welcome to Ambio</h2>
        <p className="ambio-welcome__body">
          Get to know Ambio in a short, guided tour. We’ll show you how to navigate the code map,
          work with agents, and review changes using Harbor, a sample project.
        </p>
        <button ref={primary} type="button" className="ambio-welcome__primary" onClick={take}>Take the tour</button>
        <button type="button" className="ambio-welcome__secondary" onClick={skip}>Skip, open my own project</button>
        <p className="ambio-welcome__hint">The tour is always in Help, Getting Started.</p>
      </section>
    </div>
  )
}

/** Live systems joined up, with one dashed planned system arriving: both directions at a glance. */
function MapSketch() {
  return (
    <svg className="ambio-welcome__sketch" viewBox="0 0 320 120" aria-hidden="true">
      <g className="ambio-welcome__edges">
        <path d="M92 40 H136" />
        <path d="M200 40 H232" />
        <path d="M168 58 V78" />
      </g>
      <rect className="ambio-welcome__system" x="20" y="18" width="72" height="44" />
      <rect className="ambio-welcome__system" x="136" y="18" width="64" height="40" />
      <rect className="ambio-welcome__system" x="232" y="18" width="68" height="44" />
      <rect className="ambio-welcome__planned" x="128" y="78" width="80" height="30" />
      <g className="ambio-welcome__labels">
        <text x="56" y="44">Api</text>
        <text x="168" y="42">Orders</text>
        <text x="266" y="44">Storage</text>
        <text x="168" y="97">Loyalty</text>
      </g>
    </svg>
  )
}
