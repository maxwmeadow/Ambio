/**
 * Agent teams (docs/AGENT_TEAMS_PLAN.md): a lead that thinks and executing
 * roles, each an ordered list of candidates, the first available one used.
 * Shared by main (store, engine) and the renderer (editor, composer, view).
 */
import type { Delegation } from './teamTasks.ts'

/** The client id Ambio chat uses in a team; CLI clients use their CLI_CLIENTS id. */
export const AMBIO_CHAT_CLIENT = 'ambio-chat'
/** A composer choice that is a team, not one agent: `team:<id>`. */
export const TEAM_PREFIX = 'team:'
export const isTeamChoice = (value: string | undefined): value is `team:${string}` => !!value?.startsWith(TEAM_PREFIX)
export const teamIdOf = (value: string) => value.slice(TEAM_PREFIX.length)

export interface TeamMember {
  /** 'claude-code', 'codex', 'antigravity-cli', … or 'ambio-chat'. */
  client: string
  /** Ambio chat: the saved connection (provider id). */
  connection?: string
  /** Unset: the client's own default. */
  model?: string
  /** Honoured only when the model lists it. */
  thinking?: string
}

export interface TeamRole {
  /** A short slug the lead uses: 'executor', 'reviewer', 'researcher', … */
  id: string
  /** Shown to the lead and the person. */
  name: string
  /** Guidance for the lead when delegating and for every agent that runs the task. */
  purpose: string
  /** In order; the first that is available runs, the next takes over when it runs out. */
  candidates: TeamMember[]
}

export interface AgentTeam {
  id: string
  name: string
  /** Ambio named it, so the name follows the lineup; false when the person typed it. Unset on teams saved before this was kept (`namedByAmbio`). */
  autoName?: boolean
  /** The lead and its backups, in order. */
  lead: TeamMember[]
  /** Optional guidance for the lead and its backups. */
  leadInstructions?: string
  roles: TeamRole[]
  /** Tasks running at once in one conversation. */
  maxChildren: number
  /** Where a task works: the lead's checkout, or a worktree of its own. */
  isolation: 'shared' | 'worktree'
  createdAt: number
  updatedAt: number
}

export const TEAM_LIMITS = { name: 60, roleName: 60, roles: 6, candidates: 5, message: 1000, minChildren: 1, maxChildren: 6 }

/** Roles a new team starts with; the person can rename, remove or add. */
export const DEFAULT_ROLES: Array<Pick<TeamRole, 'id' | 'name' | 'purpose'>> = [
  { id: 'executor', name: 'Executor', purpose: 'Carries out a well-defined change: implement, fix, refactor, write tests, run them.' },
  { id: 'reviewer', name: 'Reviewer', purpose: 'Reviews finished work for bugs, missed requirements and risky changes, and reports findings without editing.' },
  { id: 'researcher', name: 'Researcher', purpose: 'Reads code or documentation to answer a focused question and reports what it found, without editing.' },
]

export function roleSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'role'
}

