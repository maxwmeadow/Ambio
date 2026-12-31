/**
 * What happens in a conversation, as committed changes with a per-conversation
 * revision (docs/REMOTE_AND_MOBILE_PLAN.md §7.4, §14.2). The host commits these;
 * the desktop and the phone fold them with `applyChange` (projection.ts) into
 * the same state.
 */
import type { AgentAccess, DeliveryEvent, DeliveryRun, DeliveryUsage } from '../agentDelivery.ts'
import type { ContextReading } from '../agentContext.ts'
import { taskRunning, type BackgroundTask } from '../backgroundTasks.ts'
import type { AgentFailure } from '../agentFailure.ts'
import type { AgentFileTarget } from '../agentFileActivity.ts'
import type { SentAttachment } from './attachments.ts'
import type { Delegation } from '../teamTasks.ts'

/** Who asked for something. Every command and decision records one (plan §14.4). */
export type Principal =
  | { kind: 'desktop' }
  | { kind: 'device'; deviceId: string; name: string }
  | { kind: 'member'; userId: string; deviceId: string; name: string }
  | { kind: 'agent'; client: string }
  | { kind: 'scheduler' }

/** A stable key for a principal: receipts and read state are kept per key. */
export function principalKey(principal: Principal): string {
  switch (principal.kind) {
    case 'desktop': return 'desktop'
    case 'device': return `device:${principal.deviceId}`
    case 'member': return `member:${principal.userId}:${principal.deviceId}`
    case 'agent': return `agent:${principal.client}`
    case 'scheduler': return 'scheduler'
  }
}

/** Ambio chat conversations are named `chat:<id>` in the host, as everywhere else (plan §7.3). */
export const CHAT_CONVERSATION_PREFIX = 'chat:'
export const isChatConversation = (conversationId: string) => conversationId.startsWith(CHAT_CONVERSATION_PREFIX)
/** The id the desktop knows a conversation by: an Ambio chat's own id, without the host's prefix. */
export const deskConversationId = (conversationId: string) => (isChatConversation(conversationId) ? conversationId.slice(CHAT_CONVERSATION_PREFIX.length) : conversationId)

/** What a route will actually be able to do, whatever its access label says (plan §7.7). */
export type EffectiveCapability = 'read-only' | 'edits' | 'commands' | 'full'

/** A delivery event's id as a turn item: its run, and where it falls in the run. */
export const turnItemId = (runKey: string, index: number) => `${runKey.slice(0, 16)}:${index}`

/**
 * A conversation's background tasks as a phone reads them: running ones, or
 * every one with `all`. A task names the step that started it by the phone's
 * turn item id, in the run of the turn that started it.
 */
export function remoteTasks(runs: readonly DeliveryRun[], eventsOf: (key: string) => readonly DeliveryEvent[], all = false): BackgroundTask[] {
  const steps = new Map<string, Map<string, number>>()
  const stepOf = (task: BackgroundTask, holder: DeliveryRun) => {
    const run = runs.find(item => item.messageId === task.origin) ?? holder
    if (!steps.has(run.key)) steps.set(run.key, new Map(eventsOf(run.key).flatMap((event, index) => event.id ? [[event.id, index] as const] : [])))
    const index = steps.get(run.key)!.get(task.step!)
    return index === undefined ? undefined : turnItemId(run.key, index)
  }
  return runs.flatMap(run => (run.tasks ?? []).filter(task => all || taskRunning(task)).map(task => {
    const { step: _step, ...rest } = task
    const step = task.step && stepOf(task, run)
    return step ? { ...rest, step } : rest
  }))
}

export interface TurnItem {
  id: string
  kind: 'text' | 'thinking' | 'tool' | 'error' | 'sent' | 'compacted'
  text: string
  tool?: { name: string; target?: string; input?: string; output?: string; diff?: string; exitCode?: number | null; status?: string }
  /** Its tool's input, output and diff were left out of a page: `conversation.item` reads them. */
  cut?: true
  fileTargets?: AgentFileTarget[]
  failure?: AgentFailure
  /** The agent is signed out; the desktop offers its sign-in there, which only the computer can do. */
  signIn?: boolean
}

/** One thing an agent asks, as archd's permission desk carries it. */
export interface AgentQuestion {
  question: string
  header?: string
  options?: { label: string; description?: string }[]
  multiSelect?: boolean
}

export interface Attention {
  id: string
  kind: 'permission' | 'question' | 'finished' | 'failed' | 'usage-wait' | 'sign-in' | 'proposal' | 'team-task'
  workspaceId: string
  conversationId?: string
  title: string
  detail?: string
  /** The exact request a decision answers, so a decision cannot land on a different one. */
  requestHash?: string
  questions?: AgentQuestion[]
  /** The agent carries on without this answer: what it is about, and what the agent does until it hears. */
  pinned?: { about?: string; meanwhile?: string }
  askedAt: number
  deadline?: number
  /** It belongs to the conversation, not to the turn that raised it, and waits on when that turn ends. */
  standing?: boolean
  /** For a standing request: what an agent could do once it is allowed. A device's limit must cover it. */
  allows?: EffectiveCapability
  /** Another project an agent could read once it is allowed. A device must have that project. */
  reads?: string
}

