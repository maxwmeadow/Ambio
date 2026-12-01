import React from 'react'
import { FLIP_MS, splitFlapFrames } from './splitFlap.ts'

/**
 * A rename, turned over like a departures board: every letter of the old
 * name flips through a couple of others and lands on the new one, left to
 * right, then the tiles melt back into the ordinary title.
 */
export function SplitFlapTitle({ from, to }: { from: string; to: string }) {
  const reduced = React.useMemo(() => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches, [])
  const [cells, setCells] = React.useState(() => [...from.padEnd(Math.max(from.length, to.length))])
  const [settling, setSettling] = React.useState(false)
  const [done, setDone] = React.useState(reduced)

  React.useEffect(() => {
    if (reduced) return
    const frames = splitFlapFrames(from, to)
    const timers = frames.map(frame => window.setTimeout(() => setCells(current => {
      const next = [...current]
      next[frame.index] = frame.char
      return next
    }), frame.at))
    const last = Math.max(0, ...frames.map(frame => frame.at))
    timers.push(window.setTimeout(() => setSettling(true), last + FLIP_MS + 120))
    timers.push(window.setTimeout(() => setDone(true), last + FLIP_MS + 520))
    return () => timers.forEach(timer => window.clearTimeout(timer))
  }, [from, to, reduced])

  if (done) return <>{to}</>
  return (
    <span className="ambio-split-flap" data-settling={settling ? 'true' : 'false'} role="img" aria-label={to}>
      {cells.map((char, index) => (
        // Keyed by the letter, so each new letter turns over.
        <span key={`${index}:${char}`} className="ambio-split-flap__cell" aria-hidden="true">{char || ' '}</span>
      ))}
    </span>
  )
}
