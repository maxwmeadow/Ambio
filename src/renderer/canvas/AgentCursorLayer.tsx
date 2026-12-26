import React from 'react'
import { useReactFlow, useStoreApi, type Node } from '@xyflow/react'
import type { LivingRect } from './livingEdgeGeometry.ts'
import type { LivingVisibilityOptions } from './livingVisibility.ts'
import { cursorActivity, cursorName, type AgentCursorVerb, type AgentCursors } from './agentCursors.ts'
import { planCursors, scanPace, skeletonLines, type CursorPlan } from './agentCursorPlan.ts'
import { bubblePlacement, cursorAnchor, cursorSpring, edgePoint, type CursorMotion } from './agentCursorMotion.ts'
import { openAgentFileStep } from '../store/conversationPreferences'
import { holdCursor, markCursorArrived, markCursorMoving, markLayerFrame, releaseCursor } from './cursorArrivals'
import { OFF_MAP } from './agentCursors.ts'
import { onQuestionSpace, questionSpace } from './questionSpace'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { askActions, askWords, openAsk, useAgentAskStore, type AgentAsk } from '../store/agentAskStore'
import { ConnectorLogo } from '../components/ConnectorLogo'
import '../styles/agentCursors.css'

/** Where a conversation is on the left: its row, or the Sessions button while its row is not showing. */
function sessionHome(cursorId: string): Element | null {
  if (!cursorId.startsWith('thread:')) return null
  const id = cursorId.slice('thread:'.length)
  const { sessions } = useAgentSessionStore.getState()
  // A team's delegation has a row of its own only while its lead's are unfolded.
  const lead = sessions.find(session => session.team?.some(task => task.rowId === id))
  if (!lead && !sessions.some(session => session.id === id)) return null
  const row = (of: string) => document.querySelector(`.ambio-map-workspace [data-session="${CSS.escape(of)}"] :is(.ambio-session-row__logo, .ambio-delegation__dot)`)
  return row(id) ?? (lead && row(lead.id))
    ?? document.querySelector('.ambio-map-workspace .ambio-drawer-buttons [data-drawer="sessions"]')
}

/**
 * Agent cursors, drawn over the map like collaborators' pointers.
 *
 * The layer sits in screen space above the flow, so a cursor and its name stay
 * one size at every zoom and never re-render the map. Positions live in flow
 * coordinates and are projected through the camera every frame, so a cursor
 * stays on its node while you pan or zoom. One animation frame loop runs only
 * while something is moving, fading or the camera changes.
 *
 * What it draws, per cursor:
 *  - the cursor itself, gliding on a critically damped spring that keeps its
 *    speed when a new step arrives mid-flight;
 *  - a dotted trail of where it has actually been, fading out behind it;
 *  - a home: the conversation's row in the Sessions list, or the
 *    Sessions button while it is not showing. A cursor sets
 *    out from it to the work, or to a clear spot on the map while it has
 *    nowhere to be yet, and flies back into it when its turn ends; one
 *    without a square fades where it is;
 *  - threads to each file when it reads several at once;
 *  - its thought bubble: the conversation, what it is doing, what it thinks,
 *    floating clear of everything else on a leader of any length;
 *  - for a file hidden inside collapsed systems, a card folding down out of
 *    that bubble: where the file is, its name, and its code being read or
 *    changed. One card per cursor, so it is always clear whose it is;
 *  - an arrow pinned to the screen edge when it works off screen.
 *
 * Nothing is drawn on the systems it passes through: the cursor and its
 * bubble say where it is and what it does (Max, 2026-11-30). A change to a
 * dependency between files is the living-flow trace between them, not a card.
 */

interface Tendril { cursorId: string; rects: LivingRect[]; color: string; born: number }
interface Trace { color: string; points: Array<{ x: number; y: number; t: number }> }
/** The card folded down out of a cursor's bubble, for a hidden file it works on. */
interface Fold {
  open: boolean
  crumbs: string[]
  names: string[]
  verb: AgentCursorVerb
  /** Which hidden step it shows: bumps replay the name and its code. */
  pulse: number
}

