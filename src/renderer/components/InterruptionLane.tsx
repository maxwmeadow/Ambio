import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  isDismissible,
  laneState,
  type Interruption,
  type InterruptionAction,
} from '../../shared/interruptions.ts'
import { useInterruptionStore } from '../store/interruptionStore.ts'
import { ConnectorLogo } from './ConnectorLogo'

/**
 * The single place anything interrupts you.
 *
 * One item on screen at a time, ranked by shared/interruptions.ts, with an
 * honest count of what is behind it. The count is what makes one-at-a-time
 * honest rather than concealing: you can always see there are three more and
 * step through them, but they never fight for the same pixels.
 *
 * A notice is one line: a small sign for what kind it is, what happened, why
 * in quieter words after it, and its buttons at the end of the same row. The
 * sign is the only thing that takes the kind's colour, so a notice never
 * shouts (Max, 2026-12-26).
 *
 * Position is fixed and exclusive. No other surface may occupy the top-centre
 * strip - that rule is the whole reason this component exists.
 */

/** The sign in words, for a screen reader. */
const KIND_LABEL: Record<Interruption['kind'], string> = {
  decision: 'Needs you',
  failure: 'Failed',
  invitation: 'For you',
  notice: 'Done',
  progress: 'Working',
  info: 'Note',
}

const SIGNS: Record<Exclude<Interruption['kind'], 'progress'>, ReactNode> = {
  decision: <><circle cx="8" cy="8" r="6.25" /><path d="M6.2 6.3a1.85 1.85 0 1 1 2.7 1.75c-.6.3-.9.65-.9 1.2M8 11.4v.1" /></>,
  failure: <><circle cx="8" cy="8" r="6.25" /><path d="M8 4.8v3.9M8 11.1v.1" /></>,
  invitation: <><path d="M4 2.75h5.2L12.5 6v7.25H4z" /><path d="M9 2.9V6.2h3.3M6.2 9h4M6.2 11h2.6" /></>,
  notice: <path d="m3 8.6 3.3 3.3L13 4.9" />,
  info: <><circle cx="8" cy="8" r="6.25" /><path d="M8 7.4v3.7M8 4.9V5" /></>,
}

function Sign({ item }: { item: Interruption }) {
  if (item.agent) return <ConnectorLogo clientId={item.agent} className="ambio-lane__sign" onDark />
  if (item.kind === 'progress') return <span className="ambio-lane__sign ambio-lane__ring" aria-hidden="true" />
  return <svg className="ambio-lane__sign" viewBox="0 0 16 16" aria-hidden="true">{SIGNS[item.kind]}</svg>
}

/** Takes a notice away once it has been in front of someone long enough (Interruption.seenForMs). */
function useSeen(item: Interruption | null, held: boolean, over: (id: string) => void) {
  const left = useRef<{ item: Interruption; ms: number } | null>(null)
  const [inFront, setInFront] = useState(() => document.hasFocus())
  useEffect(() => {
    const on = () => setInFront(true), off = () => setInFront(false)
    window.addEventListener('focus', on)
    window.addEventListener('blur', off)
    return () => { window.removeEventListener('focus', on); window.removeEventListener('blur', off) }
  }, [])
  useEffect(() => {
    if (!item?.seenForMs) return
    if (left.current?.item !== item) left.current = { item, ms: item.seenForMs }
    if (held || !inFront) return
    const from = Date.now(), counted = left.current
    const timer = setTimeout(() => over(item.id), counted.ms)
    return () => { clearTimeout(timer); counted.ms = Math.max(0, counted.ms - (Date.now() - from)) }
  }, [item, held, inFront, over])
}

/** `only`: a screen over the whole window says its own progress and offers; what failed or waits is still said here. */
export function InterruptionLane({ only }: { only?: ReadonlySet<Interruption['kind']> }) {
  const { items, dismiss, resolve } = useInterruptionStore(useShallow(state => ({
    items: state.items,
    dismiss: state.dismiss,
    resolve: state.resolve,
  })))

  // Expiry is the store's job - each entry owns a timer that removes it, so
  // `items` changing is the only thing that can change what is rendered.
  const { current, waiting } = laneState(only ? items.filter(item => only.has(item.kind)) : items, Date.now())
  const [held, setHeld] = useState(false)
  useSeen(current, held, resolve)

  // An action that talks to the daemon takes time, and a second click during
  // that window sends a second request: the first answer succeeds, the second
  // gets a 409, and the user is told the agent is still waiting when it is not.
  const [running, setRunning] = useState<string | null>(null)
  useEffect(() => {
    // A new question is a new decision to make, even if the last one is still
    // settling. Never leave the replacement stuck behind a stale guard.
    setRunning(null)
    setHeld(false)
  }, [current?.id])

  if (!current) return null

  const dismissible = isDismissible(current)
  const busy = running === current.id

  const runAction = async (action: InterruptionAction) => {
    if (busy) return
    setRunning(current.id)
    try {
      await action.run()
    } finally {
      // The entry is normally gone by now; this only matters when the action
      // failed and left the question on screen to be answered again.
      setRunning(value => (value === current.id ? null : value))
    }
  }

  const words = <>
    <strong className="ambio-lane__title">{current.title}</strong>
    {current.body && <> <span className="ambio-lane__body">{current.body}</span></>}
  </>

  return (
    <aside
      className="ambio-lane"
      data-kind={current.kind}
      role={current.kind === 'decision' ? 'alertdialog' : 'status'}
      aria-live={current.kind === 'decision' ? 'assertive' : 'polite'}
      aria-label={`${KIND_LABEL[current.kind]}: ${current.title}`}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
    >
      <Sign item={current} />

      <div className="ambio-lane__copy">
        {current.open
          ? <button type="button" className="ambio-lane__open" title={current.open.label} onClick={current.open.run}>{words}</button>
          : <p>{words}</p>}
        {current.code && <code className="ambio-lane__code" title={current.code}>{current.code}</code>}
      </div>

      {!!current.actions?.length && <div className="ambio-lane__actions">
        {current.actions.map(action => (
          <button
            key={action.label}
            type="button"
            className={
              action.primary
                ? 'ambio-lane__button ambio-lane__button--primary'
                : 'ambio-lane__button'
            }
            disabled={busy}
            onClick={() => void runAction(action)}
          >
            {action.label}
          </button>
        ))}
      </div>}

      {(waiting > 0 || dismissible) && <div className="ambio-lane__end">
        {waiting > 0 && (
          <span className="ambio-lane__waiting" title="Shown one at a time, most urgent first" aria-label={`${waiting} more waiting`}>
            +{waiting}
          </span>
        )}
        {dismissible && (
          <button
            type="button"
            className="ambio-lane__dismiss"
            onClick={() => {
              // Dismissal is the raiser's to define. Removing the entry without
              // telling them means a "not now" that is neither remembered nor
              // recoverable - and one that reappears on the next update.
              void current.onDismiss?.()
              dismiss(current.id)
            }}
            aria-label={current.dismissHint ?? `Dismiss: ${current.title}`}
            title={current.dismissHint ?? 'Dismiss'}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 2.5 7 7m0-7-7 7" /></svg>
          </button>
        )}
      </div>}

      {current.progress && <progress aria-label={current.title} value={current.progress.value} max={current.progress.max} />}
    </aside>
  )
}
