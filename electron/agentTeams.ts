import fs from 'node:fs'
import http from 'node:http'
import { join } from 'node:path'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { TEAM_WAKE_OPENERS,
  AMBIO_CHAT_CLIENT, canTakeOver, sameMember, sessionIn, sessionLedBy, TEAM_WORKING, taskPending, teamClients, validateTeam,
  type AgentTeam, type TeamAttempt, type TeamMember, type TeamResult, type TeamSession, type TeamTask,
} from '../src/shared/agentTeams.ts'
import { AGENT_ACCESS, isAgentAccess, type AgentAccess } from '../src/shared/agentDelivery.ts'
import { resetWords, type AgentFailure } from '../src/shared/agentFailure.ts'
import { leadMessage } from '../src/shared/teamTasks.ts'
import type { ClientUsage } from '../src/shared/agentUsage.ts'

/**
 * The team engine (docs/AGENT_TEAMS_PLAN.md §7). It keeps the saved teams and
 * each team conversation's session, answers the lead's `team` tool, starts
 * tasks as ordinary conversations of their own client, moves a task to the
 * role's next candidate when one runs out of usage, and wakes the lead with
 * the results. Starting turns, steering and stopping are the host's
 * (main.ts), so every client Ambio runs works here without naming any.
 */

/** The longest result summary handed to the lead; the rest stays in the task's conversation. */
export const RESULT_CHARS = 8000
/** Results that land together reach the lead in one wake. */
const WAKE_BATCH_MS = 1500

export interface TurnStart {
  workspaceId: string
  /** Continue this conversation (a CLI thread or `chat:<id>`); unset starts a new one. */
  threadId?: string
  member: TeamMember
  text: string
  /** Where a new CLI conversation works. */
  where?: 'here' | 'worktree'
  access?: string
  team: { sessionId: string; taskId?: string }
  /** A new conversation has its id, before anything is written in it. */
  created?(threadId: string): void
}

export interface TeamHost {
  /** Start a turn for a member; resolves with the conversation it runs in. */
  startTurn(input: TurnStart): Promise<{ threadId: string; runKey?: string; access?: string }>
  /** Give text to the conversation's running turn, when its client takes messages mid-turn. */
  steer(workspaceId: string, threadId: string, text: string): Promise<boolean>
  working(workspaceId: string, threadId: string): boolean
  stop(workspaceId: string, threadId: string): Promise<void>
  /** The member can run here now (installed, signed in, connection saved). */
  available(member: TeamMember): boolean
  usage?(client: string): Promise<ClientUsage | undefined>
  /** What a member is called, for the lead and the person. */
  name(member: TeamMember): string
  /** Team sessions changed in a workspace. */
  changed?(workspaceId: string, sessions: TeamSession[]): void
  teamsChanged?(teams: AgentTeam[]): void
  /** The lead goes on in another conversation. */
  leadMoved?(workspaceId: string, from: string, to: string): void
  now?(): number
}

export interface EndedTurn {
  state: 'completed' | 'failed' | 'stopped' | 'interrupted' | 'launch-failed'
  failure?: AgentFailure
  answer?: string
  filesChanged?: string[]
  rootPath?: string
  nativeCommand?: boolean
  /** `rootPath` is a worktree of its own. */
  worktree?: boolean
}

export class TeamEngine {
  private teams: AgentTeam[] = []
  /** Each saved team's members' own access levels, by client, as the person had them when saving it. */
  private access: Record<string, Record<string, string>> = {}
  private sessions = new Map<string, TeamSession[]>()
  private wakeTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly dir: string
  private readonly host: TeamHost
  private readonly clients: () => ReadonlySet<string>

  constructor(dir: string, host: TeamHost, clients: () => ReadonlySet<string>) {
    this.dir = dir
    this.host = host
    this.clients = clients
    try {
      const saved = JSON.parse(fs.readFileSync(join(dir, 'teams.json'), 'utf8'))
      if (Array.isArray(saved?.teams)) this.teams = saved.teams
      if (saved?.access && typeof saved.access === 'object') this.access = saved.access
    } catch { /* no teams yet */ }
  }

  private now() { return this.host.now?.() ?? Date.now() }

  // ─── Saved teams ───────────────────────────────────────────────────────────

  list(): AgentTeam[] { return this.teams.map(team => structuredClone(team)) }

  /** Conversations with the team work with it as saved from here on. */
  save(input: AgentTeam, memberAccess?: Record<string, string>): AgentTeam {
    const now = this.now()
    const existing = this.teams.find(team => team.id === input.id)
    const team: AgentTeam = { ...structuredClone(input), id: existing?.id ?? (input.id || `team-${randomUUID()}`), createdAt: existing?.createdAt ?? now, updatedAt: Math.max(now, (existing?.updatedAt ?? 0) + 1), name: input.name.trim() }
    const problem = validateTeam(team, this.clients())
    if (problem) throw new Error(problem)
    for (const role of team.roles) role.name = role.name.trim()
    this.teams = existing ? this.teams.map(item => item.id === team.id ? team : item) : [...this.teams, team]
    if (memberAccess) this.access[team.id] = memberAccess
    this.persistTeams()
    for (const [workspaceId, sessions] of this.sessions) if (sessions.map(session => this.follow(session)).some(Boolean)) this.persist(workspaceId)
    return structuredClone(team)
  }

  remove(id: string) {
    this.teams = this.teams.filter(team => team.id !== id)
    delete this.access[id]
    this.persistTeams()
  }

  private persistTeams() {
    write(join(this.dir, 'teams.json'), { teams: this.teams, access: this.access })
    this.host.teamsChanged?.(this.list())
  }

  // ─── Sessions ──────────────────────────────────────────────────────────────

  /** Every lead session in the projects open in this run of Ambio. */
  leadSessions(): TeamSession[] { return [...this.sessions.values()].flat() }

