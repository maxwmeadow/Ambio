// The first launch goes from the startup splash straight into Harbor, the
// tutorial project, with nothing in between. This is the same splash
// (index.html's .ambio-boot), drawn over the workbench until Harbor's map has
// drawn, then faded away to show it with the welcome already up.
import { useEffect, useRef, useState } from 'react'
import wordmark from '../assets/branding/wordmark.svg'

/** How long to wait for the map before showing the workbench anyway. */
const MAP_WAIT_MS = 8000
const FADE_MS = 320

export function FirstRunCurtain({ waiting = false, onDone, onSkip }: {
  waiting?: boolean; onDone: () => void; onSkip: () => void
}) {
  const [leaving, setLeaving] = useState(false)
  const skipButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    skipButton.current?.focus()
    const handleKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Tab') return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.key === 'Escape') onSkip()
      else skipButton.current?.focus()
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [onSkip])

  useEffect(() => {
    if (waiting) return
    const started = Date.now()
    let timer = 0
    const check = () => {
      const drawn = document.querySelector('.react-flow__node') !== null
      if (drawn || Date.now() - started > MAP_WAIT_MS) {
        // One more beat so the map's own entrance is not caught half-way.
        timer = window.setTimeout(() => setLeaving(true), drawn ? 250 : 0)
        return
      }
      timer = window.setTimeout(check, 100)
    }
    check()
    return () => window.clearTimeout(timer)
  }, [waiting])

  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(onDone, FADE_MS)
    return () => window.clearTimeout(timer)
  }, [leaving, onDone])

  return (
    <div className="ambio-boot ambio-firstrun-curtain" data-leaving={leaving || undefined} aria-label="Setting up Ambio">
      <div className="ambio-boot__bar" />
      <div className="ambio-boot__body">
        <img src={wordmark} alt="Ambio" />
        <div className="ambio-boot__track" />
        <div className="ambio-boot__welcome" role="status">
          <strong>Getting your first look ready</strong>
          <span>Setting up Harbor, a small sample project with its map already made.</span>
        </div>
        <button ref={skipButton} type="button" className="ambio-welcome__secondary" onClick={onSkip}>Skip tour</button>
      </div>
    </div>
  )
}
