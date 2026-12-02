// The spotlight shows what a lesson is about. Guided lessons separately
// decide which actions are available and keep their card on the next surface.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { COMMANDS, commandForKey, formatAccelerator, type CommandId } from '../../shared/appMenu'
import { TOUR_STOPS, fillShortcuts, type TourStop } from '../../shared/tutorial'
import { currentPlatform, emitCommand } from '../app/commands'
import { useTutorialStore } from '../store/tutorialStore'
import { showDemo, enqueueTourWork, type ShownDemo } from './tourDemos'

const CARD_WIDTH = 340
const GAP = 14
const MARGIN = 12
/** The lit margin around a spotlit element, where its ring sits. */
const PAD = 4
const FADE_MS = 220
/** How long a changing stop waits for what it shows before showing anyway. */
const SETTLE_WAIT_MS = 900

interface Box { left: number; top: number; width: number; height: number }

/**
 * Windows that take over: the tour steps aside while one is open that is not
 * part of what the stop shows.
 */
const WINDOWS = [
  '[data-tutorial-target="code-editor"]:not([hidden])',
  '.ambio-search-backdrop',
  '.ambio-dialog-backdrop',
  '.ambio-guide-backdrop',
  '.ambio-replay',
  '.ambio-investigations-menu',
  '.ambio-checkouts',
  '.ambio-workbench-sidebar:not([hidden]):not([data-closing])',
  '[aria-modal="true"]',
].join(', ')

/**
 * Anything that presents itself as a window or side panel. One of these that
 * appears after the stop settled, and is not what the stop shows, is a window
 * the person opened: the tour steps aside for it. No list of particular
 * panels to keep up to date: a new one is covered the day it is written.
 */
const WINDOW_LIKE = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], aside[aria-label], [role="complementary"]'

/** Small things opened from the spotlight: lit and live beside it. */
const LIT = ['.ambio-context-menu', '.ambio-menubar__dropdown', '.ambio-detail-panel', '.ambio-lane'].join(', ')

/** Window-like elements on screen now: a stop's baseline, taken once it has settled. */
export function visibleWindows(): Set<Element> {
  return new Set([...document.querySelectorAll(WINDOW_LIKE)].filter(element => boxOf(element)))
}

function boxOf(element: Element): Box | null {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return null
  const style = getComputedStyle(element)
  if (style.visibility !== 'visible' || style.opacity === '0') return null
  const rect = element.getBoundingClientRect()
  const canvas = element.matches('.react-flow__node') ? element.closest('[data-tutorial-target="canvas"]') : null
  const frame = canvas?.getBoundingClientRect()
  const left = Math.max(rect.left, frame?.left ?? 0)
  const top = Math.max(rect.top, frame?.top ?? 0)
  const width = Math.min(rect.right, frame?.right ?? window.innerWidth) - left
  const height = Math.min(rect.bottom, frame?.bottom ?? window.innerHeight) - top
  return width > 0 && height > 0 ? { left, top, width, height } : null
}

function targetElements(names: readonly string[] | undefined): HTMLElement[] {
  return (names ?? []).flatMap(name => [...document.querySelectorAll<HTMLElement>(`[data-tutorial-target="${name}"]`)])
}

/** The first of a stop's targets on screen, with the name it was found by. */
function findTarget(targets: readonly string[] | undefined): { name: string; element: HTMLElement; box: Box } | null {
  for (const target of targets ?? []) {
    for (const element of targetElements([target])) {
      const box = boxOf(element)
      if (box) return { name: target, element, box }
    }
  }
  return null
}

/**
 * Whether an element is what shows at its own centre, under the tour's
 * layers. A panel hidden behind another (Properties under Message agent) is
 * not lit: a hole would cut a bright band through whatever covers it.
 */
function onTop(element: HTMLElement) {
  const box = boxOf(element)
  if (!box) return false
  const under = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2)
    .find(item => !item.closest('.ambio-tour, .ambio-tour__veil, .ambio-tour__ring'))
  return !!under && element.contains(under)
}

