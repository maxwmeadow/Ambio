/**
 * Folding committed changes into a conversation's state. The phone and the
 * desktop fold with this; the host's store keeps the same state in tables and
 * its tests check that a snapshot equals this fold (plan §7.4).
 */
import type { AgentAccess } from '../agentDelivery.ts'
import type { Attention, CommittedChange, ConversationChange, ConversationSummary, EffectiveCapability, Principal, TurnItem } from './changes.ts'

export interface TurnState {
  id: string
  at: number
  by: Principal
  commandId: string
  request: Extract<ConversationChange, { kind: 'turn.started' }>['request']
  route: { client: string; transport?: string }
  model?: string
  thinking?: string
  access?: AgentAccess
  effective: EffectiveCapability
  where?: 'here' | 'worktree'
  /** Where the agent works, once it has started (turn.launched); its paths are shown relative to it. */
  rootPath?: string
  items: TurnItem[]
  ended?: Omit<Extract<ConversationChange, { kind: 'turn.ended' }>, 'kind' | 'turnId'>
}

export interface ConversationState {
  summary: ConversationSummary
  /** The last change folded in. */
  rev: number
  turns: TurnState[]
  /** Attention still waiting for an answer. */
  attention: Attention[]
}

/** Folds one committed change. Changes must arrive in rev order; a repeated rev is ignored. */
export function applyChange(state: ConversationState | undefined, committed: CommittedChange): ConversationState | undefined {
  const { change, rev } = committed
  if (change.kind === 'conversation.created') {
    if (state) return state.rev >= rev ? state : { ...state, rev }
    return { summary: change.summary, rev, turns: [], attention: [] }
  }
  if (!state) throw new Error(`Change ${rev} for ${committed.conversationId} before the conversation was created`)
  if (rev <= state.rev) return state
  if (rev !== state.rev + 1) throw new Error(`Gap in ${committed.conversationId}: rev ${rev} after ${state.rev}`)
  return { ...foldChange(state, change, committed.at), rev }
}

function foldChange(state: ConversationState, change: ConversationChange, at: number): ConversationState {
  switch (change.kind) {
    case 'conversation.created':
      return state
    case 'conversation.updated':
      return { ...state, summary: { ...state.summary, ...change.patch, updatedAt: at } }
    case 'turn.started': {
      const { kind: _kind, turnId, ...rest } = change
      return { ...state, turns: [...state.turns, { id: turnId, ...rest, items: [] }] }
    }
    case 'turn.launched':
      return { ...state, turns: state.turns.map(turn => (turn.id === change.turnId ? { ...turn, rootPath: change.rootPath } : turn)) }
    case 'item.settled':
      return {
        ...state,
        turns: state.turns.map(turn => {
          if (turn.id !== change.turnId) return turn
          const index = turn.items.findIndex(item => item.id === change.item.id)
          const items = index < 0 ? [...turn.items, change.item] : turn.items.map((item, i) => (i === index ? change.item : item))
          return { ...turn, items }
        }),
      }
    case 'attention.opened':
      return { ...state, attention: [...state.attention.filter(item => item.id !== change.attention.id), change.attention] }
    case 'attention.closed':
      return { ...state, attention: state.attention.filter(item => item.id !== change.id) }
    case 'turn.ended': {
      const { kind: _kind, turnId, ...ended } = change
      return { ...state, turns: state.turns.map(turn => (turn.id === turnId ? { ...turn, ended } : turn)) }
    }
  }
}

/** Folds a list of committed changes, in order. */
export function foldChanges(changes: CommittedChange[], state?: ConversationState): ConversationState | undefined {
  return changes.reduce<ConversationState | undefined>((current, change) => applyChange(current, change), state)
}
