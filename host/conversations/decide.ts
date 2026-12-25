/**
 * What each command and report does to a conversation, decided from current
 * state without I/O (docs/REMOTE_AND_MOBILE_PLAN.md §7.3). The service commits
 * the result in one transaction; the effect worker carries out the effects and
 * reports back, and those reports come through here too, so every step of a
 * turn is a recorded change.
 */
import { CHAT_DELIVERY, type AgentAccess } from '../../src/shared/agentDelivery.ts'
import { failureFrom, type AgentFailure } from '../../src/shared/agentFailure.ts'
import type { DeliveryUsage } from '../../src/shared/agentDelivery.ts'
import type { ContextReading } from '../../src/shared/agentContext.ts'
import { characters, MESSAGE_LIMIT } from '../../src/shared/messageLimits.ts'
import { QUEUE_LIMIT, type Attention, type ConversationChange, type ConversationSummary, type ConversationTeam, type EffectiveCapability, type Principal, type TurnItem, type TurnOutcome } from '../../src/shared/remote/changes.ts'
import type { SentAttachment } from '../../src/shared/remote/attachments.ts'
import { route } from '../../src/shared/remote/routes.ts'
import type { ErrorCode } from '../../src/shared/remote/protocol.ts'
import type { Attachment } from '../../src/shared/attachments.ts'
import type { CommandCall } from '../../src/shared/agentCommands.ts'
import type { EffectKind, OutboxEffect } from '../store/hostStore.ts'

/** What a principal can ask for. */
export type HostCommand =
  | {
    op: 'send'; workspaceId: string
    /** Absent: start a new conversation. */
    conversationId?: string
    text: string; client: string
    /** Sent with /plan: the agent plans without changing files. */
    plan?: boolean
    model?: string; thinking?: string; access?: AgentAccess
    /** What the route will actually be able to do; the gateway checks it against the principal's ceiling. */
    effective: EffectiveCapability
    where?: 'here' | 'worktree'
    /** Photos and files the host keeps for this message (host/remote/uploads.ts). */
    attachments?: Attachment[]
    /** The agent command the text starts with, as the desktop sends one (src/shared/agentCommands.ts). */
    command?: CommandCall
    /** The queued message this send is, which leaves the queue as the turn starts. */
    fromQueue?: string
    /** This team leads the conversation from this message on (docs/AGENT_TEAMS_PLAN.md); `client` is its lead's. */
    team?: string
    /** One agent takes the conversation back from its team, from this message on. */
    leaveTeam?: true
    /** Each team member's level, by its team client id. */
    teamAccess?: Record<string, AgentAccess>
    /** Ambio chat: the connection to start on when no model names one. */
    connection?: string
  }
  | { op: 'stop'; conversationId: string }
  /** A message into the turn under way, for agents that take one while they work. */
  | { op: 'steer'; conversationId: string; text: string }
  /** A message for when the turn under way ends. */
  | { op: 'queue'; conversationId: string; text: string; plan?: boolean; attachments?: SentAttachment[] }
  /** Takes a message off the queue; with `hold`, keeps it and says why it was not sent. */
  | { op: 'unqueue'; conversationId: string; queueId: string; hold?: string }
  | { op: 'decide'; conversationId: string; attentionId: string; allow: boolean; requestHash?: string }
  | { op: 'answer'; conversationId: string; attentionId: string; answers: Record<string, string> }

/** Every command op, checked against HostCommand at compile time; the authorization table must cover each. */
export const COMMAND_OPS = ['send', 'stop', 'decide', 'answer', 'steer', 'queue', 'unqueue'] as const satisfies readonly HostCommand['op'][]
type MissingOp = Exclude<HostCommand['op'], (typeof COMMAND_OPS)[number]>
export const commandOpsComplete: MissingOp extends never ? true : never = true

