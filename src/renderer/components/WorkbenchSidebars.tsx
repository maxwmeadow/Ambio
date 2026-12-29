import { NOTICE_ROOM, useMapRoomStore } from '../store/mapRoomStore.ts'
import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PANEL_EXIT_MS, usePresence } from './ui/usePresence'

/** Ask the toolbar to fold a panel away. */
export const CLOSE_TERMINAL_PANEL = 'ambio:close-terminal-panel'
export const CLOSE_AGENT_PANEL = 'ambio:close-agent-panel'

export type Sidebar = 'agent' | 'terminal' | 'browser'
type Widths = Record<Sidebar, number>

export const SIDEBARS: readonly Sidebar[] = ['agent', 'terminal', 'browser']
const DEFAULT_WIDTH = 560
const MIN_WIDTHS: Widths = { agent: 360, terminal: 180, browser: 320 }
export const MIN_WORKSPACE_WIDTH = 260
const COLLAPSE_DISTANCE = 64
const REOPEN_DISTANCE = 20
const SNAP_POSITIONS = [1 / 2, 2 / 3]
const widthKeys: Record<Sidebar, string> = { agent: 'ambio:workbench-agent-width', terminal: 'ambio:workbench-terminal-width', browser: 'ambio:workbench-browser-width' }
const visibleWidthProperties: Record<Sidebar, string> = {
  agent: '--workbench-agent-visible-width', terminal: '--workbench-terminal-visible-width', browser: '--workbench-browser-visible-width',
}
const legacyWidthKeys: Partial<Record<Sidebar, string>> = { agent: 'ambio:inbox-width', terminal: 'ambio:terminal-width' }

export interface SidebarLayout {
  /** Every panel, left to right. A panel moves to the end when it opens. */
  order: Sidebar[]
  /** The open panels, in the same left-to-right order. */
  open: Sidebar[]
  terminalMounted: boolean
  browserMounted?: boolean
  /** The width the panels and the map share: the window's, less an open Map drawer. */
  windowWidth: number
  minWorkspace: number
  widths: Widths
  preferred: Widths
  mapCollapsed: boolean
}

function readWidth(sidebar: Sidebar) {
  try {
    const legacy = legacyWidthKeys[sidebar]
    const value = Number(localStorage.getItem(widthKeys[sidebar]) || localStorage.getItem('ambio:sidebar-width')
      || (legacy && localStorage.getItem(legacy)))
    if (Number.isFinite(value) && value > 0) return value
  } catch { /* session only */ }
  return DEFAULT_WIDTH
}

const clamp = (width: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, width)))
const sum = (items: Sidebar[], value: (sidebar: Sidebar) => number) => items.reduce((total, item) => total + value(item), 0)

/** Shrink panels toward their minimums, in the given order, until `excess` is gone. */
function shrink(widths: Widths, panels: Sidebar[], min: Widths, excess: number) {
  for (const panel of panels) {
    if (excess <= 0) break
    const take = Math.min(excess, Math.max(0, widths[panel] - min[panel]))
    widths[panel] -= take
    excess -= take
  }
}

export function widthBudget(windowWidth: number, minWorkspace = MIN_WORKSPACE_WIDTH, open: readonly Sidebar[] = ['agent', 'terminal']) {
  const singleMax = Math.floor(windowWidth * .85)
  const reserved = minWorkspace > MIN_WORKSPACE_WIDTH
    ? Math.min(minWorkspace, Math.floor(windowWidth * .6))
    : Math.min(minWorkspace, Math.floor(windowWidth / 2))
  const max = Math.min(singleMax, Math.floor(windowWidth - reserved))
  // Minimums shrink together when the window cannot fit the panels that are open.
  const needed = Math.max(MIN_WIDTHS.agent + MIN_WIDTHS.terminal, sum([...open], item => MIN_WIDTHS[item]))
  const scale = Math.min(1, max / needed)
  return {
    min: Object.fromEntries(SIDEBARS.map(item => [item, Math.floor(MIN_WIDTHS[item] * scale)])) as Widths,
    max,
  }
}

export function openSidebar(layout: SidebarLayout, sidebar: Sidebar): SidebarLayout {
  const open = [...layout.open.filter(item => item !== sidebar), sidebar]
  const order = [...layout.order.filter(item => item !== sidebar), sidebar]
  const mounted = {
    terminalMounted: layout.terminalMounted || sidebar === 'terminal',
    browserMounted: !!layout.browserMounted || sidebar === 'browser',
  }
  if (layout.mapCollapsed) {
    return fillOverMap({ ...layout, open, order, ...mounted }, { [sidebar]: layout.preferred[sidebar] })
  }
  const { min, max } = widthBudget(layout.windowWidth, layout.minWorkspace, open)
  const others = layout.open.filter(item => item !== sidebar)
  const widths = { ...layout.widths }
  // Make room for the new panel, from the panel beside the map first.
  shrink(widths, others, min, sum(others, item => widths[item]) - (max - min[sidebar]))
  widths[sidebar] = clamp(layout.preferred[sidebar], min[sidebar], max - sum(others, item => widths[item]))
  return { ...layout, open, order, ...mounted, widths }
}

