import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import { delimiter, join } from 'node:path'
import type { DeliveryEvent, DeliveryUsage } from '../src/shared/agentDelivery.ts'
import type { AgentAccess, MappingBinding } from '../src/shared/agentDelivery.ts'
import { followCodexTranscript } from './codexTranscript.ts'
import { attachedImagesNote, inlineImage } from './attachments.ts'
import type { Attachment } from '../src/shared/attachments.ts'
import { commandLine, type CommandCall } from '../src/shared/agentCommands.ts'
import { TOOLS_SERVER_NAME } from '../src/shared/toolServers.ts'
import { commandReadTargets, nativeFileTargets, patchFileTargets } from './agentFileTargets.ts'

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

export type TurnMode = 'ask' | 'propose' | 'build'

export interface DriverLauncher { command: string; args: string[]; bundledNode?: boolean }

export interface DriverTurn {
  hostId: string
  /** The turn's request ID, so the run's questions land on that turn. */
  messageId?: string
  /** The project folder the run starts in. */
  cwd?: string
  mode: TurnMode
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
  /** How much the agent may do without asking, for a driver that offers levels (AgentDriver.access). */
  access?: AgentAccess
  /** What the person attached from outside the map; a driver that takes images inline sends them with the turn. */
  attachments?: Attachment[]
  /** One of the agent's own commands, run before Ambio's request. */
  command?: CommandCall
}

/** The usual flag for choosing a model, for hosts that take one. */
const modelFlag = (turn: DriverTurn): string[] => turn.model ? ['--model', turn.model] : []

export interface DriverPlan {
  args: string[]
  /** Sent to a streaming host once its first turn ends: the request that follows a command the person ran. */
  followUp?: string
  /** Written to the process's stdin, for hosts that read the prompt there. */
  stdin?: string
  /** A session ID Ambio chose, for hosts that let the caller name the session. */
  sessionId?: string
}

/** What one line of a host's output means. */
export interface DriverOutput {
  sessionId?: string
  events: Array<Omit<DeliveryEvent, 'at'>>
  /** The turn is over: a host that reads a stream (AgentDriver.stream) is then sent nothing more. */
  ended?: boolean
  /** The host has taken in the message Ambio sent with this ID. */
  delivered?: string
  /** More of the text the agent is writing, before its message is complete. */
  partial?: string
  /** What this turn used, as the host reports it at the end. */
  usage?: DeliveryUsage
}

/**
 * A host that keeps reading its stdin while a turn runs. The prompt is the
 * first line; more messages can join the running turn, and the turn can be
 * interrupted without killing the process, which keeps its session whole.
 */
export interface DriverStream {
  /** One line that sends the agent a message; the host acknowledges `id` (DriverOutput.delivered). */
  message(text: string, id: string): string
  /** One line that asks the running turn to stop. */
  interrupt(): string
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
  /** The host reads its turn as a stream on stdin, kept open until read() says the turn has ended. */
  stream?: DriverStream
  /** The access levels this host can be run at (DriverTurn.access); unset is full access only. */
  access?: AgentAccess[]
  /** Check local prerequisites before spawning, without widening permissions. */
  preflight?(mode: TurnMode, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): void
  plan(turn: DriverTurn): DriverPlan
  read(line: string): DriverOutput
  /** What a line of the host's error output means, for hosts that explain a failed turn there. */
  readError?(line: string): DriverOutput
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
 * The Ambio MCP server's environment for one turn. The run message id exposes
 * a host permission hook, not ordinary turn identity, so only Claude Code gets
 * it - except on a mapping turn, where it binds the attempt to its request and
 * travels with the attempt's scoped credential (the server then withholds the
 * permission hook).
 */
export function mcpEnvironment(hostId: string, workspaceId: string, messageId?: string, mapping?: MappingBinding): Record<string, string> {
  return {
    AMBIO_WORKSPACE_ID: workspaceId,
    ...((hostId === 'claude-code' || mapping) && messageId ? { AMBIO_RUN_MESSAGE_ID: messageId } : {}),
    ...(mapping ? { AMBIO_MAPPING_ATTEMPT: mapping.attempt.id, AMBIO_API_TOKEN: mapping.token } : {}),
  }
}