/** What an engine reports about a turn it is running. Ingest turns engine output into these. */
export type EngineReport =
  | { kind: 'engine.started'; conversationId: string; turnId: string }
  /**
   * A turn the host did not start (the desktop's composer, a team, a resume):
   * ingested as it is, creating its conversation when the host has none.
   */
  | {
    kind: 'engine.observed'; conversationId: string; workspaceId: string; turnId: string
    at: number; by: Principal; client: string; request: { text: string; plan: boolean }
    model?: string; thinking?: string; access?: AgentAccess; effective: EffectiveCapability
    title?: string; rootPath?: string
    /** Whether the agent is still at work; an ended turn is followed by its engine.ended. */
    running: boolean
  }
  | { kind: 'engine.item'; conversationId: string; turnId: string; item: TurnItem }
  | { kind: 'engine.attention'; conversationId: string; attention: Attention }
  /** The conversation's name, as the desktop keeps it. */
  | { kind: 'engine.titled'; conversationId: string; title: string }
  /** The team that leads the conversation, as the computer's team engine keeps it; null once one agent took it back. */
  | { kind: 'engine.teamed'; conversationId: string; team: ConversationTeam | null }
  /** How full the agent's context window is. */
  | { kind: 'engine.context'; conversationId: string; context: ContextReading }
  | { kind: 'engine.attention-closed'; conversationId: string; attentionId: string; outcome: 'allowed' | 'denied' | 'answered' | 'expired' | 'cancelled' }
  | {
    kind: 'engine.ended'; conversationId: string; turnId: string; outcome: TurnOutcome
    answer?: string; failure?: AgentFailure; usage?: DeliveryUsage; detail?: string
  }

/** How an effect went. `unknown`: it may have happened (an engine may have received the request). */
export type EffectOutcome =
  | { status: 'done'; result?: unknown }
  | { status: 'failed'; error: string }
  | { status: 'unknown'; detail: string }

/** What a conversation looks like to the decider. */
export interface DecisionState {
  summary: ConversationSummary
  attention: Attention[]
  /** The turn a report names, when it names one: whether the store has it, and whether it ended. */
  turn?: { id: string; ended: boolean }
  /** The stored item an engine.item report would replace, so an unchanged one commits nothing. */
  item?: TurnItem
}

export interface EffectIntent {
  kind: EffectKind
  input: EffectInput
  /** Unique for the effect's purpose, so committing the same intent twice queues it once. */
  idempotencyKey: string
}

/** Every effect knows its conversation and turn. */
export interface EffectInput {
  workspaceId: string
  conversationId: string
  turnId?: string
  [key: string]: unknown
}

export interface Decision {
  /** Set when a command opens a new conversation. */
  conversationId?: string
  changes: ConversationChange[]
  effects: EffectIntent[]
  result?: unknown
  error?: { code: ErrorCode; message: string; outcome: 'rejected' | 'conflict' }
}

export interface DecideContext {
  now: number
  newId: (prefix: string) => string
  by: Principal
  /** The command's own id, recorded on the turn it starts. */
  commandId: string
}

const refuse = (code: ErrorCode, message: string, outcome: 'rejected' | 'conflict' = 'rejected'): Decision =>
  ({ changes: [], effects: [], error: { code, message, outcome } })

const ended = (turnId: string, now: number, outcome: TurnOutcome, extra: Partial<Extract<ConversationChange, { kind: 'turn.ended' }>> = {}, attention: Attention[] = []): ConversationChange[] => [
  ...attention.filter(item => !item.standing).map(item => ({ kind: 'attention.closed' as const, id: item.id, outcome: 'cancelled' as const, delivered: true })),
  { kind: 'turn.ended', turnId, at: now, outcome, ...extra },
  { kind: 'conversation.updated', patch: { status: 'idle', activeTurnId: null, lastOutcome: outcome, lastEndedAt: now } },
]

export function decideCommand(state: DecisionState | undefined, command: HostCommand, ctx: DecideContext): Decision {
  return withWaiting(state, commandDecision(state, command, ctx))
}

export function decideReport(state: DecisionState | undefined, report: EngineReport, now: number): Decision {
  return withWaiting(state, reportDecision(state, report, now))
}

export function decideEffect(state: DecisionState | undefined, effect: OutboxEffect, outcome: EffectOutcome | { status: 'retired' }, now: number): Decision {
  return withWaiting(state, effectDecision(state, effect, outcome, now))
}

/**
 * The summary counts the requests waiting on a person (permissions and
 * questions), as a committed patch, so a list can show "Needs you" without
 * opening the conversation and every client folds the same count.
 */
