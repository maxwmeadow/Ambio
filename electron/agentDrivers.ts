import { CODEX_SIGN_IN_MESSAGE } from './codexProtocol.ts'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import { delimiter, join } from 'node:path'
import type { DeliveryEvent, DeliveryUsage } from '../src/shared/agentDelivery.ts'
import type { Compaction } from '../src/shared/agentContext.ts'
import type { AgentAccess, MappingBinding } from '../src/shared/agentDelivery.ts'
import { followCodexTranscript } from './codexTranscript.ts'
import { attachedImagesNote } from './attachments.ts'
import type { Attachment } from '../src/shared/attachments.ts'
import type { CommandCall } from '../src/shared/agentCommands.ts'
import { TOOLS_SERVER_NAME } from '../src/shared/toolServers.ts'
import { startClaudeSdk, claudeSdkOptions, type ClaudeSdkPlan } from './claudeAgentSdk.ts'
import { commandReadTargets, nativeFileTargets, patchFileTargets } from './agentFileTargets.ts'
import { classifyFailure } from '../src/shared/agentFailure.ts'

/**
 * How Ambio drives each agent CLI for one turn of a conversation.
 *
 * Every host has the same three needs and its own flags for them: start a
 * turn with Ambio's tools attached, continue the session an earlier turn of
 * the same conversation left behind, and say what it is doing while it works.
 * A driver is the whole of one host's answer, so the runner never branches on
 * a host name.
 *
 * Continuing a session is an optimisation. The conversation itself is kept by
 * Ambio and put in the prompt of a turn that does not continue one, so a host
 * that cannot resume, or a resume that fails, loses nothing but the agent's
 * own working memory.
 */

export interface DriverLauncher { command: string; args: string[]; bundledNode?: boolean }

/**
 * Disable Antigravity CLI's detached background self-updater when Ambio spawns
 * `agy`: its detached `--bg-updater` child starts `agy --version` without a
 * console, which flashes a visible terminal window on Windows.
 */
export const ANTIGRAVITY_CLI_ENV: Readonly<Record<string, string>> = { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }

export interface DriverTurn {
  hostId: string
  /** The turn's request ID, so the run's questions land on that turn. */
  messageId?: string
  /** The conversation the turn belongs to; Ambio's MCP server tags each call with it. */
  threadId?: string
  /** The project folder the run starts in. */
  cwd?: string
  /** The agent may not change files: a /plan turn, Codex's /review, or a probe that only asks the agent what it offers. */
  readOnly: boolean
  mcp: DriverLauncher
  /**
   * Ambio tools (the MCP servers the person added in Ambio), when they have
   * any. Every driver that names Ambio's server for a run names this beside
   * it, except on a mapping turn.
   */
  tools?: DriverLauncher
  workspaceId: string
  prompt: string
  /** The host session an earlier turn of this conversation ran in. */
  resume?: string
  /** The model the user chose for this turn; unset keeps the host's default. */
  model?: string
  /** An effort level the chosen model offers (ModelOption.thinkingLevels); unset keeps the host's own. */
  effort?: string
  mapping?: MappingBinding
  /** A team's lead: its MCP server reaches Ambio's team endpoint with this session's token (AGENT_TEAMS_PLAN §7.2). */
  team?: { url: string; token: string }
  /** How much the agent may do without asking, for a driver that offers levels (AgentDriver.access). */
  access?: AgentAccess
  /** What the person attached from outside the map; a driver that takes images inline sends them with the turn. */
  attachments?: Attachment[]
  /** One of the agent's own commands, run before Ambio's request. */
  command?: CommandCall
  /** Whether Codex remembers across conversations; it is off in Codex itself until asked for. */
  codexMemory?: boolean
}

/** The usual flag for choosing a model, for hosts that take one. */
const modelFlag = (turn: DriverTurn): string[] => turn.model ? ['--model', turn.model] : []

export interface DriverPlan {
  args: string[]
  sdk?: ClaudeSdkPlan
  /** Written to the process's stdin, for hosts that read the prompt there. */
  stdin?: string
  /** A session ID Ambio chose, for hosts that let the caller name the session. */
  sessionId?: string
}

/** What one line of a host's output means. */
export interface DriverOutput {
  sessionId?: string
  events: Array<Omit<DeliveryEvent, 'at'>>
  /** The turn is over and accepts no more messages. */
  ended?: boolean
  /**
   * A one-shot CLI's reply is over. Its process can stay open for what still
   * runs in the background: 'waiting' when it says so itself.
   */
  replied?: 'done' | 'waiting'
  /** The host has taken in the message Ambio sent with this ID. */
  delivered?: string
  /** More of the text the agent is writing, before its message is complete. */
  partial?: string
  /** More of the thinking the agent is writing, before its message is complete. */
  partialThinking?: string
  /** What this turn used, as the host reports it at the end. */
  usage?: DeliveryUsage
  /** The host began compacting the conversation, or is done. */
  compacting?: boolean
  /** The host compacted the conversation. */
  compacted?: Compaction & { id?: string }
  /** The host said why it is stopping (a rate-limit event with its reset), ahead of the error itself. */
  failure?: import('../src/shared/agentFailure.ts').AgentFailure
  /** A launch requirement failed even if the agent process is still running. */
  startupError?: string
}

export interface AgentDriver {
  /** Native interactive transport, selected explicitly by the delivery handler. */
  appServerArgs?: (turn: DriverTurn) => string[]
  /** True when a later turn can continue this host's session. */
  resumable: boolean
  /**
   * How to start the host as an ACP agent when it can also run in print
   * mode. The session is tried first; print mode is the fallback when the
   * agent cannot start one.
   */
  acpArgs?: (turn: DriverTurn) => string[]
  /**
   * The host is driven as an Agent Client Protocol session (acpClient.ts)
   * instead of a print-mode run: plan() only starts it in that mode, and the
   * prompt, the session and its MCP servers go over the protocol.
   */
  acp?: boolean
  acpAuthentication?: 'grok'
  /** Muse Session Protocol over muse serve. */
  muse?: boolean
  /** A transport that owns the wire protocol and starts the process through the runner. */
  startProtocol?: typeof startClaudeSdk
  /** The access levels this host can be run at (DriverTurn.access); unset is full access only. */
  access?: AgentAccess[]
  /** Check local prerequisites before spawning, without widening permissions. */
  preflight?(readOnly: boolean, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): void
  plan(turn: DriverTurn): DriverPlan
  read(line: string): DriverOutput
  readMessage?: typeof readClaudeMessage
  /** What a line of the host's error output means, for hosts that explain a failed turn there. */
  readError?(line: string, readOnly: boolean): DriverOutput
  /**
   * Follows what the host records of a session outside its output, for hosts
   * whose output leaves work out. Started once the session is known; returns
   * the stop. Best effort: it reports nothing rather than failing the turn.
   */
  follow?(session: { sessionId: string, since: number, env: NodeJS.ProcessEnv, report: (event: DriverOutput['events'][number]) => void, note: (text: string) => void }): () => void
  /** The name the host's own app gave the session, when it keeps one. Best effort. */
  sessionTitle?(sessionId: string, env: NodeJS.ProcessEnv): string | undefined
}

