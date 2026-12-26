import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import type { CanUseTool, ModelInfo, Options, SDKControlGetContextUsageResponse, SDKMessage, SDKUserMessage, SpawnOptions } from '@anthropic-ai/claude-agent-sdk'
import type { AgentAccess } from '../src/shared/agentDelivery.ts'
import { contextReading, type ContextReading } from '../src/shared/agentContext.ts'
import { commandLine, type AgentCommand, type CommandCall } from '../src/shared/agentCommands.ts'
import type { Attachment } from '../src/shared/attachments.ts'
import { attachedImagesNote, inlineImage } from './attachments.ts'

// The installed executable is deliberately independent of the SDK package.
// This is the oldest Claude Code version Ambio verifies with its pinned SDK.
export const MINIMUM_CLAUDE_VERSION = '2.1.322'

type ClaudeOptions = Pick<Options, 'sessionId' | 'resume' | 'includePartialMessages' | 'model' | 'effort'
  | 'permissionMode' | 'allowDangerouslySkipPermissions' | 'allowedTools' | 'disallowedTools'
  | 'mcpServers' | 'mcpServersDelivery' | 'strictMcpConfig' | 'systemPrompt' | 'extraArgs'>

export interface ClaudeSdkPlan {
  options: ClaudeOptions
  prompt: string
  command?: CommandCall
  attachments?: Attachment[]
}

export function claudeSdkOptions(
  turn: { resume?: string; readOnly: boolean; access?: AgentAccess; mapping?: unknown; model?: string; effort?: string },
  sessionId: string | undefined,
  mcpServers: Options['mcpServers'],
): ClaudeOptions {
  const permissionMode = turn.mapping ? 'bypassPermissions'
    : turn.access === 'confirm' ? 'default' : turn.access === 'edits' ? 'acceptEdits' : turn.access === 'auto' ? 'auto' : 'bypassPermissions'
  const efforts: NonNullable<Options['effort']>[] = ['low', 'medium', 'high', 'xhigh', 'max']
  return {
    ...(turn.resume ? { resume: turn.resume } : { sessionId }),
    includePartialMessages: true,
    model: turn.model,
    effort: efforts.find(effort => effort === turn.effort),
    permissionMode,
    ...(permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
    ...(turn.mapping ? {} : { allowedTools: ['mcp__ambio'] }),
    ...(!turn.readOnly ? {} : { disallowedTools: [...CHANGES_FILES] }),
    mcpServers,
    mcpServersDelivery: 'argv',
    strictMcpConfig: !!turn.mapping,
    systemPrompt: { type: 'preset', preset: 'claude_code' },
    // The SDK passes through replay messages, but the CLI only sends them
    // when explicitly requested. Their UUIDs acknowledge steering messages.
    // Newer models think without showing it unless asked, and a turn that
    // says nothing for two minutes reads as one that stopped.
    extraArgs: { 'replay-user-messages': null, 'thinking-display': 'summarized' },
  }
}

export async function checkClaudeVersion(
  launcher: { command: string; args: string[] }, cwd: string, env: NodeJS.ProcessEnv,
): Promise<void> {
  const { stdout } = await promisify(execFile)(launcher.command, [...launcher.args, '--version'], {
    cwd, env, windowsHide: true, timeout: 10000,
  })
  const version = /\b(\d+\.\d+\.\d+)\b/.exec(stdout)?.[1]
  const minimum = MINIMUM_CLAUDE_VERSION.split('.').map(Number)
  const difference = version?.split('.').map((part, index) => Number(part) - minimum[index]).find(part => part !== 0)
  if (!version || (difference ?? 0) < 0) throw new Error(`Update Claude Code to version ${MINIMUM_CLAUDE_VERSION} or later.`)
}

export interface PermissionQuestion {
  title: string
  detail: string
  kind: string
  questions?: Array<{
    question: string; header?: string; multiSelect?: boolean
    options?: Array<{ label: string; description?: string }>
  }>
}

export type AskPermission = (question: PermissionQuestion, signal: AbortSignal) => Promise<boolean | { answers: Record<string, string> }>

/** What Claude asks to do, in words: the command or file itself is the detail. */
const TOOL_REQUESTS: Record<string, string> = {
  Bash: 'Run a command', PowerShell: 'Run a command', Edit: 'Edit a file', MultiEdit: 'Edit a file', Write: 'Write a file',
  NotebookEdit: 'Edit a notebook', Read: 'Read a file', WebFetch: 'Open a web page', WebSearch: 'Search the web',
}
export function permissionTitle(name: string): string {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? []
  return TOOL_REQUESTS[name] ?? (tool ? `Use ${tool.replaceAll('_', ' ')} from ${server.replaceAll('_', ' ')}` : `Use ${name}`).slice(0, 120)
}

export function claudeCanUseTool(ask: AskPermission): CanUseTool {
  return async (name, input, { signal }) => {
    if (name === 'AskUserQuestion') {
      const questions = (Array.isArray(input.questions) ? input.questions : []).slice(0, 8).map(item => ({
        question: String(item?.question ?? '').slice(0, 1000),
        ...(item?.header ? { header: String(item.header).slice(0, 120) } : {}),
        options: (Array.isArray(item?.options) ? item.options : []).slice(0, 12).map((option: Record<string, unknown>) => ({
          label: String(option?.label ?? '').slice(0, 200),
          ...(option?.description ? { description: String(option.description).slice(0, 1000) } : {}),
        })),
        multiSelect: !!item?.multiSelect,
      }))
      const first = questions[0]
      if (first && !signal.aborted) {
        const answer = await ask({ title: (first.header || first.question).slice(0, 400), kind: 'question', detail: '', questions }, signal)
        if (!signal.aborted && typeof answer === 'object') return { behavior: 'allow', updatedInput: { ...input, answers: answer.answers } }
      }
      return { behavior: 'deny', message: 'The user did not answer. Continue without it, or ask in your reply.' }
    }
    const target = input.command ?? input.file_path ?? input.path
    const detail = typeof target === 'string' && target ? target : JSON.stringify(input)
    const allowed = !signal.aborted && await ask({ title: permissionTitle(name), kind: 'execute', detail: detail.slice(0, 5000) }, signal)
    return allowed === true && !signal.aborted ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: 'The user did not allow this. Do not retry it; continue without it or say what you could not do.' }
  }
}