  sessionsOf(workspaceId: string): TeamSession[] {
    let sessions = this.sessions.get(workspaceId)
    if (!sessions) {
      try { sessions = JSON.parse(fs.readFileSync(this.sessionFile(workspaceId), 'utf8')).sessions } catch { sessions = [] }
      sessions = (sessions ?? []).filter(valid)
      this.sessions.set(workspaceId, sessions)
      // Teams edited while this project was closed.
      if (sessions.map(session => this.follow(session)).some(Boolean)) this.persist(workspaceId)
    }
    return sessions
  }

  snapshot(workspaceId: string): TeamSession[] { return structuredClone(this.sessionsOf(workspaceId)) }

  session(sessionId: string): TeamSession | undefined {
    for (const sessions of this.sessions.values()) {
      const found = sessions.find(session => session.id === sessionId)
      if (found) return found
    }
    return undefined
  }

  /** The session a conversation leads, or the task a conversation does. */
  ofThread(workspaceId: string, threadId: string): { session: TeamSession; task?: TeamTask } | undefined {
    for (const session of this.sessionsOf(workspaceId)) {
      if (session.lead.threadId === threadId && !session.left) return { session }
      const task = session.tasks.find(item => item.attempts.some(attempt => attempt.threadId === threadId))
      if (task) return { session, task }
    }
    return undefined
  }

  private sessionFile(workspaceId: string) { return join(this.dir, 'teams', `${workspaceId.replace(/[^\w.-]/g, '_')}.json`) }

  private persist(workspaceId: string) {
    const sessions = this.sessionsOf(workspaceId)
    write(this.sessionFile(workspaceId), { sessions })
    this.host.changed?.(workspaceId, structuredClone(sessions))
  }

  /**
   * A conversation leads a team from its next turn on (the composer chose a
   * team), whether it is new, was under way with one agent, or had another
   * team. Led by this team already, it goes on as it is.
   */
  bindLead(workspaceId: string, threadId: string, teamId: string, options: { access?: string; memberAccess?: Record<string, string> } = {}): TeamSession {
    if (this.ofThread(workspaceId, threadId)?.task) throw new Error('This conversation is a task in another team.')
    const existing = sessionIn(this.sessionsOf(workspaceId), threadId)
    if (existing && !existing.left && existing.team.id === teamId) {
      if (this.learnAccess(existing, options.memberAccess)) this.persist(workspaceId)
      return existing
    }
    const team = this.teams.find(item => item.id === teamId)
    if (!team) throw new Error('This team no longer exists. Choose another in the message box.')
    const now = this.now()
    if (existing) {
      if (!team.lead.some(member => this.canLead(existing, member))) throw new Error(`None of ${team.name}\u2019s leads can continue this conversation. Start a new one with the team.`)
      // The person chose this team now, so everyone on it runs at the person's own levels.
      existing.lead.access = options.access
      existing.lead.memberAccess = options.memberAccess
      delete existing.left
      this.adopt(existing, team, true)
      this.persist(workspaceId)
      return existing
    }
    const candidate = Math.max(0, team.lead.findIndex(member => this.host.available(member)))
    const session: TeamSession = {
      id: `teamsession-${randomUUID()}`, workspaceId, team: structuredClone(team),
      lead: { threadId, candidate, member: structuredClone(team.lead[candidate]), ...(options.access ? { access: options.access } : {}), ...(options.memberAccess && Object.keys(options.memberAccess).length ? { memberAccess: options.memberAccess } : {}), ...(threadId.startsWith('chat:') ? {} : { briefPending: true as const }) },
      tasks: [], createdAt: now, updatedAt: now,
    }
    this.sessionsOf(workspaceId).push(session)
    this.persist(workspaceId)
    return session
  }

  /** Tasks under way, or results about to be given to the lead. */
  working(session: TeamSession): boolean {
    return session.tasks.some(taskPending) || this.wakeTimers.has(session.id)
  }

  /** One agent takes the conversation back from its team, from its next turn on. The tasks stay to be read. */
  leave(workspaceId: string, threadId: string) {
    const session = sessionLedBy(this.sessionsOf(workspaceId), threadId)
    if (!session) return
    if (this.working(session)) throw new Error(TEAM_WORKING)
    session.left = { tell: threadId.startsWith('chat:') ? [] : [...new Set([session.lead.member, ...(session.lead.previous ?? []).map(item => item.member)].map(member => member.client))] }
    delete session.lead.briefPending
    // A task stopped before it finished has a result nobody is waiting for.
    for (const task of session.tasks) task.delivered = true
    this.notes.delete(session.id)
    this.persist(workspaceId)
  }

  /** What an agent whose own session was told it leads a team hears once it works alone. */
  leftNote(workspaceId: string, threadId: string, client: string): string {
    return sessionIn(this.sessionsOf(workspaceId), threadId)?.left?.tell.includes(client)
      ? 'You no longer lead an Ambio team in this conversation: its roles and the `team` tool are gone. Do the work yourself.' : ''
  }

  /** The client heard it. */
  toldLeft(workspaceId: string, threadId: string, client: string) {
    const left = sessionIn(this.sessionsOf(workspaceId), threadId)?.left
    if (!left?.tell.includes(client)) return
    left.tell = left.tell.filter(item => item !== client)
    this.persist(workspaceId)
  }

  // ─── A team changing under its conversations ───────────────────────────────

  /** Bring a session to its team as saved now. Returns whether it changed. */
  private follow(session: TeamSession): boolean {
    const team = this.teams.find(item => item.id === session.team.id)
    if (!team || team.updatedAt === session.team.updatedAt) return false
    this.adopt(session, team, false)
    return true
  }

  private canLead(session: TeamSession, member: TeamMember): boolean {
    return this.host.available(member) && canTakeOver(member, session.lead.member)
  }

