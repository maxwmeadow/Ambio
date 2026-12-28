import { endedState, type TaskTracker } from './backgroundTasks.ts'
import type { TodoTracker } from './agentTodos.ts'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import type { DeliveryEvent, DeliveryUsage } from '../src/shared/agentDelivery.ts'
import { contextReading, type ContextReading } from '../src/shared/agentContext.ts'
import { PROSE_MAX, prose, shellCommand, thoughts } from './agentDrivers.ts'
import { attachedImagesNote, fileUri, inlineImage } from './attachments.ts'
import type { Attachment } from '../src/shared/attachments.ts'
import { commandLine, type AgentCommand, type CommandCall } from '../src/shared/agentCommands.ts'
import { fileTargets, nativeFileTargets, scopedFileTargets } from './agentFileTargets.ts'
import { elicitationForm, fit, grokForm, type AgentForm } from './acpQuestions.ts'
import { grokModelState, grokSignInRequired } from './grokHeadless.ts'
import type { AskPermission } from './claudeAgentSdk.ts'

/**
 * One turn of a conversation with an agent that speaks the Agent Client
 * Protocol (agentclientprotocol.com): JSON-RPC 2.0, one message a line, over
 * the agent process's stdin and stdout.
 *
 * Where a host's print mode is a prompt in and text out, ACP is a session:
 * Ambio hands the agent its own MCP server for that session, continues the
 * session an earlier turn left, hears what the agent is doing as it does it,
 * and answers the agent's requests for permission. This module is only the
 * protocol. The process, its receipt and its log belong to the runner.
 */

export interface AcpMcpServer { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }

/**
 * The opening prompt with what the person attached: images inline when the
 * agent says it takes them (promptCapabilities.image), and everything else, or
 * every image when it does not, as a link to the file (always allowed).
 */
export function acpPrompt(text: string, attachments: readonly Attachment[], capabilities: { image?: boolean }): unknown[] {
  const inline = capabilities.image === true
  const images = inline ? attachments.filter(item => item.kind === 'image').flatMap(item => { const image = inlineImage(item.path); return image ? [{ item, image }] : [] }) : []
  const sentInline = new Set(images.map(entry => entry.item.path))
  const links = attachments.filter(item => !sentInline.has(item.path)).map(item => ({ type: 'resource_link', uri: fileUri(item.path), name: item.label }))
  return [
    { type: 'text', text: images.length ? text + attachedImagesNote(images.length) : text },
    ...images.map(({ image }) => ({ type: 'image', mimeType: image.mimeType, data: image.data })),
    ...links,
  ]
}

/**
 * How an ACP agent is held to an access level below full access. Whatever the
 * agent then asks goes to the person; without this, every request is approved.
 */
export interface AcpAccess {
  /** The agent's own mode for the level. */
  mode?: string
  /** The agent's own session option for the level. */
  option?: { id: string; value: string }
  /** What the session is opened with, for an agent that takes its permissions there. */
  meta?: Record<string, boolean>
  /** What its process is started with, where its own settings could otherwise widen the level. */
  env?: Record<string, string>
  /** Edits inside the project need no answer from the person, for an agent that has no such mode itself. */
  allowsEdits?: boolean
}

export interface AcpTurn {
  cwd: string
  prompt: string
  /** The same request with the conversation so far, for when the agent's own session cannot be continued. */
  freshPrompt?: string
  /** The agent may not change the project (DriverTurn.readOnly). */
  readOnly: boolean
  mcpServers: AcpMcpServer[]
  /** The agent session an earlier turn of this conversation ran in. */
  resume?: string
  authentication?: 'grok'
  /** Copilot tells apart its subagents, its background work and the end of its reply, when asked to. */
  copilot?: boolean
  model?: string
  thinking?: string
  /** Only the agent's own plan mode keeps a read-only turn from editing: without it the turn does not start. */
  planModeRequired?: boolean
  steering?: boolean
  onSteering?(ready: boolean): void
  /** What the person attached from outside the map, sent with the opening prompt. */
  attachments?: Attachment[]
  /** One of the agent's own commands, run before Ambio's request in the same session. */
  command?: CommandCall
  /** The agent's commands, as it advertises them (available_commands_update). */
  onCommands?: (commands: AgentCommand[]) => void
  mapping?: boolean
  /** The access level the turn runs at; unset is full access. */
  access?: AcpAccess
  /** The person's permission desk: requests below full access, and the agent's questions at any level. */
  ask?: AskPermission
  /** Sends one line to the agent. */
  send: (line: string) => void
  onSession: (sessionId: string) => void
  onEvent: (event: Omit<DeliveryEvent, 'at'>) => void
  /** What the agent leaves running, across the turns of this process. */
  tasks?: TaskTracker
  todos?: TodoTracker
  /** The agent has said its piece and only background work keeps its prompt open. */
  onQuiet?: () => void
  /** Token use the agent reports for the turn's prompts, summed across corrections. */
  onUsage?: (usage: DeliveryUsage) => void
  onContext?: (reading: ContextReading) => void
}

export interface AcpOutcome {
  /** Why the agent stopped: end_turn, max_tokens, refusal, cancelled… */
  stopReason: string
  /** True when the turn ran in the session it was asked to continue. */
  resumed: boolean
}

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> }

class GrokRequestTimeout extends Error {}

/** Session construction can wait for each of the user's MCP servers to start. */
export function grokRequestTimeout(method: string): number | undefined {
  return method === 'session/prompt' || method === '_session/steering' ? undefined
    : ['session/new', 'session/load', 'session/resume'].includes(method) ? 120000 : 30000
}

// A /plan turn may look, run commands and talk to Ambio; it may not edit the
// project's files. Any other turn is allowed everything it asks for.
// ACP names what a tool call does, so the rule is on the kind.
const CHANGES_THE_PROJECT = new Set(['edit', 'delete', 'move'])

function clip(text: string, max = 400): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

const DETAIL_MAX = 64000

