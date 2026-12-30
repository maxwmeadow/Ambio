import fs from 'node:fs'
import { join } from 'node:path'
import { AGENT_ACCESS, CHAT_DELIVERY, accessAtMost, type AgentAccess, type ModelOption } from '../src/shared/agentDelivery.ts'
import { CARD_ANSWERS, requestTitle, saidRequest, sessionMessage, sessionNews, type SessionLink, type SessionNews } from '../src/shared/agentSessions.ts'
import type { ConversationHit } from '../src/shared/conversationSearch.ts'
import type { ConversationSummary, EffectiveCapability } from '../src/shared/remote/changes.ts'
import { effectiveCapability, within } from '../src/shared/remote/routes.ts'
import type { ConversationState, TurnState } from '../src/shared/remote/projection.ts'
import { AMBIO_CHAT_CLIENT } from '../src/shared/agentTeams.ts'
import type { EndedTurn } from './agentTeams.ts'

/**
 * The `sessions` tool (WORK `agent-sessions`): an agent finds, reads, starts,
 * messages and stops the person's sessions. It keeps who started whom, asks the
 * person where their access level or another project calls for it, and wakes
 * the session that asked when one it started finishes. Everything a session is
 * (its messages, its runs, its models) belongs to the host (main.ts).
 */

/** The most sessions agents may have running at once in a project: a loop stops here. */
export const MAX_RUNNING = 10
/** How long a call waits for the person: under the minute some clients give a tool. */
const ASK_WAIT_MS = 30_000
const WAKE_BATCH_MS = 1500
/** How soon an answer is offered again to a turn that was not taking messages. */
const ANSWER_AGAIN_MS = 3000
const MESSAGE_CHARS = 24_000
const RESULT_CHARS = 8000
const READ_CHARS = 24_000

export interface SessionCaller {
  client: string
  /** What its turn may do without asking. Ambio chat has no levels and asks. */
  access: AgentAccess
  /** A /plan turn changes nothing, so it starts nothing. */
  planning: boolean
  /** It does a team's task, which it may not hand on. */
  teamTask: boolean
  model?: string
  thinking?: string
  /** What this turn was asked, which names the session until its record is written. */
  request?: string
}

/** What allowing a card opens, which a phone's own limits must cover. */
export interface CardReach {
  /** The agents that go on once it is allowed, each at its level; none for a client's own. */
  runs: { client: string; access?: AgentAccess }[]
  /** Another project the session may then read. */
  reads?: string
}

/** The most any of a card's agents could do without asking. */
export const cardAllows = ({ runs }: CardReach): EffectiveCapability =>
  runs.map(run => run.client === AMBIO_CHAT_CLIENT ? effectiveCapability(CHAT_DELIVERY) : effectiveCapability(run.client, run.access))
    .reduce((most, one) => within(one, most) ? most : one, 'read-only')

export interface SessionClient {
  id: string
  label: string
  /** The access levels it offers; none for a client that has only its own. */
  levels?: readonly AgentAccess[]
  /** Without levels, whether it asks the person itself before it changes anything. */
  asks?: boolean
}

/** A saved team a session can start with. */
export interface SessionTeam {
  id: string
  name: string
  /** Its lead as the person reads it, with the model. */
  leadName: string
  /** The client that would lead now; unset when none of its leads can run. */
  lead?: string
  roles: string[]
  /** Every client that may work in it, backups included. */
  clients: SessionClient[]
}

/** An agent of a session and the level it runs at; none for a client's own. */
export type SessionSeat = CardReach['runs'][number]

export interface SessionStart {
  workspaceId: string
  threadId?: string
  client: string
  model?: string
  thinking?: string
  access?: AgentAccess
  where?: 'here' | 'worktree'
  text: string
  title?: string
  /** Starts the conversation with this team, led by `client`; each client at its level. */
  team?: { id: string; access: Record<string, AgentAccess> }
  /** Told a new conversation's id before its agent starts. */
  created?: (threadId: string) => void
}

export interface SessionHost {
  projects(): Array<{ id: string; name: string }>
  /** Every session of a project the person can see; no setup mapping, no team tasks. */
  list(workspaceId: string): ConversationSummary[]
  summary(id: string): ConversationSummary | undefined
  /** The same, reading an old conversation back from its saved run first when it has to. */
  find(id: string): Promise<ConversationSummary | undefined>
  search(workspaceId: string, query: string, limit: number): Promise<ConversationHit[]>
  read(id: string): Promise<ConversationState | undefined>
  /** The turn a session is running now. */
  caller(workspaceId: string, threadId: string): SessionCaller | undefined
  /** How a session last ran, to run it that way again; `team`, those its lead can hand work to. */
  last(workspaceId: string, threadId: string): { client: string; model?: string; thinking?: string; access?: AgentAccess; team?: SessionSeat[] } | undefined
  /** The clients that can start here now. */
  clients(): SessionClient[]
  teams(): SessionTeam[]
  models(client: string): Promise<ModelOption[]>
  startTurn(input: SessionStart): Promise<{ threadId: string }>
  steer(workspaceId: string, threadId: string, text: string): Promise<boolean>
  working(workspaceId: string, threadId: string): boolean
  stop(workspaceId: string, threadId: string): Promise<void>
  /** A card in the session; `gone` when it went away unanswered. */
  ask(workspaceId: string, threadId: string, card: { client: string; title: string; detail: string } & CardReach, signal: AbortSignal): Promise<'allow' | 'deny' | 'gone'>
  changed?(workspaceId: string, links: SessionLink[]): void
  /** The person's answers a session took in (`received`), or keeps for when its turn ends. */
  told?(workspaceId: string, ids: string[], how: 'received' | 'later'): void
  now?(): number
}

