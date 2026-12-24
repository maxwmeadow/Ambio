import fs from 'node:fs'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { AgentCommand } from '../src/shared/agentCommands.ts'
import type { DriverLauncher } from './agentDrivers.ts'
import { AcpClient } from './acpClient.ts'
import { ANTIGRAVITY_CLI_ENV } from './agentDrivers.ts'
import { CodexAppServer } from './codexAppServer.ts'
import { askMuse } from './museHeadless.ts'
import { claudeSdkCommands } from './claudeAgentSdk.ts'
import { deliveryLauncherEnvironment } from './agentDelivery.ts'

/** Initial inventory for Message Agent. Live sessions can replace this discovery snapshot. */

/** A markdown file's frontmatter field, or undefined. */
function frontmatter(text: string, field: string): string | undefined {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
  const found = block && new RegExp(`^${field}:\\s*(.+)$`, 'm').exec(block[1])
  return found ? found[1].trim().replace(/^["']|["']$/g, '') : undefined
}

/** The first line of a file's body, as a description when it declares none. */
function firstLine(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').split(/\r?\n/).map(line => line.trim()).find(Boolean)?.replace(/^#+\s*/, '').slice(0, 160) ?? ''
}

function markdownFiles(directory: string, depth = 0): string[] {
  if (depth > 3) return []
  let entries: fs.Dirent[]
  try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { return [] }
  return entries.flatMap(entry => entry.isDirectory() ? markdownFiles(join(directory, entry.name), depth + 1)
    : entry.isFile() && entry.name.endsWith('.md') ? [join(directory, entry.name)] : [])
}

/** Claude Code's custom commands and skills, the project's before the user's. */
export function claudeCommands(root: string, home: string): AgentCommand[] {
  const found = new Map<string, AgentCommand>()
  for (const base of [join(root, '.claude'), join(home, '.claude')]) {
    for (const file of markdownFiles(join(base, 'commands'))) {
      // A command in a subfolder is named folder:name.
      const name = relative(join(base, 'commands'), file).replace(/\.md$/, '').split(/[\\/]/).join(':')
      if (found.has(name)) continue
      let text = ''
      try { text = fs.readFileSync(file, 'utf8') } catch { continue }
      const inputHint = frontmatter(text, 'argument-hint')
      found.set(name, { name, description: frontmatter(text, 'description') ?? firstLine(text), ...(inputHint ? { inputHint } : {}) })
    }
    let skills: fs.Dirent[] = []
    try { skills = fs.readdirSync(join(base, 'skills'), { withFileTypes: true }) } catch { /* none */ }
    for (const entry of skills) {
      if (!entry.isDirectory()) continue
      let text = ''
      try { text = fs.readFileSync(join(base, 'skills', entry.name, 'SKILL.md'), 'utf8') } catch { continue }
      const name = frontmatter(text, 'name') ?? entry.name
      if (!found.has(name)) found.set(name, { name, description: frontmatter(text, 'description') ?? firstLine(text) })
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

const childEnv = (launcher: DriverLauncher & { bundledNode?: boolean }) => {
  const env = { ...process.env }
  if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
  else delete env.ELECTRON_RUN_AS_NODE
  return env
}

/** Lines from a child's stdout, handed to a protocol client. */
function feed(child: ReturnType<typeof spawn>, receive: (line: string) => void, fail: () => void): void {
  let buffer = ''
  const decoder = new StringDecoder('utf8')
  child.stdout?.on('data', chunk => {
    buffer += decoder.write(chunk)
    if (buffer.length > 1 << 20) { fail(); return }
    const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''
    for (const line of lines) receive(line)
  })
}

/** Codex's skills for this project, with the SKILL.md each is sent with. */
export function codexSkills(launcher: DriverLauncher & { bundledNode?: boolean }, root: string): Promise<AgentCommand[]> {
  return new Promise(resolve => {
    const child = spawn(launcher.command, [...launcher.args, 'app-server'], { cwd: tmpdir(), env: childEnv(launcher), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    const client = new CodexAppServer({ cwd: tmpdir(), prompt: '', readOnly: true, send: line => child.stdin?.write(`${line}\n`), onSession: () => {}, onEvent: () => {} })
    let finished = false
    const finish = (commands: AgentCommand[]) => {
      if (finished) return
      finished = true; clearTimeout(timer); client.close(); child.stdin?.end(); child.kill(); resolve(commands)
    }
    const timer = setTimeout(() => finish([]), 15000)
    child.stdin?.on('error', () => {})
    child.once('error', () => finish([])); child.once('close', () => finish([]))
    feed(child, line => client.receive(line), () => finish([]))
    child.once('spawn', () => { void client.skills(root).then(finish, () => finish([])) })
  })
}

/** An ACP agent's advertised commands, from an empty session without a prompt or Ambio MCP tools. */
export function acpCommands(launcher: DriverLauncher & { bundledNode?: boolean }, args: string[], authentication?: 'grok', root?: string, env?: Readonly<Record<string, string>>): Promise<AgentCommand[]> {
  return new Promise(resolve => {
    const cwd = root ?? fs.mkdtempSync(join(tmpdir(), 'ambio-agent-commands-'))
    const child = spawn(launcher.command, [...launcher.args, ...args], { cwd, env: { ...childEnv(launcher), ...env }, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    let finished = false
    let commands: AgentCommand[] | undefined
    const client = new AcpClient({ cwd, prompt: '', readOnly: true, mcpServers: [], ...(authentication ? { authentication } : {}), send: line => child.stdin?.write(`${line}\n`), onSession: () => {}, onEvent: () => {}, onCommands: list => { commands = list } })
    const finish = () => {
      if (finished) return
      finished = true; clearTimeout(timer); client.close(); child.stdin?.end(); child.kill(); resolve(commands ?? [])
    }
    const timer = setTimeout(finish, 20000)
    child.stdin?.on('error', () => {})
    child.on('error', finish)
    child.on('close', () => { finish(); if (!root) fs.rm(cwd, { recursive: true, force: true }, () => {}) })
    feed(child, line => client.receive(line), finish)
    child.once('spawn', () => {
      void client.open().then(async () => {
        // The list follows session/new; give it a moment if it has not come yet.
        for (let waited = 0; !finished && commands === undefined && waited < 3000; waited += 100) await new Promise(done => setTimeout(done, 100))
        // Close the scratch session, but do not hold the list for an agent slow to confirm it.
        await Promise.race([client.disposeSession().catch(() => {}), new Promise(done => setTimeout(done, 1000))])
        finish()
      }, finish)
    })
  })
}

/** Muse's skills for this project, from an empty session it does not keep. */
export async function museSkills(launcher: DriverLauncher & { bundledNode?: boolean }, root: string): Promise<AgentCommand[]> {
  return await askMuse(launcher, client => client.skills(), { cwd: root, args: ['--no-session-log'], timeoutMs: 20_000 }) ?? []
}

const cache = new Map<string, { expires: number; lookup: Promise<AgentCommand[]> }>()
const CACHE_MS = 10 * 60_000

/** The commands a host offers in a project, cached for a while: each look starts the agent. */
/**
 * How each client that speaks ACP is started to list its commands, as Ambio
 * starts it for a turn (electron/agentDrivers.ts). Copilot and Devin document
 * available_commands_update; Grok does not, so it may list none. Cursor runs
 * in print mode, where its commands are not run, so it is not asked. Muse lists
 * its skills in a session of its own protocol (museSkills below).
 */
const ACP_COMMANDS: Record<string, { args: string[]; authentication?: 'grok' }> = {
  'copilot-cli': { args: ['--acp'] },
  'devin-cli': { args: ['acp'] },
  'antigravity-cli': { args: ['acp'] },
  // There is no prompt or shell capability during discovery. Grok's work
  // sandbox applies to actual turns, and is unavailable on Windows for Ask.
  grok: { args: ['--sandbox', 'off', 'agent', '--no-leader', 'stdio'], authentication: 'grok' },
}

export function listAgentCommands(hostId: string, launcher: (DriverLauncher & { bundledNode?: boolean }) | undefined, root: string, home: string,
  { refresh = false, initial }: { refresh?: boolean; initial?: AgentCommand[] } = {}): Promise<AgentCommand[]> {
  if (!launcher || (hostId !== 'claude-code' && hostId !== 'codex' && hostId !== 'muse' && !ACP_COMMANDS[hostId])) return Promise.resolve([])
  const key = JSON.stringify([hostId, root, launcher.command, launcher.args])
  const known = cache.get(key)
  if (known && (!refresh || known.expires === Infinity) && known.expires > Date.now()) return known.lookup
  if (!refresh && initial) return Promise.resolve(initial)
  const lookup = hostId === 'claude-code'
    ? claudeSdkCommands(launcher, root, deliveryLauncherEnvironment(launcher)).catch(() => claudeCommands(root, home))
    : hostId === 'codex' ? codexSkills(launcher, root)
      : hostId === 'muse' ? museSkills(launcher, root)
      : acpCommands(launcher, ACP_COMMANDS[hostId].args, ACP_COMMANDS[hostId].authentication, root, hostId === 'antigravity-cli' ? ANTIGRAVITY_CLI_ENV : undefined)
  cache.set(key, { expires: Infinity, lookup })
  if (cache.size > 100) {
    const expired = [...cache].find(([, entry]) => entry.expires !== Infinity)
    if (expired) cache.delete(expired[0])
  }
  // An agent that would not answer is asked again soon, not kept as having none.
  void lookup.then(list => {
    const entry = cache.get(key)
    if (entry?.lookup === lookup) entry.expires = Date.now() + (list.length ? CACHE_MS : 30_000)
  }, () => { if (cache.get(key)?.lookup === lookup) cache.delete(key) })
  return lookup
}