/** A file change as a unified diff: the changed lines with three lines around them. */
export function unifiedDiff(file: string, oldText: string | null | undefined, newText: string | null | undefined): string {
  const split = (text: string | null | undefined) => text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n') : []
  const before = split(oldText), after = split(newText)
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = 0
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
  const removed = before.slice(start, before.length - end), added = after.slice(start, after.length - end)
  // The changed middle as removals and additions, matched line by line where
  // it is small enough to compare; otherwise all of it is replaced.
  const body: string[] = []
  if (removed.length * added.length <= 1_000_000) {
    const lcs = Array.from({ length: removed.length + 1 }, () => new Uint32Array(added.length + 1))
    for (let i = removed.length - 1; i >= 0; i--) for (let j = added.length - 1; j >= 0; j--) lcs[i][j] = removed[i] === added[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    let i = 0, j = 0
    while (i < removed.length || j < added.length) {
      if (i < removed.length && j < added.length && removed[i] === added[j]) { body.push(` ${removed[i++]}`); j++ }
      else if (j < added.length && (i === removed.length || lcs[i][j + 1] > lcs[i + 1][j])) body.push(`+${added[j++]}`)
      else body.push(`-${removed[i++]}`)
    }
  } else body.push(...removed.map(line => `-${line}`), ...added.map(line => `+${line}`))
  const lead = before.slice(Math.max(0, start - 3), start), tail = before.slice(before.length - end, before.length - end + 3)
  const oldStart = start - lead.length, oldCount = lead.length + removed.length + tail.length, newCount = lead.length + added.length + tail.length
  const header = `--- ${oldText == null ? '/dev/null' : `a/${file}`}\n+++ b/${file}\n@@ -${oldCount ? oldStart + 1 : 0},${oldCount} +${newCount ? oldStart + 1 : 0},${newCount} @@`
  return [header, ...lead.map(line => ` ${line}`), ...body, ...tail.map(line => ` ${line}`)].join('\n')
}

/** The verb a tool kind reads as when its title does not start with one. */
const ACP_KIND_VERB: Record<string, string> = { read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', execute: 'Run', fetch: 'Fetch' }

/**
 * A path as a person writes it: inside the project, from the project
 * (`notes/a.md`); elsewhere in home, from home (`~/.gemini/config/x.md`).
 */
export function homeShortened(path: string, home = os.homedir(), project = ''): string {
  const normal = path.replace(/\\/g, '/')
  const within = (folder: string) => {
    const root = folder.replace(/\\/g, '/').replace(/\/+$/, '')
    return root && normal.toLowerCase().startsWith(`${root.toLowerCase()}/`) ? normal.slice(root.length + 1) : undefined
  }
  const inProject = project ? within(project) : undefined
  if (inProject !== undefined) return inProject
  const inHome = within(home)
  return inHome !== undefined ? `~/${inHome}` : normal
}

/**
 * The one label for an ACP tool call: its verb and what it acted on, said
 * once. agy titles a read or an edit "File <path relative to its cwd>" and reports the
 * same file again as an absolute location; the location, from home, is the
 * one kept. A title that already names the location's file keeps no second
 * copy of it.
 */
export function acpToolLabel(title: string, kind: string | undefined, location: string | undefined, home = os.homedir(), project = ''): string {
  const where = location ? homeShortened(location, home, project) : ''
  const base = (path: string) => path.replace(/\\/g, '/').split('/').filter(Boolean).pop()?.toLowerCase() ?? ''
  const file = /^file\s+(.+)$/i.exec(title.trim())
  // agy titles reads and edits alike; the call's kind says which.
  if (file) return `${(kind && ACP_KIND_VERB[kind]) || 'Read'} · ${where || file[1]}`
  const words = title.trim()
  const named = !!where && words.toLowerCase().includes(base(where))
  const verb = kind && ACP_KIND_VERB[kind] && !new RegExp(`^${ACP_KIND_VERB[kind]}\\b`, 'i').test(words) && !/^(run\s+)?mcp_/i.test(words) ? ACP_KIND_VERB[kind] : ''
  return [verb, words, named ? '' : where].filter(Boolean).join(' · ')
}

/** A tool's arguments as text a person can read, or nothing when it has none. */
export function toolInput(value: unknown, max = 4000): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'string') return value.slice(0, max)
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0) return undefined
  try { return JSON.stringify(value, null, 2).slice(0, max) } catch { return undefined }
}

/** ACP tool content in the fields every agent's activity uses: text as output, file changes as a diff. */
export function acpToolDetail(content: unknown, rawOutput?: any): Pick<DeliveryEvent, 'output' | 'diff' | 'exitCode'> {
  const items: any[] = Array.isArray(content) ? content.slice(0, 32) : []
  const output = items.flatMap(item => item?.type === 'content' && item.content?.type === 'text' && typeof item.content.text === 'string' ? [item.content.text] : []).join('\n')
  const diff = items.flatMap(item => item?.type === 'diff' && typeof item.path === 'string'
    ? [unifiedDiff(item.path.slice(0, 1024), typeof item.oldText === 'string' ? item.oldText.slice(0, DETAIL_MAX) : null, typeof item.newText === 'string' ? item.newText.slice(0, DETAIL_MAX) : '')] : []).join('\n')
  const exit = rawOutput?.exit_code ?? rawOutput?.exitCode
  return {
    ...(output ? { output: output.slice(0, DETAIL_MAX) } : {}),
    ...(diff ? { diff: diff.slice(0, DETAIL_MAX) } : {}),
    ...(typeof exit === 'number' ? { exitCode: exit } : {}),
  }
}

/** The usage a prompt's result reports (agy 1.5: inputTokens, cachedReadTokens, thoughtTokens…), or none. */
export function acpUsage(usage: any): DeliveryUsage | undefined {
  if (!usage || typeof usage !== 'object' || typeof usage.inputTokens !== 'number') return undefined
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
  return {
    inputTokens: count(usage.inputTokens), cachedInputTokens: count(usage.cachedReadTokens), outputTokens: count(usage.outputTokens),
    reasoningOutputTokens: count(usage.thoughtTokens), totalTokens: count(usage.totalTokens) || count(usage.inputTokens) + count(usage.outputTokens),
  }
}

/** The agent's own mode that matches the turn: its plan mode for a read-only turn, else its working mode. */
export function acpModeFor(readOnly: boolean, available: Array<{ id: string; name?: string }>): string | undefined {
  const wanted = readOnly ? /plan|architect/i : /^(agent|code|build|default)$/i
  return available.find(item => wanted.test(item.id))?.id ?? available.find(item => wanted.test(item.name ?? ''))?.id
}

/** Which of the offered answers a turn gives to a permission request: a read-only turn refuses changes to the project. */
export function acpPermission(readOnly: boolean, kind: string | undefined, options: Array<{ optionId: string; kind?: string }>): string | undefined {
  const allowed = !readOnly || !CHANGES_THE_PROJECT.has(kind ?? 'other')
  const pick = (kinds: string[]) => kinds.map(wanted => options.find(option => option.kind === wanted)).find(Boolean)?.optionId
  return allowed ? pick(['allow_once', 'allow_always']) : pick(['reject_once', 'reject_always'])
}

/**
 * Whether a tool call is one of Ambio's own, which never ask. Antigravity
 * names the server in the call (and adds a suffix to a session's server when
 * its own settings have one of the same name); Grok puts it before the tool.
 */
export function ambioToolCall(call: any): boolean {
  const input = call?.rawInput ?? call?.args ?? {}
  if (call?.name === 'call_mcp_tool') return /^ambio(?:_[0-9a-f]{8})?$/.test(String(input.ServerName ?? ''))
  return typeof input.tool_name === 'string' && input.tool_name.startsWith('ambio__')
}

/** Copilot's own name for what it adds to the protocol. */
const COPILOT = 'github.com/copilot'
const COPILOT_EVENTS = ['assistant.turn_start', 'assistant.idle', 'session.idle', 'subagent.started', 'subagent.completed', 'subagent.failed', 'system.notification', 'user.message']
/** Copilot says it is idle just before it answers a prompt that nothing holds open. */
const IDLE_GRACE = 250
/** An idle Copilot with nothing running may never answer (github/copilot-cli#5815); then its reply is taken as over. */
const IDLE_LIMIT = 15000

/** How long an agent says nothing, with only background work going, before its reply is taken as over. */
const QUIET = 5000

/** How long after its reply Grok may still begin a turn for a correction that came too late for it. */
const LATE_GRACE = 1500

