// The first launch goes from the startup splash straight into Harbor, the
// tutorial project, with nothing in between. This is the same splash
// (index.html's .ambio-boot), drawn over the workbench until Harbor's map has
// drawn, then faded away to show it with the welcome already up.
import { useEffect, useState } from 'react'

/** How long to wait for the map before showing the workbench anyway. */
const MAP_WAIT_MS = 8000
const FADE_MS = 320

export function FirstRunCurtain({ onDone }: { onDone: () => void }) {
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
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
  }, [])

  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(onDone, FADE_MS)
    return () => window.clearTimeout(timer)
  }, [leaving, onDone])

  return (
    <div className="ambio-boot ambio-firstrun-curtain" data-leaving={leaving || undefined} role="status" aria-label="Setting up Ambio">
      <div className="ambio-boot__bar" />
      <div className="ambio-boot__body">
        <img src="./assets/branding/wordmark.svg" alt="Ambio" />
        <div className="ambio-boot__track" />
        <FirstRunWelcome />
      </div>
    </div>
  )
}

/** The words under the splash while the first launch sets up Harbor. */
export function FirstRunWelcome() {
  return (
    <div className="ambio-boot__welcome">
      <strong>Getting your first look ready</strong>
      <span>Setting up Harbor, a small sample project with its map already made.</span>
    </div>
  )
}
