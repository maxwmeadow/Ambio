/**
 * A team conversation as another device follows it (docs/AGENT_TEAMS_PLAN.md
 * §8): the team, its lead, and each task with who does it and how it stands.
 * The computer's team engine keeps the sessions; `team.state` reads one.
 */

import { chatRouteModelParts } from '../agentChat.ts'
import { CHAT_DELIVERY } from '../agentDelivery.ts'
import { AMBIO_CHAT_CLIENT, canTakeOver, DEFAULT_ROLES, isTeamChoice, roleSlug, TEAM_LIMITS, TEAM_PREFIX, type AgentTeam, type ConversationSeat, type TeamMember, type TeamRole } from '../agentTeams.ts'
import type { ConversationTeam } from './changes.ts'
import type { AgentRouteView } from './routes.ts'

/** Where a conversation runs now, from its agent and, for Ambio chat, the model its last turn used. */
export function conversationSeat(client: string, model?: string): ConversationSeat {
  if (client !== CHAT_DELIVERY) return { client }
  const connection = model && chatRouteModelParts(model)?.providerId
  return { client: AMBIO_CHAT_CLIENT, ...(connection ? { connection } : {}) }
}

/**
 * The agents to choose from in a conversation. The team that leads it is
 * listed as it leads now, even if it was deleted since, and takes a message
 * while it works whenever its lead does.
 */
export function agentsFor(agents: AgentRouteView[], conversation?: { client: string; team?: ConversationTeam | null }): AgentRouteView[] {
  const team = conversation?.team
  if (!team) return agents
  const client = TEAM_PREFIX + team.id
  const view: AgentRouteView = {
    client, label: team.name, models: [], access: [],
    canSteer: !!agents.find(agent => agent.client === conversation.client)?.canSteer,
    team: { lead: team.lead, roles: team.roles, clients: team.clients },
  }
  return agents.some(agent => agent.client === client) ? agents.map(agent => agent.client === client ? view : agent) : [...agents, view]
}

/**
 * Whether choosing this agent goes on with an open conversation; any other
 * starts a new one. A team whose lead can continue it takes it over from one
 * agent or from another team, and one agent can take it back from a team
 * (`leavesTeam`), unless the computer's Ambio is too old for that.
 */
export function continuesConversation(choice: AgentRouteView, conversation: { client: string; model?: string; team?: ConversationTeam | null }): boolean {
  const { team } = conversation
  if (team && choice.client === TEAM_PREFIX + team.id) return true
  if (team && team.working === undefined) return false
  if (isTeamChoice(choice.client)) return !!choice.team?.leadSeat && canTakeOver(choice.team.leadSeat, conversationSeat(conversation.client, conversation.model))
  return team ? takesBack(choice.client, conversation.client) : choice.client === conversation.client
}

/** Whether one agent can go on with a conversation a team led: agents Ambio runs hand it to each other; Ambio chat keeps its own. */
export const takesBack = (client: string, current: string) => (client === CHAT_DELIVERY) === (current === CHAT_DELIVERY)

/** Whether choosing this agent takes the conversation from the team that leads it, for another team or one agent. */
export function leavesTeam(choice: string, conversation?: { team?: ConversationTeam | null }): boolean {
  return !!conversation?.team && choice !== TEAM_PREFIX + conversation.team.id
}

/** One agent has to wait until the team's tasks have ended; another team need not. */
export function waitsForTeam(choice: string, conversation?: { team?: ConversationTeam | null }): boolean {
  return leavesTeam(choice, conversation) && !isTeamChoice(choice) && !!conversation?.team?.working
}

/** The agent whose commands and turns a choice stands for: a team's are its lead's. */
export function runClient(choice: AgentRouteView, conversation?: { client: string; team?: ConversationTeam | null }): string {
  if (!isTeamChoice(choice.client)) return choice.client
  if (conversation?.team && choice.client === TEAM_PREFIX + conversation.team.id) return conversation.client
  const lead = choice.team?.leadSeat?.client
  return lead === AMBIO_CHAT_CLIENT ? CHAT_DELIVERY : lead ?? choice.client
}

export type TeamTaskState = 'starting' | 'working' | 'waiting-reset' | 'done' | 'failed' | 'stopped'

export interface TeamTaskView {
  id: string
  title: string
  /** The role's name. */
  role: string
  /** Who is doing it (or did it last), with its model. */
  who: string
  state: TeamTaskState
  /** The task's own conversation, by its desktop id. */
  conversationId?: string
  /** What it reported when it ended. */
  summary?: string
  /** Approvals and questions waiting in its conversation. */
  waiting?: number
}

export interface TeamStateView {
  sessionId: string
  name: string
  lead: string
  tasks: TeamTaskView[]
}

export const TEAM_TASK_WORDS: Record<TeamTaskState, string> = {
  starting: 'Starting', working: 'Working', 'waiting-reset': 'Out of usage', done: 'Done', failed: 'Failed', stopped: 'Stopped',
}

