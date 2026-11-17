// The Getting Started tour. One card that spotlights the part of Ambio a stop
// is about and explains it. The spotlit part is live, so the person can try it
// (pan the map, open a file, search); everything else is held until they move
// on. Nothing waits for them to act, and closing leaves the app as it was.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { COMMANDS, commandForKey, formatAccelerator, type CommandId } from '../../shared/appMenu'
import { TOUR_STOPS, fillShortcuts, type TourOverlay } from '../../shared/tutorial'
import { currentPlatform, emitCommand } from '../app/commands'
import { useTutorialStore } from '../store/tutorialStore'
import { showDemo, type UndoDemo } from './tourDemos'

const CARD_WIDTH = 340
const GAP = 14
const MARGIN = 12
/** The lit margin around a spotlit element, where its ring sits. */
const PAD = 4

interface Box { left: number; top: number; width: number; height: number }

/**
 * What a stop may open from its spotlight. A window steps the tour aside until
 * it closes; a menu or side panel is lit and live beside the spotlight.
 */
const OVERLAYS: Record<TourOverlay, { selector: string; aside: boolean }> = {
  'code-editor': { selector: '.source-preview-backdrop:not([hidden])', aside: true },
  search: { selector: '.ambio-search-backdrop', aside: true },
  dialog: { selector: '.ambio-dialog-backdrop', aside: true },
  replay: { selector: '.ambio-replay', aside: true },
  menu: { selector: '.ambio-context-menu, .ambio-menubar__dropdown', aside: false },
  'detail-panel': { selector: '.ambio-detail-panel', aside: false },
  checkouts: { selector: '.ambio-checkouts', aside: false },
}

function boxOf(element: Element): Box | null {
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
}

/** The first of a stop's targets on screen, with the name it was found by. */
function findTarget(targets: readonly string[] | undefined): { name: string; element: HTMLElement; box: Box } | null {
  for (const target of targets ?? []) {
    for (const element of document.querySelectorAll<HTMLElement>(`[data-tutorial-target="${target}"]`)) {
      const box = boxOf(element)
      if (box) return { name: target, element, box }
    }
  }
  return null
}

/** What the stop's allowed overlays are doing right now. */
function findOverlays(opens: readonly TourOverlay[] | undefined): { aside: boolean; live: HTMLElement[] } {
  const live: HTMLElement[] = []
  for (const overlay of opens ?? []) {
    for (const element of document.querySelectorAll<HTMLElement>(OVERLAYS[overlay].selector)) {
      if (!boxOf(element)) continue
      if (OVERLAYS[overlay].aside) return { aside: true, live: [] }
      live.push(element)
    }
  }
  return { aside: false, live }
}

/**
 * What the spotlight is on. The key is the target's name ('none' for the
 * whole app dimmed): two stops about the same thing share it, so moving
 * between them changes the words on the card and nothing else.
 * ready: measured on screen. Before that it is a placeholder, never faded out.
 */
interface Spot { key: string; box: Box | null; holes: Box[]; ready: boolean }
const NO_SPOT: Spot = { key: 'none', box: null, holes: [], ready: false }

/** How long a stop that opens something waits for it before lighting the fallback. */
const OPEN_WAIT_MS = 700

function sameBox(a: Box | null, b: Box | null) {
  return a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height)
}

function sameSpot(a: Spot, b: Spot) {
  return a.ready === b.ready && a.key === b.key && sameBox(a.box, b.box)
    && a.holes.length === b.holes.length && a.holes.every((hole, at) => sameBox(hole, b.holes[at]))
}

function inside(box: Box | null, x: number, y: number) {
  return !!box && x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height
}

/** A target this big (the canvas) is shown by keeping the card off it, not beside it. */
function isLarge(target: Box) {
  return target.width * target.height > window.innerWidth * window.innerHeight * 0.4
}

/**
 * Beside the target where the card fits (below, above, right, left). For a
 * large target (the map), at the window's lower-left edge, mostly over the
 * dimmed sheet rail and clear of the minimap and bins. With nothing to point
 * at, centred.
 */