/** Whether a window is in front, and what else is lit, for this stop right now. */
function findOverlays(stop: TourStop, baseline: Set<Element>): { aside: boolean; lit: HTMLElement[] } {
  // What the stop itself shows is never "in the way" of it.
  const own = targetElements([...(stop.targets ?? []), ...(stop.also ?? [])]).filter(element => boxOf(element))
  const ours = (element: Element) => !!element.closest('.ambio-tour')
    || own.some(target => target === element || element.contains(target))
  for (const element of document.querySelectorAll(WINDOWS)) {
    if (!boxOf(element) || element.closest('[data-closing="true"]')) continue
    // Review Changes moves inside Code when a diff opens. Its presence there
    // still means the learner opened a new workspace from the Map.
    const ownsWindow = element.matches('[data-tutorial-target="code-editor"]')
      ? stop.targets?.includes('code-editor')
      : ours(element)
    if (!ownsWindow) return { aside: true, lit: [] }
  }
  for (const element of document.querySelectorAll(WINDOW_LIKE)) {
    if (baseline.has(element) || element.matches(LIT) || element.closest(LIT)) continue
    if (boxOf(element) && !ours(element)) return { aside: true, lit: [] }
  }
  const lit = stop.practice ? [] : [...document.querySelectorAll<HTMLElement>(LIT)].filter(element => boxOf(element) && !ours(element) && onTop(element))
  return { aside: false, lit: [...targetElements(stop.also).filter(element => boxOf(element)), ...lit] }
}

/**
 * What the spotlight is on. The key is the target's name ('none' for the
 * whole app dimmed): two stops about the same thing share it, so moving
 * between them changes the words on the card and nothing else.
 */
type GuidedPhase = 'map' | 'search' | 'code'

function isGuided(stop: TourStop) {
  return ['floor', 'zoom', 'find', 'meaning'].includes(stop.id)
}

function guidedView(stop: TourStop): { phase: GuidedPhase; targets?: string[]; also?: string[] } {
  if ((stop.id === 'zoom' || stop.id === 'find') && findTarget(['code-editor'])) {
    return { phase: 'code', targets: ['source-content', 'code-editor'], also: ['map'] }
  }
  if (stop.id === 'find' && findTarget(['search-window'])) return { phase: 'search', targets: ['search-window'] }
  if (stop.id === 'zoom') return { phase: 'map', targets: ['pricing-file', 'canvas'], also: ['canvas'] }
  return { phase: 'map', targets: stop.targets, also: stop.also }
}

function guidedBody(stop: TourStop, phase: GuidedPhase) {
  if (phase === 'search' && stop.id === 'find') {
    return ['Type placeOrder in the search box. Open the placeOrder function in orderService.ts when it appears.']
  }
  if (phase === 'code') {
    return [
      stop.id === 'find'
        ? 'Search opened orderService.ts at placeOrder. The highlighted lines show where Harbor prices an order, charges the card, and sends a receipt.'
        : 'You’re viewing pricing.ts. This file calculates the order total. Opening it from the map takes you straight to its source.',
      'Click the highlighted Map button to return to the Floor, or continue to the next step.',
    ]
  }
  return stop.body
}

function cameraAction(target: Element, eventType: string) {
  if (target.closest('.ambio-canvas-view, .ambio-canvas-minimap')) return eventType !== 'contextmenu'
  if (target.matches('.react-flow__pane, .react-flow__viewport, .react-flow__background')) {
    return ['pointerdown', 'click', 'wheel'].includes(eventType)
  }
  return eventType === 'wheel' && !!target.closest('.react-flow__node')
}

function guidedPointerAllowed(stop: TourStop, phase: GuidedPhase, target: Element, eventType: string) {
  if (eventType === 'contextmenu' || eventType === 'dragstart') return false
  if (phase === 'search') return !!target.closest('[data-tutorial-target="search-window"]')
  if (phase === 'code') {
    return !!target.closest('[data-tutorial-target="map"]')
      || (eventType === 'wheel' && !!target.closest('[data-tutorial-target="source-content"]'))
  }
  if (stop.id === 'find') return !!target.closest('[data-tutorial-target="search"]')
  if (!target.closest('[data-tutorial-target="canvas"]')) return false
  if (stop.id === 'meaning' || stop.id === 'zoom') {
    const file = targetElements([stop.id === 'meaning' ? 'practice-file' : 'pricing-file'])[0]
    if (file?.contains(target) && !target.closest('button, input, textarea, [contenteditable="true"], .react-flow__handle')) {
      return ['pointerdown', 'click', ...(stop.id === 'zoom' ? ['dblclick', 'wheel'] : [])].includes(eventType)
    }
  }
  return stop.id !== 'meaning' && cameraAction(target, eventType)
}