/** Still under way, so worth asking again. */
export const teamTaskActive = (state: TeamTaskState) => state === 'starting' || state === 'working' || state === 'waiting-reset'

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/** A team's state as the computer sent it; null when the conversation leads no team, or the answer cannot be read. */
export function parseTeamState(value: unknown): TeamStateView | null {
  if (!record(value) || !words(value.sessionId) || !words(value.name) || typeof value.lead !== 'string' || !Array.isArray(value.tasks)) return null
  const tasks = value.tasks.filter(record).flatMap((task): TeamTaskView[] => {
    if (!words(task.id) || typeof task.title !== 'string' || typeof task.role !== 'string' || typeof task.who !== 'string') return []
    if (typeof task.state !== 'string' || !(task.state in TEAM_TASK_WORDS)) return []
    return [{
      id: task.id, title: task.title, role: task.role, who: task.who, state: task.state as TeamTaskState,
      ...(words(task.conversationId) ? { conversationId: task.conversationId } : {}),
      ...(words(task.summary) ? { summary: task.summary } : {}),
      ...(typeof task.waiting === 'number' && task.waiting > 0 ? { waiting: task.waiting } : {}),
    }]
  })
  return { sessionId: value.sessionId, name: value.name, lead: value.lead, tasks }
}

/**
 * A team made on another device: its name, the lead, and who does each role.
 * The computer gives it an id and checks it as the desktop's editor does
 * (validateTeam); backups and lead instructions are added there. With an id it
 * changes that saved team, which keeps what the draft does not carry.
 */
export interface TeamDraft {
  id?: string
  /** The saved team's `updatedAt` this change started from. */
  updatedAt?: number
  name: string
  autoName?: boolean
  lead: TeamMember
  roles: Array<{ id?: string; name: string; purpose?: string; member: TeamMember }>
  maxChildren: number
  isolation: 'shared' | 'worktree'
}

/** A saved team as another device edits it: who does each part first. Backups, instructions and connections stay on the computer. */
export interface TeamEdit {
  id: string
  updatedAt: number
  name: string
  autoName?: boolean
  lead: TeamMember
  roles: Array<{ id: string; name: string; member: TeamMember }>
  maxChildren: number
  isolation: 'shared' | 'worktree'
}

export function teamForEditing(team: AgentTeam): TeamEdit {
  const shown = ({ client, model, thinking }: TeamMember): TeamMember => ({ client, ...(model ? { model } : {}), ...(thinking ? { thinking } : {}) })
  return {
    id: team.id, updatedAt: team.updatedAt, name: team.name, ...(team.autoName !== undefined ? { autoName: team.autoName } : {}), lead: shown(team.lead[0]!),
    roles: team.roles.map(role => ({ id: role.id, name: role.name, member: shown(role.candidates[0]!) })),
    maxChildren: team.maxChildren, isolation: team.isolation,
  }
}

const member = (value: unknown): TeamMember | undefined => {
  if (!record(value) || !words(value.client) || value.client.length > 64) return undefined
  return {
    client: value.client,
    ...(words(value.model) && value.model.length <= 128 ? { model: value.model } : {}),
    ...(words(value.thinking) && value.thinking.length <= 32 ? { thinking: value.thinking } : {}),
  }
}

/** Who does a part now, then the backups it had. An Ambio chat member keeps its connection. */
const withBackups = (who: TeamMember, saved: TeamMember[] = []): TeamMember[] => {
  const [first, ...backups] = saved
  const kept = first?.client === who.client && first.connection ? { ...who, connection: first.connection } : who
  const same = (item: TeamMember) => item.client === kept.client && item.connection === kept.connection && item.model === kept.model && item.thinking === kept.thinking
  return [kept, ...backups.filter(item => !same(item))]
}

/** The team a draft describes, ready for the team engine to check and save; or why it cannot be read. `saved` is the team it changes. */
export function teamFromDraft(value: unknown, saved?: AgentTeam): AgentTeam | string {
  if (!record(value) || typeof value.name !== 'string' || !Array.isArray(value.roles) || value.roles.length > TEAM_LIMITS.roles) return 'That team cannot be read.'
  const lead = member(value.lead)
  if (!lead) return 'Choose the lead.'
  const roles: TeamRole[] = []
  for (const role of value.roles) {
    const who = record(role) ? member(role.member) : undefined
    if (!record(role) || typeof role.name !== 'string' || !who) return 'Choose who does each role.'
    const before = saved?.roles.find(item => item.id === role.id)
    const id = before?.id ?? roleSlug(role.name)
    const purpose = before ? before.purpose : typeof role.purpose === 'string' ? role.purpose : DEFAULT_ROLES.find(item => item.id === id)?.purpose ?? ''
    roles.push({ id, name: role.name, purpose, candidates: withBackups(who, before?.candidates) })
  }
  const isolation = value.isolation === 'worktree' ? 'worktree' : 'shared'
  // A phone too old to say who named the team leaves that as it was, unless it changed the name.
  const autoName = typeof value.autoName === 'boolean' ? value.autoName : value.name === saved?.name ? saved.autoName : undefined
  const maxChildren = typeof value.maxChildren === 'number' ? value.maxChildren : 3
  return {
    id: saved?.id ?? '', name: value.name, lead: withBackups(lead, saved?.lead), roles, maxChildren, isolation, createdAt: 0, updatedAt: 0,
    ...(autoName !== undefined ? { autoName } : {}),
    ...(saved?.leadInstructions !== undefined ? { leadInstructions: saved.leadInstructions } : {}),
  }
}
