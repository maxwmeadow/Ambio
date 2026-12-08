import fs from 'node:fs'
import os from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { detectEditors } from './fileAccess.ts'
import { processStartIdentity, resolveNodeCommand } from './platformPaths.ts'
import { CLI_CLIENTS, MAPPING_DRAFT_GUIDANCE, currentClientId, type AgentAccess, type DeliveryEvent, type DeliveryHost, type DeliveryRun } from '../src/shared/agentDelivery.ts'
import { ANTIGRAVITY_CLI_ENV, DRIVER_CLI_NAMES, PROSE_MAX, agentDriver, prose, type AgentDriver, type DriverOutput, type DriverPlan } from './agentDrivers.ts'
import { AcpClient, type AcpOutcome, type AcpTurn } from './acpClient.ts'
import { antigravityAcpSignInRequired, antigravityPrintSignInRequired, antigravitySignInError } from './antigravitySignIn.ts'
import { terminateAgentProcess } from './agentProcess.ts'
import { MuseClient, type MuseTurn } from './museClient.ts'
import { CodexAppServer, CodexAuthError, type CodexAppServerTurn } from './codexAppServer.ts'
import { checkClaudeVersion, type AskPermission, type ClaudeSdkPlan, type ClaudeSdkStream } from './claudeAgentSdk.ts'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { daemonFetch, mappingAttemptState } from './daemonAuth.ts'
import type { MappingBinding } from '../src/shared/agentDelivery.ts'
import { classifyFailure, failureFrom, mergeFailure, resetWords, type AgentFailure } from '../src/shared/agentFailure.ts'
import { liveFileStepPhase, type AgentFileStep } from '../src/shared/agentFileActivity.ts'
import { scopedFileTargets } from './agentFileTargets.ts'
import { cleanTitle, hideTitle, type ConversationTitleSource } from '../src/shared/conversationTitle.ts'

/** A name for a conversation, from its agent's reply or its agent's own app. */
export interface ConversationTitle {
  workspaceId: string
  threadId: string
  title: string
  source: ConversationTitleSource
}
import type { Attachment } from '../src/shared/attachments.ts'
import type { CommandCall } from '../src/shared/agentCommands.ts'

export interface DeliveryLauncher { command: string; args: string[]; bundledNode?: boolean }
export interface DeliveryTarget extends DeliveryHost { launcher?: DeliveryLauncher }

/**
 * The line an agent's cursor shows from what it is thinking: its latest
 * whole sentence, cut to fit. A sentence ends at a stop followed by a space
 * or the end, so "storage.ts" stays one word. While the text is still
 * streaming, its unfinished last sentence waits until it ends, unless it is
 * all there is and long enough to say something; then it stops at a whole
 * word. Empty when there is nothing worth showing yet.
 */