function canvasLessonAllows(stop: TourStop, target: Element, eventType: string) {
  if (!target.closest('[data-tutorial-target="canvas"]')) return true
  switch (stop.id) {
    case 'draw':
      return !!target.closest('[data-tutorial-target="stencils"], .react-flow__handle') || cameraAction(target, eventType)
    case 'compare':
      return cameraAction(target, eventType)
    case 'notes':
      return !!target.closest('.canvas-note, [aria-label="Unsorted files"]') || cameraAction(target, eventType)
    default:
      return true
  }
}

interface Spot { key: string; box: Box | null; holes: Box[] }
const NO_SPOT: Spot = { key: 'none', box: null, holes: [] }

function sameBox(a: Box | null, b: Box | null) {
  return a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height)
}

function sameSpot(a: Spot, b: Spot) {
  return a.key === b.key && sameBox(a.box, b.box)
    && a.holes.length === b.holes.length && a.holes.every((hole, at) => sameBox(hole, b.holes[at]))
}

function inside(box: Box | null, x: number, y: number) {
  return !!box && x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height
}

function overlaps(a: Box, b: Box) {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height
}

/** A target this big (the canvas) is shown by keeping the card off it, not beside it. */
function isLarge(target: Box) {
  return target.width * target.height > window.innerWidth * window.innerHeight * 0.4
}

function cardWidth() {
  return Math.min(CARD_WIDTH, window.innerWidth - MARGIN * 2)
}

/**
 * Beside the target where the card fits (below, above, right, left). For a
 * large target (the map), in the first corner that covers nothing else the
 * stop lights: the window's lower-left edge, mostly over the dimmed sheet
 * rail, then its upper-left. With nothing to point at, centred.
 */
function placeCard(target: Box | null, holes: Box[], height: number): { left: number; top: number } {
  const width = cardWidth()
  const clampX = (x: number) => Math.min(Math.max(x, MARGIN), window.innerWidth - width - MARGIN)
  const clampY = (y: number) => Math.min(Math.max(y, MARGIN), window.innerHeight - height - MARGIN)
  if (!target) return { left: clampX((window.innerWidth - width) / 2), top: clampY(window.innerHeight * 0.28) }
  if (isLarge(target)) {
    const corners = [
      { left: MARGIN, top: clampY(target.top + target.height - height - 24) },
      { left: MARGIN, top: clampY(target.top + 24) },
    ]
    return corners.find(corner => !holes.some(hole => overlaps({ ...corner, width, height }, hole))) ?? corners[0]
  }
  const centreX = target.left + target.width / 2 - width / 2
  const centreY = target.top + target.height / 2 - height / 2
  if (target.top + target.height + GAP + height <= window.innerHeight - MARGIN) {
    return { left: clampX(centreX), top: target.top + target.height + GAP }
  }
  if (target.top - GAP - height >= MARGIN) return { left: clampX(centreX), top: target.top - GAP - height }
  const sideY = target.height > window.innerHeight * 0.6 ? target.top + GAP : centreY
  if (target.left + target.width + GAP + width <= window.innerWidth - MARGIN) {
    return { left: target.left + target.width + GAP, top: clampY(sideY) }
  }
  if (target.left - GAP - width >= MARGIN) return { left: target.left - GAP - width, top: clampY(sideY) }
  return { left: clampX(centreX), top: clampY(centreY) }
}

function stopCardPosition(stop: TourStop, target: Box | null, holes: Box[], height: number) {
  if (stop.practice === 'approve') return { left: MARGIN, top: (target?.top ?? 82) + 22 }
  if (stop.practice === 'move-file' || stop.practice === 'agent' || stop.id === 'compare') {
    return { left: MARGIN, top: Math.max(MARGIN, window.innerHeight - height - 24) }
  }
  return placeCard(target, holes, height)
}

function shortcut(id: CommandId) {
  const accelerator = COMMANDS[id]?.accelerator
  return accelerator ? formatAccelerator(accelerator, currentPlatform()) : undefined
}

/** Keys that move around inside the card itself. */
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'
const CARD_KEYS = ['Tab', 'Enter', ' ', 'ArrowLeft', 'ArrowRight', 'Shift']