type MessageId = ReturnType<typeof randomUUID>

function userMessage(content: SDKUserMessage['message']['content'], uuid: MessageId = randomUUID()): SDKUserMessage {
  return { type: 'user', message: { role: 'user', content }, uuid, session_id: '', parent_tool_use_id: null }
}

export function claudeOpening(text: string, attachments: Attachment[] = []): SDKUserMessage {
  const images = attachments.flatMap(item => {
    const image = item.kind === 'image' && inlineImage(item.path)
    if (!image) return []
    const mime = image.mimeType
    return mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif' || mime === 'image/webp'
      ? [{ type: 'image', source: { type: 'base64', media_type: mime, data: image.data } } as const] : []
  })
  return userMessage(images.length ? [{ type: 'text', text: text + attachedImagesNote(images.length) }, ...images] : text)
}

/** An input stream stays open for corrections until the current turn ends. */
class ClaudeInput {
  private pending: SDKUserMessage[] = []
  private wake?: () => void
  private closed = false

  send(message: SDKUserMessage): void {
    if (this.closed) return
    this.pending.push(message)
    this.wake?.()
  }

  close(): void {
    this.closed = true
    this.pending.length = 0
    this.wake?.()
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      const message = this.pending.shift()
      if (message) yield message
      else {
        await new Promise<void>(resolve => { this.wake = resolve })
        this.wake = undefined
      }
    }
  }
}

let sdk: Promise<typeof import('@anthropic-ai/claude-agent-sdk')> | undefined

/**
 * The models Claude Code offers this account, by asking it: it is started,
 * says what it has, and is closed before any message, so nothing is spent.
 * No settings files are read, so none of the person's hooks or plugins run.
 */
export async function readClaudeModels(launcher: { command: string; args: string[]; bundledNode?: boolean }, cwd: string, timeoutMs = 20_000): Promise<ModelInfo[]> {
  const { query } = await (sdk ??= import('@anthropic-ai/claude-agent-sdk'))
  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), timeoutMs)
  const env: NodeJS.ProcessEnv = { ...process.env }
  if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
  else delete env.ELECTRON_RUN_AS_NODE
  const quiet = (async function* (): AsyncGenerator<SDKUserMessage> {
    await new Promise<void>(resolve => abortController.signal.addEventListener('abort', () => resolve(), { once: true }))
  })()
  try {
    const session = query({ prompt: quiet, options: {
      cwd, env, abortController, settingSources: [], persistSession: false, mcpServers: {}, strictMcpConfig: true,
      pathToClaudeCodeExecutable: launcher.args[0] ?? launcher.command,
      spawnClaudeCodeProcess: options => spawn(launcher.command, launcher.args.length ? [...launcher.args, ...options.args.filter(arg => arg !== launcher.args[0])] : options.args, {
        cwd: options.cwd, env: options.env, signal: options.signal, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      }) as unknown as ChildProcessWithoutNullStreams,
    } })
    return (await session.initializationResult()).models
  } finally { clearTimeout(timer); abortController.abort() }
}

const agentCommands = (list: { name: string; description: string; argumentHint: string }[]): AgentCommand[] =>
  list.map(({ name, description, argumentHint }) => ({ name, description, ...(argumentHint ? { inputHint: argumentHint } : {}) }))

