import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { findMatches, type SearchPart } from '../../shared/conversationSearch'

/** What a search result opened a conversation for. */
export interface ConversationMatch { query: string; turnId?: string; part: SearchPart }

/** The messages a search looks in, as the conversation shows them: requests, answers, and what the agent wrote or ran on the way. */
const SEARCHED = [
  '.ambio-inbox__user > p', '.ambio-turn > .ambio-inbox__prose', '.ambio-turn__update', '.ambio-turn__what',
  '.ambio-turn__work > li[data-kind="error"] > p', '.ambio-turn__work > li[data-kind="sent"] > p',
].join(', ')
const BLOCKS = 'p, li, pre, h1, h2, h3, h4, h5, h6, td, th, blockquote'
/** How long a turn's messages may take to load before the turn itself is shown. */
const LOAD_MS = 4000

interface Found { element: HTMLElement; nth: number; ranges: Range[] }

/** The matches in one message, as ranges over its text nodes: markup inside a phrase does not hide it. */
function matchesIn(element: HTMLElement, query: string): Found[] {
  const nodes: { node: Text; start: number }[] = []
  let text = ''
  let block: Element | null = null
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const within = node.parentElement?.closest(BLOCKS) ?? element
    if (block && within !== block) text += '\n'
    block = within
    nodes.push({ node, start: text.length })
    text += node.data
  }
  const place = (at: number): [Text, number] => {
    const holder = nodes.findLast(item => item.start <= at)!
    return [holder.node, Math.min(at - holder.start, holder.node.length)]
  }
  return findMatches(text, query).map((ranges, nth) => ({
    element, nth, ranges: ranges.map(([start, end]) => {
      const range = document.createRange()
      range.setStart(...place(start))
      // The end is after the last matching letter, which may close a text node.
      const [node, offset] = place(end - 1)
      range.setEnd(node, offset + 1)
      return range
    }),
  }))
}

function partOf(element: HTMLElement): SearchPart {
  return element.parentElement?.classList.contains('ambio-inbox__user') ? 'request' : element.classList.contains('ambio-inbox__prose') ? 'reply' : 'step'
}

/** Opens the folds a message is inside. */
function reveal(element: HTMLElement) {
  for (let fold = element.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) fold.open = true
  const steps = element.closest('.ambio-turn__steps:not([data-open])')
  steps?.querySelector<HTMLButtonElement>('.ambio-turn__steps-toggle')?.click()
  // A step's words are cut to one line until it is opened.
  if ([...element.children].some(part => part.scrollWidth > part.clientWidth)) element.closest<HTMLButtonElement>('button.ambio-turn__tool[aria-expanded="false"]')?.click()
}

function paint(found: Found[], current: number) {
  // Lit over the text rather than in it, so React's nodes stay as they are.
  const others = found.flatMap((match, index) => index === current ? [] : match.ranges)
  CSS.highlights.set('ambio-find', new Highlight(...others))
  CSS.highlights.set('ambio-find-current', new Highlight(...(found[current]?.ranges ?? [])))
}

/**
 * A conversation opened from search: it starts at the match, lights up every
 * place the words appear, and steps between them.
 */
export function ConversationFind({ history, match, onClose }: { history: RefObject<HTMLDivElement | null>; match: ConversationMatch; onClose: () => void }) {
  const found = useRef<Found[]>([])
  const at = useRef(-1)
  const [count, setCount] = useState<{ current: number; total: number }>({ current: -1, total: 0 })

  const go = useCallback((index: number) => {
    const target = found.current[index]
    const view = history.current
    if (!target || !view) return
    at.current = index
    paint(found.current, index)
    setCount({ current: index, total: found.current.length })
    reveal(target.element)
    const show = () => {
      const range = target.ranges[0]
      const box = range.getClientRects().length ? range.getBoundingClientRect() : target.element.getBoundingClientRect()
      const bounds = view.getBoundingClientRect()
      if (box.top < bounds.top + 40 || box.bottom > bounds.bottom - 40) view.scrollTop += box.top - bounds.top - bounds.height * .3
    }
    // Now, and once a fold it was in has finished opening.
    requestAnimationFrame(show)
    setTimeout(show, 320)
  }, [history])

  useEffect(() => {
    const view = history.current
    if (!view) return
    let landed = false
    at.current = -1
    const turn = () => match.turnId ? view.querySelector<HTMLElement>(`[data-turn="${CSS.escape(match.turnId)}"]`) : null
    const scan = () => {
      const previous = found.current[at.current]
      found.current = [...view.querySelectorAll<HTMLElement>(SEARCHED)].flatMap(element => matchesIn(element, match.query))
      if (landed) {
        const same = previous ? found.current.findIndex(item => item.element === previous.element && item.nth === previous.nth) : -1
        at.current = same >= 0 ? same : Math.min(at.current, found.current.length - 1)
      } else {
        const inside = turn()
        const here = found.current.flatMap((item, index) => !match.turnId || inside?.contains(item.element) ? [index] : [])
        const target = here.find(index => partOf(found.current[index].element) === match.part) ?? here[0]
        if (target !== undefined) { landed = true; go(target); return }
      }
      paint(found.current, at.current)
      setCount({ current: at.current, total: found.current.length })
    }
    scan()
    let pending: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => {
      clearTimeout(pending)
      pending = setTimeout(scan, 60)
    })
    observer.observe(view, { childList: true, characterData: true, subtree: true })
    // The words can be in something the conversation does not show; its turn is then the closest place.
    const late = setTimeout(() => {
      if (landed) return
      landed = true
      turn()?.scrollIntoView({ block: 'start' })
    }, LOAD_MS)
    return () => {
      observer.disconnect()
      clearTimeout(pending)
      clearTimeout(late)
      found.current = []
      CSS.highlights.delete('ambio-find')
      CSS.highlights.delete('ambio-find-current')
    }
  }, [history, match, go])

  if (!count.total) return null
  const step = (by: number) => go(count.current < 0 ? 0 : (count.current + by + count.total) % count.total)
  return <div className="ambio-inbox__find" role="search" aria-label="Matches in this conversation">
    <span role="status">{Math.max(1, count.current + 1)} of {count.total}</span>
    <button type="button" aria-label="Previous match" onClick={() => step(-1)}><Arrow up /></button>
    <button type="button" aria-label="Next match" onClick={() => step(1)}><Arrow /></button>
    <button type="button" aria-label="Close matches" onClick={onClose}>×</button>
  </div>
}

const Arrow = ({ up }: { up?: boolean }) => <svg width="9" height="6" viewBox="0 0 9 6" aria-hidden="true"><path d={up ? 'M0 6L4.5 0L9 6Z' : 'M0 0L4.5 6L9 0Z'} fill="currentColor" /></svg>