const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => resolve(undefined)))
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Whether moving from one stop to the next only changes the words. */
function sameView(from: TourStop | undefined, to: TourStop) {
  return !!from && !from.demo && !to.demo && !to.fit && !from.reveal && !to.reveal
    && (from.targets ?? []).join() === (to.targets ?? []).join() && (from.also ?? []).join() === (to.also ?? []).join()
}

/** Frame the map beside the card, or above it when the conversation narrows the map. */
async function frameMap(cardRight: number, compactComparison: boolean) {
  const canvas = document.querySelector('[data-tutorial-target="canvas"]')
  const box = canvas && boxOf(canvas)
  if (!box) return
  const left = Math.max(40, cardRight - box.left + 32)
  const padding = compactComparison
    ? { top: '118px', right: '24px', bottom: '306px', left: '110px' }
    : { top: '60px', right: '60px', bottom: '60px', left: `${left}px` }
  window.dispatchEvent(new CustomEvent('ambio:tour-fit', { detail: { padding } }))
  await nextFrame(); await nextFrame()
}

export function TourCard() {
  const open = useTutorialStore(s => s.open)
  const index = useTutorialStore(s => s.stop)
  const go = useTutorialStore(s => s.go)
  const close = useTutorialStore(s => s.close)
  const welcome = useTutorialStore(s => s.welcome)
  const stop = TOUR_STOPS[index]
  const practiced = useTutorialStore(s => stop.practice && s.practiced[stop.practice])
  const moveFeedback = useTutorialStore(s => stop.practice === 'move-file' ? s.moveFeedback : null)
  const [phase, setPhase] = useState<GuidedPhase>('map')
  const card = useRef<HTMLElement>(null)
  const [spot, setSpot] = useState<Spot>(NO_SPOT)
  // A window the person opened is in front: the tour waits.
  const [aside, setAside] = useState(false)
  const [exitDialog, setExitDialog] = useState<HTMLElement | null>(null)
  const floatingExit = useRef<HTMLButtonElement>(null)
  // Between stops that show different things: everything changes under a
  // plain dim, and nothing of the next stop is drawn until it is ready.
  const [changing, setChanging] = useState(false)
  const changingRef = useRef(false)
  changingRef.current = changing
  const [missing, setMissing] = useState(false)
  const [height, setHeight] = useState(220)
  const [contents, setContents] = useState(false)
  // The spotlight being left, fading out while the next fades in.
  const [leaving, setLeaving] = useState<Spot | null>(null)
  const shown = useRef<Spot | null>(null)
  // What is live right now, for the keyboard: the spotlit element and any
  // menu or panel lit beside it, and where the pointer last was.
  const live = useRef<{ target: HTMLElement | null; lit: HTMLElement[] }>({ target: null, lit: [] })
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const previousStop = useRef<TourStop | undefined>(undefined)
  // Windows already open when the stop settled (see findOverlays).
  const baseline = useRef<Set<Element>>(new Set())
  const asideRef = useRef(aside)
  asideRef.current = aside
  const stopRef = useRef(stop)
  stopRef.current = stop

  // Show what this stop is about when it is hidden, and put it back on the
  // way out, so paging through or closing leaves the app as it was.
  useEffect(() => {
    if (!open || !stop.reveal || findTarget(stop.targets)) return
    const reveal = stop.reveal
    emitCommand(reveal)
    return () => emitCommand(reveal)
  }, [open, stop])

  // Each stop opens what it shows, in turn after the last stop has put its
  // own things away, frames the map if it asks to, and only then appears.
  useLayoutEffect(() => {
    if (!open) { previousStop.current = undefined; return }
    const quiet = sameView(previousStop.current, stop)
    previousStop.current = stop
    setMissing(false)
    if (!quiet) setChanging(true)
    let left = false
    const pending = showDemo(stop.demo, () => !left)
    void (async () => {
      const shownDemo: ShownDemo = await pending
      if (left) return
      // Wait for what the stop shows to be on screen (a sheet, a panel).
      const deadline = performance.now() + SETTLE_WAIT_MS
      while (!left && !findTarget(stop.targets?.slice(0, 1)) && performance.now() < deadline) await sleep(50)
      if (left) return
      setMissing(!!shownDemo.missing)
      if (stop.fit) {
        const target = findTarget(stop.targets)
        const holes = targetElements(stop.also).map(boxOf).filter((box): box is Box => !!box)
        const place = stopCardPosition(stop, target?.box ?? null, holes, card.current?.offsetHeight || height)
        await frameMap(place.left + cardWidth(), stop.id === 'compare' && window.innerWidth <= 1200)
      }
      if (left) return
      // What is already open now belongs to the stop; anything that opens later is the person's.
      baseline.current = visibleWindows()
      setChanging(false)
    })()
    return () => {
      left = true
      // Put this stop's things away before the next stop opens anything.
      void enqueueTourWork(async () => { await (await pending).undo() })
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, stop])

  // Keys reach the card, whatever is live (a field being typed in, the map
  // under the pointer, a lit menu) and the shortcuts this stop names. Every
  // other key is held, so nothing opens underneath. A window in front gets
  // every key: the tour has stepped aside for it.
  useEffect(() => {
    if (!open) return
    const track = (event: PointerEvent) => { pointer.current = { x: event.clientX, y: event.clientY } }
    const guardPointer = (event: Event) => {
      const step = stopRef.current
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('.ambio-tour, .ambio-tour__veil, [data-tour-exit]')) return
      if (isGuided(step)) {
        if (!changingRef.current && target && guidedPointerAllowed(step, guidedView(step).phase, target, event.type)) return
      } else {
        if (!step.practice && (asideRef.current || (target && canvasLessonAllows(step, target, event.type)))) return
        if (['pointerdown', 'click'].includes(event.type) && target?.closest('[data-tour-action]')) return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const guard = (event: KeyboardEvent) => {
      const step = stopRef.current
      const guided = isGuided(step)
      const lesson = guided ? guidedView(step) : null
      if (!guided && asideRef.current) return
      const target = event.target instanceof Node ? event.target : null
      if (target === floatingExit.current && ['Enter', ' '].includes(event.key)) return
      const inCard = !!target && !!card.current?.contains(target)
      const { target: spotlit, lit } = live.current
      const inLit = !!target && lit.some(element => element.contains(target))
      const inLive = !!target && (!!spotlit?.contains(target) || inLit)
      const overLive = target === document.body && !!pointer.current && !!spotlit
        && inside(boxOf(spotlit), pointer.current.x, pointer.current.y)
      if (event.key === 'Escape' && guided && !changingRef.current) {
        if (lesson?.phase === 'search' && target instanceof Element && target.closest('[data-tutorial-target="search-window"]')) return
        if (lesson?.phase === 'code') { event.preventDefault(); event.stopImmediatePropagation(); emitCommand('view.map'); return }
        event.preventDefault(); event.stopImmediatePropagation(); close(); return
      }
      if (event.key === 'Escape') {
        // Escape belongs to a field being typed in or a lit menu; otherwise it closes the tour.
        const typing = target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
        // An open menu takes Escape first, wherever focus is: it closes the menu, not the tour.
        if ((inLive && typing) || inLit || document.querySelector('.ambio-context-menu, .ambio-menubar__dropdown')) return
        event.preventDefault(); event.stopPropagation(); close()
        return
      }
      if (changingRef.current) {
        if (event.key === 'Tab') floatingExit.current?.focus()
        event.preventDefault(); event.stopPropagation(); return
      }
      const plain = !event.ctrlKey && !event.metaKey && !event.altKey
      if (event.key === 'Tab') {
        const { target: spotlit, lit } = live.current
        const guidedControls = lesson?.phase === 'search' ? targetElements(['search-window'])
          : lesson?.phase === 'code' ? targetElements(['map'])
            : step.id === 'find' ? targetElements(['search'])
              : step.id === 'meaning' ? [] : [document.querySelector<HTMLElement>('.ambio-canvas-view')]
        const roots = guided ? [card.current, ...guidedControls] : step.practice ? [card.current] : [card.current, spotlit, ...lit]
        const controls = [...new Set(roots.flatMap(root => root ? [...root.querySelectorAll<HTMLElement>(FOCUSABLE), ...(root.matches(FOCUSABLE) ? [root] : [])] : []))]
        if (step.practice && !guided) controls.push(...document.querySelectorAll<HTMLElement>('[data-tour-action]'))
        const shown = controls.filter(element => !element.closest('[inert], [hidden], [aria-hidden="true"]') && !element.matches(':disabled')
          && !!boxOf(element) && (guided || canvasLessonAllows(step, element, 'click')))
        const at = shown.indexOf(document.activeElement as HTMLElement)
        const next = event.shiftKey ? (at <= 0 ? shown.length - 1 : at - 1) : (at + 1) % shown.length
        event.preventDefault()
        event.stopPropagation()
        shown[next]?.focus()
        return
      }
      if (guided && !inCard) {
        const command = commandForKey(event, currentPlatform())
        const control = target instanceof Element ? target : null
        if (lesson?.phase === 'search' && control?.closest('[data-tutorial-target="search-window"]')) return
        if (lesson?.phase === 'code' && (command === 'view.map' || (plain && ['Enter', ' '].includes(event.key)
          && control?.closest('[data-tutorial-target="map"]')))) return
        if (lesson?.phase === 'map' && step.id !== 'meaning' && (command ? step.shortcuts?.includes(command) : control &&
          (step.id === 'find' ? control.closest('[data-tutorial-target="search"]') : control.closest('.ambio-canvas-view')))) return
        event.preventDefault(); event.stopImmediatePropagation(); return
      }
      if (step.practice && !inCard) {
        if (plain && target instanceof HTMLElement && target.closest('[data-tour-action]') && ['Enter', ' '].includes(event.key)) return
        event.preventDefault()
        event.stopImmediatePropagation()
        return
      }
      if (inCard) {
        if (plain && CARD_KEYS.includes(event.key)) return
      } else {
        const command = commandForKey(event, currentPlatform())
        if (command ? step.shortcuts?.includes(command) : (inLive || overLive)
          && (!(target instanceof Element) || canvasLessonAllows(step, target, 'click'))) return
      }
      event.preventDefault(); event.stopPropagation()
    }
    const pointerEvents = ['pointerdown', 'click', 'dblclick', 'contextmenu', 'wheel', 'dragstart']
    for (const event of pointerEvents) window.addEventListener(event, guardPointer, { capture: true, passive: false })
    window.addEventListener('pointermove', track, true)
    window.addEventListener('keydown', guard, true)
    return () => {
      for (const event of pointerEvents) window.removeEventListener(event, guardPointer, true)
      window.removeEventListener('pointermove', track, true)
      window.removeEventListener('keydown', guard, true)
    }
  }, [open, close])

  // Follow the target every frame: panels slide in, sidebars resize, menus
  // open, windows open and close. A spotlight that lags behind looks broken.
  useLayoutEffect(() => {
    if (!open) { setSpot(NO_SPOT); setAside(false); setExitDialog(null); return }
    let frame = 0
    const measure = () => {
      const guide = isGuided(stop) ? guidedView(stop) : null
      const overlays = guide
        ? { aside: false, lit: targetElements(guide.also).filter(element => boxOf(element)) }
        : findOverlays(stop, baseline.current)
      setPhase(guide?.phase ?? 'map')
      // While the stop changes, its own surfaces can come and go.
      setAside(!stop.practice && !changingRef.current && overlays.aside)
      // Keep Exit inside a modal's focus scope, including native dialogs
      // that make the rest of the window inert.
      const dialog = document.querySelector<HTMLElement>('dialog:modal')
        ?? (overlays.aside ? [...document.querySelectorAll<HTMLElement>('[aria-modal="true"]')].filter(boxOf).at(-1) : null)
      setExitDialog(dialog ?? null)
      const found = findTarget(guide?.targets ?? stop.targets)
      live.current = { target: found?.element ?? null, lit: overlays.lit }
      const holes = overlays.lit.filter(element => element !== found?.element).map(boxOf).filter((box): box is Box => !!box)
      const next: Spot = found ? { key: found.name, box: found.box, holes } : { ...NO_SPOT, holes }
      setSpot(current => sameSpot(current, next) ? current : next)
    }
    const loop = () => { measure(); frame = requestAnimationFrame(loop) }
    measure()
    frame = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(frame)
  }, [open, stop])

  // The old spotlight fades out where it was whenever what is shown changes:
  // a new stop, a window stepping the tour aside, the tour closing.
  const showing = open && !aside && !changing && !exitDialog
  const viewKey = isGuided(stop) ? `lesson:${index}` : `${previousSameViewGroup(index)}:${spot.key}`
  const shownKey = showing ? viewKey : null
  // A fade owns its own timer: a later change replaces it, but nothing else
  // may cancel it, or the fading layer would stay on screen for good.
  const leavingTimer = useRef(0)
  useLayoutEffect(() => {
    const before = shown.current
    if (!before || (showing && sameViewKey(before, spot))) return
    setLeaving(before)
    window.clearTimeout(leavingTimer.current)
    leavingTimer.current = window.setTimeout(() => setLeaving(null), FADE_MS)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownKey])
  useEffect(() => { shown.current = showing ? spot : null })
  // When a stop has finished changing, the plain dim fades out under the new
  // spotlight rather than vanishing: no bright frame in between.
  const [leavingPlain, setLeavingPlain] = useState(false)
  const wasChanging = useRef(false)
  const plainTimer = useRef(0)
  useLayoutEffect(() => {
    const ended = wasChanging.current && !changing
    wasChanging.current = changing
    if (changing) { window.clearTimeout(plainTimer.current); setLeavingPlain(false); return }
    if (!ended || !open) return
    setLeavingPlain(true)
    window.clearTimeout(plainTimer.current)
    plainTimer.current = window.setTimeout(() => setLeavingPlain(false), FADE_MS)
  }, [changing, open])
  useEffect(() => () => { window.clearTimeout(leavingTimer.current); window.clearTimeout(plainTimer.current) }, [])

  useLayoutEffect(() => {
    if (open && card.current) setHeight(card.current.offsetHeight)
  })

  // The card takes focus when it appears, so Next is one key away.
  useEffect(() => { if (showing) card.current?.focus() }, [showing, index])
  // The window controls dim with the rest, unless a window is in front.
  const dimmed = (open && !aside) || welcome
  useEffect(() => {
    if (!dimmed) return
    void window.ambio?.setTitleBarDimmed?.(true)
    return () => { void window.ambio?.setTitleBarDimmed?.(false) }
  }, [dimmed])
  useEffect(() => setContents(false), [index])

  const leavingVeil = leaving && <Veil key={`leaving:${leaving.key}`} spot={leaving} leaving />
  if (!open) return leavingVeil || null
  if (aside || changing || exitDialog) return <>
    {leavingVeil}
    {changing && !exitDialog && <Veil key="changing" spot={NO_SPOT} plain onBlocked={() => floatingExit.current?.focus()} />}
    {createPortal(<button type="button" ref={floatingExit} className="ambio-tour__close ambio-tour__close--floating"
      data-tour-exit data-dialog={!!exitDialog || undefined} onClick={close}>Exit tour</button>, exitDialog ?? document.body)}
  </>

  const last = index === TOUR_STOPS.length - 1
  const lockedNext = !!stop.practice && !practiced && !missing
  const position = phase === 'code' ? { left: MARGIN, top: Math.max(MARGIN, Math.min(88, window.innerHeight - height - MARGIN)) }
    : phase === 'search' ? { left: MARGIN, top: spot.box?.top ?? 90 }
      : stop.id === 'zoom' ? { left: MARGIN, top: Math.max(MARGIN, window.innerHeight - height - 24) }
        : stopCardPosition(stop, spot.box, spot.holes, height)

  return (
    <>
      {leavingVeil}
      {leavingPlain && <Veil key="changed" spot={NO_SPOT} plain leaving />}
      <Veil key={`spot:${viewKey}`} spot={spot} onBlocked={() => card.current?.focus()} />
      <section
        // Redrawn, and so faded in, only when it moves to something else.
        key={`card:${index}`}
        ref={card}
        className="ambio-tour"
        data-tour-step={stop.id} data-tour-phase={phase}
        role="dialog"
        aria-modal="false"
        aria-label="Getting started"
        tabIndex={-1}
        style={{ left: position.left, top: position.top, width: cardWidth() }}
        onKeyDown={event => {
          if (event.key === 'ArrowRight' && !last && !lockedNext) go(index + 1)
          else if (event.key === 'ArrowLeft' && index > 0) go(index - 1)
        }}
      >
        <header className="ambio-tour__header">
          <h2 className="ambio-tour__title">{stop.title}</h2>
          <button type="button" className="ambio-tour__close" data-tour-exit onClick={close}>Exit tour</button>
        </header>

        {contents ? (
          <ol className="ambio-tour__contents" aria-label="Tour contents">
            {TOUR_STOPS.map((item, at) => (
              <li key={item.id}>
                <button type="button" aria-current={at === index ? 'step' : undefined} disabled={at > index && lockedNext} onClick={() => { setContents(false); go(at) }}>
                  {item.title}
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <div className="ambio-tour__body">
            {guidedBody(stop, phase).map(paragraph => <p key={paragraph}>{fillShortcuts(paragraph, shortcut)}</p>)}
            {moveFeedback && !practiced && <p className="ambio-tour__missing" role="status">{moveFeedback}</p>}
            {stop.practice && practiced && !missing && <p className="ambio-tour__success" role="status">{stop.practice === 'move-file' ? 'receipts.ts is now in Notifications.' : stop.practice === 'agent' ? 'The demo agent finished tracing the checkout.' : 'Refunds is approved and ready to send.'}</p>}
            {missing && (
              <p className="ambio-tour__missing">
                This part of Harbor has changed since the tour began, so there may be less to see here.
                Help, Start Tutorial Over puts Harbor back.
              </p>
            )}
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
              : <button type="button" className="ambio-tour__button ambio-tour__button--primary" disabled={lockedNext} onClick={() => go(index + 1)}>Next</button>}
          </div>
        </footer>
      </section>
    </>
  )
}

/** Stops that only change the words share a card (and a spotlight) with the stop before. */
function previousSameViewGroup(index: number) {
  let at = index
  while (at > 0 && sameView(TOUR_STOPS[at - 1], TOUR_STOPS[at])) at--
  return at
}

function sameViewKey(a: Spot, b: Spot) {
  return a.key === b.key
}

type Hole = { left: number; right: number; top: number; bottom: number }

/** Split the union into rectangles so the even-odd path cannot re-dim overlapping targets. */
function disjointHoles(holes: Hole[]): Hole[] {
  const sides = [...new Set(holes.flatMap(hole => [hole.left, hole.right]))].sort((a, b) => a - b)
  const result: Hole[] = []
  for (let i = 0; i + 1 < sides.length; i++) {
    const left = sides[i]
    const right = sides[i + 1]
    const band = holes.filter(hole => hole.left <= left && hole.right >= right).sort((a, b) => a.top - b.top)
    let last: Hole | undefined
    for (const hole of band) {
      if (last && hole.top <= last.bottom) last.bottom = Math.max(last.bottom, hole.bottom)
      else {
        last = { left, right, top: hole.top, bottom: hole.bottom }
        result.push(last)
      }
    }
  }
  return result
}

/**
 * The dimmed layer over everything but the spotlit part and whatever is lit
 * beside it. Its holes are live; the rest takes every click, scroll and
 * right-click. Plain: no holes, while a stop changes. Fades, never slides.
 */
function Veil({ spot, leaving = false, plain = false, onBlocked }: { spot: Spot; leaving?: boolean; plain?: boolean; onBlocked?: () => void }) {
  const holes = plain ? [] : [...(spot.box ? [spot.box] : []), ...spot.holes].map(box => ({
    left: box.left - PAD, top: box.top - PAD, right: box.left + box.width + PAD, bottom: box.top + box.height + PAD,
  }))
  // One even-odd polygon: the window, then each hole, joined back to the
  // corner along zero-width seams.
  const points = ['0 0', '100% 0', '100% 100%', '0 100%', '0 0']
  for (const hole of disjointHoles(holes)) {
    points.push(`${hole.left}px ${hole.top}px`, `${hole.right}px ${hole.top}px`, `${hole.right}px ${hole.bottom}px`,
      `${hole.left}px ${hole.bottom}px`, `${hole.left}px ${hole.top}px`, '0 0')
  }
  const rings = !plain && spot.box && spot.key !== 'canvas' && !isLarge(spot.box) ? [spot.box] : []
  if (spot.key === 'practice-file' || spot.key === 'source-content') rings.push(...spot.holes)
  return (
    <>
      <div
        className="ambio-tour__veil"
        aria-hidden="true"
        data-leaving={leaving || undefined}
        data-plain={plain || undefined}
        style={{ clipPath: `polygon(evenodd, ${points.join(', ')})` }}
        onPointerDown={event => { event.preventDefault(); onBlocked?.() }}
        onWheel={event => event.stopPropagation()}
        onContextMenu={event => event.preventDefault()}
      />
      {rings.map((ring, index) => (
        <div
          key={index}
          className="ambio-tour__ring"
          aria-hidden="true"
          data-leaving={leaving || undefined}
          style={{ left: ring.left - PAD, top: ring.top - PAD, width: ring.width + PAD * 2, height: ring.height + PAD * 2 }}
        />
      ))}
    </>
  )
}