  /**
   * The session works with `team` from here on. Tasks already handed out keep
   * the agents they started with. An edit that leaves the current lead and those
   * before it alone keeps it leading (it may be a backup that took over);
   * otherwise, and when the team is another one, the first lead that can
   * continue this conversation does.
   */
  private adopt(session: TeamSession, team: AgentTeam, another: boolean) {
    const before = session.team, lead = session.lead
    const client = lead.member.client
    const told = this.leadBrief(session)
    for (const task of session.tasks) {
      const role = task.agents ? undefined : before.roles.find(item => item.id === task.role)
      if (role) task.agents = structuredClone({ purpose: role.purpose, candidates: role.candidates })
    }
    session.team = structuredClone(team)
    session.updatedAt = this.now()
    const kept = !another && lead.candidate >= 0 && before.lead.slice(0, lead.candidate + 1).every((member, index) => sameMember(member, team.lead[index]))
    if (!kept) {
      // None can run just now: the first that could. None fits this conversation: whoever leads goes on, with the list as its backups.
      const able = team.lead.findIndex(member => this.canLead(session, member))
      lead.candidate = able >= 0 ? able : team.lead.findIndex(member => canTakeOver(member, lead.member))
      if (lead.candidate >= 0) lead.member = structuredClone(team.lead[lead.candidate])
    }
    this.learnAccess(session, this.access[team.id])
    if (!lead.threadId.startsWith('chat:') && lead.briefPending !== true && (another || lead.member.client !== client || this.leadBrief(session) !== told)) lead.briefPending = 'changed'
  }

  /**
   * Levels for members that had none here, such as one just added: the
   * person's own for that agent, but never above the most anyone in this
   * conversation may already do, which an agent or a phone that started it may
   * have limited.
   */
  private learnAccess(session: TeamSession, known: Record<string, string> | undefined): boolean {
    const lead = session.lead
    const missing = teamClients(session.team).filter(client => !lead.memberAccess?.[client] && isAgentAccess(known?.[client]))
    if (!missing.length) return false
    const levels = AGENT_ACCESS.map(level => level.id)
    const here = [lead.access, ...Object.values(lead.memberAccess ?? {})].filter(isAgentAccess).map(level => levels.indexOf(level))
    const most = here.length ? Math.max(...here) : levels.length - 1
    lead.memberAccess = { ...lead.memberAccess, ...Object.fromEntries(missing.map(client => [client, levels[Math.min(most, levels.indexOf(known![client] as AgentAccess))]])) }
    return true
  }

  /** The lead's conversation moved to another thread (Ambio chat creates its id after the composer sends). */
  rebindLead(sessionId: string, threadId: string) {
    const session = this.session(sessionId)
    if (!session) return
    const from = session.lead.threadId
    session.lead.threadId = threadId
    this.persist(session.workspaceId)
    if (from !== threadId) this.host.leadMoved?.(session.workspaceId, from, threadId)
  }

  /** A turn carried the team's brief, so the lead's own session knows it from here on. */
  briefed(session: TeamSession) {
    if (!session.lead.briefPending) return
    delete session.lead.briefPending
    this.persist(session.workspaceId)
  }

  /** The lead's session was summarised by its own agent, so its next message carries the brief again. */
  compacted(workspaceId: string, threadId: string) {
    const found = this.ofThread(workspaceId, threadId)
    if (!found || found.task) return
    const { session } = found
    if (threadId.startsWith('chat:') || session.lead.briefPending) return
    session.lead.briefPending = 'compacted'
    this.persist(workspaceId)
  }

  // ─── What the lead is told ─────────────────────────────────────────────────

  /** The team brief: once per lead session, again after the lead or its team changes and after a compaction (§7.4). */
  leadBrief(session: TeamSession, options: { sessionArgument?: boolean } = {}): string {
    const roles = session.team.roles.map(role => {
      const purpose = role.purpose.trim().replace(/\r?\n/g, '\n  ')
      return `- ${role.id} (${role.name})${purpose ? `: ${purpose}` : ''}`
    }).join('\n')
    const instructions = session.team.leadInstructions?.trim()
    return [
      ...(session.lead.briefPending === 'changed' ? ['Your team in this conversation has changed. This replaces what you were told about it before.'] : []),
      ...(session.lead.briefPending === 'compacted' ? ['Your conversation was summarised, so here is your team again.'] : []),
      `You lead an Ambio team ("${session.team.name}"). You think, plan and check; your team's agents do the work you hand them.`,
      `Roles, by the id you pass to Ambio's \`team\` tool:\n${roles}`,
      'Hand work to a role with `team` op `delegate` when a role fits it. Look for such work as you plan, and lean towards handing it over: a well-defined change, its tests and its cleanup usually fit. Keep what is quicker to do than to describe, and what needs your own judgement or a tool only you can use. For quick exploration in your own client, use your own subagents if you have them.',
      'Write each task to stand alone: the goal, the files or systems involved, the constraints, how to check it, and what to report. If you drew the plan on an Ambio sheet, pass its id as `sheet`. Do not paste the conversation.',
      `Run at most ${session.team.maxChildren} tasks at once. Do not split work that touches the same files across tasks.`,
      'Do not poll. A finished task comes back to you as a message with its result. When you are only waiting for tasks, end your turn.',
      'Check what comes back (read the changes, run the checks) before you answer the person. Use `team` op `send` for a follow-up to a task, and `cancel` to stop one.',
      'You cannot choose models: each role already has its agents, with backups when one runs out of usage.',
      ...(instructions ? [`Lead message:\n${instructions}`] : []),
      ...(options.sessionArgument ? [`Pass session "${session.id}" with every \`team\` call.`] : []),
    ].join('\n\n')
  }

  /** What a task's conversation is told before its brief (§7.4). */
  taskNote(session: TeamSession, task: TeamTask): string {
    return [
      `You are doing one task for the lead of an Ambio team ("${session.team.name}"), as its ${task.roleName}.`,
      'Do the task yourself; do not hand it to other agents. Ask the person only when you cannot go on without them.',
      'When you are done, end with a short report: what you did (or found), the files you changed, the checks you ran and their results, and anything left for the lead.',
    ].join(' ')
  }

  // ─── The lead's `team` tool (§7.2) ─────────────────────────────────────────

  roles(sessionId: string) {
    const session = this.required(sessionId)
    return {
      team: session.team.name,
      maxTasksAtOnce: session.team.maxChildren,
      roles: session.team.roles.map(role => ({ id: role.id, name: role.name, purpose: role.purpose })),
    }
  }