export function thoughtLine(text: string, live = false): string {
  const line = text.replace(/[*_`#>]+/g, '').split(/\n+/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
  const sentences = line.split(/(?<=[.!?:])\s+/).map(part => part.trim()).filter(Boolean)
  let sentence = sentences.at(-1) ?? ''
  if (live && !/[.!?:]$/.test(sentence)) {
    if (sentences.length > 1) sentence = sentences.at(-2)!
    else if (sentence.length < 40) return ''
    else sentence = sentence.replace(/\s+\S*$/, '')
  }
  return sentence.length > 110 ? `${sentence.slice(0, 109).replace(/\s+\S*$/, '').trimEnd()}…` : sentence
}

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
      if (executable(command, unreadable)) return { command, args: [] }
    }
  }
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
  if (/\.(?:cmd|bat|ps1)$/i.test(file)) {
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
export function deliveryPlan(hostId: string, mcp: DeliveryLauncher, workspaceId: string, prompt: string, turn: { readOnly?: boolean; resume?: string; messageId?: string; cwd?: string; model?: string; effort?: string; mapping?: MappingBinding; access?: AgentAccess; attachments?: Attachment[]; command?: CommandCall; tools?: DeliveryLauncher; team?: { url: string; token: string } } = {}): DriverPlan {
  const driver = agentDriver(hostId)
  if (!driver) throw new Error('This host has no direct delivery route.')
  return driver.plan({ hostId, mcp, workspaceId, prompt, readOnly: !!turn.readOnly, resume: turn.resume, messageId: turn.messageId, cwd: turn.cwd, model: turn.model, effort: turn.effort, mapping: turn.mapping, access: turn.access, ...(turn.attachments?.length ? { attachments: turn.attachments } : {}), ...(turn.command ? { command: turn.command } : {}), ...(turn.tools ? { tools: turn.tools } : {}),
    // A team's lead: its Ambio server offers the team tool (AGENT_TEAMS_PLAN §7.2).
    ...(turn.team ? { team: turn.team } : {}) })
}

export function deliveryArguments(hostId: string, mcp: DeliveryLauncher, workspaceId: string, prompt: string, turn: { readOnly?: boolean; resume?: string; messageId?: string; cwd?: string; model?: string; effort?: string; mapping?: MappingBinding; access?: AgentAccess } = {}): string[] {
  return deliveryPlan(hostId, mcp, workspaceId, prompt, turn).args
}

export interface RunInput {
  codex?: Pick<CodexAppServerTurn, 'resume' | 'model' | 'effort' | 'approval' | 'reviewer' | 'review' | 'compact' | 'images' | 'skill'>
  codexTransport?: DeliveryRun['codexTransport']
  command?: CommandCall
  onCommands?: AcpTurn['onCommands']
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
  acp?: Pick<AcpTurn, 'mcpServers' | 'resume' | 'model' | 'thinking' | 'strictResume' | 'steering' | 'onPermission' | 'attachments' | 'command'>
  transport?: 'acp' | 'print'
  model?: string
  thinking?: string
  /** The access level the person chose, recorded on the run for what reads it later (the host). */
  access?: AgentAccess
  muse?: Pick<MuseTurn, 'mcpServers' | 'resume' | 'model' | 'approvalMode' | 'command'>
  mapping?: MappingBinding
  /** The team this run belongs to (AGENT_TEAMS_PLAN): the lead's conversation or one of its tasks. */
  team?: DeliveryRun['team']
  /** Called once the turn is over, with how it ended and what the agent said:
   *  Ambio records the answer for the agent (DECISIONS 2026-11-16). */
  ended?: (run: DeliveryRun, events: DeliveryEvent[]) => Promise<void> | void
}

/** How long a streaming host is given to end its own turn on Stop. */
const STREAM_STOP_GRACE = 5000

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
  private live = new Map<string, { child: ChildProcess; run: DeliveryRun }>()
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
  /** Old Antigravity CLI receipts retain print, including after a restart. */
  conversationTransport(workspaceId: string, threadId: string, hostId: string): 'acp' | 'print' | undefined {
    const run = this.list(workspaceId).filter(run => run.threadId === threadId && run.hostId === hostId).sort((a, b) => a.startedAt - b.startedAt)[0]
    return run ? run.transport ?? 'print' : undefined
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
    if (typeof text !== 'string' || !text.trim() || text.length > 16000) throw new Error('Enter a message of up to 16,000 characters.')
    text = text.trim()
    const stream = this.streams.get(key)
    if (stream) return stream.send(randomUUID(), text)
    const codex = this.codex.get(key)
    if (codex) {
      await codex.steer(text)
      fs.appendFileSync(this.eventsFile(key), `${JSON.stringify({ at: Date.now(), kind: 'sent', text })}\n`)
      return
    }
    const client = this.acp.get(key)
    if (!(client instanceof AcpClient)) throw new Error('This run is not accepting input. Your draft is kept.')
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
  hasActiveHost(hostId: string): boolean {
    if ([...this.starting.values()].some(run => run.hostId === hostId) ||
        [...this.live.values()].some(({ run }) => run.hostId === hostId)) return true
    return this.savedRuns().some(run => {
      if (run.hostId !== hostId || !run.pid || !['starting', 'running', 'stopping'].includes(run.state)) return false
      try { process.kill(run.pid, 0); return true }
      catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
    })
  }
  list(workspaceId: string): DeliveryRun[] {
    return this.savedRuns().filter(saved => saved.workspaceId === workspaceId).map(saved => {
      // The Antigravity ACP agent's runs belong to Antigravity CLI conversations on its ACP connection.
      const run = saved.hostId === 'antigravity-acp' ? { ...saved, hostId: currentClientId(saved.hostId), transport: saved.transport ?? 'acp' as const } : saved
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
  /** Moving or removing a project waits for the agents Ambio runs in it. */
  assertRootAvailable(rootPath: string): void {
    const root = fs.realpathSync(rootPath)
    if ([...this.starting.values()].some(run => run.rootPath === root) || [...this.live.values()].some(({ run }) => fs.realpathSync(run.rootPath) === root)) throw new Error('An agent is working in this project. Stop it or wait for it to finish first.')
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
    const run: DeliveryRun = {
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
      this.launch(input, run, { args: input.args, stdin, sdk: input.sdk, resumed: !!input.resumed, acp: !!input.acp }, settle, fail)
    })
  }

  /** One attempt at a turn. A continued session that will not start is tried once more, fresh. */
  private launch(input: RunInput, run: DeliveryRun, attempt: { args: string[]; stdin?: string; sdk?: ClaudeSdkPlan; resumed: boolean; acp?: boolean }, settle: () => void, fail: (error: Error) => void): void {
    const key = run.key
    const rootPath = run.rootPath
    const readOnly = !!input.readOnly
    const env = deliveryLauncherEnvironment(input.launcher, { ...process.env, AMBIO_WORKSPACE_ID: input.workspaceId, AMBIO_AGENT_HOST: input.hostId })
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
    let sdkStream: ClaudeSdkStream | undefined
    let sdkOutput: (message: SDKMessage) => { ended?: boolean; failed?: boolean } = () => ({})
    let sdkError: (error: unknown) => void = launchFailed
    let sdkClosed: () => void = () => {}
    const attach = (child: ChildProcess, childEnv: NodeJS.ProcessEnv) => {
      this.starting.delete(key)
      this.live.set(key, { child, run })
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
      let pending = ''
      const decoder = new StringDecoder('utf8')
      let reported = 0
      let eventBytes = 0
      let compactAt = 4 * 1024 * 1024
      // Whether the agent got as far as saying or doing something. A host
      // reports a session it cannot continue as an error, which is not that.
      let spoke = false
      // Set when this attempt is given up for another: what it says after
      // that belongs to no turn.
      let superseded = false
      const reportedFileSteps = new Map<string, string>()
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
      // What the agent is thinking or running, for its cursor on the map:
      // the latest line, at most a few times a second.
      let lastThought = ''
      let lastThoughtAt = 0
      const thought = (text: string, at: number, live = false) => {
        if (input.mapping) return
        const said = thoughtLine(text, live)
        if (!said || said === lastThought || at - lastThoughtAt < 400) return
        lastThought = said
        lastThoughtAt = at
        this.onFileStep?.({ workspaceId: run.workspaceId, threadId: run.threadId ?? run.messageId,
          itemId: `thought:${at}`, runId: run.key, at, targets: [], agent: run.hostId, rootPath: run.rootPath, thought: said })
      }
      const titled = (title: string, source: ConversationTitleSource) => {
        if (!input.mapping) this.onTitle?.({ workspaceId: run.workspaceId, threadId: run.threadId ?? run.messageId, title, source })
      }
      const report = (written: Omit<DeliveryEvent, 'at'>) => {
        if (superseded) return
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
        const phase = event.kind === 'tool' ? liveFileStepPhase(event.status) : undefined
        const itemId = event.id ?? (targets.length ? `file:${reported}` : undefined)
        const line = `${JSON.stringify({ at, ...event, id: itemId, fileTargets: targets.length ? targets : undefined })}\n`
        fs.appendFileSync(this.eventsFile(key), line)
        this.changed(run.workspaceId, key)
        if (event.kind === 'thinking' && event.text) thought(event.text, at, !!event.live)
        else if (event.kind === 'tool' && !targets.length && event.text && phase === 'running') thought(event.text, at)
        if (itemId && phase) {
          const previous = reportedFileSteps.get(itemId)
          const signature = JSON.stringify([phase, targets])
          if (signature !== previous && (previous || (phase !== 'failed' && targets.length))) {
            reportedFileSteps.set(itemId, signature)
            this.onFileStep?.({ workspaceId: run.workspaceId, threadId: run.threadId ?? run.messageId,
              itemId, runId: run.key, at, targets, agent: run.hostId, rootPath: run.rootPath,
              ...(run.mappingAttemptId ? { mapping: true } : {}),
              ...(phase === 'completed' ? {} : { phase }) })
          }
        }
        eventBytes += Buffer.byteLength(line)
        // Deltas replace activity items; do not retain an ever-growing series of full snapshots.
        if (eventBytes > compactAt) {
          const snapshot = this.events(run.workspaceId, key).map(event => JSON.stringify(event)).join('\n') + '\n'
          fs.writeFileSync(this.eventsFile(key), snapshot, { mode: 0o600 })
          eventBytes = Buffer.byteLength(snapshot); compactAt = Math.max(4 * 1024 * 1024, eventBytes * 2)
        }
        if (input.codex) this.onRunUpdate?.(run.workspaceId, key)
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
        onSession: session, onEvent: report, onCommands: input.onCommands,
      }
      const acp = input.muse ? new MuseClient({ ...protocolTurn, ...input.muse }) : !(attempt.acp && input.acp) ? undefined : new AcpClient({
        ...protocolTurn, ...input.acp, authentication: input.driver?.acpAuthentication,
        mapping: !!input.mapping,
        onUsage: usage => { run.usage = usage; this.save(run) },
        onSteering: ready => {
          if (!input.acp?.steering) return
          run.canSteer = ready && run.state === 'running'
          this.save(run)
        },
      })
      let released = false
      const releaseQuestions = () => { if (!released) { released = true; void this.releaseQuestions(run).catch(() => {}) } }
      // Messages sent into a streaming host's turn, until it takes each in.
      const waiting = new Map<string, { text: string; resolve(): void; reject(error: Error): void }>()
      const askPermission: AskPermission = async (question, signal) => {
        if (input.mapping || run.state !== 'running' || signal.aborted) return false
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
      const codex = input.codex ? new CodexAppServer({
        ...protocolTurn, ...input.codex,
        onReady: ready => { run.canSteer = ready && run.state === 'running'; this.save(run) },
        onServer: version => { run.serverVersion = version; this.save(run) },
        onThreadName: name => titled(cleanTitle(name), 'native'),
        onUsage: usage => { run.usage = usage; this.save(run) },
        approve: askPermission,
      }) : undefined
      const protocol = codex ?? acp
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
      const readOutput = (output: ReturnType<AgentDriver['read']>) => {
        if (output.failure) { failureHint = mergeFailure(output.failure, failureHint); if (output.failure.class === 'usage_limit') noteFailure(output.failure) }
        // One sign-in action per turn, however many ways the host says so.
        const read = signInRequired ? { ...output, events: output.events.filter(event => !event.signIn) } : output
        if (read.events.some(event => event.signIn)) signInRequired = true
        if (read.sessionId) session(read.sessionId)
        if (read.usage) { run.usage = read.usage; this.save(run) }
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
        // Pending tool starts arrive inside the same streaming message before the whole
        // message lands, so keep the streaming IDs open until the whole message replaces them.
        let events = read.events
        const pendingToolsOnly = !read.ended && events.length > 0 && events.every(event => event.kind === 'tool' && event.status === 'pending')
        if (pendingToolsOnly) {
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
        if (sent) { waiting.delete(read.delivered!); report({ kind: 'sent', text: sent.text.replace(/\s+/g, ' ').trim().slice(0, 1200) }); sent.resolve() }
      }
      sdkOutput = message => {
        const read = input.driver!.readMessage!(message)
        if (read.ended) sdkEnded = true
        const failed = read.events.some(event => event.kind === 'error')
        if (failed) sdkFailure = true
        readOutput(read)
        return { ended: read.ended, failed }
      }
      sdkError = error => {
        if (run.state !== 'stopping' && !sdkFailure) report({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
        sdkFailure = true
      }
      sdkClosed = () => {
        this.streams.delete(key)
        if (run.canSteer) { run.canSteer = false; this.save(run) }
        releaseQuestions()
      }
      const understand = (chunk: Buffer) => {
        if (!input.driver && !protocol) return
        pending += decoder.write(chunk)
        const lines = pending.split(/\r?\n/)
        pending = lines.pop() ?? ''
        if (pending.length > 1024 * 1024) pending = ''
        for (const line of lines) {
          if (protocol) { protocol.receive(line); continue }
          try { readOutput(input.driver!.read(line)) } catch { /* ignore an unrecognized message */ }
        }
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
          if (output.startupError) {
            startupError = output.startupError
            protocol?.close(startupError)
            if (child.pid && child.exitCode === null && child.signalCode === null) {
              void terminateAgentProcess(child.pid, true).catch(() => { child.kill() })
            }
            report({ kind: 'error', text: startupError })
            return
          }
          for (const event of output.events) report(event)
        }
      }
      let printSignIn = false
      const print = input.hostId === 'antigravity-cli' && !attempt.acp
      // agy can emit its own interactive OAuth prompt during a print turn.
      // Read complete lines before logging so its sign-in URL stays private.
      const capture = (stream: ChildProcess['stdout'], interpret: (chunk: Buffer) => void) => {
        const consume = (chunk: Buffer) => { output(chunk); interpret(chunk) }
        if (!print) { stream?.on('data', consume); return () => {} }
        const text = new StringDecoder('utf8')
        let buffered = ''
        const line = (value: string) => {
          if (printSignIn) return
          if (antigravityPrintSignInRequired(value)) {
            printSignIn = true
            const event = antigravitySignInError()
            report(event)
            output(Buffer.from(event.text + '\n'))
            if (child.pid && child.exitCode === null && child.signalCode === null) {
              void terminateAgentProcess(child.pid, true).catch(() => { child.kill() })
            }
            return
          }
          if (/^\s*https:\/\/accounts\.google\.com\/o\/oauth2\//i.test(value)) return
          consume(Buffer.from(value))
        }
        stream?.on('data', chunk => {
          if (printSignIn) return
          buffered += text.write(chunk)
          const lines = buffered.split('\n')
          buffered = lines.pop() ?? ''
          for (const complete of lines) line(complete + '\n')
          if (buffered.length > 1024 * 1024) buffered = ''
        })
        return () => { if (buffered) line(buffered + text.end() + '\n') }
      }
      // The SDK reads a Claude run's stdout itself; Ambio only logs it.
      const flushStdout = capture(child.stdout, attempt.sdk ? () => {} : understand)
      const flushStderr = capture(child.stderr, understandError)
      child.stdin?.on('error', () => { /* An early host exit is reported by close. */ })
      child.once('error', error => {
        if (run.state === 'starting') fail(error)
        else { run.state = 'failed'; run.detail = `Agent process failed: ${error.message}`; endFailure = failureFrom(error.message); this.save(run) }
      })
      child.once('spawn', async () => {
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
          const finish = () => { this.acp.delete(key); this.codex.delete(key); try { child.stdin?.end() } catch { /* already gone */ }; setTimeout(() => { if (this.live.has(key)) child.kill() }, 3000).unref() }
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
            if (startupError) return
            const event: Omit<DeliveryEvent, 'at'> = error instanceof CodexAuthError
              ? { kind: 'error', text: error.message, signIn: 'codex' }
              : input.hostId === 'antigravity-cli' && antigravityAcpSignInRequired(error)
                ? antigravitySignInError() : { kind: 'error', text: error instanceof Error ? error.message : String(error) }
            acpError = event.text
            report(event)
            if (!pauseMapping()) finish()
          }
          const turned = (outcome: AcpOutcome): void => {
            acpStopReason = outcome.stopReason
            if (run.resumed !== outcome.resumed) { run.resumed = outcome.resumed; this.save(run) }
            if (!pauseMapping()) finish()
          }
          void protocol.run().then(turned, failed)
        } else if (attempt.sdk) {
          if (sdkStream) {
            const stream = sdkStream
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
          }
        } else child.stdin?.end(attempt.stdin)
        settle()
      })
      child.once('close', async (code, signal) => {
        try {
        if (mappingTimer) clearInterval(mappingTimer)
        sdkStream?.close()
        await sdkStream?.done
        // A last line with no newline is still something the agent said.
        flushStdout()
        flushStderr()
        pending += decoder.end()
        if (pending) understand(Buffer.from('\n'))
        if (pendingError) understandError(Buffer.from('\n'))
        unfollow?.()
        acp?.close()
        codex?.close()
        // The host's own name for the session, which it may write just after the turn.
        const sessionTitle = input.driver?.sessionTitle
        if (sessionTitle && run.sessionId && !input.mapping) {
          const look = () => { try { const name = sessionTitle(run.sessionId!, childEnv); if (name) titled(cleanTitle(name), 'native') } catch { /* best effort */ } }
          look(); setTimeout(look, 15000).unref()
        }
        releaseQuestions()
        this.acp.delete(key)
        this.mappingContinuations.delete(key)
        delete run.mappingPaused
        this.streams.get(key)?.close()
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
        } else if (attempt.resumed && (code !== 0 || sdkFailure || (attempt.sdk && !sdkEnded)) && !spoke && !signInRequired && input.fresh && !input.command && !input.sdk?.command && !input.acp?.command) {
          // The session could not be continued (expired, removed, or made by
          // another version). Nothing was said, so nothing is lost by starting
          // the same turn fresh: Ambio still hands it the conversation.
          this.forgetSession(run)
          const fresh = input.fresh()
          superseded = true
          run.resumed = false; run.sessionId = fresh.sessionId; run.state = 'starting'; run.detail = 'The earlier session could not be continued. Starting fresh…'
          this.save(run); this.rememberSession(run)
          fs.writeFileSync(this.eventsFile(key), '', { mode: 0o600 })
          fs.appendFileSync(run.logPath, '\n[Ambio] The earlier session could not be continued; starting this turn fresh.\n')
          this.launch(input, run, { ...fresh, resumed: false }, settle, fail)
          return
        } else if (acp && acpStopReason === undefined && !spoke && input.fresh && !input.command && !input.acp?.command) {
          // The agent could not hold an ACP session at all (an older version,
          // a preview turned off). Its print mode still can run the turn.
          const fresh = input.fresh()
          superseded = true
          run.resumed = false; run.sessionId = fresh.sessionId; run.transport = 'print'; run.state = 'starting'; run.detail = 'Starting the agent in print mode…'
          this.save(run)
          fs.writeFileSync(this.eventsFile(key), '', { mode: 0o600 })
          fs.appendFileSync(run.logPath, `\n[Ambio] The agent session could not start${acpError ? ` (${acpError})` : ''}; running this turn in print mode.\n`)
          this.launch(input, run, { ...fresh, resumed: false }, settle, fail)
          return
        } else if (printSignIn) {
          run.state = 'failed'; run.detail = antigravitySignInError().text
          endFailure = { class: 'auth', message: run.detail, retryable: false }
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
        if (input.ended) {
          try { await input.ended({ ...run }, this.events(run.workspaceId, key)) }
          catch (error) { try { fs.appendFileSync(run.logPath, `\n[Ambio] Could not record this turn's answer: ${error instanceof Error ? error.message : String(error)}\n`) } catch { /* the log is best effort */ } }
        }
        this.save(run)
        if (input.codex) this.onRunUpdate?.(run.workspaceId, key)
        } finally {
          resolveFinished()
          if (this.finished.get(key) === finished) this.finished.delete(key)
        }
      })
      return { askPermission }
    }
    try {
      input.driver?.preflight?.(readOnly, env, process.platform)
      const startProtocol = input.driver?.startProtocol
      if (!attempt.sdk || !startProtocol) {
        attach(spawnChild(attempt.args, env), env)
        return
      }
      this.starting.set(key, run)
      const plan = attempt.sdk
      let askPermission: AskPermission | undefined
      void checkClaudeVersion(input.launcher, rootPath, env).then(() => startProtocol({
        plan, executable: input.launcher.command, cwd: rootPath, env,
        ...(input.mapping ? {} : { ask: (question, signal) => askPermission?.(question, signal) ?? Promise.resolve(false) }),
        spawn: options => {
          const child = spawnChild(options.args, options.env)
          askPermission = attach(child, options.env).askPermission
          return child
        },
        onMessage: message => sdkOutput(message),
        onCommands: input.onCommands,
        onError: error => sdkError(error),
        onClosed: () => sdkClosed(),
        onStream: stream => { sdkStream = stream },
      })).catch(error => sdkError(error))
    } catch (error) { launchFailed(error) }
  }
  async stop(workspaceId: string, key: string): Promise<void> {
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
    if (codex) {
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
  async stopAll(): Promise<void> { await Promise.allSettled([...this.live].map(([key, { run }]) => this.stop(run.workspaceId, key))) }
}
