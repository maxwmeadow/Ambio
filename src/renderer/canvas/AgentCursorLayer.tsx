import React from 'react'
import { useReactFlow, useStoreApi, type Node } from '@xyflow/react'
import type { LivingRect } from './livingEdgeGeometry.ts'
import type { LivingVisibilityOptions } from './livingVisibility.ts'
import { countWords, cursorName, cursorOver, cursorWords, type AgentCursor, type AgentCursors } from './agentCursors.ts'
import { closedName, edgeLabel, edgeOf, flightEase, flightMs, labelRect, labelSide, planCursors, type CursorPlan, type LabelSide, type Point } from './agentCursorPlan.ts'
import { openAgentFileStep, useConversationPreferences } from '../store/conversationPreferences'
import { markCursorArrived, markCursorMoving, markLayerFrame } from './cursorArrivals'
import { onPixel } from './pixelSnap'
import { onQuestionSpace, questionSpace } from './questionSpace'
import { useAgentSessionStore } from '../store/agentSessionStore'
import { NOTICE_ROOM, useMapRoomStore } from '../store/mapRoomStore'
import { askActions, askWords, openAsk, useAgentAskStore, type AgentAsk } from '../store/agentAskStore'
import { useGraphStore } from '../store/graphStore'
import { ConnectorLogo } from '../components/ConnectorLogo'
import { useNow } from '../components/ui/useNow'
import { thinkingTime } from '../../shared/turnPresentation'
import '../styles/agentCursors.css'

/**
 * Agents' pointers, drawn over the map like collaborators' in a shared
 * document: one per conversation, with a label that says what it is doing.
 *
 * The layer sits in screen space above the flow, so a pointer stays one size
 * at every zoom and never re-renders the map. It holds a place in the map's
 * own coordinates and is projected through the camera, so it stays on its
 * node while the map pans or zooms. One frame loop runs only while something
 * flies or the camera moves.
 *
 * A pointer that has not been anywhere yet waits at the edge of the map,
 * level with its conversation's row. One whose place is off screen is a label
 * held at that edge with an arrow; clicking it goes there.
 */

/** How often the frame loop re-measures the page around the map. */
const MEASURE_MS = 200
/** A place that is still not drawn after this is gone, not on its way: the pointer stays where it was. */
const PLACE_WAIT_MS = 3000
/** Narrower than this on screen, a card's own name cannot be read. */
const READABLE_PX = 78
/** Under this much room, the details open above the label. */
const DETAILS_ROOM = 230
/** Pointers this close stand side by side. */
const BESIDE_PX = 30

const reducedMotionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
const reducedMotion = () => reducedMotionQuery?.matches ?? false

interface Flight {
  /** Where it left, in map coordinates, and when. */
  from: Point
  start: number
  ms: number
  /** What it is flying to: a place, or its row's level. */
  key: string
  landed: boolean
  /** Where it is drawn now, on screen. */
  now: Point
  side?: LabelSide
}

/** Where a conversation is in the Sessions list: its row, its lead's, or the Sessions button. */
function sessionRow(cursorId: string): Element | null {
  if (!cursorId.startsWith('thread:')) return null
  const id = cursorId.slice('thread:'.length)
  const lead = useAgentSessionStore.getState().sessions.find(session => session.team?.some(task => task.rowId === id))
  const row = (of: string) => document.querySelector(`.ambio-map-workspace [data-session="${CSS.escape(of)}"] :is(.ambio-session-row__logo, .ambio-delegation__dot)`)
  return row(id) ?? (lead && row(lead.id)) ?? document.querySelector('.ambio-map-workspace .ambio-drawer-buttons [data-drawer="sessions"]')
}

export interface AgentCursorLayerProps {
  cursors: AgentCursors
  nodes: readonly Node[]
  visibilityOptions: LivingVisibilityOptions
  /** The conversation whose row is under the mouse: its pointer stands out. */
  emphasis?: string | null
}