/**
 * The title Claude Code gives a session (an "ai-title" record in its
 * transcript, under ~/.claude/projects), when it wrote one; the latest wins.
 */
export function claudeSessionTitle(sessionId: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string | undefined {
  if (!/^[0-9a-f-]{8,64}$/i.test(sessionId)) return undefined
  const projects = join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects')
  let folders: string[]
  try { folders = fs.readdirSync(projects) } catch { return undefined }
  for (const folder of folders) {
    const file = join(projects, folder, `${sessionId}.jsonl`)
    let text: string
    try { text = fs.readFileSync(file, 'utf8') } catch { continue }
    let title: string | undefined
    for (const line of text.split('\n')) {
      if (!line.includes('"ai-title"')) continue
      try {
        const record = JSON.parse(line)
        if (record?.type === 'ai-title' && typeof record.aiTitle === 'string' && record.aiTitle.trim()) title = record.aiTitle
      } catch { /* a line being written */ }
    }
    return title
  }
  return undefined
}

const NOTHING: DriverOutput = { events: [] }

function clip(text: string, max = 400): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/**
 * What an agent says or thinks, kept whole as it wrote it (line breaks carry
 * its markdown) for the conversation to show in full. The cap only guards
 * against a runaway stream; nothing a person reads is cut short.
 */
export const PROSE_MAX = 64000
export function prose(text: string, max = PROSE_MAX): string {
  const kept = text.trim()
  return kept.length > max ? `${kept.slice(0, max)}\n…` : kept
}

/** Output or a diff kept as written (line breaks matter), cut to a size. */
function keep(text: string, max: number): string {
  const kept = text.replace(/\s+$/, '')
  return kept.length > max ? `${kept.slice(0, max)}\n…` : kept
}

function parse(line: string): Record<string, any> | null {
  if (!line.startsWith('{')) return null
  try { const value = JSON.parse(line); return value && typeof value === 'object' ? value : null } catch { return null }
}

/**
 * The Ambio MCP server's environment for one turn: its project, the
 * conversation its calls belong to (so each call moves that session's cursor,
 * not another session's of the same agent), and on a mapping turn the attempt
 * and its scoped credential.
 */
export function mcpEnvironment(_hostId: string, workspaceId: string, threadId?: string, mapping?: MappingBinding, team?: { url: string; token: string }): Record<string, string> {
  return {
    AMBIO_WORKSPACE_ID: workspaceId,
    ...(threadId ? { AMBIO_THREAD_ID: threadId } : {}),
    // A team's lead gets the `team` tool; nobody else does (and a mapping never).
    ...(team && !mapping ? { AMBIO_TEAM_URL: team.url, AMBIO_TEAM_TOKEN: team.token } : {}),
    ...(mapping ? { AMBIO_MAPPING_ATTEMPT: mapping.attempt.id, AMBIO_API_TOKEN: mapping.token } : {}),
  }
}

function mcpServer(turn: DriverTurn) {
  return {
    command: turn.mcp.command, args: [...turn.mcp.args, `--ambio-host=${turn.hostId}`],
    env: mcpEnvironment(turn.hostId, turn.workspaceId, turn.threadId ?? turn.messageId, turn.mapping, turn.team),
  }
}

/** The Ambio tools server for this run, or undefined (none set up, or a mapping turn). */
export function toolsServer(turn: Pick<DriverTurn, 'tools' | 'hostId' | 'cwd' | 'mapping'>) {
  if (!turn.tools || turn.mapping) return undefined
  return {
    command: turn.tools.command, args: [...turn.tools.args, `--ambio-host=${turn.hostId}`],
    // Project servers apply by folder; the bridge may start somewhere else.
    env: turn.cwd ? { AMBIO_TOOLS_CWD: turn.cwd } as Record<string, string> : {},
  }
}

/** Ambio's server, and Ambio tools when this run has them, keyed as MCP configs name servers. */
function mcpServers(turn: DriverTurn, extra: Record<string, unknown> = {}) {
  const tools = toolsServer(turn)
  return { ambio: { ...mcpServer(turn), ...extra }, ...(tools ? { [TOOLS_SERVER_NAME]: { ...tools, ...extra } } : {}) }
}

/** What a tool call was for, in a few words: the file, command or pattern. */
function toolTarget(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const args = input as Record<string, unknown>
  for (const key of [
    'file_path', 'path', 'Path', 'FilePath', 'dir_path', 'DirPath',
    'command', 'CommandLine', 'pattern', 'Pattern', 'query', 'Query',
    'url', 'URL', 'messageId', 'sheet', 'name', 'Name', 'goal', 'Goal',
    'target', 'Target',
    // What an Ambio tool was asked to do (edit_systems abort_session, get_architecture files).
    'op', 'scope',
  ]) {
    if (typeof args[key] === 'string' && args[key]) return clip(args[key] as string, 1000)
  }
  return ''
}

// Agents Ambio runs are given as much access as each one allows: nobody is at
// their keyboard to approve a step, and a refused step ends the turn. A turn
// is not told what kind of work it is (DECISIONS 2026-11-23): the agent works
// out from the request whether to answer, plan or change code, at the access
// level the person chose where the agent offers levels. A read-only turn (/plan,
// Codex's /review) may run any command (searching, listing, tests) but has its
// file-editing tools switched off where the agent can do that, and is told to
// plan without changing anything. Each destination's guide says what this
// means for it.

// Each tool call is one activity item (`claude:<tool_use id>`): its result
// replaces it with how it went, a command's output and exit code, and an
// edit's diff. Claude 2.1.198 reports a failed command as an error result
// beginning "Exit code N" and an edit's change as `tool_use_result.structuredPatch`.
const claudeTools = new Map<string, Pick<DeliveryEvent, 'text' | 'diff' | 'input' | 'fileTargets'> & { name: string }>()
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell'])
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

/** A unified diff from Claude's structured patch hunks. */
export function claudePatchDiff(path: string, patch: unknown): string | undefined {
  if (!Array.isArray(patch) || !patch.length) return undefined
  const hunks = patch.flatMap((hunk: any) => Array.isArray(hunk?.lines)
    ? [`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`, ...hunk.lines.map(String)] : [])
  return hunks.length ? keep([`--- ${path}`, `+++ ${path}`, ...hunks].join('\n'), 64000) : undefined
}

/** What an edit tool was asked to change, until its result says what it did. */
function claudeIntendedDiff(name: string, input: any): string | undefined {
  const path = String(input?.file_path ?? input?.notebook_path ?? '')
  const lines = (text: unknown, sign: string) => String(text ?? '').split('\n').map(line => `${sign}${line}`)
  if (name === 'Edit' && typeof input?.old_string === 'string') return keep([`--- ${path}`, `+++ ${path}`, ...lines(input.old_string, '-'), ...lines(input.new_string, '+')].join('\n'), 64000)
  if (name === 'MultiEdit' && Array.isArray(input?.edits)) return keep([`--- ${path}`, `+++ ${path}`, ...input.edits.flatMap((edit: any) => [...lines(edit?.old_string, '-'), ...lines(edit?.new_string, '+')])].join('\n'), 64000)
  if (name === 'Write' && typeof input?.content === 'string') return keep([`+++ ${path}`, ...lines(input.content, '+')].join('\n'), 64000)
  return undefined
}

/** Tools whose row already says everything they were asked: no input to open. */
const SELF_EXPLAINING_TOOLS = new Set([...COMMAND_TOOLS, ...EDIT_TOOLS, 'Read', 'Glob', 'LS', 'TodoWrite'])

/** Arguments as readable text, for tools whose row cannot say them all. */
function claudeInput(name: string, input: unknown): string | undefined {
  if (SELF_EXPLAINING_TOOLS.has(name) || input === undefined || input === null) return undefined
  // One argument is the row's own target already.
  if (typeof input === 'object' && !Array.isArray(input) && Object.keys(input as object).length <= 1) return undefined
  try { return keep(JSON.stringify(input, null, 2), 4000) } catch { return undefined }
}

function claudeToolStart(block: any, subagent: boolean): Omit<DeliveryEvent, 'at'> {
  const name = String(block.name ?? 'tool')
  const text = [subagent ? 'Subagent' : '', name.replace(/^mcp__ambio__/, 'Ambio · ')].filter(Boolean).join(' · ')
  if (claudeTools.size > 500) claudeTools.delete(claudeTools.keys().next().value!)
  claudeTools.set(block.id, { text, name })
  return { id: `claude:${block.id}`, kind: 'tool', text, status: 'pending' }
}

function claudeToolUse(block: any, subagent: boolean): Omit<DeliveryEvent, 'at'> {
  const name = String(block.name ?? 'tool')
  const text = [subagent ? 'Subagent' : '', name.replace(/^mcp__ambio__/, 'Ambio · '), toolTarget(block.input)].filter(Boolean).join(' · ')
  const diff = EDIT_TOOLS.has(name) ? claudeIntendedDiff(name, block.input) : undefined
  const input = claudeInput(name, block.input)
  if (typeof block.id !== 'string') return { kind: 'tool', text, ...(input ? { input } : {}) }
  if (claudeTools.size > 500) claudeTools.delete(claudeTools.keys().next().value!)
  const files = nativeFileTargets(name, block.input)
  claudeTools.set(block.id, { text, name, ...(diff ? { diff } : {}), ...(input ? { input } : {}), ...(files.length ? { fileTargets: files } : {}) })
  return { id: `claude:${block.id}`, kind: 'tool', text, status: 'inProgress', ...(diff ? { diff } : {}), ...(input ? { input } : {}), ...(files.length ? { fileTargets: files } : {}) }
}

function claudeToolResult(block: any, detail: any): Omit<DeliveryEvent, 'at'> | undefined {
  const known = typeof block.tool_use_id === 'string' ? claudeTools.get(block.tool_use_id) : undefined
  if (!known) return undefined
  claudeTools.delete(block.tool_use_id)
  const content = typeof block.content === 'string' ? block.content
    : Array.isArray(block.content) ? block.content.filter((part: any) => part?.type === 'text').map((part: any) => String(part.text ?? '')).join('\n') : ''
  const failed = block.is_error === true
  const command = COMMAND_TOOLS.has(known.name)
  const code = command ? failed ? Number(/^Exit code (\d+)/.exec(content)?.[1] ?? NaN) : 0 : undefined
  const diff = EDIT_TOOLS.has(known.name) && !failed ? claudePatchDiff(String(detail?.filePath ?? ''), detail?.structuredPatch) ?? known.diff : undefined
  // What a tool that is not a file read or an edit answered (Ambio's tools,
  // searches, subagents) is worth opening; a file's whole content is not.
  const answered = !command && !failed && !EDIT_TOOLS.has(known.name) && known.name !== 'Read' && content.trim()
  return {
    // A failed call stays a step, marked failed, beside the calls around it.
    id: `claude:${block.tool_use_id}`, kind: 'tool', text: known.text, status: failed ? 'failed' : 'completed',
    ...(known.fileTargets ? { fileTargets: known.fileTargets } : {}),
    ...(known.input ? { input: known.input } : {}),
    ...(command && content.trim() ? { output: keep(content.replace(/^Exit code \d+\n?/, ''), 16000) } : {}),
    ...(!command && failed && content.trim() ? { output: keep(content, 4000) } : {}),
    ...(answered ? { output: keep(content, 8000) } : {}),
    ...(code !== undefined && Number.isFinite(code) ? { exitCode: code } : {}),
    ...(diff ? { diff } : {}),
  }
}

/** Claude's per-turn usage in the shape every agent reports. */
export function claudeUsage(usage: any): DeliveryUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const n = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0
  const cached = n(usage.cache_read_input_tokens)
  const input = n(usage.input_tokens) + n(usage.cache_creation_input_tokens) + cached
  const output = n(usage.output_tokens)
  return { inputTokens: input, cachedInputTokens: cached, outputTokens: output, reasoningOutputTokens: 0, totalTokens: input + output }
}