function placeCard(target: Box | null, height: number): { left: number; top: number } {
  const width = Math.min(CARD_WIDTH, window.innerWidth - MARGIN * 2)
  const clampX = (x: number) => Math.min(Math.max(x, MARGIN), window.innerWidth - width - MARGIN)
  const clampY = (y: number) => Math.min(Math.max(y, MARGIN), window.innerHeight - height - MARGIN)
  if (!target) return { left: clampX((window.innerWidth - width) / 2), top: clampY(window.innerHeight * 0.28) }
  if (isLarge(target)) return { left: MARGIN, top: clampY(target.top + target.height - height - 24) }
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

/** Keys that move around inside the card itself. */
const CARD_KEYS = ['Tab', 'Enter', ' ', 'ArrowLeft', 'ArrowRight', 'Shift']

export function TourCard() {
  const open = useTutorialStore(s => s.open)
  const index = useTutorialStore(s => s.stop)
  const go = useTutorialStore(s => s.go)
  const close = useTutorialStore(s => s.close)
  const welcome = useTutorialStore(s => s.welcome)
  const stop = TOUR_STOPS[index]
  const card = useRef<HTMLElement>(null)
  const [spot, setSpot] = useState<Spot>(NO_SPOT)
  // A window the person opened from the spotlight is in front: the tour waits.
  const [aside, setAside] = useState(false)
  const [height, setHeight] = useState(220)
  const [contents, setContents] = useState(false)
  // The spotlight being left, fading out while the next fades in.
  const [leaving, setLeaving] = useState<Spot | null>(null)
  const shown = useRef<Spot | null>(null)
  // What is live right now, for the keyboard: the spotlit element and any
  // menu or panel opened from it, and where the pointer last was.
  const live = useRef<{ target: HTMLElement | null; overlays: HTMLElement[] }>({ target: null, overlays: [] })
  const pointer = useRef<{ x: number; y: number } | null>(null)

  // Show what this stop is about when it is hidden, and put it back on the
  // way out, so paging through or closing leaves the app as it was.
  useEffect(() => {
    if (!open || !stop.reveal || findTarget(stop.targets)) return
    const reveal = stop.reveal
    emitCommand(reveal)
    return () => emitCommand(reveal)
  }, [open, stop])

  // Put this stop's real panel on screen, and take it away when the person
  // moves on or closes the tour, even if it is still opening.
  useEffect(() => {
    if (!open || !stop.demo) return
    let undo: UndoDemo | null = null
    let left = false
    void showDemo(stop.demo).then(cleanup => {
      if (left) { void cleanup(); return }
      undo = cleanup
    }).catch(() => {})
    return () => { left = true; void undo?.() }
  }, [open, stop])

  // Keys reach the card, whatever is live (a file being renamed, the map
  // under the pointer, a window opened from the spotlight) and the shortcuts
  // this stop names. Every other key is held, so nothing opens underneath.
  useEffect(() => {
    if (!open) return
    const track = (event: PointerEvent) => { pointer.current = { x: event.clientX, y: event.clientY } }
    const guard = (event: KeyboardEvent) => {
      if (asideRef.current) return
      const target = event.target instanceof Node ? event.target : null
      const inCard = !!target && !!card.current?.contains(target)
      const { target: spotlit, overlays } = live.current
      const inLive = !!target && (!!spotlit?.contains(target) || overlays.some(element => element.contains(target)))
      const overLive = target === document.body && !!pointer.current && !!spotlit
        && inside(boxOf(spotlit), pointer.current.x, pointer.current.y)
      if (event.key === 'Escape') {
        // Escape belongs to a live thing that uses it (a field being typed in,
        // a menu or panel opened from the spotlight); otherwise it closes the tour.
        const typing = target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
        if (inLive && (typing || overlays.some(element => element.contains(target)))) return
        event.preventDefault(); event.stopPropagation(); close()
        return
      }
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey
      if (inCard) {
        if (plain && CARD_KEYS.includes(event.key)) return
      } else {
        const command = commandForKey(event, currentPlatform())
        if (command ? stopRef.current.shortcuts?.includes(command) : (inLive || overLive)) return
      }
      event.preventDefault(); event.stopPropagation()
    }
    window.addEventListener('pointermove', track, true)
    window.addEventListener('keydown', guard, true)
    return () => {
      window.removeEventListener('pointermove', track, true)
      window.removeEventListener('keydown', guard, true)
    }
  }, [open, close])
  const asideRef = useRef(aside)
  asideRef.current = aside
  const stopRef = useRef(stop)
  stopRef.current = stop

  // When the spotlight moves to something else (or the tour closes), the old
  // one fades out where it was. Staying on the same thing changes nothing.
  useLayoutEffect(() => {
    const before = shown.current
    if (!before?.ready || (open && !aside && before.key === spot.key)) return
    setLeaving(before)
    const timer = setTimeout(() => setLeaving(null), 220)
    return () => clearTimeout(timer)
  }, [open, aside, spot.key])
  useEffect(() => { shown.current = open && !aside && spot.ready ? spot : null })

  // Follow the target every frame while the tour is open: panels slide in,
  // sidebars resize, menus open, and a spotlight that lags behind looks broken.
  // Measured before paint, so a stop never flashes at the last stop's place.
  useLayoutEffect(() => {
    if (!open) { setSpot(NO_SPOT); setAside(false); return }
    const started = performance.now()
    const primary = stop.targets?.[0]
    const opens = !!(stop.demo || stop.reveal)
    let frame = 0
    const measure = () => {
      const overlays = findOverlays(stop.opens)
      setAside(overlays.aside)
      if (overlays.aside) return
      const found = findTarget(stop.targets)
      live.current = { target: found?.element ?? null, overlays: overlays.live }
      // A stop that opens its panel keeps the last spotlight for a moment
      // rather than lighting the button and then jumping to the panel.
      if (opens && found?.name !== primary && performance.now() - started < OPEN_WAIT_MS) return
      const holes = overlays.live.map(boxOf).filter((box): box is Box => !!box)
      const next: Spot = found
        ? { key: found.name, box: found.box, holes, ready: true }
        : { ...NO_SPOT, holes, ready: true }
      setSpot(current => sameSpot(current, next) ? current : next)
    }
    const loop = () => { measure(); frame = requestAnimationFrame(loop) }
    measure()
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [open, stop])

  useLayoutEffect(() => {
    if (open && card.current) setHeight(card.current.offsetHeight)
  })

  // The card takes focus for each stop, and again when a window it stepped
  // aside for closes, so Next is one key away.
  useEffect(() => { if (open && !aside) card.current?.focus() }, [open, aside, index])
  // The window controls dim with the rest, unless a window is in front.
  const dimmed = (open && !aside) || welcome
  useEffect(() => {
    if (!dimmed) return
    void window.ambio?.setTitleBarDimmed?.(true)
    return () => { void window.ambio?.setTitleBarDimmed?.(false) }
  }, [dimmed])
  useEffect(() => setContents(false), [index])

  const leavingVeil = leaving && <Veil key={`leaving:${leaving.key}`} spot={leaving} leaving />
  if (!open || aside) return leavingVeil || null

  const last = index === TOUR_STOPS.length - 1
  const position = placeCard(spot.box, height)

  return (
    <>
      {leavingVeil}
      <Veil key={`spot:${spot.key}`} spot={spot} onBlocked={() => card.current?.focus()} />
      <section
        // Redrawn, and so faded in, only when it moves to something else.
        key={`card:${spot.key}`}
        ref={card}
        className="ambio-tour"
        role="dialog"
        aria-modal="false"
        aria-label="Getting started"
        tabIndex={-1}
        style={{ left: position.left, top: position.top, width: Math.min(CARD_WIDTH, window.innerWidth - MARGIN * 2) }}
        onKeyDown={event => {
          if (event.key === 'ArrowRight' && !last) go(index + 1)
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
 * The dimmed layer over everything but the spotlit part and whatever menu or
 * panel was opened from it. Its holes are live; the rest takes every click,
 * scroll and right-click. Fades in and out, never slides.
 */
function Veil({ spot, leaving = false, onBlocked }: { spot: Spot; leaving?: boolean; onBlocked?: () => void }) {
  const holes = [...(spot.box ? [spot.box] : []), ...spot.holes].map(box => ({
    left: box.left - PAD, top: box.top - PAD, right: box.left + box.width + PAD, bottom: box.top + box.height + PAD,
  }))
  // One even-odd polygon: the window, then each hole, joined back to the
  // corner along zero-width seams.
  const points = ['0 0', '100% 0', '100% 100%', '0 100%', '0 0']
  for (const hole of holes) {
    points.push(`${hole.left}px ${hole.top}px`, `${hole.right}px ${hole.top}px`, `${hole.right}px ${hole.bottom}px`,
      `${hole.left}px ${hole.bottom}px`, `${hole.left}px ${hole.top}px`, '0 0')
  }
  const ring = spot.box && !isLarge(spot.box) ? spot.box : null
  return (
    <>
      <div
        className="ambio-tour__veil"
        aria-hidden="true"
        data-leaving={leaving || undefined}
        style={{ clipPath: `polygon(evenodd, ${points.join(', ')})` }}
        onPointerDown={event => { event.preventDefault(); onBlocked?.() }}
        onWheel={event => event.stopPropagation()}
        onContextMenu={event => event.preventDefault()}
      />
      {ring && (
        <div
          className="ambio-tour__ring"
          aria-hidden="true"
          data-leaving={leaving || undefined}
          style={{ left: ring.left - PAD, top: ring.top - PAD, width: ring.width + PAD * 2, height: ring.height + PAD * 2 }}
        />
      )}
    </>
  )
}