/** A team ready to save, or the reason it is not. `clients` are the clients that can be in a team. */
export function validateTeam(team: AgentTeam, clients: ReadonlySet<string>): string | undefined {
  if (!team.name.trim()) return 'Give the team a name.'
  if (team.name.length > TEAM_LIMITS.name) return `Keep the name under ${TEAM_LIMITS.name} characters.`
  if (team.autoName !== undefined && typeof team.autoName !== 'boolean') return 'That team cannot be read.'
  if (team.leadInstructions !== undefined && (typeof team.leadInstructions !== 'string' || team.leadInstructions.length > TEAM_LIMITS.message)) {
    return `Enter a lead message of up to ${TEAM_LIMITS.message} characters.`
  }
  const member = (item: TeamMember, where: string) => {
    if (!item || typeof item.client !== 'string' || !clients.has(item.client)) return `${where} needs an agent Ambio can run.`
    if (item.client === AMBIO_CHAT_CLIENT && !item.connection) return `${where} uses Ambio chat; choose its connection.`
    return undefined
  }
  if (!team.lead?.length) return 'Choose the lead.'
  if (team.lead.length > TEAM_LIMITS.candidates) return `A lead has at most ${TEAM_LIMITS.candidates - 1} backups.`
  for (const [index, item] of team.lead.entries()) {
    const problem = member(item, index === 0 ? 'The lead' : `Backup lead ${index}`)
    if (problem) return problem
  }
  if (!team.roles?.length) return 'Add at least one role, such as Executor.'
  if (team.roles.length > TEAM_LIMITS.roles) return `A team has at most ${TEAM_LIMITS.roles} roles.`
  const ids = new Set<string>()
  const names = new Set<string>()
  for (const role of team.roles) {
    const name = role.name.trim()
    if (!name) return 'Name every role.'
    if (name.length > TEAM_LIMITS.roleName || /[\r\n]/.test(name)) return `Use a single line of up to ${TEAM_LIMITS.roleName} characters for each role name.`
    if (names.has(name.toLowerCase())) return `Two roles are called ${name}. Give each role a different name.`
    names.add(name.toLowerCase())
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(role.id)) return `The role ${role.name} needs a simple id.`
    if (ids.has(role.id)) return `The role ${role.name} needs a unique id.`
    ids.add(role.id)
    if (typeof role.purpose !== 'string' || role.purpose.length > TEAM_LIMITS.message) return `Enter a message of up to ${TEAM_LIMITS.message} characters for ${name}.`
    if (!role.candidates?.length) return `Choose who does ${role.name}.`
    if (role.candidates.length > TEAM_LIMITS.candidates) return `${role.name} has at most ${TEAM_LIMITS.candidates - 1} backups.`
    for (const [index, item] of role.candidates.entries()) {
      const problem = member(item, index === 0 ? role.name : `${role.name} backup ${index}`)
      if (problem) return problem
    }
  }
  if (!Number.isInteger(team.maxChildren) || team.maxChildren < TEAM_LIMITS.minChildren || team.maxChildren > TEAM_LIMITS.maxChildren) {
    return `Run between ${TEAM_LIMITS.minChildren} and ${TEAM_LIMITS.maxChildren} tasks at once.`
  }
  if (team.isolation !== 'shared' && team.isolation !== 'worktree') return 'Choose where tasks work.'
  return undefined
}

/** "Claude Code, Opus 5.5 (high)" for a member, with the clients' own names. */
export function memberWords(member: TeamMember, clientName: (client: string) => string, connectionName?: (id: string) => string): string {
  const client = member.client === AMBIO_CHAT_CLIENT && member.connection && connectionName
    ? `Ambio chat (${connectionName(member.connection)})` : clientName(member.client)
  const model = member.model ? `, ${member.model}` : ''
  const thinking = member.thinking ? ` (${member.thinking})` : ''
  return `${client}${model}${thinking}`
}

/** Where a conversation runs: a client Ambio runs, or Ambio chat on one connection. */
export type ConversationSeat = Pick<TeamMember, 'client' | 'connection'>

/**
 * Whether a team led by `lead` can take over a conversation already under way.
 * Agents Ambio runs hand a conversation to each other, its history included;
 * an Ambio chat conversation stays in Ambio chat, on the connection it started on.
 */
export function canTakeOver(lead: ConversationSeat, conversation: ConversationSeat): boolean {
  if (lead.client !== AMBIO_CHAT_CLIENT) return conversation.client !== AMBIO_CHAT_CLIENT
  return conversation.client === AMBIO_CHAT_CLIENT && !!lead.connection && lead.connection === conversation.connection
}

// ─── Team sessions: one per team conversation (main keeps them) ──────────────

export type TeamTaskState = 'starting' | 'working' | 'waiting-reset' | 'done' | 'failed' | 'stopped'

export interface TeamAttempt {
  /** Index into the role's candidates. */
  candidate: number
  member: TeamMember
  /** The child conversation: an archd thread, or `chat:<id>` for Ambio chat. */
  threadId: string
  runKey?: string
  /** The access it runs at, when its route does not offer its agent's chosen level. */
  access?: string
  state: 'working' | 'done' | 'failed' | 'stopped' | 'out-of-usage'
  /** Its agent never launched, so its conversation holds nothing to open or go on from. */
  unstarted?: boolean
  failure?: import('./agentFailure').AgentFailure
  startedAt: number
  endedAt?: number
}

export interface TeamResult {
  outcome: 'done' | 'partial' | 'failed' | 'stopped'
  /** The executor's final reply, capped. */
  summary: string
  filesChanged: string[]
  worktree?: { path: string }
}

