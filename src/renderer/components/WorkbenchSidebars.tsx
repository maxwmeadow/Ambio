import { type CSSProperties, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PANEL_EXIT_MS, usePresence } from './ui/usePresence'

export const CLOSE_TERMINAL_PANEL = 'ambio:close-terminal-panel'

type Sidebar = 'agent' | 'terminal'
type Widths = Record<Sidebar, number>

const DEFAULT_WIDTH = 560
const MIN_WIDTHS: Widths = { agent: 360, terminal: 180 }
export const MIN_WORKSPACE_WIDTH = 260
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

export function fitSidebarLayout(current: SidebarLayout, windowWidth: number, minWorkspace: number): SidebarLayout {
  if (current.windowWidth === windowWidth && current.minWorkspace === minWorkspace) return current
  if (!current.open.length) return { ...current, windowWidth, minWorkspace }
  let next: SidebarLayout = { ...current, windowWidth, minWorkspace, open: [], widths: { ...current.preferred } }
  for (const sidebar of current.order.filter(item => current.open.includes(item))) next = openSidebar(next, sidebar)
  return { ...next, order: current.order, open: current.open }
}

export function useWorkbenchSidebars(minWorkspace = MIN_WORKSPACE_WIDTH) {
  const [layout, setLayout] = useState<SidebarLayout>(() => {
    const preferred = { agent: readWidth('agent'), terminal: readWidth('terminal') }
    return { order: ['agent', 'terminal'], open: [], terminalMounted: false, windowWidth: window.innerWidth, minWorkspace, widths: preferred, preferred }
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
    for (const sidebar of ['agent', 'terminal'] as const) {
      let width = layout.open.includes(sidebar) ? layout.widths[sidebar] : 0
      if (drag?.sidebar === sidebar) {
        const { min, max } = resizeBounds(layout, sidebar)
        width = drag.width = clamp(drag.width, min, max)
      }
      workbench.style.setProperty(visibleWidthProperties[sidebar], `${width}px`)
    }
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
    return { ...current, open: current.open.filter(item => item !== sidebar) }
  }), [])
  const reset = useCallback((showAgent: boolean) => {
    preview.current = undefined
    setLayout(current => {
      const empty = { ...current, open: [] as Sidebar[], terminalMounted: false }
      return showAgent ? openSidebar(empty, 'agent') : empty
    })
  }, [])
  const previewResize = (sidebar: Sidebar, width: number) => {
    const current = latestLayout.current
    if (!current.open.includes(sidebar) || (preview.current && preview.current.sidebar !== sidebar)) return
    const workbench = stackRef.current?.closest<HTMLElement>('.ambio-project-workbench')
    if (!workbench) return
    const { min, max } = resizeBounds(current, sidebar)
    const next = clamp(width, min, max)
    if (next !== (preview.current?.width ?? current.widths[sidebar])) {
      // The stack and canvas share this width. Preview it without rerendering
      // the toolbar and panels or writing the saved preference on every frame.
      if (!preview.current) {
        workbench.dataset.sidebarMotion = 'none'
        workbench.dataset.sidebarResizing = sidebar
        preview.current = { sidebar, width: next }
      } else {
        preview.current.width = next
      }
      workbench.style.setProperty(visibleWidthProperties[sidebar], `${next}px`)
    }
    return next
  }
  const resize = (sidebar: Sidebar, width: number) => {
    const endingPreview = preview.current?.sidebar === sidebar
    if (endingPreview) preview.current = undefined
    setLayout(current => {
      if (!current.open.includes(sidebar)) return current
      const { min, max } = resizeBounds(current, sidebar)
      const next = clamp(width, min, max)
      if (next === current.widths[sidebar]) return endingPreview ? { ...current } : current
      return { ...current, widths: { ...current.widths, [sidebar]: next }, preferred: { ...current.preferred, [sidebar]: next } }
    })
  }

  return {
    stackRef, agentOpen, terminalOpen, terminalMounted: layout.terminalMounted, order: layout.order,
    setOpen, reset,
    panel: (sidebar: Sidebar) => {
      const { min, max } = resizeBounds(layout, sidebar)
      const other = otherSidebar(sidebar)
      const widthToRight = layout.order[0] === sidebar && layout.open.includes(other) ? layout.widths[other] : 0
      const rightEdge = layout.windowWidth - widthToRight
      const snapWidths = SNAP_POSITIONS
        .map(fraction => rightEdge - Math.round(layout.windowWidth * fraction))
        .filter(width => width >= min && width <= max)
      return {
        width: layout.widths[sidebar], min, max, snapWidths,
        onPreviewResize: (width: number) => previewResize(sidebar, width),
        onResize: (width: number) => resize(sidebar, width),
      }
    },
  }
}

function resizeBounds(layout: SidebarLayout, sidebar: Sidebar) {
  const { min, max } = widthBudget(layout.windowWidth, layout.minWorkspace)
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
  return <div className="ambio-workbench-sidebar" data-sidebar={sidebar} data-tutorial-target={sidebar === 'agent' && open ? 'agent-panel' : undefined} data-closing={closing || undefined}
    hidden={!mounted} aria-hidden={closing || undefined}
    ref={element => { if (element) element.inert = !open }}
    style={{ '--sidebar-committed-width': `${width}px` } as CSSProperties}>
    <div className="ambio-workbench-sidebar__body">{children(mounted)}</div>
  </div>
}