function mcpServer(turn: DriverTurn) {
  return {
    command: turn.mcp.command, args: [...turn.mcp.args, `--ambio-host=${turn.hostId}`],
    env: mcpEnvironment(turn.hostId, turn.workspaceId, turn.messageId, turn.mapping),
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
// their keyboard to approve a step, and a refused step ends the turn. A build
// runs unrestricted. Ask and Propose may run any command (searching, listing,
// tests) but have their file-editing tools switched off where the agent can
// do that; the turn's contract tells them not to change anything. Each
// destination's guide says what this means for it. Claude Code also runs at
// the access level the user chooses (claudePermissions); full access is its
// default too.

// Claude Code reads stream-json on stdin (Claude Code 2.1): a message sent
// while a turn runs joins that turn, each message is echoed back with its
// uuid once taken in (--replay-user-messages), and an interrupt ends the turn
// with the session intact. Closing stdin lets it finish what it was sent and exit.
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

const claudeStream: DriverStream & { opening: (text: string, id: string, attachments?: Attachment[]) => string } = {
  message: (text, id) => JSON.stringify({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: '', uuid: id }),
  // The opening message carries attached images as image blocks (Claude Code
  // 2.1 stream-json); one too large or of a kind it cannot read stays a path.
  opening: (text, id, attachments = []) => {
    const images = attachments.filter(item => item.kind === 'image').flatMap(item => { const image = inlineImage(item.path); return image ? [image] : [] })
    if (!images.length) return claudeStream.message(text, id)
    const content = [
      { type: 'text', text: text + attachedImagesNote(images.length) },
      ...images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } })),
    ]
    return JSON.stringify({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, session_id: '', uuid: id })
  },
  interrupt: () => JSON.stringify({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } }),
}

/**
 * The turn's access level as Claude Code's own permission mode. Below full
 * access, what Claude would ask is asked in the conversation: Ambio's server
 * answers Claude's permission prompts (approve_action, the archd permission
 * desk). Headless, Claude 2.1.198 asks for edits and commands in `default`,
 * for commands in `acceptEdits`, and in `auto` runs ordinary steps itself and
 * refuses those its classifier flags. At full access the prompt tool is still
 * named, for Claude's questions: AskUserQuestion is offered only with one, and
 * goes to it in every mode, while nothing else does in `bypassPermissions`
 * (both seen with 2.1.198). A mapping turn is always full access, asks
 * nothing, and its server offers no approve_action.
 */
function claudePermissions(turn: DriverTurn): string[] {
  const mode = turn.mapping ? 'bypassPermissions'
    : turn.access === 'ask' ? 'default' : turn.access === 'edits' ? 'acceptEdits' : turn.access === 'auto' ? 'auto' : 'bypassPermissions'
  const asks = !turn.mapping && (mode !== 'bypassPermissions' || !!turn.messageId)
  // Ambio's own tools only read and record the work; they never ask.
  return ['--permission-mode', mode, ...(asks ? ['--permission-prompt-tool', 'mcp__ambio__approve_action', '--allowedTools', 'mcp__ambio'] : [])]
}

