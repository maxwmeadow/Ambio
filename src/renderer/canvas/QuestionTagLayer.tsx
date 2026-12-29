import React from 'react'
import { useStoreApi, type Node } from '@xyflow/react'
import { onPixel } from './pixelSnap'
import { LEFT_TO_AGENT, receiptLine, type PinnedQuestion } from '../../shared/agentQuestions'
import { ConnectorLogo } from '../components/ConnectorLogo'
import { rowId } from '../components/SessionLinks'
import { QuestionAnswers, ReceivedMark } from '../components/PinnedQuestion'
import { openQuestionTag, useAgentQuestionStore } from '../store/agentQuestionStore'
import { cursorArrived } from './cursorArrivals'
import { absoluteRects, folderTabOf } from './folderAnchors'
import type { LivingRect } from './livingEdgeGeometry'
import { livingVisibilityIndex, type LivingVisibilityOptions } from './livingVisibility'
import { setQuestionSpace } from './questionSpace'
import { advance, aim, MARK, nextPlace, SLIP_HEIGHT, TAG_HEIGHT, TAG_WIDTH, tween, type TagPlace } from './questionTagMotion'
import '../styles/pinnedQuestion.css'

/**
 * Questions agents pinned to the map: an amber tag on the system's top edge
 * that opens into a card. Like the cursors it is drawn in screen space, one
 * size at every zoom, and follows its system frame by frame. It never moves
 * the map: with no room it hangs from the bottom edge, or shrinks to a mark on
 * the corner (questionTagMotion.ts; CANVAS_BEHAVIOR_CONTRACT).
 *
 * A system shows one question at a time; the next takes its place once it is
 * answered. One inside a collapsed system shows on the nearest one in sight.
 * A question about a sheet hangs from the top of the map while it is open.
 */

/** How long a tag waits for the agent's cursor to reach the system. */
const ARRIVAL_MS = 2500
/** A question older than this was here before: it is simply there. */
const NEW_MS = 10_000
const STILL_MS = 160
/** An answered slip stays to be read, and until the agent has it, within reason. */
const READ_MS = 1700, RECEIPT_MS = 1300, UNREAD_MS = 5000
const MEASURE_MS = 200

const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
const over = (ms: number) => reduced?.matches ? 0 : ms

interface Solid { id: string; rect: LivingRect; above: ReadonlySet<string> }
interface Tag {
  question: PinnedQuestion
  place: TagPlace
  spot: string
  el: HTMLElement | null
  paper: HTMLElement | null
  card: HTMLElement | null
  show: ReturnType<typeof tween>; open: ReturnType<typeof tween>; small: ReturnType<typeof tween>; done: ReturnType<typeof tween>; under: ReturnType<typeof tween>
  last?: LivingRect
  /** When its system last moved on screen. */
  movedAt: number
  since: number
  answeredAt?: number
  receivedAt?: number
  gone?: boolean
}

/** Which question each place shows: the one already there, then the oldest. */
export function shownQuestions(questions: readonly PinnedQuestion[], placeOf: (question: PinnedQuestion) => string | null, showing: ReadonlySet<string>): Array<{ question: PinnedQuestion; place: string; more: number }> {
  const places = new Map<string, PinnedQuestion[]>()
  for (const question of questions) {
    if (question.state !== 'open' && !showing.has(question.id)) continue
    const place = placeOf(question)
    if (place) places.set(place, [...(places.get(place) ?? []), question])
  }
  return [...places].map(([place, waiting]) => {
    const sorted = [...waiting].sort((a, b) => a.askedAt - b.askedAt)
    const question = sorted.find(item => showing.has(item.id)) ?? sorted[0]
    return { question, place, more: sorted.filter(item => item !== question && item.state === 'open').length }
  })
}

const SHEET = 'sheet:'
/** Height of the "Proposal" banner a sheet's question hangs under (global.css). */
const SHEET_BANNER = 22