/** A session that owes another its answer. */
interface Awaited { session: string; by: string; title: string; news?: SessionNews }
/** A message that waits for its session's turn to end. */
interface Held { to: string; from: string; text: string; access?: AgentAccess }
/** What the person answered a question a session pinned (electron/agentQuestions.ts). */
interface Answered { to: string; id: string; text: string }
/** The session a card's action started or wrote to. */
const startedSession = (result: unknown): string | undefined => {
  const session = (result as { session?: unknown } | undefined)?.session
  return typeof session === 'string' ? session : undefined
}

interface Saved { links: SessionLink[]; awaited: Awaited[]; held: Held[]; notes: Array<{ to: string; news: SessionNews }>; answers: Answered[] }

/** The host's own name for Ambio chat is not one an agent can start. */
const clientOf = (client: string) => client === CHAT_DELIVERY ? AMBIO_CHAT_CLIENT : client
const level = (access: AgentAccess) => AGENT_ACCESS.findIndex(item => item.id === access)
const lower = (a: AgentAccess, b: AgentAccess) => level(a) <= level(b) ? a : b
/** What an agent could do without asking. */
const reach = (seat: SessionSeat): AgentAccess => seat.access ?? (clientOf(seat.client) === AMBIO_CHAT_CLIENT ? 'confirm' : 'full')
const levelName = (access: AgentAccess) => AGENT_ACCESS.find(item => item.id === access)!.label
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const cut = (value: string, max: number) => value.length <= max ? value : `${value.slice(0, max)}\n[Cut here.]`

export class AgentSessions {
  private readonly dir: string
  private readonly host: SessionHost
  private readonly saved = new Map<string, Saved>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  /** Turns that would not start to hear an answer, by session. */
  private readonly refused = new Map<string, number>()
  /** Cards on screen, by the session that raised them and what they are for. */
  private readonly asking = new Map<string, { thread: string; stop: AbortController }>()
  /** Projects the person let a session read, until Ambio closes. */
  private readonly readable = new Set<string>()
  /** Sessions the person stopped, or that ran out of usage: news waits until they run again. */
  private readonly quiet = new Set<string>()
  private readonly askWait: number
  private readonly wakeWait: number

  constructor(dir: string, host: SessionHost, options: { askWaitMs?: number; wakeWaitMs?: number } = {}) {
    this.dir = join(dir, 'sessions')
    this.host = host
    this.askWait = options.askWaitMs ?? ASK_WAIT_MS
    this.wakeWait = options.wakeWaitMs ?? WAKE_BATCH_MS
  }

  // ─── Who started whom ──────────────────────────────────────────────────────

  links(workspaceId: string): SessionLink[] { return structuredClone(this.of(workspaceId).links) }
  parentOf(workspaceId: string, id: string): string | undefined { return this.of(workspaceId).links.find(link => link.id === id)?.parentId }

  private startedBy(workspaceId: string, id: string, ancestor: string): boolean {
    const seen = new Set<string>()
    for (let at = this.parentOf(workspaceId, id); at && !seen.has(at); at = this.parentOf(workspaceId, at)) {
      if (at === ancestor) return true
      seen.add(at)
    }
    return false
  }

  private file(workspaceId: string) { return join(this.dir, `${workspaceId.replace(/[^\w.-]/g, '_')}.json`) }

  private of(workspaceId: string): Saved {
    let saved = this.saved.get(workspaceId)
    if (!saved) {
      let read: Partial<Saved> = {}
      try { read = JSON.parse(fs.readFileSync(this.file(workspaceId), 'utf8')) } catch { /* none yet */ }
      const list = <T>(value: unknown) => Array.isArray(value) ? value as T[] : []
      saved = { links: list(read.links), awaited: list(read.awaited), held: list(read.held), notes: list(read.notes), answers: list(read.answers) }
      this.saved.set(workspaceId, saved)
    }
    return saved
  }