const TENDRIL_MS = 1400
const TRACE_MS = 900
/** Screen pixels between the dots of a trail. */
const TRACE_STEP = 7
/** A card's beat, one thing after another: it folds open, stays open long enough to read, folds shut. */
const FOLD_MOTION_MS = 320
const FOLD_HOLD_MS = 950
/** About the room an open card adds to its bubble. */
const FOLD_WIDTH = 235, FOLD_HEIGHT = 96
/** Never shorter than this, however far behind the agent is. */
const FOLD_HOLD_MIN_MS = 380

// Read once and kept current: asking every frame costs a style lookup each time.
const reducedMotionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
let reducedMotionNow = reducedMotionQuery?.matches ?? false
reducedMotionQuery?.addEventListener?.('change', event => { reducedMotionNow = event.matches })
const reducedMotion = () => reducedMotionNow
/** How often the frame loop re-measures the page around the map (the strip, minimap, controls). */
const MEASURE_MS = 200

interface Measured { at: number; layer: DOMRect | null; chrome: LivingRect[]; homes: Map<string, { x: number; y: number } | null> }

export interface AgentCursorLayerProps {
  cursors: AgentCursors
  nodes: readonly Node[]
  visibilityOptions: LivingVisibilityOptions
  /** The conversation whose session square is under the pointer: its cursor stands out. */
  emphasis?: string | null
}

export function AgentCursorLayer(props: AgentCursorLayerProps) {
  // Nothing drawn, nothing asked here: what waits is asked in a notice instead.
  const drawn = Object.keys(props.cursors).length > 0
  React.useEffect(() => { if (!drawn) useAgentAskStore.getState().showOnCursor([]) }, [drawn])
  React.useEffect(() => () => useAgentAskStore.getState().showOnCursor([]), [])
  if (!Object.keys(props.cursors).length) return null
  return <ActiveAgentCursorLayer {...props} />
}

/** A conversation's title in a tag: short enough to sit beside the cursor. */
const shortTitle = (title: string) => title.length > 30 ? `${title.slice(0, 29).trimEnd()}…` : title
const sentence = (text: string) => text ? text[0].toUpperCase() + text.slice(1) : text