  async delegate(sessionId: string, input: { role?: unknown; task?: unknown; title?: unknown; sheet?: unknown; isolation?: unknown }) {
    const session = this.required(sessionId)
    const role = session.team.roles.find(item => item.id === input.role) ?? session.team.roles.find(item => item.name.toLowerCase() === String(input.role ?? '').toLowerCase())
    if (!role) throw new Error(`Unknown role. Use one of: ${session.team.roles.map(item => item.id).join(', ')}.`)
    const brief = typeof input.task === 'string' ? input.task.trim() : ''
    if (!brief) throw new Error('Write the task: what to do, where, and what to report.')
    if (brief.length > 24000) throw new Error('Keep the task under 24,000 characters; point to files or a sheet instead of pasting them.')
    const running = session.tasks.filter(task => ['starting', 'working', 'waiting-reset'].includes(task.state)).length
    if (running >= session.team.maxChildren) throw new Error(`${running} tasks are already running, the most this team runs at once. Wait for one to finish, or cancel one.`)
    const now = this.now()
    const task: TeamTask = {
      id: `task-${randomUUID().slice(0, 8)}`, role: role.id, roleName: role.name,
      title: typeof input.title === 'string' && input.title.trim() ? input.title.trim().slice(0, 80) : brief.split(/\r?\n/)[0].slice(0, 80),
      brief, ...(typeof input.sheet === 'string' && input.sheet ? { sheetId: input.sheet } : {}),
      isolation: input.isolation === 'worktree' || input.isolation === 'shared' ? input.isolation : session.team.isolation,
      state: 'starting', attempts: [], delivered: false, createdAt: now, updatedAt: now,
    }
    session.tasks.push(task)
    session.updatedAt = now
    this.persist(session.workspaceId)
    await this.runNext(session, task, 0)
    return this.taskView(session, task, true)
  }

  status(sessionId: string, taskId?: unknown) {
    const session = this.required(sessionId)
    if (typeof taskId === 'string' && taskId) {
      const task = session.tasks.find(item => item.id === taskId)
      if (!task) throw new Error('No task with that id in this team.')
      if (task.result && !task.delivered) { task.delivered = true; this.persist(session.workspaceId) }
      return this.taskView(session, task, false)
    }
    return { tasks: session.tasks.map(task => this.taskView(session, task, false, true)) }
  }

  async send(sessionId: string, taskId: unknown, message: unknown) {
    const session = this.required(sessionId)
    const task = session.tasks.find(item => item.id === taskId)
    if (!task) throw new Error('No task with that id in this team.')
    const text = typeof message === 'string' ? message.trim() : ''
    if (!text) throw new Error('Write the message for the task.')
    const attempt = task.attempts.at(-1)
    if (!attempt) throw new Error('This task has not started yet.')
    if (this.host.working(session.workspaceId, attempt.threadId) && await this.host.steer(session.workspaceId, attempt.threadId, text)) {
      return { task: task.id, sent: 'into its running turn' }
    }
    // A finished task takes the follow-up as a new turn in its own conversation.
    task.state = 'working'; task.delivered = false; delete task.result; task.updatedAt = this.now()
    const access = this.accessFor(session, attempt.member)
    const started = await this.host.startTurn({ workspaceId: session.workspaceId, threadId: attempt.threadId, member: attempt.member, text: leadMessage('A follow-up from the lead of your Ambio team, on the task it gave you. When you are done, end with a short report.', text), team: { sessionId, taskId: task.id }, ...(access ? { access } : {}) })
    task.attempts.push({ ...attempt, threadId: started.threadId, ...(started.runKey ? { runKey: started.runKey } : {}), state: 'working', startedAt: this.now(), endedAt: undefined, failure: undefined })
    this.persist(session.workspaceId)
    return { task: task.id, sent: 'as a new turn', next: 'Its result comes back to you as a message. Do not poll.' }
  }

  async cancel(sessionId: string, taskId: unknown) {
    const session = this.required(sessionId)
    const task = session.tasks.find(item => item.id === taskId)
    if (!task) throw new Error('No task with that id in this team.')
    await this.stopTask(session, task)
    return { task: task.id, state: task.state }
  }

  /** Stopping the lead stops its running tasks (§7.1 step 8). */
  async stopAll(workspaceId: string, leadThreadId: string) {
    const found = this.ofThread(workspaceId, leadThreadId)
    if (!found || found.task) return
    for (const task of found.session.tasks.filter(item => ['starting', 'working', 'waiting-reset'].includes(item.state))) {
      await this.stopTask(found.session, task)
      task.delivered = true
    }
    this.persist(workspaceId)
  }

  private async stopTask(session: TeamSession, task: TeamTask) {
    const attempt = task.attempts.at(-1)
    task.state = 'stopped'; task.updatedAt = this.now()
    task.result = task.result ?? { outcome: 'stopped', summary: 'Stopped before it finished.', filesChanged: [] }
    if (attempt && attempt.state === 'working') {
      attempt.state = 'stopped'; attempt.endedAt = this.now()
      if (attempt.threadId) await this.host.stop(session.workspaceId, attempt.threadId).catch(() => {})
    }
    this.persist(session.workspaceId)
  }

  // ─── Running a task on a candidate ─────────────────────────────────────────

  /** The first candidate from `from` on that can run now and is not known to be out of usage (§7.5). */
  private async pick(session: TeamSession, members: TeamMember[], from: number, skip: Set<number>): Promise<{ index: number; waitUntil?: string } | undefined> {
    let earliest: string | undefined
    for (let index = from; index < members.length; index++) {
      if (skip.has(index) || !this.host.available(members[index])) continue
      const reading = await this.host.usage?.(members[index].client).catch(() => undefined)
      const spent = reading?.windows.find(window => window.usedPercent >= 100 && (!window.resetsAt || Date.parse(window.resetsAt) > this.now()))
      if (spent) {
        if (spent.resetsAt && (!earliest || spent.resetsAt < earliest)) earliest = spent.resetsAt
        continue
      }
      return { index }
    }
    return earliest ? { index: -1, waitUntil: earliest } : undefined
  }