function withWaiting(state: DecisionState | undefined, decision: Decision): Decision {
  if (decision.error || !decision.changes.some(change => change.kind === 'attention.opened' || change.kind === 'attention.closed')) return decision
  const open = new Map((state?.attention ?? []).map(item => [item.id, item]))
  for (const change of decision.changes) {
    if (change.kind === 'attention.opened') open.set(change.attention.id, change.attention)
    else if (change.kind === 'attention.closed') open.delete(change.id)
  }
  const asked = [...open.values()].filter(item => item.kind === 'permission' || item.kind === 'question')
  const waiting = asked.length, pinned = asked.filter(item => item.pinned).length
  const before = state?.summary.pinned ?? 0
  if (waiting === (state?.summary.waiting ?? 0) && pinned === before) return decision
  return { ...decision, changes: [...decision.changes, { kind: 'conversation.updated', patch: { waiting, ...(pinned || before ? { pinned } : {}) } }] }
}

function commandDecision(state: DecisionState | undefined, command: HostCommand, ctx: DecideContext): Decision {
  switch (command.op) {
    case 'send': {
      if (!command.text.trim()) return refuse('invalid', 'The message is empty')
      if (command.conversationId && !state) return refuse('not-found', 'No such conversation')
      if (state && state.summary.workspaceId !== command.workspaceId) return refuse('invalid', 'The conversation belongs to another project')
      if (state && state.summary.status !== 'idle') return refuse('conflict', 'A turn is already under way in this conversation', 'conflict')
      if (command.fromQueue && !state?.summary.queued?.some(item => item.id === command.fromQueue)) return refuse('conflict', 'That message has left the queue', 'conflict')
      // A team's lead takes the conversation over from the agent it was with, and one agent takes it back.
      if (state && state.summary.client !== command.client && !command.team && !command.leaveTeam) return refuse('invalid', 'A conversation continues with the agent it started with')
      // Ambio chat sends through AgentChat: RemoteCommands hands it to the chat engine, never here.
      if (command.client === CHAT_DELIVERY) return refuse('unavailable', 'Ambio chat sends through its own engine')
      const conversationId = state?.summary.id ?? ctx.newId('conv')
      // A conversation is named by its first turn, as archd names a thread by its first message.
      const turnId = state ? ctx.newId('turn') : conversationId
      const changes: ConversationChange[] = []
      if (!state) {
        changes.push({
          kind: 'conversation.created',
          summary: { id: conversationId, workspaceId: command.workspaceId, client: command.client, status: 'idle', activeTurnId: null, createdAt: ctx.now, updatedAt: ctx.now },
        })
      }
      changes.push(
        {
          kind: 'turn.started', turnId, at: ctx.now, by: ctx.by, commandId: ctx.commandId,
          request: { text: command.text, plan: !!command.plan, ...(command.attachments?.length ? { attachments: command.attachments.map(({ kind, label }) => ({ kind: kind === 'image' ? 'image' as const : 'file' as const, label })) } : {}) },
          route: { client: command.client },
          ...(command.model ? { model: command.model } : {}), ...(command.thinking ? { thinking: command.thinking } : {}),
          ...(command.access ? { access: command.access } : {}), effective: command.effective, ...(command.where ? { where: command.where } : {}),
        },
        { kind: 'conversation.updated', patch: { status: 'starting', activeTurnId: turnId, ...(state && state.summary.client !== command.client ? { client: command.client } : {}), ...(command.fromQueue ? { queued: state!.summary.queued!.filter(item => item.id !== command.fromQueue) } : {}) } },
      )
      const input: EffectInput = {
        workspaceId: command.workspaceId, conversationId, turnId, text: command.text, plan: !!command.plan, client: command.client,
        model: command.model, thinking: command.thinking, access: command.access, where: command.where,
        ...(command.attachments?.length ? { attachments: command.attachments } : {}),
        ...(command.command ? { command: command.command } : {}),
        ...(command.team ? { team: command.team, teamAccess: command.teamAccess ?? {} } : command.leaveTeam ? { leaveTeam: true } : {}),
      }
      return {
        conversationId, changes,
        effects: [{ kind: 'save-work-order', input, idempotencyKey: `${turnId}:save-work-order` }],
        result: { conversationId, turnId },
      }
    }
    case 'stop': {
      if (!state) return refuse('not-found', 'No such conversation')
      const turnId = state.summary.activeTurnId
      if (!turnId || state.summary.status === 'idle') return refuse('conflict', 'Nothing is running in this conversation', 'conflict')
      if (state.summary.status === 'stopping') return { changes: [], effects: [], result: { turnId } }
      return {
        changes: [{ kind: 'conversation.updated', patch: { status: 'stopping' } }],
        effects: [{ kind: 'stop', input: { workspaceId: state.summary.workspaceId, conversationId: state.summary.id, turnId }, idempotencyKey: `${turnId}:stop` }],
        result: { turnId },
      }
    }
    case 'steer': {
      if (!state) return refuse('not-found', 'No such conversation')
      const text = command.text.trim()
      if (!text || text.length > MESSAGE_LIMIT) return refuse('invalid', `Enter a message of up to ${characters(MESSAGE_LIMIT)}`)
      const turnId = state.summary.activeTurnId
      if (state.summary.status !== 'running' || !turnId) return refuse('conflict', 'The agent is not working now; send the message instead', 'conflict')
      if (!route(state.summary.client)?.canSteer) return refuse('invalid', 'This agent takes no messages while it works; queue it instead')
      return {
        changes: [],
        effects: [{ kind: 'steer', input: { workspaceId: state.summary.workspaceId, conversationId: state.summary.id, turnId, text }, idempotencyKey: `${ctx.commandId}:steer` }],
        result: { turnId },
      }
    }
    case 'queue': {
      if (!state) return refuse('not-found', 'No such conversation')
      if (!command.text.trim()) return refuse('invalid', 'The message is empty')
      if (state.summary.status === 'idle') return refuse('conflict', 'Nothing is running; send the message instead', 'conflict')
      const queued = state.summary.queued ?? []
      if (queued.length >= QUEUE_LIMIT) return refuse('conflict', `A conversation holds up to ${QUEUE_LIMIT} messages for later`, 'conflict')
      const id = ctx.newId('queued')
      const item = {
        id, text: command.text, at: ctx.now, by: ctx.by,
        ...(command.plan ? { plan: true } : {}), ...(command.attachments?.length ? { attachments: command.attachments } : {}),
      }
      return { changes: [{ kind: 'conversation.updated', patch: { queued: [...queued, item] } }], effects: [], result: { queueId: id } }
    }
    case 'unqueue': {
      if (!state) return refuse('not-found', 'No such conversation')
      const queued = state.summary.queued ?? []
      if (!queued.some(item => item.id === command.queueId)) return refuse('conflict', 'That message has left the queue', 'conflict')
      const next = command.hold !== undefined
        ? queued.map(item => (item.id === command.queueId ? { ...item, held: command.hold } : item))
        : queued.filter(item => item.id !== command.queueId)
      return { changes: [{ kind: 'conversation.updated', patch: { queued: next } }], effects: [], result: {} }
    }
    case 'decide':
    case 'answer': {
      if (!state) return refuse('not-found', 'No such conversation')
      const attention = state.attention.find(item => item.id === command.attentionId)
      // The first answer wins; a later one, or one for a request already ended, is a conflict.
      if (!attention) return refuse('conflict', 'That request has already been answered or has ended', 'conflict')
      const isQuestion = attention.kind === 'question'
      if (attention.kind !== 'permission' && !isQuestion) return refuse('invalid', 'That item takes no decision')
      if (command.op === 'decide' && isQuestion) return refuse('invalid', 'A question takes an answer, not a decision')
      if (command.op === 'answer' && !isQuestion) return refuse('invalid', 'A permission request takes a decision, not an answer')
      if (command.op === 'decide' && attention.requestHash && command.requestHash !== attention.requestHash) {
        return refuse('conflict', 'The request changed since it was shown', 'conflict')
      }
      const outcome = command.op === 'answer' ? 'answered' as const : command.allow ? 'allowed' as const : 'denied' as const
      const decision = command.op === 'answer' ? { answers: command.answers } : { allow: command.allow }
      return {
        // Recorded here; `delivered` stays false until the engine has it (the effect's result).
        changes: [{ kind: 'attention.closed', id: attention.id, outcome, by: ctx.by, delivered: false }],
        effects: [{
          kind: 'decide',
          input: { workspaceId: state.summary.workspaceId, conversationId: state.summary.id, turnId: state.summary.activeTurnId ?? undefined, attentionId: attention.id, by: ctx.by, ...(attention.standing ? { standing: true } : {}), ...decision },
          idempotencyKey: `${attention.id}:decide`,
        }],
        result: { outcome },
      }
    }
  }
}