  private persist(workspaceId: string) {
    fs.mkdirSync(this.dir, { recursive: true })
    const file = this.file(workspaceId)
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(this.of(workspaceId), null, 2), { mode: 0o600 })
    fs.renameSync(`${file}.tmp`, file)
  }

  // ─── The tool ──────────────────────────────────────────────────────────────

  async call(workspaceId: string, threadId: string, op: unknown, args: Record<string, unknown>): Promise<unknown> {
    const caller = this.host.caller(workspaceId, threadId)
    if (!caller) throw new Error('This session has no turn running in Ambio.')
    const me = { workspaceId, threadId, caller }
    switch (op) {
      case 'list': return this.list(me, args)
      case 'search': return this.search(me, args)
      case 'read': return this.read(me, args)
      case 'start': return this.start(me, args)
      case 'send': return this.send(me, args)
      case 'stop': return this.stop(me, args)
      default: throw new Error('Unknown op. Use list, search, read, start, send or stop.')
    }
  }

  private titleOf(id: string, request?: string) { return this.host.summary(id)?.title?.trim() || requestTitle(request ?? '') || 'Untitled' }

  /** The project a call names, once the person allows it; the caller's own needs no asking. */
  private async project(me: Me, named: unknown): Promise<{ id: string; name: string } | { waiting: unknown }> {
    const wanted = text(named).toLowerCase()
    const projects = this.host.projects()
    const own = projects.find(project => project.id === me.workspaceId)
    if (!wanted || wanted === me.workspaceId.toLowerCase() || wanted === own?.name.toLowerCase()) return { id: me.workspaceId, name: own?.name ?? 'this project' }
    const matches = projects.filter(project => project.id.toLowerCase() === wanted || project.name.toLowerCase() === wanted)
    if (!matches.length) throw new Error('Ambio has no project with that name.')
    if (matches.length > 1) throw new Error(`More than one project has that name. Use its id: ${matches.map(project => project.id).join(', ')}.`)
    const [project] = matches
    const key = `${me.threadId}\0${project.id}`
    if (this.readable.has(key)) return project
    const answer = await this.approve(me, `read ${project.id}`, {
      title: `Read your sessions in ${project.name}`,
      detail: 'It could list, search and read every session there until Ambio closes. It cannot change them.',
      reads: project.id,
    }, async () => { this.readable.add(key); return undefined }, `You can read sessions in ${project.name} now.`)
    return answer.done ? project : { waiting: answer.waiting }
  }

  private async list(me: Me, args: Record<string, unknown>) {
    const project = await this.project(me, args.project)
    if ('waiting' in project) return project.waiting
    const links = new Map(this.of(project.id).links.map(link => [link.id, link.parentId]))
    const all = this.host.list(project.id)
    const limit = Math.min(Math.max(1, Math.floor(Number(args.limit)) || 30), 100)
    return {
      sessions: all.slice(0, limit).map(item => ({
        session: item.id, title: item.title?.trim() || 'Untitled', client: clientOf(item.client), state: stateOf(item), last: new Date(item.updatedAt).toISOString(),
        ...(links.has(item.id) ? { startedBy: links.get(item.id) } : {}), ...(item.id === me.threadId ? { you: true } : {}),
      })),
      ...(all.length > limit ? { more: all.length - limit } : {}),
      ...(project.id === me.workspaceId ? { clients: this.host.clients().map(client => client.id), ...this.teamsOffered() } : {}),
    }
  }

  private teamsOffered() {
    const teams = this.host.teams().filter(team => team.lead).map(({ name, roles }) => ({ name, roles }))
    return teams.length ? { teams } : {}
  }

  /** The team a call names, and who would lead it. */
  private team(named: string): SessionTeam & { lead: string } {
    const teams = this.host.teams()
    const matches = teams.filter(team => team.id === named || team.name.toLowerCase() === named.toLowerCase())
    if (!matches.length) throw new Error(teams.length ? `The person has no team "${named}". Use one of: ${teams.map(team => team.name).join(', ')}.` : 'The person has no saved teams.')
    if (matches.length > 1) throw new Error(`More than one team has that name. Use its id: ${matches.map(team => team.id).join(', ')}.`)
    const [team] = matches
    if (!team.lead) throw new Error(`None of ${team.name}’s leads can run here now.`)
    return { ...team, lead: team.lead }
  }

  /** The level a client gets from this caller: no higher than its own, else a note for the person, who is then asked. */
  private seat(me: Me, client: SessionClient): SessionSeat & { over?: string } {
    if (!client.levels) return { client: client.id, ...(!client.asks && me.caller.access !== 'full' ? { over: `${client.label} runs with full access.` } : {}) }
    const access = accessAtMost(me.caller.access, client.levels)
    return access ? { client: client.id, access } : { client: client.id, access: client.levels[0], over: `${client.label} runs at ${levelName(client.levels[0])}, its lowest level.` }
  }

  private async search(me: Me, args: Record<string, unknown>) {
    const query = text(args.query)
    if (!query) throw new Error('Give the words to look for in `query`.')
    const project = await this.project(me, args.project)
    if ('waiting' in project) return project.waiting
    const seen = new Set(this.host.list(project.id).map(item => item.id))
    const hits = (await this.host.search(project.id, query, 20)).filter(hit => seen.has(hit.conversationId) || !this.host.summary(hit.conversationId))
    return {
      found: hits.map(hit => ({ session: hit.conversationId, title: hit.title, client: clientOf(hit.client), at: new Date(hit.at).toISOString(), ...(hit.turnId ? { turn: hit.turnId } : {}), in: hit.part, text: hit.snippet })),
      ...(hits.length ? { next: 'read a session, with its turn to see that part.' } : {}),
    }
  }

  private async read(me: Me, args: Record<string, unknown>) {
    const summary = await this.known(args.session)
    if (summary.workspaceId !== me.workspaceId) {
      const project = await this.project(me, summary.workspaceId)
      if ('waiting' in project) return project.waiting
    }
    const state = await this.host.read(summary.id)
    if (!state) throw new Error('That session can no longer be read.')
    const about = { session: summary.id, title: summary.title?.trim() || 'Untitled', client: clientOf(summary.client), state: stateOf(summary) }
    const turns = state.turns
    const wanted = text(args.turn)
    if (wanted) {
      const turn = turns.find(item => item.id === wanted)
      if (!turn) throw new Error('That session has no such turn.')
      return { ...about, turn: turnView(turn, READ_CHARS, true) }
    }
    const before = text(args.before)
    const end = before ? turns.findIndex(item => item.id === before) : turns.length
    if (end < 0) throw new Error('That session has no such turn.')
    // The latest turns that fit, oldest first; the newest always shows.
    const shown: ReturnType<typeof turnView>[] = []
    let left = READ_CHARS, at = end
    while (at > 0 && shown.length < 20) {
      const view = turnView(turns[at - 1], RESULT_CHARS, false)
      const size = JSON.stringify(view).length
      if (shown.length && size > left) break
      shown.unshift(view); left -= size; at--
    }
    return {
      ...about, turns: shown,
      ...(at > 0 ? { earlier: at, next: `Pass before "${turns[at].id}" for earlier turns.` } : {}),
    }
  }

  private async start(me: Me, args: Record<string, unknown>) {
    this.mayAct(me)
    const message = this.message(args.message)
    const named = text(args.team)
    if (named && (text(args.client) || text(args.model) || text(args.thinking))) throw new Error('A team has its own agents and models. Leave out client, model and thinking.')
    const team = named ? this.team(named) : undefined
    const clients = this.host.clients()
    const id = team?.lead ?? (text(args.client) || me.caller.client)
    const client = clients.find(item => item.id === id) ?? clients.find(item => item.label.toLowerCase() === id.toLowerCase())
    if (!client) throw new Error(`${id} cannot start here now. Use one of: ${clients.map(item => item.id).join(', ')}.`)
    const chosen = team ? {} : await this.model(me, client, args)
    const running = this.of(me.workspaceId).links.filter(link => this.host.working(me.workspaceId, link.id)).length
    if (running >= MAX_RUNNING) throw new Error(`${running} sessions agents started are running, the most at once in a project. Wait for one to finish or stop one.`)
    const where = args.where === 'worktree' ? 'worktree' as const : 'here' as const
    const title = text(args.title).slice(0, 80) || message.split(/\r?\n/)[0].slice(0, 80)
    const sheet = text(args.sheet)
    // The lead first, then everyone it could hand work to.
    const seats = [client, ...(team?.clients.filter(item => item.id !== client.id) ?? [])].map(item => this.seat(me, item))
    const { access } = seats[0]
    const body = sheet ? `${message}\n\nThe plan is on Ambio sheet ${sheet}; read its current revision with Ambio's tools.` : message
    const begin = async () => {
      // A card can wait a long time: whoever joined the team since then was not allowed, and has no level here.
      if (team && this.team(team.id).clients.some(item => !seats.some(seat => seat.client === item.id))) throw new Error(`${team.name} has other agents now. Start the session again.`)
      let started = ''
      const link = (threadId: string) => {
        if (started) return
        started = threadId
        const saved = this.of(me.workspaceId)
        saved.links.push({ id: threadId, parentId: me.threadId, startedAt: this.host.now?.() ?? Date.now(), client: client.id })
        this.expect(me, threadId, title)
        this.persist(me.workspaceId)
        this.host.changed?.(me.workspaceId, this.links(me.workspaceId))
      }
      try {
        const turn = await this.host.startTurn({
          workspaceId: me.workspaceId, client: client.id, ...chosen, ...(access ? { access } : {}), where, title,
          ...(team ? { team: { id: team.id, access: Object.fromEntries(seats.flatMap(seat => seat.access ? [[seat.client, seat.access]] : [])) } } : {}),
          text: sessionMessage({ id: me.threadId, title: this.titleOf(me.threadId, me.caller.request) }, body, true), created: link,
        })
        link(turn.threadId)
        return { session: turn.threadId, title, ...(team ? { team: team.name } : { client: client.id }), next: 'It runs on its own, and you get a message when it finishes. Do not poll; end your turn when you have nothing else to do.' }
      } catch (error) {
        if (started) {
          const saved = this.of(me.workspaceId)
          saved.links = saved.links.filter(item => item.id !== started)
          saved.awaited = saved.awaited.filter(item => item.session !== started)
          this.persist(me.workspaceId)
          this.host.changed?.(me.workspaceId, this.links(me.workspaceId))
        }
        throw error
      }
    }
    // One that cannot go as low as the caller would do more than the caller may.
    const over = seats.flatMap(seat => seat.over ?? [])
    if (!asksPerson(me.caller) && !over.length) return begin()
    const own = where === 'worktree' ? ', in its own worktree' : ''
    const who = team ? `With your team ${team.name}${own}. ${team.leadName} leads. Roles: ${team.roles.join(', ')}.` : `With ${client.label}${chosen.model ? `, ${chosen.model}` : ''}${own}.`
    const answer = await this.approve(me, `start ${title}`, {
      title: `Start a session: ${title}`,
      detail: cut([who, ...over, '', body].join('\n'), 7000),
      runs: seats.map(({ over: _over, ...seat }) => seat),
    }, begin)
    return answer.done ? answer.result : answer.waiting
  }

  private async send(me: Me, args: Record<string, unknown>) {
    this.mayAct(me)
    const target = await this.known(args.session)
    if (target.workspaceId !== me.workspaceId) throw new Error('You can read sessions in other projects, not message them.')
    if (target.id === me.threadId) throw new Error('That is this session.')
    const message = this.message(args.message)
    const last = this.host.last(me.workspaceId, target.id)
    const clients = this.host.clients()
    const client = clients.find(item => item.id === (last?.client ?? clientOf(target.client)))
    if (!client) throw new Error('That session’s agent cannot run here now.')
    // Never above the caller: a session with more access must not become a way around its level.
    const team = last?.team ?? []
    const theirs = last?.access ?? (client.asks ? 'confirm' : 'full')
    const most = team.map(reach).reduce((high, one) => level(one) > level(high) ? one : high, theirs)
    const access = client.levels ? accessAtMost(lower(me.caller.access, theirs), client.levels) : undefined
    const working = this.host.working(me.workspaceId, target.id)
    // A new turn can run its lead lower, but what the lead hands on runs at the team's own levels.
    const more = (!client.asks && level(theirs) > level(me.caller.access) && (working || !access)) || team.some(seat => level(reach(seat)) > level(me.caller.access))
    const mine = this.startedBy(me.workspaceId, target.id, me.threadId)
    // A session that this one answers to hears the message, and owes nothing back.
    const reports = !this.startedBy(me.workspaceId, me.threadId, target.id)
    const body = sessionMessage({ id: me.threadId, title: this.titleOf(me.threadId, me.caller.request) }, message, reports)
    const title = this.titleOf(target.id)
    const deliver = async () => {
      if (reports) this.expect(me, target.id, title)
      const next = reports ? { next: 'You get a message when it answers. Do not poll.' } : {}
      if (this.host.working(me.workspaceId, target.id)) {
        if (await this.host.steer(me.workspaceId, target.id, body).catch(() => false)) { this.persist(me.workspaceId); return { session: target.id, sent: 'into its running turn', ...next } }
        this.of(me.workspaceId).held.push({ to: target.id, from: me.threadId, text: body, ...(access ? { access } : {}) })
        this.persist(me.workspaceId)
        return { session: target.id, sent: 'to be read when its turn ends', ...next }
      }
      this.persist(me.workspaceId)
      try { await this.turn(me.workspaceId, target.id, body, access) } catch (error) { this.forget(me.workspaceId, target.id, me.threadId); throw error }
      return { session: target.id, sent: 'as a new turn', ...next }
    }
    if (!more && (!asksPerson(me.caller) || mine)) return deliver()
    const answer = await this.approve(me, `send ${target.id} ${message}`, {
      title: `Message the session ${title}`, about: target.id,
      detail: cut([...(more ? [`That session has more access than this one: ${team.length ? `its team can work at ${levelName(most)}` : client.levels ? levelName(theirs) : `${client.label} runs with full access`}.`, ''] : []), message].join('\n'), 7000),
      // Into a running turn, or at its own level when it has none low enough.
      runs: [{ client: client.id, ...(client.levels ? { access: working || !access ? theirs : access } : {}) }, ...team],
    }, deliver)
    return answer.done ? answer.result : answer.waiting
  }

  private async stop(me: Me, args: Record<string, unknown>) {
    this.mayAct(me)
    const target = await this.known(args.session)
    if (!this.startedBy(me.workspaceId, target.id, me.threadId)) throw new Error('You can stop only sessions you started. Ask the person to stop this one.')
    if (!this.host.working(me.workspaceId, target.id)) return { session: target.id, state: 'not running' }
    // The session that stops it knows; nobody needs waking about it.
    this.forget(me.workspaceId, target.id, me.threadId)
    await this.host.stop(me.workspaceId, target.id)
    return { session: target.id, state: 'stopped' }
  }

  // ─── Rules ─────────────────────────────────────────────────────────────────

  private mayAct({ caller }: Me) {
    if (caller.planning) throw new Error('This turn only plans. Put the sessions you would start in the plan.')
    if (caller.teamTask) throw new Error('This is a team task: do it yourself. You can still list, search and read sessions.')
  }

  private message(value: unknown): string {
    const message = text(value)
    if (!message) throw new Error('Write the message: the other session does not see this conversation.')
    if (message.length > MESSAGE_CHARS) throw new Error(`Keep the message under ${MESSAGE_CHARS.toLocaleString('en-US')} characters; point to files or a sheet instead of pasting them.`)
    return message
  }

  private async known(value: unknown): Promise<ConversationSummary> {
    const id = text(value)
    if (!id) throw new Error('Give the session’s id, from list or search.')
    const summary = await this.host.find(id)
    if (!summary || !this.host.list(summary.workspaceId).some(item => item.id === id)) throw new Error('Ambio has no session with that id. Use list or search to find it.')
    return summary
  }

  private async model(me: Me, client: SessionClient, args: Record<string, unknown>): Promise<{ model?: string; thinking?: string }> {
    const wanted = text(args.model), thinking = text(args.thinking)
    // The same client goes on as this session does unless told otherwise.
    if (!wanted && client.id === me.caller.client && me.caller.model) {
      return { model: me.caller.model, ...(thinking || me.caller.thinking ? { thinking: thinking || me.caller.thinking } : {}) }
    }
    if (!wanted) {
      if (thinking) throw new Error('Choose a model to set its thinking level.')
      return {}
    }
    const models = await this.host.models(client.id).catch(() => [] as ModelOption[])
    const model = models.find(item => item.id === wanted) ?? models.find(item => item.label.toLowerCase() === wanted.toLowerCase())
    if (!model) throw new Error(models.length ? `${client.label} has no model "${wanted}". Use one of: ${models.slice(0, 40).map(item => item.id).join(', ')}.` : `${client.label}’s models could not be read. Leave out the model to use its default.`)
    if (thinking && !model.thinkingLevels?.some(item => item.id === thinking)) {
      throw new Error(model.thinkingLevels?.length ? `${model.id} has these thinking levels: ${model.thinkingLevels.map(item => item.id).join(', ')}.` : `${model.id} has no thinking levels.`)
    }
    return { model: model.id, ...(thinking ? { thinking } : {}) }
  }

  /**
   * Asks the person with a card in this session. A quick answer comes back in
   * the call. A later one arrives as a message, since clients give a tool about
   * a minute; the card stays when the turn ends.
   */
  private async approve<T>(me: Me, what: string, card: { title: string; detail: string; runs?: SessionSeat[]; reads?: string; about?: string }, run: () => Promise<T>, allowed?: string): Promise<{ done: true; result: T } | { done: false; waiting: unknown }> {
    const waiting = { waiting: 'The person has a card to allow this and has not answered yet. Do not ask again: you get a message when they do. Carry on with something else, or end your turn.' }
    const key = `${me.threadId}\0${what}`
    if (this.asking.has(key)) return { done: false, waiting }
    const stop = new AbortController()
    this.asking.set(key, { thread: me.threadId, stop })
    const answered = this.host.ask(me.workspaceId, me.threadId, { client: me.caller.client, title: card.title.slice(0, 390), detail: card.detail, runs: [{ client: me.caller.client, access: me.caller.access }, ...(card.runs ?? [])], ...(card.reads ? { reads: card.reads } : {}) }, stop.signal)
      .catch(() => 'gone' as const).finally(() => this.asking.delete(key))
    let timer: ReturnType<typeof setTimeout> | undefined
    const quick = await Promise.race([answered, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), this.askWait) })])
    clearTimeout(timer)
    if (quick === 'allow') return { done: true, result: await run() }
    if (quick) throw new Error(quick === 'deny' ? 'The person said no. Do not try it another way; ask them what they would like instead.' : 'The card closed before the person answered. Nothing was done.')
    void answered.then(async answer => {
      if (answer === 'gone') return
      // Named after the session it is about, so the line can open it; without one, after this one.
      const tell = (words: string, body?: string, about = card.about ?? me.threadId) => {
        this.of(me.workspaceId).notes.push({ to: me.threadId, news: { id: about, title: card.title, words, ...(body ? { body } : {}) } })
        this.persist(me.workspaceId)
        this.schedule(me.workspaceId, me.threadId)
      }
      if (answer === 'deny') return tell(CARD_ANSWERS.denied)
      try {
        const result = await run()
        tell(CARD_ANSWERS.allowed, allowed ?? (result === undefined ? undefined : JSON.stringify(result)), startedSession(result))
      } catch (error) { tell(CARD_ANSWERS.failed, error instanceof Error ? error.message : String(error)) }
    })
    return { done: false, waiting }
  }

  // ─── Coming back with the answer ───────────────────────────────────────────

  private expect(me: Me, session: string, title: string) {
    this.forget(me.workspaceId, session, me.threadId)
    this.of(me.workspaceId).awaited.push({ session, by: me.threadId, title })
  }

  private forget(workspaceId: string, session: string, by: string) {
    const saved = this.of(workspaceId)
    saved.awaited = saved.awaited.filter(item => item.session !== session || item.by !== by)
    this.persist(workspaceId)
  }

  private turn(workspaceId: string, threadId: string, body: string, access?: AgentAccess) {
    const last = this.host.last(workspaceId, threadId)
    const known = this.host.summary(threadId)?.client
    const client = last?.client ?? (known && clientOf(known))
    if (!client) throw new Error('That session’s agent is not known.')
    const at = access ?? last?.access
    return this.host.startTurn({
      workspaceId, threadId, client, ...(last?.model ? { model: last.model } : {}), ...(last?.thinking ? { thinking: last.thinking } : {}), ...(at ? { access: at } : {}), text: body,
    })
  }

  /** Any session's turn ended. `continues`: Ambio starts its next turn itself, as a team's or a planned one. */
  turnEnded(workspaceId: string, threadId: string, ended: EndedTurn, continues = false): void {
    const saved = this.of(workspaceId)
    const outOfUsage = ended.failure?.class === 'usage_limit'
    if (ended.state === 'stopped') for (const item of this.asking.values()) if (item.thread === threadId) item.stop.abort()
    if (ended.state === 'stopped' || outOfUsage) this.quiet.add(`${workspaceId}\0${threadId}`)
    else this.quiet.delete(`${workspaceId}\0${threadId}`)
    // What it owes waits while it does: for sessions of its own, a message already on its way, or its usage.
    const mine = saved.awaited.filter(item => item.by === threadId && !item.news && this.host.working(workspaceId, item.session))
    const more = ended.state === 'completed' && (continues || mine.length > 0 || saved.held.some(item => item.to === threadId)
      || saved.awaited.some(item => item.by === threadId && item.news) || saved.notes.some(item => item.to === threadId) || saved.answers.some(item => item.to === threadId))
    if (!more) for (const item of saved.awaited.filter(entry => entry.session === threadId && !entry.news)) {
      const answer = (ended.answer ?? '').trim()
      const files = [...new Set(ended.filesChanged ?? [])]
      if (outOfUsage) {
        // Told once; its answer still comes when it goes on after the reset.
        saved.notes.push({ to: item.by, news: { id: threadId, title: item.title, words: 'It ran out of usage. Its answer comes when it continues.' } })
        this.schedule(workspaceId, item.by)
        continue
      }
      item.news = {
        id: threadId, title: item.title,
        words: ended.state === 'completed' ? 'Its turn ended.' : ended.state === 'stopped' ? 'It was stopped.' : 'It failed.',
        body: [
          ...(files.length ? [`Files changed: ${files.slice(0, 40).join(', ')}${files.length > 40 ? ', and more' : ''}`] : []),
          ...(ended.rootPath && ended.worktree ? [`It works in its own worktree at ${ended.rootPath}; its changes are not in your checkout.`] : []),
          answer ? answer.length > RESULT_CHARS ? `${answer.slice(0, RESULT_CHARS)}\n[It goes on; read the session for the rest.]` : answer : ended.failure?.message ?? 'It left no answer.',
        ].join('\n'),
      }
      this.schedule(workspaceId, item.by)
    }
    // A session cut off with Ambio never reports: what it left behind is told when this one next stops.
    for (const item of saved.awaited) {
      if (item.by !== threadId || item.news || this.host.working(workspaceId, item.session) || !this.interrupted(item.session)) continue
      item.news = { id: item.session, title: item.title, words: 'It was cut off when Ambio closed.', body: 'Read it to see how far it got, or send it a message to continue.' }
    }
    this.persist(workspaceId)
    this.schedule(workspaceId, threadId)
  }

  /** A session goes on in another conversation: its team's backup lead runs where the first could not. */
  moved(workspaceId: string, from: string, to: string): void {
    const saved = this.of(workspaceId)
    for (const link of saved.links) { if (link.id === from) link.id = to; if (link.parentId === from) link.parentId = to }
    for (const item of saved.awaited) { if (item.session === from) item.session = to; if (item.by === from) item.by = to }
    for (const item of [...saved.held, ...saved.notes, ...saved.answers]) if (item.to === from) item.to = to
    this.persist(workspaceId)
    this.host.changed?.(workspaceId, this.links(workspaceId))
  }

  private interrupted(id: string) { return ['interrupted', 'unknown'].includes(this.host.summary(id)?.lastOutcome ?? '') }

  /** Messages that waited for this session's turn to end, together as its next one. */
  private async deliverHeld(workspaceId: string, threadId: string): Promise<boolean> {
    const saved = this.of(workspaceId)
    const held = saved.held.filter(item => item.to === threadId)
    if (!held.length || this.host.working(workspaceId, threadId) || this.quiet.has(`${workspaceId}\0${threadId}`)) return false
    saved.held = saved.held.filter(item => item.to !== threadId)
    this.persist(workspaceId)
    const access = held.flatMap(item => item.access ?? []).reduce<AgentAccess | undefined>((least, item) => least ? lower(least, item) : item, undefined)
    try { await this.turn(workspaceId, threadId, held.map(item => item.text).join('\n\n'), access) } catch (error) {
      for (const item of held) {
        this.forget(workspaceId, threadId, item.from)
        saved.notes.push({ to: item.from, news: { id: threadId, title: this.titleOf(threadId), words: 'Your message could not be sent.', body: error instanceof Error ? error.message : String(error) } })
        this.schedule(workspaceId, item.from)
      }
      this.persist(workspaceId)
      return false
    }
    return true
  }

  /** Gives a session the person's answer to a question it pinned: at once into its turn, or as a new one. */
  tell(workspaceId: string, threadId: string, id: string, body: string): void {
    const saved = this.of(workspaceId)
    if (!saved.answers.some(item => item.id === id)) saved.answers.push({ to: threadId, id, text: body })
    // The person speaks to it, so one they had stopped goes on.
    this.quiet.delete(`${workspaceId}\0${threadId}`)
    this.persist(workspaceId)
    this.schedule(workspaceId, threadId, 0)
  }

  /** The person deleted the conversation: nobody is left to tell. */
  untell(workspaceId: string, threadId: string): void {
    const saved = this.of(workspaceId)
    if (!saved.answers.some(item => item.to === threadId)) return
    saved.answers = saved.answers.filter(item => item.to !== threadId)
    this.persist(workspaceId)
  }

  /** The person's answers go first and alone, so each reads as theirs. True when they went. */
  private async tellAnswers(workspaceId: string, threadId: string): Promise<boolean> {
    const saved = this.of(workspaceId)
    const answers = saved.answers.filter(item => item.to === threadId)
    if (!answers.length) return false
    const ids = answers.map(item => item.id)
    saved.answers = saved.answers.filter(item => !answers.includes(item))
    this.persist(workspaceId)
    const body = answers.map(item => item.text).join('\n\n')
    const back = () => { this.of(workspaceId).answers.unshift(...answers); this.persist(workspaceId) }
    if (this.host.working(workspaceId, threadId)) {
      // Resolves once the agent has read it.
      if (!await this.host.steer(workspaceId, threadId, body).catch(() => false)) {
        back()
        this.host.told?.(workspaceId, ids, 'later')
        this.schedule(workspaceId, threadId, ANSWER_AGAIN_MS)
        return true
      }
    } else try { await this.turn(workspaceId, threadId, body) } catch (error) {
      back()
      // The person answered, so it keeps trying: less often each time.
      const key = `${workspaceId}\0${threadId}`
      const tries = this.refused.get(key) ?? 0
      this.refused.set(key, tries + 1)
      this.schedule(workspaceId, threadId, Math.min(ANSWER_AGAIN_MS * 2 ** (tries + 1), 10 * 60_000))
      throw error
    }
    this.refused.delete(`${workspaceId}\0${threadId}`)
    this.host.told?.(workspaceId, ids, 'received')
    this.schedule(workspaceId, threadId)
    return true
  }

  private schedule(workspaceId: string, threadId: string, wait = this.wakeWait) {
    const key = `${workspaceId}\0${threadId}`
    clearTimeout(this.timers.get(key))
    const timer = setTimeout(() => {
      this.timers.delete(key)
      this.tellAnswers(workspaceId, threadId).then(told => told || this.deliverHeld(workspaceId, threadId)).then(sent => sent ? undefined : this.wake(workspaceId, threadId)).catch(error => console.warn('[sessions] could not tell a session its news:', error instanceof Error ? error.message : error))
    }, wait)
    timer.unref?.()
    this.timers.set(key, timer)
  }

  /** Tells a session its news: into its running turn, or as a new one when it is idle. */
  async wake(workspaceId: string, threadId: string): Promise<void> {
    const saved = this.of(workspaceId)
    const ready = saved.awaited.filter(item => item.by === threadId && item.news)
    const notes = saved.notes.filter(item => item.to === threadId)
    if (!ready.length && !notes.length) return
    // The person deleted it: nobody is left to tell.
    const gone = !this.host.summary(threadId) || !this.host.list(workspaceId).some(item => item.id === threadId)
    const working = this.host.working(workspaceId, threadId)
    if (!gone && !working && this.quiet.has(`${workspaceId}\0${threadId}`)) return
    // Taken out first, so a turn that ends while this one starts does not tell them twice.
    saved.awaited = saved.awaited.filter(item => !ready.includes(item))
    saved.notes = saved.notes.filter(item => !notes.includes(item))
    this.persist(workspaceId)
    if (gone) return
    const body = sessionNews([...notes.map(item => item.news), ...ready.map(item => item.news!)])
    const back = () => { const now = this.of(workspaceId); now.awaited.push(...ready); now.notes.push(...notes); this.persist(workspaceId) }
    // A client that takes nothing mid-turn hears it when its turn ends.
    if (working) { if (!await this.host.steer(workspaceId, threadId, body).catch(() => false)) back() }
    else try { await this.turn(workspaceId, threadId, body) } catch (error) { back(); throw error }
  }

  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer)
    for (const item of this.asking.values()) item.stop.abort()
  }
}