const claudeCode: AgentDriver = {
  resumable: true,
  startProtocol: startClaudeSdk,
  readMessage: readClaudeMessage,
  sessionTitle: (sessionId, env) => claudeSessionTitle(sessionId, env),
  access: ['confirm', 'edits', 'auto', 'full'],
  plan(turn) {
    // Name a new session before launch so an early Stop retains its ID.
    const sessionId = turn.resume ? undefined : randomUUID()
    return {
      args: [],
      sessionId,
      sdk: {
        prompt: turn.prompt, command: turn.command, attachments: turn.attachments,
        options: claudeSdkOptions(turn, sessionId, mcpServers(turn)),
      },
    }
  },
  read(line) {
    return readClaudeMessage(parse(line))
  },
}

export function readClaudeMessage(message: any): DriverOutput {
  if (!message) return NOTHING
  const sessionId = typeof message.session_id === 'string' ? message.session_id : undefined
  if (message.type === 'user' && message.isReplay && typeof message.uuid === 'string') return { sessionId, delivered: message.uuid, events: [] }
  // A tool's result comes back as a user message; it completes its call's item.
  if (message.type === 'user' && Array.isArray(message.message?.content)) {
    return { sessionId, events: message.message.content.flatMap((block: any) => block?.type === 'tool_result' ? [claudeToolResult(block, message.tool_use_result)].filter(event => !!event) : []) }
  }
  // The main agent's text and thinking as they are written, and tool starts before
  // their arguments finish streaming; the whole message follows as `assistant`.
  if (message.type === 'stream_event') {
    const event = message.event
    if (!message.parent_tool_use_id && event?.type === 'content_block_delta') {
      if (event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
        return { sessionId, partial: event.delta.text, events: [] }
      }
      if (event.delta?.type === 'thinking_delta' && typeof event.delta.thinking === 'string') {
        return { sessionId, partialThinking: event.delta.thinking, events: [] }
      }
    }
    const block = event?.type === 'content_block_start' ? event.content_block : undefined
    if (block?.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
      return { sessionId, events: [claudeToolStart(block, !!message.parent_tool_use_id)] }
    }
    return { sessionId, events: [] }
  }
  if (message.type === 'assistant' && Array.isArray(message.message?.content)) {
    const authText = message.message.content.find((block: any) => block?.type === 'text' && claudeNeedsSignIn(block.text))?.text
    if (message.error === 'authentication_failed' && authText) {
      return { sessionId, events: [{ kind: 'error', text: 'Claude Code is not signed in.', signIn: 'claude-code' }] }
    }
    // A subagent's words belong to its own transcript; what it does is
    // still this turn's work, so its tool calls are shown, marked as its.
    if (message.parent_tool_use_id) {
      return {
        sessionId,
        events: message.message.content.filter((block: any) => block?.type === 'tool_use').map((block: any) => claudeToolUse(block, true)),
      }
    }
    return {
      sessionId,
      events: message.message.content.flatMap((block: any) => {
        if (block?.type === 'text' && block.text?.trim()) return [{ kind: 'text' as const, text: prose(block.text) }]
        // A thinking block carries its text when the model shows it; some leave it empty.
        if (block?.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) return thinkingEvents(block.thinking)
        if (block?.type === 'tool_use') return [claudeToolUse(block, false)]
        return []
      }),
    }
  }
  if (message.type === 'system' && message.subtype === 'status') return { sessionId, compacting: message.status === 'compacting', events: [] }
  if (message.type === 'system' && message.subtype === 'compact_boundary') {
    const { pre_tokens: before, post_tokens: after } = message.compact_metadata ?? {}
    return { sessionId, compacting: false, compacted: { id: `claude:compact:${message.uuid}`, before, after }, events: [] }
  }
  // Claude's own word that the plan is spent, with when it resets; the
  // result that follows only says the turn failed (AGENT_TEAMS_PLAN §6.1).
  if (message.type === 'rate_limit_event' && message.rate_limit_info?.status === 'rejected') {
    const info = message.rate_limit_info
    const resetsAt = typeof info.resetsAt === 'number' ? new Date(info.resetsAt * 1000).toISOString() : undefined
    return { sessionId, events: [], failure: { class: 'usage_limit', message: 'Claude Code is out of usage.', retryable: true, ...(resetsAt ? { resetAt: resetsAt } : {}) } }
  }
  if (message.type === 'result') {
    const usage = claudeUsage(message.usage)
    const text = prose(String(message.result || message.errors?.join('\n') || message.subtype || 'The run ended with an error.'))
    const auth = claudeNeedsSignIn(text)
    return { sessionId, ended: true, usage, events: message.is_error ? [
      auth ? { kind: 'error', text: 'Claude Code is not signed in.', signIn: 'claude-code' } : { kind: 'error', text },
    ] : [] }
  }
  return { sessionId, events: [] }
}

