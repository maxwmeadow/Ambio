import { create } from 'zustand'
import type { SessionInput } from '../components/sessionStripModel.ts'

/**
 * The agent panel's conversations, as the session strip beside the map shows
 * them. The panel owns the conversations and publishes what each one is
 * doing here, open or folded away; the strip and the map read it.
 */
interface AgentSessionState {
  workspaceId: string
  sessions: SessionInput[]
  /** The conversation open in the panel, and whether the panel is open. */
  currentId: string | null
  panelOpen: boolean
  /** The square under the pointer: its agent's cursor stands out on the map. */
  hoveredId: string | null
  publish: (workspaceId: string, sessions: SessionInput[], currentId: string | null, panelOpen: boolean) => void
  hover: (id: string | null) => void
}

const same = (a: SessionInput[], b: SessionInput[]) => a.length === b.length && a.every((session, index) => {
  const other = b[index]
  return other && session.id === other.id && session.title === other.title && session.agent === other.agent &&
    session.working === other.working && session.failed === other.failed && session.unread === other.unread &&
    session.needs === other.needs && session.rootPath === other.rootPath && session.startedAt === other.startedAt &&
    session.lastAt === other.lastAt
})

export const useAgentSessionStore = create<AgentSessionState>((set, get) => ({
  workspaceId: '',
  sessions: [],
  currentId: null,
  panelOpen: false,
  hoveredId: null,
  publish: (workspaceId, sessions, currentId, panelOpen) => {
    const state = get()
    if (state.workspaceId === workspaceId && same(state.sessions, sessions) && state.currentId === currentId && state.panelOpen === panelOpen) return
    set({ workspaceId, sessions: state.workspaceId === workspaceId && same(state.sessions, sessions) ? state.sessions : sessions, currentId, panelOpen })
  },
  hover: id => { if (get().hoveredId !== id) set({ hoveredId: id }) },
}))
