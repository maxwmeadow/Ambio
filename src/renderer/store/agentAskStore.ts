import { create } from 'zustand'
import { agentIdentity } from '../canvas/agentCursors.ts'
import type { InterruptionAction } from '../../shared/interruptions.ts'
import { decideAgentPermission, type AgentPermissionRequest } from './agentPermissionStore.ts'
import { useConversationPreferences } from './conversationPreferences.ts'

/**
 * Agents that are stopped until the person answers, and where each is asked.
 *
 * Every such request is the same thing, whatever it is about: a command to
 * allow, a question, a value to change in the running program, an approval in
 * Ambio's own chat. It is asked on the agent's cursor while that cursor is on
 * the map in front, and as a "needs you" notice when it is not (another
 * branch's map, the code in front). It is always in the conversation too.
 *
 * The agent panel publishes the asks, since it knows whose conversation each
 * belongs to. The cursor layer publishes which ones it is showing.
 */
export interface AgentAsk {
  id: string
  workspaceId: string
  agent: string
  /** The conversation asking, by its row in the Sessions list. */
  rowId?: string
  conversation?: string
  /** The checkout it works in: its cursor is on that branch's map. */
  rootPath?: string
  /** What the permission desk holds. Without it, only the conversation can answer. */
  request?: AgentPermissionRequest
}

interface AgentAskState {
  asks: AgentAsk[]
  /** The asks a cursor on the Floor is showing right now. */
  onCursor: ReadonlySet<string>
  publish: (asks: AgentAsk[]) => void
  showOnCursor: (ids: string[]) => void
}

export const useAgentAskStore = create<AgentAskState>((set, get) => ({
  asks: [],
  onCursor: new Set(),
  publish: asks => {
    const now = get().asks
    if (asks.length === now.length && asks.every((ask, i) => ask.request === now[i].request && ask.id === now[i].id && ask.agent === now[i].agent
      && ask.rowId === now[i].rowId && ask.conversation === now[i].conversation && ask.rootPath === now[i].rootPath)) return
    set({ asks })
  },
  showOnCursor: ids => {
    const now = get().onCursor
    if (ids.length !== now.size || ids.some(id => !now.has(id))) set({ onCursor: new Set(ids) })
  },
}))

/** Every waiting request with whose it is, including one no conversation has claimed yet. */
export function allAsks(asks: readonly AgentAsk[], requests: readonly AgentPermissionRequest[]): AgentAsk[] {
  const waiting = new Set(requests.map(request => request.id))
  const claimed = new Set(asks.map(ask => ask.id))
  return [...asks.filter(ask => !ask.request || waiting.has(ask.id)),
    ...requests.filter(request => !claimed.has(request.id)).map(request => ({ id: request.id, workspaceId: request.workspaceId, agent: request.hostId, request }))]
}

/** What it asks, in its own words, and the command or path behind it. */
export function askWords({ request }: AgentAsk): { text: string; code?: string } {
  if (!request) return { text: 'It needs your answer to go on' }
  const [only, more] = request.questions ?? []
  if (only) return { text: more ? `${only.question} (and ${request.questions!.length - 1} more)` : only.question }
  const detail = request.detail?.trim()
  return { text: request.title, ...(detail && !request.title.includes(detail) ? { code: detail } : {}) }
}

export const askingAgent = (ask: AgentAsk) => agentIdentity(ask.agent).name

export function openAsk(ask: AgentAsk): void {
  // The panel opens for a requested conversation by itself (Toolbar).
  if (ask.rowId) useConversationPreferences.setState({ requested: { workspaceId: ask.workspaceId, threadId: ask.rowId } })
  else window.dispatchEvent(new Event('ambio:open-agent-dispatch'))
}

/** The most choices answered in place; more, or several questions, need the conversation. */
const QUICK_CHOICES = 3

/** The answers offered in place, the same on a cursor and in a notice. */
export function askActions(ask: AgentAsk): InterruptionAction[] {
  const { request } = ask
  if (!request) return [{ label: 'Open', primary: true, run: () => openAsk(ask) }]
  const deny = (label: string) => ({ label, run: () => decideAgentPermission(request, 'deny') })
  const { questions } = request
  if (!questions?.length) return [{ label: 'Allow', primary: true, run: () => decideAgentPermission(request, 'allow') }, deny('Don’t allow')]
  const [only] = questions
  const choices = questions.length === 1 && !only.multiSelect ? only.options ?? [] : []
  if (!choices.length || choices.length > QUICK_CHOICES) return [{ label: 'Answer', primary: true, run: () => openAsk(ask) }, deny('Skip')]
  return [...choices.map(({ label }) => ({ label, run: () => decideAgentPermission(request, 'answer', { [only.question]: label }) })), deny('Skip')]
}