function ActiveAgentCursorLayer({ cursors, nodes, visibilityOptions, emphasis }: AgentCursorLayerProps) {
  const store = useStoreApi()
  const sessions = useAgentSessionStore(s => s.sessions)
  const titles = React.useMemo(() => new Map(sessions.map(session => [`thread:${session.id}`, session.title])), [sessions])
  // What each agent here waits on the person for, asked in its bubble.
  const allAsks = useAgentAskStore(s => s.asks)
  const asks = React.useMemo(() => {
    const byCursor = new Map<string, AgentAsk[]>()
    for (const ask of allAsks) {
      const id = `thread:${ask.rowId}`
      if (ask.rowId && cursors[id]) byCursor.set(id, [...byCursor.get(id) ?? [], ask])
    }
    return byCursor
  }, [allAsks, cursors])
  React.useEffect(() => { useAgentAskStore.getState().showOnCursor([...asks.values()].flat().map(ask => ask.id)) }, [asks])
  const layerRef = React.useRef<HTMLDivElement>(null)
  const { setCenter } = useReactFlow()
  const plans = React.useMemo(() => planCursors(cursors, nodes, visibilityOptions), [cursors, nodes, visibilityOptions])
  const [folds, setFolds] = React.useState<Record<string, Fold>>({})
  const foldTimers = React.useRef(new Map<string, number[]>())
  const foldMovingUntil = React.useRef(0)
  // Where each cursor's screen-fixed target (home square, open spot) was last frame, in map terms.
  const anchors = React.useRef(new Map<string, { kind: 'home' | 'open'; x: number; y: number }>())
  // The step (its time) each cursor last opened a card for: once per step.
  const foldShown = React.useRef(new Map<string, number>())

  const plansRef = React.useRef(plans)
  plansRef.current = plans
  const motion = React.useRef(new Map<string, CursorMotion>())
  const seen = React.useRef(new Map<string, { moveKey: number; at: number }>())
  const cursorEls = React.useRef(new Map<string, HTMLDivElement>())
  const fxRef = React.useRef<SVGSVGElement>(null)
  const tendrils = React.useRef<Tendril[]>([])
  const traces = React.useRef(new Map<string, Trace>())
  // Where each thought bubble sits from its cursor, and on which side.
  const bubbles = React.useRef(new Map<string, { x: number; y: number; side: number }>())
  // The last thing each cursor made: it swells and pops it out once.
  const made = React.useRef(new Map<string, string>())
  // Cursors that have been somewhere on the map: between steps they stay.
  const worked = React.useRef(new Set<string>())
  const frame = React.useRef(0)
  const lastFrame = React.useRef(0)
  // The frame loop only writes. What it needs from the page is read here, at
  // most every MEASURE_MS, and each bubble's size comes from a ResizeObserver:
  // reading layout between writes would force a full layout per cursor per
  // frame.
  const measured = React.useRef<Measured>({ at: -Infinity, layer: null, chrome: [], homes: new Map() })
  const tagSizes = React.useRef(new Map<Element, { width: number; height: number }>())
  const sizeObserver = React.useRef<ResizeObserver | null>(null)
  const draw = React.useCallback((now: number) => {
    frame.current = 0
    markLayerFrame()
    const dt = lastFrame.current ? Math.min(0.034, (now - lastFrame.current) / 1000) : 1 / 60
    lastFrame.current = now
    const { transform: [tx, ty, zoom], width, height } = store.getState()
    const screen = (p: { x: number; y: number }) => ({ x: p.x * zoom + tx, y: p.y * zoom + ty })
    const reduce = reducedMotion()
    let busy = false

    // The page around the map, re-read now and then: the layer, the chrome
    // bubbles keep clear of, and each conversation's place on the left (in
    // the layer's own pixels).
    if (now - measured.current.at > MEASURE_MS) {
      const layerBox = layerRef.current?.getBoundingClientRect() ?? null
      const chrome: LivingRect[] = []
      const homes = new Map<string, { x: number; y: number } | null>()
      if (layerBox) {
        for (const element of document.querySelectorAll('.ambio-drawer-buttons, .react-flow__minimap, .react-flow__controls, .ambio-canvas-view')) {
          const box = element.getBoundingClientRect()
          if (box.width && box.height) chrome.push({ x: box.left - layerBox.left, y: box.top - layerBox.top, width: box.width, height: box.height })
        }
        for (const { cursor } of plansRef.current) {
          const box = sessionHome(cursor.id)?.getBoundingClientRect()
          if (box) homes.set(cursor.id, { x: box.left + box.width / 2 - layerBox.left, y: box.top + box.height / 2 - layerBox.top })
        }
      }
      measured.current = { at: now, layer: layerBox, chrome, homes }
    }
    const { layer } = measured.current
    // Where each conversation's place is, in flow coordinates.
    const homeOf = (id: string) => {
      const home = layer && measured.current.homes.get(id)
      return home ? { x: (home.x - tx) / zoom, y: (home.y - ty) / zoom } : null
    }

    // A cursor with nowhere on the map yet thinks in the open, in the upper
    // middle of the map, never parked under the minimap.
    let waiting = 0
    const openSpot = () => ({ x: (width * 0.42 - tx) / zoom, y: (height * 0.22 + 64 * waiting++ - ty) / zoom })

    // Cursors.
    const placed: Array<{ id: string; at: { x: number; y: number }; tag: HTMLElement; color: string; homing: boolean }> = []
    for (const plan of plansRef.current) {
      const el = cursorEls.current.get(plan.cursor.id)
      if (!el) continue
      const home = homeOf(plan.cursor.id)
      const done = plan.cursor.verb === 'done'
      const spot = cursorAnchor(plan.spots, plan.hidden.length > 0, zoom)
      if (spot) worked.current.add(plan.cursor.id)
      // Done goes home. Somewhere to be: there. Work nowhere on the map, or
      // never anywhere yet: the open spot. Between steps it stays put.
      const offMap = plan.cursor.targets.includes(OFF_MAP)
      const target = done && home ? home
        : spot ?? (offMap || !worked.current.has(plan.cursor.id) ? openSpot() : null)
      let m = motion.current.get(plan.cursor.id)
      if (!m) {
        // It sets out from its conversation when that has a place.
        const start = home ?? target
        if (start) {
          m = { x: start.x, y: start.y, vx: 0, vy: 0 }
          motion.current.set(plan.cursor.id, m)
        }
      }
      if (!m) { el.dataset.placed = 'false'; continue }
      el.dataset.placed = 'true'
      // Its home and the open spot are fixed on the screen, not the
      // map: panning or zooming moves them in map terms. A cursor bound for
      // one is carried along by exactly that, trail and all, so the camera
      // never sets it moving; only a new place to be does.
      const anchor = target && target !== spot ? (done && home ? 'home' : 'open') : null
      const was = anchors.current.get(plan.cursor.id)
      if (target && anchor && was?.kind === anchor) {
        const dx = target.x - was.x, dy = target.y - was.y
        if (dx || dy) {
          m.x += dx
          m.y += dy
          for (const point of traces.current.get(plan.cursor.id)?.points ?? []) { point.x += dx; point.y += dy }
        }
      }
      if (target && anchor) anchors.current.set(plan.cursor.id, { kind: anchor, x: target.x, y: target.y })
      else anchors.current.delete(plan.cursor.id)
      if (target) {
        let settled = true
        if (reduce) Object.assign(m, { x: target.x, y: target.y, vx: 0, vy: 0 })
        else if (!cursorSpring(m, target, dt * (plan.cursor.pace ?? 1), zoom)) { busy = true; settled = false }
        // Landed on its work: a hidden file's card folds open now, and only
        // now, and the changes it brings can appear (cursorArrivals).
        if (settled && target === spot && !done) {
          if (plan.hidden.length && plan.cursor.verb !== 'thinking' && foldShown.current.get(plan.cursor.id) !== plan.cursor.at) {
            foldShown.current.set(plan.cursor.id, plan.cursor.at)
            presentRef.current(plan)
          }
          markCursorArrived(plan.cursor.id, plan.cursor.targets)
        } else markCursorMoving(plan.cursor.id)
      }
      el.dataset.homing = done && home ? 'true' : 'false'
      // Its target is on the map but not drawn yet (a system just made, still
      // being laid out): it is still on its way, and the frames keep coming.
      if (!spot && !done && !offMap && plan.cursor.targets.length) { busy = true; markCursorMoving(plan.cursor.id) }
      el.dataset.home = done && home && Math.hypot(home.x - m.x, home.y - m.y) * zoom < 8 ? 'true' : 'false'
      // The trail: where it has really been, dot by dot.
      if (!reduce) {
        const trace = traces.current.get(plan.cursor.id) ?? { color: plan.cursor.color, points: [] }
        const last = trace.points.at(-1)
        if (!last || Math.hypot(last.x - m.x, last.y - m.y) * zoom >= TRACE_STEP) {
          trace.points.push({ x: m.x, y: m.y, t: now })
          traces.current.set(plan.cursor.id, trace)
        }
      }
      // The cursor is always drawn where it really is, on its trail and its
      // work; only its thought bubble moves out of the way of others.
      const at = screen(m)
      // Bound for its square it is on screen by definition; the edge arrow is
      // for work off screen.
      const edge = done && home ? null : edgePoint(at, width, height)
      el.dataset.edge = edge ? 'true' : 'false'
      const shown = edge?.point ?? at
      el.style.transform = `translate3d(${shown.x.toFixed(1)}px, ${shown.y.toFixed(1)}px, 0)`
      if (edge) el.style.setProperty('--edge-angle', `${edge.angle}rad`)
      const tag = el.querySelector<HTMLElement>('.ambio-agent-cursor__tag')
      if (tag) placed.push({ id: plan.cursor.id, at: shown, tag, color: plan.cursor.color, homing: done && !!home })
    }

    // Thought bubbles: each floats off its cursor on whichever side is clear
    // of the other bubbles, the cursors, the view's edges and the chrome over
    // the map, on a leader of whatever length that takes. A bubble keeps its
    // side while it stays clear, and glides when it has to move.
    const leaders: string[] = []
    if (placed.length) {
      const blocked: LivingRect[] = [...measured.current.chrome, ...questionSpace()]
      // Other cursors: a bubble never sits on one.
      const dots = placed.map(item => ({ id: item.id, rect: { x: item.at.x - 9, y: item.at.y - 9, width: 18, height: 18 } }))
      const ease = reduce ? 1 : 1 - Math.exp(-dt * 14)
      for (const item of placed) {
        const size = tagSizes.current.get(item.tag) ?? { width: 160, height: 26 }
        const previous = bubbles.current.get(item.id)
        const others = [...blocked, ...dots.filter(dot => dot.id !== item.id).map(dot => dot.rect)]
        const goal = bubblePlacement(item.at, size, { width, height }, others, previous?.side)
        const bubble = previous && !item.homing ? previous : { x: goal.x, y: goal.y, side: goal.side }
        bubble.x += (goal.x - bubble.x) * ease
        bubble.y += (goal.y - bubble.y) * ease
        bubble.side = goal.side
        if (Math.abs(goal.x - bubble.x) > 0.5 || Math.abs(goal.y - bubble.y) > 0.5) busy = true
        else { bubble.x = goal.x; bubble.y = goal.y }
        bubbles.current.set(item.id, bubble)
        item.tag.style.transform = `translate3d(${bubble.x.toFixed(1)}px, ${bubble.y.toFixed(1)}px, 0)`
        blocked.push({ x: item.at.x + bubble.x, y: item.at.y + bubble.y, width: size.width, height: size.height })
        if (item.homing) continue
        // The leader runs from the cursor to the nearest point of its bubble.
        const left = item.at.x + bubble.x, top = item.at.y + bubble.y
        const to = { x: Math.max(left, Math.min(left + size.width, item.at.x)), y: Math.max(top, Math.min(top + size.height, item.at.y)) }
        const length = Math.hypot(to.x - item.at.x, to.y - item.at.y)
        if (length < 9) continue
        const from = { x: item.at.x + (to.x - item.at.x) / length * 8, y: item.at.y + (to.y - item.at.y) / length * 8 }
        leaders.push(`<path d="M${from.x.toFixed(1)},${from.y.toFixed(1)} L${to.x.toFixed(1)},${to.y.toFixed(1)}" stroke="${item.color}" class="ambio-agent-cursors__leader"/>`)
      }
    }

    // Folds opening or closing change their bubbles' size as they go.
    if (performance.now() < foldMovingUntil.current) busy = true

    // Threads and trails: short-lived, drawn straight into one SVG.
    const parts: string[] = []
    tendrils.current = tendrils.current.filter(tendril => now - tendril.born < TENDRIL_MS)
    for (const tendril of tendrils.current) {
      const p = (now - tendril.born) / TENDRIL_MS
      const m = motion.current.get(tendril.cursorId)
      if (p < 0 || !m) { busy = true; continue }
      const from = screen(m)
      const opacity = p < 0.15 ? p / 0.15 : 1 - (p - 0.15) / 0.85
      for (const rect of tendril.rects) {
        const to = screen({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 })
        parts.push(`<path d="M${from.x},${from.y} L${to.x},${to.y}" stroke="${tendril.color}" stroke-opacity="${opacity * 0.85}" class="ambio-agent-cursors__thread"/>`)
      }
    }
    // Trails fade from the oldest dot; the dot under the cursor is skipped.
    for (const [id, trace] of traces.current) {
      trace.points = trace.points.filter(point => now - point.t < TRACE_MS)
      if (trace.points.length < 2) { if (!trace.points.length) traces.current.delete(id); continue }
      busy = true
      for (const point of trace.points.slice(0, -1)) {
        const at = screen(point)
        const fade = 1 - (now - point.t) / TRACE_MS
        parts.push(`<circle cx="${at.x.toFixed(1)}" cy="${at.y.toFixed(1)}" r="1.6" style="fill:${trace.color}" fill-opacity="${(fade * 0.7).toFixed(2)}" class="ambio-agent-cursors__trace"/>`)
      }
    }
    if (tendrils.current.length) busy = true
    if (fxRef.current) fxRef.current.innerHTML = parts.join('') + leaders.join('')

    if (busy) frame.current = requestAnimationFrame(draw)
    else lastFrame.current = 0
  }, [store])

  const kick = React.useCallback(() => { if (!frame.current) frame.current = requestAnimationFrame(draw) }, [draw])

  // Each bubble's size, as it changes (its words, its card folding), without
  // the frame loop ever measuring it.
  React.useLayoutEffect(() => {
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const box = entry.borderBoxSize?.[0]
        const element = entry.target as HTMLElement
        tagSizes.current.set(element, box ? { width: box.inlineSize, height: box.blockSize } : { width: element.offsetWidth, height: element.offsetHeight })
      }
      kick()
    })
    sizeObserver.current = observer
    for (const el of cursorEls.current.values()) {
      const tag = el.querySelector('.ambio-agent-cursor__tag')
      if (tag) observer.observe(tag)
    }
    return () => { observer.disconnect(); sizeObserver.current = null; tagSizes.current.clear() }
  }, [kick])

  // Panning and zooming redraw the layer, without React.
  React.useEffect(() => store.subscribe(kick), [store, kick])
  React.useEffect(() => onQuestionSpace(kick), [kick])
  // Mounting again (React's development StrictMode does it straight away)
  // must be able to draw: a cancelled frame id left behind would read as a
  // frame still pending, and nothing would ever be positioned.
  React.useEffect(() => {
    kick()
    return () => {
      cancelAnimationFrame(frame.current)
      frame.current = 0
      lastFrame.current = 0
      for (const [id, timers] of foldTimers.current) { timers.forEach(clearTimeout); releaseCursor(id) }
      foldTimers.current.clear()
    }
  }, [kick])

  // A card's beat, from the moment its cursor lands: it folds open, stays
  // long enough to read, folds shut, and only then may the cursor move on
  // (the timeline waits on holdCursor). An agent far behind holds it less.
  const present = React.useCallback((plan: CursorPlan) => {
    const { cursor } = plan
    const id = cursor.id
    const hold = Math.max(FOLD_HOLD_MIN_MS, FOLD_HOLD_MS / (cursor.pace ?? 1))
    const total = FOLD_MOTION_MS + hold + FOLD_MOTION_MS
    foldTimers.current.get(id)?.forEach(clearTimeout)
    holdCursor(id, total + 1500)
    // Beside a question pinned here there may be no room for the card: the bubble alone says what it does.
    const m = motion.current.get(id), tag = cursorEls.current.get(id)?.querySelector('.ambio-agent-cursor__tag')
    const { transform: [tx, ty, zoom], width, height } = store.getState()
    if (m && questionSpace().length && !bubblePlacement({ x: m.x * zoom + tx, y: m.y * zoom + ty },
      { width: Math.max(FOLD_WIDTH, tag ? tagSizes.current.get(tag)?.width ?? 0 : 0), height: (tag ? tagSizes.current.get(tag)?.height ?? 26 : 26) + FOLD_HEIGHT },
      { width, height }, [...measured.current.chrome, ...questionSpace()]).clear) {
      releaseCursor(id)
      return
    }
    const names = [...new Set(plan.hidden.map(hidden => hidden.name).reverse())]
    foldMovingUntil.current = performance.now() + FOLD_MOTION_MS
    setFolds(all => ({ ...all, [id]: { open: true, crumbs: plan.hidden[0].crumbs, verb: cursor.verb, names, pulse: (all[id]?.pulse ?? 0) + 1 } }))
    const shut = window.setTimeout(() => {
      foldMovingUntil.current = performance.now() + FOLD_MOTION_MS
      setFolds(all => all[id] ? { ...all, [id]: { ...all[id], open: false } } : all)
      kick()
    }, FOLD_MOTION_MS + hold)
    const done = window.setTimeout(() => {
      foldTimers.current.delete(id)
      releaseCursor(id)
    }, total)
    foldTimers.current.set(id, [shut, done])
  }, [kick, store])
  const presentRef = React.useRef(present)
  presentRef.current = present

  // What changed since the last plan: moves, bursts, hidden work.
  React.useEffect(() => {
    const now = performance.now()
    const reduce = reducedMotion()
    for (const plan of plans) {
      const { cursor } = plan
      const before = seen.current.get(cursor.id)
      seen.current.set(cursor.id, { moveKey: cursor.moveKey, at: cursor.at })
      const moved = !!before && before.moveKey !== cursor.moveKey
      if (moved && !reduce && plan.spots.length > 1) tendrils.current.push({ cursorId: cursor.id, rects: plan.spots, color: cursor.color, born: now + 300 })
    }
    for (const id of [...seen.current.keys()]) if (!cursors[id]) { seen.current.delete(id); motion.current.delete(id); traces.current.delete(id); worked.current.delete(id); bubbles.current.delete(id); made.current.delete(id); foldShown.current.delete(id); anchors.current.delete(id); foldTimers.current.get(id)?.forEach(clearTimeout); foldTimers.current.delete(id); releaseCursor(id) }
    setFolds(all => Object.keys(all).every(id => cursors[id]) ? all : Object.fromEntries(Object.entries(all).filter(([id]) => cursors[id])))
    kick()
  }, [plans, cursors, store, kick])

  // A file or system appearing where a cursor works is that cursor making
  // it: the cursor swells and pops it out.
  React.useEffect(() => {
    const entering = new Map<string, string>()
    for (const node of nodes) {
      const fx = (node.data as { fx?: { kind?: string; key?: unknown } } | undefined)?.fx
      if (fx?.kind === 'enter') entering.set(node.id, `${node.id}:${String(fx.key ?? '')}`)
    }
    if (!entering.size) return
    for (const plan of plans) {
      const key = plan.cursor.targets.map(target => entering.get(target)).filter(Boolean).join('|')
      if (!key || made.current.get(plan.cursor.id) === key) continue
      made.current.set(plan.cursor.id, key)
      const dot = cursorEls.current.get(plan.cursor.id)?.querySelector<HTMLElement>('.ambio-agent-cursor__dot')
      if (!dot || reducedMotion() || typeof dot.animate !== 'function') continue
      dot.animate([
        { scale: '1', offset: 0 },
        { scale: '1.75', offset: 0.45, easing: 'cubic-bezier(0.5, 0, 0.75, 0)' },
        { scale: '0.8', offset: 0.7 },
        { scale: '1', offset: 1 },
      ], { duration: 560, easing: 'ease-out' })
    }
  }, [nodes, plans])

  React.useEffect(() => { kick() }, [folds, kick])

  const goTo = (plan: CursorPlan) => {
    const { transform: [, , zoom] } = store.getState()
    const to = cursorAnchor(plan.spots, plan.hidden.length > 0, zoom)
    if (to) void setCenter(to.x, to.y, { zoom, duration: reducedMotion() ? 0 : 520 })
  }

  return (
    <div ref={layerRef} className="ambio-agent-cursors">
      <svg ref={fxRef} className="ambio-agent-cursors__fx" aria-hidden="true" />
      {plans.map(plan => {
        const { cursor } = plan
        const activity = sentence(cursorActivity(cursor))
        const name = cursorName(cursor)
        // Named by its conversation, so two sessions of one agent read apart.
        const title = titles.get(cursor.id)
        const label = title ? shortTitle(title) : name
        const waiting = asks.get(cursor.id)
        const thought = cursor.verb === 'thinking' && !waiting ? cursor.thought : undefined
        const opensStep = !!cursor.step?.threadId
        const fold = folds[cursor.id]
        return (
          <div key={cursor.id} ref={el => {
            if (el) {
              cursorEls.current.set(cursor.id, el)
              const tag = el.querySelector('.ambio-agent-cursor__tag')
              if (tag) sizeObserver.current?.observe(tag)
            } else cursorEls.current.delete(cursor.id)
          }}
            className="ambio-agent-cursor" data-verb={cursor.verb} data-running={cursor.running ? 'true' : 'false'} data-placed="false" data-asking={waiting ? 'true' : undefined}
            data-emphasis={emphasis && cursor.id === `thread:${emphasis}` ? 'true' : undefined}
            style={{ '--agent-ink': cursor.color } as React.CSSProperties}>
            <svg className="ambio-agent-cursor__arrow" viewBox="0 0 18 18" aria-hidden="true"><path d="M3 2 L16 9 L3 16 L6.5 9 Z" /></svg>
            <span key={cursor.moveKey} className="ambio-agent-cursor__dot" aria-hidden="true" />
            <div className="ambio-agent-cursor__tag nodrag nopan" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
            <button type="button" className="ambio-agent-cursor__row"
              title={waiting ? `${name} is waiting for your answer. Open the conversation.` : opensStep ? `${name}: ${activity}. Show this step in the chat.` : `${name}: ${activity}.`}
              aria-label={`${name}${title ? `, ${title}` : ''}: ${activity}`}
              onClick={event => {
                event.stopPropagation()
                if (waiting) { openAsk(waiting[0]); return }
                const el = cursorEls.current.get(cursor.id)
                if (el?.dataset.edge === 'true' || !opensStep) goTo(plan)
                else openAgentFileStep(cursor.step!)
              }}>
              <ConnectorLogo clientId={cursor.agent} className="ambio-agent-cursor__logo" />
              <strong>{label}</strong>
              <span key={activity} className="ambio-agent-cursor__activity">{activity}</span>
              {thought && <span key={thought} className="ambio-agent-cursor__thought">{thought}</span>}
              {fold && <FoldCard fold={fold} />}
            </button>
            {waiting && <CursorAsk key={waiting[0].id} ask={waiting[0]} more={waiting.length - 1} />}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** What the agent waits for, under its name, with the answers it can be given from here. */
function CursorAsk({ ask, more }: { ask: AgentAsk; more: number }) {
  const [busy, setBusy] = React.useState(false)
  const { text, code } = askWords(ask)
  return (
    <div className="ambio-agent-cursor__ask" role="group" aria-label={`Waiting for your answer: ${text}`}>
      <p title={text}>{text}</p>
      {code && <code title={code}>{code}</code>}
      <div>
        {askActions(ask).map(action => <button key={action.label} type="button" data-primary={action.primary || undefined} disabled={busy}
          onClick={() => { setBusy(true); void Promise.resolve(action.run()).finally(() => setBusy(false)) }}>{action.label}</button>)}
        {more > 0 && <small>{more} more after this</small>}
      </div>
    </div>
  )
}

/** How a cursor's verb shows in its card's code: what is read scans, what changes plays as a diff. */
const FOLD_CHANGE: Partial<Record<AgentCursorVerb, string>> = { editing: 'edit', updating: 'edit', adding: 'enter', deleting: 'exit' }

/** The card that folds down out of a bubble: where the hidden file is, its name, its code. */
function FoldCard({ fold }: { fold: Fold }) {
  const name = fold.names[0]
  const change = FOLD_CHANGE[fold.verb]
  return (
    <span className="ambio-agent-cursor__fold" data-open={fold.open ? 'true' : 'false'} aria-hidden="true">
      <span className="ambio-agent-cursor__fold-body">
        <span className="ambio-agent-peek__crumbs">
          <span>{fold.crumbs.join(' › ')}</span>
          {fold.names.length > 1 && <b>{fold.names.length} files</b>}
        </span>
        <span key={fold.pulse} className="ambio-agent-peek__file">
          <span className="ambio-agent-peek__name">{name}</span>
          <span className="ambio-agent-peek__lines" data-change={change}>
            {/* The scan runs over the code itself, not the card. */}
            <span className="ambio-agent-peek__code">
              <Skeleton name={name} />
              {fold.verb === 'reading' && fold.open && <span className="ambio-agent-peek__scan" style={scanPace(name) as React.CSSProperties} />}
            </span>
          </span>
        </span>
      </span>
    </span>
  )
}

/** The file's own code skeleton (skeletonLines): no two files share one. */
function Skeleton({ name }: { name: string }) {
  const lines = React.useMemo(() => skeletonLines(name), [name])
  return <>{lines.map((line, index) => <i key={index} style={{ marginLeft: `${line.indent}%`, width: `${line.width}%` }} />)}</>
}
