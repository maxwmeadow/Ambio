import type { NativeQuestion } from '../src/shared/agentQuestions.ts'
import { isSessionNews, sessionNewsHeads } from '../src/shared/agentSessions.ts'
import fs from 'node:fs'
import os from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { detectEditors } from './fileAccess.ts'
import { processStartIdentity, resolveNodeCommand } from './platformPaths.ts'
import { CLI_CLIENTS, MAPPING_DRAFT_GUIDANCE, agentName, currentClientId, type AgentAccess, type DeliveryEvent, type DeliveryHost, type DeliveryRun } from '../src/shared/agentDelivery.ts'
import { commandOf, ANTIGRAVITY_CLI_ENV, DRIVER_CLI_NAMES, PROSE_MAX, agentDriver, prose, type AgentDriver, type DriverOutput, type DriverPlan, type DriverTurn } from './agentDrivers.ts'
import { LineReader } from './lineReader.ts'
import { AcpClient, type AcpOutcome, type AcpTurn } from './acpClient.ts'
import { copilotSignInRequired } from './copilotHeadless.ts'
import { grokSignInRequired } from './grokHeadless.ts'
import { antigravityAcpSignInRequired, antigravitySignInError } from './antigravitySignIn.ts'
import { terminateAgentProcess } from './agentProcess.ts'
import { MuseClient, MuseError, type MuseTurn } from './museClient.ts'
import { CodexAppServer, CodexAuthError, type CodexAppServerTurn } from './codexAppServer.ts'
import { checkClaudeVersion, type AskPermission, type ClaudeSdkPlan, type ClaudeSdkStream } from './claudeAgentSdk.ts'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { daemonFetch, mappingAttemptState } from './daemonAuth.ts'
import type { DeliveryUsage, MappingBinding } from '../src/shared/agentDelivery.ts'
import { classifyFailure, failureFrom, mergeFailure, resetWords, type AgentFailure } from '../src/shared/agentFailure.ts'
import { liveFileStepPhase, type AgentFileStep, type AgentStepWork } from '../src/shared/agentFileActivity.ts'
import { stepWork } from '../src/shared/agentWork.ts'
import { scopedFileTargets } from './agentFileTargets.ts'
import { taskRunning } from '../src/shared/backgroundTasks.ts'
import { TurnMemory, undoTurnNote, type TurnNotes } from './clientMemory.ts'
import { compactionNote, type Compaction, type ContextReading } from '../src/shared/agentContext.ts'
import { cleanTitle, hideTitle, type ConversationTitleSource } from '../src/shared/conversationTitle.ts'

/** A name for a conversation, from its agent's reply or its agent's own app. */
export interface ConversationTitle {
  workspaceId: string
  threadId: string
  title: string
  source: ConversationTitleSource
}
import { TaskTracker, readClaudeTasks } from './backgroundTasks.ts'
import { TodoTracker } from './agentTodos.ts'
import { currentTodos } from '../src/shared/agentTodos.ts'
import { characters, MESSAGE_LIMIT } from '../src/shared/messageLimits.ts'
import type { Attachment } from '../src/shared/attachments.ts'
import type { CommandCall } from '../src/shared/agentCommands.ts'

export interface DeliveryLauncher { command: string; args: string[]; bundledNode?: boolean }
export interface DeliveryTarget extends DeliveryHost { launcher?: DeliveryLauncher }

export function deliveryLauncherEnvironment(launcher: DeliveryLauncher, base = process.env): NodeJS.ProcessEnv {
  const env = { ...base }
  // A GUI app's PATH may omit the directory of its resolved CLI or Node.
  const node = resolveNodeCommand()
  const pathKey = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = [dirname(launcher.command), ...(isAbsolute(node) ? [dirname(node)] : []), ...environmentPath(env).split(delimiter)].join(delimiter)
  if (env.AMBIO_AGENT_HOST === 'antigravity-cli') Object.assign(env, ANTIGRAVITY_CLI_ENV)
  if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
  else delete env.ELECTRON_RUN_AS_NODE
  return env
}
const CLI_NAMES = DRIVER_CLI_NAMES
// Where each CLI's npm package lives, and the entry script it had when Ambio
// first knew it. The package's own "bin" wins: Copilot CLI moved its entry
// from index.js to npm-loader.js (seen in 1.0.98).
const NPM_PACKAGES: Record<string, { name: string; bin: string; entry: string }> = {
  'claude-code': { name: '@anthropic-ai/claude-code', bin: 'claude', entry: 'cli.js' },
  codex: { name: '@openai/codex', bin: 'codex', entry: 'bin/codex.js' },
  'copilot-cli': { name: '@github/copilot', bin: 'copilot', entry: 'index.js' },
  grok: { name: '@xai-official/grok', bin: 'grok', entry: 'bin/grok-bootstrap.js' },
}

/**
 * The native program an npm-installed CLI's JS launcher would start, when its
 * platform package is installed. Ambio starts it directly: the launchers
 * (npm-loader.js, codex.js) start it with their own stdio inherited, and on
 * Windows that gives it a console of its own, which Windows Terminal shows as
 * an empty window.
 */
const NATIVE_TRIPLES: Record<string, string> = {
  'win32-x64': 'x86_64-pc-windows-msvc', 'win32-arm64': 'aarch64-pc-windows-msvc',
  'darwin-x64': 'x86_64-apple-darwin', 'darwin-arm64': 'aarch64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-musl', 'linux-arm64': 'aarch64-unknown-linux-musl',
}
function npmNative(hostId: string, packageDir: string, platform: NodeJS.Platform, arch = process.arch): string | undefined {
  const exe = (name: string) => platform === 'win32' ? `${name}.exe` : name
  const target = `${platform}-${arch}`
  // Installed inside the package, or hoisted beside it.
  const scopes = [join(packageDir, 'node_modules'), join(packageDir, '..', '..')]
  const candidates = hostId === 'grok' ? [join(packageDir, 'bin', exe('grok-native'))] : hostId === 'copilot-cli'
    ? scopes.map(scope => join(scope, '@github', `copilot-${target}`, exe('copilot')))
    : hostId === 'codex' && NATIVE_TRIPLES[target]
      ? [...scopes.map(scope => join(scope, '@openai', `codex-${target}`, 'vendor', NATIVE_TRIPLES[target], 'bin', exe('codex'))),
        join(packageDir, 'vendor', NATIVE_TRIPLES[target], 'bin', exe('codex'))]
      : []
  return candidates.find(candidate => { try { return fs.statSync(candidate).isFile() } catch { return false } })
}

