import { endedState, type TaskTracker } from './backgroundTasks.ts'
import type { TodoTracker } from './agentTodos.ts'
import { normalizeThinkingText } from '../src/shared/agentChat.ts'
import { effortLabel, type DeliveryEvent, type DeliveryUsage, type ModelOption } from '../src/shared/agentDelivery.ts'
import { contextReading, type Compaction, type ContextReading } from '../src/shared/agentContext.ts'
import type { AgentAccess } from '../src/shared/agentDelivery.ts'
import { codexSandbox, type DriverTurn } from './agentDrivers.ts'
import { attachedImagesNote } from './attachments.ts'
import type { AgentCommand, CommandCall } from '../src/shared/agentCommands.ts'
import { commandReadTargets, patchFileTargets } from './agentFileTargets.ts'
import { CODEX_CLIENT_INFO, CODEX_SIGN_IN_MESSAGE, codexAuthError, codexUsageFailure } from './codexProtocol.ts'
import { classifyFailure, mergeFailure } from '../src/shared/agentFailure.ts'
import type { NativeQuestion } from '../src/shared/agentQuestions.ts'
import { sameFile } from './sameFile.ts'
import { generatedImageMarkdown, replyImagePaths } from '../src/shared/agentMessageFormat.ts'

export class CodexAuthError extends Error {
  constructor() { super(CODEX_SIGN_IN_MESSAGE) }
}

type Activity = Omit<DeliveryEvent, 'at'>
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
type Question = { question: string; header?: string; options?: Array<{ label: string; description?: string }> }

/** Stable protocol baseline exercised by the authenticated controls qualification. */
const MINIMUM_CONTROL_VERSION = [0, 162, 1]
const ITEM_CACHE_LIMIT = 2000
/** Codex names itself, or, in newer versions, the client that connected: `ambio/0.171.0 (Windows …)`. */
const SERVER_VERSION = new RegExp(`(?:^${CODEX_CLIENT_INFO.name}|\\bcodex(?:[-_ ](?:desktop|cli))?)/([^\\s()]+)`, 'i')
export function codexServerVersion(userAgent: string): string | undefined {
  const version = SERVER_VERSION.exec(userAgent)?.[1]
  if (!version || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.test(version)) return
  const [core, pre] = version.split('+')[0].split(/-(.+)/)
  if (!core.split('.').every(part => Number.isSafeInteger(Number(part))) || pre?.split('.').some(part => /^0\d+$/.test(part))) return
  return version
}
function qualifiedControls(userAgent: string): boolean {
  const version = codexServerVersion(userAgent)
  if (!version) return false
  const [core, pre] = version.split('+')[0].split(/-(.+)/)
  const parts = core.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (parts[i] !== MINIMUM_CONTROL_VERSION[i]) return parts[i] > MINIMUM_CONTROL_VERSION[i]
  // Prereleases sort below the stable baseline; build metadata has no precedence.
  return !pre
}
export function codexAccessLevels(userAgent: string): AgentAccess[] {
  return qualifiedControls(userAgent) ? ['confirm', 'auto', 'full'] : ['confirm', 'full']
}

export function codexAppServerPolicy(readOnly: boolean, approval: CodexAppServerTurn['approval'], platform: NodeJS.Platform = process.platform, reviewer: CodexAppServerTurn['reviewer'] = 'user', userAgent = '') {
  const ask = approval === 'on-request'
  if (ask && (platform === 'win32' || reviewer === 'auto_review') && !qualifiedControls(userAgent)) {
    throw new Error('This Codex version has not been qualified for the selected access level. Update to a qualified CLI; access was not widened.')
  }
  return {
    sandbox: ask ? readOnly ? 'read-only' : 'workspace-write' : codexSandbox(readOnly, platform),
    approvalPolicy: approval ?? 'never',
    ...(ask ? { approvalsReviewer: reviewer } : {}),
    // The default elevated helper fails on the qualified Windows installation.
    // Use a tested restricted-token implementation, never full access as a fallback.
    ...(ask ? { config: {
      sandbox_workspace_write: { network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true },
      ...(platform === 'win32' ? { windows: { sandbox: 'unelevated' } } : {}),
    } } : {}),
  }
}

export { effortLabel }

/** The reasoning efforts a model advertises (model/list), and its own default. */
export function codexEffort(model: any): Pick<ModelOption, 'thinkingLevels' | 'defaultThinking'> {
  const levels: string[] = (Array.isArray(model?.supportedReasoningEfforts) ? model.supportedReasoningEfforts : [])
    .map((item: any) => item?.reasoningEffort).filter((level: unknown): level is string => typeof level === 'string' && /^[a-z]{1,20}$/.test(level))
  if (!levels.length) return {}
  return {
    thinkingLevels: levels.map(level => ({ id: level, label: effortLabel(level) })),
    ...(levels.includes(model.defaultReasoningEffort) ? { defaultThinking: model.defaultReasoningEffort } : {}),
  }
}