export function claudeNeedsSignIn(text: unknown): boolean {
  return typeof text === 'string'
    && !/\binvalid api key\b/i.test(text)
    && (/\bclaude auth login\b/i.test(text) || classifyFailure(text)?.class === 'auth')
}

/**
 * An agent's reasoning, one entry per section, each whole: markdown emphasis
 * dropped, paragraphs kept. A line that is only bold text starts a section
 * (Codex's summaries are a run of such headings, each with or without a
 * paragraph), and the heading is set apart from what follows it.
 */
export function thoughts(text: unknown): string[] {
  const sections: { heading: string, body: string[] }[] = []
  for (const line of String(text).split(/\r?\n/)) {
    const heading = /^\s*\*\*(.+?)\*\*\s*$/.exec(line)?.[1]
    if (heading !== undefined) sections.push({ heading, body: [] })
    else if (line.trim()) {
      if (!sections.length) sections.push({ heading: '', body: [] })
      sections[sections.length - 1].body.push(line)
    } else if (sections.at(-1)?.body.at(-1)) sections[sections.length - 1].body.push('')
  }
  const flat = (part: string) => part.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
  // Wrapped lines are one sentence; a blank line starts a new paragraph.
  const paragraphs = (body: string[]) => body.join('\n').split(/\n\s*\n/).map(flat).filter(Boolean).join('\n\n')
  return sections
    .map(({ heading, body }) => [flat(heading), paragraphs(body)].filter(Boolean).join(' — '))
    .filter(Boolean)
    .map(line => prose(line))
}

/** Reasoning as thinking events, one per section. */
export function thinkingEvents(text: unknown): DriverOutput['events'] {
  return thoughts(text).map(line => ({ kind: 'thinking' as const, text: line }))
}

/** Cursor streams thinking in pieces; each session's is said whole when it completes. */
const cursorThinking = new Map<string, string>()
const antigravityToolSteps = new Map<string, Omit<DeliveryEvent, 'at'>>()