// With the map tucked away the panels take everything beside the drawer. It
// is a temporary layout: a full-width panel must never overwrite the user's
// normal widths, even when the window or the panel order changes.
// The leading panel takes whatever its neighbours leave.
function fillOverMap(layout: SidebarLayout, overrides: Partial<Widths> = {}): SidebarLayout {
  const [leading, ...rest] = layout.open
  const available = layout.windowWidth
  const { min } = widthBudget(layout.windowWidth, MIN_WORKSPACE_WIDTH, layout.open)
  const widths = { ...layout.widths, ...overrides }
  for (const item of rest) widths[item] = Math.round(Math.max(min[item], widths[item]))
  const excess = sum(rest, item => widths[item]) - (available - min[leading])
  const changed = rest.filter(item => item in overrides)
  shrink(widths, [...rest.filter(item => !changed.includes(item)).reverse(), ...changed], min, excess)
  widths[leading] = available - sum(rest, item => widths[item])
  return { ...layout, widths, mapCollapsed: true }
}

export function closeSidebar(layout: SidebarLayout, sidebar: Sidebar): SidebarLayout {
  const open = layout.open.filter(item => item !== sidebar)
  if (layout.mapCollapsed && open.length) return fillOverMap({ ...layout, open })
  return { ...layout, open, mapCollapsed: false }
}

export function fitSidebarLayout(current: SidebarLayout, windowWidth: number, minWorkspace: number): SidebarLayout {
  if (current.windowWidth === windowWidth && current.minWorkspace === minWorkspace) return current
  if (!current.open.length) return { ...current, windowWidth, minWorkspace }
  if (current.mapCollapsed && minWorkspace === MIN_WORKSPACE_WIDTH) return fillOverMap({ ...current, windowWidth })
  let next: SidebarLayout = { ...current, windowWidth, minWorkspace, mapCollapsed: false, open: [], widths: { ...current.preferred } }
  for (const sidebar of current.order.filter(item => current.open.includes(item))) next = openSidebar(next, sidebar)
  return { ...next, order: current.order, open: current.open }
}

export function restoreMapLayout(layout: SidebarLayout): SidebarLayout {
  if (!layout.mapCollapsed) return layout
  const empty = { ...layout, mapCollapsed: false, open: [] as Sidebar[], widths: layout.preferred }
  return { ...layout.open.reduce(openSidebar, empty), order: layout.order }
}

function resizeBounds(layout: SidebarLayout, sidebar: Sidebar) {
  const { min, max } = widthBudget(layout.windowWidth, layout.minWorkspace, layout.open)
  const [leading] = layout.open
  const others = layout.open.filter(item => item !== sidebar)
  const besideMap = layout.minWorkspace === MIN_WORKSPACE_WIDTH && leading === sidebar
  const available = layout.windowWidth
  const othersWidth = sum(others, item => layout.widths[item])
  const limit = besideMap ? available - othersWidth
    : layout.mapCollapsed ? available - sum(others, item => min[item])
    : max - othersWidth
  return { min: min[sidebar], max: limit, besideMap }
}

export function resizeSidebar(layout: SidebarLayout, sidebar: Sidebar, proposed: number, preview = false): SidebarLayout {
  if (!layout.open.includes(sidebar)) return layout
  const { min, max, besideMap } = resizeBounds(layout, sidebar)
  if (layout.mapCollapsed && !besideMap) return fillOverMap(layout, { [sidebar]: proposed })
  const others = layout.open.filter(item => item !== sidebar)
  let width = clamp(proposed, min, max)
  const widths = { ...layout.widths }
  if (besideMap) {
    // Follow the pointer past the usual minimum. Tuck the map away near the
    // left edge, with a shorter pull needed to bring the map back.
    const pull = max - proposed
    if (pull <= (layout.mapCollapsed ? REOPEN_DISTANCE : COLLAPSE_DISTANCE)) return fillOverMap(layout)
    const normal = widthBudget(layout.windowWidth, layout.minWorkspace, layout.open)
    // If the leading panel is already at its minimum, its edge still has
    // to follow the pointer. Borrow the rest from the panels on the right.
    const budget = preview ? layout.windowWidth : normal.max
    if (layout.mapCollapsed && others.length) {
      const available = Math.min(budget, layout.windowWidth - pull)
      shrink(widths, others, normal.min, sum(others, item => widths[item]) - (available - min))
      width = clamp(available - sum(others, item => widths[item]), min, max)
    } else if (!preview) {
      width = Math.min(width, budget - sum(others, item => widths[item]))
    }
  }
  widths[sidebar] = width
  return { ...layout, widths, mapCollapsed: false,
    preferred: preview ? layout.preferred : { ...layout.preferred, [sidebar]: width } }
}

const sameWidths = (a: SidebarLayout, b: SidebarLayout) => SIDEBARS.every(item => a.widths[item] === b.widths[item])

