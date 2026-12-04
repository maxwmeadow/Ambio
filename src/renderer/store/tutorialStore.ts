// Whether the Getting Started tour is open, where it is, and whether it has
// been offered. Remembered per person (this app's storage), not per project:
// someone who has seen the tour on one project is not offered it on the next.
import { create } from 'zustand'
import { clampStop, type TourPractice } from '../../shared/tutorial.ts'

const KEY = 'ambio:tour'
const PREVIEW_NOTICE_KEY = 'ambio:preview-notice-seen'

function previewNoticeSeen() {
  try { return localStorage.getItem(PREVIEW_NOTICE_KEY) === '1' } catch { return false }
}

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
  practiced: Partial<Record<TourPractice, true>>
  moveFeedback: string | null
  setMoveFeedback: (message: string | null) => void
  completePractice: (exercise: TourPractice) => void
  /** Show the welcome that offers the tour; records the offer as made. */
  showWelcome: () => void
  dismissWelcome: () => void
  /** Open the tour, at `stop` or where it was last left. */
  start: (stop?: number, fresh?: boolean) => void
  go: (stop: number) => void
  close: () => void
  markOffered: () => void
  /** The one-time pre-1.0 notice on the home screen is showing. */
  previewNotice: boolean
  /** Show the pre-1.0 notice, unless it has been seen before. */
  showPreviewNotice: () => void
  dismissPreviewNotice: () => void
}

export const useTutorialStore = create<TutorialState>((set, get) => ({
  ...(typeof localStorage === 'undefined' ? { offered: false, stop: 0 } : load()),
  open: false,
  welcome: false,
  practiced: {},
  moveFeedback: null,
  setMoveFeedback: moveFeedback => set({ moveFeedback }),
  completePractice: exercise => set(state => ({ practiced: { ...state.practiced, [exercise]: true } })),
  showWelcome: () => {
    get().markOffered()
    set({ welcome: true })
  },
  dismissWelcome: () => set({ welcome: false }),
  start: (stop, fresh) => {
    const next = clampStop(stop ?? get().stop)
    set({ open: true, stop: next, offered: true, moveFeedback: null, ...(fresh ? { practiced: {} } : {}) })
    save({ offered: true, stop: next })
  },
  go: stop => {
    const next = clampStop(stop)
    set({ stop: next, moveFeedback: null })
    save({ offered: get().offered, stop: next })
  },
  close: () => set({ open: false }),
  markOffered: () => {
    set({ offered: true })
    save({ offered: true, stop: get().stop })
  },
  previewNotice: false,
  showPreviewNotice: () => {
    if (typeof localStorage === 'undefined' || previewNoticeSeen()) return
    set({ previewNotice: true })
  },
  dismissPreviewNotice: () => {
    try { localStorage.setItem(PREVIEW_NOTICE_KEY, '1') } catch { /* shown again next launch */ }
    set({ previewNotice: false })
  },
}))
