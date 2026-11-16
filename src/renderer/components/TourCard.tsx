// The Getting Started tour. One card that points at the real control a stop
// is about and explains it. The person pages through freely: nothing waits
// for them to do anything, and closing at any stop leaves the app as it was.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { COMMANDS, formatAccelerator, type CommandId } from '../../shared/appMenu'
import { TOUR_STOPS, fillShortcuts, type TourIllustration } from '../../shared/tutorial'
import { currentPlatform, emitCommand } from '../app/commands'
import { useTutorialStore } from '../store/tutorialStore'
import { showDemo, type UndoDemo } from './tourDemos'

const CARD_WIDTH = 340
const GAP = 14
const MARGIN = 12

interface Box { left: number; top: number; width: number; height: number }

/** The first of a stop's targets on screen, with the name it was found by. */
function findTarget(targets: readonly string[] | undefined): { name: string; box: Box } | null {
  for (const target of targets ?? []) {
    for (const element of document.querySelectorAll<HTMLElement>(`[data-tutorial-target="${target}"]`)) {
      const rect = element.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        return { name: target, box: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } }
      }
    }
  }
  return null
}

/**
 * What the spotlight is on. The key is the target's name ('none' for the
 * whole app dimmed): two stops about the same thing share it, so moving
 * between them changes the words on the card and nothing else.
 */
/** ready: measured on screen. Before that it is a placeholder, never faded out. */
interface Spot { key: string; box: Box | null; ready: boolean }
const NO_SPOT: Spot = { key: 'none', box: null, ready: false }

/** How long a stop that opens something waits for it before lighting the fallback. */
const OPEN_WAIT_MS = 700

function sameBox(a: Box | null, b: Box | null) {
  return a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height)
}

/** A target this big (the canvas) is shown by keeping the card off it, not beside it. */
function isLarge(target: Box) {
  return target.width * target.height > window.innerWidth * window.innerHeight * 0.4
}

/**
 * Beside the target where the card fits (below, above, right, left). Inside a
 * large target, in its lower-left corner: clear of the minimap (top right),
 * the bins (bottom right) and most of the map. With nothing to point at, centred.
 */
function placeCard(target: Box | null, height: number): { left: number; top: number } {
  const width = Math.min(CARD_WIDTH, window.innerWidth - MARGIN * 2)
  const clampX = (x: number) => Math.min(Math.max(x, MARGIN), window.innerWidth - width - MARGIN)
  const clampY = (y: number) => Math.min(Math.max(y, MARGIN), window.innerHeight - height - MARGIN)
  if (!target) return { left: clampX((window.innerWidth - width) / 2), top: clampY(window.innerHeight * 0.28) }
  if (isLarge(target)) {
    // 48px in: past the infrastructure tab on the canvas's left edge.
    return { left: clampX(target.left + 48), top: clampY(target.top + target.height - height - 24) }
  }
  const centreX = target.left + target.width / 2 - width / 2
  const centreY = target.top + target.height / 2 - height / 2
  if (target.top + target.height + GAP + height <= window.innerHeight - MARGIN) {
    return { left: clampX(centreX), top: target.top + target.height + GAP }
  }
  if (target.top - GAP - height >= MARGIN) return { left: clampX(centreX), top: target.top - GAP - height }
  if (target.left + target.width + GAP + width <= window.innerWidth - MARGIN) {
    return { left: target.left + target.width + GAP, top: clampY(centreY) }
  }
  if (target.left - GAP - width >= MARGIN) return { left: target.left - GAP - width, top: clampY(centreY) }
  return { left: clampX(centreX), top: clampY(centreY) }
}

function shortcut(id: CommandId) {
  const accelerator = COMMANDS[id]?.accelerator
  return accelerator ? formatAccelerator(accelerator, currentPlatform()) : undefined
}