export function QuestionTagLayer(props: { questions: PinnedQuestion[]; nodes: Node[]; visibilityOptions: LivingVisibilityOptions; sheetIds: readonly string[] }) {
  const [busy, setBusy] = React.useState(false)
  // Kept while a tag that lost its question is still leaving.
  if (!busy && !props.questions.some(question => question.about && question.state === 'open')) return null
  return <ActiveQuestionTags {...props} onBusy={setBusy} />
}

function ActiveQuestionTags({ questions, nodes, visibilityOptions, sheetIds, onBusy }: React.ComponentProps<typeof QuestionTagLayer> & { onBusy: (busy: boolean) => void }) {
  const store = useStoreApi()
  const openId = useAgentQuestionStore(s => s.openId)
  const layer = React.useRef<HTMLDivElement>(null)
  const tags = React.useRef(new Map<string, Tag>())
  const [, redraw] = React.useReducer((n: number) => n + 1, 0)

  const scene = React.useMemo(() => {
    const visible = livingVisibilityIndex(nodes, visibilityOptions)
    const rects = absoluteRects(nodes)
    const byId = new Map(nodes.map(node => [node.id, node]))
    const above = (id: string) => {
      const found = new Set<string>()
      for (let at = byId.get(id)?.parentId; at && !found.has(at); at = byId.get(at)?.parentId) found.add(at)
      return found
    }
    const solids: Solid[] = []
    for (const node of nodes) {
      if ((node.type !== 'system' && node.parentId) || visible.visibleNodeId(node.id) !== node.id) continue
      const rect = rects.get(node.id)
      if (rect) solids.push({ id: node.id, rect, above: above(node.id) })
    }
    return { visible, rects, byId, solids, above }
  }, [nodes, visibilityOptions])

  // A question that left the store while its tag was up still slides away.
  const present = new Map(questions.map(question => [question.id, question]))
  const known = [...questions, ...[...tags.current.values()].filter(tag => !present.has(tag.question.id)).map(tag => tag.question)]
  const shown = shownQuestions(known, ({ about }) => !about ? null
    : about.kind === 'sheet' ? sheetIds.includes(about.id) ? SHEET + about.id : null
      : scene.visible.visibleNodeId(about.id), new Set(tags.current.keys()))
  for (const id of tags.current.keys()) if (!shown.some(item => item.question.id === id)) tags.current.delete(id)
  for (const { question, place } of shown) {
    const now = performance.now()
    let tag = tags.current.get(question.id)
    if (!tag) {
      const fresh = Date.now() - question.askedAt < NEW_MS
      tag = { question, spot: place, place: 'top', el: null, paper: null, card: null, show: tween(fresh ? 0 : 1), open: tween(), small: tween(), done: tween(), under: tween(), movedAt: 0, since: now }
      tags.current.set(question.id, tag)
    }
    tag.question = question
    if (tag.spot !== place) { tag.spot = place; tag.last = undefined }
    if (question.state !== 'open') tag.answeredAt ??= now
    if (question.state === 'received') tag.receivedAt ??= now
    if (!present.has(question.id)) tag.gone = true
  }

  const latest = React.useRef(scene)
  latest.current = scene
  const frame = React.useRef(0)
  const chrome = React.useRef<{ at: number; box?: DOMRect; rects: LivingRect[]; right: number }>({ at: -Infinity, rects: [], right: Infinity })

  const draw = React.useCallback((now: number) => {
    frame.current = 0
    const { transform: [tx, ty, zoom], width: full, height, domNode } = store.getState()
    const { solids, rects, byId, above } = latest.current
    const project = (rect: LivingRect): LivingRect => ({ x: rect.x * zoom + tx, y: rect.y * zoom + ty, width: rect.width * zoom, height: rect.height * zoom })
    if (now - chrome.current.at > MEASURE_MS || !chrome.current.box) {
      const box = layer.current?.getBoundingClientRect()
      const found: LivingRect[] = []
      if (box) for (const element of document.querySelectorAll('.ambio-drawer-buttons, .react-flow__minimap, .react-flow__controls, .ambio-canvas-view, .ambio-sheet-palette')) {
        const rect = element.getBoundingClientRect()
        if (rect.width && rect.height) found.push({ x: rect.left - box.left, y: rect.top - box.top, width: rect.width, height: rect.height })
      }
      // The conversation lies over the map's right side.
      const panel = document.querySelector('.ambio-inbox')?.getBoundingClientRect()
      chrome.current = { at: now, box, rects: found, right: box && panel?.width && panel.left > box.left + TAG_WIDTH ? panel.left - box.left : Infinity }
    }
    const { box, rects: around } = chrome.current
    const width = Math.min(full, chrome.current.right)
    let busy = false
    const taken: LivingRect[] = []
    const leaving: string[] = []
    const view = { width, height }
    // The systems on screen, projected once for every tag.
    const drawn = solids.map(solid => ({ ...solid, rect: project(solid.rect) }))
      .filter(({ rect }) => rect.x < width && rect.y < height && rect.x + rect.width > 0 && rect.y + rect.height > 0)
    for (const tag of tags.current.values()) {
      const { el, paper, card, question } = tag
      if (!el || !paper) continue
      const isOpen = useAgentQuestionStore.getState().openId === question.id && !tag.answeredAt && !tag.gone
      let node: LivingRect, shoulder: number, left: number, dragging = false
      if (tag.spot.startsWith(SHEET)) {
        // Under the sheet's own banner, in the first room along the map's top.
        const at = Array.from({ length: 41 }, (_, i) => (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 16).map(aside => ({ x: width / 2 - TAG_WIDTH / 2 + aside, y: SHEET_BANNER, width: TAG_WIDTH, height: TAG_HEIGHT }))
        const spot = at.find(rect => rect.x >= 8 && rect.x + TAG_WIDTH + 8 <= width && ![...around, ...taken].some(solid => rect.x < solid.x + solid.width + 8 && rect.x + rect.width + 8 > solid.x && solid.y < SHEET_BANNER + TAG_HEIGHT + 8)) ?? at[0]
        node = { ...spot, height: 0 }; shoulder = SHEET_BANNER; left = 0
        tag.place = 'bottom'
        tag.under.v = tag.under.to = 1
      } else {
        const element = domNode?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(tag.spot)}"]`)
        const flow = rects.get(tag.spot)
        // Where it is painted: during a glide that is not yet where it is going.
        const painted = element?.getBoundingClientRect()
        if (painted?.width && box) node = { x: painted.left - box.left, y: painted.top - box.top, width: painted.width, height: painted.height }
        else if (flow) node = project(flow)
        else { el.style.visibility = 'hidden'; continue }
        dragging = !!element?.classList.contains('dragging')
        const folder = byId.get(tag.spot), chromeTab = folder && folderTabOf(folder), scale = flow ? node.width / flow.width : zoom
        shoulder = node.y + (chromeTab ? chromeTab.height * scale : node.height * 0.075)
        left = Math.max(node.width * 0.345, chromeTab ? chromeTab.exposedFrom * scale + 4 : 0)
        if (left + 60 > node.width) left = node.width * 0.345
        if (!tag.last || Math.abs(tag.last.x - node.x) + Math.abs(tag.last.y - node.y) + Math.abs(tag.last.width - node.width) > 0.3) tag.movedAt = now
        tag.last = node
        const off = node.x > width || node.x + node.width < 0 || node.y > height || node.y + node.height < 0
        const first = !tag.show.v && tag.show.to === 0
        // In the hand it stays as it is; it picks its place once the system is put down.
        if (tag.open.to === 0 && !off && !dragging) {
          const over = above(tag.spot)
          const others = drawn.filter(solid => solid.id !== tag.spot && !over.has(solid.id) && !solid.above.has(tag.spot)).map(solid => solid.rect)
          const still = first || now - tag.movedAt > STILL_MS
          if (!still) busy = true
          tag.place = nextPlace(tag.place, { node, shoulder, left }, view, [...others, ...around, ...taken], still)
        }
      }
      const arriving = tag.show.to === 0 && !tag.answeredAt && !tag.gone
      if (arriving) {
        const landed = question.about?.kind !== 'system' || cursorArrived(`thread:${rowId(question.threadId)}`, [question.about.id])
        if (landed || now - tag.since > ARRIVAL_MS) aim(tag.show, 1, over(300), now)
        else busy = true
        // It arrives in its form; only a change of form is seen.
        tag.small.v = tag.small.to = tag.place === 'mark' ? 1 : 0
        tag.under.v = tag.under.to = tag.place === 'bottom' ? 1 : 0
      }
      const jump = tag.show.v === 0
      aim(tag.small, tag.place === 'mark' ? 1 : 0, jump ? 0 : over(tag.place === 'mark' ? 200 : 240), now)
      if (tag.place !== 'mark') aim(tag.under, tag.place === 'bottom' ? 1 : 0, jump ? 0 : over(260), now)
      aim(tag.open, isOpen ? 1 : 0, over(isOpen ? 260 : tag.answeredAt ? 220 : 200), now)
      if (tag.answeredAt) {
        aim(tag.done, 1, over(220), now)
        const read = now - tag.answeredAt
        if (read > READ_MS && (tag.receivedAt ? now - tag.receivedAt > RECEIPT_MS : read > UNREAD_MS)) tag.gone = true
        else busy = true
      }
      if (tag.gone) aim(tag.show, 0, over(200), now)
      for (const value of [tag.show, tag.open, tag.small, tag.done, tag.under]) if (advance(value, now)) busy = true
      if (tag.gone && tag.show.v === 0) { leaving.push(question.id); el.style.visibility = 'hidden'; continue }

      const mix = (a: number, b: number, t: number) => a + (b - a) * t
      const s = tag.small.v * (1 - tag.open.v) * (1 - tag.done.v), open = tag.open.v
      const slip = mix(TAG_HEIGHT, SLIP_HEIGHT, tag.done.v)
      const tall = Math.min(card ? card.offsetHeight + 2 : TAG_HEIGHT, height - 16)
      const w = mix(TAG_WIDTH, MARK.width, s), h = mix(mix(slip, tall, open), MARK.height, s)
      const ax = mix(node.x + left, node.x + node.width - 15, s)
      const ay = mix(mix(shoulder - slip, node.y + node.height, tag.under.v), node.y - 6, s)
      // An open card or an answer that would leave the map slides just inside it.
      const inside = Math.max(open, tag.done.v)
      const x = ax - (Math.max(0, ax + w + 8 - width) + Math.min(0, ax - 8)) * inside
      const y = ay - (Math.max(0, ay + h + 8 - height) + Math.min(0, ay - 8)) * inside
      const out = 1 - tag.show.v, from = tag.under.v > 0.5 ? -1 : 1
      el.style.transform = `translate3d(${onPixel(x, chrome.current.box?.left)}px, ${onPixel(y, chrome.current.box?.top)}px, 0)`
      el.style.width = `${onPixel(w)}px`
      el.style.height = `${onPixel(h)}px`
      el.style.visibility = tag.show.v > 0.001 ? 'visible' : 'hidden'
      // It comes out from behind the system's edge.
      el.style.clipPath = out && s < 0.5 ? from > 0 ? 'inset(-4px -6px 0 -4px)' : 'inset(0 -6px -4px -4px)' : 'none'
      paper.style.transform = !out ? 'none' : s < 0.5 ? `translateY(${(out * (h + 4) * from).toFixed(2)}px)` : `scale(${tag.show.v})`
      el.style.setProperty('--tag-words', String(Math.max(0, 1 - s * 2.2)))
      el.style.setProperty('--tag-card', String(Math.min(1, open * 1.6)))
      el.style.setProperty('--tag-logo', `${mix(8, 3, s).toFixed(2)}px ${mix(8, 4, s).toFixed(2)}px`)
      // The room it is about to take, so a bubble moves off before it arrives.
      if (!tag.gone && tag.show.to) taken.push({ x, y, width: tag.small.to && !isOpen && !tag.answeredAt ? MARK.width : TAG_WIDTH, height: isOpen ? tall : tag.small.to ? MARK.height : TAG_HEIGHT })
    }
    setQuestionSpace(taken)
    if (leaving.length) { for (const id of leaving) tags.current.delete(id); redraw() }
    if (busy) frame.current = requestAnimationFrame(draw)
  }, [store])

  // Looked at once more after things settle: panels around the map may still have been moving.
  const settle = React.useRef(0)
  const kick = React.useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw)
    clearTimeout(settle.current)
    if (tags.current.size) settle.current = window.setTimeout(() => { if (!frame.current) frame.current = requestAnimationFrame(draw) }, MEASURE_MS + 200)
  }, [draw])
  // A layout glide moves systems without the store: look again until they rest.
  React.useEffect(() => { for (const tag of tags.current.values()) tag.movedAt = performance.now(); kick() }, [nodes, kick])
  React.useEffect(() => { kick(); onBusy(tags.current.size > 0) })
  React.useEffect(() => store.subscribe(kick), [store, kick])
  const sizes = React.useRef<ResizeObserver | null>(null)
  sizes.current ??= typeof ResizeObserver === 'function' ? new ResizeObserver(() => kick()) : null
  React.useEffect(() => {
    kick()
    return () => { clearTimeout(settle.current); cancelAnimationFrame(frame.current); frame.current = 0; sizes.current?.disconnect(); setQuestionSpace([]) }
  }, [kick])
  // Escape folds the open card away, wherever the keyboard is on the map.
  React.useEffect(() => {
    if (!openId || !shown.some(item => item.question.id === openId)) return
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || (event.target as Element | null)?.closest?.('[role="menu"], [role="dialog"], dialog, .ambio-inbox')) return
      event.stopPropagation(); event.preventDefault()
      openQuestionTag(null)
      tags.current.get(openId)?.el?.querySelector<HTMLElement>('.ambio-question-tag__title')?.focus()
    }
    window.addEventListener('keydown', close, true)
    return () => window.removeEventListener('keydown', close, true)
  })

  return <div ref={layer} className="ambio-question-tags">
    {shown.map(({ question, more }) => {
      const answered = question.state !== 'open'
      const open = openId === question.id && !answered
      const stop = (event: React.SyntheticEvent) => event.stopPropagation()
      return <div key={question.id} className="ambio-question-tag nodrag nopan" role="group" aria-label={`Question on ${question.about!.name}`}
        data-open={open || undefined} data-answered={answered || undefined}
        ref={el => { const tag = tags.current.get(question.id); if (tag) tag.el = el }}
        onPointerDown={stop} onMouseDown={stop} onDoubleClick={stop} onClick={stop} onContextMenu={stop} onKeyDown={stop}>
        <div className="ambio-question-tag__paper" ref={el => { const tag = tags.current.get(question.id); if (tag) tag.paper = el }}>
          <div className="ambio-question-tag__card" ref={el => { const tag = tags.current.get(question.id); if (tag) tag.card = el; if (el) sizes.current?.observe(el) }}>
            <ConnectorLogo clientId={question.client} />
            <button type="button" className="ambio-question-tag__title" aria-expanded={open} disabled={answered}
              title={open ? undefined : `${question.agent} asks: ${question.question}`} aria-label={`${question.agent} asks: ${question.question}`}
              onClick={() => openQuestionTag(open ? null : question.id)}><span>{question.question}</span></button>
            <div className="ambio-question-tag__body" aria-hidden={!open}><QuestionAnswers question={question} tabbable={open} /></div>
          </div>
          {more > 0 && !open && <span className="ambio-question-tag__more" title={`${more} more ${more === 1 ? 'question' : 'questions'} here`}>+{more}</span>}
          {open && <button type="button" className="ambio-question-tag__close" aria-label="Close" onClick={() => openQuestionTag(null)}>×</button>}
          <div className="ambio-question-tag__answer" role="status">{answered && <>
            <strong>{question.answer || LEFT_TO_AGENT}</strong>{question.state === 'received' && <ReceivedMark label={receiptLine(question)} />}
          </>}</div>
        </div>
      </div>
    })}
  </div>
}
