import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PANEL_EXIT_MS, usePresence } from './ui/usePresence'

export const CLOSE_TERMINAL_PANEL = 'ambio:close-terminal-panel'

type Sidebar = 'agent' | 'terminal'
type Widths = Record<Sidebar, number>

const DEFAULT_WIDTH = 560
const MIN_WIDTHS: Widths = { agent: 360, terminal: 180 }
export const MIN_WORKSPACE_WIDTH = 260
export const MAP_RAIL_WIDTH = 28
const COLLAPSE_DISTANCE = 64
const REOPEN_DISTANCE = 20
const SNAP_POSITIONS = [1 / 2, 2 / 3]
const widthKeys = { agent: 'ambio:workbench-agent-width', terminal: 'ambio:workbench-terminal-width' }
const visibleWidthProperties = { agent: '--workbench-agent-visible-width', terminal: '--workbench-terminal-visible-width' }

export interface SidebarLayout {
  order: Sidebar[]
  open: Sidebar[]
  terminalMounted: boolean
  windowWidth: number
  minWorkspace: number
  widths: Widths
  preferred: Widths
  mapCollapsed: boolean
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

export function widthBudget(windowWidth: number, minWorkspace = MIN_WORKSPACE_WIDTH) {
  const singleMax = Math.floor(windowWidth * .85)
  const reserved = minWorkspace > MIN_WORKSPACE_WIDTH
    ? Math.min(minWorkspace, Math.floor(windowWidth * .6))
    : Math.min(minWorkspace, Math.floor(windowWidth / 2))
  const max = Math.min(singleMax, Math.floor(windowWidth - reserved))
  const scale = Math.min(1, max / (MIN_WIDTHS.agent + MIN_WIDTHS.terminal))
  return {
    min: { agent: Math.floor(MIN_WIDTHS.agent * scale), terminal: Math.floor(MIN_WIDTHS.terminal * scale) },
    max,
  }
}

export function openSidebar(layout: SidebarLayout, sidebar: Sidebar): SidebarLayout {
  const open = [...layout.open, sidebar]
  if (layout.mapCollapsed) {
    return fillToRail({ ...layout, open, order: [otherSidebar(sidebar), sidebar], terminalMounted: true }, layout.preferred[sidebar])
  }
  const { min, max } = widthBudget(layout.windowWidth, layout.minWorkspace)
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

// The rail is a temporary layout. A full-width panel must never overwrite
// the user's normal widths, even when the window or the panel order changes.
function fillToRail(layout: SidebarLayout, rightWidth: number): SidebarLayout {
  const [first, second] = layout.open
  const available = layout.windowWidth - MAP_RAIL_WIDTH
  const { min } = widthBudget(layout.windowWidth)
  const right = second ? clamp(rightWidth, min[second], available - min[first]) : 0
  const widths = { ...layout.widths, [first]: available - right }
  if (second) widths[second] = right
  return { ...layout, widths, mapCollapsed: true }
}

export function closeSidebar(layout: SidebarLayout, sidebar: Sidebar): SidebarLayout {
  const open = layout.open.filter(item => item !== sidebar)
  if (layout.mapCollapsed && open.length) return fillToRail({ ...layout, open }, 0)
  return { ...layout, open, mapCollapsed: false }
}

export function fitSidebarLayout(current: SidebarLayout, windowWidth: number, minWorkspace: number): SidebarLayout {
  if (current.windowWidth === windowWidth && current.minWorkspace === minWorkspace) return current
  if (!current.open.length) return { ...current, windowWidth, minWorkspace }
  if (current.mapCollapsed && minWorkspace === MIN_WORKSPACE_WIDTH) {
    return fillToRail({ ...current, windowWidth }, current.widths[current.order[1]])
  }
  let next: SidebarLayout = { ...current, windowWidth, minWorkspace, mapCollapsed: false, open: [], widths: { ...current.preferred } }
  for (const sidebar of current.order.filter(item => current.open.includes(item))) next = openSidebar(next, sidebar)
  return { ...next, order: current.order, open: current.open }
}

export function restoreMapLayout(layout: SidebarLayout): SidebarLayout {
  if (!layout.mapCollapsed) return layout
  const empty = { ...layout, mapCollapsed: false, open: [] as Sidebar[], widths: layout.preferred }
  return layout.open.reduce(openSidebar, empty)
}

function resizeBounds(layout: SidebarLayout, sidebar: Sidebar) {
  const { min, max } = widthBudget(layout.windowWidth, layout.minWorkspace)
  const other = otherSidebar(sidebar)
  const besideMap = layout.minWorkspace === MIN_WORKSPACE_WIDTH && layout.open[0] === sidebar
  const available = layout.windowWidth - MAP_RAIL_WIDTH
  const otherWidth = layout.open.includes(other) ? layout.widths[other] : 0
  const limit = besideMap ? available - otherWidth : layout.mapCollapsed ? available - min[other] : max - otherWidth
  return { min: min[sidebar], max: limit, besideMap }
}

export function resizeSidebar(layout: SidebarLayout, sidebar: Sidebar, proposed: number, preview = false): SidebarLayout {
  if (!layout.open.includes(sidebar)) return layout
  const { min, max, besideMap } = resizeBounds(layout, sidebar)
  if (layout.mapCollapsed && !besideMap) return fillToRail(layout, proposed)
  const other = otherSidebar(sidebar)
  let width = clamp(proposed, min, max)
  const widths = { ...layout.widths }
  if (besideMap) {
    // Follow the pointer past the usual minimum. Capture the rail near the
    // left edge, with a shorter pull needed to bring the map back.
    const pull = max - proposed
    if (pull <= (layout.mapCollapsed ? REOPEN_DISTANCE : COLLAPSE_DISTANCE)) return fillToRail(layout, widths[other])
    const normal = widthBudget(layout.windowWidth, layout.minWorkspace)
    // If the leading panel is already at its minimum, the rail still has
    // to follow the pointer. Borrow the rest from the panel on the right.
    const budget = preview ? layout.windowWidth - MAP_RAIL_WIDTH : normal.max
    if (layout.mapCollapsed && layout.open.includes(other)) {
      const available = Math.min(budget, layout.windowWidth - MAP_RAIL_WIDTH - pull)
      widths[other] = clamp(available - min, normal.min[other], widths[other])
      width = clamp(available - widths[other], min, max)
    } else if (!preview) {
      width = Math.min(width, budget - (layout.open.includes(other) ? widths[other] : 0))
    }
  }
  widths[sidebar] = width
  return { ...layout, widths, mapCollapsed: false,
    preferred: preview ? layout.preferred : { ...layout.preferred, [sidebar]: width } }
}

export function useWorkbenchSidebars(minWorkspace = MIN_WORKSPACE_WIDTH) {
  const [layout, setLayout] = useState<SidebarLayout>(() => {
    const preferred = { agent: readWidth('agent'), terminal: readWidth('terminal') }
    return { order: ['agent', 'terminal'], open: [], mapCollapsed: false, terminalMounted: false, windowWidth: window.innerWidth, minWorkspace, widths: preferred, preferred }
  })
  const latestLayout = useRef(layout)
  const stackRef = useRef<HTMLDivElement>(null)
  const previousCount = useRef(layout.open.length)
  const preview = useRef<{ sidebar: Sidebar; width: number }>()
  const agentOpen = layout.open.includes('agent')
  const terminalOpen = layout.open.includes('terminal')

  useLayoutEffect(() => {
    latestLayout.current = layout
    const workbench = stackRef.current?.closest<HTMLElement>('.ambio-project-workbench')
    if (!workbench) return
    if (preview.current && !layout.open.includes(preview.current.sidebar)) preview.current = undefined
    const drag = preview.current
    const count = layout.open.length
    workbench.dataset.sidebarMotion = drag ? 'none' : count > previousCount.current ? 'enter' : count < previousCount.current ? 'exit' : 'none'
    previousCount.current = count
    applyWidths(workbench, drag ? resizeSidebar(layout, drag.sidebar, drag.width, true) : layout)
    if (!drag) delete workbench.dataset.sidebarResizing
  }, [layout])

  useLayoutEffect(() => {
    setLayout(current => fitSidebarLayout(current, current.windowWidth, minWorkspace))
  }, [minWorkspace])
  useEffect(() => {
    const fit = () => setLayout(current => fitSidebarLayout(current, window.innerWidth, current.minWorkspace))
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
    return closeSidebar(current, sidebar)
  }), [])
  const reset = useCallback((showAgent: boolean) => {
    preview.current = undefined
    setLayout(current => {
      const empty = { ...current, open: [] as Sidebar[], terminalMounted: false, mapCollapsed: false, widths: current.preferred }
      return showAgent ? openSidebar(empty, 'agent') : empty
    })
  }, [])
  const restoreMap = useCallback(() => setLayout(restoreMapLayout), [])
  const previewResize = (sidebar: Sidebar, width: number) => {
    const current = latestLayout.current
    if (!current.open.includes(sidebar) || (preview.current && preview.current.sidebar !== sidebar)) return
    const workbench = stackRef.current?.closest<HTMLElement>('.ambio-project-workbench')
    if (!workbench) return
    const next = resizeSidebar(current, sidebar, width, true)
    if (!preview.current && next.widths[sidebar] === current.widths[sidebar] && next.mapCollapsed === current.mapCollapsed
      && next.widths[otherSidebar(sidebar)] === current.widths[otherSidebar(sidebar)]) return next.widths[sidebar]
    if (!preview.current) {
      workbench.dataset.sidebarMotion = 'none'
      // Either divider can resize both panels when the stack fills the window.
      workbench.dataset.sidebarResizing = current.mapCollapsed ? current.open.join(' ') : sidebar
    }
    preview.current = { sidebar, width }
    applyWidths(workbench, next)
    return next.widths[sidebar]
  }
  const resize = (sidebar: Sidebar, width: number) => {
    preview.current = undefined
    setLayout(current => resizeSidebar(current, sidebar, width))
  }

  return {
    stackRef, agentOpen, terminalOpen, terminalMounted: layout.terminalMounted, order: layout.order,
    setOpen, reset, restoreMap, mapCollapsed: layout.mapCollapsed, leading: layout.open[0],
    panel: (sidebar: Sidebar) => {
      const { min, max, besideMap } = resizeBounds(layout, sidebar)
      const other = otherSidebar(sidebar)
      const widthToRight = layout.order[0] === sidebar && layout.open.includes(other) ? layout.widths[other] : 0
      const rightEdge = layout.windowWidth - widthToRight
      const snapWidths = SNAP_POSITIONS
        .map(fraction => rightEdge - Math.round(layout.windowWidth * fraction))
        .filter(width => width >= min && width <= max)
      return {
        width: layout.widths[sidebar], min, max, snapWidths, besideMap,
        onPreviewResize: (width: number) => previewResize(sidebar, width),
        onResize: (width: number) => resize(sidebar, width),
      }
    },
  }
}

function applyWidths(workbench: HTMLElement, layout: SidebarLayout) {
  workbench.toggleAttribute('data-map-collapsed', !!layout.mapCollapsed)
  workbench.style.setProperty('--map-rail-width', `${MAP_RAIL_WIDTH}px`)
  for (const sidebar of ['agent', 'terminal'] as const) {
    const width = layout.open.includes(sidebar) ? layout.widths[sidebar] : 0
    workbench.style.setProperty(visibleWidthProperties[sidebar], `${width}px`)
  }
}

export function WorkbenchSidebar({ sidebar, open, width, children }: {
  sidebar: Sidebar; open: boolean; width: number; children: (visible: boolean) => ReactNode
}) {
  // Keep the contents through the last rendered frame of the CSS transition.
  const { mounted, closing } = usePresence(open, PANEL_EXIT_MS + 50)
  return <div className="ambio-workbench-sidebar" data-sidebar={sidebar} data-tutorial-target={sidebar === 'agent' && open ? 'agent-panel' : undefined} data-closing={closing || undefined}
    hidden={!mounted} aria-hidden={closing || undefined}
    ref={element => { if (element) element.inert = !open }}
    style={{ '--sidebar-committed-width': `${width}px` } as CSSProperties}>
    <div className="ambio-workbench-sidebar__body">{children(mounted)}</div>
  </div>
}