function reportDecision(state: DecisionState | undefined, report: EngineReport, now: number): Decision {
  if (report.kind === 'engine.observed') return observed(state, report)
  if (!state) return refuse('not-found', 'No such conversation')
  const { summary } = state
  const current = (turnId: string) => summary.activeTurnId === turnId && summary.status !== 'idle'
  switch (report.kind) {
    case 'engine.started':
      return { changes: current(report.turnId) && summary.status === 'starting' ? [{ kind: 'conversation.updated', patch: { status: 'running' } }] : [], effects: [] }
    case 'engine.item':
      // Late output from a turn that already ended is still the turn's output; output for no turn the host has is dropped.
      if (!state.turn || (state.item && sameItem(state.item, report.item))) return { changes: [], effects: [] }
      return { changes: [{ kind: 'item.settled', turnId: report.turnId, item: report.item }], effects: [] }
    case 'engine.titled':
      return { changes: summary.title === report.title ? [] : [{ kind: 'conversation.updated', patch: { title: report.title } }], effects: [] }
    case 'engine.teamed':
      return { changes: JSON.stringify(summary.team ?? null) === JSON.stringify(report.team) ? [] : [{ kind: 'conversation.updated', patch: { team: report.team } }], effects: [] }
    case 'engine.context':
      return { changes: JSON.stringify(summary.context) === JSON.stringify(report.context) ? [] : [{ kind: 'conversation.updated', patch: { context: report.context } }], effects: [] }
    case 'engine.attention':
      if (!report.attention.standing && (!summary.activeTurnId || summary.status === 'idle')) return { changes: [], effects: [] }
      return { changes: [{ kind: 'attention.opened', attention: report.attention }], effects: [] }
    case 'engine.attention-closed':
      if (!state.attention.some(item => item.id === report.attentionId)) return { changes: [], effects: [] }
      return { changes: [{ kind: 'attention.closed', id: report.attentionId, outcome: report.outcome, delivered: true }], effects: [] }
    case 'engine.ended': {
      const { kind: _kind, conversationId: _conversationId, turnId, outcome, ...extra } = report
      if (current(turnId)) return { changes: ended(turnId, now, outcome, extra, state.attention), effects: [] }
      // A turn that is no longer the conversation's current one (a later turn started
      // beside it) still ends; the conversation's standing belongs to the later turn.
      if (state.turn && !state.turn.ended) return { changes: [{ kind: 'turn.ended', turnId, at: now, outcome, ...extra }], effects: [] }
      return { changes: [], effects: [] }
    }
  }
}

