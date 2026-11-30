import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PANEL_EXIT_MS, usePresence } from './ui/usePresence'

type Sidebar = 'agent' | 'terminal'
type Widths = Record<Sidebar, number>

const DEFAULT_WIDTH = 560
const MIN_WIDTHS: Widths = { agent: 360, terminal: 180 }
const MIN_WORKSPACE_WIDTH = 260
const SNAP_POSITIONS = [1 / 2, 2 / 3]
const SNAP_DISTANCE = 12
const widthKeys = { agent: 'ambio:workbench-agent-width', terminal: 'ambio:workbench-terminal-width' }

interface SidebarLayout {
  order: Sidebar[]
  open: Sidebar[]
  terminalMounted: boolean
  windowWidth: number
  widths: Widths
  preferred: Widths
}

function readWidth(sidebar: Sidebar) {
  try {
    const value = Number(localStorage.getItem(widthKeys[sidebar]) || localStorage.getItem('ambio:sidebar-width')
      || localStorage.getItem(sidebar === 'agent' ? 'ambio:inbox-width' : 'ambio:terminal-width'))
    if (Number.isFinite(value) && value > 0) return value
  } catch { /* session only */ }
  return DEFAULT_WIDTH
}

const otherSidebar = (sidebar: Sidebar): Sidebar => sidebar === 'agent' ? 'terminal' : 'agent'
const clamp = (width: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, width)))

function widthBudget(windowWidth: number, count: number) {
  const singleMax = Math.floor(windowWidth * .85)
  const stackMax = Math.min(singleMax, Math.floor(windowWidth - Math.min(MIN_WORKSPACE_WIDTH, windowWidth / 2)))
  const scale = Math.min(1, stackMax / (MIN_WIDTHS.agent + MIN_WIDTHS.terminal))
  return {
    min: { agent: Math.floor(MIN_WIDTHS.agent * scale), terminal: Math.floor(MIN_WIDTHS.terminal * scale) },
    max: count === 2 ? stackMax : singleMax,
  }
}

function openSidebar(layout: SidebarLayout, sidebar: Sidebar): SidebarLayout {
  const open = [...layout.open, sidebar]
  const { min, max } = widthBudget(layout.windowWidth, open.length)
  const other = otherSidebar(sidebar)
  const otherWidth = layout.open.includes(other) ? Math.min(layout.widths[other], max - min[sidebar]) : 0
  return {
    ...layout, open, order: [other, sidebar], terminalMounted: layout.terminalMounted || sidebar === 'terminal',
    widths: {
      ...layout.widths,
      ...(otherWidth ? { [other]: otherWidth } : {}),
      [sidebar]: clamp(layout.preferred[sidebar], min[sidebar], max - otherWidth),
    },
  }
}