export interface CodexAppServerTurn {
  cwd: string
  prompt: string
  readOnly: DriverTurn['readOnly']
  resume?: string
  model?: string
  /** A reasoning effort the model advertises; unset keeps the thread's own. */
  effort?: string
  approval?: 'never' | 'on-request'
  reviewer?: 'user' | 'auto_review'
  review?: boolean
  compact?: boolean
  /** Attached images, sent with the turn as local image paths. */
  images?: string[]
  /** A skill the person called ("/name args"), sent with the turn so Codex loads it. */
  skill?: CommandCall
  send: (line: string) => void
  onSession: (id: string) => void
  onEvent: (event: Activity) => void
  onUsage?: (usage: DeliveryUsage) => void
  onContext?: (reading: ContextReading) => void
  /** Tokens in the window when the turn began, where an earlier turn said. */
  inContext?: number
  onCompacting?: (compacting: boolean) => void
  onCompacted?: (compaction: Compaction & { id: string }) => void
  onReady?: (ready: boolean) => void
  onServer?: (userAgent: string) => void
  /** Codex named the thread (thread/name/updated). */
  onThreadName?: (name: string) => void
  /** The instruction files Codex loaded for the thread. */
  onInstructions?: (paths: string[]) => void
  /** Commands Codex leaves running, across the turns of this process. */
  tasks?: TaskTracker
  todos?: TodoTracker
  /** Questions Codex asks and does not wait for; the answers come to its thread as messages. False when nobody can be asked. */
  ask?: (questions: NativeQuestion[]) => boolean
  approve?: (question: { title: string; detail: string; kind: string; questions?: Question[] }, signal: AbortSignal) => Promise<boolean | { answers: Record<string, string> }>
}

/** Commands the agent starts together begin within a moment of each other; a later step means it stopped waiting. */
const MOVED_ON = 2000

/** Native Codex stdio protocol. Process ownership and launch receipts stay in DeliveryRunner. */
/** A Codex error with its structured usage-limit fact, when it has one; its text says the reset. */
function usageOf(error: any): { failure?: import('../src/shared/agentFailure.ts').AgentFailure } {
  const failure = mergeFailure(codexUsageFailure(error), classifyFailure(String(error?.message ?? '')))
  return failure ? { failure } : {}
}

export class CodexAppServer {
  private nextId = 1
  private pending = new Map<number, Pending>()
  private approvals = new Map<string | number, AbortController>()
  private threadId = ''
  private turnId = ''
  private closed = false
  private cancelled = false
  private accepting = false
  private authReported = false
  private initialized?: Promise<void>
  private completion?: { resolve: (status: string) => void; reject: (error: Error) => void }
  private items = new Map<string, Activity>()
  private dirty = new Set<string>()
  private completedItems = new Set<string>()
  private reasoningSummaries = new Map<string, string[]>()
  /** Tokens in the window at the latest reading. */
  private inContext?: number
  /** A compaction whose new size is still to come. */
  private compaction?: Compaction & { id: string }
  private thinkingGroup?: { eventId: string; parts: Map<string, string> }
  private flushTimer?: ReturnType<typeof setTimeout>
  private userAgent = ''
  private agents = new Map<string, string>()
  /** The turn's last finished reply, and the images Codex generated in it. */
  private lastMessage?: { id: string; text: string }
  private generatedImages: Array<{ path: string; caption: string }> = []
  /** Image files the turn's messages show themselves. */
  private shownImages: string[] = []
  /** What the turn asked the person without waiting. */
  private asked: NativeQuestion[] = []

  /** When each command still running began, so one the agent has moved on from shows as a task. */
  private commands = new Map<string, { title: string; at: number }>()
  /** The turn Codex is in, however it began. */
  private current?: Promise<{ stopReason: string; resumed: boolean }>

  private turn: CodexAppServerTurn
  constructor(turn: CodexAppServerTurn) { this.turn = turn }

