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
  /** The row under the pointer: its agent's pointer stands out on the map. */
  hoveredId: string | null
  /** Sessions whose own sessions are folded away in the list. */
  folded: ReadonlySet<string>
  /** Leads whose team's tasks are unfolded in the list. */
  openTeams: ReadonlySet<string>
  /** Deletes a conversation; the panel supplies it. */
  remove: ((id: string) => Promise<void>) | null
  /** Stops a conversation's turn; the panel supplies it. */
  stop: ((id: string) => Promise<void>) | null
  publish: (workspaceId: string, sessions: SessionInput[], currentId: string | null, panelOpen: boolean, locked: boolean) => void
  hover: (id: string | null) => void
  toggleFolded: (id: string) => void
  toggleTeam: (id: string) => void
}

const same = (a: SessionInput[], b: SessionInput[]) => a.length === b.length && a.every((session, index) => {
  const other = b[index]
  return other && session.id === other.id && session.title === other.title && session.agent === other.agent &&
    session.working === other.working && session.starting === other.starting && session.failed === other.failed && session.unread === other.unread &&
    session.needs === other.needs && session.questions === other.questions && session.asking === other.asking && session.settling === other.settling && session.rootPath === other.rootPath &&
    session.startedAt === other.startedAt && session.lastAt === other.lastAt && session.parentId === other.parentId &&
    (session.team === other.team || JSON.stringify(session.team) === JSON.stringify(other.team))
})

/**
 * Opening a delegation shows where it sits: its lead's tasks unfold, and so
 * does everything folded above it. Only as it opens, so the person can fold
 * them again.
 */
function reveal(state: Pick<AgentSessionState, 'folded' | 'openTeams'>, sessions: readonly SessionInput[], id: string | null) {
  const lead = id === null ? undefined : sessions.find(session => session.team?.some(task => task.rowId === id))
  if (!lead) return {}
  const folded = new Set(state.folded)
  for (let at: SessionInput | undefined = lead, steps = 0; at && steps < sessions.length; steps++) {
    folded.delete(at.id)
    const parent: string | undefined = at.parentId
    at = parent ? sessions.find(session => session.id === parent) : undefined
  }
  return { folded, openTeams: new Set(state.openTeams).add(lead.id) }
}

export const useAgentSessionStore = create<AgentSessionState>((set, get) => ({
  workspaceId: '',
  sessions: [],
  currentId: null,
  panelOpen: false,
  locked: false,
  hoveredId: null,
  folded: new Set(),
  openTeams: new Set(),
  remove: null,
  stop: null,
  publish: (workspaceId, sessions, currentId, panelOpen, locked) => {
    const state = get()
    const unchanged = state.workspaceId === workspaceId && same(state.sessions, sessions)
    if (unchanged && state.currentId === currentId && state.panelOpen === panelOpen && state.locked === locked) return
    set({ workspaceId, sessions: unchanged ? state.sessions : sessions, currentId, panelOpen, locked, ...(state.currentId !== currentId ? reveal(state, sessions, currentId) : {}) })
  },
  hover: id => { if (get().hoveredId !== id) set({ hoveredId: id }) },
  toggleFolded: id => {
    const folded = new Set(get().folded)
    if (!folded.delete(id)) folded.add(id)
    set({ folded })
  },
  toggleTeam: id => {
    const openTeams = new Set(get().openTeams)
    if (!openTeams.delete(id)) openTeams.add(id)
    set({ openTeams })
  },
}))