  /** The level a member runs at: the one the person set for its agent, else the lead's (D3). */
  private accessFor(session: TeamSession, member: TeamMember): string | undefined {
    return session.lead.memberAccess?.[member.client] ?? session.lead.access
  }

  private async runNext(session: TeamSession, task: TeamTask, from: number): Promise<void> {
    const role = task.agents ?? session.team.roles.find(item => item.id === task.role)!
    const outOfUsage = new Set(task.attempts.filter(attempt => attempt.state === 'out-of-usage').map(attempt => attempt.candidate))
    const choice = await this.pick(session, role.candidates, from, outOfUsage)
    if (!choice || choice.index < 0) {
      // Every candidate is out (or unavailable): wait for the earliest reset (D4).
      const resets = task.attempts.map(attempt => attempt.failure?.resetAt).filter((at): at is string => !!at)
      const until = [choice?.waitUntil, ...resets].filter((at): at is string => !!at && Date.parse(at) > this.now()).sort()[0]
      task.state = 'waiting-reset'; task.updatedAt = this.now()
      if (until) task.waitingUntil = until; else delete task.waitingUntil
      if (!choice && !task.attempts.length) {
        task.state = 'failed'
        task.result = { outcome: 'failed', summary: `None of ${task.roleName}'s agents can run here now (not installed or not signed in).`, filesChanged: [] }
        task.delivered = false
        this.scheduleWake(session)
      }
      this.persist(session.workspaceId)
      return
    }
    const member = role.candidates[choice.index]
    const previous = task.attempts.at(-1)
    // A CLI backup continues the same conversation (and so its checkout); Ambio chat has its own.
    const ran = task.attempts.findLast(attempt => !attempt.unstarted)
    const sameThread = ran && (ran.member.client === AMBIO_CHAT_CLIENT) === (member.client === AMBIO_CHAT_CLIENT) ? ran.threadId : undefined
    const purpose = role.purpose.trim()
    const roleMessage = purpose ? `Role message:\n${purpose}` : ''
    const text = previous ? this.continuationBrief(task, previous, roleMessage) : leadMessage([
      this.taskNote(session, task),
      roleMessage,
      task.sheetId ? `The plan is on Ambio sheet ${task.sheetId}; read its current revision with Ambio's tools.` : '',
    ].filter(Boolean).join('\n\n'), task.brief)
    const attempt: TeamAttempt = { candidate: choice.index, member: structuredClone(member), threadId: sameThread ?? '', state: 'working', startedAt: this.now() }
    task.attempts.push(attempt)
    task.state = 'starting'; delete task.waitingUntil; task.updatedAt = this.now()
    this.persist(session.workspaceId)
    try {
      const started = await this.host.startTurn({
        workspaceId: session.workspaceId, ...(sameThread ? { threadId: sameThread } : {}), member, text,
        where: task.isolation === 'worktree' ? 'worktree' : 'here',
        ...(this.accessFor(session, member) ? { access: this.accessFor(session, member) } : {}),
        team: { sessionId: session.id, taskId: task.id },
        // The conversation is the task's before its agent launches, so it is never listed as a session of its own.
        created: threadId => { attempt.threadId = threadId; this.persist(session.workspaceId) },
      })
      attempt.threadId = started.threadId
      if (started.runKey) attempt.runKey = started.runKey
      if (started.access) attempt.access = started.access
      if ((task.state as TeamTask['state']) === 'starting') task.state = 'working'
      // Stopped while it launched: there was no turn to stop until now.
      else if ((task.state as TeamTask['state']) === 'stopped') await this.host.stop(session.workspaceId, attempt.threadId).catch(() => {})
    } catch (error) {
      if (!sameThread) attempt.unstarted = true
      attempt.endedAt = this.now()
      if ((task.state as TeamTask['state']) === 'stopped') { this.persist(session.workspaceId); return }
      attempt.state = 'failed'
      attempt.failure = { class: 'other', message: error instanceof Error ? error.message : String(error), retryable: false }
      // A member that could not start is skipped; the next one tries.
      this.persist(session.workspaceId)
      if (choice.index + 1 < role.candidates.length) {
        await this.runNext(session, task, choice.index + 1)
        // Waiting for a backup's reset would hide why this agent never ran: say so, and let the lead decide.
        if ((task.state as TeamTask['state']) !== 'waiting-reset') return
        const until = task.waitingUntil ? ` until ${resetWords(task.waitingUntil)}` : ''
        const backups = role.candidates.slice(choice.index + 1).map(backup => this.host.name(backup))
        const out = backups.length === 1 ? `Its backup, ${backups[0]}, is out of usage` : `Its backups (${backups.join('; ')}) are out of usage`
        task.state = 'failed'; delete task.waitingUntil
        task.result = { outcome: 'failed', summary: `${this.host.name(member)} could not start: ${attempt.failure.message} ${out}${until}.`, filesChanged: [] }
        task.delivered = false; task.updatedAt = this.now()
        this.scheduleWake(session)
        this.persist(session.workspaceId)
        return
      }
      task.state = 'failed'
      task.result = { outcome: 'failed', summary: `Could not start: ${attempt.failure.message}`, filesChanged: [] }
      this.scheduleWake(session)
    }
    this.persist(session.workspaceId)
  }

  /** What a backup is given: the task, how far the last attempt got, and where it stopped (§7.6). */
  private continuationBrief(task: TeamTask, previous: TeamAttempt, roleMessage: string): string {
    const name = this.host.name(previous.member)
    const why = previous.state === 'out-of-usage' ? 'it ran out of usage' : previous.failure?.message ? `it stopped (${previous.failure.message})` : 'it stopped'
    const tookOver = `${name} ${previous.state === 'out-of-usage' ? 'ran out of usage' : previous.state === 'stopped' ? 'stopped' : 'could not finish'}`
    return leadMessage([
      `You are continuing a task another agent started for the lead of an Ambio team, as its ${task.roleName}. ${name} worked on it first; ${why}.`,
      'Its changes are already in the checkout. Read what it did, continue from there, and finish the task yourself.',
      roleMessage,
      ...(task.sheetId ? [`The plan is on Ambio sheet ${task.sheetId}.`] : []),
      'When you are done, end with a short report: what you did, the files changed (including the earlier attempt\'s), the checks you ran and their results, and anything left.',
      'The task follows, as the lead wrote it.',
    ].filter(Boolean).join('\n\n'), task.brief, tookOver)
  }