interface Me { workspaceId: string; threadId: string; caller: SessionCaller }

/** Ask me and Allow edits ask before a command runs, and a session runs commands. */
const asksPerson = (caller: SessionCaller) => caller.access === 'confirm' || caller.access === 'edits'

function stateOf(item: ConversationSummary): string {
  if ((item.waiting ?? 0) > (item.pinned ?? 0)) return 'waiting for the person'
  if (item.status !== 'idle') return 'working'
  return item.lastOutcome === 'completed' || !item.lastOutcome ? 'idle' : item.lastOutcome
}

function turnView(turn: TurnState, max: number, full: boolean) {
  const said = turn.items.filter(item => item.kind === 'text').map(item => item.text.trim()).filter(Boolean)
  const steps = turn.items.filter(item => item.kind === 'tool' || item.kind === 'error')
  const changed = [...new Set(turn.items.flatMap(item => (item.fileTargets ?? []).filter(target => target.operation !== 'read').map(target => target.path)))]
  return {
    turn: turn.id, at: new Date(turn.at).toISOString(),
    asked: cut(saidRequest(turn.request.text).text, full ? max : 2000),
    answer: cut(turn.ended?.answer ?? said.at(-1) ?? '', max),
    ...(turn.ended ? turn.ended.outcome === 'completed' ? {} : { outcome: turn.ended.outcome } : { outcome: 'working' }),
    ...(changed.length ? { changed: changed.slice(0, 40) } : {}),
    ...(full ? { steps: steps.slice(-80).map(item => cut(item.text, 200)) } : steps.length ? { steps: steps.length } : {}),
  }
}