const codex: AgentDriver = {
  resumable: true,
  // Native App Server only; exec conversations keep full access (main.ts refuses the rest).
  // Candidates; main filters Auto using the initialized server's qualified version.
  access: ['confirm', 'auto', 'full'],
  appServerArgs(turn) {
    // Reuse the exact MCP binding/configuration of exec, without its one-shot flags.
    const args = codex.plan(turn).args
    return ['app-server', ...args.flatMap((arg, i) => arg === '-c' ? [arg, args[i + 1]] : [])]
  },
  plan(turn) {
    const server = mcpServer(turn)
    // A top-level table override replaces inherited MCP entries after configuration
    // layering. Dotted ambio overrides deliberately merge on ordinary runs.
    const inline = (value: any): string => Array.isArray(value) ? `[${value.map(inline).join(',')}]`
      : value && typeof value === 'object' ? `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}=${inline(item)}`).join(',')}}` : JSON.stringify(value)
    const mcpConfig = turn.mapping ? ['-c', `mcp_servers=${inline({
      ambio: { ...server, enabled: true, default_tools_approval_mode: 'approve' },
      // Some distributions inject this default server after table overrides.
      // Supply a valid disabled transport even when that server is not installed.
      node_repl: { command: server.command, args: [], enabled: false },
    })}`] : [
      '-c', `mcp_servers.ambio.command=${JSON.stringify(server.command)}`,
      '-c', `mcp_servers.ambio.args=${JSON.stringify(server.args)}`,
      '-c', `mcp_servers.ambio.env.AMBIO_WORKSPACE_ID=${JSON.stringify(turn.workspaceId)}`,
      ...(turn.team ? ['-c', `mcp_servers.ambio.env.AMBIO_TEAM_URL=${JSON.stringify(turn.team.url)}`, '-c', `mcp_servers.ambio.env.AMBIO_TEAM_TOKEN=${JSON.stringify(turn.team.token)}`] : []),
      '-c', 'mcp_servers.ambio.enabled=true',
      '-c', 'mcp_servers.ambio.default_tools_approval_mode="approve"',
      // Ambio tools keeps Codex's own approvals: they are other people's tools.
      ...((tools => tools ? [
        '-c', `mcp_servers.${TOOLS_SERVER_NAME}.command=${JSON.stringify(tools.command)}`,
        '-c', `mcp_servers.${TOOLS_SERVER_NAME}.args=${JSON.stringify(tools.args)}`,
        ...Object.entries(tools.env).flatMap(([key, value]) => ['-c', `mcp_servers.${TOOLS_SERVER_NAME}.env.${key}=${JSON.stringify(value)}`]),
        '-c', `mcp_servers.${TOOLS_SERVER_NAME}.enabled=true`,
      ] : [])(toolsServer(turn))),
    ]
    return {
      stdin: turn.prompt,
      args: [
        'exec', ...(turn.resume ? ['resume', turn.resume] : []), '--json',
        // Codex's sandbox is the permission (see codexSandbox). `codex exec
        // resume` has no --sandbox (codex-cli 0.162), so a continued session is
        // given the same sandbox as a config override.
        ...(turn.resume
          ? ['-c', `sandbox_mode=${JSON.stringify(codexSandbox(turn.readOnly))}`]
          : ['--sandbox', codexSandbox(turn.readOnly)]),
        '--skip-git-repo-check',
        ...(turn.model ? ['-c', `model=${JSON.stringify(turn.model)}`] : []),
        ...(turn.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(turn.effort)}`] : []),
        '-c', 'approval_policy="never"',
        // Codex keeps its reasoning to itself unless asked for a summary;
        // the summaries show in the turn's activity as it works.
        '-c', 'model_reasoning_summary="auto"',
        // With approval_policy "never", Codex refuses every MCP call that needs
        // approval, including Ambio's own (codex-cli 0.162). Ambio's server, and
        // only it, is approved; shell and edits stay under the sandbox.
        ...mcpConfig,
        ...(turn.codexMemory === undefined || turn.mapping ? [] : ['-c', `features.memories=${turn.codexMemory}`]),
        // Factory app/browser/plugin endpoints and the runtime's default Node
        // server must not reintroduce tools into a scoped mapping session.
        ...(turn.mapping ? ['-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.computer_use=false', '-c', 'features.browser_use=false', '-c', 'features.in_app_browser=false'] : []),
        '-',
      ],
    }
  },
  read(line) {
    const message = parse(line)
    if (!message) return NOTHING
    if (message.type === 'thread.started' && typeof message.thread_id === 'string') return { sessionId: message.thread_id, events: [] }
    if (message.type === 'turn.failed' || message.type === 'error') {
      const text = String(message.error?.message ?? message.message ?? 'The turn failed.')
      if (message.type === 'turn.failed' && /^unexpected status 401 Unauthorized:/i.test(text)) {
        return { events: [{ kind: 'error', text: CODEX_SIGN_IN_MESSAGE, signIn: 'codex' }] }
      }
      return { events: [{ kind: 'error', text: prose(text) }] }
    }
    if (message.type === 'turn.completed') return { events: [], replied: 'done' }
    const item = message.type === 'item.completed' || message.type === 'item.started' ? message.item : undefined
    if (!item) return NOTHING
    const finished = message.type === 'item.completed'
    if (item.type === 'agent_message' && finished && item.text?.trim()) return { events: [{ kind: 'text', text: prose(item.text) }] }
    if (item.type === 'reasoning' && finished && item.text?.trim()) return { events: thinkingEvents(item.text) }
    if (item.type === 'command_execution') {
      const files = commandReadTargets(item.command_actions ?? item.parsed_cmd)
      if (!finished || item.id || files.length) return { events: [{ kind: 'tool', text: `Shell · ${clip(String(item.command ?? ''), 1000)}`,
        ...(item.id ? { id: item.id } : {}), status: !finished ? 'inProgress' : item.exit_code === 0 ? 'completed' : 'failed',
        ...(files.length ? { fileTargets: files } : {}) }] }
    }
    if (item.type === 'mcp_tool_call' && (item.id || !finished)) return { events: [{
      kind: 'tool', text: `${item.server === 'ambio' ? 'Ambio' : item.server ?? 'MCP'} · ${item.tool ?? 'tool'}`,
      ...(item.id ? { id: item.id, status: item.status ?? (finished ? item.error ? 'failed' : 'completed' : 'inProgress') } : {}),
    }] }
    if (item.type === 'file_change' && finished && Array.isArray(item.changes)) return { events: [{ kind: 'tool', text: `Edit · ${clip(item.changes.map((change: any) => change?.path).filter(Boolean).join(', '), 1000)}`, ...(item.status ? { status: item.status } : {}), fileTargets: patchFileTargets(item.changes) }] }
    return NOTHING
  },
  // In code mode a script that only works on data in memory prints nothing on
  // --json; its session transcript records it (codexTranscript.ts).
  follow: session => followCodexTranscript(session),
}

/** Copilot CLI: everything for a turn; every tool but writing files for a /plan turn. */
const copilotAccess = (turn: DriverTurn): string[] => !turn.readOnly
  ? ['--yolo']
  : ['--allow-all-tools', '--allow-all-paths', '--allow-all-urls', '--deny-tool', 'write']

/** Image types Copilot's --attachment takes (docs.github.com, Copilot CLI overview). */
const COPILOT_IMAGE = /\.(png|jpe?g|gif|webp|heic|heif)$/i
/** Attached images for Copilot's print mode; ACP turns get them from acpPrompt. */
const copilotImages = (turn: DriverTurn) => (turn.attachments ?? []).filter(item => item.kind === 'image' && COPILOT_IMAGE.test(item.path))

const copilotCalls = new Map<string, Omit<DeliveryEvent, 'at'>>()

const copilotCli: AgentDriver = {
  // ACP keeps sessions, so it is tried first. Print mode is the fallback.
  resumable: true,
  // Copilot's ACP server does not load MCP servers a client names in
  // session/new (copilot 1.0.98: the session had none of Ambio's tools), so
  // Ambio's is given on its command line, as print mode does.
  acpArgs: turn => ['--acp', ...modelFlag(turn), ...copilotAccess(turn), '--additional-mcp-config', JSON.stringify({ mcpServers: mcpServers(turn, { tools: ['*'] }) })],
  plan(turn) {
    return {
      args: [
        '--prompt', copilotImages(turn).length ? turn.prompt + attachedImagesNote(copilotImages(turn).length) : turn.prompt,
        ...copilotImages(turn).map(item => `--attachment=${item.path}`),
        ...modelFlag(turn),
        '--additional-mcp-config', JSON.stringify({ mcpServers: mcpServers(turn, { tools: ['*'] }) }),
        ...copilotAccess(turn),
        '--no-ask-user', '--output-format', 'json',
      ],
    }
  },
  read(line) {
    const message = parse(line)
    if (!message) return line.trim() ? { events: [{ kind: 'text', text: prose(line) }] } : NOTHING
    const data = message.data ?? {}
    if (message.type === 'assistant.message_delta' && typeof data.deltaContent === 'string') return { partial: data.deltaContent, events: [] }
    if (message.type === 'assistant.message' && typeof data.content === 'string' && data.content.trim()) return { events: [{ kind: 'text', text: prose(data.content) }] }
    if (message.type === 'result') return { events: [], replied: 'done' }
    if (typeof data.toolCallId !== 'string') return NOTHING
    const id = `copilot:${data.toolCallId}`
    if (message.type === 'tool.execution_start') {
      const name = typeof data.toolName === 'string' ? data.toolName : 'Tool'
      const title = [name, toolTarget(data.arguments)].filter(Boolean).join(' · ')
      const targets = nativeFileTargets(name === 'view' ? 'read' : name, data.arguments)
      const input = data.arguments && Object.keys(data.arguments).length ? keep(JSON.stringify(data.arguments, null, 2), 8000) : undefined
      const event = { id, kind: 'tool' as const, text: title, status: 'inProgress', input, fileTargets: targets }
      if (copilotCalls.size >= 500) copilotCalls.delete(copilotCalls.keys().next().value!)
      copilotCalls.set(id, event)
      return { events: [event] }
    }
    if (message.type === 'tool.execution_complete') {
      const call = copilotCalls.get(id)
      if (!call) return NOTHING
      copilotCalls.delete(id)
      const output = data.result?.content ?? data.error?.message
      return { events: [{ ...call, status: data.success === false ? 'failed' : 'completed', ...(typeof output === 'string' ? { output: keep(output, 16000) } : {}) }] }
    }
    return NOTHING
  },
}

// Cursor's terminal agent. It reads MCP servers from the project's or the
// user's .cursor/mcp.json, which is where Ambio's Cursor install writes its
// own, so no per-run MCP config is passed.
const cursorCli: AgentDriver = {
  resumable: true,
  plan(turn) {
    return {
      args: [
        // Nobody is there to approve the workspace or the MCP servers Ambio's
        // Cursor install wrote, so both are accepted for the run.
        '-p', '--output-format', 'stream-json', '--trust', '--approve-mcps',
        ...(turn.resume ? [`--resume=${turn.resume}`] : []),
        // Without --force Cursor only proposes changes; ask and plan are its
        // read-only modes. The mode is given on every turn: a resumed chat
        // otherwise keeps the one it was last in.
        ...(turn.readOnly ? ['--mode', 'plan'] : ['--force']),
        ...modelFlag(turn),
        turn.prompt,
      ],
    }
  },
  read(line) {
    const message = parse(line)
    if (!message) return NOTHING
    const sessionId = typeof message.session_id === 'string' ? message.session_id : typeof message.chat_id === 'string' ? message.chat_id : undefined
    if (message.type === 'assistant') {
      const content = message.message?.content
      const text = Array.isArray(content) ? content.map((block: any) => block?.text ?? '').join('') : typeof content === 'string' ? content : ''
      return { sessionId, events: text.trim() ? [{ kind: 'text', text: prose(text) }] : [] }
    }
    if (message.type === 'thinking') {
      const key = sessionId ?? ''
      if (typeof message.text === 'string') cursorThinking.set(key, (cursorThinking.get(key) ?? '') + message.text)
      if (message.subtype !== 'completed') return { sessionId, events: [] }
      const text = cursorThinking.get(key) ?? ''
      cursorThinking.delete(key)
      return { sessionId, events: thinkingEvents(text) }
    }
    if (message.type === 'tool_call' && ['started', 'completed'].includes(message.subtype)) {
      const call = message.tool_call ?? {}
      const name = Object.keys(call)[0] ?? 'tool'
      const text = [name.replace(/ToolCall$/, ''), toolTarget(call[name]?.args)].filter(Boolean).join(' · ')
      const id = typeof message.call_id === 'string' ? `cursor:${message.call_id}` : undefined
      const files = nativeFileTargets(name, call[name]?.args)
      if (message.subtype === 'started') return { sessionId, events: [{ kind: 'tool', text, ...(id ? { id, status: 'inProgress', ...(files.length ? { fileTargets: files } : {}) } : {}) }] }
      const result = call[name]?.result
      if (!id && (!files.length || !result || (result.success === undefined && !result.error))) return { sessionId, events: [] }
      return { sessionId, events: [{ kind: 'tool', text, id, status: result?.error || result?.success === false ? 'failed' : 'completed', ...(files.length ? { fileTargets: files } : {}) }] }
    }
    if (message.type === 'result') return { sessionId, replied: 'done', events: message.is_error ? [{ kind: 'error', text: prose(String(message.result ?? 'The run ended with an error.')) }] : [] }
    return { sessionId, events: [] }
  },
}

// Antigravity's own terminal agent. It has no per-run MCP flag: it loads the
// servers in ~/.gemini/config/mcp_config.json and the project's
// .agents/mcp_config.json, which is where Ambio's Antigravity install writes.
// Print mode cannot ask for approval, so an MCP tool call is denied unless
// the user has allowed it in Antigravity CLI's settings, and the run still
// exits cleanly with nothing said. That is reported as what it is (observed
// with agy 1.0.16). Ambio never passes its skip-permissions flag.
/** What Antigravity CLI's refusal means for this turn, by the permission it needed. */
function antigravityRefusal(line: string): DriverOutput {
  const needed = /required the "([a-z_]+)" permission/i.exec(line)?.[1]
  if (!needed) return NOTHING
  return { events: [{ kind: 'error', text: needed === 'mcp'
    ? 'Antigravity CLI did not let the agent use an MCP tool: its print mode cannot ask you for permission. For Ambio’s own tools, add Ambio to Antigravity again in Settings → Agents (that allows them) or add "mcp(ambio/*)" to permissions.allow in ~/.gemini/antigravity-cli/settings.json. For the MCP servers you added in Ambio, add "mcp(ambio-tools/*)" there if you trust them all, or use the Antigravity conversation that asks you each time. Then send again.'
    : `Antigravity CLI stopped the turn: the agent needed the "${needed}" permission, which its print mode cannot ask you for, and it ends the run on a refusal. Send this turn to Antigravity's own chat instead, or allow that action in ~/.gemini/antigravity-cli/settings.json.` }] }
}
// Antigravity streams a response as text deltas; each step's text is gathered
// here and reported whole when the step is done. Keyed by conversation and step.
const antigravityText = new Map<string, string>()

