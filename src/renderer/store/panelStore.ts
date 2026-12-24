import { create } from 'zustand'

/**
 * Whether the detail panel is shown (View → Panels ▸). Remembered per
 * machine. Storage can be missing or refuse writes; it then starts shown.
 * The left side of the window is the drawer's (drawerStore.ts).
 */
export interface PanelVisibility {
  detailPanel: boolean
}

const KEY = 'ambio.panels'

function load(): PanelVisibility {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<PanelVisibility>
    return { detailPanel: stored.detailPanel !== false }
  } catch {
    return { detailPanel: true }
  }
}

interface PanelStore extends PanelVisibility {
  toggle: (panel: keyof PanelVisibility) => void
}

export const usePanelStore = create<PanelStore>((set, get) => ({
  ...load(),
  toggle: panel => {
    set({ [panel]: !get()[panel] })
    try { localStorage.setItem(KEY, JSON.stringify({ detailPanel: get().detailPanel })) } catch { /* not remembered */ }
  },
}))