  // ─── Turns ending ──────────────────────────────────────────────────────────

  /** A team conversation's turn ended. Returns true when the team handled what comes next. */
  async turnEnded(workspaceId: string, threadId: string, ended: EndedTurn): Promise<boolean> {
    const found = this.ofThread(workspaceId, threadId)
    if (!found) return false
    if (ended.nativeCommand) {
      if (!found.task) this.scheduleWake(found.session)
      return true
    }
    if (found.task) { await this.taskTurnEnded(found.session, found.task, threadId, ended); return true }
    return this.leadTurnEnded(found.session, ended)
  }

  private async taskTurnEnded(session: TeamSession, task: TeamTask, threadId: string, ended: EndedTurn) {
    const attempt = [...task.attempts].reverse().find(item => item.threadId === threadId && item.state === 'working')
    if (!attempt) return
    attempt.endedAt = this.now()
    if (ended.failure) attempt.failure = ended.failure
    if (ended.state === 'failed' && ended.failure?.class === 'usage_limit') {
      attempt.state = 'out-of-usage'
      this.persist(session.workspaceId)
      // The next candidate continues; with none left, the task waits for a reset (D4).
      await this.runNext(session, task, attempt.candidate + 1)
      if (task.state === 'waiting-reset') {
        this.scheduleWake(session, `${task.title}: every ${task.roleName} agent is out of usage${task.waitingUntil ? `; Ambio continues it at ${resetWords(task.waitingUntil)}` : ''}.`)
      }
      return
    }
    attempt.state = ended.state === 'completed' ? 'done' : ended.state === 'stopped' ? 'stopped' : 'failed'
    if (task.state === 'stopped') { this.persist(session.workspaceId); return }
    const summary = (ended.answer ?? '').trim()
    task.result = {
      outcome: ended.state === 'completed' ? (summary ? 'done' : 'partial') : ended.state === 'stopped' ? 'stopped' : 'failed',
      summary: summary ? cap(summary) : ended.failure?.message ?? (ended.state === 'completed' ? 'Finished without a report.' : 'Stopped before it finished.'),
      filesChanged: [...new Set(ended.filesChanged ?? [])].slice(0, 200),
      ...(task.isolation === 'worktree' && ended.rootPath ? { worktree: { path: ended.rootPath } } : {}),
    }
    task.state = ended.state === 'completed' ? 'done' : ended.state === 'stopped' ? 'stopped' : 'failed'
    task.delivered = false; task.updatedAt = this.now()
    this.persist(session.workspaceId)
    this.scheduleWake(session)
  }

  /** The lead's turn ended: fail over when it ran out, then deliver results that waited for it. */
  private async leadTurnEnded(session: TeamSession, ended: EndedTurn): Promise<boolean> {
    if (ended.state === 'failed' && ended.failure?.class === 'usage_limit') {
      const tried = new Set([session.lead.candidate])
      const choice = await this.pick(session, session.team.lead, session.lead.candidate + 1, tried)
      if (choice && choice.index >= 0) {
        // A backup lead continues the same conversation (D4); its history comes with it.
        const before = session.lead.member
        session.lead.previous = [...(session.lead.previous ?? []), { member: before, failure: ended.failure, at: this.now() }]
        session.lead.candidate = choice.index
        session.lead.member = structuredClone(session.team.lead[choice.index])
        this.persist(session.workspaceId)
        const crossing = (before.client === AMBIO_CHAT_CLIENT) !== (session.lead.member.client === AMBIO_CHAT_CLIENT)
        const text = [
          `${this.host.name(before)} led this conversation until it ran out of usage; you are taking over as the lead.`,
          this.leadBrief(session),
          this.stateNote(session),
          'Continue where the last lead left off.',
        ].join('\n\n')
        await this.host.startTurn({ workspaceId: session.workspaceId, ...(crossing ? {} : { threadId: session.lead.threadId }), member: session.lead.member, text, team: { sessionId: session.id }, ...(this.accessFor(session, session.lead.member) ? { access: this.accessFor(session, session.lead.member) } : {}) })
          .then(started => { if (started.threadId !== session.lead.threadId) this.rebindLead(session.id, started.threadId) })
        return true
      }
      // No backup lead: the conversation waits for its reset like any other (the resume scheduler).
      return false
    }
    this.scheduleWake(session)
    return false
  }

  /** The tasks and their states, for a new lead. */
  private stateNote(session: TeamSession): string {
    if (!session.tasks.length) return 'No tasks have been handed out yet.'
    return `Tasks so far:\n${session.tasks.map(task => `- ${task.id} ${task.title} (${task.roleName}): ${task.state}${task.result ? `. ${firstLine(task.result.summary)}` : ''}`).join('\n')}`
  }

  // ─── Waking the lead (§7.1 step 6, §7.6) ───────────────────────────────────

  private scheduleWake(session: TeamSession, note?: string) {
    if (note) this.notes.set(session.id, [...(this.notes.get(session.id) ?? []), note])
    const previous = this.wakeTimers.get(session.id)
    if (previous) clearTimeout(previous)
    const timer = setTimeout(() => { this.wakeTimers.delete(session.id); void this.wake(session.id) }, WAKE_BATCH_MS)
    timer.unref?.()
    this.wakeTimers.set(session.id, timer)
  }
  private notes = new Map<string, string[]>()