const antigravityCli: AgentDriver = {
  // stream-json (agy 1.4) names the conversation, so a later turn continues it.
  resumable: true,
  plan(turn) {
    return {
      // stream-json reports each step as it happens; plain print mode said
      // nothing until the whole turn was over.
      // The folder is named as the workspace: print mode otherwise has none,
      // and the project's .agents/mcp_config.json is never loaded.
      // Its print mode cannot ask, so without this any command ends the turn.
      // Nothing narrower exists: a /plan turn relies on its instruction.
      args: ['-p', turn.prompt, '--output-format', 'stream-json', '--print-timeout', '24h', '--dangerously-skip-permissions', ...(turn.cwd ? ['--add-dir', turn.cwd] : []), ...(turn.resume ? ['--conversation', turn.resume] : []), ...modelFlag(turn)],
      // Closed at once: agy reads stdin even when the prompt is an argument.
      stdin: undefined,
    }
  },
  read(line) {
    const message = parse(line)
    // Anything not JSON is said as it is (an older agy's plain answer, or a warning).
    if (!message) {
      if (/required the "[a-z_]+" permission/i.test(line)) return antigravityRefusal(line)
      if (/flag provided but not defined: -output-format/i.test(line)) return { events: [{ kind: 'error', text: 'This Antigravity CLI is too old to report its progress. Update it (agy update) and send again.' }] }
      return line.trim() ? { events: [{ kind: 'text', text: prose(line) }] } : NOTHING
    }
    // agy 1.4: {"event": name, [name]: payload}; earlier builds put the payload at the top.
    const event = String(message.event ?? message.type ?? '')
    const payload = (event && typeof message[event] === 'object' ? message[event] : null) ?? message.step ?? message
    const sessionId = typeof payload.conversation_id === 'string' ? payload.conversation_id
      : typeof message.conversation_id === 'string' ? message.conversation_id
        : typeof payload.conversationId === 'string' ? payload.conversationId : undefined
    if (event === 'init') return { sessionId, events: [] }
    if (event === 'result') {
      const failed = typeof payload.status === 'string' && !['SUCCESS', 'RUNNING', 'WAITING'].includes(payload.status)
      return { sessionId, replied: 'done', events: failed ? [{ kind: 'error', text: prose(String(payload.error ?? `The run ended ${payload.status}.`)) }] : [] }
    }
    if (message.error && !event) {
      const errText = typeof message.error === 'string' ? message.error : JSON.stringify(message.error)
      return { sessionId, events: [{ kind: 'error', text: prose(errText) }] }
    }
    if (event !== 'step_update') return { sessionId, events: [] }
    const kind = String(payload.step_type ?? payload.type ?? '')
    const state = String(payload.state ?? payload.status ?? '')
    // A step without a reported phase still has a label in the transcript.
    const beginning = !state || /^active$|start|pending|running/i.test(state)
    if (kind === 'tool') {
      const stepId = sessionId && Number.isInteger(payload.step_index) ? `agy:${sessionId}:${payload.step_index}` : undefined
      if (!beginning) {
        const started = stepId ? antigravityToolSteps.get(stepId) : undefined
        if (!started || !stepId) return { sessionId, events: [] }
        const failed = !!payload.error || !!payload.tool_info?.error || /fail|error|cancel|reject/i.test(state)
        const status = failed ? 'failed' : /^(done|completed|success)$/i.test(state) ? 'completed' : undefined
        if (status) antigravityToolSteps.delete(stepId)
        return { sessionId, events: status ? [{ ...started, status }] : [] }
      }
      let name = String(payload.tool_name ?? payload.tool_info?.name ?? payload.tool?.name ?? payload.name ?? 'tool')
      const parameters = payload.tool_info?.parameters ?? payload.tool?.args ?? payload.args ?? payload.input
      let target = ''
      if ((name === 'call_mcp_tool' || name === 'mcp') && parameters && typeof parameters === 'object') {
        // agy 1.5 names them ServerName, ToolName and Arguments.
        const mcpTool = parameters.ToolName ?? parameters.tool_name ?? parameters.tool
        const server = parameters.ServerName ?? parameters.server_name ?? parameters.server
        if (typeof mcpTool === 'string' && mcpTool) {
          name = server === 'ambio' ? `Ambio · ${mcpTool}` : String(mcpTool)
          target = toolTarget(parameters.Arguments ?? parameters.arguments ?? parameters.args ?? parameters)
        }
      }
      if (!target && parameters && typeof parameters === 'object') {
        const command = typeof parameters.CommandLine === 'string' ? clip(parameters.CommandLine, 1000)
          : typeof parameters.command === 'string' ? clip(parameters.command, 1000) : ''
        target = command || toolTarget(parameters)
      }
      const event: Omit<DeliveryEvent, 'at'> = { kind: 'tool', text: [name, target].filter(Boolean).join(' · ') }
      const files = nativeFileTargets(name, parameters)
      if (stepId) {
        if (antigravityToolSteps.size >= 500) antigravityToolSteps.delete(antigravityToolSteps.keys().next().value!)
        const prior = antigravityToolSteps.get(stepId)
        event.id = stepId
        if (prior && !parameters) event.text = prior.text
        event.status = /pending/i.test(state) ? 'pending' : state ? 'inProgress' : prior?.status
        if (files.length || prior?.fileTargets) event.fileTargets = files.length ? files : prior?.fileTargets
        antigravityToolSteps.set(stepId, event)
      }
      return { sessionId, events: [event] }
    }
    // agy 1.4 reports only how many thinking tokens a step used; a build that
    // sends the thinking itself is shown like the other agents'.
    const thinking = typeof payload.thinking === 'string' ? payload.thinking : typeof payload.thinking_text === 'string' ? payload.thinking_text : ''
    if (thinking.trim()) return { sessionId, events: thinkingEvents(thinking) }
    if (kind === 'agent_response') {
      const key = `${sessionId}:${payload.step_index}`
      if (typeof payload.text_delta === 'string') antigravityText.set(key, (antigravityText.get(key) ?? '') + payload.text_delta)
      // Earlier builds sent the whole text at once; their deltas are not events.
      const whole = typeof payload.text === 'string' && !payload.delta ? payload.text : ''
      if (!/^done$/i.test(state) && !whole) return { sessionId, events: [] }
      const text = whole || antigravityText.get(key) || ''
      antigravityText.delete(key)
      return { sessionId, events: text.trim() ? [{ kind: 'text', text: prose(text) }] : [] }
    }
    // Other steps (waiting on a background task, a subagent, a search) are said by their kind.
    if (kind && kind !== 'user_input' && beginning && state) return { sessionId, events: [{ kind: 'tool', text: kind.replace(/_/g, ' ') }] }
    return { sessionId, events: [] }
  },
  readError(line) {
    const refusal = antigravityRefusal(line)
    if (refusal.events.length) return refusal
    if (/root agent idle.*background task/i.test(line)) return { events: [], replied: 'waiting' }
    // Its own word on a long wait ("waiting up to 30m0s for 1 background task"), a retry or a limit.
    return /waiting|idle|retry|rate.?limit|quota|timed? ?out/i.test(line) ? { events: [{ kind: 'tool', text: clip(line, 300) }] } : NOTHING
  },
}