export function AgentCursorLayer(props: AgentCursorLayerProps) {
  // Nothing drawn, nothing asked here: what waits is asked in a notice instead.
  const drawn = Object.keys(props.cursors).length > 0
  React.useEffect(() => { if (!drawn) useAgentAskStore.getState().showOnCursor([]) }, [drawn])
  React.useEffect(() => () => useAgentAskStore.getState().showOnCursor([]), [])
  return drawn ? <ActiveAgentCursorLayer {...props} /> : null
}

function ActiveAgentCursorLayer({ cursors, nodes, visibilityOptions, emphasis }: AgentCursorLayerProps) {
  const store = useStoreApi()
  const { setCenter } = useReactFlow()
  const sessions = useAgentSessionStore(s => s.sessions)
  const titles = React.useMemo(() => new Map<string, string>(sessions.flatMap(session => [
    ...(session.team ?? []).flatMap(task => task.rowId ? [[`thread:${task.rowId}`, task.title] as const] : []),
    [`thread:${session.id}`, session.title] as const,
  ])), [sessions])
  // What each agent here waits on the person for, asked under its words.
  const allAsks = useAgentAskStore(s => s.asks)
  // On a map too narrow to read it, or behind the panels, a notice asks instead.
  const readable = useMapRoomStore(s => s.width >= NOTICE_ROOM)
  const asks = React.useMemo(() => {
    const byCursor = new Map<string, AgentAsk[]>()
    if (readable) for (const ask of allAsks) {
      const id = `thread:${ask.rowId}`
      if (ask.rowId && cursors[id]) byCursor.set(id, [...byCursor.get(id) ?? [], ask])
    }
    return byCursor
  }, [allAsks, cursors, readable])
  React.useEffect(() => { useAgentAskStore.getState().showOnCursor([...asks.values()].flat().map(ask => ask.id)) }, [asks])

  const planned = React.useMemo(() => planCursors(cursors, nodes, visibilityOptions), [cursors, nodes, visibilityOptions])
  const plannedRef = React.useRef(planned)
  plannedRef.current = planned
  const layerRef = React.useRef<HTMLDivElement>(null)
  const elements = React.useRef(new Map<string, HTMLDivElement>())
  const flights = React.useRef(new Map<string, Flight>())
  /** When a pointer was first sent to a place that is not drawn. */
  const awaited = React.useRef(new Map<string, { key: number; since: number }>())
  // The frame loop only writes. What it needs from the page is read here, at
  // most every MEASURE_MS, and each label's size comes from a ResizeObserver.
  const measured = React.useRef<{ at: number; origin: Point; chrome: LivingRect[]; rows: Map<string, number> }>({ at: -Infinity, origin: { x: 0, y: 0 }, chrome: [], rows: new Map() })
  const sizes = React.useRef(new Map<Element, { width: number; height: number }>())
  const observer = React.useRef<ResizeObserver | null>(null)
  const frame = React.useRef(0)

  const draw = React.useCallback((now: number) => {
    frame.current = 0
    markLayerFrame()
    const { transform: [tx, ty, zoom], width, height } = store.getState()
    const view = { width, height }, { plans, closed } = plannedRef.current
    const screen = (p: Point) => ({ x: p.x * zoom + tx, y: p.y * zoom + ty })
    const flow = (p: Point) => ({ x: (p.x - tx) / zoom, y: (p.y - ty) / zoom })
    const still = reducedMotion()
    let busy = false

    if (now - measured.current.at > MEASURE_MS) {
      const layer = layerRef.current?.getBoundingClientRect()
      const chrome: LivingRect[] = [], rows = new Map<string, number>()
      if (layer) {
        for (const element of document.querySelectorAll('.ambio-drawer-buttons, .react-flow__minimap, .react-flow__controls, .ambio-canvas-view, .ambio-floor-branch')) {
          const box = element.getBoundingClientRect()
          if (box.width && box.height) chrome.push({ x: box.left - layer.left, y: box.top - layer.top, width: box.width, height: box.height })
        }
        for (const { cursor } of plans) {
          const box = cursor.targets.length ? undefined : sessionRow(cursor.id)?.getBoundingClientRect()
          if (box) rows.set(cursor.id, box.top + box.height / 2 - layer.top)
        }
      }
      measured.current = { at: now, origin: { x: layer?.left ?? 0, y: layer?.top ?? 0 }, chrome, rows }
    }
    const { origin } = measured.current
    const place = (el: HTMLElement, p: Point) => { el.style.transform = `translate(${onPixel(p.x, origin.x)}px, ${onPixel(p.y, origin.y)}px)` }

    const names = closed.map(rect => closedName(rect, { x: tx, y: ty, zoom }))
    const chrome = [...measured.current.chrome, ...questionSpace()]
    const labels: LivingRect[] = [], tips: Point[] = []
    // Not anywhere yet: each at the map's edge, level with its row and clear of the one above.
    let lowest = -Infinity
    for (const plan of plans) {
      const { cursor } = plan, el = elements.current.get(cursor.id)
      if (!el) continue
      const tag = el.querySelector('.ambio-agent-cursor__tag')
      const size = (tag && sizes.current.get(tag)) ?? { width: 150, height: 25 }
      let flight = flights.current.get(cursor.id)
      let to = plan.at ? screen(plan.at) : null
      if (!to && !cursor.targets.length) {
        to = { x: 10, y: Math.max(lowest, Math.min(height - 40, (measured.current.rows.get(cursor.id) ?? 40) - 6), 14) }
        lowest = labelRect(to, size, 'right').y + size.height - 8
      }
      if (!to) {
        // Its place is not drawn: a system just made is still being laid out, a removed one never will be.
        const since = awaited.current.get(cursor.id)?.key === cursor.moveKey ? awaited.current.get(cursor.id)!.since : now
        awaited.current.set(cursor.id, { key: cursor.moveKey, since })
        if (now - since < PLACE_WAIT_MS) { busy = true; markCursorMoving(cursor.id) }
        if (!flight) { el.dataset.placed = 'false'; continue }
        to = screen(flight.from)
      } else awaited.current.delete(cursor.id)
      const key = plan.at ? cursor.targets[0] : flight?.key ?? ''
      if (!flight) flights.current.set(cursor.id, flight = { from: flow(to), start: now, ms: 0, key, landed: false, now: to })
      else if (flight.key !== key) Object.assign(flight, { from: flow(flight.now), start: now, ms: still ? 0 : flightMs(Math.hypot(to.x - flight.now.x, to.y - flight.now.y)), key, landed: false })
      const progress = flight.ms ? flightEase((now - flight.start) / flight.ms) : 1
      const from = screen(flight.from)
      const tip = { x: from.x + (to.x - from.x) * progress, y: from.y + (to.y - from.y) * progress }
      if (progress < 1) { busy = true; markCursorMoving(cursor.id) }
      else {
        flight.landed = true
        flight.from = flow(to)
        flight.ms = 0
        if (plan.at) markCursorArrived(cursor.id, cursor.targets)
      }
      flight.now = tip

      const edge = progress === 1 && plan.at ? edgeOf(tip, view) : undefined
      el.dataset.placed = 'true'
      // The map already shows the name when its card is right there and readable.
      el.toggleAttribute('data-named', plan.shownWidth !== undefined && plan.shownWidth * zoom >= READABLE_PX && !edge)
      if (edge) {
        const rect = edgeLabel(tip, edge, size, view, [...chrome, ...labels])
        labels.push(rect)
        el.dataset.edge = edge
        el.toggleAttribute('data-high', rect.y > height - DETAILS_ROOM)
        el.toggleAttribute('data-left', rect.x + rect.width / 2 > width / 2)
        el.removeAttribute('data-up')
        place(el, rect)
        continue
      }
      delete el.dataset.edge
      // Two in one place stand side by side, their labels on opposite sides.
      const beside = progress === 1 ? tips.filter(other => Math.hypot(other.x - tip.x, other.y - tip.y) < BESIDE_PX).length : 0
      const at = { x: tip.x - 20 * beside, y: tip.y - 12 * beside }
      if (progress === 1) tips.push(tip)
      // Chosen where it lands, so it does not turn over on the way.
      flight.side = labelSide(to, size, { view, labels, chrome, names }, beside ? 'beside' : plan.above ? 'above' : 'below', flight.side)
      labels.push(labelRect(at, size, flight.side))
      el.toggleAttribute('data-left', flight.side.startsWith('left'))
      el.toggleAttribute('data-up', flight.side.endsWith('up'))
      el.toggleAttribute('data-high', at.y > height - DETAILS_ROOM)
      place(el, at)
    }
    for (const id of flights.current.keys()) if (!plans.some(plan => plan.cursor.id === id)) { flights.current.delete(id); awaited.current.delete(id) }
    if (busy) kick()
  // `kick` is stable and only used from a frame.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store])
  const kick = React.useCallback(() => { if (!frame.current) frame.current = requestAnimationFrame(draw) }, [draw])

  React.useLayoutEffect(() => {
    if (typeof ResizeObserver !== 'function') return
    const watch = new ResizeObserver(entries => {
      for (const { target } of entries) {
        // Its details are open over the map, not part of the room it takes.
        const face = target.querySelector<HTMLElement>('.ambio-agent-cursor__face') ?? target as HTMLElement
        sizes.current.set(target, target.closest('[data-asking]') ? { width: (target as HTMLElement).offsetWidth, height: (target as HTMLElement).offsetHeight } : { width: face.offsetWidth, height: face.offsetHeight })
      }
      kick()
    })
    observer.current = watch
    for (const el of elements.current.values()) { const tag = el.querySelector('.ambio-agent-cursor__tag'); if (tag) watch.observe(tag) }
    return () => { watch.disconnect(); observer.current = null; sizes.current.clear() }
  }, [kick])
  // Panning and zooming redraw the layer, without React.
  React.useEffect(() => store.subscribe(kick), [store, kick])
  React.useEffect(() => onQuestionSpace(kick), [kick])
  // Mounting again (React's StrictMode does it straight away) must be able to
  // draw: a cancelled frame left behind would read as one still pending.
  React.useEffect(() => {
    kick()
    return () => { cancelAnimationFrame(frame.current); frame.current = 0 }
  }, [kick])
  React.useEffect(kick, [planned, sessions, kick])

  const goTo = (plan: CursorPlan) => {
    const { transform: [, , zoom] } = store.getState()
    if (plan.at) void setCenter(plan.at.x, plan.at.y, { zoom, duration: reducedMotion() ? 0 : 520 })
  }
  const open = (cursor: AgentCursor) => {
    const { currentProject } = useGraphStore.getState()
    if (cursor.id.startsWith('thread:') && currentProject) useConversationPreferences.setState({ requested: { workspaceId: currentProject.id, threadId: cursor.id.slice('thread:'.length) } })
  }

  return (
    <div ref={layerRef} className="ambio-agent-cursors">
      {planned.plans.map(plan => {
        const { cursor } = plan, waiting = asks.get(cursor.id), over = cursorOver(cursor)
        const title = titles.get(cursor.id) ?? cursorName(cursor)
        const face = waiting ? { ...cursor, asking: true as const } : cursor
        const words = cursorWords(face), counts = waiting ? '' : countWords(cursor.counts)
        return (
          <div key={cursor.id} ref={el => {
            if (el) {
              elements.current.set(cursor.id, el)
              const tag = el.querySelector('.ambio-agent-cursor__tag')
              if (tag) observer.current?.observe(tag)
            } else elements.current.delete(cursor.id)
          }}
            className="ambio-agent-cursor" data-verb={cursor.verb} data-placed="false" data-asking={waiting ? 'true' : undefined}
            data-emphasis={emphasis && cursor.id === `thread:${emphasis}` ? 'true' : undefined}
            style={{ '--agent-ink': cursor.color } as React.CSSProperties}>
            <svg className="ambio-agent-cursor__pointer" viewBox="0 0 20 22" aria-hidden="true"><path d="M2 2l5.2 16 3-6.6 6.8-2.6z" /></svg>
            <div className="ambio-agent-cursor__tag nodrag nopan" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
              <button type="button" className="ambio-agent-cursor__face" aria-label={`${cursorName(cursor)}${titles.has(cursor.id) ? `, ${title}` : ''}: ${words}`}
                onClick={() => {
                  if (waiting) openAsk(waiting[0])
                  else if (elements.current.get(cursor.id)?.dataset.edge) goTo(plan)
                  else if (cursor.step?.threadId) openAgentFileStep(cursor.step)
                  else open(cursor)
                }}>
                <ConnectorLogo clientId={cursor.agent} className="ambio-agent-cursor__logo" />
                <span>
                  {waiting ? <b>Needs you</b> : <>
                    <b>{cursor.lead}{cursor.verb === 'done' && cursor.rest ? ',' : ''}</b>
                    {cursor.rest && <em data-sole={cursor.sole || undefined}> {cursor.rest}</em>}
                    {counts && <em> {counts}</em>}
                  </>}
                  {!over && !(cursor.lead === 'Starting' || cursor.verb === 'thinking' && cursor.id.startsWith('thread:') && cursor.heard === undefined) && <Elapsed since={cursor.since} thinking={!waiting && cursor.verb === 'thinking'} />}
                </span>
                <svg className="ambio-agent-cursor__arrow" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6h8M6.5 2.5 10 6 6.5 9.5" /></svg>
              </button>
              {waiting ? <CursorAsk key={waiting[0].id} ask={waiting[0]} more={waiting.length - 1} />
                : <CursorDetails cursor={cursor} title={title} onOpen={cursor.id.startsWith('thread:') ? () => open(cursor) : undefined} />}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** How long it has been at this, once that is worth knowing. Thinking is timed as its conversation times it. */
function Elapsed({ since, thinking }: { since: number; thinking: boolean }) {
  const ms = Math.max(0, useNow(true) - since), seconds = Math.floor(ms / 1000)
  const time = thinking ? thinkingTime(ms) : seconds < 10 ? '' : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  return time ? <i className="ambio-agent-cursor__time"> {time}</i> : null
}

/** Whose it is, the files it is on, and what it did just before: shown while the label is pointed at. */
function CursorDetails({ cursor, title, onOpen }: { cursor: AgentCursor; title: string; onOpen?: () => void }) {
  const stop = useAgentSessionStore(s => s.stop)
  const id = cursor.id.slice('thread:'.length), more = cursor.files.length - 8
  return (
    <div className="ambio-agent-cursor__more">
      <h4>{title}</h4>
      {cursor.files.length > 1 && <p>{cursor.files.slice(0, 8).join(', ')}{more > 0 ? ` and ${more} more` : ''}</p>}
      {cursor.steps.length > 0 && <ul>{cursor.steps.map((step, index) => <li key={index}>{step}</li>)}</ul>}
      {onOpen && <div>
        <button type="button" onClick={onOpen}>Open conversation</button>
        {stop && !cursorOver(cursor) && <button type="button" onClick={() => { void stop(id) }}>Stop</button>}
      </div>}
    </div>
  )
}

/** What the agent waits for, under its words, with the answers it can be given from here. */
function CursorAsk({ ask, more }: { ask: AgentAsk; more: number }) {
  const [busy, setBusy] = React.useState(false)
  const { text, code } = askWords(ask)
  return (
    <div className="ambio-agent-cursor__more" role="group" aria-label={`Waiting for your answer: ${text}`}>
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
