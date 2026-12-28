import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { resolve } from 'node:path'
import { endedState } from './backgroundTasks.ts'
import { toolInput, type AcpTurn, type AcpOutcome } from './acpClient.ts'
import { fit, museForm } from './acpQuestions.ts'
import { PROSE_MAX, prose, shellCommand, thoughts } from './agentDrivers.ts'
import { nativeFileTargets } from './agentFileTargets.ts'
import { attachedImagesNote, inlineImage } from './attachments.ts'
import type { AskPermission } from './claudeAgentSdk.ts'
import type { AgentCommand } from '../src/shared/agentCommands.ts'
import type { AgentFailure } from '../src/shared/agentFailure.ts'
import type { AgentFileTarget } from '../src/shared/agentFileActivity.ts'
import type { DeliveryUsage } from '../src/shared/agentDelivery.ts'
import type { Attachment } from '../src/shared/attachments.ts'

/** Muse Session Protocol v1, as published by meta-models/muse-code-sdk.
 * The runner owns the process; this class owns its line-delimited JSON-RPC.
 * Session construction binds Ambio directly, without changing Muse settings.
 */
export interface MuseTurn extends AcpTurn {
  model?: string
  /** Explicit policy experiments use this; normal delivery retains allowAll. */
  approvalMode?: 'allowAll' | 'denyUnmatched'
  /** The access level the person chose, as Muse's own settings; without one Muse keeps its sandbox and asks nothing. */
  museAccess?: MuseAccess
}

export interface MuseAccess {
  /** Muse's built-in permission profile. */
  profile: ':ask-me' | ':auto-review' | ':unrestricted'
  mode: 'onRequest' | 'promptUnmatched' | 'allowAll'
}

/** The first version known to apply a chosen profile; an older one could ignore it. */
const PROFILES_SINCE = [1, 4, 12]

export function museAtLeast(version: string, least: number[]): boolean {
  const parts = version.split('.').map(part => parseInt(part, 10))
  for (const [at, wanted] of least.entries()) if (parts[at] !== wanted) return parts[at] > wanted
  return true
}

/** An error Muse reported, with why the turn stopped where Muse says. */
export class MuseError extends Error {
  readonly failure?: AgentFailure
  constructor(message: string, failure?: AgentFailure) { super(message); this.name = 'MuseError'; this.failure = failure }
}

const SIGNED_OUT = 'Muse is signed out. Run muse login in a terminal, then send again.'

/** What a failed turn or refused request says: its kind and quota decide the cause, never its wording. */
function museError(error: any, fallback: string): MuseError {
  const kind = error?.kind ?? error?.data?.kind
  if (kind === 'authRequired') return new MuseError(SIGNED_OUT, { class: 'auth', message: SIGNED_OUT, retryable: false })
  const message = String(error?.message ?? fallback)
  const resets = Number(error?.quota?.resetsAtMs)
  if (!error?.quota) return new MuseError(message)
  return new MuseError(message, { class: 'usage_limit', message: message.slice(0, 400), retryable: true, ...(resets > 0 ? { resetAt: new Date(resets).toISOString() } : {}) })
}

/** Base64 sent with one message; Muse refuses a line much over 10 MB. Images past it are opened from their paths. */
const IMAGES_MAX = 8 << 20

function museInput(text: string, attachments: readonly Attachment[]): object[] {
  let room = IMAGES_MAX
  const images = attachments.filter(item => item.kind === 'image').flatMap(item => {
    const image = inlineImage(item.path)
    if (!image || image.data.length > room) return []
    room -= image.data.length
    return [{ type: 'image', base64Data: image.data, mediaType: image.mimeType }]
  })
  return [{ type: 'text', text: images.length ? text + attachedImagesNote(images.length) : text }, ...images]
}

/** One of Ambio's own tools, which never ask. */
const ambioTool = (name: unknown) => /^(?:mcp__)?ambio(?:__|[./:])/.test(String(name ?? ''))

/** A correction on its way into the turn. */
interface Correction { id: string; text: string; answered: Promise<unknown>; turnId?: string; read(): void; failed(error: Error): void }