/** Items are compared as stored JSON, so a report that changes nothing commits nothing. */
const sameItem = (a: TurnItem, b: TurnItem) => JSON.stringify(a) === JSON.stringify(b)

function observed(state: DecisionState | undefined, report: Extract<EngineReport, { kind: 'engine.observed' }>): Decision {
  // Seen before: ingest is idempotent, so a restart or a repeated read changes nothing.
  if (state?.turn) return { changes: [], effects: [] }
  const changes: ConversationChange[] = []
  if (!state) {
    changes.push({
      kind: 'conversation.created',
      summary: {
        id: report.conversationId, workspaceId: report.workspaceId, client: report.client, status: 'idle', activeTurnId: null,
        ...(report.title ? { title: report.title } : {}), createdAt: report.at, updatedAt: report.at,
      },
    })
  }
  changes.push({
    kind: 'turn.started', turnId: report.turnId, at: report.at, by: report.by, commandId: report.turnId,
    request: report.request, route: { client: report.client },
    ...(report.model ? { model: report.model } : {}), ...(report.thinking ? { thinking: report.thinking } : {}),
    ...(report.access ? { access: report.access } : {}), effective: report.effective,
  })
  if (report.rootPath) changes.push({ kind: 'turn.launched', turnId: report.turnId, rootPath: report.rootPath })
  const patch: Extract<ConversationChange, { kind: 'conversation.updated' }>['patch'] = {}
  // The conversation continues with the agent this turn ran on, which the desktop may have changed.
  if (state && state.summary.client !== report.client) patch.client = report.client
  // An ended turn that is not newer than the one under way leaves the conversation's standing alone.
  if (report.running) Object.assign(patch, { status: 'running', activeTurnId: report.turnId })
  else if (!state || state.summary.status === 'idle') Object.assign(patch, { status: 'running', activeTurnId: report.turnId })
  if (Object.keys(patch).length) changes.push({ kind: 'conversation.updated', patch })
  return { conversationId: report.conversationId, changes, effects: [] }
}

