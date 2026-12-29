/** A conversation that ran out of usage and continues when it resets (docs/AGENT_TEAMS_PLAN.md §6.3). */
export interface ResumeEntry {
  id: string
  workspaceId: string
  /** cli: an archd thread; chat: an Ambio chat conversation (threadId is `chat:<id>`); team: a team's lead or task. */
  kind: 'cli' | 'chat' | 'team-lead' | 'team-task'
  threadId: string
  client: string
  clientLabel?: string
  model?: string
  thinking?: string
  access?: string
  /** The known reset, as an ISO time. */
  resetAt?: string
  /** When the schedule looks again. */
  nextCheckAt: number
  attempts: number
  createdAt: number
  failedTurn: string
  /** scheduled: waiting; off: auto-continue is switched off, shown so the person can continue by hand; gave-up: no reset seen in a day. */
  state: 'scheduled' | 'off' | 'gave-up'
  team?: { sessionId: string; taskId?: string }
  lastError?: string
}

export interface ResumeState {
  /** Continue conversations by themselves when their usage resets (Settings → Agents). */
  enabled: boolean
  entries: ResumeEntry[]
}

/** The message that continues a conversation after its usage reset. */
export const RESUME_MESSAGE = 'Continue where you left off. Your previous turn stopped because you ran out of usage; it has reset now.'

export const isResumeMessage = (text: string | undefined) => text === RESUME_MESSAGE