export interface TeamTask {
  id: string
  role: string
  roleName: string
  title: string
  brief: string
  sheetId?: string
  /** Its role as it was handed out, kept once the conversation's team changes: `attempts` count into these candidates. */
  agents?: Pick<TeamRole, 'purpose' | 'candidates'>
  isolation: 'shared' | 'worktree'
  state: TeamTaskState
  attempts: TeamAttempt[]
  result?: TeamResult
  /** The lead has been given the result. */
  delivered: boolean
  /** The earliest reset when every candidate is out of usage. */
  waitingUntil?: string
  createdAt: number
  updatedAt: number
}

export interface TeamSession {
  id: string
  workspaceId: string
  /** The team as last saved: an edit reaches its conversations. A deleted team stays as it was. */
  team: AgentTeam
  /**
   * Set once a single agent took the conversation back: nobody leads it, and its
   * tasks stay to be read. `tell` names the clients whose own sessions still
   * believe they lead.
   */
  left?: { tell: string[] }
  lead: {
    /** The lead's conversation: an archd thread, or `chat:<id>`. */
    threadId: string
    candidate: number
    member: TeamMember
    /** The access level the person chose for the lead's agent. */
    access?: string
    /** Each member's own access level, by client, as the person set it for that agent (D3). */
    memberAccess?: Record<string, string>
    /** Set until a turn carries the team's brief: a conversation that was under way continues a session that has not read it. Ambio chat is given it with every message. 'changed': its session may know an earlier brief. 'compacted': its session was summarised, and the summary may have lost it. */
    briefPending?: true | 'changed' | 'compacted'
    /** Earlier leads, when one ran out and a backup took over. */
    previous?: Array<{ member: TeamMember; failure?: import('./agentFailure').AgentFailure; at: number }>
  }
  tasks: TeamTask[]
  createdAt: number
  updatedAt: number
}

/** The view of a team conversation the renderer shows. */
export const taskStateWords: Record<TeamTaskState, string> = {
  starting: 'Starting', working: 'Working', 'waiting-reset': 'Out of usage', done: 'Done', failed: 'Failed', stopped: 'Stopped',
}

/** Threads that belong to a team as tasks, so the conversation list shows them under their lead. */
export function childThreads(sessions: readonly TeamSession[]): Set<string> {
  return new Set(sessions.flatMap(session => session.tasks.flatMap(task => task.attempts.map(attempt => attempt.threadId))))
}

/** A new team: the given lead, the default roles with the same agent, three tasks at once in the lead's checkout. */
export function newTeam(id: string, now: number, lead: TeamMember): AgentTeam {
  return {
    id, name: '', lead: [lead], maxChildren: 3, isolation: 'shared', createdAt: now, updatedAt: now,
    roles: DEFAULT_ROLES.slice(0, 1).map(role => ({ ...role, candidates: [{ ...lead }] })),
  }
}

/** Who leads a new conversation with this team: the first lead candidate that can run now. */
export function teamLead(team: AgentTeam, usable: (member: TeamMember) => boolean): TeamMember | undefined {
  return team.lead.find(usable)
}

/**
 * The clients a team works with, lead first, then each role's first usable
 * candidate, without repeats: the team's logo is split between them.
 */
export function teamClientIds(team: AgentTeam, usable: (member: TeamMember) => boolean = () => true): string[] {
  const ids: string[] = []
  const add = (member: TeamMember | undefined) => { if (member?.client && !ids.includes(member.client)) ids.push(member.client) }
  add(teamLead(team, usable) ?? team.lead[0])
  for (const role of team.roles) add(role.candidates.find(usable) ?? role.candidates[0])
  return ids
}

const ROLE_VERBS: Record<string, string> = { executor: 'builds', reviewer: 'reviews', researcher: 'researches' }

/** "Opus plans, Gemini builds": a name from the lead and the first role, offered until the person types their own. */
export function suggestedTeamName(lead: TeamMember, role: { id: string; name: string; member?: TeamMember } | undefined, who: (member: TeamMember) => string): string {
  const preset = DEFAULT_ROLES.some(item => item.id === role?.id && item.name === role.name)
  const helper = role?.member ? `, ${who(role.member)} ${preset ? ROLE_VERBS[role.id] : 'helps'}` : ''
  return `${who(lead)} plans${helper}`.slice(0, TEAM_LIMITS.name)
}