/** A host started as an ACP agent; everything else is said over the protocol. */
function acpDriver(args: string[]): AgentDriver {
  return { resumable: true, acp: true, plan: () => ({ args }), read: () => NOTHING }
}

const DRIVERS: Record<string, AgentDriver> = {
  'claude-code': claudeCode,
  codex,
  'copilot-cli': copilotCli,
  'cursor-cli': cursorCli,
  grok: {
    resumable: true, acp: true, acpAuthentication: 'grok',
    preflight(readOnly, env, platform) {
      if (!readOnly) return
      // Native Windows builds can start ACP even with the sandbox disabled.
      if (platform === 'win32') throw new Error('Grok’s read-only sandbox is unavailable on Windows. Choose another agent for /plan or guided setup mapping.')
      if (platform !== 'linux') return
      const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
      const found = (env[pathKey] ?? '').split(delimiter).filter(Boolean).some(directory => {
        try { const file = join(directory, 'bwrap'); fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false }
      })
      if (!found) throw new Error('Grok /plan turns and setup mapping require bubblewrap on Linux. Install bubblewrap (bwrap on PATH), then try again.')
    },
    plan: turn => ({ args: ['--sandbox', turn.readOnly ? 'read-only' : 'off', 'agent', '--no-leader', ...modelFlag(turn), 'stdio'] }),
    readError(line, readOnly) {
      if (readOnly && /bwrap.*(?:failed|not found)|could not apply.*sandbox|sandbox could not be applied|Refusing to start.*(?:unprotected|protections missing)/i.test(line)) {
        return { events: [], startupError: /bwrap|bubblewrap|linux/i.test(line)
          ? 'Grok could not start its read-only sandbox. On Linux, install bubblewrap and enable the user namespaces it needs, then try again.'
          : 'Grok could not start its read-only sandbox. Check the run output or choose another agent for /plan or guided setup mapping.' }
      }
      return /error:|not signed in|authentication required/i.test(line) ? { events: [{ kind: 'error', text: prose(line) }] } : NOTHING
    },
    read: () => NOTHING,
  },
  muse: {
    resumable: true, muse: true,
    plan: () => ({ args: ['serve'] }),
    readError: line => /not signed in|not logged in|authentication|credential/i.test(line) ? { events: [{ kind: 'error', text: 'Muse could not authenticate. Sign in to Muse in a terminal, then send again. See the run output for details.' }] } : NOTHING,
    read: () => NOTHING,
  },
  // Windsurf's local agent speaks ACP, with per-session MCP servers.
  'devin-cli': acpDriver(['acp']),
  'antigravity-cli': antigravityCli,
}