// MSP command identities must be UUIDv7, including turn/start and interrupt.
export function museCommandId(): string {
  const bytes = randomBytes(16)
  bytes.writeUIntBE(Date.now(), 0, 6)
  bytes[6] = (bytes[6] & 15) | 0x70
  bytes[8] = (bytes[8] & 63) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export class MuseClient {
  private nextId = 1
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private sessionId = ''
  private turnId = ''
  private closed = false
  private awaitingTurnAck = false
  private earlyNotifications: string[] = []
  private completed?: { resolve: (value: AcpOutcome) => void; reject: (error: Error) => void }
  private resumed = false
  /** The turn Muse is in, however it began. */
  private current?: Promise<AcpOutcome>
  private running = false
  private compacting?: (item: { status?: string; outcome?: string; reason?: string }) => void
  private items = new Map<string, { kind: string; text: string; input?: string; summary?: string[]; fileTargets?: AgentFileTarget[] }>()
  /** What Muse is waiting for a person to decide or answer, by its id. */
  private asking = new Map<string, { params: any; controller: AbortController }>()
  /** A turn an earlier run left waiting; nobody is there for its requests. */
  private abandoned?: string
  private unread: Correction[] = []
  private taking = false
  private cancelled = false
  /** The turn's end, held while Muse says which turn took a correction. */
  private ending?: () => void
  private writing = new Set<string>()
  private streamTimer?: ReturnType<typeof setTimeout>
  private usage?: DeliveryUsage
  /** The approval mode the session is in, as Muse last reported it. */
  private mode?: string
  serverVersion = ''
  private turn: MuseTurn
  constructor(turn: MuseTurn) { this.turn = turn }

  private send(message: object): void { this.turn.send(JSON.stringify({ jsonrpc: '2.0', ...message })) }
  private request(method: string, params: unknown): Promise<any> {
    if (this.closed) return Promise.reject(new Error('Muse exited before answering.'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Muse did not answer ${method}. Update Muse and check its terminal sign-in.`)) }, 30000)
      this.pending.set(id, { resolve, reject, timer })
      this.send({ id, method, params })
    })
  }

  async initialize(): Promise<void> {
    const result = await this.request('initialize', {
      clientInfo: { name: 'ambio', version: '1' },
      // Muse takes a session's own MCP servers, Ambio's tools among them, only from a client that asked to give them.
      capabilities: { requestedCapabilities: ['sessionMcp'], userInputDialogs: !!this.turn.ask && !this.turn.mapping },
    })
    this.serverVersion = String(result.serverInfo?.version ?? '')
    if (result.schema?.version !== 1) throw new Error('This Muse version does not support Session Protocol v1. Update Muse, then send again.')
    this.send({ method: 'initialized' })
  }

  async models(): Promise<any[]> {
    await this.initialize()
    const result = await this.request('model/list', {})
    return Array.isArray(result.models) ? result.models : []
  }

  /** The plan's limits as Muse last saw them, or nothing when it has seen none; no model turn. */
  async limits(): Promise<any> {
    await this.initialize()
    return (await this.request('usage/read', undefined)).usage
  }

  /** The skills a session in this folder offers. */
  async skills(): Promise<AgentCommand[]> {
    await this.initialize()
    const { session } = await this.request('session/start', { commandId: museCommandId(), workspaceRoot: this.turn.cwd })
    return museSkills(await this.request('skill/list', { sessionId: session.sessionId }))
  }

  receive(line: string): void {
    let message: any
    try { message = JSON.parse(line) } catch { return }
    if (!message || typeof message !== 'object') return
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id); clearTimeout(pending.timer)
      if (message.error) pending.reject(Object.assign(museError(message.error, 'Muse refused the request.'), { code: message.error.code }))
      else pending.resolve(message.result ?? {})
      return
    }
    // These two are only acknowledged here; the decision or answer is a command of its own.
    if (message.id !== undefined) {
      if (message.method === 'approval/request' || message.method === 'userInput/request') this.send({ id: message.id, result: {} })
      else this.send({ id: message.id, error: { code: -32601, message: `Ambio does not provide ${message.method}` } })
    }
    const params = message.params
    if (!this.sessionId || params?.sessionId !== this.sessionId) return
    // The ack's turnId is authoritative. A fast server may send events first.
    if (this.awaitingTurnAck && message.id === undefined) {
      if (this.earlyNotifications.length >= 1000) this.completed?.reject(new Error('Muse sent too many events before acknowledging the turn.'))
      else this.earlyNotifications.push(line)
      return
    }
    // Muse says each of these twice, as an event and as a request.
    if (message.method === 'approval/requested' || message.method === 'approval/request') { this.askApproval(params); return }
    if (message.method === 'approval/updated') {
      const asked = this.asking.get(params.approvalId)
      if (asked) this.askApproval({ ...asked.params, ...params })
      return
    }
    if (message.method === 'userInput/requested' || message.method === 'userInput/request') { this.askQuestions(params); return }
    if (message.method === 'approval/resolved' || message.method === 'userInput/settled') { this.settleRequest(params.approvalId ?? params.userInputId); return }
    if (message.method === 'view/gap') {
      this.completed?.reject(new Error('Muse lost part of the live event stream. Check its session before sending again.'))
      this.cancel()
    }
    const item = params?.item
    const tasks = this.turn.tasks
    if (message.method === 'skill/changed') { void this.listSkills(); return }
    if (item?.kind === 'userMessage' && item.commandId) this.readCorrection(item.commandId)
    // A correction too late for its turn begins the next one, which is still this reply.
    if (message.method === 'turn/started' && this.running && this.unread.some(entry => entry.id === params.commandId)) {
      this.turnId = params.turnId
      this.ending = undefined
    }
    if (message.method === 'session/todoListChanged') { this.turn.todos?.replace(params.items); return }
    if (message.method === 'item/updated' && item?.background && typeof item.itemId === 'string') this.task(item)
    // A task outlives the turn that started it; its step is settled when it ends.
    if (message.method === 'item/completed' && tasks?.get(item?.itemId)) tasks.end(item.itemId, endedState(item.status))
    // Muse can begin a turn by itself when a task reports back.
    if (message.method === 'turn/started' && !this.running && tasks && params.turnId !== this.turnId) {
      this.turnId = params.turnId
      this.resumed = true
      this.current = this.accept()
    }
    if (this.compacting && message.method === 'item/completed' && item?.kind === 'compaction') {
      this.compacting(item)
      return
    }
    if (item?.turnId && item.turnId !== this.turnId && !tasks?.get(item.itemId)) return
    if (message.method === 'item/started' && item) {
      const files = item.kind === 'toolCall' ? museFileTargets(item) : []
      const label = String(item.tool ?? item.toolName ?? item.name ?? 'Muse tool').slice(0, 400)
      const input = item.kind === 'toolCall' ? museArguments(item.args) : undefined
      this.items.set(item.itemId, { kind: item.kind, text: item.kind === 'toolCall' ? label : item.text ?? '', ...(input ? { input } : {}), ...(files.length ? { fileTargets: files } : {}) })
      if (item.kind === 'toolCall') this.turn.onEvent({ kind: 'tool', text: label,
        ...(item.itemId ? { id: `muse:${item.itemId}`, status: item.status ?? 'inProgress' } : {}),
        ...(input ? { input } : {}), ...museCommand(item.args),
        ...(files.length ? { fileTargets: files } : {}) })
    }
    if (message.method === 'item/delta') {
      const current = this.items.get(params.itemId)
      const part = /^summary\.(\d{1,3})$/.exec(params.field ?? '')?.[1]
      const more = (text: string) => (text + String(params.delta ?? '')).slice(0, PROSE_MAX)
      if (current && part) { const summary = current.summary ??= []; summary[Number(part)] = more(summary[Number(part)] ?? '') }
      else if (current && (params.field ?? 'text') === 'text') current.text = more(current.text)
      if (current && ['agentMessage', 'reasoning'].includes(current.kind)) {
        this.writing.add(params.itemId)
        this.streamTimer ??= setTimeout(() => { this.streamTimer = undefined; for (const id of this.writing) this.write(id, true) }, 250)
      }
    }
    if (message.method === 'item/completed' && item) {
      const current = this.items.get(item.itemId)
      if (['agentMessage', 'reasoning'].includes(item.kind)) {
        this.items.set(item.itemId, { kind: item.kind, text: item.text ?? current?.text ?? '', summary: Array.isArray(item.summary) ? item.summary : typeof item.summary === 'string' ? [item.summary] : current?.summary })
        this.write(item.itemId, false)
      }
      if (item.kind === 'toolCall') {
        const files = current?.fileTargets ?? museFileTargets(item)
        const label = String(item.tool ?? item.toolName ?? item.name ?? current?.text ?? 'Muse tool').slice(0, 400)
        if (item.itemId || !current) this.turn.onEvent({ kind: 'tool', text: label,
          ...(item.itemId ? { id: `muse:${item.itemId}`, status: item.status ?? 'completed' } : {}),
          ...((input => input ? { input } : {})(current?.input ?? museArguments(item.args))),
          ...(typeof item.visibleOutput === 'string' && item.visibleOutput.trim() ? { output: prose(item.visibleOutput, 8000) } : {}),
          ...(files.length ? { fileTargets: files } : {}) })
        if (item.status === 'failed') this.turn.onEvent({ kind: 'error', text: String(item.failureReason ?? item.error?.message ?? 'Muse tool failed.').slice(0, 1200) })
      }
      this.items.delete(item.itemId)
    }
    if (message.method === 'turn/completed' && params.turnId === this.turnId) {
      this.addUsage(params.usage)
      this.endTurn(params.terminal === 'completed' && !params.error, () => {
        if (params.error) this.completed?.reject(museError(params.error, 'Muse turn failed.'))
        else this.completed?.resolve({ stopReason: params.terminal === 'completed' ? 'end_turn' : String(params.terminal), resumed: this.resumed })
      })
    }
  }

  /** Ends the reply, unless a correction Muse took too late for this turn has begun another. */
  private endTurn(completed: boolean, end: () => void): void {
    const finish = () => {
      if (this.ending !== finish) return
      const later = completed && this.unread.find(entry => entry.turnId && entry.turnId !== this.turnId)
      this.ending = undefined
      if (later) { this.turnId = later.turnId!; return }
      if (completed) for (const entry of this.unread.filter(item => item.turnId)) this.readCorrection(entry.id)
      this.closeTurn()
      end()
    }
    this.ending = finish
    if (this.unread.length) void Promise.allSettled(this.unread.map(entry => entry.answered)).then(finish)
    else finish()
  }

  /** Nothing more can be asked of the person or added to this turn. */
  private closeTurn(): void {
    this.ending = undefined
    if (this.taking) { this.taking = false; this.turn.onSteering?.(false) }
    for (const { failed } of this.unread.splice(0)) failed(new Error('The agent stopped before it read this message. Your draft is kept.'))
    // A background task's request outlives the reply; the turn's own do not.
    for (const [id, { params }] of this.asking) if (params.turnId === this.turnId && !this.turn.tasks?.get(params.itemId)) this.settleRequest(id)
  }

  /** Muse has the correction in front of it. */
  private readCorrection(id: string): void {
    const entry = this.unread.find(item => item.id === id)
    if (!entry) return
    this.unread = this.unread.filter(item => item !== entry)
    this.turn.onEvent({ kind: 'sent', text: entry.text })
    entry.read()
  }

  /** Adds a message to the turn under way; it resolves once Muse has read it. */
  steer(text: string): Promise<void> {
    if (!this.turn.steering || !this.taking || this.closed || this.cancelled || this.ending) return Promise.reject(new Error('This agent is not accepting input. Your draft is kept.'))
    return new Promise((resolve, reject) => {
      const id = museCommandId()
      const entry: Correction = { id, text, read: resolve, failed: reject, answered: Promise.resolve() }
      this.unread.push(entry)
      entry.answered = this.request('turn/steer', { commandId: id, sessionId: this.sessionId, expectedTurnId: this.turnId, input: [{ type: 'text', text }] })
        .then(result => { entry.turnId = typeof result.turnId === 'string' ? result.turnId : this.turnId })
        .catch(error => { if (this.unread.includes(entry)) { this.unread = this.unread.filter(item => item !== entry); reject(error) } })
    })
  }

  private settleRequest(id: string): void {
    const asked = this.asking.get(id)
    this.asking.delete(id)
    asked?.controller.abort()
  }

  /** Puts one request to the person. `answered` is not called once Muse has settled it another way. */
  private askPerson(id: string, params: any, question: Parameters<AskPermission>[0], answered: (answer: Awaited<ReturnType<AskPermission>>) => Promise<unknown>): void {
    this.settleRequest(id)
    const asked = { params, controller: new AbortController() }
    this.asking.set(id, asked)
    const reply = this.turn.ask && !this.turn.mapping && !this.cancelled ? this.turn.ask(question, asked.controller.signal).catch(() => false as const) : Promise.resolve(false as const)
    void reply.then(answer => this.asking.get(id) === asked ? answered(answer) : undefined).catch(error => {
      // Muse asks again when the step moved on before the answer reached it.
      if (this.asking.get(id) !== asked || error?.code === -32053) return
      this.completed?.reject(error instanceof Error ? error : new Error(String(error)))
      this.cancel()
    })
  }

  private askApproval(params: any): void {
    const id = params.approvalId
    if (params.turnId && params.turnId === this.abandoned) return
    if (typeof id !== 'string') { this.completed?.reject(new Error('Muse asked for an approval Ambio cannot read. Update Muse and Ambio, then send again.')); this.cancel(); return }
    const requirement = JSON.stringify(params.currentRequirementId)
    if (JSON.stringify(this.asking.get(id)?.params.currentRequirementId) === requirement && this.asking.has(id)) return
    const choices: any[] = Array.isArray(params.availableChoices) ? params.availableChoices : []
    const decide = (allowed: boolean) => {
      const offered = (decision: string) => choices.filter(choice => choice?.decision === decision)
      const choice = allowed ? offered('approved').find(item => item.scope === 'once') ?? offered('approved')[0]
        : offered('denied').find(item => item.scope === 'once') ?? offered('denied')[0] ?? offered('abort')[0]
      if (!choice) return Promise.reject(new Error(`Muse offered no way to ${allowed ? 'allow' : 'refuse'} this step.`))
      return this.request('approval/decide', { commandId: museCommandId(), sessionId: this.sessionId, approvalId: id, requirementId: params.currentRequirementId, choiceId: choice.choiceId })
    }
    const subject = params.subject ?? {}
    const tool = String(params.toolName ?? subject.toolName ?? 'a tool')
    const own = subject.kind === 'tool' && ambioTool(tool)
    const refused = this.turn.readOnly && subject.kind === 'fileAccess' && subject.access === 'write'
    if (own || refused) {
      this.settleRequest(id)
      this.asking.set(id, { params, controller: new AbortController() })
      if (refused) this.turn.onEvent({ kind: 'tool', text: `Refused: ${tool} (this turn does not change the project)` })
      void decide(own).catch(() => this.settleRequest(id))
      return
    }
    // A command of several parts is decided part by part; the card says which.
    const stages: any[] = Array.isArray(subject.stages) ? subject.stages : []
    const stage = stages.length > 1 ? stages.find(item => JSON.stringify(item?.requirementId) === requirement) : undefined
    const target = subject.command ?? subject.path ?? subject.host ?? subject.target
    const title = stage && Array.isArray(stage.argv) && stage.argv.length ? stage.argv.join(' ') : target ?? tool
    const detail = [params.reviewerReason, stage ? subject.command : undefined, target && subject.kind !== 'shell' ? tool : undefined, target ? undefined : params.rawArgs].filter(Boolean).join('\n')
    const kind = subject.kind === 'shell' ? 'execute' : subject.kind === 'fileAccess' ? subject.access === 'read' ? 'read' : 'edit' : subject.kind === 'network' ? 'fetch' : 'other'
    this.askPerson(id, params, { title: fit(String(title), 400), detail: fit(detail, 8000), kind }, answer => decide(!!answer))
  }

  private askQuestions(params: any): void {
    const id = params.userInputId
    if (typeof id !== 'string' || this.asking.has(id) || params.turnId && params.turnId === this.abandoned) return
    const target = { sessionId: this.sessionId, userInputId: id }
    const form = museForm(params)
    const decline = () => this.request('userInput/cancel', { commandId: museCommandId(), ...target })
    if (!form) { void decline().catch(() => {}); return }
    // Someone will see it, so Muse must not answer for them when its own time is up.
    if (params.autoResolutionMs && this.turn.ask && !this.turn.mapping) this.send({ method: 'userInput/engaged', params: target })
    const first = form.questions[0]
    this.askPerson(id, params, { title: fit(first.header || first.question, 400), detail: '', kind: 'question', questions: form.questions }, answer => {
      if (typeof answer !== 'object') return decline()
      // An answer outside the question's own limits is declined, not left hanging.
      return this.request('userInput/answer', { commandId: museCommandId(), ...target, ...form.reply(answer.answers) }).catch(error => this.asking.has(id) ? decline() : Promise.reject(error))
    })
  }

  private addUsage(usage: any): void {
    if (typeof usage?.inputTokens !== 'number' || !this.turn.onUsage) return
    const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
    const prior = this.usage
    this.usage = {
      inputTokens: usage.inputTokens + count(prior?.inputTokens), cachedInputTokens: count(usage.cachedTokens) + count(prior?.cachedInputTokens),
      outputTokens: count(usage.outputTokens) + count(prior?.outputTokens), reasoningOutputTokens: count(usage.reasoningTokens) + count(prior?.reasoningOutputTokens),
      totalTokens: usage.inputTokens + count(usage.outputTokens) + count(prior?.totalTokens),
    }
    this.turn.onUsage(this.usage)
  }

  /** What Muse has written of one message or thought so far, or all of it. */
  private write(id: string, live: boolean): void {
    const item = this.items.get(id)
    this.writing.delete(id)
    if (!item || live && this.closed) return
    const text = item.kind === 'reasoning' ? thoughts(item.summary?.filter(Boolean).join('\n\n') || item.text).join('\n\n') : prose(item.text)
    if (text) this.turn.onEvent({ id: `muse:${id}`, kind: item.kind === 'reasoning' ? 'thinking' : 'text', text, ...(live ? { live: true } : {}) })
  }

  private async listSkills(): Promise<AgentCommand[]> {
    const skills = museSkills(await this.request('skill/list', { sessionId: this.sessionId }).catch(() => undefined))
    if (skills.length) this.turn.onCommands?.(skills)
    return skills
  }

  private task(item: any): void {
    let args: any
    try { args = JSON.parse(item.args) } catch { /* its tool still names it */ }
    const command = args?.command ?? args?.cmd
    this.turn.tasks?.start({ id: item.itemId, kind: command ? 'command' : /agent|task/i.test(String(item.tool)) ? 'agent' : 'other', title: String(args?.description ?? command ?? item.tool ?? ''), stop: 'task', step: `muse:${item.itemId}` })
  }

  /** Asks Muse what is still running. After a reply, all of it is in the background. */
  async checkTasks(): Promise<void> {
    const tasks = this.turn.tasks
    if (!tasks || !this.sessionId || this.closed) return
    let listed: any[]
    try { listed = (await this.request('task/list', { sessionId: this.sessionId })).tasks } catch { return }
    if (!Array.isArray(listed)) return
    listed = listed.filter(task => typeof task?.taskId === 'string')
    for (const task of listed) tasks.start({
      id: task.taskId, kind: task.command ? 'command' : /agent/i.test(String(task.kind)) ? 'agent' : 'other', title: String(task.command ?? task.tool ?? ''),
      stop: 'task', step: `muse:${task.taskId}`, ...(Date.parse(task.startedAt) ? { startedAt: Date.parse(task.startedAt) } : {}),
    })
    tasks.only(new Set(listed.map(task => task.taskId)))
  }

  async stopTask(id: string): Promise<void> { await this.request('task/stop', { commandId: museCommandId(), sessionId: this.sessionId, taskId: id }) }
  taskOutput(): string | undefined { return undefined }
  /** What Muse was still writing, written down. */
  flush(): void {
    clearTimeout(this.streamTimer); this.streamTimer = undefined
    for (const [id, item] of this.items) if (['agentMessage', 'reasoning'].includes(item.kind)) { this.write(id, false); this.items.delete(id) }
  }
  get busy(): boolean { return this.running }

  run(): Promise<AcpOutcome> { return this.current = this.open() }

  /** Another turn in the session this process has open. */
  next(turn: MuseTurn): Promise<AcpOutcome> {
    this.turn = turn; this.resumed = true; this.cancelled = false; this.usage = undefined
    turn.onSession(this.sessionId)
    return this.current = turn.command?.name === 'compact' ? this.compact() : this.take()
  }

  /** Follow the turn Muse has begun by itself. */
  listen(turn: MuseTurn): Promise<AcpOutcome> {
    this.turn = turn; this.cancelled = false; this.usage = undefined
    turn.onSession(this.sessionId)
    if (this.running && turn.steering) { this.taking = true; turn.onSteering?.(true) }
    return this.current ?? Promise.resolve({ stopReason: 'end_turn', resumed: true })
  }

  private accept(): Promise<AcpOutcome> {
    this.running = true
    const completion = new Promise<AcpOutcome>((resolve, reject) => { this.completed = { resolve, reject } }).finally(() => { this.running = false; this.closeTurn() })
    void completion.catch(() => {})
    return completion
  }

  private async open(): Promise<AcpOutcome> {
    await this.initialize()
    const { museAccess } = this.turn
    if (museAccess && !museAtLeast(this.serverVersion, PROFILES_SINCE)) throw new Error('This version of Muse cannot be held to an access level. Update Muse, then send again.')
    const permission = museAccess ? { permissionProfile: museAccess.profile } : {}
    const config = { mcpServers: Object.fromEntries(this.turn.mcpServers.map(server => [server.name, {
      transport: 'stdio', command: server.command, args: server.args, env: Object.fromEntries(server.env.map(entry => [entry.name, entry.value])), mode: 'required',
    }])) }
    let result: any
    if (this.turn.resume) {
      try {
        result = await this.request('session/resume', { commandId: museCommandId(), sessionId: this.turn.resume, excludeItems: true, config, ...permission })
        this.resumed = true
      } catch (error) {
        if (this.turn.command) throw error
        // For a regular request Ambio can supply the conversation to a fresh session.
      }
    }
    if (!this.resumed) result = await this.request('session/start', {
      commandId: museCommandId(), workspaceRoot: this.turn.cwd, config, ...(museAccess ? permission : { approvalMode: this.turn.approvalMode ?? 'allowAll' }),
      ...(this.turn.model ? { modelId: this.turn.model } : {}),
    })
    const session = result.session
    // A stale or externally reassigned session must not edit another project.
    const canonical = (folder: string) => { try { return fs.realpathSync(folder) } catch { return resolve(folder) } }
    if (!session?.sessionId || !session.workspaceRoot || canonical(session.workspaceRoot) !== canonical(this.turn.cwd)) throw new Error('Muse returned a session for a different project. Start a new conversation.')
    const profile = session.permissionState?.profileId
    if (museAccess && profile !== undefined && profile !== museAccess.profile) throw new Error('Muse did not apply this access level. Choose another, then send again.')
    this.mode = session.approvalMode?.mode
    this.sessionId = session.sessionId
    this.turn.onSession(this.sessionId)
    if (session.activeTurnId) {
      if (!result.pendingRequests?.length) throw new Error('Muse is already running a turn in this session. Stop it in Muse before sending again.')
      // An earlier run was cut off while Muse waited for an answer. This message replaces it.
      this.abandoned = session.activeTurnId
      await this.request('turn/interrupt', { commandId: museCommandId(), sessionId: this.sessionId, turnId: this.abandoned })
    }
    if (this.turn.command?.name === 'compact') return this.compact()
    if (this.turn.onCommands && !this.turn.command) void this.listSkills()
    return this.take()
  }

  private async take(): Promise<AcpOutcome> {
    const { museAccess } = this.turn
    const mode = museAccess?.mode ?? this.turn.approvalMode ?? 'allowAll'
    if (this.resumed || museAccess && this.mode !== mode) {
      const set = await this.request('session/setApprovalMode', { commandId: museCommandId(), sessionId: this.sessionId, mode })
      this.mode = set.effectiveMode?.mode ?? mode
      if (museAccess && this.mode !== mode) throw new Error('Muse did not apply this access level. Choose another, then send again.')
    }
    if (this.resumed) {
      const modelId = this.turn.model ?? await this.usualModel()
      if (modelId) await this.request('session/setModel', { commandId: museCommandId(), sessionId: this.sessionId, model: { modelId } })
    }
    const { command, thinking } = this.turn
    if (command) {
      if (!(await this.listSkills()).some(skill => skill.name === command.name)) throw new Error(`This session did not offer /${command.name}. Refresh commands and try again.`)
      const ran = await this.submit([{ type: 'skill', selector: command.name, ...(command.args ? { arguments: command.args } : {}) }], thinking)
      if (command.standalone || ran.stopReason !== 'end_turn') return ran
      if (this.cancelled || this.closed) throw new Error('The turn was stopped before it began.')
    }
    const text = this.resumed ? this.turn.prompt : this.turn.freshPrompt ?? this.turn.prompt
    return this.submit(museInput(text, this.turn.attachments ?? []), thinking)
  }

  /** The default model, when the session was left on another one. */
  private async usualModel(): Promise<string | undefined> {
    const listed = await this.request('model/list', { sessionId: this.sessionId }).catch(() => undefined)
    const models: any[] = Array.isArray(listed?.models) ? listed.models : []
    const active = models.find(model => model?.isActive), usual = models.find(model => model?.isDefault)
    return active && usual && active !== usual ? usual.modelId : undefined
  }

  private async submit(input: object[], thinking?: string): Promise<AcpOutcome> {
    const commandId = museCommandId()
    this.awaitingTurnAck = true
    // Register before sending: a short run can finish before its ack arrives.
    const completion = this.accept()
    // Attach the rejection handler immediately while turn/start is pending.
    const acknowledged = this.request('turn/start', { commandId, sessionId: this.sessionId, input, ifBusy: 'queue', ...(thinking ? { reasoningEffort: thinking } : {}) }).then(ack => {
      if (typeof ack.turnId !== 'string' || !ack.turnId) throw new Error('Muse did not acknowledge a turn identity.')
      this.turnId = ack.turnId
      this.awaitingTurnAck = false
      if (this.turn.steering) { this.taking = true; this.turn.onSteering?.(true) }
      const early = this.earlyNotifications; this.earlyNotifications = []
      for (const line of early) this.receive(line)
    })
    const [outcome] = await Promise.all([completion, acknowledged])
    return outcome
  }

  private async compact(): Promise<AcpOutcome> {
    if (!this.resumed) throw new Error('/compact needs an existing Muse conversation.')
    const commandId = museCommandId()
    const finished = new Promise<{ status?: string; outcome?: string; reason?: string }>((resolve, reject) => {
      this.compacting = resolve
      this.completed = { resolve: () => {}, reject }
    })
    void finished.catch(() => {})
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const admission = await this.request('session/compact', { commandId, sessionId: this.sessionId })
      if (admission.commandId !== commandId) throw new Error('Muse did not confirm the compaction request.')
      if (admission.status === 'noop') {
        this.turn.onEvent({ kind: 'text', text: 'Muse has no context to compact.' })
      } else {
        if (admission.status !== 'accepted') throw new Error('Muse did not accept the compaction request.')
        const item = await Promise.race([finished, new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Muse did not report the compaction result. Check its session before retrying.')), 120_000)
        })])
        if (item.status === 'cancelled') return { stopReason: 'cancelled', resumed: true }
        if (item.status !== 'completed' || item.outcome && item.outcome !== 'compacted') throw new Error(`Muse could not compact the conversation${item.reason ? ` (${item.reason})` : ''}.`)
        this.turn.onEvent({ kind: 'text', text: 'Conversation context compacted.' })
      }
      return { stopReason: 'end_turn', resumed: true }
    } finally { clearTimeout(timer); this.compacting = undefined; this.completed = undefined }
  }

  cancel(): void {
    this.cancelled = true
    for (const id of [...this.asking.keys()]) this.settleRequest(id)
    if (!this.sessionId || this.closed) return
    void this.request('turn/interrupt', { commandId: museCommandId(), sessionId: this.sessionId, ...(this.turnId ? { turnId: this.turnId } : {}) }).catch(() => {})
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    const error = new Error('Muse exited before the turn finished. Check its terminal sign-in and the run output.')
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.pending.clear()
    clearTimeout(this.streamTimer)
    for (const id of [...this.asking.keys()]) this.settleRequest(id)
    this.closeTurn()
    this.completed?.reject(error)
  }
}

/** A tool's arguments, which Muse sends as text, laid out to read. */
function museArguments(args: unknown): string | undefined {
  if (typeof args !== 'string') return toolInput(args)
  try { return toolInput(JSON.parse(args)) } catch { return toolInput(args) }
}

/** The command a shell call runs, from arguments Muse sends as JSON text. */
function museCommand(args: unknown): { command: string } | undefined {
  if (typeof args !== 'string') return shellCommand(args)
  try { return shellCommand(JSON.parse(args)) } catch { return undefined }
}

/** The skills a person can run by name. Compaction is Ambio's own row, so a skill of that name is left out. */
function museSkills(listed: any): AgentCommand[] {
  const rows: any[] = Array.isArray(listed?.skills) ? listed.skills : []
  return rows.flatMap(row => typeof row?.selector === 'string' && /^[\w:.-]{1,120}$/.test(row.selector) && row.selector !== 'compact'
    ? [{ name: row.selector, description: String(row.description || row.title || row.displayName || '').slice(0, 400), ...(typeof row.argumentHint === 'string' && row.argumentHint ? { inputHint: row.argumentHint.slice(0, 200) } : {}) }] : [])
}

function museFileTargets(item: { tool?: string; args?: unknown }): AgentFileTarget[] {
  if (typeof item.tool !== 'string' || typeof item.args !== 'string') return []
  try { return nativeFileTargets(item.tool, JSON.parse(item.args)) } catch { return [] }
}