/** What follows when an effect finishes, fails, or is retired after a restart. */
function effectDecision(state: DecisionState | undefined, effect: OutboxEffect, outcome: EffectOutcome | { status: 'retired' }, now: number): Decision {
  if (!state) return { changes: [], effects: [] }
  const { summary } = state
  const input = effect.input as EffectInput
  const turnId = input.turnId
  const active = !!turnId && summary.activeTurnId === turnId && summary.status !== 'idle'
  // A turn that did not start says why as its failure; any other end Ambio inferred says it as detail.
  const fail = (result: TurnOutcome, detail: string) => {
    if (!active) return []
    const failure = result === 'launch-failed' ? failureFrom(detail, now) : undefined
    return ended(turnId!, now, result, failure ? { failure } : { detail }, state.attention)
  }
  // The folder the agent works in, which the launch reports.
  const launched = (result: unknown): ConversationChange[] => {
    const rootPath = (result as { rootPath?: unknown } | undefined)?.rootPath
    return active && typeof rootPath === 'string' && rootPath ? [{ kind: 'turn.launched', turnId: turnId!, rootPath }] : []
  }
  switch (effect.kind) {
    case 'save-work-order':
    case 'prepare-checkout': {
      if (!active) return { changes: [], effects: [] }
      if (outcome.status === 'retired') return { changes: [], effects: [] }
      if (outcome.status !== 'done') return { changes: fail('launch-failed', outcome.status === 'failed' ? outcome.error : outcome.detail), effects: [] }
      // Stopped before the agent was started: it never starts.
      if (summary.status === 'stopping') return { changes: fail('stopped', 'Stopped before the agent started'), effects: [] }
      return {
        changes: [],
        effects: [{ kind: 'launch', input: { ...input, prepared: outcome.result }, idempotencyKey: `${turnId}:launch` }],
      }
    }
    case 'launch': {
      if (!active) return { changes: [], effects: [] }
      if (outcome.status === 'done') {
        return { changes: [...launched(outcome.result), ...(summary.status === 'starting' ? [{ kind: 'conversation.updated' as const, patch: { status: 'running' as const } }] : [])], effects: [] }
      }
      if (outcome.status === 'failed') return { changes: fail('launch-failed', outcome.error), effects: [] }
      // The agent may have received the request. Never send it again (plan §7.3).
      const detail = outcome.status === 'unknown' ? outcome.detail : 'Ambio restarted while starting the agent. It may have received the request; check before sending it again.'
      return { changes: fail('unknown', detail), effects: [] }
    }
    case 'steer': {
      // The agent's own record of the message arrives with the run's items; a message that never reached it says so.
      if (outcome.status === 'done' || !turnId) return { changes: [], effects: [] }
      const why = outcome.status === 'failed' ? outcome.error : outcome.status === 'unknown' ? outcome.detail : 'Ambio restarted before the agent took it in'
      const text = typeof input.text === 'string' ? input.text : ''
      return { changes: [{ kind: 'item.settled', turnId, item: { id: `steer:${effect.id}`, kind: 'error', text: `This message did not reach the agent (${why.replace(/[.]$/, '')}): ${text}` } }], effects: [] }
    }
    case 'stop': {
      // The engine reports the turn's end. If there was nothing to stop, the stop ends it here.
      if (active && outcome.status === 'done' && (outcome.result as { ended?: boolean } | undefined)?.ended) return { changes: fail('stopped', 'Stopped'), effects: [] }
      if (active && outcome.status === 'failed' && summary.status === 'stopping') {
        return { changes: [{ kind: 'conversation.updated', patch: { status: 'running' } }], effects: [] }
      }
      return { changes: [], effects: [] }
    }
    default:
      return { changes: [], effects: [] }
  }
}