export class AcpClient {
  private nextId = 1
  private pending = new Map<number, Pending>()
  private turn: AcpTurn
  private sessionId = ''
  private commandInventory?: AgentCommand[]
  private earlyCommands?: { sessionId: string; update: unknown }
  private commandsReceived?: () => void
  /** Loading a session replays its history; that is not this turn speaking. */
  private replaying = false
  private toolKinds = new Map<string, string>()
  private todoCalls = new Set<string>()
  private toolTitles = new Map<string, string>()
  /** Each tool call is one activity item; an update replaces it and keeps what it did not repeat. */
  private tools = new Map<string, Omit<DeliveryEvent, 'at'>>()
  /** Reasoning and replies each keep one item identity as they stream. */
  private stream?: { id: string; kind: 'thinking' | 'text'; text: string }
  private streams = 0
  private streamTimer: ReturnType<typeof setTimeout> | undefined
  private usage: DeliveryUsage | undefined
  private closed = false
  private cancelled = false
  private prompting = false
  private takingCorrections = false
  /** What the agent said, when it connected, it takes in a prompt. */
  private promptCapabilities: { image?: boolean } = {}
  private prompted = false
  private steeringWork: Array<Promise<void>> = []
  private steeredOutcome: any
  /** Corrections Copilot or Grok has been given and not yet read. */
  private unread: Array<{ id?: string; text: string; accepted: boolean; read(): void; failed(error: Error): void }> = []
  /** Copilot says at the start whether it takes corrections (1.0.125 and later). */
  private steersCopilot = false
  private permissionWaits = new Set<AbortController>()
  private configuration: any
  /** The agent's turn under way, however it began. */
  private current?: Promise<AcpOutcome>
  private prompts = 0
  /** Ends the open prompt as its answer would. */
  private answered?: (result: any) => void
  private quietTimer?: ReturnType<typeof setTimeout>
  /** Ends a turn the agent began by itself, which no prompt returns from. */
  private unprompted?: () => void
  /** Grok's subagents still working; one that outlives the reply is a task. */
  private subagents = new Map<string, string>()
  /** Copilot's subagents still working, by its ID for each, with the step that started it. */
  private copilotAgents = new Map<string, { step: string; title: string }>()
  /** Every subagent of this session, with the last step that wrote to it: a finished one can be asked again. */
  private copilotAsked = new Map<string, { step: string; title: string }>()
  /** Copilot's background commands, by shell, with the step that started each. */
  private copilotShells = new Map<string, string>()
  private copilotCommands = new Set<string>()
  /** Steps a subagent took. */
  private agentSteps = new Set<string>()
  /** Copilot reports the end of its reply; without that, silence stands for it. */
  private reportsIdle = false
  private idle = false
  /** How Grok spells its own methods on the wire. */
  private extension = '_x.ai/'
  /** The models Grok listed when it connected. */
  private grokModels: any
  /** Ambio's own ID for the open prompt, which Grok reports its turns by. */
  private promptId = ''
  /** This prompt was given a correction, which Grok may run as a turn of its own after the reply. */
  private corrected = false
  /** Grok took a correction in and has not ended a turn since. */
  private correctionOpen = false
  /** Grok runs a turn other than the open prompt's. */
  private lateTurn = false
  private lateTimer?: ReturnType<typeof setTimeout>
  private lateOver?: () => void

  constructor(turn: AcpTurn) { this.turn = turn }