  /** Hand finished results to the lead: into its running turn, or as a new turn when it is idle. */
  async wake(sessionId: string) {
    const session = this.session(sessionId)
    if (!session || session.left) return
    const ready = session.tasks.filter(task => task.result && !task.delivered)
    const notes = this.notes.get(sessionId) ?? []
    if (!ready.length && !notes.length) return
    const text = this.wakeText(session, ready, notes)
    const lead = session.lead.threadId
    if (this.host.working(session.workspaceId, lead)) {
      // A lead mid-turn takes it now where its client allows; otherwise it waits for that turn to end.
      if (!await this.host.steer(session.workspaceId, lead, text).catch(() => false)) return
    } else {
      await this.host.startTurn({ workspaceId: session.workspaceId, threadId: lead, member: session.lead.member, text, team: { sessionId }, ...(this.accessFor(session, session.lead.member) ? { access: this.accessFor(session, session.lead.member) } : {}) })
    }
    for (const task of ready) task.delivered = true
    this.notes.delete(sessionId)
    this.persist(session.workspaceId)
  }

  /** The wake message (§7.6): per task, who did it, how it ended, the files and the summary. */
  wakeText(session: TeamSession, tasks: TeamTask[], notes: string[] = []): string {
    const parts = tasks.map(task => {
      const tried = task.attempts.map(attempt => this.host.name(attempt.member))
      const who = tried.length > 1 ? `${tried.at(-1)}, after ${tried.slice(0, -1).join(' then ')} ran out` : tried[0] ?? 'nobody'
      const result = task.result!
      return [
        `### ${task.title} (${task.roleName}, task ${task.id})`,
        `Done by ${who}. Outcome: ${result.outcome}.`,
        ...(result.filesChanged.length ? [`Files changed: ${result.filesChanged.slice(0, 40).join(', ')}${result.filesChanged.length > 40 ? ', and more' : ''}`] : []),
        ...(result.worktree ? [`It worked in its own worktree at ${result.worktree.path}; its changes are not in your checkout until the person applies them.`] : []),
        result.summary,
      ].join('\n')
    })
    return [
      // Several are named up front: the chat keeps only the start of a long message, and shows a line for each.
      tasks.length ? `${TEAM_WAKE_OPENERS[0]}${tasks.length > 1 ? ` Finished: ${tasks.map(task => task.id).join(', ')}` : ''}` : TEAM_WAKE_OPENERS[1],
      ...notes,
      ...parts,
      tasks.length ? 'Check the work before you answer the person. Use `team` op `send` for follow-ups.' : '',
    ].filter(Boolean).join('\n\n')
  }

  // ─── Resuming after a usage reset (§6.3) ───────────────────────────────────

  /** Tasks waiting for a reset whose time has come; called by the resume scheduler's clock. */
  async resumeWaiting(now = this.now()) {
    for (const sessions of this.sessions.values()) for (const session of sessions) {
      for (const task of session.tasks.filter(item => item.state === 'waiting-reset' && (!item.waitingUntil || Date.parse(item.waitingUntil) + 60_000 <= now))) {
        // Start again from the first candidate: whichever has reset runs.
        for (const attempt of task.attempts) if (attempt.state === 'out-of-usage') attempt.state = 'failed'
        await this.runNext(session, task, 0)
      }
    }
  }

  // ─── The view ──────────────────────────────────────────────────────────────

  private taskView(session: TeamSession, task: TeamTask, justStarted: boolean, brief = false) {
    const attempt = task.attempts.at(-1)
    return {
      task: task.id, title: task.title, role: task.role, state: task.state,
      ...(attempt ? { agent: this.host.name(attempt.member) } : {}),
      ...(task.attempts.length > 1 ? { attempts: task.attempts.map(item => `${this.host.name(item.member)}: ${item.state}`) } : {}),
      ...(task.waitingUntil ? { waitingUntil: task.waitingUntil } : {}),
      ...(task.result ? brief ? { outcome: task.result.outcome } : { result: task.result } : {}),
      ...(justStarted ? { next: 'It runs on its own. Its result comes back to you as a message when it finishes. Do not poll; end your turn when you have nothing else to do.' } : {}),
    }
  }

  private required(sessionId: string): TeamSession {
    const session = this.session(sessionId)
    if (!session) throw new Error('This team conversation is not known to Ambio.')
    if (session.left) throw new Error('One agent took this conversation back from its team, so it hands out no more work.')
    return session
  }

  dispose() { for (const timer of this.wakeTimers.values()) clearTimeout(timer) }
}

// ─── The endpoint the lead's MCP server calls ────────────────────────────────

/**
 * Loopback HTTP for the `team` tool. A CLI lead's MCP server gets a token for
 * its own session; Ambio chat's harness gets one per project and names the
 * session in each call. Nothing else can reach a team.
 */
export interface TeamEndpointOptions {
  /**
   * Where a lead's Ambio server, started from its client's own MCP settings
   * rather than by Ambio, finds the endpoint (Cursor, or Antigravity where
   * Ambio was added to it). Readable only by this user, like the daemon's token.
   */
  discoveryFile?: string
  /** The lead session a client's running turn in this folder belongs to, when exactly one does. */
  findLead?: (host: string, cwd: string) => TeamSession | undefined
  /** The conversation a client's running turn in this folder belongs to, when exactly one does. */
  findSession?: (host: string, cwd: string) => { workspaceId: string; threadId: string } | undefined
  /** The `sessions` tool (electron/agentSessions.ts), for the conversation that calls it. */
  sessions?: (workspaceId: string, threadId: string, op: unknown, args: Record<string, unknown>) => Promise<unknown>
  /** The `screen` tool (electron/agentScreen.ts), for the same conversations. */
  screen?: (workspaceId: string, threadId: string, op: unknown, args: Record<string, unknown>) => Promise<unknown>
}

export class TeamEndpoint {
  private server?: http.Server
  private url = ''
  private tokens = new Map<string, { sessionId?: string; workspaceId: string }>()
  private readonly engine: TeamEngine
  private readonly options: TeamEndpointOptions
  /** One per conversation for the `sessions` and `screen` tools; without a conversation, a project's Ambio chat harness, whose calls name theirs. */
  private conversations = new Map<string, { workspaceId: string; threadId?: string }>()
  /** Lets a server found through the discovery file ask which lead it serves, nothing more. */
  private readonly discovery = randomBytes(24).toString('hex')

