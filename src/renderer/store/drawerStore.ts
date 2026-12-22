import { create } from 'zustand'
import { useGraphStore } from './graphStore.ts'

/**
 * The drawer on the left of the window. Its title bar holds one button per
 * thing it can show; one is open at a time, or none. Map and Code each
 * remember their own, per machine.
 */
export type MapDrawer = 'drawings' | 'sessions' | 'infra'
export type CodeDrawer = 'systems' | 'files' | 'sessions'

/** The Map drawer's width; --drawer-width in global.css matches it. */
export const DRAWER_WIDTH = 250

const KEY = 'ambio.drawer'
const MAP: readonly string[] = ['drawings', 'sessions', 'infra']
const CODE: readonly string[] = ['systems', 'files', 'sessions']

interface DrawerChoice { map: MapDrawer | null; code: CodeDrawer | null }

function load(): DrawerChoice {
  const chosen: DrawerChoice = { map: 'drawings', code: 'systems' }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<DrawerChoice> | null
    if (saved) {
      if (saved.map === null || MAP.includes(saved.map as string)) chosen.map = saved.map as MapDrawer | null
      if (saved.code === null || CODE.includes(saved.code as string)) chosen.code = saved.code as CodeDrawer | null
    } else if (JSON.parse(localStorage.getItem('ambio.panels') ?? '{}').sheetRail === false) {
      // Drawings was folded away before the drawer held more than Drawings.
      chosen.map = null
    }
  } catch { /* the defaults */ }
  return chosen
}

interface DrawerStore extends DrawerChoice {
  setMap: (drawer: MapDrawer | null) => void
  setCode: (drawer: CodeDrawer | null) => void
  /** Opens a drawer, or closes it when it is the open one. */
  toggleMap: (drawer: MapDrawer) => void
  toggleCode: (drawer: CodeDrawer) => void
}

export const useDrawerStore = create<DrawerStore>((set, get) => {
  const save = () => {
    const { map, code } = get()
    try { localStorage.setItem(KEY, JSON.stringify({ map, code })) } catch { /* not remembered */ }
  }
  return {
    ...load(),
    setMap: map => {
      // What a selected row highlights on the map goes with its list.
      if (map !== 'infra') useGraphStore.getState().setSelectedInfra(null)
      set({ map }); save()
    },
    setCode: code => { set({ code }); save() },
    toggleMap: drawer => get().setMap(get().map === drawer ? null : drawer),
    toggleCode: drawer => get().setCode(get().code === drawer ? null : drawer),
  }
})