  private request(method: string, params: unknown, timeout = 30000, afterStop = false, replied?: (result: any) => void): Promise<any> {
    if (this.closed || this.cancelled && !afterStop) return Promise.reject(new Error('The Codex session is closed.'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Codex did not answer ${method}. Check its installed version and output. No turn was retried.`))
      }, timeout)
      // `replied` runs before anything Codex says next is read.
      this.pending.set(id, { resolve: result => { replied?.(result); resolve(result) }, reject, timer })
      try { this.turn.send(JSON.stringify({ id, method, params })) }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error) }
    })
  }

  initialize(): Promise<void> {
    return this.initialized ??= (async () => {
      const result = await this.request('initialize', { clientInfo: CODEX_CLIENT_INFO, capabilities: { experimentalApi: true } })
      this.userAgent = String(result.userAgent ?? 'Codex App Server')
      this.turn.onServer?.(this.userAgent)
      this.turn.send(JSON.stringify({ method: 'initialized', params: {} }))
    })()
  }

  /** The account's plan limits (account/rateLimits/read); no turn is started. */
  async rateLimits(): Promise<unknown> {
    await this.initialize()
    return this.request('account/rateLimits/read', {})
  }

  /** The skills Codex offers in a folder, enabled ones only. */
  async skills(cwd: string): Promise<AgentCommand[]> {
    await this.initialize()
    const result = await this.request('skills/list', { cwds: [cwd] })
    const commands: AgentCommand[] = (result.data ?? []).flatMap((entry: any) => entry.skills ?? [])
      .flatMap((skill: any) => skill?.enabled === false || typeof skill?.name !== 'string' || !/^[\w:.-]{1,120}$/.test(skill.name) || typeof skill?.path !== 'string' ? []
        : [{ name: skill.name, description: typeof skill.description === 'string' ? skill.description : '', path: skill.path }])
    const prior = new Set<string>()
    return commands.filter(command => { if (prior.has(command.name)) return false; prior.add(command.name); return true })
  }

  async models(): Promise<ModelOption[]> {
    await this.initialize()
    const models: ModelOption[] = []
    let cursor: string | null = null
    for (let page = 0; page < 20; page++) {
      const result = await this.request('model/list', { cursor, limit: 100 })
      for (const model of result.data ?? []) {
        if (typeof model.model === 'string' && !model.hidden) models.push({ id: model.model, label: model.displayName || model.model, ...codexEffort(model) })
      }
      if (!result.nextCursor || result.nextCursor === cursor) break
      cursor = result.nextCursor
    }
    return models
  }

  async run(): Promise<{ stopReason: string; resumed: boolean }> {
    await this.initialize()
    const policy = codexAppServerPolicy(this.turn.readOnly, this.turn.approval, process.platform, this.turn.reviewer, this.userAgent)
    const setup = { cwd: this.turn.cwd, ...policy, ...(this.turn.model ? { model: this.turn.model } : {}) }
    // Never silently replace a missing thread: the caller must decide whether to start fresh.
    // Ambio has the conversation itself. Without excludeTurns Codex answers with all of it, images included.
    const result = await this.request(this.turn.resume ? 'thread/resume' : 'thread/start', { ...setup, ...(this.turn.resume ? { threadId: this.turn.resume, excludeTurns: true } : {}) }, 120000)
    if (!result.thread?.id) throw new Error('Codex returned no thread identity. Update Codex or select exec for a new conversation.')
    if (this.turn.approval === 'on-request' && (result.approvalPolicy !== 'on-request' || result.approvalsReviewer !== (this.turn.reviewer ?? 'user') || result.sandbox?.type !== (this.turn.readOnly ? 'readOnly' : 'workspaceWrite'))) {
      throw new Error('Codex did not confirm the requested sandbox and approval reviewer. No prompt was sent and access was not widened.')
    }
    this.threadId = result.thread.id
    if (Array.isArray(result.instructionSources)) this.turn.onInstructions?.(result.instructionSources.filter((path: unknown): path is string => typeof path === 'string'))
    return this.current = this.take({})
  }

  /** Another turn in the thread this process has open; its settings replace the last turn's. */
  next(turn: CodexAppServerTurn): Promise<{ stopReason: string; resumed: boolean }> {
    this.turn = turn; this.cancelled = false
    const { sandbox, approvalPolicy, approvalsReviewer } = codexAppServerPolicy(turn.readOnly, turn.approval, process.platform, turn.reviewer, this.userAgent)
    return this.current = this.take({
      cwd: turn.cwd, approvalPolicy, ...(approvalsReviewer ? { approvalsReviewer } : {}), ...(turn.model ? { model: turn.model } : {}),
      sandboxPolicy: sandbox === 'danger-full-access' ? { type: 'dangerFullAccess' } : sandbox === 'read-only' ? { type: 'readOnly', networkAccess: false }
        : { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true },
    })
  }

  /** Follow the turn Codex has begun by itself. */
  listen(turn: CodexAppServerTurn): Promise<{ stopReason: string; resumed: boolean }> {
    this.turn = turn; this.cancelled = false
    return this.current ?? Promise.resolve({ stopReason: 'completed', resumed: true })
  }

  get busy(): boolean { return this.accepting }

  /** Asks Codex what its commands left running. A version that cannot say has none. */
  async checkTasks(): Promise<void> {
    const tasks = this.turn.tasks
    if (!tasks || !this.threadId || this.closed) return
    // Only a command that has not ended can still be running.
    if (!this.commands.size && !tasks.running().length) return
    let listed: any[]
    try { listed = await this.terminals() } catch { return }
    for (const item of listed) {
      tasks.start({ id: item.itemId, kind: 'command', title: item.command ?? this.commands.get(item.itemId)?.title ?? '', stop: 'task', step: `codex:${item.itemId}`, startedAt: this.commands.get(item.itemId)?.at })
    }
    tasks.only(new Set(listed.map(item => item.itemId)))
  }

  private async terminals(): Promise<any[]> {
    const result = await this.request('thread/backgroundTerminals/list', { threadId: this.threadId }, 3000, true)
    return (Array.isArray(result.data) ? result.data : []).filter((item: any) => typeof item?.itemId === 'string')
  }

  async stopTask(id: string): Promise<void> {
    const terminal = (await this.terminals()).find(item => item.itemId === id)
    if (terminal) await this.request('thread/backgroundTerminals/terminate', { threadId: this.threadId, processId: terminal.processId }, 10000, true)
  }

  taskOutput(id: string): string | undefined { return this.items.get(id)?.output }

  private async take(settings: object): Promise<{ stopReason: string; resumed: boolean }> {
    this.turn.onSession(this.threadId)
    if (this.cancelled) throw new Error('Codex was stopped before starting its turn.')
    if (this.turn.review) {
      const status = await this.startTurn('review/start', { threadId: this.threadId, delivery: 'inline', target: { type: 'uncommittedChanges' } })
      return { stopReason: status, resumed: !!this.turn.resume }
    }
    if (this.turn.compact) {
      const status = await this.startTurn('thread/compact/start', { threadId: this.threadId })
      if (status === 'completed') this.turn.onEvent({ kind: 'text', text: 'Conversation context compacted.' })
      return { stopReason: status, resumed: !!this.turn.resume }
    }
    const text = this.turn.prompt
    const images = this.turn.images ?? []
    // A called skill is named in the text ($name) and sent beside it, as Codex documents.
    let skill: CommandCall | undefined
    if (this.turn.skill) {
      const requested = this.turn.skill
      const offered = (await this.skills(this.turn.cwd)).find(item => item.name === requested.name && item.path === requested.path)
      if (!offered?.path) throw new Error(`The $${requested.name} skill is no longer available in this checkout. Refresh commands and try again.`)
      skill = { ...requested, path: offered.path }
    }
    const opening = (skill ? `$${skill.name}${skill.args ? ` ${skill.args}` : ''}${text || images.length ? '\n\n' : ''}` : '') + (images.length ? text + attachedImagesNote(images.length) : text)
    const input = [{ type: 'text', text: opening }, ...(skill ? [{ type: 'skill', name: skill.name, path: skill.path }] : []), ...images.map(path => ({ type: 'localImage', path }))]
    const status = await this.startTurn('turn/start', { threadId: this.threadId, input, summary: 'auto', ...settings, ...(this.turn.effort ? { effort: this.turn.effort } : {}) })
    return { stopReason: status, resumed: !!this.turn.resume }
  }

  private async startTurn(method: string, params: unknown): Promise<string> {
    if (this.closed || this.cancelled) throw new Error('The Codex session is closed.')
    // A server can finish before the start response arrives. Install the waiter first.
    const completed = this.accept()
    try {
      const result = await this.request(method, params, 120000)
      const compact = method === 'thread/compact/start'
      if (!compact && !result.turn?.id) throw new Error(`Codex returned no turn for ${method}.`)
      if (result.turn?.id) this.turnId = result.turn.id
      this.turn.onReady?.(!compact && method === 'turn/start' && this.accepting && !this.cancelled)
      return await completed
    } finally { this.accepting = false; this.turn.onReady?.(false); this.flush(); this.completion = undefined; this.abortApprovals() }
  }

  private accept(): Promise<string> {
    this.turnId = ''; this.accepting = true; this.authReported = false
    const completed = new Promise<string>((resolve, reject) => { this.completion = { resolve, reject } })
    void completed.catch(() => {})
    return completed
  }

  /** `taken` hears that Codex has the message before anything it says in answer, so the turn's record keeps that order. */
  async steer(text: string, taken?: () => void): Promise<void> {
    if (!this.accepting || !this.turnId || this.cancelled) throw new Error('Codex is not accepting corrections. Your draft is kept; send it as the next message.')
    const result = await this.request('turn/steer', { threadId: this.threadId, expectedTurnId: this.turnId, input: [{ type: 'text', text }] }, undefined, false,
      reply => { if (reply?.turnId === this.turnId) { this.flush(); taken?.() } })
    if (result.turnId !== this.turnId) throw new Error('Codex did not confirm the active turn. Check its output before retrying.')
  }

  cancel(): void {
    if (this.closed || this.cancelled) return
    this.turn.onReady?.(false)
    this.abortApprovals()
    if (this.threadId && this.turnId && this.accepting) void this.request('turn/interrupt', { threadId: this.threadId, turnId: this.turnId }).catch(() => {})
    this.cancelled = true
  }

  close(reason = 'Codex exited before completing its turn.'): void {
    if (this.closed) return
    this.closed = true; this.turn.onReady?.(false); this.flush(); this.abortApprovals()
    for (const waiting of this.pending.values()) { clearTimeout(waiting.timer); waiting.reject(new Error(reason)) }
    this.pending.clear()
    this.completion?.reject(new Error(reason))
  }

  private abortApprovals(): void { for (const controller of this.approvals.values()) controller.abort(); this.approvals.clear() }

  private reportAuthError(): void {
    if (this.authReported) return
    this.authReported = true
    this.turn.onEvent({ kind: 'error', text: CODEX_SIGN_IN_MESSAGE, signIn: 'codex' })
  }

  receive(line: string): void {
    if (this.closed) return
    let message: any
    try { message = JSON.parse(line) } catch { return }
    if (!message || typeof message !== 'object') return
    if (!message.method && message.id !== undefined) {
      const waiting = this.pending.get(message.id)
      if (!waiting) return
      clearTimeout(waiting.timer); this.pending.delete(message.id)
      if (message.error) waiting.reject(codexAuthError(message.error) ? new CodexAuthError() : new Error(String(message.error.message ?? 'Codex refused the request.')))
      else waiting.resolve(message.result ?? {})
      return
    }
    const params = message.params ?? {}
    if (message.id !== undefined) { void this.serverRequest(message.id, message.method, params); return }
    if (message.method === 'thread/name/updated') {
      if (params.threadId === this.threadId && typeof params.threadName === 'string' && params.threadName.trim()) this.turn.onThreadName?.(params.threadName)
      return
    }
    if (message.method === 'serverRequest/resolved') { this.approvals.get(params.requestId)?.abort('resolved'); this.approvals.delete(params.requestId); return }
    if (message.method === 'thread/started' && (params.thread?.parentThreadId === this.threadId || this.agents.has(params.thread?.parentThreadId))) {
      const thread = params.thread
      this.agents.set(thread.id, [thread.agentNickname, thread.agentRole].filter(Boolean).join(' · ') || thread.id)
      return
    }
    if (this.accepting && this.agents.has(params.threadId) && (message.method === 'item/started' || message.method === 'item/completed')) {
      this.item(params.item, message.method === 'item/completed', { threadId: params.threadId, label: this.agents.get(params.threadId)! })
      return
    }
    const eventTurn = params.turnId ?? params.turn?.id
    // A command can outlive its turn: what it prints is kept, and its step is settled when it ends.
    // Between the turn's end and the list of what it left, only the command itself is known.
    const itemId = params.item?.id ?? params.itemId
    const outlives = !!itemId && !!this.turn.tasks && (this.commands.has(itemId) || !!this.turn.tasks.get(itemId))
    if (outlives && params.threadId === this.threadId && (!this.accepting || eventTurn !== this.turnId)) {
      if (message.method === 'item/commandExecution/outputDelta') {
        const old = this.items.get(itemId)
        if (old) this.items.set(itemId, { ...old, output: ((old.output ?? '') + String(params.delta ?? '')).slice(-16000) })
      } else if (message.method === 'item/completed') {
        this.item(params.item, true)
        this.turn.tasks!.end(itemId, endedState(params.item.status, !!params.item.exitCode))
      }
      return
    }
    // Codex can begin a turn by itself when a task reports back.
    if (!this.accepting && message.method === 'turn/started' && params.threadId === this.threadId && params.turn?.id && params.turn.id !== this.turnId && this.turn.tasks) {
      this.cancelled = false
      this.current = this.accept().then(stopReason => ({ stopReason, resumed: true }))
      void this.current.catch(() => {})
    }
    if (!this.accepting || params.threadId !== this.threadId || this.turnId && eventTurn && eventTurn !== this.turnId) return
    if (message.method === 'turn/started' && params.turn?.id) { this.turnId = params.turn.id; this.lastMessage = undefined; this.generatedImages = []; this.shownImages = []; this.asked = [] }
    if (message.method === 'turn/completed') {
      this.accepting = false; this.turn.onReady?.(false)
      // A turn that only asked still says so: its reply is the last thing it wrote.
      if (this.asked.length && !this.lastMessage) {
        this.lastMessage = { id: 'asked', text: this.asked.map(item => item.question).join('\n\n') }
        this.update('asked', { kind: 'text', text: this.lastMessage.text }, true)
      }
      this.finishImages()
      for (const id of this.items.keys()) if (!this.commands.has(id)) this.completedItems.add(id)
      this.flush(); this.abortApprovals()
      this.reasoningSummaries.clear(); this.thinkingGroup = undefined
      if (codexAuthError(params.turn?.error)) this.reportAuthError()
      else if (params.turn?.error?.message) this.turn.onEvent({ kind: 'error', text: params.turn.error.message, ...usageOf(params.turn.error) })
      this.completion?.resolve(params.turn?.status ?? 'failed')
    } else if (message.method === 'error') {
      if (!params.willRetry && codexAuthError(params.error)) this.reportAuthError()
      else if (!params.willRetry || !codexUsageFailure(params.error)) this.turn.onEvent({ kind: 'error', text: String(params.error?.message ?? 'Codex reported an error.'), ...usageOf(params.error) })
    } else if (message.method === 'thread/tokenUsage/updated') {
      // `last` is the last inference, not the whole turn (which can make many calls).
      const usage = params.tokenUsage?.total ?? params.tokenUsage?.last
      if (usage) this.turn.onUsage?.({ ...(params.tokenUsage?.total ? { scope: 'thread' as const } : {}), inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens, outputTokens: usage.outputTokens, reasoningOutputTokens: usage.reasoningOutputTokens, totalTokens: usage.totalTokens })
      // The last call read the whole conversation, so its size is what the window holds.
      const last = params.tokenUsage?.last
      const context = contextReading(last?.totalTokens, params.tokenUsage?.modelContextWindow, { last: { input: last?.inputTokens ?? 0, cached: last?.cachedInputTokens ?? 0, output: last?.outputTokens ?? 0 } })
      if (context) this.turn.onContext?.(context)
      if (typeof last?.totalTokens !== 'number') return
      // Codex says how large the conversation is now only in the reading after a compaction.
      if (this.compaction && last.totalTokens < (this.compaction.before ?? 0)) this.turn.onCompacted?.({ ...this.compaction, after: last.totalTokens })
      this.compaction = undefined
      this.inContext = last.totalTokens
    } else if (message.method === 'turn/plan/updated') {
      this.turn.todos?.replace(params.plan, params.explanation)
    } else if (message.method === 'turn/diff/updated') {
      this.update(`diff:${this.turnId}`, { kind: 'tool', text: 'Changes in this turn', diff: String(params.diff ?? '').slice(0, 64000) })
    } else if (message.method === 'item/autoApprovalReview/started' || message.method === 'item/autoApprovalReview/completed') {
      const review = params.review ?? {}
      this.update(`review:${params.reviewId}`, { kind: 'tool', text: `Auto review · ${review.status ?? (message.method.endsWith('/started') ? 'reviewing' : 'completed')}${review.rationale ? ` · ${review.rationale}` : ''}`, status: review.status }, message.method.endsWith('/completed'), true)
    } else if (message.method === 'item/reasoning/summaryPartAdded') {
      const id = String(params.itemId)
      const parts = this.reasoningSummaries.get(id) ?? []
      const index = typeof params.summaryIndex === 'number' && params.summaryIndex >= 0 ? params.summaryIndex : parts.length
      while (parts.length <= index) parts.push('')
      this.reasoningSummaries.set(id, parts)
    } else if (message.method === 'item/agentMessage/delta' || message.method === 'item/reasoning/summaryTextDelta' || message.method === 'item/commandExecution/outputDelta') {
      const id = String(params.itemId)
      const old = this.items.get(id)
      const delta = String(params.delta ?? '')
      if (message.method.endsWith('outputDelta')) this.update(id, { kind: 'tool', text: old?.text ?? 'Shell', ...old, output: ((old?.output ?? '') + delta).slice(-16000) })
      else if (message.method === 'item/reasoning/summaryTextDelta') {
        const parts = this.reasoningSummaries.get(id) ?? []
        const index = typeof params.summaryIndex === 'number' && params.summaryIndex >= 0 ? params.summaryIndex : Math.max(0, parts.length - 1)
        while (parts.length <= index) parts.push('')
        parts[index] = (parts[index] ?? '') + delta
        this.reasoningSummaries.set(id, parts)
        const text = normalizeThinkingText(parts.map(part => part.trim()).filter(Boolean).join('\n\n')).slice(0, 64000)
        this.updateReasoning(id, text, true)
      } else {
        const nextText = ((old?.text ?? '') + delta).slice(0, 64000)
        this.update(id, { kind: 'text', text: nextText })
      }
    } else if (message.method === 'item/started' || message.method === 'item/completed') this.item(params.item, message.method === 'item/completed')
  }

  /**
   * Coalesce consecutive Codex reasoning items and their summary parts into one
   * timeline block so summary lines keep uniform paragraph spacing until a tool
   * or message begins.
   */
  private updateReasoning(itemId: string, text: string, live: boolean): void {
    const clean = text.trim()
    if (!clean) {
      if (!live && this.thinkingGroup?.parts.has(itemId)) {
        this.thinkingGroup.parts.delete(itemId)
        const joined = [...this.thinkingGroup.parts.values()].filter(Boolean).join('\n\n').slice(0, 64000)
        if (joined) this.update(this.thinkingGroup.eventId, { kind: 'thinking', text: joined }, true, true)
        else this.thinkingGroup = undefined
      }
      return
    }
    this.thinkingGroup ??= { eventId: itemId, parts: new Map() }
    this.thinkingGroup.parts.set(itemId, clean)
    const joined = [...this.thinkingGroup.parts.values()].filter(Boolean).join('\n\n').slice(0, 64000)
    this.update(this.thinkingGroup.eventId, { kind: 'thinking', text: joined, ...(live ? { live: true } : {}) }, !live, !live)
  }

  private update(id: string, activity: Activity, done = false, immediate = false): void {
    if (activity.kind !== 'thinking') this.thinkingGroup = undefined
    this.items.set(id, { ...activity, id: `codex:${id}` }); this.dirty.add(id)
    if (done) this.completedItems.add(id)
    else this.completedItems.delete(id)
    if (immediate) this.flush()
    else this.flushTimer ??= setTimeout(() => this.flush(), 100)
  }

  /**
   * Codex's generated images end its reply, as if it had linked them; the
   * reply is the turn's last message, or the images alone when it wrote none.
   * One it showed itself is left where it put it, also when what it linked is
   * its own copy of the file.
   */
  private finishImages(): void {
    if (!this.generatedImages.length) return
    const unshown = this.generatedImages.filter(image => !this.shownImages.some(shown => sameFile(shown, image.path)))
    this.generatedImages = []
    if (!unshown.length) return
    const images = generatedImageMarkdown(unshown)
    if (this.lastMessage) this.update(this.lastMessage.id, { kind: 'text', text: `${this.lastMessage.text}\n\n${images}` }, true)
    else this.update('generated-images', { kind: 'text', text: images }, true)
  }

  flush(): void {
    clearTimeout(this.flushTimer); this.flushTimer = undefined
    for (const id of this.dirty) this.turn.onEvent(this.items.get(id)!)
    this.dirty.clear()
    this.evictItems()
  }

  private evictItems(): void {
    for (const id of this.completedItems) {
      if (this.items.size <= ITEM_CACHE_LIMIT) break
      if (this.dirty.has(id)) continue
      this.items.delete(id); this.completedItems.delete(id)
    }
  }

  private item(item: any, done: boolean, actor?: { threadId: string; label: string }): void {
    if (!item?.id) return
    // Child tool evidence belongs in the parent run; its text/thought transcript does not.
    if (actor && ['userMessage', 'agentMessage', 'reasoning', 'plan', 'enteredReviewMode', 'exitedReviewMode'].includes(item.type)) return
    const update = (id: string, activity: Activity, immediate = false) => this.update(actor ? `${actor.threadId}:${id}` : id, actor && !activity.text.startsWith('Subagent ·') ? { ...activity, text: `Subagent · ${actor.label} · ${activity.text}` } : activity, done, immediate)
    const old = this.items.get(actor ? `${actor.threadId}:${item.id}` : item.id)
    // A question it carries on without comes as a message that also carries its choices.
    if (item.type === 'agentMessage' && Array.isArray(item.questions) && item.questions.length && this.turn.ask) {
      if (!done) return
      const questions = item.questions.map((asked: any) => ({ question: String(asked?.title ?? ''), options: Array.isArray(asked?.options) ? asked.options.map(String) : [] }))
      if (this.turn.ask(questions)) { this.asked.push(...questions); return }
    }
    if (item.type === 'agentMessage' && (done || !old)) update(item.id, { kind: 'text', text: String(item.text ?? '').slice(0, 64000) })
    if (item.type === 'reasoning' && done) {
      const summaryParts = Array.isArray(item.summary) ? item.summary.map((part: unknown) => String(part ?? '').trim()).filter(Boolean) : []
      const streamedParts = (this.reasoningSummaries.get(item.id) ?? []).map(part => part.trim()).filter(Boolean)
      this.reasoningSummaries.delete(item.id)
      const text = normalizeThinkingText((summaryParts.length ? summaryParts : streamedParts).join('\n\n')).slice(0, 64000)
      this.updateReasoning(item.id, text, false)
    }
    if (!actor) this.noteCommands(item, done)
    if (item.type === 'contextCompaction' && !actor) {
      this.turn.onCompacting?.(!done)
      // Codex's own /compact answers for itself.
      if (done && !this.turn.compact) {
        this.compaction = { id: `codex:${item.id}`, before: this.inContext ?? this.turn.inContext }
        this.turn.onCompacted?.(this.compaction)
      }
    }
    if (item.type === 'commandExecution') {
      const files = commandReadTargets(item.commandActions)
      const status = done && item.exitCode != null && item.exitCode !== 0 ? 'failed' : item.status ?? (done ? undefined : 'inProgress')
      update(item.id, { kind: 'tool', text: `Shell · ${item.command ?? ''}`, ...(item.command ? { command: String(item.command) } : {}), status, output: String(item.aggregatedOutput ?? old?.output ?? '').slice(-16000), exitCode: item.exitCode, ...(files.length || old?.fileTargets ? { fileTargets: files.length ? files : old?.fileTargets } : {}) }, true)
    }
    if (item.type === 'fileChange') update(item.id, { kind: 'tool', text: `Edit · ${(item.changes ?? []).map((change: any) => change.path).join(', ')}`, status: item.status ?? (done ? 'completed' : 'inProgress'), diff: (item.changes ?? []).map((change: any) => `${change.path}\n${change.diff ?? ''}`).join('\n').slice(0, 64000), fileTargets: patchFileTargets(item.changes) }, true)
    if (item.type === 'mcpToolCall') {
      // What it was asked and what it answered, so the step can be opened.
      const answered = Array.isArray(item.result?.content) ? item.result.content.filter((part: any) => part?.type === 'text').map((part: any) => String(part.text ?? '')).join('\n') : ''
      const input = item.arguments && typeof item.arguments === 'object' && Object.keys(item.arguments).length ? JSON.stringify(item.arguments, null, 2).slice(0, 4000) : undefined
      const output = (item.error?.message ? String(item.error.message) : answered).slice(0, 8000)
      update(item.id, { kind: 'tool', text: `${item.server === 'ambio' ? 'Ambio' : item.server} · ${item.tool}`, status: item.status ?? (done ? item.error ? 'failed' : 'completed' : 'inProgress'), ...(input ? { input } : {}), ...(output ? { output } : {}) }, true)
    }
    if (item.type === 'dynamicToolCall') update(item.id, { kind: 'tool', text: String(item.tool ?? item.type), status: item.status ?? (done ? 'completed' : 'inProgress') }, true)
    if (item.type === 'collabAgentToolCall') {
      const receivers = [...new Set<string>([...(item.receiverThreadIds ?? []), ...Object.keys(item.agentsStates ?? {})])]
      const targets = receivers.map((id: string) => `${this.agents.get(id) ?? id}${item.agentsStates?.[id]?.status ? ` (${item.agentsStates[id].status})` : ''}`).join(', ')
      const source = item.senderThreadId && item.senderThreadId !== this.threadId ? this.agents.get(item.senderThreadId) ?? item.senderThreadId : 'Main agent'
      update(item.id, { kind: 'tool', text: `Subagent · ${source} · ${item.tool}${targets ? ` → ${targets}` : ''}${item.prompt ? ` · ${String(item.prompt).slice(0, 1000)}` : ''}`, status: item.status ?? (done ? 'completed' : 'inProgress') }, true)
    }
    if (item.type === 'subAgentActivity') {
      const name = this.agents.get(item.agentThreadId) ?? item.agentPath ?? item.agentThreadId
      if (item.agentThreadId) this.agents.set(item.agentThreadId, name)
      const status = item.kind === 'started' ? 'inProgress' : item.kind === 'interrupted' ? 'declined' : item.kind
      update(item.id, { kind: 'tool', text: `Subagent · ${name} · ${item.kind}${item.model ? ` · ${item.model}` : ''}`, status }, true)
    }
    if (item.type === 'functionCallOutput' && done) update(item.id, { kind: 'tool', text: `Tool · ${item.name}`, output: typeof item.output === 'string' ? item.output.slice(-16000) : JSON.stringify(item.output ?? '').slice(-16000) }, true)
    if (item.type === 'plan') { this.thinkingGroup = undefined; update(item.id, { kind: 'thinking', text: String(item.text ?? '').slice(0, 64000) }) }
    if (item.type === 'agentMessage' && done && !actor) {
      this.lastMessage = { id: item.id, text: String(item.text ?? '').slice(0, 64000) }
      this.shownImages.push(...replyImagePaths(this.lastMessage.text, this.turn.cwd))
    }
    if (item.type === 'imageGeneration') {
      // Codex saves what it generates; the reply shows it (finishImages).
      const caption = String(item.revisedPrompt ?? '').replace(/\s+/g, ' ').trim()
      const saved = done && typeof item.savedPath === 'string' && item.savedPath ? item.savedPath : undefined
      update(item.id, { kind: 'tool', text: `Generate image${caption ? ` · ${caption.slice(0, 200)}` : ''}`, status: item.status ?? (done ? 'completed' : 'inProgress'), ...(saved ? { output: saved } : {}) }, true)
      if (saved && !this.generatedImages.some(image => image.path === saved)) this.generatedImages.push({ path: saved, caption })
    }
    if (item.type === 'enteredReviewMode') update(item.id, { kind: 'tool', text: `Review · ${item.review}` }, true)
    if (item.type === 'exitedReviewMode' && done) update(item.id, { kind: 'text', text: String(item.review ?? '').slice(0, 64000) })
  }

  /** A command still running once the agent has gone on to something else runs in the background. */
  private noteCommands(item: any, done: boolean): void {
    const command = item.type === 'commandExecution'
    if (command && done) {
      this.commands.delete(item.id)
      this.turn.tasks?.end(item.id, endedState(item.status, !!item.exitCode))
      return
    }
    if (done || item.type === 'userMessage') return
    const now = Date.now()
    for (const [id, running] of this.commands) if (id !== item.id && now - running.at > MOVED_ON) {
      this.turn.tasks?.start({ id, kind: 'command', title: running.title, stop: 'task', step: `codex:${id}`, startedAt: running.at })
    }
    if (command && !this.commands.has(item.id)) this.commands.set(item.id, { title: String(item.command ?? ''), at: now })
  }

  private async serverRequest(id: string | number, method: string, params: any): Promise<void> {
    const reply = (result: unknown) => { if (!this.closed) this.turn.send(JSON.stringify({ id, result })) }
    const owns = this.accepting && !this.cancelled && params.threadId === this.threadId && params.turnId === this.turnId
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      if (!owns) { reply({ decision: 'decline' }); return }
      const file = method.includes('fileChange')
      if (file && this.turn.readOnly) { reply({ decision: 'decline' }); return }
      const controller = new AbortController()
      if (this.approvals.has(id)) return
      this.approvals.set(id, controller)
      const question = { title: file ? 'Codex wants to edit files' : 'Codex wants to run a command', kind: file ? 'edit' : 'command', detail: [params.command, params.cwd, params.reason, params.grantRoot, params.networkApprovalContext ? JSON.stringify(params.networkApprovalContext) : '', file ? this.items.get(params.itemId)?.diff : ''].filter(Boolean).join('\n').slice(0, 8000) }
      let allowed = false
      try { allowed = await this.turn.approve?.(question, controller.signal) === true } catch { /* no answer is a refusal */ }
      if (this.approvals.get(id) !== controller) return
      this.approvals.delete(id)
      reply({ decision: allowed && !controller.signal.aborted && this.accepting && !this.cancelled ? 'accept' : 'decline' })
      return
    }
    if (method === 'item/tool/requestUserInput') {
      // This protocol has no decline enum: refuse with a request error, never
      // invent an answer or submit an empty successful form.
      const decline = () => { if (!this.closed) this.turn.send(JSON.stringify({ id, error: { code: -32000, message: 'The user declined to answer Codex\u2019s question.' } })) }
      const questions = params.questions
      if (!owns || !Array.isArray(questions) || !questions.length || questions.length > 8 ||
        questions.some(q => !q || typeof q.id !== 'string' || !q.id || typeof q.question !== 'string' || !q.question.trim() || q.isSecret) ||
        new Set(questions.map(q => q.id)).size !== questions.length || new Set(questions.map(q => q.question)).size !== questions.length) { decline(); return }
      if (this.approvals.has(id)) return
      const controller = new AbortController()
      this.approvals.set(id, controller)
      let answer: boolean | { answers: Record<string, string> } | undefined
      try {
        answer = await Promise.race([
          this.turn.approve?.({ title: 'Codex is asking', kind: 'question', detail: '', questions: questions.map(q => ({ question: q.question, header: q.header, options: q.options ?? [] })) }, controller.signal),
          new Promise<false>(resolve => controller.signal.addEventListener('abort', () => resolve(false), { once: true })),
        ])
      } catch { /* denial, timeout and cancellation all refuse */ }
      const live = this.approvals.get(id) === controller && !controller.signal.aborted && this.accepting && !this.cancelled
      if (this.approvals.get(id) === controller) this.approvals.delete(id)
      if (controller.signal.reason === 'resolved') return
      const answers = answer && typeof answer === 'object' ? answer.answers : undefined
      if (!live || !answers || questions.some(q => typeof answers[q.question] !== 'string' || !answers[q.question].trim())) { decline(); return }
      reply({ answers: Object.fromEntries(questions.map(q => [q.id, { answers: [answers[q.question]] }])) })
      return
    }
    // Never grant permission profiles or accept an MCP URL flow.
    if (method === 'item/permissions/requestApproval') { reply({ permissions: {}, scope: 'turn' }); return }
    if (method === 'mcpServer/elicitation/request') { reply({ action: 'decline', content: null }); return }
    this.turn.send(JSON.stringify({ id, error: { code: -32601, message: `Ambio does not support ${method}` } }))
  }
}