const claudeCode: AgentDriver = {
  resumable: true,
  sessionTitle: (sessionId, env) => claudeSessionTitle(sessionId, env),
  stream: claudeStream,
  access: ['ask', 'edits', 'auto', 'full'],
  plan(turn) {
    // The session is named up front, so a turn that is stopped before it
    // prints anything can still be continued.
    const sessionId = turn.resume ? undefined : randomUUID()
    const building = turn.mode === 'build'
    return {
      sessionId,
      // A command the person called runs first (Claude Code reads "/name args"
      // only at the start of a message); Ambio's request follows once it ends.
      ...(turn.command
        ? { stdin: `${claudeStream.message(commandLine(turn.command), randomUUID())}\n`, followUp: `${claudeStream.opening(turn.prompt, randomUUID(), turn.attachments)}\n` }
        : { stdin: `${claudeStream.opening(turn.prompt, randomUUID(), turn.attachments)}\n` }),
      args: [
        '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--replay-user-messages',
        ...(turn.resume ? ['--resume', turn.resume] : ['--session-id', sessionId!]),
        // Text arrives as it is written (stream_event deltas), as well as whole.
        '--include-partial-messages',
        ...modelFlag(turn),
        // Claude Code steps a level the model lacks down to the highest it has.
        ...(turn.effort ? ['--effort', turn.effort] : []),
        ...claudePermissions(turn),
        // The user's own MCP servers load beside Ambio's, which is named here
        // and so wins over an "ambio" entry in their settings (Claude Code
        // 2.1.198). A mapping turn holds a scoped credential and uses only Ambio.
        ...(turn.mapping ? ['--strict-mcp-config'] : []),
        '--mcp-config', JSON.stringify({ mcpServers: mcpServers(turn) }),
        // A question or a proposal loses the tools that write files, at every
        // level (deny rules hold even when bypassing).
        ...(building ? [] : ['--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit']),
      ],
    }
  },
  read(line) {
    const message = parse(line)
    if (!message) return NOTHING
    const sessionId = typeof message.session_id === 'string' ? message.session_id : undefined
    if (message.type === 'user' && message.isReplay && typeof message.uuid === 'string') return { sessionId, delivered: message.uuid, events: [] }
    // A tool's result comes back as a user message; it completes its call's item.
    if (message.type === 'user' && Array.isArray(message.message?.content)) {
      return { sessionId, events: message.message.content.flatMap((block: any) => block?.type === 'tool_result' ? [claudeToolResult(block, message.tool_use_result)].filter(event => !!event) : []) }
    }
    // The main agent's text as it is written; the whole message follows as `assistant`.
    if (message.type === 'stream_event') {
      const event = message.event
      return !message.parent_tool_use_id && event?.type === 'content_block_delta' && event.delta?.type === 'text_delta' && typeof event.delta.text === 'string'
        ? { sessionId, partial: event.delta.text, events: [] } : { sessionId, events: [] }
    }
    if (message.type === 'assistant' && Array.isArray(message.message?.content)) {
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
    if (message.type === 'result') return { sessionId, ended: true, ...(claudeUsage(message.usage) ? { usage: claudeUsage(message.usage) } : {}), events: message.is_error ? [{ kind: 'error', text: prose(String(message.result || message.subtype || 'The run ended with an error.')) }] : [] }
    return { sessionId, events: [] }
  },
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
const antigravityFileSteps = new Map<string, Omit<DeliveryEvent, 'at'>>()

const codex: AgentDriver = {
  resumable: true,
  // Native App Server only; exec conversations keep full access (main.ts refuses the rest).
  // Candidates; main filters Auto using the initialized server's qualified version.
  access: ['ask', 'auto', 'full'],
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
      ...(turn.messageId ? ['-c', `mcp_servers.ambio.env.AMBIO_RUN_MESSAGE_ID=${JSON.stringify(turn.messageId)}`] : []),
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
          ? ['-c', `sandbox_mode=${JSON.stringify(codexSandbox(turn.mode))}`]
          : ['--sandbox', codexSandbox(turn.mode)]),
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
    if (message.type === 'turn.failed' || message.type === 'error') return { events: [{ kind: 'error', text: prose(String(message.error?.message ?? message.message ?? 'The turn failed.')) }] }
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
    if (item.type === 'mcp_tool_call' && !finished) return { events: [{ kind: 'tool', text: `${item.server === 'ambio' ? 'Ambio' : item.server ?? 'MCP'} · ${item.tool ?? 'tool'}` }] }
    if (item.type === 'file_change' && finished && Array.isArray(item.changes)) return { events: [{ kind: 'tool', text: `Edit · ${clip(item.changes.map((change: any) => change?.path).filter(Boolean).join(', '), 1000)}`, ...(item.status ? { status: item.status } : {}), fileTargets: patchFileTargets(item.changes) }] }
    return NOTHING
  },
  // In code mode a script that only works on data in memory prints nothing on
  // --json; its session transcript records it (codexTranscript.ts).
  follow: session => followCodexTranscript(session),
}

/** Copilot CLI: everything for a build; every tool but writing files otherwise. */
const copilotAccess = (turn: DriverTurn): string[] => turn.mode === 'build'
  ? ['--yolo']
  : ['--allow-all-tools', '--allow-all-paths', '--allow-all-urls', '--deny-tool', 'write']

/** Image types Copilot's --attachment takes (docs.github.com, Copilot CLI overview). */
const COPILOT_IMAGE = /\.(png|jpe?g|gif|webp|heic|heif)$/i
/** Attached images for Copilot's print mode; ACP turns get them from acpPrompt. */
const copilotImages = (turn: DriverTurn) => (turn.attachments ?? []).filter(item => item.kind === 'image' && COPILOT_IMAGE.test(item.path))

