import fs from 'node:fs'
import os from 'node:os'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { compareVersions, type AgentVersion } from '../src/shared/agentVersions.ts'
import { ANTIGRAVITY_CLI_ENV, type DriverLauncher } from './agentDrivers.ts'

/**
 * Which version of each agent CLI is installed, whether a newer one is out,
 * and updating it.
 *
 * Ambio runs the person's own CLIs, and a CLI only updates itself in its own
 * interactive sessions (and Antigravity's updater is off in Ambio's runs), so
 * someone who only uses Ambio would stay on an old version and never be
 * offered newer models. Ambio therefore updates them the way they were
 * installed: npm for an npm install, the CLI's own `update` command for its
 * own installer. An install another package manager owns is left to it.
 */

export type InstallMethod =
  | { kind: 'npm'; prefix: string; package: string }
  | { kind: 'own' }
  | { kind: 'manual'; command: string }

const NPM: Record<string, string> = {
  'claude-code': '@anthropic-ai/claude-code', codex: '@openai/codex', 'copilot-cli': '@github/copilot', grok: '@xai-official/grok',
}
/** CLIs whose own installer ships the same release numbers as their npm package. */
const NPM_NUMBERS = new Set(['codex', 'copilot-cli'])
const CLAUDE_RELEASES = 'https://downloads.claude.ai/claude-code-releases'

const HOUR = 3_600_000
const LATEST_TTL = HOUR
const SWEEP_EVERY = 4 * HOUR
/** After a failed update, or one whose newest version nothing publishes, wait this long. */
const ATTEMPT_EVERY = 24 * HOUR

/** The CLI's own file: a script Node runs is the one an update replaces, not Node. */
const programFile = (launcher: DriverLauncher) => launcher.bundledNode && launcher.args[0] ? launcher.args[0] : launcher.command

/** How a CLI got onto this computer, from where its program is. */
export function installMethod(hostId: string, launcher: DriverLauncher, realpath: (file: string) => string = file => { try { return fs.realpathSync(file) } catch { return file } }): InstallMethod {
  const file = programFile(launcher)
  const real = realpath(file)
  const path = `${file}\n${real}`.replace(/\\/g, '/')
  // Both name their package in the folder it is unpacked to.
  const brew = /\/(Cellar|Caskroom)\/([^/\n]+)\//.exec(path)
  if (brew) return { kind: 'manual', command: `brew upgrade ${brew[1] === 'Caskroom' ? '--cask ' : ''}${brew[2]}` }
  if (/\/WinGet\//i.test(path)) {
    const id = /\/WinGet\/Packages\/([^/\n]+?)_Microsoft\.Winget\.Source/i.exec(path)?.[1]
    return { kind: 'manual', command: id ? `winget upgrade ${id}` : 'winget upgrade' }
  }
  const name = NPM[hostId]
  const marker = name && `${sep}node_modules${sep}${name.replace('/', sep)}${sep}`
  const at = marker ? real.indexOf(marker) : -1
  if (name && at > 0) {
    // Another manager's global folder also ends in node_modules; npm must not write into it.
    const manager = /\/(?:\.?pnpm|\.bun|\.volta|\.yarn|yarn|mise)\//i.exec(path)?.[0].replace(/[/.]/g, '').toLowerCase()
    if (manager) return { kind: 'manual', command: manager === 'volta' ? `volta install ${name}` : manager === 'yarn' ? `yarn global add ${name}` : manager === 'mise' ? 'mise upgrade' : `${manager} add -g ${name}@latest` }
    const root = real.slice(0, at)
    // Unix keeps global packages in <prefix>/lib/node_modules, Windows in <prefix>/node_modules.
    return { kind: 'npm', package: name, prefix: basename(root) === 'lib' ? dirname(root) : root }
  }
  if (/\/node_modules\//.test(path)) return { kind: 'manual', command: `npm install -g ${name ?? hostId}@latest` }
  return { kind: 'own' }
}

export interface CommandResult { code: number | null; stdout: string; stderr: string; timedOut?: boolean }
type RunCommand = (launcher: DriverLauncher, args: string[], timeoutMs: number, env?: Readonly<Record<string, string>>, outlives?: boolean) => Promise<CommandResult>

/**
 * `outlives` keeps the program going when Ambio closes: an update stopped
 * halfway leaves a broken CLI. Its output goes to a file, since writing to a
 * pipe nobody holds any more would end it.
 */
const runCommand: RunCommand = (launcher, args, timeoutMs, extra, outlives = false) => new Promise(resolve => {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
  if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
  else delete env.ELECTRON_RUN_AS_NODE
  // npm's install scripts and native updaters look for their own tools on PATH.
  if (isAbsolute(launcher.command)) {
    const key = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'PATH'
    env[key] = [dirname(launcher.command), env[key]].filter(Boolean).join(process.platform === 'win32' ? ';' : ':')
  }
  const options = { cwd: os.tmpdir(), env, windowsHide: true, shell: false }
  if (outlives) {
    const log = join(os.tmpdir(), `ambio-agent-update-${randomUUID()}.log`), output = fs.openSync(log, 'w')
    let timedOut = false
    const child = spawn(launcher.command, [...launcher.args, ...args], { ...options, detached: true, stdio: ['ignore', output, output] })
    fs.closeSync(output)
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    const finish = (code: number | null, failure = '') => {
      clearTimeout(timer)
      let text = ''
      try { text = fs.readFileSync(log, 'utf8').slice(-65536); fs.rmSync(log, { force: true }) } catch { /* the outcome is read from the program itself */ }
      resolve({ code, stdout: '', stderr: text || failure, timedOut })
    }
    child.once('error', error => finish(null, error.message))
    child.once('close', code => finish(code))
    return
  }
  const child = spawn(launcher.command, [...launcher.args, ...args], { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = '', timedOut = false
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout = (stdout + chunk).slice(-65536) })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-65536) })
  const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
  child.once('error', error => { clearTimeout(timer); resolve({ code: null, stdout, stderr: stderr || error.message }) })
  child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr, timedOut }) })
})