/** Ask the same executable and SDK for its inventory without sending a user message. */
export async function claudeSdkCommands(launcher: { command: string; args: string[] }, cwd: string, env: NodeJS.ProcessEnv): Promise<AgentCommand[]> {
  const { query } = await (sdk ??= import('@anthropic-ai/claude-agent-sdk'))
  const prompt = new ClaudeInput()
  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), 8000)
  const session = query({
    prompt,
    options: {
      ...claudeSdkOptions({ readOnly: true, access: 'confirm' }, undefined, {}),
      cwd, env, abortController, persistSession: false, strictMcpConfig: true, tools: [],
      pathToClaudeCodeExecutable: launcher.command,
      spawnClaudeCodeProcess: ({ args, env }) => spawn(launcher.command, [...launcher.args, ...args], { cwd, env, windowsHide: true, stdio: 'pipe' }),
    },
  })
  try { return agentCommands(await session.supportedCommands()) }
  finally { clearTimeout(timer); prompt.close(); session.close() }
}

const PART_LABELS: Record<string, string> = {
  system_prompt: 'System prompt', system_tools: 'Tools', mcp_tools: 'MCP tools', mcp_instructions: 'MCP instructions',
  custom_agents: 'Agents', memory_files: 'Memory files', skills: 'Skills', messages: 'Messages',
}

/** Claude's own /context figures. */
export function claudeContext(usage: Partial<SDKControlGetContextUsageResponse> | undefined): ContextReading | undefined {
  const rows = usage?.categories ?? []
  const buffer = rows.find(row => row.id === 'autocompact_buffer')?.tokens
  const compactsAt = usage?.isAutoCompactEnabled === false ? undefined
    : usage?.autoCompactThreshold ?? (buffer && usage?.maxTokens ? usage.maxTokens - buffer : undefined)
  const parts = rows.filter(row => row.kind === 'used' && row.tokens > 0)
    .map(row => ({ id: row.id ?? row.name, label: PART_LABELS[row.id ?? ''] ?? row.name, tokens: row.tokens }))
  return contextReading(usage?.totalTokens, usage?.maxTokens, { ...(compactsAt ? { compactsAt } : {}), ...(parts.length ? { parts } : {}) })
}

/** While Claude works, its context is read at most this often. */
const CONTEXT_EVERY = 5000
/** How long the end of a turn waits for the last reading. */
const CONTEXT_WAIT = 1500

export interface ClaudeSdkStream {
  send(id: MessageId, text: string): void
  interrupt(): void
  close(): void
  done: Promise<void>
  /** The conversation's next turn, in this session: its background tasks go on running. */
  next(plan: ClaudeSdkPlan): Promise<void>
  stopTask(id: string): Promise<void>
  /** The end of what a background command printed. */
  taskOutput(id: string): Promise<string>
}

const CHANGES_FILES = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