/** The script an installed npm package runs for its command, if it is there. */
function npmEntry(packageDir: string, pkg: { bin: string; entry: string }, unreadable: string[] = []): string | undefined {
  try {
    const manifest = JSON.parse(fs.readFileSync(join(packageDir, 'package.json'), 'utf8')) as { bin?: string | Record<string, string> }
    const declared = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[pkg.bin]
    if (declared) {
      const script = join(packageDir, declared)
      if (fs.existsSync(script) && fs.statSync(script).isFile()) return script
    }
  } catch (error) {
    if (['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) unreadable.push(packageDir)
  }
  const legacy = join(packageDir, pkg.entry)
  try { return fs.statSync(legacy).isFile() ? legacy : undefined }
  catch (error) {
    if (['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) unreadable.push(packageDir)
    return undefined
  }
}

function environmentPath(env: NodeJS.ProcessEnv): string {
  const key = Object.keys(env).find(name => name.toLowerCase() === 'path')
  return key ? env[key] ?? '' : ''
}

function executable(file: string, unreadable: string[] = []): boolean {
  try { fs.accessSync(file, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK); return fs.statSync(file).isFile() }
  catch (error) {
    if (['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) unreadable.push(file)
    return false
  }
}

/** Grok Build 2.x takes over Cursor's own command: the name stays, and Grok answers. */
function runsGrok(file: string): boolean {
  try { return /^agent-host(?:[-.]|$)/i.test(basename(fs.realpathSync(file))) } catch { return false }
}

/** Cursor's Windows folder has scripts that start its newest version with the Node beside it, until they start Grok instead. */
function cursorOnWindows(folder: string): DeliveryLauncher | undefined {
  try {
    if (['cursor-agent.cmd', 'cursor-agent.ps1'].some(name => { try { return /agent-host/i.test(fs.readFileSync(join(folder, name), 'utf8')) } catch { return false } })) return undefined
    for (const version of fs.readdirSync(join(folder, 'versions')).sort().reverse()) {
      const command = join(folder, 'versions', version, 'node.exe'), entry = join(folder, 'versions', version, 'index.js')
      if (executable(command) && executable(entry)) return { command, args: [entry] }
    }
  } catch { /* not installed */ }
}

/** Resolve known CLIs, including native installs and npm's Windows JS entrypoints.
 * Never invoke a .cmd shim through a shell with a human-authored prompt. */
export function findDeliveryCli(hostId: string, env = process.env, platform = process.platform, home = os.homedir(), node = process.execPath, unreadable: string[] = []): DeliveryLauncher | undefined {
  const names = CLI_NAMES[hostId]
  if (!names) return undefined
  const dirs = [...environmentPath(env).split(delimiter).filter(Boolean), join(home, '.local', 'bin'), join(home, '.volta', 'bin'), join(home, '.asdf', 'shims'), '/opt/homebrew/bin', '/usr/local/bin']
  if (hostId === 'grok') dirs.push(join(env.GROK_HOME ?? join(home, '.grok'), 'bin'))
  for (const versions of [join(home, '.nvm', 'versions', 'node'), join(home, '.asdf', 'installs', 'nodejs')]) {
    try { dirs.push(...fs.readdirSync(versions).sort().reverse().map(version => join(versions, version, 'bin'))) } catch { /* manager not installed */ }
  }
  if (platform === 'win32') dirs.push(join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links'))
  if (hostId === 'antigravity-cli') dirs.push(join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'agy', 'bin'))
  for (const dir of dirs) {
    // Editor/desktop apps inject their private Codex into agent sessions' PATH.
    // Its presence does not establish a standalone CLI installation.
    if (hostId === 'codex' && /(?:[\\/]\.vscode(?:-insiders)?[\\/]extensions[\\/]openai\.chatgpt-|[\\/]OpenAI[\\/]Codex[\\/]bin[\\/])/i.test(`${dir}/`)) continue
    for (const name of names) {
      // A name that carries its own extension is that file on every platform.
      const command = join(dir, platform === 'win32' && !name.includes('.') ? `${name}.exe` : name)
      if (executable(command, unreadable) && !(hostId === 'cursor-cli' && runsGrok(command))) return { command, args: [] }
    }
  }
  if (hostId === 'cursor-cli' && platform === 'win32') return cursorOnWindows(join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'cursor-agent'))
  const pkg = NPM_PACKAGES[hostId]
  if (!pkg) return undefined
  const npmDirs = [...dirs.map(dir => join(dir, 'node_modules')), join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'npm', 'node_modules'), '/usr/local/lib/node_modules', '/opt/homebrew/lib/node_modules']
  for (const dir of npmDirs) {
    const script = npmEntry(join(dir, pkg.name), pkg, unreadable)
    if (!script) continue
    const native = npmNative(hostId, join(dir, pkg.name), platform as NodeJS.Platform)
    if (native) return { command: native, args: [] }
    // Grok's declared bin is a shell wrapper; its JS bootstrap is the Node entry.
    const entry = hostId === 'grok' ? join(dir, pkg.name, 'bin', 'grok-bootstrap.js') : script
    if (!fs.existsSync(entry)) continue
    return { command: node, args: [entry], bundledNode: true }
  }
  if (hostId === 'grok') {
    // Grok Build 2.x can be installed under this name alone. It is last because
    // it can be there while `grok` is still the version in use.
    const command = join(env.GROK_HOME ?? join(home, '.grok'), 'bin', platform === 'win32' ? 'agent-host.exe' : 'agent-host')
    if (executable(command, unreadable)) return { command, args: [] }
  }
  return undefined
}

/** All installed modalities remain visible, even when a host has no public chat API. */
export function deliveryTargets(hosts: { id: string; label: string }[], env = process.env, platform = process.platform, home = os.homedir(), overrides: Record<string, string> = {}): DeliveryTarget[] {
  const editors = detectEditors(env, platform, home)
  const editorId: Record<string, string[]> = { copilot: ['vscode'], cursor: ['cursor'], windsurf: ['windsurf'], jetbrains: ['intellij', 'webstorm', 'pycharm', 'goland'], zed: ['zed'] }
  // An editor's own terminal agent is a second way to reach the same host: it
  // can be started for a turn, where the editor's chat can only be pasted into.
  const catalog = [...hosts, ...CLI_CLIENTS.filter(client => !hosts.some(host => host.id === client.id))]
  return catalog.map(({ id, label }) => {
    const host = { id, label }
    if (CLI_NAMES[host.id]) {
      const selected = overrides[id]
      let launcher: DeliveryLauncher | undefined
      let discoveryError: string | undefined
      if (selected) {
        try { launcher = selectedDeliveryCli(id, selected, platform) }
        catch (error) { discoveryError = error instanceof Error ? error.message : String(error) }
      } else {
        const unreadable: string[] = []
        launcher = findDeliveryCli(host.id, env, platform, home, process.execPath, unreadable)
        if (!launcher && unreadable.length) discoveryError = `Some CLI locations could not be checked: ${[...new Set(unreadable)].slice(0, 3).join(', ')}. Locate the executable or correct access and rescan.`
      }
      return { ...host, route: 'run', available: !!launcher, launcher,
        ...(selected ? { executableOverride: selected } : {}),
        ...(launcher ? { executablePath: launcher.args[0] ?? launcher.command } : {}),
        ...(discoveryError ? { discoveryError } : {}),
        detail: discoveryError ?? (launcher ? 'CLI found, started by Ambio for each request. Sign in to this CLI before starting a run.' : 'CLI not found. Install it or locate its executable.'),
      } as DeliveryTarget
    }
    let launcher: DeliveryLauncher | undefined
    const editor = editors.find(item => editorId[host.id]?.includes(item.id))
    if (editor) launcher = { command: editor.command, args: [] }
    if (host.id === 'antigravity' && platform !== 'win32') {
      const command = [...(env.PATH ?? '').split(delimiter).filter(Boolean), '/usr/local/bin'].map(dir => join(dir, 'antigravity')).find(file => executable(file))
      if (command) launcher = { command, args: [] }
    }
    if (host.id === 'claude-desktop' && platform === 'darwin') {
      const app = ['/Applications/Claude.app', join(home, 'Applications', 'Claude.app')].find(file => fs.existsSync(file))
      if (app) launcher = { command: '/usr/bin/open', args: ['-a', app] }
    }
    return { ...host, route: launcher ? 'open' : 'copy', available: true, launcher, detail: launcher ? 'Copy the handoff and open this host. Paste it into the chat you choose.' : 'Copy the handoff, then paste it into this host’s chat. No supported launcher was found.' } as DeliveryTarget
  })
}

/** Resolve a human-selected file without passing prompts through a shell. */
export function selectedDeliveryCli(hostId: string, file: string, platform = process.platform, node = process.execPath): DeliveryLauncher {
  if (!CLI_NAMES[hostId]) throw new Error('This client has no runnable CLI.')
  try {
    if (!isAbsolute(file) || !fs.statSync(file).isFile()) throw new Error()
    fs.accessSync(file, /\.(?:[cm]?js|cmd|bat|ps1)$/i.test(file) ? fs.constants.R_OK : process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK)
  } catch { throw new Error('The selected CLI file is missing, inaccessible, or not executable. Locate it again.') }
  if (hostId === 'cursor-cli' && runsGrok(file)) throw new Error('This command now starts Grok Build. Choose Grok Build in the agent menu instead.')
  if (/\.(?:cmd|bat|ps1)$/i.test(file)) {
    const cursor = hostId === 'cursor-cli' ? cursorOnWindows(dirname(file)) : undefined
    if (cursor) return cursor
    const pkg = NPM_PACKAGES[hostId]
    const packageDir = pkg && join(dirname(file), 'node_modules', pkg.name)
    const script = pkg && packageDir && npmEntry(packageDir, pkg)
    if (script && packageDir) {
      const native = npmNative(hostId, packageDir, platform)
      return native ? { command: native, args: [] } : { command: node, args: [script], bundledNode: true }
    }
    throw new Error('This is a shell or installer shortcut. Choose the CLI executable or its installed npm entry script instead.')
  }
  if (/\.(?:[cm]?js)$/i.test(file)) return { command: node, args: [file], bundledNode: true }
  if (platform === 'win32' && !/\.exe$/i.test(file) && !CLI_NAMES[hostId].includes(basename(file))) throw new Error('Choose a Windows .exe or an installed npm CLI entry script.')
  return { command: file, args: [] }
}

/** How one turn is started in a host: its arguments, stdin and session. */
/** What a turn asks of its driver: everything about it but the four things every plan names. */
type PlanTurn = Partial<Omit<DriverTurn, 'hostId' | 'mcp' | 'workspaceId' | 'prompt'>>

export function deliveryPlan(hostId: string, mcp: DeliveryLauncher, workspaceId: string, prompt: string, turn: PlanTurn = {}): DriverPlan {
  const driver = agentDriver(hostId)
  if (!driver) throw new Error('This host has no direct delivery route.')
  // The turn goes over whole. Copied out field by field, it once left the
  // conversation behind, and its Ambio calls looked like another agent's.
  return driver.plan({ ...turn, hostId, mcp, workspaceId, prompt, readOnly: !!turn.readOnly })
}

export function deliveryArguments(hostId: string, mcp: DeliveryLauncher, workspaceId: string, prompt: string, turn: PlanTurn = {}): string[] {
  return deliveryPlan(hostId, mcp, workspaceId, prompt, turn).args
}

/**
 * A command line short enough to start. Some hosts take the prompt only as an
 * argument, and it is the only one that grows with what a person wrote. Windows
 * allows 32,767 characters for the whole line, quoting included, and Linux
 * 128 KiB for one argument; a longer prompt goes to `file` for the agent to read.
 */
export function fitArguments(args: string[], file: string, platform = process.platform): string[] {
  return args.map(arg => {
    const size = platform === 'win32' ? arg.length + (arg.match(/["\\]/g)?.length ?? 0) : Buffer.byteLength(arg)
    if (size <= (platform === 'win32' ? 24_000 : 100_000)) return arg
    fs.writeFileSync(file, arg, { mode: 0o600 })
    return `Read the whole file ${file} first. It holds the person's request, which was too long to pass here. Then do what it asks.`
  })
}

export interface RunInput {
  codex?: Pick<CodexAppServerTurn, 'resume' | 'model' | 'effort' | 'approval' | 'reviewer' | 'review' | 'compact' | 'images' | 'skill'>
  codexTransport?: DeliveryRun['codexTransport']
  command?: CommandCall
  onCommands?: AcpTurn['onCommands']
  /** Whether Grok Build remembers across conversations; unset leaves it to Grok's own settings. */
  grokMemory?: boolean
  workspaceId: string; messageId: string; hostId: string; rootPath: string; revision: string; launcher: DeliveryLauncher; args: string[]; prompt: string
  /** The conversation, when the request carries one. */
  threadId?: string
  /** The agent may not change files (DriverTurn.readOnly). */
  readOnly?: boolean
  /** Reads the host's output for its session and what it is doing. */
  driver?: AgentDriver
  /** The session Ambio named for this run, or the one it continues. */
  sessionId?: string; resumed?: boolean
  /** Written to stdin; undefined closes it without a prompt. */
  stdin?: string
  sdk?: ClaudeSdkPlan
  /** Started instead when a continued session will not start: the same turn, fresh. */
  fresh?: () => DriverPlan
  /** Run the turn as an Agent Client Protocol session with these MCP servers. */
  acp?: Pick<AcpTurn, 'mcpServers' | 'resume' | 'model' | 'thinking' | 'steering' | 'access' | 'freshPrompt' | 'attachments' | 'command'>
  transport?: 'acp' | 'print'
  model?: string
  thinking?: string
  /** The access level the person chose, recorded on the run for what reads it later (the host). */
  access?: AgentAccess
  muse?: Pick<MuseTurn, 'mcpServers' | 'resume' | 'model' | 'thinking' | 'steering' | 'approvalMode' | 'museAccess' | 'freshPrompt' | 'attachments' | 'command'>
  mapping?: MappingBinding
  /** The team this run belongs to (AGENT_TEAMS_PLAN): the lead's conversation or one of its tasks. */
  team?: DeliveryRun['team']
  /** Called once the turn is over, with how it ended and what the agent said:
   *  Ambio records the answer for the agent (DECISIONS 2026-11-16). */
  ended?: (run: DeliveryRun, events: DeliveryEvent[]) => Promise<void> | void
  /** The agent began this turn itself when a background task ended: it is followed, not prompted. */
  wake?: boolean
}

/** What one turn does with what its agent's process says. */
interface Turn {
  stdout(chunk: Buffer): void
  stderr(chunk: Buffer): void
  read(output: DriverOutput): void
  /** It wrote a line too long to read, which was left out. */
  unreadable(): void
  message(message: SDKMessage): { ended?: boolean; failed?: boolean }
  event(event: Omit<DeliveryEvent, 'at'>): void
  error(error: unknown): void
  context(reading: ContextReading): void
  /** The reply is over; true when the process stays for its background tasks. */
  over(): boolean
  closed(): void
  /** A tool of this turn is about to write a file. */
  editing(path: string): void
  /** The client loaded instruction files for it. */
  instructed(paths: string[]): void
  close(code: number | null, signal: NodeJS.Signals | null): void
  ask: AskPermission
}

interface Attempt { args: string[]; stdin?: string; sdk?: ClaudeSdkPlan; resumed: boolean; acp?: boolean }

/**
 * An agent's process. It usually serves one turn; with background tasks still
 * running it is held after the reply, and the conversation's next turn goes
 * on in it, so the tasks are neither cut off nor hidden from the agent.
 */
interface AgentSession {
  child: ChildProcess
  env: NodeJS.ProcessEnv
  /** The turn it works on, or worked on last. */
  run: DeliveryRun
  input: RunInput
  /** What it was started with, which a later turn cannot change. */
  launched: { args: string[]; readOnly: boolean; sdk?: ClaudeSdkPlan }
  tasks: TaskTracker
  todos: TodoTracker
  /** The runs whose steps started the tasks, by step. */
  steps: Map<string, DeliveryRun>
  turn?: Turn
  protocol?: CodexAppServer | AcpClient | MuseClient
  sdk?: ClaudeSdkStream
  /** Its output, a line at a time. */
  lines: LineReader
  /** What the agent said by itself before its turn was there to take it. */
  early: Array<(turn: Turn) => void>
  waking: boolean
  /** Its input is closed: it takes no more messages, and leaves once it has nothing left to run. */
  closing: boolean
  /** Whether it says it is working, where it says (Claude's session_state_changed). */
  busy?: boolean
  exit?: { code: number | null; signal: NodeJS.Signals | null }
  exited: Promise<void>
  check?: ReturnType<typeof setTimeout>
}

/** How long a streaming host is given to end its own turn on Stop. */
const STREAM_STOP_GRACE = 5000
/** How often a held agent is asked about its tasks, where it does not say by itself. */
const TASK_POLL = 2000
/** How long a held agent with nothing left to run is given to speak before it is closed. */
const HELD_GRACE = 5000
/** How long an agent that has nothing left to do may take to exit after it is closed. */
const LEAVE_GRACE = 10000
/** How long a one-shot CLI may take to exit after its reply before that counts as background work. */
const EXIT_GRACE = 5000

/**
 * A turn that has ended takes no more answers: whatever it still has waiting
 * on the permission desk (a permission card, a question) is released as a
 * refusal and its card goes away. Codex and ACP turns also drop their own
 * waits, while this releases the pending cards in archd for every host.
 */
async function releaseTurnQuestions(run: DeliveryRun): Promise<void> {
  if (!run.messageId) return
  try {
    await daemonFetch(`${process.env.AMBIO_API_URL ?? 'http://127.0.0.1:7743'}/api/agent/permission/cancel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ workspaceId: run.workspaceId, messageId: run.messageId }),
    })
  } catch { /* no daemon, no questions; an unanswered one expires as a refusal anyway */ }
}

export function checkDeliveryMessage(message: { id?: string; workspaceId?: string; deliveryMode?: string; status?: string; leaseExpiresAt?: number }, workspaceId: string, messageId: string, now = Date.now()): void {
  if (message.id !== messageId || message.workspaceId !== workspaceId) throw new Error('This work order belongs to another project.')
  if (message.deliveryMode !== 'addressed' || !['queued', 'delivered'].includes(message.status ?? '')) throw new Error('This work order is closed or is not an addressed request.')
  if ((message.leaseExpiresAt ?? 0) > now) throw new Error('An agent already holds this request. Wait for its reply or stop that agent before handing it off again.')
}

/** Launch receipts are written before spawn. A retry after a crash never silently
 * executes the same request again. Ambio's claim on the request fences its reply. */
export class DeliveryRunner {
  private starting = new Map<string, DeliveryRun>()
  /** Turns waiting for their conversation's last process to leave, and how to give each up. */
  private queued = new Map<string, () => void>()
  private live = new Map<string, { child: ChildProcess; run: DeliveryRun; agent: AgentSession }>()
  /** Agents whose reply is over and whose background tasks are not, by their last run. */
  private held = new Map<string, AgentSession>()
  private acp = new Map<string, AcpClient | MuseClient>()
  private mappingContinuations = new Map<string, () => void>()
  /** Streaming hosts whose turn is still open to messages. */
  private streams = new Map<string, { send(id: ReturnType<typeof randomUUID>, text: string): Promise<void>; interrupt(): void; close(): void }>()
  private codex = new Map<string, CodexAppServer>()
  private directory: string
  private spawnProcess: typeof spawn
  private finished = new Map<string, Promise<void>>()
  private terminating = new Map<string, Promise<void>>()
  private recovering = new Map<string, Promise<void>>()
  private releaseQuestions: (run: DeliveryRun) => Promise<void>
  private onFileStep?: (step: AgentFileStep) => void
  private onTitle?: (title: ConversationTitle) => void
  private onSignInRequired?: (hostId: NonNullable<DeliveryEvent['signIn']>) => void
  private onRunUpdate?: (workspaceId: string, key: string) => void
  /** Told whenever a run's receipt or events change (the host core follows its own turns this way). */
  changed: (workspaceId: string, key: string) => void = () => {}
  /** Opens a turn for an agent that has begun one by itself: it must call start with `wake`. */
  onWake?: (run: DeliveryRun, input: RunInput) => Promise<void>
  /** Told when a conversation's own agent summarised it to make room. */
  onCompacted?: (run: DeliveryRun) => void
  /** Questions an agent asked with its client's own tool and does not wait for. False when they cannot be answered. */
  onAsked?: (run: DeliveryRun, questions: NativeQuestion[]) => boolean

  constructor(directory: string, spawnProcess: typeof spawn = spawn, releaseQuestions = releaseTurnQuestions,
    onFileStep?: (step: AgentFileStep) => void, onTitle?: (title: ConversationTitle) => void,
    onSignInRequired?: (hostId: NonNullable<DeliveryEvent['signIn']>) => void,
    onRunUpdate?: (workspaceId: string, key: string) => void) {
    this.directory = directory
    this.spawnProcess = spawnProcess
    this.releaseQuestions = releaseQuestions
    this.onFileStep = onFileStep
    this.onTitle = onTitle
    this.onSignInRequired = onSignInRequired
    this.onRunUpdate = onRunUpdate
  }

  private file(key: string): string { return join(this.directory, `${key}.json`) }
  private eventsFile(key: string): string { return join(this.directory, `${key}.events.jsonl`) }
  private promptFile(key: string): string { return join(this.directory, `${key}.prompt.md`) }
  private memoryFile(key: string): string { return join(this.directory, `${key}.memory.json`) }
  private sessionsFile(): string { return join(this.directory, 'sessions.json') }
  private sessions(): Record<string, string> {
    let value: unknown
    try { value = JSON.parse(fs.readFileSync(this.sessionsFile(), 'utf8')) } catch { return {} }
    if (!value || typeof value !== 'object') return {}
    // A session saved under a retired client continues under the one that replaced it.
    return Object.fromEntries(Object.entries(value).map(([key, session]) => {
      try {
        const [workspaceId, threadId, hostId] = JSON.parse(key) as [string, string, string]
        return [this.sessionKey(workspaceId, threadId, currentClientId(hostId)), session]
      } catch { return [key, session] }
    }))
  }
  private sessionKey(workspaceId: string, threadId: string, hostId: string): string { return JSON.stringify([workspaceId, threadId, hostId]) }
  /** The host session an earlier turn of this conversation ran in, if any. */
  session(workspaceId: string, threadId: string | undefined, hostId: string): string | undefined {
    return threadId ? this.sessions()[this.sessionKey(workspaceId, threadId, hostId)] : undefined
  }
  /** Legacy Codex conversations keep exec; new ones prefer native App Server. */
  codexTransport(workspaceId: string, threadId: string): DeliveryRun['codexTransport'] {
    const first = this.list(workspaceId).filter(run => run.threadId === threadId && run.hostId === 'codex').sort((a, b) => a.startedAt - b.startedAt)[0]
    return first ? first.codexTransport ?? 'exec' : undefined
  }
  /**
   * Sends a message into a running turn, for the hosts that take one (a
   * Claude Code stream, Codex App Server, an ACP agent that steers). It resolves once the agent
   * has taken the message in; until then the composer keeps the draft.
   */
  async steer(workspaceId: string, key: string, text: string): Promise<void> {
    const live = this.live.get(key)
    if (!live || live.run.workspaceId !== workspaceId || live.run.state !== 'running' || !live.run.canSteer) throw new Error('This run is not accepting input. Your draft is kept.')
    if (typeof text !== 'string' || !text.trim() || text.length > MESSAGE_LIMIT) throw new Error(`Enter a message of up to ${characters(MESSAGE_LIMIT)}.`)
    text = text.trim()
    const stream = this.streams.get(key)
    if (stream) return stream.send(randomUUID(), text)
    const codex = this.codex.get(key)
    if (codex) {
      return codex.steer(text, () => fs.appendFileSync(this.eventsFile(key), `${JSON.stringify({ at: Date.now(), kind: 'sent', text })}\n`))
    }
    const client = this.acp.get(key)
    if (!client) throw new Error('This run is not accepting input. Your draft is kept.')
    await client.steer(text)
  }
  /** Continue a paused prompt using the still-open agent and mapping draft. */
  async continueMapping(workspaceId: string, key: string): Promise<void> {
    const run = this.live.get(key)?.run
    const resume = this.mappingContinuations.get(key)
    if (!run?.mappingAttemptId || run.workspaceId !== workspaceId || !resume) throw new Error('This mapping session is no longer waiting for a continuation.')
    const attempt = await mappingAttemptState(workspaceId, run.mappingAttemptId)
    if (attempt.state !== 'mapping' || run.state !== 'running' || this.mappingContinuations.get(key) !== resume) {
      throw new Error('This mapping session is no longer waiting for a continuation.')
    }
    this.save({ ...run, mappingPaused: false })
    delete run.mappingPaused
    this.mappingContinuations.delete(key)
    resume()
  }
  private rememberSession(run: DeliveryRun): void {
    if (!run.threadId || !run.sessionId || run.mappingAttemptId) return
    const sessions = this.sessions()
    sessions[this.sessionKey(run.workspaceId, run.threadId, run.hostId)] = run.sessionId
    fs.writeFileSync(`${this.sessionsFile()}.tmp`, JSON.stringify(sessions), { mode: 0o600 })
    fs.renameSync(`${this.sessionsFile()}.tmp`, this.sessionsFile())
  }
  private forgetSession(run: DeliveryRun): void {
    if (!run.threadId) return
    const sessions = this.sessions()
    delete sessions[this.sessionKey(run.workspaceId, run.threadId, run.hostId)]
    try { fs.writeFileSync(this.sessionsFile(), JSON.stringify(sessions), { mode: 0o600 }) } catch { /* the next turn starts fresh either way */ }
  }
  /** What a run has said and done so far, oldest first. */
  events(workspaceId: string, key: string, after = 0): DeliveryEvent[] {
    if (!/^[a-f0-9]{64}$/.test(key)) return []
    try {
      const receipt = JSON.parse(fs.readFileSync(this.file(key), 'utf8')) as DeliveryRun
      if (receipt.workspaceId !== workspaceId) return []
      const events: DeliveryEvent[] = []
      const indices = new Map<string, number>()
      for (const line of fs.readFileSync(this.eventsFile(key), 'utf8').split('\n').filter(Boolean)) {
        try {
          const event = JSON.parse(line) as DeliveryEvent
          const index = event.id ? indices.get(event.id) : undefined
          if (index !== undefined) events[index] = event
          else { if (event.id) indices.set(event.id, events.length); events.push(event) }
        } catch { /* a partial last write is read next time */ }
      }
      return events.slice(Math.max(0, after))
    } catch { return [] }
  }
  private save(run: DeliveryRun): void {
    fs.writeFileSync(`${this.file(run.key)}.tmp`, JSON.stringify(run), { mode: 0o600 })
    fs.renameSync(`${this.file(run.key)}.tmp`, this.file(run.key))
    this.changed(run.workspaceId, run.key)
  }
  private savedRuns(): DeliveryRun[] {
    if (!fs.existsSync(this.directory)) return []
    return fs.readdirSync(this.directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).flatMap(name => {
      try {
        const saved = JSON.parse(fs.readFileSync(join(this.directory, name), 'utf8')) as DeliveryRun | null
        return saved ? [saved] : []
      } catch { return [] }
    })
  }
  private worked = new Set<string>()
  /** Whether this client has ever finished a turn here. */
  hasWorked(hostId: string): boolean {
    if (!this.worked.has(hostId) && this.savedRuns().some(run => run.hostId === hostId && run.state === 'completed')) this.worked.add(hostId)
    return this.worked.has(hostId)
  }
  hasActiveHost(hostId: string): boolean {
    if ([...this.starting.values()].some(run => run.hostId === hostId) ||
        [...this.live.values(), ...this.held.values()].some(({ run }) => run.hostId === hostId)) return true
    return this.savedRuns().some(run => {
      if (run.hostId !== hostId || !run.pid || !['starting', 'running', 'stopping'].includes(run.state)) return false
      try { process.kill(run.pid, 0); return true }
      catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
    })
  }
  list(workspaceId: string): DeliveryRun[] {
    return this.savedRuns().filter(saved => saved.workspaceId === workspaceId).map(saved => {
      // The Antigravity ACP agent was once a client of its own; its runs are Antigravity CLI's.
      let run = saved.hostId === 'antigravity-acp' ? { ...saved, hostId: currentClientId(saved.hostId) } : saved
      // Tasks end with the process that ran them.
      if (run.tasks?.some(taskRunning) && !this.live.has(run.key) && !this.held.has(run.key) && !this.starting.has(run.key) && !this.finished.has(run.key)) run = { ...run, tasksHold: undefined, tasks: run.tasks.map(task => taskRunning(task) ? { ...task, state: 'stopped' as const } : task) }
      if (['starting', 'running', 'stopping'].includes(run.state) && !this.live.has(run.key) && !this.starting.has(run.key) && !this.finished.has(run.key)) return { ...run, state: 'interrupted' as const, detail: 'Ambio restarted during this run. Check the agent and its output before handing off again.' }
      return run
    })
  }
  async recoverMappings(workspaceId: string): Promise<void> {
    await Promise.all(this.list(workspaceId).filter(run => run.mappingAttemptId && run.state === 'interrupted' && !this.live.has(run.key)).map(run => {
      const prior = this.recovering.get(run.key)
      if (prior) return prior
      const recover = (async () => {
        await mappingAttemptState(workspaceId, run.mappingAttemptId!, 'cancel')
        const identity = run.pid ? await processStartIdentity(run.pid) : ''
        if (identity === null || identity && (!run.processIdentity || identity !== run.processIdentity)) {
          // A changed identity proves the old process is gone. An unknown
          // identity cannot justify terminating this PID or opening Review.
          if (identity === null || !run.processIdentity) {
            run.detail = 'The previous mapping process could not be verified. Stop it before reviewing.'
            this.save(run); return
          }
        } else if (identity && run.pid) {
          await terminateAgentProcess(run.pid, true)
          for (let i = 0; i < 30; i++) {
            const current = await processStartIdentity(run.pid)
            if (current === '' || current && current !== identity) break
            if (i === 29) throw new Error('The previous mapping process has not stopped yet.')
            await new Promise(resolve => setTimeout(resolve, 100))
          }
        }
        const attempt = await mappingAttemptState(workspaceId, run.mappingAttemptId!, 'settle')
        run.state = attempt.state === 'submitted' ? 'completed' : 'stopped'
        run.detail = attempt.state === 'submitted' ? 'Mapping submitted. The previous agent session is closed.' : 'The interrupted mapping session is closed. Retry mapping.'
        this.save(run)
      })().finally(() => this.recovering.delete(run.key))
      this.recovering.set(run.key, recover)
      return recover
    }))
  }
  /** Ends what an Ambio that was cut off left running in the background. Only a process that is provably the same one. */
  async recoverTasks(): Promise<void> {
    for (const run of this.savedRuns()) {
      if (!run.tasks?.some(taskRunning) || this.live.has(run.key) || this.held.has(run.key) || ['starting', 'running', 'stopping'].includes(run.state)) continue
      if (run.pid && run.processIdentity && await processStartIdentity(run.pid) === run.processIdentity) await terminateAgentProcess(run.pid, true)
      const { tasksHold: _hold, ...saved } = run
      this.save({ ...saved, tasks: run.tasks.map(task => taskRunning(task) ? { ...task, state: 'stopped', endedAt: Date.now() } : task) })
    }
  }
  /** Moving or removing a project waits for the agents Ambio runs in it. */
  assertRootAvailable(rootPath: string): void {
    const root = fs.realpathSync(rootPath)
    if ([...this.starting.values()].some(run => run.rootPath === root) || [...this.live.values()].some(({ run }) => fs.realpathSync(run.rootPath) === root)) throw new Error('An agent is working in this project. Stop it or wait for it to finish first.')
    if ([...this.held.values()].some(({ run }) => fs.realpathSync(run.rootPath) === root)) throw new Error('An agent is still running background tasks in this project. Stop them or wait for them to finish first.')
    if (!fs.existsSync(this.directory)) return
    for (const file of fs.readdirSync(this.directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
      let run: DeliveryRun
      try { run = JSON.parse(fs.readFileSync(join(this.directory, file), 'utf8')) } catch { continue }
      if (!['starting', 'running', 'stopping'].includes(run.state) || !run.pid || !fs.existsSync(run.rootPath) || fs.realpathSync(run.rootPath) !== root) continue
      try { process.kill(run.pid, 0) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue }
      throw new Error('An earlier agent may still be running in this project. Check and stop it first.')
    }
  }
  start(input: RunInput): Promise<DeliveryRun> {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const key = createHash('sha256').update(JSON.stringify([input.workspaceId, input.messageId, input.revision])).digest('hex')
    const prior = this.list(input.workspaceId).find(run => run.key === key)
    if (prior && prior.state !== 'launch-failed') return Promise.resolve(prior)
    // Agents run side by side, in one folder or in their own worktrees
    // (DECISIONS 2026-11-24); only a process left over from before a restart
    // has to be dealt with first.
    const rootPath = fs.realpathSync(input.rootPath)
    for (const previous of this.list(input.workspaceId)) {
      if (previous.state !== 'interrupted' || !previous.pid) continue
      try { process.kill(previous.pid, 0) } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') continue }
      throw new Error('An earlier agent process may still be running after Ambio restarted. Stop that agent before launching another in this project.')
    }
    // What the conversation's last turn left in the window, until this one says.
    const earlier = input.resumed && input.threadId
      ? this.list(input.workspaceId).filter(item => item.threadId === input.threadId && item.hostId === input.hostId && item.context).sort((a, b) => b.startedAt - a.startedAt)[0]?.context : undefined
    const { compacting: _compacting, ...context } = earlier ?? {} as Partial<ContextReading>
    const run: DeliveryRun = {
      ...(earlier ? { context: context as ContextReading } : {}),
      ...(input.codexTransport ? { codexTransport: input.codexTransport } : {}),
      ...(input.command ? { command: input.command } : {}),
      ...(input.codex ? { codexApproval: input.codex.approval ?? 'never', canSteer: false } : {}),
      key, workspaceId: input.workspaceId, messageId: input.messageId, revision: input.revision, hostId: input.hostId, rootPath, state: 'starting', detail: 'Starting agent…', logPath: join(this.directory, `${key}.log`), startedAt: Date.now(),
      ...(input.threadId ? { threadId: input.threadId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}), ...(input.resumed ? { resumed: true } : {}),
      ...(input.mapping ? { mappingAttemptId: input.mapping.attempt.id } : {}),
      ...(input.transport ? { transport: input.transport } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.thinking ? { thinking: input.thinking } : {}),
      ...(input.access ? { access: input.access } : {}),
      ...(input.acp?.steering ? { canSteer: false } : {}),
      ...(input.team ? { team: input.team } : {}),
    }
    // Exclusive receipt also protects a second Electron process.
    if (!prior) {
      try { fs.writeFileSync(this.file(key), JSON.stringify(run), { flag: 'wx', mode: 0o600 }) }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('This work order already has a launch receipt. Refresh before trying again.'); throw error }
    } else this.save(run)
    fs.writeFileSync(run.logPath, '', { mode: 0o600 })
    fs.writeFileSync(this.eventsFile(key), '', { mode: 0o600 })
    // A session named before the run exists from its first line, so the next
    // turn can continue it even if this one is stopped early.
    if (!input.resumed) this.rememberSession(run)
    return new Promise(resolveRun => {
      let resolved = false
      const settle = () => { if (!resolved) { resolved = true; resolveRun({ ...run }) } }
      const fail = (error: Error) => {
        run.state = 'launch-failed'; run.detail = `Could not launch the agent: ${error.message}`
        // Why it did not start, for whoever shows the turn (turnPresentation.turnEnding).
        const failure = failureFrom(error.message)
        if (failure) run.failure = failure; else delete run.failure
        this.live.delete(key); this.save(run); settle()
      }
      // Without a plan from a driver, the prompt goes to stdin as it always has.
      const stdin = 'stdin' in input ? input.stdin : input.hostId === 'copilot-cli' ? undefined : input.prompt
      const attempt: Attempt = { args: input.args, stdin, sdk: input.sdk, resumed: !!input.resumed, acp: !!input.acp }
      const held = input.mapping || !input.threadId ? undefined : [...this.held.values()].find(({ run }) => run.workspaceId === input.workspaceId && run.threadId === input.threadId && run.hostId === input.hostId)
      if (held) void this.handOver(held, input, run, attempt, settle, fail)
      else if (input.wake) fail(new Error('The agent has closed its session.'))
      else this.launch(input, run, attempt, settle, fail)
    })
  }

  /** A turn in a conversation whose agent is still open for its background tasks. */
  private async handOver(agent: AgentSession, input: RunInput, run: DeliveryRun, attempt: Attempt, settle: () => void, fail: (error: Error) => void): Promise<void> {
    if (input.wake) {
      // It goes on under the rules of the turn it began in.
      this.launch({ ...input, readOnly: agent.input.readOnly }, run, attempt, settle, fail, agent)
      return
    }
    const label = CLI_CLIENTS.find(client => client.id === input.hostId)?.label ?? 'The agent'
    const refuse = (reason: string) => fail(new Error(reason))
    if (agent.waking) { refuse(`${label} has just begun a reply about a finished background task. Send this again when it is done.`); return }
    if (agent.closing && !agent.exit && agent.tasks.running().length) {
      // It stays for that work, however long it takes, and cannot be spoken to.
      refuse(`${label} takes no message until its background work ends. Stop that work, or send this again when it has finished.`)
      return
    }
    if (agent.closing || agent.exit) {
      this.starting.set(run.key, run)
      const stopped = new Promise<boolean>(resolve => { this.queued.set(run.key, () => resolve(true)) })
      const given = await Promise.race([agent.exited.then(() => false), stopped])
      this.queued.delete(run.key)
      if (given) {
        this.starting.delete(run.key)
        run.state = 'stopped'; run.detail = 'Stopped before the agent began.'
        this.save(run); settle()
        return
      }
      this.launch(input, run, attempt, settle, fail)
      return
    }
    if (!agent.protocol && !agent.sdk) { refuse(`${label} takes no message until its background work ends. Stop that work, or send this again when it has finished.`); return }
    // Codex and Claude change their settings between turns; other agents keep what they were started with.
    const fixed = agent.sdk
      ? agent.launched.readOnly && !input.readOnly || attempt.sdk?.options.permissionMode === 'bypassPermissions' && agent.launched.sdk?.options.permissionMode !== 'bypassPermissions'
      : !(agent.protocol instanceof CodexAppServer) && JSON.stringify([agent.launched.args, agent.input.acp?.access?.meta, agent.input.muse?.museAccess?.profile]) !== JSON.stringify([attempt.args, input.acp?.access?.meta, input.muse?.museAccess?.profile])
    if (fixed) { refuse(`${label} is still running background tasks under its earlier settings, and cannot change its access, model or plan mode until they end. Stop them, or send this again when they have finished.`); return }
    this.launch(input, run, attempt, settle, fail, agent)
  }

  /** A task's step belongs to the turn that started it, even when a later turn is under way. */
  private lateStep(run: DeliveryRun, event: Omit<DeliveryEvent, 'at'>): void {
    fs.appendFileSync(this.eventsFile(run.key), `${JSON.stringify({ at: Date.now(), ...event, fileTargets: undefined, command: undefined })}\n`)
    this.changed(run.workspaceId, run.key)
  }

  /** Something a held agent said by itself: it has begun a turn. */
  private heard(agent: AgentSession, say: (turn: Turn) => void): void {
    if (agent.turn) { say(agent.turn); return }
    agent.early.push(say)
    if (agent.waking) return
    agent.waking = true
    const { run, input } = agent
    void (async () => {
      await this.finished.get(run.key)
      if (!this.onWake) throw new Error('Nothing is there to take it.')
      await this.onWake({ ...run }, input)
    })().catch(error => {
      if (!agent.waking) return
      agent.waking = false; agent.early = []
      try { fs.appendFileSync(run.logPath, `\n[Ambio] The agent went on after a background task, but its turn could not be opened: ${error instanceof Error ? error.message : String(error)}\n`) } catch { /* the log is best effort */ }
      if (agent.exit) this.release(agent)
      else this.watch(agent)
    })
  }

  /** Follows a held agent until its tasks are over, then lets it go. */
  private watch(agent: AgentSession): void {
    clearTimeout(agent.check)
    if (agent.turn || agent.waking || agent.closing || agent.exit) return
    const { sdk, protocol } = agent
    const running = agent.tasks.running().length > 0
    if (sdk) {
      if (running) return
      // Claude speaks about the task that ended, and may start another: its input stays open until it is idle,
      // or the new task would hold a session that takes no message.
      agent.check = setTimeout(() => {
        if (agent.turn || agent.waking || agent.closing || agent.exit || agent.busy || agent.tasks.running().length) return
        agent.closing = true
        sdk.close()
        if (agent.busy === undefined) return
        agent.check = setTimeout(() => {
          if (agent.turn || agent.waking || agent.exit || agent.busy || agent.tasks.running().length || !agent.child.pid) return
          void terminateAgentProcess(agent.child.pid, true).catch(() => { agent.child.kill() })
        }, LEAVE_GRACE)
        agent.check.unref()
      }, HELD_GRACE)
      agent.check.unref()
      return
    }
    // A one-shot CLI leaves by itself.
    if (!protocol) return
    agent.check = setTimeout(() => {
      if (agent.turn || agent.waking || agent.closing || agent.exit) return
      if (running) { void (protocol instanceof AcpClient ? Promise.resolve() : protocol.checkTasks()).finally(() => this.watch(agent)); return }
      if (agent.tasks.running().length || protocol.busy) { this.watch(agent); return }
      agent.closing = true
      try { agent.child.stdin?.end() } catch { /* already gone */ }
      setTimeout(() => { if (!agent.exit) agent.child.kill() }, 3000).unref()
    }, running ? TASK_POLL : HELD_GRACE)
    agent.check.unref()
  }

  /** A held agent's process is gone. */
  private release(agent: AgentSession): void {
    clearTimeout(agent.check)
    this.held.delete(agent.run.key)
    agent.sdk?.close(); agent.protocol?.close()
    delete agent.run.tasksHold
    this.save(agent.run)
    void this.releaseQuestions(agent.run).catch(() => {})
  }

  /** Stops one background task; the agent and its other tasks go on, where the agent can do that. */
  async stopTask(workspaceId: string, key: string, taskId: string): Promise<void> {
    const agent = this.held.get(key) ?? this.live.get(key)?.agent
    const task = agent?.run.workspaceId === workspaceId ? agent.tasks.get(taskId) : undefined
    if (!agent || !task || !taskRunning(task)) return
    // A closed session hears no request to stop one task either.
    if (task.stop === 'session' || agent.closing && !agent.turn) {
      if (agent.turn) throw new Error('This agent can only stop its background work together with its reply. Use Stop.')
      await this.stopHeld(agent)
      return
    }
    if (agent.sdk) await agent.sdk.stopTask(taskId)
    else await agent.protocol?.stopTask(taskId)
    agent.tasks.end(taskId, 'stopped')
  }

  /** The end of what a background task has printed, where its agent says. */
  async taskOutput(workspaceId: string, key: string, taskId: string): Promise<string> {
    const agent = this.held.get(key) ?? this.live.get(key)?.agent
    const run = agent?.run ?? this.list(workspaceId).find(item => item.key === key)
    const task = run?.workspaceId === workspaceId ? run.tasks?.find(item => item.id === taskId) : undefined
    if (!run || !task) return ''
    let output: string | undefined
    if (agent && !agent.exit && task.kind !== 'agent') {
      try { output = agent.sdk ? await agent.sdk.taskOutput(taskId) : agent.protocol?.taskOutput(taskId) } catch { /* its step may still have it */ }
    }
    const owner = task.step ? agent?.steps.get(task.step) ?? run : undefined
    return output || (owner && this.events(workspaceId, owner.key).findLast(event => event.id === task.step)?.output) || ''
  }

  /** Puts a note a turn saved to its client's memory back as it was before. */
  undoNote(workspaceId: string, key: string, noteId: string): void {
    const run = this.list(workspaceId).find(item => item.key === key)
    const note = run?.memory?.find(item => item.id === noteId)
    if (!run || !note || ['starting', 'running', 'stopping'].includes(run.state)) throw new Error('This note can no longer be undone.')
    if (note.undone) return
    let kept: TurnNotes
    try { kept = JSON.parse(fs.readFileSync(this.memoryFile(key), 'utf8')) as TurnNotes } catch { throw new Error('This note can no longer be undone.') }
    undoTurnNote(run.hostId, noteId, kept)
    note.undone = true
    // A process still held for its background tasks saves its own copy of the receipt.
    const held = this.held.get(key)?.run
    if (held?.key === key) held.memory = run.memory
    this.save(run)
  }

  private async stopHeld(agent: AgentSession): Promise<void> {
    agent.closing = true
    agent.tasks.endAll('stopped')
    agent.protocol?.cancel()
    if (agent.child.pid && !agent.exit) await terminateAgentProcess(agent.child.pid, true)
    let timer: ReturnType<typeof setTimeout> | undefined
    try { await Promise.race([agent.exited, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The background work has not stopped yet.')), 10000) })]) }
    finally { clearTimeout(timer) }
  }

  /** The to-do list the conversation's earlier turns left, when it still stands. */
  private todosBefore(run: DeliveryRun) {
    if (!run.threadId) return undefined
    return currentTodos(this.list(run.workspaceId).filter(item => item.threadId === run.threadId && item.key !== run.key && item.state !== 'launch-failed')
      .sort((a, b) => a.startedAt - b.startedAt).map(item => ({ todos: item.todos, working: false })))
  }

  /** One attempt at a turn. A continued session that will not start is tried once more, fresh. */
  private launch(input: RunInput, run: DeliveryRun, attempt: Attempt, settle: () => void, fail: (error: Error) => void, adopted?: AgentSession): void {
    const key = run.key
    const rootPath = run.rootPath
    const readOnly = !!input.readOnly
    const env = deliveryLauncherEnvironment(input.launcher, { ...process.env, AMBIO_WORKSPACE_ID: input.workspaceId, AMBIO_AGENT_HOST: input.hostId,
      ...(input.grokMemory === undefined ? {} : { GROK_MEMORY: input.grokMemory ? '1' : '0' }) })
    // Claude Code gives its newer models no to-do tools unless the app that shows the list asks for them.
    if (input.hostId === 'claude-code' && !input.mapping) env.CLAUDE_CODE_ENABLE_TODO_TOOLS ??= '1'
    // It says when it is working and when it is idle, between turns too.
    if (input.hostId === 'claude-code') env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1'
    // Antigravity also starts the Ambio server named in its own settings; it belongs to this conversation too.
    if (input.hostId === 'antigravity-cli' && run.threadId) env.AMBIO_THREAD_ID = run.threadId
    if (input.acp?.access?.env) Object.assign(env, input.acp.access.env)
    if (input.mapping) Object.assign(env, { AMBIO_MAPPING_ATTEMPT: input.mapping.attempt.id, AMBIO_API_TOKEN: input.mapping.token })
    const launchFailed = (error: unknown) => {
      this.starting.delete(key)
      const reason = error instanceof Error ? error : new Error(String(error))
      if (input.mapping) void mappingAttemptState(input.workspaceId, input.mapping.attempt.id, 'cancel')
        .then(() => mappingAttemptState(input.workspaceId, input.mapping!.attempt.id, 'settle'))
        .then(() => fail(reason), cleanupError => fail(new Error(`${reason.message}; ${String(cleanupError)}`)))
      else fail(reason)
    }
    const spawnChild = (args: string[], childEnv: NodeJS.ProcessEnv) => this.spawnProcess(
      input.launcher.command, [...input.launcher.args, ...args],
      { cwd: rootPath, env: childEnv, shell: false, detached: process.platform !== 'win32', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    )
    // A team's task is done when everything it started is; only a conversation goes on without its agent's tasks.
    const holds = !input.mapping && !input.team?.taskId && !!run.threadId
    const attach = (child: ChildProcess, childEnv: NodeJS.ProcessEnv): AgentSession => {
      this.starting.delete(key)
      let resolveExited!: () => void
      const agent: AgentSession = adopted ?? {
        child, env: childEnv, run, input, launched: { args: attempt.args, readOnly, sdk: attempt.sdk }, tasks: new TaskTracker(), todos: new TodoTracker(this.todosBefore(run)), steps: new Map(),
        lines: new LineReader(() => agent.turn?.unreadable()), early: [], waking: false, closing: false, exited: new Promise(resolve => { resolveExited = resolve }),
      }
      if (adopted) {
        // What still runs moves to this turn; what has finished stays where it finished.
        const previous = agent.run
        clearTimeout(agent.check)
        this.held.delete(previous.key)
        previous.tasks = agent.tasks.all().filter(task => !taskRunning(task))
        if (!previous.tasks.length) delete previous.tasks
        delete previous.tasksHold
        this.save(previous)
        agent.tasks.forgetEnded()
        agent.todos.nextTurn()
        agent.run = run; agent.input = input
        if (agent.tasks.running().length) run.tasks = agent.tasks.all()
      } else agent.tasks.changed = () => {
        agent.tasks.claim(agent.run.messageId)
        agent.run.tasks = agent.tasks.all()
        this.save(agent.run)
        if (agent.input.codex) this.onRunUpdate?.(agent.run.workspaceId, agent.run.key)
        if (!agent.turn) this.watch(agent)
      }
      if (!adopted) agent.todos.changed = list => {
        if (JSON.stringify(agent.run.todos) === JSON.stringify(list)) return
        agent.run.todos = list
        this.save(agent.run)
        if (agent.input.codex) this.onRunUpdate?.(agent.run.workspaceId, agent.run.key)
      }
      this.live.set(key, { child, run, agent })
      let resolveFinished!: () => void
      const finished = new Promise<void>(resolve => { resolveFinished = resolve })
      this.finished.set(key, finished)
      let mappingPollBusy = false
      const mappingTimer = input.mapping ? setInterval(() => {
        if (mappingPollBusy || !this.live.has(key) || run.state === 'stopping') return
        mappingPollBusy = true
        void mappingAttemptState(run.workspaceId, input.mapping!.attempt.id).then(attempt => {
          if (attempt.state !== 'mapping' && this.live.has(key)) return this.stop(run.workspaceId, key)
        }).catch(() => { /* closed credentials still fence writes; retry shutdown */ }).finally(() => { mappingPollBusy = false })
      }, 250) : undefined
      let logged = 0
      const output = (chunk: Buffer) => {
        const part = chunk.subarray(0, Math.max(0, 1024 * 1024 - logged))
        if (part.length) { fs.appendFileSync(run.logPath, part); logged += part.length }
      }
      // The host's own output, read a line at a time for its session and for
      // what the agent is doing. The raw log above stays the full record.
      let reported = 0
      let eventBytes = 0
      let compactAt = 4 * 1024 * 1024
      // Whether the agent got as far as saying or doing something. A host
      // reports a session it cannot continue as an error, which is not that.
      let spoke = false
      // Set when this attempt is given up for another: what it says after
      // that belongs to no turn.
      let superseded = false
      const reportedFileSteps = new Map<string, { signature: string; work?: AgentStepWork }>()
      const memory = input.mapping ? undefined : new TurnMemory({ root: rootPath, home: os.homedir(), env: childEnv }, input.hostId)
      const instructed = (paths: string[]) => {
        const all = [...new Set([...run.instructionFiles ?? [], ...paths.filter(path => isAbsolute(path))])].slice(0, 200)
        if (all.length === (run.instructionFiles?.length ?? 0)) return
        run.instructionFiles = all; this.save(run); this.onRunUpdate?.(run.workspaceId, key)
      }
      // Why this turn is stopping short, when it does: a driver's own signal
      // (failureHint) wins over what an error's text says (AGENT_TEAMS_PLAN §6.1).
      let failureHint: AgentFailure | undefined
      let lastFailure: AgentFailure | undefined
      const noteFailure = (failure: AgentFailure | undefined) => {
        if (!failure) return
        // A usage limit or sign-in is the reason a turn stopped; a later generic error does not replace it.
        if (lastFailure && ['usage_limit', 'auth'].includes(lastFailure.class) && !['usage_limit', 'auth'].includes(failure.class)) return
        lastFailure = mergeFailure(failure, lastFailure?.class === failure.class ? lastFailure : undefined)
      }
      // Where a step stands, for the agent's pointer on the map.
      const step = (more: Pick<AgentFileStep, 'itemId' | 'at'> & Partial<AgentFileStep>) => this.onFileStep?.({
        workspaceId: run.workspaceId, threadId: run.threadId ?? run.messageId, runId: run.key, targets: [], agent: run.hostId, rootPath: run.rootPath,
        ...(run.mappingAttemptId ? { mapping: true } : {}), ...more })
      let thought = false
      const titled = (title: string, source: ConversationTitleSource) => {
        if (!input.mapping) this.onTitle?.({ workspaceId: run.workspaceId, threadId: run.threadId ?? run.messageId, title, source })
      }
      const report = (written: Omit<DeliveryEvent, 'at'>) => {
        if (superseded) return
        const owner = written.id ? agent.steps.get(written.id) : undefined
        if (owner && owner !== run) { this.lateStep(owner, written); return }
        if (run.state === 'stopping' && written.kind === 'error' && !written.id) return
        // Every word the agent writes passes here, so the title it was asked
        // for is taken out once, before anything stores or shows the text.
        let event = written
        if ((event.kind === 'text' || event.kind === 'thinking') && typeof event.text === 'string') {
          const hidden = hideTitle(event.text, !!event.live)
          // Only the reply names the conversation; thinking that mentions a title just loses it.
          if (hidden.title && event.kind === 'text') titled(hidden.title, 'agent')
          if (hidden.text !== event.text) {
            if (!hidden.text.trim()) return
            event = { ...event, text: hidden.text }
          }
        }
        if (event.kind === 'error' && !event.id) {
          const failure = event.failure ?? (event.signIn ? { class: 'auth' as const, message: event.text, retryable: false }
            : mergeFailure(failureHint?.class === 'usage_limit' ? failureHint : undefined, classifyFailure(event.text)))
          if (failure) { noteFailure(failure); event = { ...event, failure } }
        }
        reported++
        if (event.kind !== 'error' || event.signIn) spoke = true
        if (event.signIn) this.onSignInRequired?.(event.signIn)
        const at = Date.now()
        const targets = scopedFileTargets(rootPath, event.fileTargets)
        const { command, ...kept } = event
        const phase = event.kind === 'tool' ? liveFileStepPhase(event.status) : undefined
        const itemId = event.id ?? (targets.length ? `file:${reported}` : undefined)
        const line = `${JSON.stringify({ at, ...kept, id: itemId, fileTargets: targets.length ? targets : undefined })}\n`
        fs.appendFileSync(this.eventsFile(key), line)
        this.changed(run.workspaceId, key)
        if (event.kind === 'thinking' && !thought) step({ itemId: `thinking:${at}`, at, thinking: true })
        thought = event.kind === 'thinking'
        let shown = thought || !!event.live
        if (itemId && phase) {
          const previous = reportedFileSteps.get(itemId)
          const signature = JSON.stringify([phase, targets])
          // A result need not repeat the command it answers.
          const work = signature === previous?.signature ? undefined
            : command || targets.length || !previous?.work ? stepWork({ text: event.text, command, targets }, rootPath) : previous.work
          if (signature !== previous?.signature && (previous || (phase !== 'failed' && work))) {
            reportedFileSteps.set(itemId, { signature, work })
            step({ itemId, at, targets, ...(work ? { work } : {}), ...(phase === 'completed' ? {} : { phase }) })
            shown = true
          }
        }
        if (!shown) step({ itemId: `said:${at}`, at, thinking: true, said: true })
        eventBytes += Buffer.byteLength(line)
        // Deltas replace activity items; do not retain an ever-growing series of full snapshots.
        if (eventBytes > compactAt) {
          const snapshot = this.events(run.workspaceId, key).map(event => JSON.stringify(event)).join('\n') + '\n'
          fs.writeFileSync(this.eventsFile(key), snapshot, { mode: 0o600 })
          eventBytes = Buffer.byteLength(snapshot); compactAt = Math.max(4 * 1024 * 1024, eventBytes * 2)
        }
        if (input.codex) this.onRunUpdate?.(run.workspaceId, key)
      }
      // Only the host's word ends a compaction: a reading asked for before it began can land during it.
      let compactingNow = false
      const inContext = ({ compacting: _, ...reading }: ContextReading) => {
        run.context = compactingNow ? { ...reading, compacting: true } : reading
        this.save(run)
      }
      const compacting = (on: boolean) => {
        compactingNow = on
        if (run.context && !!run.context.compacting !== on) inContext(run.context)
      }
      const compacted = ({ id, ...change }: Compaction & { id?: string }) => {
        // The gauge falls at once; the agent's next reading replaces this one, breakdown and all.
        if (change.after && run.context && run.context.used > change.after) inContext({ used: change.after, window: run.context.window, ...(run.context.compactsAt ? { compactsAt: run.context.compactsAt } : {}) })
        this.onCompacted?.(run)
        report({ ...(id ? { id } : {}), kind: 'compacted', text: compactionNote(agentName(run.hostId), change) })
      }
      // What the host records outside its output, followed once the session is known.
      const since = Date.now()
      let unfollow: (() => void) | undefined
      const session = (sessionId: string) => {
        if (sessionId && sessionId !== run.sessionId) { run.sessionId = sessionId; this.save(run); this.rememberSession(run) }
        if (sessionId && !unfollow && input.driver?.follow && !input.codex) {
          try {
            unfollow = input.driver.follow({
              sessionId, since, env: childEnv, report,
              note: text => { try { fs.appendFileSync(run.logPath, `\n[Ambio] ${text}\n`) } catch { /* the log is best effort */ } },
            })
          } catch { unfollow = () => {} }
        }
      }
      // A protocol agent is spoken with, not just listened to: the same lines are
      // the protocol, and the turn ends when the agent says it has.
      let acpStopReason: string | undefined
      let acpError: string | undefined
      let startupError: string | undefined
      // Why the turn failed, when Ambio has it in words rather than from an error the agent reported.
      let endFailure: AgentFailure | undefined
      const protocolTurn = {
        cwd: rootPath, prompt: input.prompt, readOnly,
        send: (line: string) => {
          if (startupError) return
          try { child.stdin?.write(`${line}\n`) } catch { /* close reports the failure */ }
        },
        onSession: session, onCommands: input.onCommands, tasks: agent.tasks, todos: agent.todos,
        onEvent: (event: Omit<DeliveryEvent, 'at'>) => {
          if (agent.turn === turn) { report(event); return }
          const owner = event.id ? agent.steps.get(event.id) : undefined
          if (owner) this.lateStep(owner, event)
          else if (event.kind !== 'error') this.heard(agent, taker => taker.event(event))
        },
      }
      let released = false
      const releaseQuestions = () => { if (!released) { released = true; void this.releaseQuestions(run).catch(() => {}) } }
      // Messages sent into a streaming host's turn, until it takes each in.
      const waiting = new Map<string, { text: string; resolve(): void; reject(error: Error): void }>()
      const askPermission: AskPermission = async (question, signal) => {
        // A background agent can still ask after the reply is over.
        if (input.mapping || run.state !== 'running' && !this.held.has(key) || signal.aborted) return false
        try {
          const asking = !!question.questions?.length
          // No deadline: it waits until someone answers, the turn is stopped or the turn ends (DECISIONS 2026-12-06).
          const response = await daemonFetch(`${process.env.AMBIO_API_URL ?? 'http://127.0.0.1:7743'}/api/agent/permission`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
            body: JSON.stringify({ workspaceId: run.workspaceId, messageId: run.messageId, hostId: run.hostId, ...question }),
          })
          if (!response.ok) return false
          const result = await response.json()
          if (!asking) return result.decision === 'allow'
          return result.decision === 'answer' && result.answers && typeof result.answers === 'object' ? { answers: result.answers } : false
        } catch { return false }
      }
      const conversing = {
        ...protocolTurn, mapping: !!input.mapping, ask: askPermission,
        onUsage: (usage: DeliveryUsage) => { run.usage = usage; this.save(run) }, onContext: inContext,
        onSteering: (ready: boolean) => {
          if (!(input.acp ?? input.muse)?.steering) return
          run.canSteer = ready && run.state === 'running' && agent.turn === turn
          this.save(run)
        },
      }
      const museTurn: MuseTurn | undefined = input.muse ? { ...conversing, ...input.muse } : undefined
      const acpTurn: AcpTurn | undefined = !(attempt.acp && input.acp) ? undefined : {
        ...conversing, ...input.acp, authentication: input.driver?.acpAuthentication, copilot: input.driver?.acpCopilot, planModeRequired: input.driver?.acpPlanModeRequired,
        onQuiet: () => {
          if (agent.turn !== turn) return
          acpStopReason = 'end_turn'
          if (!over()) acpStopReason = undefined
        },
      }
      const codexTurn: CodexAppServerTurn | undefined = input.codex ? {
        ...protocolTurn, ...input.codex,
        onReady: ready => { run.canSteer = ready && run.state === 'running'; this.save(run) },
        onServer: version => { run.serverVersion = version; this.save(run) },
        onThreadName: name => titled(cleanTitle(name), 'native'),
        onInstructions: instructed,
        onUsage: usage => { run.usage = usage; this.save(run) }, onContext: inContext, inContext: run.context?.used, onCompacting: compacting, onCompacted: compacted,
        approve: askPermission,
        ask: questions => !input.mapping && (this.onAsked?.(run, questions) ?? false),
      } : undefined
      const protocol = agent.protocol ??= codexTurn ? new CodexAppServer(codexTurn) : museTurn ? new MuseClient(museTurn) : acpTurn ? new AcpClient(acpTurn) : undefined
      const codex = protocol instanceof CodexAppServer ? protocol : undefined
      const acp = protocol instanceof CodexAppServer ? undefined : protocol
      // A one-shot CLI: one process, one prompt, and nothing to ask it afterwards.
      const oneShot = !protocol && !attempt.sdk
      // Text and thinking the agent is still writing (DriverOutput.partial /
      // partialThinking) are each one activity item, saved a few times a second
      // as they grow and replaced in place by the whole message.
      let writing = '', writingId = '', writings = 0, writingSettled = false
      let writingTimer: ReturnType<typeof setTimeout> | undefined
      const flushWriting = () => {
        clearTimeout(writingTimer); writingTimer = undefined
        if (writing.trim()) { writingSettled = false; report({ id: writingId, kind: 'text', text: prose(writing), live: true }) }
      }
      let thinking = '', thinkingId = '', thinkings = 0, thinkingSettled = false
      let thinkingTimer: ReturnType<typeof setTimeout> | undefined
      const flushThinking = () => {
        clearTimeout(thinkingTimer); thinkingTimer = undefined
        if (thinking.trim()) { thinkingSettled = false; report({ id: thinkingId, kind: 'thinking', text: prose(thinking), live: true }) }
      }
      let sdkFailure = false
      let sdkEnded = false
      let signInRequired = false
      // Steps a one-shot CLI has begun and not ended: what still runs when its reply is over.
      const open = new Map<string, string>()
      let repliedTimer: ReturnType<typeof setTimeout> | undefined
      const replied = () => {
        if (!holds || !oneShot || repliedTimer) return
        repliedTimer = setTimeout(() => {
          if (agent.turn !== turn || agent.exit) return
          for (const [id, title] of open) agent.tasks.start({ id, kind: 'command', title: commandOf(title), stop: 'session', step: id })
          if (!open.size) agent.tasks.start({ id: 'work', kind: 'other', title: 'Background work', stop: 'session' })
          over()
        }, EXIT_GRACE)
        repliedTimer.unref()
      }
      const readOutput = (output: ReturnType<AgentDriver['read']>) => {
        if (oneShot) for (const event of output.events) if (event.kind === 'tool' && event.id) {
          if (['writing', 'pending', 'inProgress', 'in_progress', 'running'].includes(event.status ?? '')) open.set(event.id, event.text)
          else open.delete(event.id)
        }
        if (output.replied) replied()
        if (output.failure) { failureHint = mergeFailure(output.failure, failureHint); if (output.failure.class === 'usage_limit') noteFailure(output.failure) }
        // One sign-in action per turn, however many ways the host says so.
        const read = signInRequired ? { ...output, events: output.events.filter(event => !event.signIn) } : output
        if (read.events.some(event => event.signIn)) signInRequired = true
        if (read.sessionId) session(read.sessionId)
        if (read.usage) { run.usage = read.usage; this.save(run) }
        if (read.usedModel && read.usedModel !== run.usedModel) { run.usedModel = read.usedModel; this.save(run) }
        if (read.todos) { if (read.todos.merge) agent.todos.merge(read.todos.items); else agent.todos.replace(read.todos.items) }
        if (read.compacting !== undefined) compacting(read.compacting)
        if (read.compacted) compacted(read.compacted)
        if (read.partialThinking && !superseded) {
          thinkingId ||= `live-think:${++thinkings}`
          thinking = `${thinking}${read.partialThinking}`.slice(0, PROSE_MAX)
          thinkingSettled = false
          thinkingTimer ??= setTimeout(flushThinking, 250)
        }
        if (read.partial && !superseded) {
          if (thinkingId && !thinkingSettled) {
            clearTimeout(thinkingTimer); thinkingTimer = undefined
            if (thinking.trim()) report({ id: thinkingId, kind: 'thinking', text: prose(thinking) })
            thinkingSettled = true
          }
          writingId ||= `live:${++writings}`
          writing = `${writing}${read.partial}`.slice(0, PROSE_MAX)
          writingSettled = false
          writingTimer ??= setTimeout(flushWriting, 250)
        }
        // A whole message replaces the text and thinking that arrived piece by piece.
        // Tool calls still being written arrive inside the same streaming message before the whole
        // message lands, so keep the streaming IDs open until the whole message replaces them.
        let events = read.events
        const unwrittenToolsOnly = !read.ended && events.length > 0 && events.every(event => event.kind === 'tool' && event.status === 'writing')
        if (unwrittenToolsOnly) {
          if (thinkingId && !thinkingSettled) {
            clearTimeout(thinkingTimer); thinkingTimer = undefined
            if (thinking.trim()) report({ id: thinkingId, kind: 'thinking', text: prose(thinking) })
            thinkingSettled = true
          }
          if (writingId && !writingSettled) {
            clearTimeout(writingTimer); writingTimer = undefined
            if (writing.trim()) report({ id: writingId, kind: 'text', text: prose(writing) })
            writingSettled = true
          }
        } else {
          if (thinkingId && (events.length || read.ended)) {
            clearTimeout(thinkingTimer); thinkingTimer = undefined
            const whole = events.findIndex(event => event.kind === 'thinking')
            if (whole >= 0) events = events.map((event, index) => index === whole ? { ...event, id: thinkingId } : event)
            else if (!thinkingSettled && thinking.trim()) report({ id: thinkingId, kind: 'thinking', text: prose(thinking) })
            thinking = ''; thinkingId = ''; thinkingSettled = false
          }
          if (writingId && (events.length || read.ended)) {
            clearTimeout(writingTimer); writingTimer = undefined
            const whole = events.findIndex(event => event.kind === 'text')
            if (whole >= 0) events = events.map((event, index) => index === whole ? { ...event, id: writingId } : event)
            else if (!writingSettled && writing.trim()) report({ id: writingId, kind: 'text', text: prose(writing) })
            writing = ''; writingId = ''; writingSettled = false
          }
        }
        // A streaming host ends a stopped turn as an error; Stop already says what happened.
        for (const event of events) if (!(read.ended && event.kind === 'error' && attempt.sdk && run.state === 'stopping')) report(event)
        const sent = read.delivered ? waiting.get(read.delivered) : undefined
        if (sent) { waiting.delete(read.delivered!); report({ kind: 'sent', text: isSessionNews(sent.text) ? sessionNewsHeads(sent.text) : sent.text.trim().slice(0, 12000) }); sent.resolve() }
      }
      const sdkOutput = (message: SDKMessage) => {
        const read = input.driver!.readMessage!(message)
        if (read.ended) sdkEnded = true
        const failed = read.events.some(event => event.kind === 'error')
        if (failed) sdkFailure = true
        readOutput(read)
        return { ended: read.ended, failed }
      }
      const sdkError = (error: unknown) => {
        if (run.state !== 'stopping' && !sdkFailure) report({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
        sdkFailure = true
      }
      const sdkClosed = () => {
        this.streams.delete(key)
        if (run.canSteer) { run.canSteer = false; this.save(run) }
        releaseQuestions()
      }
      const understand = (lines: string[]) => {
        if (!input.driver && !protocol) return
        for (const line of lines) {
          if (protocol) { protocol.receive(line); continue }
          try { readOutput(input.driver!.read(line)) } catch { /* ignore an unrecognized message */ }
        }
      }
      /** This turn cannot go on: say why and stop the agent. */
      const abandon = (reason: string) => {
        startupError = reason
        protocol?.close(reason)
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          void terminateAgentProcess(child.pid, true).catch(() => { child.kill() })
        }
        report({ kind: 'error', text: reason })
      }
      const unreadable = () => {
        if (startupError) return
        // The line may be the answer the session waits for, which would then never come.
        if (protocol) abandon('The agent sent a message too large for Ambio to read, so this turn was stopped. Edits already made are kept.')
        else report({ kind: 'error', text: 'The agent sent a message too large for Ambio to read. It is missing from this reply.' })
      }
      // Some hosts explain a turn that went nowhere on their error output.
      let pendingError = ''
      const understandError = (chunk: Buffer) => {
        if (startupError) return
        pendingError += chunk.toString('utf8')
        const lines = pendingError.split(/\r?\n/)
        pendingError = (lines.pop() ?? '').slice(-65536)
        for (const line of lines) {
          // Every client's stderr is read for a spent plan, whether or not its driver reads stderr.
          const said = classifyFailure(line)
          if (said?.class === 'usage_limit') noteFailure(said)
          let output: DriverOutput | undefined
          try { output = input.driver?.readError?.(line, readOnly) } catch { continue }
          if (!output) continue
          if (output.startupError) { abandon(output.startupError); return }
          for (const event of output.events) report(event)
        }
      }
      // The SDK reads a Claude run's stdout itself; Ambio only logs it.
      const readStdout = (chunk: Buffer) => { output(chunk); if (!attempt.sdk) understand(agent.lines.push(chunk)) }
      const readStderr = (chunk: Buffer) => { output(chunk); understandError(chunk) }
      /** The reply is over. With tasks still running, the process is held for them and the turn ends here. */
      const over = (): boolean => {
        const running = agent.tasks.running()
        if (!holds || agent.turn !== turn || agent.exit || startupError || !running.length) return false
        // Stopping the reply of an agent that cannot stop its tasks one by one stops them with it.
        if (run.state === 'stopping' && running.some(task => task.stop === 'session')) return false
        protocol?.flush()
        agent.turn = undefined
        for (const task of running) if (task.step && !agent.steps.has(task.step)) agent.steps.set(task.step, run)
        if (protocol instanceof AcpClient) for (const step of protocol.openAgentSteps()) if (!agent.steps.has(step)) agent.steps.set(step, run)
        if (oneShot) run.tasksHold = true
        this.held.set(key, agent)
        void end(0, null, true).then(() => this.watch(agent))
        // So a later Ambio can tell this process from another with its number.
        if (child.pid) void processStartIdentity(child.pid).then(identity => {
          if (identity && this.held.get(key) === agent) { run.processIdentity = identity; this.save(run) }
        }, () => {})
        return true
      }
      const turn: Turn = {
        stdout: readStdout, stderr: readStderr, read: readOutput, unreadable, message: sdkOutput, event: report, error: sdkError, context: inContext, over, closed: sdkClosed,
        editing: path => memory?.editing(path), instructed,
        close: (code, signal) => { void end(code, signal) }, ask: askPermission,
      }
      agent.turn = turn
      if (!adopted) {
        child.stdout?.on('data', (chunk: Buffer) => {
          if (agent.turn) { agent.turn.stdout(chunk); return }
          if (agent.sdk) return
          for (const line of agent.lines.push(chunk)) {
            if (agent.protocol) { agent.protocol.receive(line); continue }
            let said: DriverOutput
            try { said = agent.input.driver?.read(line) ?? { events: [] } } catch { continue }
            if (agent.waking || agent.turn || said.partial || said.events.some(event => event.kind === 'text')) this.heard(agent, taker => taker.read(said))
          }
        })
        child.stderr?.on('data', (chunk: Buffer) => agent.turn?.stderr(chunk))
        child.stdin?.on('error', () => { /* An early host exit is reported by close. */ })
        child.once('close', (code, signal) => {
          agent.exit = { code, signal }
          agent.tasks.endAll(!agent.protocol && !agent.sdk && code === 0 ? 'completed' : 'stopped')
          if (agent.turn) agent.turn.close(code, signal)
          else if (!agent.waking) this.release(agent)
          resolveExited()
        })
      }
      if (!adopted) child.once('error', error => {
        if (run.state === 'starting') fail(error)
        else { run.state = 'failed'; run.detail = `Agent process failed: ${error.message}`; endFailure = failureFrom(error.message); this.save(run) }
      })
      const begin = async () => {
        run.pid = child.pid; run.state = 'running'; run.detail = 'Agent working.'; this.save(run)
        if (input.mapping && child.pid) {
          run.processIdentity = await processStartIdentity(child.pid)
          if (!this.live.has(key)) { settle(); return }
          this.save(run)
        }
        if (startupError) { settle(); return }
        if (protocol) {
          if (codex) this.codex.set(key, codex)
          else this.acp.set(key, acp!)
          // Ordinary turns close the process when the prompt returns.
          const finish = () => { agent.closing = true; this.acp.delete(key); this.codex.delete(key); try { child.stdin?.end() } catch { /* already gone */ }; setTimeout(() => { if (this.live.has(key)) child.kill() }, 3000).unref() }
          const pauseMapping = (): boolean => {
            if (!input.mapping || run.hostId !== 'antigravity-cli' || !(acp instanceof AcpClient) || !acp.canFollowUp || run.state !== 'running' || !this.live.has(key)) return false
            this.mappingContinuations.set(key, () => {
              acpError = undefined
              report({ kind: 'sent', text: 'Continue mapping' })
              void acp.followUp(`Continue mapping from your existing analysis and any draft chunks. Use edit_systems session_status to check a draft you started, then add the remaining chunks. ${MAPPING_DRAFT_GUIDANCE} Save any notes before submitting the complete map. Submission is your final action.`).then(turned, failed)
            })
            run.mappingPaused = true
            run.detail = 'The agent ended its turn before submitting the map. You can continue in the same session.'
            this.save(run)
            return true
          }
          const failed = (error: unknown): void => {
            if (startupError || agent.turn !== turn) return
            const event: Omit<DeliveryEvent, 'at'> = error instanceof CodexAuthError
              ? { kind: 'error', text: error.message, signIn: 'codex' }
              : input.hostId === 'antigravity-cli' && antigravityAcpSignInRequired(error)
                ? antigravitySignInError()
                : input.hostId === 'copilot-cli' && copilotSignInRequired(error)
                  ? { kind: 'error', text: 'GitHub Copilot is signed out. Sign in, then send again.', signIn: 'copilot-cli' }
                : input.hostId === 'grok' && grokSignInRequired(error)
                  ? { kind: 'error', text: 'Grok Build is signed out. Sign in, then send again.', signIn: 'grok' }
                : error instanceof MuseError && error.failure ? { kind: 'error', text: error.message, failure: error.failure }
                : { kind: 'error', text: error instanceof Error ? error.message : String(error) }
            acpError = event.text
            report(event)
            if (!pauseMapping()) void replyOver()
          }
          // What the agent leaves running keeps its process open.
          const replyOver = async () => {
            if (holds) { try { await protocol.checkTasks() } catch { /* then nothing is known to run */ } }
            if (agent.turn === turn && !over()) finish()
          }
          const turned = (outcome: AcpOutcome): void => {
            // Over already: only background work kept the prompt open.
            if (agent.turn !== turn) return
            acpStopReason = outcome.stopReason
            if (run.resumed !== outcome.resumed) { run.resumed = outcome.resumed; this.save(run) }
            if (!pauseMapping()) void replyOver()
          }
          const began = !adopted ? protocol.run()
            : protocol instanceof CodexAppServer ? input.wake ? protocol.listen(codexTurn!) : protocol.next(codexTurn!)
              : protocol instanceof MuseClient ? input.wake ? protocol.listen(museTurn!) : protocol.next(museTurn!)
                : input.wake ? protocol.listen(acpTurn!) : protocol.next(acpTurn!)
          void began.then(turned, failed)
        } else if (attempt.sdk) {
          if (agent.sdk) {
            const stream = agent.sdk
            run.canSteer = !attempt.sdk.command
            this.save(run)
            this.streams.set(key, {
              send: (id, text) => new Promise<void>((resolve, reject) => {
                waiting.set(id, { text, resolve, reject })
                try { fs.appendFileSync(run.logPath, `\n[Ambio] Sent into this turn: ${text}\n`) } catch { /* the log is best effort */ }
                stream.send(id, text)
              }),
              interrupt: stream.interrupt,
              close: stream.close,
            })
            if (adopted && !input.wake) void stream.next(attempt.sdk).catch(error => { sdkError(error); if (!over()) stream.close() })
          }
        } else if (!adopted) child.stdin?.end(attempt.stdin)
        settle()
        if (!adopted) return
        agent.waking = false
        const early = agent.early
        agent.early = []
        for (const say of early) this.heard(agent, say)
        // It said what it had to and left before this turn was ready.
        if (agent.exit && agent.turn === turn) turn.close(agent.exit.code, agent.exit.signal)
      }
      // `parked`: the reply is over, the process is not.
      const end = async (code: number | null, signal: NodeJS.Signals | null, parked = false) => {
        try {
        if (mappingTimer) clearInterval(mappingTimer)
        clearTimeout(repliedTimer)
        if (!parked) {
          agent.sdk?.close()
          await agent.sdk?.done
          // A last line with no newline is still something the agent said.
          understand(agent.lines.end())
          if (pendingError) understandError(Buffer.from('\n'))
        }
        unfollow?.()
        if (!parked) protocol?.close()
        // The host's own name for the session, which it may write just after the turn.
        const sessionTitle = input.driver?.sessionTitle
        if (sessionTitle && run.sessionId && !input.mapping) {
          const look = () => { try { const name = sessionTitle(run.sessionId!, childEnv); if (name) titled(cleanTitle(name), 'native') } catch { /* best effort */ } }
          look(); setTimeout(look, 15000).unref()
        }
        // A background agent's question outlives the reply.
        if (!parked) releaseQuestions()
        else if (run.canSteer) run.canSteer = false
        this.acp.delete(key)
        this.mappingContinuations.delete(key)
        delete run.mappingPaused
        if (!parked) this.streams.get(key)?.close()
        this.streams.delete(key)
        for (const message of waiting.values()) message.reject(new Error('The agent exited before it took this message in.'))
        waiting.clear()
        clearTimeout(thinkingTimer)
        if (!thinkingSettled && thinking.trim()) report({ id: thinkingId, kind: 'thinking', text: prose(thinking) })
        clearTimeout(writingTimer)
        if (!writingSettled && writing.trim()) report({ id: writingId, kind: 'text', text: prose(writing) })
        this.codex.delete(key)
        this.live.delete(key)
        if (input.mapping) {
          try {
            await this.terminating.get(key)
            const attempt = await mappingAttemptState(run.workspaceId, input.mapping.attempt.id, 'settle')
            run.state = attempt.state === 'submitted' ? 'completed' : 'stopped'
            run.detail = attempt.state === 'submitted' ? 'Mapping submitted. The agent session is closed.'
              : startupError ?? acpError ?? (code && !signal ? `The agent exited with code ${code} before submitting the map.` : 'Mapping stopped before submission.')
          } catch { run.state = 'interrupted'; run.detail = 'The agent exited, but its mapping session could not be settled. Reconnect before reviewing.' }
          this.save(run)
          if (input.codex) this.onRunUpdate?.(run.workspaceId, key)
          return
        }
        if (run.state === 'launch-failed') return
        if (run.state === 'stopping') {
          run.state = 'stopped'; run.detail = 'Agent stopped. Edits already made are kept.'
        } else if (startupError) {
          run.state = 'failed'; run.detail = startupError; endFailure = failureFrom(startupError)
        } else if (codex) {
          run.canSteer = false
          run.state = acpStopReason === 'completed' ? 'completed' : acpStopReason === 'interrupted' ? 'stopped' : 'failed'
          run.detail = acpStopReason === 'completed' ? 'Codex finished its turn.'
            : acpError ?? `Codex ${acpStopReason ?? 'exited before completing its turn'}. No turn was retried. Check its output before sending again.`
          if (run.state === 'failed' && acpError) endFailure = failureFrom(acpError)
        } else if (!parked && !adopted && attempt.resumed && (code !== 0 || sdkFailure || (attempt.sdk && !sdkEnded)) && !spoke && !signInRequired && input.fresh && !input.command && !input.sdk?.command && !input.acp?.command) {
          // The session could not be continued (expired, removed, or made by
          // another version). Nothing was said, so nothing is lost by starting
          // the same turn fresh: Ambio still hands it the conversation.
          this.forgetSession(run)
          const fresh = input.fresh()
          superseded = true
          run.resumed = false; delete run.context; run.sessionId = fresh.sessionId; run.state = 'starting'; run.detail = 'The earlier session could not be continued. Starting fresh…'
          this.save(run); this.rememberSession(run)
          fs.writeFileSync(this.eventsFile(key), '', { mode: 0o600 })
          fs.appendFileSync(run.logPath, '\n[Ambio] The earlier session could not be continued; starting this turn fresh.\n')
          this.launch(input, run, { ...fresh, resumed: false }, settle, fail)
          return
        } else if (!parked && !adopted && acp && acpStopReason === undefined && !spoke && input.fresh && !input.command && !input.acp?.command) {
          // The agent could not hold an ACP session at all (an older version,
          // a preview turned off). Its print mode still can run the turn.
          const fresh = input.fresh()
          superseded = true
          run.resumed = false; delete run.context; run.sessionId = fresh.sessionId; run.transport = 'print'; run.state = 'starting'; run.detail = 'Starting the agent in print mode…'
          this.save(run)
          fs.writeFileSync(this.eventsFile(key), '', { mode: 0o600 })
          fs.appendFileSync(run.logPath, `\n[Ambio] The agent session could not start${acpError ? ` (${acpError})` : ''}; running this turn in print mode.\n`)
          this.launch(input, run, { ...fresh, resumed: false }, settle, fail)
          return
        } else if (acp) {
          // An ACP agent is told to leave when its turn is over, so how the
          // process ended says nothing; how the turn ended does.
          const done = acpStopReason === 'end_turn'
          // Antigravity reports a spent quota as the `refusal` stop reason (agy 1.5).
          if (acpStopReason === 'refusal' && input.hostId === 'antigravity-cli') noteFailure({ class: 'usage_limit', message: 'Antigravity is out of usage.', retryable: true })
          run.state = done ? 'completed' : 'failed'
          run.detail = done ? 'Agent finished its turn.'
            : acpError ? `The agent could not run this turn: ${acpError}`
              : acpStopReason ? `The agent stopped early (${acpStopReason}). Send the message again to retry.`
                : `Agent exited ${signal ?? code} before finishing the turn. Check its output, then send again.`
          if (!done) endFailure = failureFrom(acpError ?? (acpStopReason ? `It stopped early (${acpStopReason}).` : ''))
        } else if (attempt.sdk && (sdkFailure || !sdkEnded)) {
          run.state = 'failed'
          run.detail = 'The agent could not finish this turn. See its output before sending again.'
        } else {
          // A host can exit cleanly having been stopped from doing anything;
          // when it said so and nothing else, that is a failed turn.
          const blocked = code === 0 && !spoke && reported > 0
          run.state = code === 0 && !blocked ? 'completed' : 'failed'
          run.detail = blocked ? 'The agent could not do this turn. See the message under it.'
            : code === 0 ? 'Agent finished its turn.' : `Agent exited ${signal ?? code}. Check its output, then send again.`
        }
        // A failure an error reported, classified, says more than one Ambio put in words.
        const failure = run.state === 'failed' ? lastFailure ?? endFailure : undefined
        if (failure) {
          run.failure = failure
          if (failure.class === 'usage_limit') {
            const when = resetWords(failure.resetAt)
            run.detail = `The agent is out of usage${when ? `. It resets at ${when}` : ''}.`
          }
        } else if (run.state === 'completed' && lastFailure?.class === 'usage_limit' && !spoke) {
          // A client that exits cleanly after saying it ran out did not do the turn.
          run.state = 'failed'; run.failure = lastFailure
          const when = resetWords(lastFailure.resetAt)
          run.detail = `The agent is out of usage${when ? `. It resets at ${when}` : ''}.`
        } else delete run.failure
        try {
          const saved = memory?.finish(name => { try { return fs.readFileSync(this.eventsFile(key), 'utf8').includes(name) } catch { return false } })
          if (saved?.notes.length) {
            fs.writeFileSync(this.memoryFile(key), JSON.stringify(saved.kept), { mode: 0o600 })
            run.memory = saved.notes
          }
        } catch (error) { try { fs.appendFileSync(run.logPath, `\n[Ambio] Could not read what this turn saved to memory: ${error instanceof Error ? error.message : String(error)}\n`) } catch { /* the log is best effort */ } }
        if (input.ended) {
          try { await input.ended({ ...run }, this.events(run.workspaceId, key)) }
          catch (error) { try { fs.appendFileSync(run.logPath, `\n[Ambio] Could not record this turn's answer: ${error instanceof Error ? error.message : String(error)}\n`) } catch { /* the log is best effort */ } }
        }
        this.save(run)
        if (input.codex || run.memory) this.onRunUpdate?.(run.workspaceId, key)
        } finally {
          resolveFinished()
          if (this.finished.get(key) === finished) this.finished.delete(key)
        }
      }
      if (adopted) void begin()
      else child.once('spawn', () => { void begin() })
      return agent
    }
    try {
      if (adopted) { attach(adopted.child, adopted.env); return }
      input.driver?.preflight?.(readOnly, env, process.platform)
      const startProtocol = input.driver?.startProtocol
      if (!attempt.sdk || !startProtocol) {
        const child = spawnChild(fitArguments(attempt.args, this.promptFile(key)), env)
        child.once('close', () => { fs.rmSync(this.promptFile(key), { force: true }) })
        attach(child, env)
        return
      }
      this.starting.set(key, run)
      const plan = attempt.sdk
      let agent: AgentSession | undefined
      let stream: ClaudeSdkStream | undefined
      // Between turns it is a background agent asking, under the last turn.
      let asked: Turn | undefined
      void checkClaudeVersion(input.launcher, rootPath, env).then(() => startProtocol({
        plan, executable: input.launcher.command, cwd: rootPath, env,
        ...(input.mapping ? {} : { ask: (question, signal) => (asked = agent?.turn ?? asked)?.ask(question, signal) ?? Promise.resolve(false) }),
        spawn: options => {
          const child = spawnChild(options.args, options.env)
          agent = attach(child, options.env)
          agent.sdk = stream
          return child
        },
        onMessage: message => agent ? this.claudeSaid(agent, message) : {},
        onCommands: commands => (agent?.input ?? input).onCommands?.(commands),
        onContext: reading => agent?.turn?.context(reading),
        onEnded: () => {
          asked = agent?.turn ?? asked
          return agent?.turn?.over() ?? false
        },
        holds: () => holds && !!agent?.tasks.running().length,
        // A background agent keeps the rules it was started under.
        readOnly: agentId => !!agent?.input.readOnly && !(agentId && agent.tasks.get(agentId)),
        onEditing: path => agent?.turn?.editing(path),
        onInstructions: path => agent?.turn?.instructed([path]),
        onError: error => { if (!agent) launchFailed(error); else agent.turn?.error(error) },
        onClosed: () => { if (agent) agent.closing = true; agent?.turn?.closed() },
        onStream: value => { stream = value; if (agent) agent.sdk = value },
      })).catch(error => { if (!agent) launchFailed(error); else agent.turn?.error(error) })
    } catch (error) { launchFailed(error) }
  }
  private claudeSaid(agent: AgentSession, message: SDKMessage): { ended?: boolean; failed?: boolean } {
    readClaudeTasks(agent.tasks, message)
    agent.todos.readClaude(message)
    if (message.type === 'system' && message.subtype === 'session_state_changed') {
      agent.busy = message.state !== 'idle'
      if (!agent.busy && !agent.turn) this.watch(agent)
    }
    if (agent.turn) return agent.turn.message(message)
    // Between turns, background agents' own steps pass by; the main agent speaking is a turn of its own.
    if (!agent.waking && !((message.type === 'assistant' || message.type === 'stream_event') && !message.parent_tool_use_id)) return {}
    this.heard(agent, turn => { if (turn.message(message).ended && !turn.over()) agent.sdk?.close() })
    return {}
  }
  async stop(workspaceId: string, key: string): Promise<void> {
    const giveUp = this.queued.get(key)
    if (giveUp && this.starting.get(key)?.workspaceId === workspaceId) { giveUp(); return }
    const entry = this.live.get(key)
    if (!entry || entry.run.workspaceId !== workspaceId) throw new Error('This run is no longer controlled by Ambio. Check the agent separately.')
    this.mappingContinuations.delete(key)
    delete entry.run.mappingPaused
    entry.run.state = 'stopping'; entry.run.detail = 'Stop requested. Waiting for the agent process to exit.'; this.save(entry.run)
    let revokeError: unknown
    if (entry.run.mappingAttemptId) {
      try { await mappingAttemptState(workspaceId, entry.run.mappingAttemptId, 'cancel') } catch (error) { revokeError = error }
      if (!this.live.has(key)) { await this.finished.get(key); return }
    }
    // An ACP agent is asked to stop the turn before its process is stopped.
    this.acp.get(key)?.cancel()
    const codex = this.codex.get(key)
    codex?.cancel()
    // An agent whose tasks can be stopped one by one keeps them: the turn ends, its process does not.
    const running = entry.agent.tasks.running()
    if (codex || !this.streams.has(key) && running.length && running.every(task => task.stop === 'task')) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try { await Promise.race([this.finished.get(key), new Promise(resolve => { timer = setTimeout(resolve, 1500) })]) }
      finally { clearTimeout(timer) }
    }
    // A streaming host stops its own turn and leaves, which keeps its session
    // whole; it is ended only if it has not gone within a few seconds.
    const stream = this.streams.get(key)
    const finishing = this.finished.get(key)
    let left = false
    if (stream && finishing && !entry.run.mappingAttemptId) {
      stream.interrupt()
      let timer: ReturnType<typeof setTimeout> | undefined
      left = await Promise.race([finishing.then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), STREAM_STOP_GRACE) })])
      if (timer) clearTimeout(timer)
    }
    if (!left && this.live.has(key) && entry.child.pid) {
      const termination = terminateAgentProcess(entry.child.pid, !!entry.run.mappingAttemptId)
      this.terminating.set(key, termination)
      try { await termination } finally { this.terminating.delete(key) }
    }
    const finished = this.finished.get(key)
    if (finished) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try { await Promise.race([finished, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The agent has not stopped yet. Review remains locked.')), 10000) })]) }
      finally { if (timer) clearTimeout(timer) }
    }
    if (revokeError) throw revokeError
  }
  /** Everything, background tasks included. */
  async stopAll(): Promise<void> {
    await Promise.allSettled([...this.live].map(([key, { run }]) => this.stop(run.workspaceId, key)))
    await Promise.allSettled([...this.held.values()].map(agent => this.stopHeld(agent)))
  }
}