  constructor(engine: TeamEngine, options: TeamEndpointOptions = {}) { this.engine = engine; this.options = options }

  async start(): Promise<string> {
    if (this.url) return this.url
    this.server = http.createServer((request, response) => { void this.handle(request, response) })
    await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', () => resolve()))
    const address = this.server.address() as { port: number }
    this.url = `http://127.0.0.1:${address.port}`
    if (this.options.discoveryFile) write(this.options.discoveryFile, { url: this.url, token: this.discovery })
    return this.url
  }

  /** A token for one lead session (CLI leads). */
  tokenFor(session: TeamSession): string {
    for (const [token, owner] of this.tokens) if (owner.sessionId === session.id) return token
    const token = randomBytes(24).toString('hex')
    this.tokens.set(token, { sessionId: session.id, workspaceId: session.workspaceId })
    return token
  }

  /** A token for a project's Ambio chat harness; calls name their session. */
  projectToken(workspaceId: string): string {
    for (const [token, owner] of this.tokens) if (!owner.sessionId && owner.workspaceId === workspaceId) return token
    const token = randomBytes(24).toString('hex')
    this.tokens.set(token, { workspaceId })
    return token
  }

  /** A token for a conversation's `sessions` and `screen` calls, or for a project's Ambio chat harness. */
  conversationToken(workspaceId: string, threadId?: string): string {
    for (const [token, owner] of this.conversations) if (owner.workspaceId === workspaceId && owner.threadId === threadId) return token
    const token = randomBytes(24).toString('hex')
    this.conversations.set(token, { workspaceId, ...(threadId ? { threadId } : {}) })
    return token
  }

  private owner<T>(token: unknown, tokens: ReadonlyMap<string, T>): T | undefined {
    if (typeof token !== 'string') return undefined
    for (const [known, owner] of tokens) {
      const a = Buffer.from(known), b = Buffer.from(token)
      if (a.length === b.length && timingSafeEqual(a, b)) return owner
    }
    return undefined
  }

  private async handle(request: http.IncomingMessage, response: http.ServerResponse) {
    const reply = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)) }
    try {
      if (request.method !== 'POST' || !['/team', '/team/claim', '/sessions', '/screen'].includes(request.url ?? '')) return reply(404, { error: 'Not found.' })
      let raw = ''
      for await (const chunk of request) { raw += chunk; if (raw.length > 256 * 1024) return reply(413, { error: 'Too large.' }) }
      const body = JSON.parse(raw || '{}')
      if (request.url === '/team/claim') {
        // A server found through the discovery file: the lead token for its client's turn in its folder, if one is running.
        const given = Buffer.from(String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, ''))
        const known = Buffer.from(this.discovery)
        if (given.length !== known.length || !timingSafeEqual(given, known)) return reply(401, { error: 'Not allowed.' })
        const named = typeof body.host === 'string' && typeof body.cwd === 'string'
        const session = named ? this.options.findLead?.(body.host, body.cwd) : undefined
        const conversation = named ? this.options.findSession?.(body.host, body.cwd) : undefined
        return session || conversation ? reply(200, {
          ...(session ? { token: this.tokenFor(session) } : {}), ...(conversation ? { sessions: this.conversationToken(conversation.workspaceId, conversation.threadId) } : {}),
        }) : reply(404, { error: 'No Ambio conversation is running here.' })
      }
      if (request.url === '/sessions' || request.url === '/screen') {
        const tool = request.url === '/screen' ? this.options.screen : this.options.sessions
        const caller = this.owner(String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, ''), this.conversations)
        if (!caller || !tool) return reply(401, { error: 'This conversation cannot use this tool.' })
        // Only Ambio chat's harness names its caller, and only a chat of its own project (the call finds its running turn).
        const threadId = caller.threadId ?? (typeof body.from === 'string' && body.from.startsWith('chat:') ? body.from : undefined)
        if (!threadId) return reply(400, { error: 'Pass `from`: your own session id, from your instructions.' })
        return reply(200, await tool(caller.workspaceId, threadId, body.op, body.args && typeof body.args === 'object' ? body.args : {}))
      }
      const owner = this.owner(String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, ''), this.tokens)
      if (!owner) return reply(401, { error: 'This conversation is not a team lead.' })
      const sessionId = owner.sessionId ?? (typeof body.session === 'string' ? body.session : '')
      const session = this.engine.session(sessionId)
      if (!session || session.workspaceId !== owner.workspaceId) return reply(403, { error: 'This conversation is not a team lead. Only a conversation started with a team can hand out tasks.' })
      const args = body.args ?? {}
      const result = body.op === 'roles' ? this.engine.roles(sessionId)
        : body.op === 'delegate' ? await this.engine.delegate(sessionId, args)
          : body.op === 'status' ? this.engine.status(sessionId, args.task)
            : body.op === 'send' ? await this.engine.send(sessionId, args.task, args.message)
              : body.op === 'cancel' ? await this.engine.cancel(sessionId, args.task)
                : undefined
      if (result === undefined) return reply(400, { error: 'Unknown op. Use roles, delegate, status, send or cancel.' })
      reply(200, result)
    } catch (error) {
      reply(400, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  stop() {
    this.server?.close()
    if (this.options.discoveryFile) fs.rmSync(this.options.discoveryFile, { force: true })
  }
}

function cap(text: string): string {
  return text.length <= RESULT_CHARS ? text : `${text.slice(0, RESULT_CHARS)}\n[The report goes on; the full text is in the task's conversation, or ask with team op status.]`
}
function firstLine(text: string) { return text.split(/\r?\n/).find(line => line.trim())?.trim().slice(0, 160) ?? '' }
function write(file: string, value: unknown) {
  fs.mkdirSync(join(file, '..'), { recursive: true })
  const temp = `${file}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 })
  fs.renameSync(temp, file)
}
function valid(session: any): session is TeamSession {
  return session && typeof session.id === 'string' && session.team && session.lead && Array.isArray(session.tasks)
}
export type { TeamResult }