export async function startClaudeSdk(config: {
  plan: ClaudeSdkPlan
  executable: string
  cwd: string
  env: NodeJS.ProcessEnv
  ask?: AskPermission
  spawn(options: SpawnOptions): ChildProcessWithoutNullStreams
  onMessage(message: SDKMessage): { ended?: boolean; failed?: boolean }
  onCommands?(commands: AgentCommand[]): void
  onContext?(reading: ContextReading): void
  /** The reply is over. True keeps the session open for what still runs in the background. */
  onEnded?(): boolean
  /** Whether background tasks would keep the session open if the reply ended now. */
  holds?(): boolean
  /** Whether the turn under way may not change files; a background agent started before it still may. */
  readOnly?(agentId?: string): boolean
  /** A tool that may run is about to write this file. */
  onEditing?(path: string): void
  /** Claude Code loaded this instruction file. */
  onInstructions?(path: string): void
  onClosed(): void
  onError(error: unknown): void
  onStream(stream: ClaudeSdkStream): void
}): Promise<void> {
  if (!config.executable) throw new Error('Could not find the installed Claude Code executable.')
  const { query } = await (sdk ??= import('@anthropic-ai/claude-agent-sdk'))
  const input = new ClaudeInput()
  const opening = claudeOpening(config.plan.prompt, config.plan.attachments)
  let followUp = config.plan.command && !config.plan.command.standalone ? opening : undefined
  if (!config.plan.command) input.send(opening)
  const session = query({
    prompt: input,
    options: {
      ...config.plan.options,
      cwd: config.cwd, env: config.env,
      pathToClaudeCodeExecutable: config.executable, spawnClaudeCodeProcess: config.spawn,
      ...(config.ask ? { canUseTool: claudeCanUseTool(config.ask) } : {}),
      // Stopping a reply leaves its background tasks alone: each has its own Stop.
      perTaskStopAffordance: true,
      // A /plan turn can follow an ordinary one in the same session, whose tools were settled when it opened.
      hooks: {
        PreToolUse: [{ matcher: CHANGES_FILES.join('|'), hooks: [async input => {
          if (config.readOnly?.(input.agent_id)) return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: 'This turn does not change files.' } }
          const path = input.hook_event_name === 'PreToolUse' ? (input.tool_input as { file_path?: unknown } | undefined)?.file_path : undefined
          if (typeof path === 'string') try { config.onEditing?.(path) } catch { /* the edit goes on */ }
          return {}
        }] }],
        InstructionsLoaded: [{ hooks: [async input => {
          if (input.hook_event_name === 'InstructionsLoaded') config.onInstructions?.(input.file_path)
          return {}
        }] }],
      },
    },
  })
  let settings = config.plan.options
  let currentCommands: AgentCommand[] | undefined
  let open = true
  let reading: Promise<void> | undefined
  let readAt = 0
  let contextAnswers = true
  const readContext = (): Promise<void> => reading ??= session.getContextUsage({ detail: 'summary' }).then(usage => {
    const context = claudeContext(usage)
    if (context) config.onContext?.(context)
  }).catch(() => { /* a version that cannot say has no gauge */ }).finally(() => { reading = undefined; readAt = Date.now() })
  /** The reading a finished turn leaves, taken before its process closes. */
  const lastContext = async () => {
    if (!config.onContext || !contextAnswers || !open) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>(resolve => { timer = setTimeout(() => { contextAnswers = false; resolve() }, CONTEXT_WAIT) })
    // One already under way was asked before the reply was whole.
    await Promise.race([(reading ?? Promise.resolve()).then(readContext), late])
    clearTimeout(timer)
  }
  const close = () => {
    if (!open) return
    open = false
    input.close()
    config.onClosed()
  }
  const interrupt = () => {
    if (!open) return
    followUp = undefined
    // Let the CLI acknowledge interrupt before stdin closes. With tasks
    // running, the interrupted reply's result decides (onEnded).
    void session.interrupt().catch(() => {}).finally(() => { if (!config.holds?.()) close() })
  }
  const done = (async () => {
    try {
      for await (const message of session) {
        if (message.type === 'system' && message.subtype === 'commands_changed') {
          currentCommands = agentCommands(message.commands)
          config.onCommands?.(currentCommands)
        }
        const outcome = config.onMessage(message)
        if (config.onContext && contextAnswers && open && (message.type === 'system' && message.subtype === 'compact_boundary'
          || message.type === 'assistant' && !message.parent_tool_use_id && Date.now() - readAt > CONTEXT_EVERY)) void readContext()
        if (!outcome.ended) continue
        if (!followUp || outcome.failed) await lastContext()
        if (followUp && !outcome.failed) {
          input.send(followUp)
          followUp = undefined
        } else if (!config.onEnded?.()) close()
      }
    } catch (error) { config.onError(error) }
    finally { close() }
  })()
  config.onStream({
    send: (id, text) => input.send(userMessage(text, id)),
    interrupt,
    close,
    done,
    next: async plan => {
      if (!open) throw new Error('Claude Code is closing this session. Send again in a moment.')
      const { model, effort, permissionMode } = plan.options
      if (model !== settings.model) await session.setModel(model)
      if (effort !== settings.effort) await session.applyFlagSettings({ effortLevel: effort ?? null })
      if (permissionMode && permissionMode !== settings.permissionMode) await session.setPermissionMode(permissionMode)
      settings = plan.options
      const opening = claudeOpening(plan.prompt, plan.attachments)
      if (!plan.command) { input.send(opening); return }
      const { name, standalone } = plan.command
      if (!(currentCommands ?? agentCommands(await session.supportedCommands())).some(item => item.name === name)) throw new Error(`Claude Code did not offer /${name} in this session. Refresh commands and try again.`)
      followUp = standalone ? undefined : opening
      input.send(userMessage(commandLine(plan.command)))
    },
    stopTask: id => session.stopTask(id),
    taskOutput: async id => {
      // In the SDK since 0.3, but not yet in its types.
      const read = (session as unknown as { getTaskOutput?(id: string): Promise<{ output?: string }> }).getTaskOutput
      return read ? String((await read.call(session, id))?.output ?? '') : ''
    },
  })
  const command = config.plan.command
  if (config.onCommands || command) void session.supportedCommands().then(list => {
    if (!open) return
    if (!currentCommands) {
      currentCommands = agentCommands(list)
      config.onCommands?.(currentCommands)
    }
    if (!command) return
    if (!currentCommands.some(item => item.name === command.name)) throw new Error(`Claude Code did not offer /${command.name} in this session. Refresh commands and try again.`)
    input.send(userMessage(commandLine(command)))
  }).catch(error => {
    if (!command || !open) return
    config.onError(error)
    close()
  })
}