export function TourCard() {
  const open = useTutorialStore(s => s.open)
  const index = useTutorialStore(s => s.stop)
  const go = useTutorialStore(s => s.go)
  const close = useTutorialStore(s => s.close)
  // The tour and its welcome both dim the window, native controls included.
  const dimmed = useTutorialStore(s => s.open || s.welcome)
  const stop = TOUR_STOPS[index]
  const card = useRef<HTMLElement>(null)
  const [spot, setSpot] = useState<Spot>(NO_SPOT)
  const [height, setHeight] = useState(220)
  const [contents, setContents] = useState(false)
  // The spotlight being left, fading out while the next fades in.
  const [leaving, setLeaving] = useState<Spot | null>(null)
  const shown = useRef<Spot | null>(null)

  // Show what this stop is about when it is hidden, and put it back on the
  // way out, so paging through or closing leaves the app as it was.
  useEffect(() => {
    if (!open || !stop.reveal || findTarget(stop.targets)) return
    const reveal = stop.reveal
    emitCommand(reveal)
    return () => emitCommand(reveal)
  }, [open, stop])

  // Put this stop's real panel or example on screen, and take it away when
  // the person moves on or closes the tour, even if it is still opening.
  // Whatever opened may take focus; the card takes it back.
  useEffect(() => {
    if (!open || !stop.demo) return
    let undo: UndoDemo | null = null
    let left = false
    void showDemo(stop.demo).then(cleanup => {
      if (left) { void cleanup(); return }
      undo = cleanup
      requestAnimationFrame(() => card.current?.focus())
    }).catch(() => {})
    return () => { left = true; void undo?.() }
  }, [open, stop])

  // While the tour is open it is the only thing that answers. The blocker
  // takes every click and scroll; keys reach only the card, so a shortcut or
  // a stray key cannot open something underneath the tour.
  useEffect(() => {
    if (!open) return
    const guard = (event: KeyboardEvent) => {
      const inCard = !!card.current && event.target instanceof Node && card.current.contains(event.target)
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); close()
        return
      }
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey
      if (inCard && plain && ['Tab', 'Enter', ' ', 'ArrowLeft', 'ArrowRight', 'Shift'].includes(event.key)) return
      event.preventDefault(); event.stopPropagation()
      // Focus wandered (something underneath took it): page from here anyway.
      if (!inCard && plain && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
        const { stop: at, go: move } = useTutorialStore.getState()
        move(at + (event.key === 'ArrowRight' ? 1 : -1))
      }
      if (!inCard) card.current?.focus()
    }
    window.addEventListener('keydown', guard, true)
    return () => window.removeEventListener('keydown', guard, true)
  }, [open, close])

  // When the spotlight moves to something else (or the tour closes), the old
  // one fades out where it was. Staying on the same thing changes nothing.
  useLayoutEffect(() => {
    const before = shown.current
    if (!before?.ready || (open && before.key === spot.key)) return
    setLeaving(before)
    const timer = setTimeout(() => setLeaving(null), 220)
    return () => clearTimeout(timer)
  }, [open, spot.key])
  useEffect(() => { shown.current = open && spot.ready ? spot : null })

  // Follow the target every frame while the tour is open: panels slide in,
  // sidebars resize, and a spotlight that lags behind them looks broken.
  // Measured before paint, so a stop never flashes at the last stop's place.
  useLayoutEffect(() => {
    if (!open) { setSpot(NO_SPOT); return }
    const started = performance.now()
    const primary = stop.targets?.[0]
    const opens = !!(stop.demo || stop.reveal)
    let frame = 0
    const measure = () => {
      const found = findTarget(stop.targets)
      // A stop that opens its panel keeps the last spotlight for a moment
      // rather than lighting the button and then jumping to the panel.
      if (opens && found?.name !== primary && performance.now() - started < OPEN_WAIT_MS) return
      const next: Spot = found ? { key: found.name, box: found.box, ready: true } : { ...NO_SPOT, ready: true }
      setSpot(current => current.ready && current.key === next.key && sameBox(current.box, next.box) ? current : next)
    }
    const loop = () => { measure(); frame = requestAnimationFrame(loop) }
    measure()
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [open, stop])

  useLayoutEffect(() => {
    if (open && card.current) setHeight(card.current.offsetHeight)
  })

  // The card is redrawn for each stop (so it fades in), which loses focus.
  useEffect(() => { if (open) card.current?.focus() }, [open, index])
  useEffect(() => {
    if (!dimmed) return
    void window.ambio?.setTitleBarDimmed?.(true)
    return () => { void window.ambio?.setTitleBarDimmed?.(false) }
  }, [dimmed])
  useEffect(() => setContents(false), [index])

  const leavingSpot = leaving && <Spotlight key={`leaving:${leaving.key}`} box={leaving.box} leaving />
  if (!open) return leavingSpot || null

  const last = index === TOUR_STOPS.length - 1
  const position = placeCard(spot.box, height)

  return (
    <>
      {leavingSpot}
      <Spotlight key={`spot:${spot.key}`} box={spot.box} />
      <div
        className="ambio-tour__blocker"
        aria-hidden="true"
        onPointerDown={event => { event.preventDefault(); card.current?.focus() }}
        onWheel={event => event.stopPropagation()}
        onContextMenu={event => event.preventDefault()}
      />
      <section
        // Redrawn, and so faded in, only when it moves to something else.
        key={`card:${spot.key}`}
        ref={card}
        className="ambio-tour"
        role="dialog"
        aria-modal="true"
        aria-label="Getting started"
        tabIndex={-1}
        style={{ left: position.left, top: position.top, width: Math.min(CARD_WIDTH, window.innerWidth - MARGIN * 2) }}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); close() }
          else if (event.key === 'ArrowRight' && !last) go(index + 1)
          else if (event.key === 'ArrowLeft' && index > 0) go(index - 1)
        }}
      >
        <header className="ambio-tour__header">
          <h2 className="ambio-tour__title">{stop.title}</h2>
          <button type="button" className="ambio-tour__close" onClick={close} aria-label="Close the tour" title="Close the tour">×</button>
        </header>

        {contents ? (
          <ol className="ambio-tour__contents" aria-label="Tour contents">
            {TOUR_STOPS.map((item, at) => (
              <li key={item.id}>
                <button type="button" aria-current={at === index ? 'step' : undefined} onClick={() => go(at)}>
                  {item.title}
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <div className="ambio-tour__body">
            {stop.illustration && <Illustration kind={stop.illustration} />}
            {stop.body.map(paragraph => <p key={paragraph}>{fillShortcuts(paragraph, shortcut)}</p>)}
          </div>
        )}

        <footer className="ambio-tour__footer">
          <button type="button" className="ambio-tour__position" aria-expanded={contents} onClick={() => setContents(value => !value)}>
            {contents ? 'Back to this part' : `${index + 1} of ${TOUR_STOPS.length}`}
          </button>
          <div className="ambio-tour__nav">
            <button type="button" className="ambio-tour__button" disabled={index === 0} onClick={() => go(index - 1)}>Back</button>
            {last
              ? <button type="button" className="ambio-tour__button ambio-tour__button--primary" onClick={() => { go(0); close() }}>Done</button>
              : <button type="button" className="ambio-tour__button ambio-tour__button--primary" onClick={() => go(index + 1)}>Next</button>}
          </div>
        </footer>
      </section>
    </>
  )
}

/**
 * Everything but the part being explained dims; with nothing to point at, the
 * whole app does, so the card is what you see. Fades in and out, never slides.
 */
function Spotlight({ box, leaving = false }: { box: Box | null; leaving?: boolean }) {
  if (!box) return <div className="ambio-tour__dim" aria-hidden="true" data-leaving={leaving || undefined} />
  return (
    <div
      className="ambio-tour__highlight"
      aria-hidden="true"
      data-large={isLarge(box) || undefined}
      data-leaving={leaving || undefined}
      style={{ left: box.left - 4, top: box.top - 4, width: box.width + 8, height: box.height + 8 }}
    />
  )
}

/** A small picture of a surface a new project has nothing to show in yet. */
function Illustration({ kind }: { kind: TourIllustration }) {
  if (kind === 'review') {
    return (
      <div className="ambio-tour__picture" aria-hidden="true">
        <span className="ambio-tour__picture-label">To review</span>
        <span className="ambio-tour__picture-row"><span>New system Billing</span><span className="ambio-tour__marks">✓ ✕</span></span>
        <span className="ambio-tour__picture-row"><span>Move invoice.ts to Billing</span><span className="ambio-tour__marks">✓ ✕</span></span>
      </div>
    )
  }
  return (
    <div className="ambio-tour__picture" aria-hidden="true">
      <span className="ambio-tour__picture-row"><span>Billing</span><span className="ambio-tour__state" data-state="built">Built</span></span>
      <span className="ambio-tour__picture-row"><span>invoice.ts</span><span className="ambio-tour__state" data-state="built">Built</span></span>
      <span className="ambio-tour__picture-row"><span>Billing uses Email</span><span className="ambio-tour__state" data-state="differs">Differs</span></span>
    </div>
  )
}
