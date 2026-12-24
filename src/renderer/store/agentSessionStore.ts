import { create } from 'zustand'
import type { SessionInput } from '../components/sessionListModel.ts'

/**
 * The agent panel's conversations, as the Sessions list shows them. The panel
 * owns the conversations and publishes what each one is doing here, open or
 * folded away; the list and the map read it.
 */
interface AgentSessionState {
  workspaceId: string
  sessions: SessionInput[]
  /** The conversation open in the panel, and whether the panel is open. */
  currentId: string | null
  panelOpen: boolean
  /** The panel cannot change conversations now: it is sending, or teaching. */
  locked: boolean
  /** The row under the pointer: its agent's cursor stands out on the map. */
  hoveredId: string | null
  /** Sessions whose own sessions are folded away in the list. */
  folded: ReadonlySet<string>
  /** Deletes a conversation; the panel supplies it. */
  remove: ((id: string) => Promise<void>) | null
  publish: (workspaceId: string, sessions: SessionInput[], currentId: string | null, panelOpen: boolean, locked: boolean) => void
  hover: (id: string | null) => void
  toggleFolded: (id: string) => void
}

const same = (a: SessionInput[], b: SessionInput[]) => a.length === b.length && a.every((session, index) => {
  const other = b[index]
  return other && session.id === other.id && session.title === other.title && session.agent === other.agent &&
    session.working === other.working && session.failed === other.failed && session.unread === other.unread &&
    session.needs === other.needs && session.questions === other.questions && session.asking === other.asking && session.rootPath === other.rootPath &&
    session.startedAt === other.startedAt && session.lastAt === other.lastAt && session.parentId === other.parentId
})

export const useAgentSessionStore = create<AgentSessionState>((set, get) => ({
  workspaceId: '',
  sessions: [],
  currentId: null,
  panelOpen: false,
  locked: false,
  hoveredId: null,
  folded: new Set(),
  remove: null,
  publish: (workspaceId, sessions, currentId, panelOpen, locked) => {
    const state = get()
    const unchanged = state.workspaceId === workspaceId && same(state.sessions, sessions)
    if (unchanged && state.currentId === currentId && state.panelOpen === panelOpen && state.locked === locked) return
    set({ workspaceId, sessions: unchanged ? state.sessions : sessions, currentId, panelOpen, locked })
  },
  hover: id => { if (get().hoveredId !== id) set({ hoveredId: id }) },
  toggleFolded: id => {
    const folded = new Set(get().folded)
    if (!folded.delete(id)) folded.add(id)
    set({ folded })
  },
}))