const copilotCli: AgentDriver = {
  // Copilot's print mode does not report the session it ran in. Its ACP
  // server (a public preview) keeps sessions, so that is tried first and
  // print mode is what a turn falls back to.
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
        '--no-ask-user',
      ],
    }
  },
  read(line) {
    return line.trim() ? { events: [{ kind: 'text', text: prose(line) }] } : NOTHING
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
        ...(turn.mode === 'build' ? ['--force'] : ['--mode', turn.mode === 'ask' ? 'ask' : 'plan']),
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
      if (!files.length || !result || (result.success === undefined && !result.error)) return { sessionId, events: [] }
      return { sessionId, events: [{ kind: 'tool', text, id, status: result.error || result.success === false ? 'failed' : 'completed', fileTargets: files }] }
    }
    if (message.type === 'result' && message.is_error) return { sessionId, events: [{ kind: 'error', text: prose(String(message.result ?? 'The run ended with an error.')) }] }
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
      // Nothing narrower exists: Ask and Propose rely on the turn's contract.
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
      return { sessionId, events: failed ? [{ kind: 'error', text: prose(String(payload.error ?? `The run ended ${payload.status}.`)) }] : [] }
    }
    if (message.error && !event) {
      const errText = typeof message.error === 'string' ? message.error : JSON.stringify(message.error)
      return { sessionId, events: [{ kind: 'error', text: prose(errText) }] }
    }
    if (event !== 'step_update') return { sessionId, events: [] }
    const kind = String(payload.step_type ?? payload.type ?? '')
    const state = String(payload.state ?? payload.status ?? '')
    // A step is reported once, when it begins (or when nothing says it has a state).
    const beginning = !state || /^active$|start|pending|running/i.test(state)
    if (kind === 'tool') {
      const stepId = sessionId && Number.isInteger(payload.step_index) ? `agy:${sessionId}:${payload.step_index}` : undefined
      if (!beginning) {
        const started = stepId ? antigravityFileSteps.get(stepId) : undefined
        if (!started || !stepId) return { sessionId, events: [] }
        antigravityFileSteps.delete(stepId)
        const failed = !!payload.error || !!payload.tool_info?.error || /fail|error|cancel|reject/i.test(state)
        const status = failed ? 'failed' : /^(done|completed|success)$/i.test(state) ? 'completed' : undefined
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
      if (stepId && files.length) {
        if (antigravityFileSteps.size >= 500) antigravityFileSteps.delete(antigravityFileSteps.keys().next().value!)
        event.id = stepId; event.status = 'inProgress'; event.fileTargets = files
        antigravityFileSteps.set(stepId, event)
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
    preflight(mode, env, platform) {
      if (platform !== 'linux' || mode === 'build') return
      const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'PATH'
      const found = (env[pathKey] ?? '').split(delimiter).filter(Boolean).some(directory => {
        try { const file = join(directory, 'bwrap'); fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile() } catch { return false }
      })
      if (!found) throw new Error('Grok Ask, Propose and setup mapping require bubblewrap on Linux. Install bubblewrap (bwrap on PATH), then try again. Ambio has kept the read-only sandbox enabled.')
    },
    plan: turn => ({ args: ['--sandbox', turn.mode === 'build' ? 'off' : 'read-only', 'agent', '--no-leader', ...modelFlag(turn), 'stdio'] }),
    readError: line => /bwrap.*(?:failed|not found)|could not apply.*sandbox|Refusing to start.*(?:unprotected|protections missing)/i.test(line)
      ? { events: [{ kind: 'error', text: 'Grok could not start its read-only sandbox. On Linux, install bubblewrap and enable the user namespaces it needs. Fix the sandbox setup, then try again; Ambio has kept read-only protection enabled.' }] }
      : /error:|not signed in|authentication required/i.test(line) ? { events: [{ kind: 'error', text: prose(line) }] } : NOTHING,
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
const antigravityAcp: AgentDriver = { ...acpDriver(['acp']), access: ['ask', 'full'] }

/** The driver for a host, over the connection its conversation uses when it has more than one. */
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
 * Codex's sandbox for a turn. A question or a proposal runs any command but
 * cannot write (read-only); a build has full access. On Windows Codex's
 * read-only sandbox cannot start a shell at all ("helper_unknown_error: setup
 * refresh had errors"), which left a question or a proposal unable to read a
 * single source file, so there every mode runs with full access and the turn's
 * instructions - not the sandbox - keep a question or proposal from editing.
 */
export function codexSandbox(mode: string | undefined, platform: NodeJS.Platform = process.platform): 'read-only' | 'danger-full-access' {
  return mode === 'build' || platform === 'win32' ? 'danger-full-access' : 'read-only'
}

export function turnMode(value: unknown): TurnMode {
  return value === 'ask' || value === 'propose' ? value : 'build'
}