  private request<T = any>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      // Handshakes and setup are bounded; a model turn has no time limit.
      const timeout = grokRequestTimeout(method)
      const timer = timeout === undefined ? undefined : setTimeout(() => {
        this.pending.delete(id)
        const recovery = method.startsWith('session/') ? 'Check Grok’s MCP server startup and session output, then try again.'
            : 'Check Grok’s output and installed version, then try again.'
        reject(new GrokRequestTimeout(`${this.turn.authentication === 'grok' ? 'Grok' : 'The agent'} did not answer ${method} within ${timeout / 1000}s. ${this.turn.authentication === 'grok' ? recovery : 'Check the agent’s version, sign-in and server startup, then try again.'}`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.turn.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  /** The agent process ended; nothing still waiting will be answered. */
  close(reason = 'The agent exited before the turn finished.'): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.quietTimer)
    this.unprompted?.()
    this.lateOver?.()
    for (const controller of this.permissionWaits) controller.abort()
    this.flushStream()
    for (const waiting of this.pending.values()) { clearTimeout(waiting.timer); waiting.reject(new Error(reason)) }
    this.pending.clear()
  }

  /** Ask the agent to stop the turn in progress. */
  cancel(): void {
    this.cancelled = true
    for (const controller of this.permissionWaits) controller.abort()
    if (this.sessionId && !this.closed) this.turn.send(JSON.stringify({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: this.sessionId } }))
    this.lateOver?.()
  }

  /** Only hosts whose running-prompt semantics are qualified enable this. */
  async steer(prompt: string): Promise<void> {
    if (!this.turn.steering || !this.takingCorrections || this.closed || this.cancelled) throw new Error('This agent is not accepting input. Your draft is kept.')
    if (this.turn.copilot) return this.steerCopilot(prompt)
    if (this.turn.authentication === 'grok') return this.steerGrok(prompt)
    const work = (async () => {
      const result = await this.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: prompt }] })
      if (result.stopReason && result.stopReason !== 'end_turn') throw new Error(`The agent did not accept the update (${result.stopReason}).`)
      this.steeredOutcome = result
      this.addUsage(result.usage)
      this.turn.onEvent({ kind: 'sent', text: prompt })
    })()
    this.steeringWork.push(work)
    return work
  }

  /**
   * Copilot takes a correction with a method of its own; a second prompt would
   * cancel the first. It reads it when its current step or sentence is done,
   * and only then has it reached the reply.
   */
  private steerCopilot(text: string): Promise<void> {
    const refused = () => new Error('This agent is not accepting input. Your draft is kept.')
    if (this.idle) return Promise.reject(refused())
    return new Promise((resolve, reject) => {
      const correction = { text, accepted: false, read: resolve, failed: reject }
      this.unread.push(correction)
      this.request('_session/steering', { sessionId: this.sessionId, prompt: [{ type: 'text', text }], _meta: { steering: { idleBehavior: 'promptRequired' } } })
        .then(result => { if (result.outcome !== 'injected') throw refused(); correction.accepted = true })
        .catch(error => { this.unread = this.unread.filter(item => item !== correction); reject(error) })
    })
  }

  /**
   * Grok takes a correction with a method of its own and reads it between
   * steps. One that comes too late for that runs as a turn after the reply,
   * which `lateTurns` waits for.
   */
  private steerGrok(text: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const correction = { id: randomUUID(), text, accepted: false, read: resolve, failed: reject }
      this.unread.push(correction)
      this.corrected = true
      this.checkLate()
      this.request('_x.ai/interject', { sessionId: this.sessionId, text, interjectionId: correction.id })
        .then(answer => {
          if ((answer.result ?? answer).status !== 'queued') throw new Error('This agent is not accepting input. Your draft is kept.')
          correction.accepted = true
        })
        .catch(error => { this.unread = this.unread.filter(item => item !== correction); reject(error) })
        .finally(() => this.checkLate())
    })
  }

  /** After a corrected reply, until Grok has run every correction the reply did not. */
  private async lateTurns(): Promise<void> {
    await new Promise<void>(resolve => { this.lateOver = resolve; this.checkLate() })
    clearTimeout(this.lateTimer)
    this.lateOver = undefined
  }

  private checkLate(): void {
    clearTimeout(this.lateTimer)
    if (!this.lateOver) return
    if (this.closed || this.cancelled) { this.lateOver(); return }
    // Grok reports the end of a turn it has begun.
    if (this.lateTurn) return
    this.lateTimer = setTimeout(this.lateOver, this.correctionOpen || this.unread.length ? IDLE_LIMIT : LATE_GRACE)
  }

  private readCorrections(corrections: AcpClient['unread']): void {
    if (!corrections.length) return
    this.unread = this.unread.filter(item => !corrections.includes(item))
    // What it was saying came before it read this.
    this.flushStream()
    for (const { text, read } of corrections) { this.turn.onEvent({ kind: 'sent', text }); read() }
  }

  /** The prompt is over: what the agent took in was part of it, and nothing else will be. */
  private endCorrections(completed: boolean): void {
    if (completed) this.readCorrections(this.unread.filter(item => item.accepted))
    for (const { failed } of this.unread.splice(0)) failed(new Error('The agent stopped before it read this message. Your draft is kept.'))
  }

  /** Another turn in the session this process has open. A prompt still held open by background work gives way to it. */
  next(turn: AcpTurn): Promise<AcpOutcome> {
    const prior = this.turn
    this.turn = turn; this.cancelled = false; this.prompting = false; this.usage = undefined
    clearTimeout(this.quietTimer); this.unprompted?.(); this.lateOver?.()
    return this.current = (async () => {
      turn.onSession(this.sessionId)
      await this.configure(this.configuration, prior)
      return this.prompt(turn.prompt, true, turn.attachments ?? [], turn.command)
    })()
  }

  /** Follow the turn the agent has begun by itself, to the end of its prompt or until it falls silent. */
  listen(turn: AcpTurn): Promise<AcpOutcome> {
    this.turn = turn; this.cancelled = false
    turn.onSession(this.sessionId)
    if (this.prompting && this.current) {
      if (this.takingCorrections) turn.onSteering?.(true)
      this.settle()
      return this.current
    }
    return this.current = new Promise(resolve => {
      this.unprompted = () => { this.unprompted = undefined; clearTimeout(this.quietTimer); this.flush(); resolve({ stopReason: 'end_turn', resumed: true }) }
      this.settle()
    })
  }

  get busy(): boolean { return this.prompting || !!this.unprompted }

  async stopTask(id: string): Promise<void> {
    if (this.subagents.has(id)) await this.request(`${this.extension}subagent/cancel`, { subagentId: id })
    else await this.request(`${this.extension}task/kill`, { sessionId: this.sessionId, taskId: id, source: 'client' })
  }

  taskOutput(id: string): string | undefined { return this.tools.get(this.turn.tasks?.get(id)?.step ?? id)?.output }

  /** The reply is over: whatever is still under way goes on in the background. */
  async checkTasks(): Promise<void> {
    for (const [id, tool] of this.tools) if (tool.status === 'in_progress') this.background(id)
    this.subagentTasks()
  }

  /** A command or subagent still going after the agent went on talking. */
  private background(id: string): void {
    const kind = this.toolKinds.get(id)
    if (kind !== 'execute' && kind !== 'other') return
    // Grok names its own tasks, and can stop each.
    if (this.turn.authentication === 'grok') return
    const label = this.tools.get(id)?.text ?? ''
    this.turn.tasks?.start({ id, kind: kind === 'execute' ? 'command' : 'other', title: label.replace(/^Run · /, ''), stop: 'session', step: id })
  }

  private subagentTasks(): void {
    for (const [id, title] of this.subagents) this.turn.tasks?.start({ id, kind: 'agent', title, stop: 'task' })
  }

  /** Waits for a turn with nothing in front of it to fall silent. */
  private settle(): void {
    clearTimeout(this.quietTimer)
    const tasks = this.turn.tasks
    if (!tasks || this.closed) return
    if (this.reportsIdle) {
      if (!this.idle) return
      const running = tasks.running().length > 0
      if (this.unprompted) this.quietTimer = setTimeout(() => this.unprompted?.(), IDLE_GRACE)
      else if (this.prompting) this.quietTimer = setTimeout(() => { if (running) this.turn.onQuiet?.(); else this.answered?.({ stopReason: 'end_turn' }) }, running ? IDLE_GRACE : IDLE_LIMIT)
      return
    }
    if ([...this.tools].some(([id, tool]) => ['pending', 'in_progress'].includes(tool.status ?? '') && tasks.get(id)?.state !== 'running')) return
    if (this.unprompted) this.quietTimer = setTimeout(() => this.unprompted?.(), QUIET * 2)
    else if (this.prompting && this.stream?.kind === 'text' && tasks.running().length) this.quietTimer = setTimeout(() => this.turn.onQuiet?.(), QUIET)
  }

  /** Grok's own notifications about work it runs beside the conversation. */
  private grokUpdate(update: any): void {
    const tasks = this.turn.tasks
    if (!tasks || !update) return
    const title = (task: any) => task.description || task.display_command || task.command
    switch (update.sessionUpdate) {
      case 'background_tasks': {
        const listed = (Array.isArray(update.tasks) ? update.tasks : []).filter((task: any) => typeof task?.task_id === 'string')
        for (const task of listed) {
          if (task.status === 'running') tasks.start({ id: task.task_id, kind: 'command', title: title(task), stop: 'task', ...(Date.parse(task.started_at) ? { startedAt: Date.parse(task.started_at) } : {}) })
          else tasks.end(task.task_id, endedState(task.status, !!task.exit_code))
        }
        if (!update.truncated) tasks.only(new Set([...listed.map((task: any) => task.task_id), ...this.subagents.keys()]))
        break
      }
      case 'task_backgrounded': tasks.start({ id: update.task_id, kind: 'command', title: update.monitor_description || update.command, stop: 'task', step: update.tool_call_id }); break
      case 'task_completed': {
        const done = update.task_snapshot ?? {}
        tasks.end(done.task_id, done.explicitly_killed ? 'stopped' : endedState('', !!done.exit_code || !!done.signal))
        break
      }
      case 'subagent_spawned': this.subagents.set(update.subagent_id, String(update.description || update.subagent_type || 'Subagent')); break
      case 'subagent_progress': if (typeof update.message === 'string') tasks.detail(update.subagent_id, update.message); break
      case 'subagent_finished': this.subagents.delete(update.subagent_id); tasks.end(update.subagent_id, endedState(update.status)); break
      case 'interjection': {
        const named = this.unread.filter(item => item.id === update.interjectionId)
        this.correctionOpen = true
        this.readCorrections(named.length ? named : this.unread.slice(0, 1))
        this.checkLate()
        break
      }
      case 'changed':
        this.lateTurn = !!update.runningPromptId && update.runningPromptId !== this.promptId
        this.checkLate()
        break
      case 'turn_completed':
        this.correctionOpen = false; this.lateTurn = false
        this.checkLate()
        this.unprompted?.()
    }
  }

  /** Copilot's own events about the conversation and the work beside it. */
  private copilotEvent(params: any): void {
    const { type, agentId, data = {} } = params ?? {}
    const tasks = this.turn.tasks
    this.reportsIdle = true
    switch (type) {
      case 'assistant.turn_start': {
        if (!agentId) { this.idle = false; break }
        // Asked again, a subagent is not announced again.
        const asked = this.copilotAsked.get(agentId)
        if (!asked || this.copilotAgents.has(agentId)) break
        this.copilotAgents.set(agentId, asked)
        tasks?.start({ id: asked.step, kind: 'agent', title: asked.title, stop: 'session', step: asked.step })
        break
      }
      case 'assistant.idle': if (!agentId) this.idle = true; break
      case 'session.idle': this.endCopilotWork(); break
      case 'user.message': {
        if (agentId || !this.unread.length || !['steering', 'queued'].includes(data.delivery)) break
        // It can read several at once.
        const named = this.unread.filter(item => String(data.content ?? '').includes(item.text))
        this.readCorrections(named.length ? named : this.unread.slice(0, 1))
        break
      }
      case 'subagent.started':
        if (agentId && typeof data.toolCallId === 'string') {
          const agent = { step: data.toolCallId, title: String(data.agentDescription || data.agentDisplayName || data.agentName || 'Subagent') }
          this.copilotAgents.set(agentId, agent); this.copilotAsked.set(agentId, agent)
        }
        break
      case 'subagent.completed': case 'subagent.failed':
        this.endAgent(agentId, type === 'subagent.failed' ? 'failed' : 'completed')
        break
      case 'system.notification':
        if (data.kind?.type === 'shell_completed') this.endShell(agentId, data.kind.shellId, endedState('', !!data.kind.exitCode))
        else if (/^agent_(idle|completed)$/.test(data.kind?.type)) this.endAgent(data.kind.agentId, endedState(data.kind.status))
    }
    this.settle()
  }

  private endAgent(agentId: string, state: ReturnType<typeof endedState>): void {
    const agent = this.copilotAgents.get(agentId)
    if (!agent) return
    this.copilotAgents.delete(agentId)
    this.turn.tasks?.end(agent.step, state)
  }

  private endShell(agentId: unknown, shellId: unknown, state: ReturnType<typeof endedState>): void {
    const shell = `${agentId ?? ''}:${shellId}`
    const step = this.copilotShells.get(shell)
    if (!step) return
    this.copilotShells.delete(shell)
    this.turn.tasks?.end(step, state)
  }

  /** Copilot answers a prompt only once nothing it started is running. */
  private endCopilotWork(): void {
    for (const step of [...this.copilotShells.values(), ...[...this.copilotAgents.values()].map(agent => agent.step)]) this.turn.tasks?.end(step)
    this.copilotShells.clear(); this.copilotAgents.clear()
  }

  /**
   * A Copilot step that ended with its work still going, or that ended work an
   * earlier one left. The step itself reads "completed" either way.
   */
  private copilotStep(update: any, agentId: string | undefined): void {
    const id = update.toolCallId
    if (update.status !== 'completed') return
    for (const agent of this.copilotAgents.values()) if (agent.step === id) this.turn.tasks?.start({ id, kind: 'agent', title: agent.title, stop: 'session', step: id })
    const shellId = update.rawOutput?.structuredContent?.shellId
    if (shellId === undefined) return
    const said = String(update.rawOutput.content ?? '')
    const exit = (Array.isArray(update.rawOutput.contents) ? update.rawOutput.contents : []).find((item: any) => item?.type === 'shell_exit')
    if (!this.copilotCommands.has(id)) {
      if (exit) this.endShell(agentId, shellId, endedState('', !!exit.exitCode))
      else if (/ stopped>/.test(said)) this.endShell(agentId, shellId, 'stopped')
    // A detached command outlives Copilot itself, and holds nothing open.
    } else if (!exit && /background|still running/i.test(said) && !/detached/i.test(said)) {
      this.copilotShells.set(`${agentId ?? ''}:${shellId}`, id)
      this.turn.tasks?.start({ id, kind: 'command', title: (this.tools.get(id)?.text ?? '').replace(/^Run · /, ''), stop: 'session', step: id })
    }
  }

  /** Steps subagents still have open, which belong to the reply they began in. */
  openAgentSteps(): string[] {
    return [...this.agentSteps].filter(id => ['pending', 'in_progress'].includes(this.tools.get(id)?.status ?? ''))
  }

  /** One line of the agent's output. */
  receive(line: string): void {
    if (!line.startsWith('{')) return
    let message: any
    try { message = JSON.parse(line) } catch { return }
    if (!message || typeof message !== 'object') return
    if (message.method === undefined && message.id !== undefined) {
      const waiting = this.pending.get(message.id)
      if (!waiting) return
      this.pending.delete(message.id)
      clearTimeout(waiting.timer)
      if (message.error) waiting.reject(Object.assign(new Error(String(message.error.message ?? 'The agent refused the request.')), { code: message.error.code }))
      else waiting.resolve(message.result ?? {})
      return
    }
    if (message.method === 'session/update') {
      // An agent sends its commands in the same breath as the session it opened,
      // before this client has recorded that session's ID; it has only one.
      const params = message.params
      if (!this.sessionId && params?.update?.sessionUpdate === 'available_commands_update') {
        this.earlyCommands = { sessionId: params.sessionId, update: params.update }
      } else if (params?.sessionId === this.sessionId) this.update(params.update)
      return
    }
    if (message.method === `${COPILOT}/sessionEvent` && message.id === undefined) {
      if (this.turn.copilot && !this.replaying && message.params?.sessionId === this.sessionId) this.copilotEvent(message.params)
      return
    }
    const own = /^(_?x\.ai\/)(?:session_notification|session\/update|session\/interjection|queue\/changed|task_backgrounded|task_completed)$/.exec(message.method)
    if (own && message.id === undefined) {
      this.extension = own[1]
      // Some versions put the whole notification inside another.
      const params = message.params?.params ?? message.params
      const update = params?.update ?? params
      // What a loaded session replays has happened already.
      if (this.replaying || params?._meta?.isReplay) return
      if (!params?.sessionId || params.sessionId === this.sessionId) this.grokUpdate(update?.sessionUpdate ? update : { ...update, sessionUpdate: message.method.split('/').pop() })
      return
    }
    if (message.id === undefined) return
    if (message.method === 'session/request_permission') {
      const params = message.params ?? {}
      const kind = params.toolCall?.kind ?? this.toolKinds.get(params.toolCall?.toolCallId)
      const options: Array<{ optionId: string; kind?: string }> = Array.isArray(params.options) ? params.options : []
      const title = clip(String(params.toolCall?.title ?? (this.toolTitles.get(params.toolCall?.toolCallId) || kind)), 1000)
      const answer = (optionId: string | undefined) => {
        if (!this.closed) this.turn.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { outcome: optionId && !this.cancelled ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } }))
      }
      if (params.sessionId !== this.sessionId || this.cancelled) { answer(undefined); return }
      if (this.turn.readOnly && CHANGES_THE_PROJECT.has(kind ?? 'other')) {
        this.turn.onEvent({ kind: 'tool', text: `Refused · ${title} (this turn does not change the project)`,
          ...(this.turn.mapping ? { status: 'declined', output: 'Mapping reads project files. Continue with read-only inspection and save the draft through Ambio’s edit_systems tool.' } : {}) })
      }
      const refused = this.turn.readOnly && CHANGES_THE_PROJECT.has(kind ?? 'other')
      if (this.turn.access && !refused && !ambioToolCall(params.toolCall) && !this.allowedEdit(kind, params.toolCall)) {
        let detail = ''
        try { detail = JSON.stringify(params.toolCall?.rawInput ?? params.toolCall?.content ?? '') } catch { /* title remains available */ }
        this.askPerson({ title: fit(title, 400), detail: fit(detail, 8000), kind: fit(kind ?? 'other', 64) }, allowed =>
          answer(allowed === undefined ? undefined : options.find(option => option.kind === (allowed ? 'allow_once' : 'reject_once'))?.optionId))
      } else answer(acpPermission(this.turn.readOnly, kind, options))
      return
    }
    const grokQuestion = /^_?x\.ai\/ask_user_question$/.test(message.method)
    if (message.method === 'elicitation/create' || grokQuestion) {
      const form = grokQuestion ? grokForm(message.params) : elicitationForm(message.params)
      const reply = (result: unknown) => { if (!this.closed) this.turn.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })) }
      const declined: AgentForm['declined'] = form?.declined ?? (grokQuestion ? { outcome: 'cancelled' } : { action: 'decline' })
      if (!form || this.cancelled || message.params?.sessionId && message.params.sessionId !== this.sessionId) { reply(declined); return }
      const first = form.questions[0]
      this.askPerson({ title: fit(first.header || first.question, 400), detail: '', kind: 'question', questions: form.questions },
        answer => reply(typeof answer === 'object' ? form.reply(answer.answers) : declined))
      return
    }
    // Ambio offers the agent no file system or terminal of its own; the agent
    // uses its own tools, which are the ones its permissions govern.
    this.turn.send(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: `Ambio does not provide ${message.method}` } }))
  }

  /** Puts one request to the person; nothing is said when the turn was stopped first or there is nobody to ask. */
  private askPerson(question: Parameters<AskPermission>[0], answered: (answer: Awaited<ReturnType<AskPermission>> | undefined) => void): void {
    if (!this.turn.ask) { answered(undefined); return }
    const controller = new AbortController()
    this.permissionWaits.add(controller)
    void this.turn.ask(question, controller.signal).then(answered, () => answered(undefined)).finally(() => this.permissionWaits.delete(controller))
  }

  /** An edit the level allows: every file it names is in the project, and none is Git's own. */
  private allowedEdit(kind: string | undefined, call: any): boolean {
    if (!this.turn.access?.allowsEdits || kind !== 'edit') return false
    const named = fileTargets('edit', Array.isArray(call?.locations) ? call.locations.map((entry: any) => entry?.path) : [])
    const files = named.length ? named : nativeFileTargets('edit', call?.rawInput)
    const inside = scopedFileTargets(this.turn.cwd, files)
    return files.length > 0 && inside.length === files.length && !inside.some(file => /[\\/]\.git([\\/]|$)/i.test(file.path))
  }

  /** What the agent was still writing, written down. */
  flush(): void { this.flushStream() }

  private flushStream(): void {
    clearTimeout(this.streamTimer); this.streamTimer = undefined
    this.writeStream(false)
    this.stream = undefined
  }

  private writeStream(live: boolean): void {
    const stream = this.stream
    if (!stream || !stream.text.trim() || live && this.closed) return
    const text = stream.kind === 'thinking' ? thoughts(stream.text).join('\n\n') : prose(stream.text)
    if (text) this.turn.onEvent({ id: stream.id, kind: stream.kind, text, ...(live ? { live: true } : {}) })
  }

  private appendStream(kind: 'thinking' | 'text', chunk: string): void {
    if (this.stream?.kind !== kind) this.flushStream()
    const first = !this.stream?.text.trim()
    this.stream ??= { id: `live:${++this.streams}`, kind, text: '' }
    this.stream.text = (this.stream.text + chunk).slice(0, PROSE_MAX)
    // A reasoning chunk is evidence of work even when the next chunk takes minutes.
    if (first && kind === 'thinking') this.writeStream(true)
    else this.streamTimer ??= setTimeout(() => { this.streamTimer = undefined; this.writeStream(true) }, 250)
  }

  private addUsage(reported: unknown): void {
    const usage = acpUsage(reported)
    if (!usage || !this.turn.onUsage) return
    const prior = this.usage
    this.usage = prior ? {
      inputTokens: prior.inputTokens + usage.inputTokens, cachedInputTokens: prior.cachedInputTokens + usage.cachedInputTokens,
      outputTokens: prior.outputTokens + usage.outputTokens, reasoningOutputTokens: prior.reasoningOutputTokens + usage.reasoningOutputTokens,
      totalTokens: prior.totalTokens + usage.totalTokens,
    } : usage
    this.turn.onUsage(this.usage)
  }

  /** A tool call or its update, as the one activity item for that call. */
  private reportTool(update: any): void {
    const id = typeof update.toolCallId === 'string' && update.toolCallId ? update.toolCallId : undefined
    const prior = id ? this.tools.get(id) : undefined
    const location = Array.isArray(update.locations) && update.locations[0]?.path ? clip(String(update.locations[0].path), 1000) : undefined
    const kind = typeof update.kind === 'string' ? update.kind : this.toolKinds.get(id ?? '')
    // The label the call started with stays; agy's updates retitle it with a full path.
    const label = prior?.text ?? acpToolLabel(clip(String(update.title ?? this.toolTitles.get(id ?? '') ?? update.name ?? update.kind ?? 'tool'), 1000), kind, location, os.homedir(), this.turn.cwd)
    const input = prior?.input ?? toolInput(update.rawInput)
    const detail = acpToolDetail(update.content, update.rawOutput)
    const status = this.turn.mapping && kind === 'execute' && update.status === 'completed' && /^Command failed to run:/m.test(detail.output ?? '')
      ? 'failed' : update.status ?? prior?.status ?? (update.sessionUpdate === 'tool_call' && id ? 'pending' : undefined)
    const operation = kind === 'read' ? 'read' : kind === 'edit' ? 'write' : kind === 'delete' ? 'delete' : undefined
    const paths = [
      ...(Array.isArray(update.locations) ? update.locations.map((entry: any) => entry?.path) : []),
      ...(Array.isArray(update.content) ? update.content.filter((entry: any) => entry?.type === 'diff').map((entry: any) => entry.path) : []),
    ]
    const locations = fileTargets(operation, paths)
    const files = locations.length ? locations : nativeFileTargets(kind ?? '', update.rawInput)
    // A failed call stays a step, marked failed, beside the calls around it.
    const event: Omit<DeliveryEvent, 'at'> = {
      ...prior, ...(id ? { id } : {}), kind: 'tool', text: label, ...(input ? { input } : {}), ...shellCommand(update.rawInput),
      ...(typeof status === 'string' ? { status } : {}), ...detail,
      ...(files.length ? { fileTargets: [...new Map([...(prior?.fileTargets ?? []), ...files].map(file => [file.path, file])).values()] } : {}),
    }
    if (id) this.tools.set(id, event)
    this.turn.onEvent(event)
    if (id && typeof status === 'string' && !['pending', 'in_progress'].includes(status)) this.turn.tasks?.end(id, endedState(status))
  }

  private update(update: any): void {
    // The agent's commands come right after a session opens, replayed or not.
    if (update?.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) {
      const commands: AgentCommand[] = update.availableCommands.flatMap((command: any) => typeof command?.name === 'string' && /^[\w:.-]{1,120}$/.test(command.name)
        ? [{ name: command.name, description: typeof command.description === 'string' ? command.description : '',
          ...(typeof command.input?.hint === 'string' ? { inputHint: command.input.hint } : {}) }] : [])
      this.commandInventory = commands
      this.turn.onCommands?.(commands)
      this.commandsReceived?.()
      return
    }
    if (update?.sessionUpdate === 'usage_update') {
      // A subagent fills its own window, not this conversation's.
      if (this.turn.copilot && update._meta?.[COPILOT]?.agentId) return
      const context = contextReading(update.used, update.size)
      if (context) this.turn.onContext?.(context)
      return
    }
    if (!update || this.replaying) return
    // What a subagent says goes to the agent that asked it, not into the reply.
    const agentId: string | undefined = this.turn.copilot ? update._meta?.[COPILOT]?.agentId : undefined
    if (agentId && !['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) return
    if (!agentId && ['tool_call', 'agent_message_chunk', 'agent_thought_chunk'].includes(update.sessionUpdate)) {
      this.idle = false
      if (this.lateOver) { this.lateTurn = true; this.checkLate() }
    }
    // The agent's to-do list, whole each time. ACP calls it a plan.
    if (update.sessionUpdate === 'plan') { this.turn.todos?.replace(update.entries); return }
    if (update.sessionUpdate === 'agent_thought_chunk' || update.sessionUpdate === 'agent_message_chunk') {
      if (update.content?.type === 'text' && typeof update.content.text === 'string') {
        const kind = update.sessionUpdate === 'agent_thought_chunk' ? 'thinking' : 'text'
        if (kind === 'text') this.heard += update.content.text
        this.appendStream(kind, update.content.text)
        // Speaking again after starting something, the agent is not waiting for it.
        if (kind === 'text') {
          for (const [id, tool] of this.tools) if (tool.status === 'in_progress') this.background(id)
          this.subagentTasks()
        }
        this.settle()
      }
      return
    }
    if (update.sessionUpdate === 'tool_call') {
      // What it said before reaching for a tool is one thing it said.
      if (!agentId) this.flushStream()
      // Antigravity keeps its list with a tool of its own, not a plan update.
      if (update.name === 'update_steps' && typeof update.toolCallId === 'string') {
        this.todoCalls.add(update.toolCallId)
        const steps = (update.rawInput ?? update.args)?.steps
        if (Array.isArray(steps)) this.turn.todos?.replace(steps)
        this.settle()
        return
      }
      if (typeof update.toolCallId === 'string') {
        this.toolKinds.set(update.toolCallId, String(update.kind ?? 'other'))
        this.toolTitles.set(update.toolCallId, String(update.title ?? update.name ?? ''))
        if (this.turn.copilot && update.rawInput?.command !== undefined) this.copilotCommands.add(update.toolCallId)
        const wroteTo = this.turn.copilot && update.rawInput?.message !== undefined ? this.copilotAsked.get(update.rawInput.agent_id) : undefined
        if (wroteTo) this.copilotAsked.set(update.rawInput.agent_id, { ...wroteTo, step: update.toolCallId })
        if (agentId) {
          this.agentSteps.add(update.toolCallId)
          // After the reply, a subagent's steps are its task's progress and not the agent speaking.
          if (this.idle) { this.turn.tasks?.detail(this.copilotAgents.get(agentId)?.step ?? '', update.title); return }
        }
      }
      this.reportTool(update)
      this.settle()
      return
    }
    if (update.sessionUpdate === 'tool_call_update') {
      if (this.todoCalls.has(update.toolCallId)) { this.settle(); return }
      if (this.agentSteps.has(update.toolCallId) && !this.tools.has(update.toolCallId)) return
      const task = this.turn.tasks?.get(update.toolCallId)
      this.reportTool(update)
      if (this.turn.copilot) this.copilotStep(update, agentId)
      // Output from something in the background is not the agent at work.
      if (!task) this.settle()
    }
  }

  /** Run the turn to its end. Rejects when the agent cannot start or run it. */
  async open(): Promise<any> {
    const turn = this.turn
    const initialized = await this.request('initialize', {
      protocolVersion: 1,
      // Its questions come as forms, for a turn with someone there to answer them.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...(turn.ask && !turn.mapping ? { elicitation: { form: {} } } : {}),
        ...(turn.copilot ? { _meta: { [COPILOT]: { events: COPILOT_EVENTS } } } : {}) },
      clientInfo: { name: 'ambio', title: 'Ambio', version: '1' },
    })
    this.grokModels = grokModelState(initialized)
    this.steersCopilot = initialized._meta?.steering?.supported === true
    const capabilities = initialized.agentCapabilities ?? {}
    this.promptCapabilities = capabilities.promptCapabilities ?? {}
    let resumed = false
    let session: any
    // Grok signs itself in from what it has saved. Asked to authenticate, it can
    // open a sign-in page nobody asked for, so only an API key is ever named.
    const open = async (method: string, params: object): Promise<any> => {
      try { return await this.request(method, params) } catch (error) {
        const key = turn.authentication === 'grok' && !!process.env.XAI_API_KEY && initialized.authMethods?.some((item: any) => item?.id === 'xai.api_key')
        if (!key || !grokSignInRequired(error)) throw error
        try { await this.request('authenticate', { methodId: 'xai.api_key', _meta: { headless: true } }) } catch { throw error }
        return this.request(method, params)
      }
    }
    const setup = { cwd: turn.cwd, mcpServers: turn.mcpServers, ...(turn.access?.meta ? { _meta: turn.access.meta } : {}) }
    // A command acts on the conversation the agent has; a new session has none.
    const retainSession = !!turn.command
    if (turn.resume && retainSession && !(capabilities.sessionCapabilities?.resume || capabilities.loadSession)) throw new Error('This agent cannot reopen the retained conversation. Start a new conversation to continue.')
    if (turn.resume && (capabilities.sessionCapabilities?.resume || capabilities.loadSession)) {
      try {
        if (capabilities.sessionCapabilities?.resume) session = await open('session/resume', { sessionId: turn.resume, ...setup })
        else {
          this.replaying = true
          session = await open('session/load', { sessionId: turn.resume, ...setup })
        }
        this.sessionId = turn.resume
        resumed = true
      } catch (error) {
        // A timeout does not establish that a retained session is gone, and a
        // second session would start all the same slow MCP servers again.
        if (error instanceof GrokRequestTimeout || retainSession) throw error
      }
      finally { this.replaying = false }
    }
    if (!resumed) {
      try { session = await open('session/new', setup) } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(turn.authentication !== 'grok' && /auth/i.test(message) ? `${message}. Sign in to this agent in its own terminal, then send again.` : message, { cause: error })
      }
      this.sessionId = String(session.sessionId ?? '')
      if (!this.sessionId) throw new Error('The agent did not start a session.')
    }
    turn.onSession(this.sessionId)
    if (this.earlyCommands?.sessionId === this.sessionId) this.update(this.earlyCommands.update)
    this.earlyCommands = undefined
    this.configuration = session
    return session
  }

  /**
   * Each model's own options, read by switching the empty session to it: an
   * agent reports options such as the thinking level for its current model
   * only (agy 1.5.5 offers one for Gemini Flash and none for its Claude or
   * GPT-OSS models). Sends no prompt.
   */
  async optionsByModel(): Promise<Record<string, any[]>> {
    const options: any[] = this.configuration?.configOptions ?? []
    const model = options.find(option => option.category === 'model' || option.id === 'model')
    if (!model || !this.sessionId) return {}
    const values = (model.options ?? []).flatMap((item: any) => Array.isArray(item.options) ? item.options : [item]).map((item: any) => item.value)
    const byModel: Record<string, any[]> = {}
    for (const value of values) {
      const result = await this.request('session/set_config_option', { sessionId: this.sessionId, configId: model.id, value })
      if (Array.isArray(result?.configOptions)) byModel[value] = result.configOptions
    }
    return byModel
  }

  /** All the agent has written, for commandText. */
  private heard = ''

  /**
   * Runs one of the agent's informational commands ("/usage") in the open
   * session and returns what it wrote. Only for a command the agent lists
   * itself; anything else would be sent to its model as a prompt.
   */
  async commandText(name: string): Promise<string> {
    this.heard = ''
    await this.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: `/${name}` }] })
    return this.heard.trim()
  }

  /** A catalog probe creates no turn and explicitly closes its empty session. */
  async disposeSession(): Promise<void> {
    if (this.sessionId && !this.closed) await this.request('session/close', { sessionId: this.sessionId })
  }

  /** Run the turn to its end. Configuration errors never send a prompt. */
  run(): Promise<AcpOutcome> {
    return this.current = (async () => {
      const turn = this.turn
      await this.configure(await this.open())
      // What the person attached, and the command they called, go with the opening prompt only.
      // An agent that could not continue its session is given the conversation instead.
      const resumed = !!turn.resume && this.sessionId === turn.resume
      return this.prompt(resumed ? turn.prompt : turn.freshPrompt ?? turn.prompt, resumed, turn.attachments ?? [], turn.command)
    })()
  }

  /** The model, thinking level and mode this turn asks for. After the first turn, only what changed is sent. */
  private async configure(session: any, prior?: AcpTurn): Promise<void> {
    const turn = this.turn
    const options: any[] = Array.isArray(session?.configOptions) ? session.configOptions : []
    const values = (option: any): any[] => (option.options ?? []).flatMap((item: any) => Array.isArray(item.options) ? item.options : [item])
    if (turn.authentication === 'grok') await this.configureGrok(session, prior)
    else if (turn.model && turn.model !== prior?.model) {
      const option = options.find(option => option.category === 'model' || option.id === 'model')
      if (option && values(option).some(item => item.value === turn.model)) {
        const result = await this.request('session/set_config_option', { sessionId: this.sessionId, configId: option.id, value: turn.model })
        if (Array.isArray(result.configOptions)) this.configuration.configOptions = result.configOptions
      } else if (session?.models?.availableModels?.some((model: any) => model.modelId === turn.model)) {
        await this.request('session/set_model', { sessionId: this.sessionId, modelId: turn.model })
      } else throw new Error('The selected model is not available in this ACP session. Choose an available model or start a new conversation with another model.')
    }
    if (turn.authentication !== 'grok' && turn.thinking && (turn.thinking !== prior?.thinking || turn.model !== prior?.model)) {
      const option = (this.configuration.configOptions ?? []).find((option: any) => option.category === 'thought_level' || option.id === 'thought_level')
      if (!option || !values(option).some(item => item.value === turn.thinking)) throw new Error('The selected thinking level is not available for this model.')
      await this.request('session/set_config_option', { sessionId: this.sessionId, configId: option.id, value: turn.thinking })
    }
    // The access level and mode are set on every turn: a continued session keeps the last ones.
    const { access } = turn
    const unavailable = () => new Error('This access level is not available in this version of the agent. Choose another level, then send again.')
    if (access?.option) {
      const { id, value } = access.option
      const option = (this.configuration.configOptions ?? []).find((option: any) => option.id === id)
      if (option && !values(option).some(item => item.value === value)) throw unavailable()
      // An agent too old for the option asks about everything, which only the asking levels may rely on.
      if (!option && value !== 'off') throw unavailable()
      if (option && option.currentValue !== value) {
        const result = await this.request('session/set_config_option', { sessionId: this.sessionId, configId: id, value })
        if (Array.isArray(result.configOptions)) this.configuration.configOptions = result.configOptions
        else option.currentValue = value
      }
    }
    const modes = session?.modes
    const available: Array<{ id: string; name?: string }> = Array.isArray(modes?.availableModes) ? modes.availableModes : []
    const levelMode = turn.readOnly ? undefined : access?.mode
    if (levelMode && !available.some(mode => mode.id === levelMode)) throw unavailable()
    const modeId = levelMode ?? acpModeFor(turn.readOnly, available)
    const required = !!access || turn.readOnly && !!turn.planModeRequired
    if (!modeId && turn.readOnly && turn.planModeRequired) throw new Error('This version of the agent offers no plan mode. Update it, then send again.')
    if (modeId && modeId !== modes.currentModeId) {
      // A level that was not set would leave the agent at the last one, which can be wider.
      try { await this.request('session/set_mode', { sessionId: this.sessionId, modeId }); modes.currentModeId = modeId } catch (error) { if (required) throw error }
    }
  }

  /** Grok takes the model and thinking level together, and keeps the level of its last turn unless told another. */
  private async configureGrok(session: any, prior?: AcpTurn): Promise<void> {
    const { model, thinking } = this.turn
    if (model === prior?.model && thinking === prior?.thinking) return
    const state = session?.models ?? this.grokModels
    // A reopened conversation has the model and level it was left with, which
    // may not be the ones Grok listed when it connected.
    const reopened = !prior && !!this.turn.resume && this.sessionId === this.turn.resume
    const modelId = model ?? (reopened ? session?.models : state)?.currentModelId
    if (!modelId || !prior && !reopened && !thinking && modelId === state?.currentModelId) return
    const usual = state?.availableModels?.find((item: any) => item?.modelId === modelId)?._meta?.reasoningEffort
    const reasoningEffort = thinking ?? ((prior?.thinking || reopened) && typeof usual === 'string' ? usual : undefined)
    await this.request('session/set_model', { sessionId: this.sessionId, modelId, ...(reasoningEffort ? { _meta: { reasoningEffort } } : {}) })
    if (session?.models) session.models.currentModelId = modelId
  }

  /** Send another turn in the open session after the previous prompt returned. */
  get canFollowUp(): boolean { return this.prompted && !this.prompting && !this.closed && !this.cancelled }

  followUp(prompt: string): Promise<AcpOutcome> {
    return this.prompt(prompt, false)
  }

  private async ensureCommand(name: string) {
    if (!this.commandInventory) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await new Promise<void>(resolve => { this.commandsReceived = resolve; timer = setTimeout(resolve, 3000) })
      } finally { clearTimeout(timer); this.commandsReceived = undefined }
    }
    if (this.cancelled || this.closed) throw new Error('The turn was stopped before its command ran.')
    if (!this.commandInventory?.some(command => command.name === name)) {
      throw new Error(`This session did not offer /${name}. Refresh commands and try again.`)
    }
  }

  private async prompt(prompt: string, resumed: boolean, attachments: readonly Attachment[] = [], command?: CommandCall): Promise<AcpOutcome> {
    if (!this.sessionId || this.cancelled || this.closed || this.prompting) throw new Error('The agent session is not ready for another prompt.')
    // A later prompt can take over from this one (next): then it ends quietly.
    const current = ++this.prompts
    const steering: Array<Promise<void>> = this.steeringWork = []
    this.steeredOutcome = undefined
    this.prompting = true
    this.prompted = true
    this.idle = false
    this.corrected = this.correctionOpen = this.lateTurn = false
    const grok = this.turn.authentication === 'grok'
    if (grok) this.promptId = randomUUID()
    let result: any
    try {
      // Only an explicit follow-up runs after a successful native command.
      if (command) {
        await this.ensureCommand(command.name)
        const ran = await this.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text: commandLine(command) }] })
        this.addUsage(ran.usage)
        if (command.standalone || (ran.stopReason && ran.stopReason !== 'end_turn')) {
          return { stopReason: String(ran.stopReason ?? 'end_turn'), resumed }
        }
        if (this.cancelled || this.closed) throw new Error('The turn was stopped before it began.')
      }
      const turn = this.request('session/prompt', { sessionId: this.sessionId, prompt: acpPrompt(prompt, attachments, this.promptCapabilities), ...(grok ? { _meta: { promptId: this.promptId } } : {}) })
      this.takingCorrections = !this.turn.copilot || this.steersCopilot
      if (this.takingCorrections) this.turn.onSteering?.(true)
      result = await Promise.race([turn, new Promise<any>(resolve => { this.answered = resolve })])
      if (current !== this.prompts) return { stopReason: String(result.stopReason ?? 'end_turn'), resumed }
      this.addUsage(result.usage)
      if (this.corrected && result.stopReason !== 'cancelled') {
        await this.lateTurns()
        if (current !== this.prompts) return { stopReason: String(result.stopReason ?? 'end_turn'), resumed }
        if (this.cancelled) result = { ...result, stopReason: 'cancelled' }
      }
      if (this.turn.copilot && result.stopReason !== 'cancelled') this.endCopilotWork()
      this.endCorrections(result.stopReason !== 'cancelled')
      // agy resolves the original request before its steered replacement ends.
      // Keep the process alive until every accepted correction has completed.
      for (let i = 0; i < steering.length; i++) await steering[i]
      result = this.steeredOutcome ?? result
    }
    finally {
      if (current === this.prompts) {
        clearTimeout(this.quietTimer)
        this.endCorrections(false)
        this.answered = undefined; this.prompting = false; this.takingCorrections = false; this.turn.onSteering?.(false); this.flushStream()
      }
    }
    return { stopReason: String(result.stopReason ?? 'end_turn'), resumed }
  }
}
