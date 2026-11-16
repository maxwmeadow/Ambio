// Whether the Getting Started tour is open, where it is, and whether it has
// been offered. Remembered per person (this app's storage), not per project:
// someone who has seen the tour on one project is not offered it on the next.
import { create } from 'zustand'
import { clampStop } from '../../shared/tutorial.ts'

const KEY = 'ambio:tour'

interface Stored {
  /** The one-time offer after the first mapping review was made. */
  offered: boolean
  /** Where the tour was last left, so reopening resumes there. */
  stop: number
}

function load(): Stored {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Stored>
    return { offered: stored.offered === true, stop: clampStop(Number(stored.stop ?? 0)) }
  } catch {
    return { offered: false, stop: 0 }
  }
}

function save(stored: Stored) {
  try { localStorage.setItem(KEY, JSON.stringify(stored)) } catch { /* remembered for this session only */ }
}

interface TutorialState extends Stored {
  open: boolean
  /** The one-time welcome that offers the tour is showing. */
  welcome: boolean
  /** Show the welcome, once per person: it records the offer as made. */
  offerWelcome: () => void
  dismissWelcome: () => void
  /** Open the tour, at `stop` or where it was last left. */
  start: (stop?: number) => void
  go: (stop: number) => void
  close: () => void
  markOffered: () => void
}

export const useTutorialStore = create<TutorialState>((set, get) => ({
  ...(typeof localStorage === 'undefined' ? { offered: false, stop: 0 } : load()),
  open: false,
  welcome: false,
  offerWelcome: () => {
    if (get().offered) return
    get().markOffered()
    set({ welcome: true })
  },
  dismissWelcome: () => set({ welcome: false }),
  start: stop => {
    const next = clampStop(stop ?? get().stop)
    set({ open: true, stop: next, offered: true })
    save({ offered: true, stop: next })
  },
  go: stop => {
    const next = clampStop(stop)
    set({ stop: next })
    save({ offered: get().offered, stop: next })
  },
  close: () => set({ open: false }),
  markOffered: () => {
    set({ offered: true })
    save({ offered: true, stop: get().stop })
  },
}))
