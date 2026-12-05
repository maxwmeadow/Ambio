import type { AgentAccess, DeliveryRequest } from '../../shared/agentDelivery'
import type { ChatMode } from '../../shared/agentChat'

export interface ChatTurnDraft {
  conversationId: string | null
  providerId: string
  text: string
  command?: string
  mode: ChatMode
  selection: string[]
  sheetId: string | null
  codeFitFileIds: string[]
  model?: string
  /** One of the model's thinking levels. */
  thinking?: string
  /** A new conversation started with a team leads it. */
  team?: string
  /** Each team member's own access level, by client. */
  teamAccess?: Record<string, AgentAccess>
}

export interface DeliveryTurnDraft extends Pick<DeliveryRequest, 'codexTransport' | 'codexReview' | 'command' | 'team' | 'teamAccess'> {
  id: string
  note: string
  selection: string[]
  sheetId: string | null
  hostId?: string
  codeFitFileIds?: string[]
  threadId?: string
  mode?: ChatMode
  model?: string
  thinking?: string
  where?: 'here' | 'worktree'
  access?: AgentAccess
}

type Destination = { kind: 'chat'; draft: ChatTurnDraft } | { kind: 'delivery'; draft: DeliveryTurnDraft; afterRun: string; mode: ChatMode }

export type QueuedAgentMessage = Destination & {
  id: string
  threadId: string
  /** Once dispatch starts, retries keep both the request ID and its contents. */
  started?: boolean
  error?: string
}

export function readAgentQueue(key: string): QueuedAgentMessage[] {
  try {
    const items = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(items) ? items.filter(item => item?.id && item.threadId &&
      (item.kind === 'chat' ? item.draft?.conversationId === item.threadId : item.kind === 'delivery' && item.draft?.id === item.id && item.afterRun)) : []
  } catch { return [] }
}
