import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { resolve } from 'node:path'
import { endedState } from './backgroundTasks.ts'
import type { AcpTurn, AcpOutcome } from './acpClient.ts'
import { nativeFileTargets } from './agentFileTargets.ts'
import type { AgentFileTarget } from '../src/shared/agentFileActivity.ts'

/** Muse Session Protocol v1, as published by meta-models/muse-code-sdk.
 * The runner owns the process; this class owns its line-delimited JSON-RPC.
 * Session construction binds Ambio directly, without changing Muse settings.
 */
export interface MuseTurn extends AcpTurn {
  model?: string
  /** Explicit policy experiments use this; normal delivery retains allowAll. */
  approvalMode?: 'allowAll' | 'denyUnmatched'
}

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
  private items = new Map<string, { kind: string; text: string; fileTargets?: AgentFileTarget[] }>()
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
    const result = await this.request('initialize', { clientInfo: { name: 'ambio', version: '1' } })
    if (result.schema?.version !== 1) throw new Error('This Muse version does not support Session Protocol v1. Update Muse, then send again.')
    this.send({ method: 'initialized' })
  }

  async models(): Promise<any[]> {
    await this.initialize()
    const result = await this.request('model/list', {})
    return Array.isArray(result.models) ? result.models : []
  }

  receive(line: string): void {
    let message: any
    try { message = JSON.parse(line) } catch { return }
    if (!message || typeof message !== 'object') return
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id); clearTimeout(pending.timer)
      if (message.error) pending.reject(new Error(String(message.error.message ?? 'Muse refused the request.')))
      else pending.resolve(message.result ?? {})
      return
    }
    // Muse may make a request that needs a UI. Never leave the run waiting on
    // a response Ambio cannot provide; the error is shown below the message.
    if (message.id !== undefined) {
      this.send({ id: message.id, error: { code: -32601, message: 'Ambio cannot answer interactive Muse requests. Resolve them in a Muse terminal session.' } })
    }
    const params = message.params
    if (!this.sessionId || params?.sessionId !== this.sessionId) return
    // The ack's turnId is authoritative. A fast server may send events first.
    if (this.awaitingTurnAck && message.id === undefined) {
      if (this.earlyNotifications.length >= 1000) this.completed?.reject(new Error('Muse sent too many events before acknowledging the turn.'))
      else this.earlyNotifications.push(line)
      return
    }
    if (message.method === 'approval/requested' || message.method === 'userInput/requested' || message.method === 'approval/request' || message.method === 'userInput/request') {
      this.completed?.reject(new Error('Muse needs an interactive approval or answer. Open its session in a terminal to resolve it, then send again.'))
      this.cancel()
    }
    if (message.method === 'view/gap') {
      this.completed?.reject(new Error('Muse lost part of the live event stream. Check its session before sending again.'))
      this.cancel()
    }
    const item = params?.item
    const tasks = this.turn.tasks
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
      this.items.set(item.itemId, { kind: item.kind, text: item.kind === 'toolCall' ? label : item.text ?? '', ...(files.length ? { fileTargets: files } : {}) })
      if (item.kind === 'toolCall') this.turn.onEvent({ kind: 'tool', text: label,
        ...(item.itemId ? { id: `muse:${item.itemId}`, status: item.status ?? 'inProgress' } : {}),
        ...(files.length ? { fileTargets: files } : {}) })
    }
    if (message.method === 'item/delta') {
      const current = this.items.get(params.itemId)
      if (current && (params.field ?? 'text') === 'text') current.text = (current.text + String(params.delta ?? '')).slice(-12000)
    }
    if (message.method === 'item/completed' && item) {
      const current = this.items.get(item.itemId)
      const text = item.text ?? (Array.isArray(item.summary) ? item.summary.join(' ') : item.summary) ?? current?.text
      if (text && ['agentMessage', 'reasoning'].includes(item.kind)) this.turn.onEvent({ kind: item.kind === 'reasoning' ? 'thinking' : 'text', text: String(text).slice(0, 1200) })
      if (item.kind === 'toolCall') {
        const files = current?.fileTargets ?? museFileTargets(item)
        const label = String(item.tool ?? item.toolName ?? item.name ?? current?.text ?? 'Muse tool').slice(0, 400)
        if (item.itemId || !current) this.turn.onEvent({ kind: 'tool', text: label,
          ...(item.itemId ? { id: `muse:${item.itemId}`, status: item.status ?? 'completed' } : {}),
          ...(files.length ? { fileTargets: files } : {}) })
        if (item.status === 'failed') this.turn.onEvent({ kind: 'error', text: String(item.error?.message ?? 'Muse tool failed.').slice(0, 1200) })
      }
      this.items.delete(item.itemId)
    }
    if (message.method === 'turn/completed' && params.turnId === this.turnId) {
      if (params.error) this.completed?.reject(new Error(String(params.error.message ?? 'Muse turn failed.')))
      else this.completed?.resolve({ stopReason: params.terminal === 'completed' ? 'end_turn' : String(params.terminal), resumed: this.resumed })
    }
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
  flush(): void { /* Muse's words arrive whole */ }
  get busy(): boolean { return this.running }

  run(): Promise<AcpOutcome> { return this.current = this.open() }

  /** Another turn in the session this process has open. */
  next(turn: MuseTurn): Promise<AcpOutcome> {
    this.turn = turn; this.resumed = true
    turn.onSession(this.sessionId)
    return this.current = turn.command?.name === 'compact' ? this.compact() : this.take()
  }

  /** Follow the turn Muse has begun by itself. */
  listen(turn: MuseTurn): Promise<AcpOutcome> {
    this.turn = turn
    turn.onSession(this.sessionId)
    return this.current ?? Promise.resolve({ stopReason: 'end_turn', resumed: true })
  }

  private accept(): Promise<AcpOutcome> {
    this.running = true
    const completion = new Promise<AcpOutcome>((resolve, reject) => { this.completed = { resolve, reject } }).finally(() => { this.running = false })
    void completion.catch(() => {})
    return completion
  }

  private async open(): Promise<AcpOutcome> {
    await this.initialize()
    const approvalMode = this.turn.approvalMode ?? 'allowAll'
    const config = { mcpServers: Object.fromEntries(this.turn.mcpServers.map(server => [server.name, {
      transport: 'stdio', command: server.command, args: server.args, env: Object.fromEntries(server.env.map(entry => [entry.name, entry.value])), mode: 'required',
    }])) }
    let result: any
    if (this.turn.resume) {
      try {
        result = await this.request('session/resume', { commandId: museCommandId(), sessionId: this.turn.resume, excludeItems: true, config })
        this.resumed = true
      } catch (error) {
        if (this.turn.command) throw error
        // For a regular request Ambio can supply the conversation to a fresh session.
      }
    }
    if (!this.resumed) result = await this.request('session/start', {
      commandId: museCommandId(), workspaceRoot: this.turn.cwd, config, approvalMode,
      ...(this.turn.model ? { modelId: this.turn.model } : {}),
    })
    const session = result.session
    // A stale or externally reassigned session must not edit another project.
    const canonical = (folder: string) => { try { return fs.realpathSync(folder) } catch { return resolve(folder) } }
    if (!session?.sessionId || !session.workspaceRoot || canonical(session.workspaceRoot) !== canonical(this.turn.cwd)) throw new Error('Muse returned a session for a different project. Start a new conversation.')
    this.sessionId = session.sessionId
    this.turn.onSession(this.sessionId)
    if (result.pendingRequests?.length) throw new Error('Muse has an interactive request pending. Resolve it in a Muse terminal session, then send again.')
    if (session.activeTurnId) throw new Error('Muse is already running a turn in this session. Stop it in Muse before sending again.')
    if (this.turn.command?.name === 'compact') return this.compact()
    return this.take()
  }

  private async take(): Promise<AcpOutcome> {
    const approvalMode = this.turn.approvalMode ?? 'allowAll'
    if (this.resumed) {
      await this.request('session/setApprovalMode', { commandId: museCommandId(), sessionId: this.sessionId, mode: approvalMode })
      if (this.turn.model) await this.request('session/setModel', { commandId: museCommandId(), sessionId: this.sessionId, model: { modelId: this.turn.model } })
    }
    const commandId = museCommandId()
    this.awaitingTurnAck = true
    // Register before sending: a short run can finish before its ack arrives.
    const completion = this.accept()
    // Attach the rejection handler immediately while turn/start is pending.
    const acknowledged = this.request('turn/start', { commandId, sessionId: this.sessionId, input: [{ type: 'text', text: this.resumed ? this.turn.prompt : this.turn.freshPrompt ?? this.turn.prompt }], ifBusy: 'queue' }).then(ack => {
      if (typeof ack.turnId !== 'string' || !ack.turnId) throw new Error('Muse did not acknowledge a turn identity.')
      this.turnId = ack.turnId
      this.awaitingTurnAck = false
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
    if (!this.sessionId || this.closed) return
    void this.request('turn/interrupt', { commandId: museCommandId(), sessionId: this.sessionId, ...(this.turnId ? { turnId: this.turnId } : {}) }).catch(() => {})
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    const error = new Error('Muse exited before the turn finished. Check its terminal sign-in and the run output.')
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.pending.clear()
    this.completed?.reject(error)
  }
}

function museFileTargets(item: { tool?: string; args?: unknown }): AgentFileTarget[] {
  if (typeof item.tool !== 'string' || typeof item.args !== 'string') return []
  try { return nativeFileTargets(item.tool, JSON.parse(item.args)) } catch { return [] }
}