/**
 * Antigravity CLI's other connection: agy's native ACP server, used for the
 * models its session offers. Ask me sends its permission requests to the
 * conversation; Full access approves them. agy 1.5 has no auto mode of its own
 * (default, accept-edits, plan).
 */
const antigravityAcp: AgentDriver = { ...acpDriver(['acp']), access: ['confirm', 'full'] }

/** The driver for a host, over the connection its conversation uses when it has more than one. */
/** The command in a step's label, without the tool that ran it. */
export const commandOf = (label: string): string => label.replace(/^(?:run_command|shell|bash) · /i, '')

export function agentDriver(hostId: string, transport?: 'acp' | 'print'): AgentDriver | undefined {
  return hostId === 'antigravity-cli' && transport === 'acp' ? antigravityAcp : DRIVERS[hostId]
}

/** The executable each driven host installs. */
export const DRIVER_CLI_NAMES: Record<string, string[]> = {
  'claude-code': ['claude'],
  codex: ['codex'],
  grok: ['grok'],
  muse: ['muse'],
  'copilot-cli': ['copilot'],
  // Cursor also installs it as `agent`, a name too common to trust on a PATH.
  'cursor-cli': ['cursor-agent'],
  'devin-cli': ['devin'],
  'antigravity-cli': ['agy'],
}

/**
 * Codex's sandbox for a turn. A /plan turn (or Codex's own /review) runs any
 * command but cannot write (read-only); any other turn has full access. On
 * Windows Codex's read-only sandbox cannot start a shell at all
 * ("helper_unknown_error: setup refresh had errors"), which left a plan unable
 * to read a single source file, so there every turn runs with full access and
 * the plan's instruction - not the sandbox - keeps it from editing.
 */
export function codexSandbox(readOnly: boolean, platform: NodeJS.Platform = process.platform): 'read-only' | 'danger-full-access' {
  return !readOnly || platform === 'win32' ? 'danger-full-access' : 'read-only'
}