/** What a label's name starts with, whatever its version: "Opus 5.6" and "Opus" are both opus. */
const family = (label: string) => /^[^\W\d_]+/u.exec(label.trim())?.[0].toLowerCase()

/**
 * Whether Ambio named a team. Teams saved before that was kept are told by the
 * name itself: worded as suggestedTeamName words one, about agents or models
 * there are (`labels`), even of a version since replaced. Any other is the
 * person's.
 */
export function namedByAmbio(team: { name: string; autoName?: boolean }, labels: Iterable<string>): boolean {
  if (team.autoName !== undefined) return team.autoName
  const parts = /^(.+?) plans(?:, (.+) (?:builds|reviews|researches|helps))?$/.exec(team.name)
  if (!parts) return false
  const families = new Set([...labels].map(family))
  return parts.slice(1).every(part => part === undefined || !!family(part) && families.has(family(part)))
}

/** Every client that may work in a team, backups included. */
export const teamClients = (team: AgentTeam): string[] => [...new Set([...team.lead, ...team.roles.flatMap(role => role.candidates)].map(member => member.client))]

/** The team session whose tasks were handed out in a conversation, whether or not a team still leads it. */
export function sessionIn(sessions: readonly TeamSession[], threadId: string | null | undefined): TeamSession | undefined {
  return threadId ? sessions.find(session => session.lead.threadId === threadId) : undefined
}

/** The team session a conversation leads, if any. */
export function sessionLedBy(sessions: readonly TeamSession[], threadId: string | null | undefined): TeamSession | undefined {
  const session = sessionIn(sessions, threadId)
  return session?.left ? undefined : session
}

export const sameMember = (a: TeamMember | undefined, b: TeamMember | undefined): boolean =>
  !!a && !!b && a.client === b.client && a.connection === b.connection && a.model === b.model && a.thinking === b.thinking

/** How a wake message (the lead being given its team's results) starts, so the view leaves it out: its results show in their task rows. */
export const TEAM_WAKE_OPENERS = ['Results from your team.', 'An update from your team.'] as const
export const isTeamWake = (text: string | undefined) => !!text && TEAM_WAKE_OPENERS.some(opener => text.trimStart().startsWith(opener))
/** Which tasks a wake message brings the results of, in its order. */
export function teamWakeTasks(text: string | undefined): string[] {
  if (!text?.trimStart().startsWith(TEAM_WAKE_OPENERS[0])) return []
  return [...new Set([...text.matchAll(/### [^\n]*?, task (task-[\w-]+)\)|\bFinished: ((?:task-[\w-]+(?:, )?)+)/g)]
    .flatMap(([, one, all]) => one ? [one] : all.split(', ')).map(id => id.trim()).filter(Boolean))]
}

/** A task still working or waiting for a reset: pinned below the conversation until it finishes. */
export const taskPending = (task: TeamTask) => task.state === 'starting' || task.state === 'working' || task.state === 'waiting-reset'

/** Why one agent cannot take a conversation back yet. */
export const TEAM_WORKING = 'This team is still working. Wait for its tasks to finish, or stop them, then choose one agent.'

/** A task as the person follows it: a line in the lead's chat and in Sessions. */
export function delegationOf(task: TeamTask, waiting = 0): Delegation & { conversationId?: string } {
  const last = task.attempts.at(-1)
  // The latest attempt that got a conversation: one refused before it ran has none.
  const conversationId = task.attempts.findLast(attempt => attempt.threadId && !attempt.unstarted)?.threadId
  return {
    id: task.id, title: task.title, role: task.roleName, state: task.state, createdAt: task.createdAt,
    ...(last ? { client: last.member.client } : {}),
    ...(taskPending(task) ? {} : { endedAt: last?.endedAt ?? task.updatedAt }),
    ...(waiting ? { waiting } : {}), ...(conversationId ? { conversationId } : {}),
  }
}

/** The delegation a conversation belongs to, and the session it was handed out in. */
export function delegationIn(sessions: readonly TeamSession[], threadId: string | null | undefined): { session: TeamSession; task: TeamTask } | undefined {
  if (!threadId) return undefined
  for (const session of sessions) {
    const task = session.tasks.find(item => item.attempts.some(attempt => attempt.threadId === threadId))
    if (task) return { session, task }
  }
  return undefined
}
