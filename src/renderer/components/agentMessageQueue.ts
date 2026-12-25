import type { AgentAccess, DeliveryRequest } from '../../shared/agentDelivery'

export interface ChatTurnDraft {
  conversationId: string | null
  providerId: string
  text: string
  /** Sent with /plan. */
  plan: boolean
  /** One of Ambio chat's own commands the message starts with. */
  command?: string
  selection: string[]
  sheetId: string | null
  codeFitFileIds: string[]
  model?: string
  /** One of the model's thinking levels. */
  thinking?: string
  /** This team leads the conversation from this message on. */
  team?: string
  /** Ambio chat alone takes the conversation back from its team with this message. */
  leaveTeam?: true
  /** Each team member's own access level, by client. */
  teamAccess?: Record<string, AgentAccess>
}

export interface DeliveryTurnDraft extends Pick<DeliveryRequest, 'codexTransport' | 'codexReview' | 'command' | 'team' | 'teamAccess' | 'leaveTeam'> {
  id: string
  note: string
  selection: string[]
  sheetId: string | null
  hostId?: string
  codeFitFileIds?: string[]
  threadId?: string
  /** Sent with /plan. */
  plan?: boolean
  model?: string
  thinking?: string
  where?: 'here' | 'worktree'
  access?: AgentAccess
}

type Destination = { kind: 'chat'; draft: ChatTurnDraft } | { kind: 'delivery'; draft: DeliveryTurnDraft; afterRun: string; plan: boolean }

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