/** `drawer` is the open Map drawer's width: the map and the panels share the rest. */
export function useWorkbenchSidebars(minWorkspace = MIN_WORKSPACE_WIDTH, drawer = 0) {
  const [layout, setLayout] = useState<SidebarLayout>(() => {
    const preferred = { agent: readWidth('agent'), terminal: readWidth('terminal'), browser: readWidth('browser') }
    return { order: [...SIDEBARS], open: [], mapCollapsed: false, terminalMounted: false, browserMounted: false, windowWidth: window.innerWidth - drawer, minWorkspace, widths: preferred, preferred }
  })
  const latestLayout = useRef(layout)
  const stackRef = useRef<HTMLDivElement>(null)
  const previousCount = useRef(layout.open.length)
  const drawerWidth = useRef(drawer)
  const previousDrawer = useRef(drawer)
  const preview = useRef<{ sidebar: Sidebar; width: number }>()
  const agentOpen = layout.open.includes('agent')
  const terminalOpen = layout.open.includes('terminal')
  const browserOpen = layout.open.includes('browser')

  useLayoutEffect(() => {
    latestLayout.current = layout
    const workbench = stackRef.current?.closest<HTMLElement>('.ambio-project-workbench')
    if (!workbench) return
    if (preview.current && !layout.open.includes(preview.current.sidebar)) preview.current = undefined
    const drag = preview.current
    const count = layout.open.length
    workbench.dataset.sidebarMotion = drag ? 'none' : count > previousCount.current ? 'enter' : count < previousCount.current ? 'exit'
      // The panels move with the drawer when it takes or returns their room.
      : drawerWidth.current > previousDrawer.current ? 'enter' : drawerWidth.current < previousDrawer.current ? 'exit' : 'none'
    previousCount.current = count
    previousDrawer.current = drawerWidth.current
    applyWidths(workbench, drag ? resizeSidebar(layout, drag.sidebar, drag.width, true) : layout)
    if (!drag) delete workbench.dataset.sidebarResizing
    useMapRoomStore.setState({ width: mapRoom(layout) })
  }, [layout])

  useLayoutEffect(() => {
    drawerWidth.current = drawer
    setLayout(current => fitSidebarLayout(current, window.innerWidth - drawer, minWorkspace))
  }, [minWorkspace, drawer])
  useEffect(() => {
    const fit = () => setLayout(current => fitSidebarLayout(current, window.innerWidth - drawerWidth.current, current.minWorkspace))
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [])
  useEffect(() => {
    try {
      for (const sidebar of SIDEBARS) localStorage.setItem(widthKeys[sidebar], String(layout.preferred[sidebar]))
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
      const empty = { ...current, open: [] as Sidebar[], terminalMounted: false, browserMounted: false, mapCollapsed: false, widths: current.preferred }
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
    if (!preview.current && sameWidths(next, current) && next.mapCollapsed === current.mapCollapsed) return next.widths[sidebar]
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
    stackRef, agentOpen, terminalOpen, browserOpen, terminalMounted: layout.terminalMounted, browserMounted: !!layout.browserMounted, order: layout.order,
    setOpen, reset, restoreMap, mapCollapsed: layout.mapCollapsed, leading: layout.open[0],
    panel: (sidebar: Sidebar) => {
      const { min, max, besideMap } = resizeBounds(layout, sidebar)
      const toRight = layout.open.slice(layout.open.indexOf(sidebar) + 1)
      const widthToRight = toRight.reduce((total, item) => total + layout.widths[item], 0)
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

/** What the panels leave of the window beside the drawer. */
export const mapRoom = (layout: SidebarLayout) => layout.mapCollapsed ? 0 : Math.max(0, layout.windowWidth - sum(layout.open, item => layout.widths[item]))

function applyWidths(workbench: HTMLElement, layout: SidebarLayout) {
  workbench.toggleAttribute('data-map-collapsed', !!layout.mapCollapsed)
  workbench.toggleAttribute('data-map-narrow', mapRoom(layout) < NOTICE_ROOM)
  for (const sidebar of SIDEBARS) {
    const width = layout.open.includes(sidebar) ? layout.widths[sidebar] : 0
    workbench.style.setProperty(visibleWidthProperties[sidebar], `${width}px`)
  }
}

export function WorkbenchSidebar({ sidebar, open, leading, width, children }: {
  sidebar: Sidebar; open: boolean; /** The one beside the map. */ leading: boolean; width: number; children: (visible: boolean) => ReactNode
}) {
  // Keep the contents through the last rendered frame of the CSS transition.
  const { mounted, closing } = usePresence(open, PANEL_EXIT_MS + 50)
  return <div className="ambio-workbench-sidebar" data-sidebar={sidebar} data-leading={leading || undefined} data-tutorial-target={sidebar === 'agent' && open ? 'agent-panel' : undefined} data-closing={closing || undefined}
    hidden={!mounted} aria-hidden={closing || undefined}
    ref={element => { if (element) element.inert = !open }}
    style={{ '--sidebar-committed-width': `${width}px` } as CSSProperties}>
    <div className="ambio-workbench-sidebar__body">{children(mounted)}</div>
  </div>
}