/** The line of a failure worth showing: the last one that names an error, else the last line. */
export function failureLine(output: string): string {
  // eslint-disable-next-line no-control-regex
  const lines = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  return (lines.findLast(line => /error|cannot|denied|not found|failed/i.test(line) && !/complete log/i.test(line)) ?? lines.at(-1) ?? '').slice(0, 300)
}

/** What the person set in Claude Code: its release channel, and whether they turned updates off. */
export function claudeUpdateSettings(home: string, env: NodeJS.ProcessEnv = process.env): { channel: 'latest' | 'stable'; off: boolean } {
  let settings: { autoUpdatesChannel?: unknown; env?: Record<string, unknown> } = {}
  try { settings = JSON.parse(fs.readFileSync(join(env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'), 'settings.json'), 'utf8')) ?? {} } catch { /* none written */ }
  const on = (name: string) => { const value = env[name] ?? settings.env?.[name]; return value !== undefined && !['', '0', 'false'].includes(String(value).toLowerCase()) }
  return { channel: settings.autoUpdatesChannel === 'stable' ? 'stable' : 'latest', off: on('DISABLE_AUTOUPDATER') || on('DISABLE_UPDATES') }
}

/** Windows cannot replace a running program, and npm leaves a broken install when it tries. */
function programInUse(file: string): boolean {
  if (process.platform !== 'win32') return false
  try { fs.closeSync(fs.openSync(file, 'r+')); return false }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EBUSY' }
}

interface Target { id: string; label: string; available: boolean; launcher?: DriverLauncher }
interface Known { key: string; installed?: string; startError?: string; probing?: Promise<void> }

export interface AgentVersionsOptions {
  directory: string
  targets(): Target[]
  /** A turn is running or starting with this agent. */
  hasActiveRun(hostId: string): boolean
  autoUpdate(): boolean
  /** The npm program to run: its CLI script, started with Node. */
  npm(prefix: string): DriverLauncher | undefined
  onChanged(versions: AgentVersion[]): void
  /** A CLI was replaced: whatever was read from the old one is out of date. */
  onUpdated(hostId: string): void
  fetch(url: string): Promise<{ ok: boolean; text(): Promise<string> }>
  run?: RunCommand
  inUse?(file: string): boolean
  home?: string
  now?(): number
}

export class AgentVersions {
  private options: AgentVersionsOptions
  private known = new Map<string, Known>()
  private latest = new Map<string, { version?: string; expires: number; lookup?: Promise<void> }>()
  private updates = new Map<string, Promise<AgentVersion>>()
  private errors = new Map<string, string>()
  private timers: ReturnType<typeof setTimeout>[] = []

  constructor(options: AgentVersionsOptions) { this.options = options }

  private get run() { return this.options.run ?? runCommand }
  private get home() { return this.options.home ?? os.homedir() }
  private now() { return this.options.now?.() ?? Date.now() }
  private installed() { return this.options.targets().filter((target): target is Target & { launcher: DriverLauncher } => target.available && !!target.launcher) }
  private env(hostId: string) { return hostId === 'antigravity-cli' ? ANTIGRAVITY_CLI_ENV : undefined }

  /** What is known now. Anything new or replaced since is read in the background and announced. */
  list(): AgentVersion[] {
    return this.installed().map(target => {
      void this.probe(target)
      void this.lookUp(target)
      return this.describe(target)
    })
  }

  /** Everything read again, past what is remembered. */
  async check(): Promise<AgentVersion[]> {
    const targets = this.installed()
    await Promise.all(targets.flatMap(target => [this.probe(target, true), this.lookUp(target, true)]))
    return targets.map(target => this.describe(target))
  }

  /** Resolves once no update is replacing this agent's program. */
  async settled(hostId: string): Promise<void> { await this.updates.get(hostId)?.catch(() => {}) }

  private describe(target: Target & { launcher: DriverLauncher }): AgentVersion {
    const known = this.known.get(target.id), latest = this.latest.get(target.id)?.version
    const method = installMethod(target.id, target.launcher)
    return {
      hostId: target.id, installed: known?.installed, latest,
      behind: !!known?.installed && !!latest && compareVersions(latest, known.installed) > 0,
      ...(known?.probing ? { checking: true } : {}), ...(this.updates.has(target.id) ? { updating: true } : {}),
      updater: method.kind === 'manual' ? 'manual' : 'ambio', ...(method.kind === 'manual' ? { command: method.command } : {}),
      ...(known?.startError ? { startError: known.startError } : {}),
      ...(this.errors.has(target.id) ? { updateError: this.errors.get(target.id) } : {}),
    }
  }

  private announce() { this.options.onChanged(this.installed().map(target => this.describe(target))) }

  /** A program is asked its version once, and again when its file changes. */
  private probe(target: Target & { launcher: DriverLauncher }, fresh = false): Promise<void> {
    const file = target.launcher.args[0] ?? target.launcher.command
    let stamp = ''
    try { const stat = fs.statSync(file); stamp = `${stat.mtimeMs}:${stat.size}` } catch { /* it says so when started */ }
    const key = JSON.stringify([target.launcher.command, target.launcher.args, stamp])
    const before = this.known.get(target.id)
    if (before?.key === key && (before.probing || !fresh)) return before.probing ?? Promise.resolve()
    const known: Known = { key, ...(before?.key === key ? { installed: before.installed, startError: before.startError } : {}) }
    known.probing = this.run(target.launcher, ['--version'], 15_000, this.env(target.id)).then(result => {
      const version = /\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?/.exec(result.stdout)?.[0]
      known.installed = result.code === 0 ? version : undefined
      // A slow answer says nothing about whether it works.
      known.startError = result.code === 0 || result.timedOut ? undefined : failureLine(result.stderr || result.stdout) || `It stopped with exit code ${result.code}.`
    }).finally(() => { known.probing = undefined; if (this.known.get(target.id) === known) this.announce() })
    this.known.set(target.id, known)
    return known.probing
  }

  private latestUrl(target: Target & { launcher: DriverLauncher }): string | undefined {
    const method = installMethod(target.id, target.launcher)
    const channel = target.id === 'claude-code' ? claudeUpdateSettings(this.home).channel : 'latest'
    if (target.id === 'claude-code' && method.kind !== 'npm') return `${CLAUDE_RELEASES}/${channel}`
    const name = NPM[target.id]
    return name && (method.kind === 'npm' || NPM_NUMBERS.has(target.id)) ? `https://registry.npmjs.org/${name.replace('/', '%2F')}/${channel}` : undefined
  }

  private lookUp(target: Target & { launcher: DriverLauncher }, fresh = false): Promise<void> {
    const before = this.latest.get(target.id)
    if (before?.lookup) return before.lookup
    if (!fresh && before && before.expires > this.now()) return Promise.resolve()
    const url = this.latestUrl(target)
    if (!url) return Promise.resolve()
    const entry: { version?: string; expires: number; lookup?: Promise<void> } = { version: before?.version, expires: 0 }
    this.latest.set(target.id, entry)
    entry.lookup = (async () => {
      let version: string | undefined
      try {
        const response = await this.options.fetch(url)
        const text = response.ok ? (await response.text()).trim() : ''
        const found = text.startsWith('{') ? (JSON.parse(text) as { version?: unknown }).version : text
        if (typeof found === 'string' && /^\d+\.\d+\.\d+[\w.-]*$/.test(found)) version = found
      } catch { /* offline: what was last known stands */ }
      entry.version = version ?? entry.version
      entry.expires = this.now() + (version ? LATEST_TTL : LATEST_TTL / 12)
    })().finally(() => { entry.lookup = undefined; this.announce() })
    return entry.lookup
  }

  /** Install the newest version. Requests for the same agent share one update. */
  update(hostId: string): Promise<AgentVersion> {
    const running = this.updates.get(hostId)
    if (running) return running
    // Claimed before the first await, so a turn that starts now waits for it.
    const work = Promise.resolve().then(() => this.install(hostId)).finally(() => { this.updates.delete(hostId); this.announce() })
    this.updates.set(hostId, work)
    this.announce()
    return work.then(() => { const target = this.installed().find(item => item.id === hostId); return target ? this.describe(target) : { hostId, behind: false, updater: 'ambio' as const } })
  }

  private async install(hostId: string): Promise<AgentVersion> {
    const target = this.installed().find(item => item.id === hostId)
    if (!target) throw new Error('This agent is not installed on this computer.')
    const fail = (message: string) => { this.errors.set(hostId, message); return this.describe(target) }
    this.errors.delete(hostId)
    const method = installMethod(hostId, target.launcher)
    if (method.kind === 'manual') return fail(`Another program manages this install. Run ${method.command} to update it.`)
    if (this.options.hasActiveRun(hostId)) return fail('It is working right now. Update it when it finishes.')
    await Promise.all([this.probe(target), this.lookUp(target)])
    const from = this.known.get(hostId)?.installed, latest = this.latest.get(hostId)?.version
    let result: CommandResult
    if (method.kind === 'npm') {
      if ((this.options.inUse ?? programInUse)(programFile(target.launcher))) return fail('It is open in another window. Close it there, then update.')
      const npm = this.options.npm(method.prefix)
      if (!npm) return fail(`Ambio could not find npm. Run npm install -g ${method.package}@latest to update it.`)
      result = await this.run(npm, ['install', '-g', '--prefix', method.prefix, '--no-fund', '--no-audit', `${method.package}@${latest ?? 'latest'}`], 10 * 60_000, undefined, true)
    } else result = await this.run(target.launcher, ['update'], 10 * 60_000, undefined, true)
    this.options.onUpdated(hostId)
    const after = this.installed().find(item => item.id === hostId)
    if (!after) return fail('The update left no working program behind. Install it again.')
    await this.probe(after, true)
    const now = this.known.get(hostId)?.installed
    // The program itself says whether the update worked, whatever the updater printed.
    const worked = latest ? !!now && compareVersions(now, latest) >= 0 : result.code === 0
    if (!worked) return fail(result.timedOut ? 'The update took too long and was stopped.' : failureLine(result.stderr || result.stdout) || `The update finished, but it is still ${now ?? from ?? 'the old version'}.`)
    return this.describe(after)
  }

  // ─── Keeping them up to date ───────────────────────────────────────────────

  private file() { return join(this.options.directory, 'agent-updates.json') }
  /** The last automatic attempt per agent, kept so a restart does not repeat it. */
  private attempts(): Record<string, { at: number; version?: string }> {
    try { const value = JSON.parse(fs.readFileSync(this.file(), 'utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value : {} } catch { return {} }
  }
  private record(hostId: string, version?: string) {
    const temporary = `${this.file()}.${randomUUID()}.tmp`
    try {
      fs.mkdirSync(this.options.directory, { recursive: true })
      fs.writeFileSync(temporary, JSON.stringify({ ...this.attempts(), [hostId]: { at: this.now(), version } }, null, 2))
      fs.renameSync(temporary, this.file())
    } catch { fs.rmSync(temporary, { force: true }) }
  }

  /** Update every idle agent that is behind, one at a time. */
  async sweep(): Promise<void> {
    if (!this.options.autoUpdate()) return
    await this.check()
    for (const target of this.installed()) {
      if (!this.options.autoUpdate()) return
      const { installed, latest, behind, updater } = this.describe(target)
      const method = installMethod(target.id, target.launcher)
      if (updater === 'manual' || !installed || (latest ? !behind : method.kind !== 'own')) continue
      if (target.id === 'claude-code' && claudeUpdateSettings(this.home).off) continue
      if (this.options.hasActiveRun(target.id) || method.kind === 'npm' && (this.options.inUse ?? programInUse)(programFile(target.launcher))) continue
      const last = this.attempts()[target.id]
      if (last && last.version === latest && this.now() - last.at < ATTEMPT_EVERY) continue
      this.record(target.id, latest)
      await this.update(target.id).catch(() => {})
    }
  }

  /** The first sweep waits for the app to settle; later ones also catch agents that were busy. */
  start(firstMs = 60_000): void {
    const next = (delay: number) => { const timer = setTimeout(() => { void this.sweep().catch(() => {}).finally(() => next(SWEEP_EVERY)) }, delay); timer.unref?.(); this.timers = [timer] }
    next(firstMs)
  }
  stop(): void { this.timers.forEach(clearTimeout); this.timers = [] }
}

/** npm's own script, beside the packages it installed or beside Node. */
export function findNpm(prefix: string, node: string): DriverLauncher | undefined {
  const homes = [prefix, ...(isAbsolute(node) ? [dirname(node), dirname(dirname(node))] : [])]
  const script = homes.flatMap(home => [join(home, 'node_modules', 'npm', 'bin', 'npm-cli.js'), join(home, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]).find(file => fs.existsSync(file))
  if (!script) return undefined
  const besidePrefix = [join(prefix, process.platform === 'win32' ? 'node.exe' : join('bin', 'node'))].find(file => fs.existsSync(file))
  return { command: besidePrefix ?? node, args: [script] }
}
