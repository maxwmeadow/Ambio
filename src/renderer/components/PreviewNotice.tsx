// The one-time notice that Ambio is a pre-1.0 preview, shown the first time
// someone reaches the home screen after the tour (or after skipping it).
import { useEffect, useId, useRef } from 'react'
import { useTutorialStore } from '../store/tutorialStore'

const ISSUES_URL = 'https://github.com/maxwmeadow/Ambio/issues'
const CONTRIBUTING_URL = 'https://github.com/maxwmeadow/Ambio/blob/main/CONTRIBUTING.md'

export function PreviewNotice() {
  const open = useTutorialStore(s => s.previewNotice)
  const dismiss = useTutorialStore(s => s.dismissPreviewNotice)
  const primary = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  useEffect(() => { if (open) primary.current?.focus() }, [open])
  if (!open) return null

  return (
    <div className="ambio-welcome-backdrop">
      <section
        className="ambio-welcome ambio-preview-notice"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); dismiss() }
          if (event.key === 'Tab') {
            const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('a, button')]
            const index = controls.indexOf(document.activeElement as HTMLElement)
            event.preventDefault()
            controls[(index + (event.shiftKey ? controls.length - 1 : 1)) % controls.length]?.focus()
          }
        }}
      >
        <h2 id={titleId} className="ambio-welcome__title">An early preview</h2>
        <p className="ambio-welcome__body">
          You’re using a pre-1.0 version of Ambio, so expect bugs and rough edges.
        </p>
        <p className="ambio-welcome__body">
          If something goes wrong, please <a href={ISSUES_URL} target="_blank" rel="noreferrer">open an issue on GitHub</a> with
          what you did, what you expected and your operating system.
        </p>
        <p className="ambio-welcome__body">
          Ambio is open source and contributions are welcome. See the <a href={CONTRIBUTING_URL} target="_blank" rel="noreferrer">contributing guide</a> to get started.
        </p>
        <button ref={primary} type="button" className="ambio-welcome__primary" onClick={dismiss}>Got it</button>
      </section>
    </div>
  )
}