export function useWorkbenchSidebars() {
  const [layout, setLayout] = useState<SidebarLayout>(() => {
    const preferred = { agent: readWidth('agent'), terminal: readWidth('terminal') }
    return { order: ['agent', 'terminal'], open: [], terminalMounted: false, windowWidth: window.innerWidth, widths: preferred, preferred }
  })
  const stackRef = useRef<HTMLDivElement>(null)
  const previousOpen = useRef(layout.open)
  const agentOpen = layout.open.includes('agent')
  const terminalOpen = layout.open.includes('terminal')
  const { agent, terminal } = layout.widths

  useLayoutEffect(() => {
    const workbench = stackRef.current?.closest<HTMLElement>('.ambio-project-workbench')
    if (!workbench) return
    const count = Number(agentOpen) + Number(terminalOpen)
    const previous = previousOpen.current
    workbench.dataset.sidebarMotion = count > previous.length ? 'enter' : count < previous.length ? 'exit' : 'none'
    previousOpen.current = layout.open
    workbench.style.setProperty('--workbench-agent-visible-width', `${agentOpen ? agent : 0}px`)
    workbench.style.setProperty('--workbench-terminal-visible-width', `${terminalOpen ? terminal : 0}px`)
  }, [agentOpen, terminalOpen, agent, terminal, layout.open])

  useEffect(() => {
    const fit = () => setLayout(current => {
      if (current.windowWidth === window.innerWidth) return current
      let next = { ...current, windowWidth: window.innerWidth, open: [] as Sidebar[] }
      for (const sidebar of current.open) next = openSidebar(next, sidebar)
      return { ...next, order: current.order, open: current.open }
    })
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  useEffect(() => {
    try {
      localStorage.setItem(widthKeys.agent, String(layout.preferred.agent))
      localStorage.setItem(widthKeys.terminal, String(layout.preferred.terminal))
    } catch { /* session only */ }
  }, [layout.preferred])

  const setOpen = useCallback((sidebar: Sidebar, open?: boolean) => setLayout(current => {
    const wasOpen = current.open.includes(sidebar)
    const nextOpen = open ?? !wasOpen
    if (nextOpen === wasOpen) return current
    if (nextOpen) return openSidebar(current, sidebar)
    return { ...current, open: current.open.filter(item => item !== sidebar) }
  }), [])
  const reset = useCallback((showAgent: boolean) => setLayout(current => {
    const empty = { ...current, open: [] as Sidebar[], terminalMounted: false }
    return showAgent ? openSidebar(empty, 'agent') : empty
  }), [])
  const resize = (sidebar: Sidebar, width: number, snap = false) => setLayout(current => {
    if (!current.open.includes(sidebar)) return current
    const { min, max } = resizeBounds(current, sidebar)
    // The divider is the panel's left edge. Any open panel to its right
    // stays the same width and moves the divider's right-hand anchor inward.
    const other = otherSidebar(sidebar)
    const rightEdge = current.windowWidth - (current.order[0] === sidebar && current.open.includes(other) ? current.widths[other] : 0)
    const snapped = snap ? SNAP_POSITIONS
      .map(position => rightEdge - Math.round(current.windowWidth * position))
      .find(target => target >= min && target <= max && Math.abs(target - width) <= SNAP_DISTANCE)
      : undefined
    const next = clamp(snapped ?? width, min, max)
    if (next === current.widths[sidebar]) return current
    return { ...current, widths: { ...current.widths, [sidebar]: next }, preferred: { ...current.preferred, [sidebar]: next } }
  })

  return {
    stackRef, agentOpen, terminalOpen, terminalMounted: layout.terminalMounted, order: layout.order,
    setOpen, reset,
    panel: (sidebar: Sidebar) => ({
      width: layout.widths[sidebar], ...resizeBounds(layout, sidebar),
      onResize: (width: number, snap?: boolean) => resize(sidebar, width, snap),
    }),
  }
}

function resizeBounds(layout: SidebarLayout, sidebar: Sidebar) {
  const { min, max } = widthBudget(layout.windowWidth, Math.max(1, layout.open.length))
  const other = otherSidebar(sidebar)
  return {
    min: min[sidebar],
    max: layout.open.includes(other) && layout.open.includes(sidebar) ? max - layout.widths[other] : max,
  }
}

export function WorkbenchSidebar({ sidebar, open, width, children }: {
  sidebar: Sidebar; open: boolean; width: number; children: (visible: boolean) => ReactNode
}) {
  // Keep the contents through the last rendered frame of the CSS transition.
  const { mounted, closing } = usePresence(open, PANEL_EXIT_MS + 50)
  return <div className="ambio-workbench-sidebar" data-sidebar={sidebar} data-closing={closing || undefined}
    hidden={!mounted} aria-hidden={closing || undefined}
    ref={element => { if (element) element.inert = !open }}
    style={{ '--sidebar-content-width': `${width}px` } as CSSProperties}>
    <div className="ambio-workbench-sidebar__body">{children(mounted)}</div>
  </div>
}