/** The review a finished turn points at (plan §7.9). */
export interface ReviewRef {
  checkout: string
  fromRevision: string
  toRevision: string
  historyId: string
  architectureChangeIds: string[]
  settling: boolean
}

export type TurnOutcome = DeliveryRun['state'] | 'unknown'

/** Most messages a conversation holds for later. */
export const QUEUE_LIMIT = 5

/** A message waiting for the turn under way to end; the host sends it then, as whoever queued it. */
export interface QueuedMessage {
  id: string
  text: string
  at: number
  by: Principal
  plan?: boolean
  attachments?: SentAttachment[]
  /** Why the host held it instead of sending it, when it could not. */
  held?: string
}

/** Where a conversation stands, for lists and the attention feed. */
/** The team that leads a conversation, as last saved (docs/AGENT_TEAMS_PLAN.md §8). */
export interface ConversationTeam {
  id: string
  name: string
  /** Who leads it now, in words. */
  lead: string
  roles: string[]
  /** Every member's team client id, lead first. */
  clients: string[]
  /**
   * Whether its tasks are under way, when no single agent can take the
   * conversation back. Absent from a computer on an older Ambio, where the
   * conversation stays with its team.
   */
  working?: boolean
}

/** The task a conversation is, for the lead that handed it out. */
export interface ConversationDelegation extends Delegation {
  /** The lead's conversation. */
  leadId: string
  /** The task went on in another conversation, which is the one to list. */
  moved?: boolean
}

export interface ConversationSummary {
  id: string
  workspaceId: string
  title?: string
  /** The agent its next turn runs on; for a team, its lead's. */
  client: string
  /** Null once one agent took the conversation back from its team. */
  team?: ConversationTeam | null
  /** idle: no turn running. starting: committed, the engine not yet confirmed. */
  status: 'idle' | 'starting' | 'running' | 'stopping'
  /** The turn under way; null once it ends (null, not absent, so a patch can clear it). */
  activeTurnId?: string | null
  lastOutcome?: TurnOutcome
  /** When the last turn ended. */
  lastEndedAt?: number
  /** For the reader a list is for: the last turn ended after they last looked. Lists only. */
  unread?: boolean
  /** Its last change, so a reader of it can tell that it missed some. Lists only. */
  rev?: number
  /** Permission requests and questions waiting on a person. */
  waiting?: number
  /** How many of those the agent carries on without (Attention.pinned). */
  pinned?: number
  /** For a team's lead: those waiting in its tasks' own conversations (docs/AGENT_TEAMS_PLAN.md §7.1). */
  teamWaiting?: number
  /** The session that started this one (src/shared/agentSessions.ts). Lists only. */
  parentId?: string
  /** A team handed it out: it belongs under its lead, and is not a session of its own. Lists only. */
  delegation?: ConversationDelegation
  /** Messages waiting for the turn under way to end, oldest first (the host sends them). */
  queued?: QueuedMessage[]
  /** How full the agent's context window is, for a client that says. */
  context?: ContextReading
  createdAt: number
  updatedAt: number
}

export type ConversationChange =
  | { kind: 'conversation.created'; summary: ConversationSummary }
  | { kind: 'conversation.updated'; patch: Partial<Omit<ConversationSummary, 'id' | 'workspaceId'>> }
  | {
    kind: 'turn.started'; turnId: string; at: number; by: Principal; commandId: string
    /** plan: sent with /plan, so the agent plans without changing files. attachments: what the message carried, without paths. */
    request: { text: string; plan: boolean; attachments?: SentAttachment[] }
    route: { client: string; transport?: string }; model?: string; thinking?: string; access?: AgentAccess
    effective: EffectiveCapability; where?: 'here' | 'worktree'
  }
  /** The agent started, in this folder: the project's own root, or the turn's worktree. */
  | { kind: 'turn.launched'; turnId: string; rootPath: string }
  /** An item was created or updated; it replaces any earlier item with the same id. */
  | { kind: 'item.settled'; turnId: string; item: TurnItem }
  | { kind: 'attention.opened'; attention: Attention }
  | { kind: 'attention.closed'; id: string; outcome: 'allowed' | 'denied' | 'answered' | 'expired' | 'cancelled'; by?: Principal; delivered: boolean }
  | {
    kind: 'turn.ended'; turnId: string; at: number; outcome: TurnOutcome
    answer?: string; usage?: DeliveryUsage; evidence?: ReviewRef
    /** Why it failed or did not start, as one shape for every client. */
    failure?: AgentFailure
    /** Why the outcome is what it is, when the host had to infer it (for example after a restart). */
    detail?: string
  }

/** A change as committed: its conversation and its place in that conversation. */
export interface CommittedChange {
  conversationId: string
  rev: number
  at: number
  change: ConversationChange
}
