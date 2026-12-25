import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { ANTIGRAVITY_CLI_ENV, type DriverLauncher } from './agentDrivers.ts'
import { AcpClient } from './acpClient.ts'
import { CodexAppServer } from './codexAppServer.ts'
import { askCopilot } from './copilotHeadless.ts'
import { askGrok } from './grokHeadless.ts'
import { museAtLeast } from './museClient.ts'
import { askMuse } from './museHeadless.ts'
import { USAGE_ELSEWHERE, parseAntigravityUsage, parseClaudeUsage, parseCodexUsage, parseCopilotUsage, parseGrokBilling, parseGrokUsage, parseMuseUsage, type ClientUsage } from '../src/shared/agentUsage.ts'

/**
 * Each client's plan limits for /usage, read the way it allows without
 * spending a request (src/shared/agentUsage.ts):
 *  - Claude Code: `claude -p "/usage"` (no turn, $0), checked on 2.1.358.
 *  - Antigravity: `agy usage --json` (no turn), checked on 1.5.22.
 *  - Codex: App Server account/rateLimits/read (no turn), checked on 0.162.1.
 *  - Copilot: account.getQuota over its headless connection (no turn), checked on 1.0.129.
 *  - Devin and Cursor: their own /usage over ACP, only when the agent lists it
 *    (documented by both; not run on a real install here).
 *  - Grok: `grok usage --json` on 2.x, or its account's billing over ACP on 1.x
 *    (no turn; from its published source, not run signed in here).
 *  - Muse: usage/read over its own protocol, else `muse usage` (no turn; from its
 *    published protocol, not run on a real install here).
 */

type Launcher = DriverLauncher & { bundledNode?: boolean }

const childEnv = (launcher: Launcher, extra?: Readonly<Record<string, string>>) => {
  const env = { ...process.env, ...extra }
  if (launcher.bundledNode) env.ELECTRON_RUN_AS_NODE = '1'
  else delete env.ELECTRON_RUN_AS_NODE
  return env
}

/** Runs a client once and returns what it printed to stdout and stderr, or empty strings when it fails or takes too long. */
function runOutput(launcher: Launcher, args: string[], timeoutMs = 30_000, extraEnv?: Readonly<Record<string, string>>): Promise<{ stdout: string; stderr: string }> {
  return new Promise(resolve => {
    const cwd = fs.mkdtempSync(join(tmpdir(), 'ambio-usage-'))
    // No shell: slashes in arguments such as "/usage" must reach the client as they are.
    const child = spawn(launcher.command, [...launcher.args, ...args], { cwd, env: childEnv(launcher, extraEnv), windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    const outDecoder = new StringDecoder('utf8')
    const errDecoder = new StringDecoder('utf8')
    let stdout = '', stderr = '', done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(timer)
      stdout += outDecoder.end()
      stderr += errDecoder.end()
      child.kill()
      resolve({ stdout, stderr })
      fs.rm(cwd, { recursive: true, force: true }, () => {})
    }
    const timer = setTimeout(finish, timeoutMs)
    child.stdout?.on('data', chunk => { stdout += outDecoder.write(chunk); if (stdout.length + stderr.length > 1 << 20) finish() })
    child.stderr?.on('data', chunk => { stderr += errDecoder.write(chunk); if (stdout.length + stderr.length > 1 << 20) finish() })
    child.on('error', finish)
    child.on('close', finish)
  })
}

async function claudeUsage(launcher: Launcher): Promise<Omit<ClientUsage, 'hostId' | 'label'>> {
  const { stdout, stderr } = await runOutput(launcher, ['-p', '/usage'])
  const windows = parseClaudeUsage(stdout)
  if (windows.length) return { state: 'read', windows, note: 'From Claude Code’s /usage.' }
  // What it did say, such as that it is signed out, or limits in words Ambio does not know yet.
  const text = (stdout.trim() || stderr.trim()).slice(0, 4000)
  return text ? { state: 'text', windows: [], text, note: 'From Claude Code’s /usage.' }
    : { state: 'error', windows: [], note: 'Claude Code did not report its usage. Is it signed in?' }
}

async function antigravityUsage(launcher: Launcher): Promise<Omit<ClientUsage, 'hostId' | 'label'>> {
  const direct = await runOutput(launcher, ['usage', '--json'], 30_000, ANTIGRAVITY_CLI_ENV)
  const windows = parseAntigravityUsage(direct.stdout)
  return windows.length ? { state: 'read', windows, note: 'From Antigravity’s usage.' }
    : { state: 'error', windows: [], note: 'Antigravity did not report its usage. Is it up to date and signed in?' }
}

function codexUsage(launcher: Launcher): Promise<Omit<ClientUsage, 'hostId' | 'label'>> {
  return new Promise(resolve => {
    const child = spawn(launcher.command, [...launcher.args, 'app-server'], { cwd: tmpdir(), env: childEnv(launcher), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    const client = new CodexAppServer({ cwd: tmpdir(), prompt: '', readOnly: true, send: line => child.stdin?.write(`${line}\n`), onSession: () => {}, onEvent: () => {} })
    let done = false, buffer = ''
    const decoder = new StringDecoder('utf8')
    const finish = (usage: Omit<ClientUsage, 'hostId' | 'label'>) => { if (done) return; done = true; clearTimeout(timer); client.close(); child.stdin?.end(); child.kill(); resolve(usage) }
    const failed = () => finish({ state: 'error', windows: [], note: 'Codex did not report its limits. Is it signed in?' })
    const timer = setTimeout(failed, 20_000)
    child.stdin?.on('error', () => {})
    child.once('error', failed); child.once('close', failed)
    child.stdout.on('data', chunk => {
      buffer += decoder.write(chunk)
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''
      for (const line of lines) client.receive(line)
    })
    child.once('spawn', () => {
      void client.rateLimits().then(result => {
        const { windows, plan } = parseCodexUsage(result)
        finish(windows.length ? { state: 'read', windows, ...(plan ? { plan } : {}), note: 'From Codex’s account limits.' } : { state: 'none', windows: [], note: 'Codex reported no limits for this account.' })
      }, failed)
    })
  })
}

async function copilotUsage(launcher: Launcher): Promise<Omit<ClientUsage, 'hostId' | 'label'>> {
  const { result } = await askCopilot(launcher, 'account.getQuota')
  if (!result) return { state: 'error', windows: [], note: 'Copilot did not report its allowance. Is it up to date and signed in?' }
  const windows = parseCopilotUsage(result)
  return windows.length ? { state: 'read', windows, note: 'From Copilot’s account allowance.' }
    : { state: 'none', windows: [], note: 'Copilot reported no limits for this account.' }
}

async function grokUsage(launcher: Launcher): Promise<Omit<ClientUsage, 'hostId' | 'label'>> {
  // On 1.x this command is about one session's tokens, and refuses at once without its ID.
  let usage = parseGrokUsage((await runOutput(launcher, ['usage', '--json'], 15_000)).stdout)
  if (!usage.windows.length) usage = parseGrokBilling(await askGrok(launcher, ({ ask }) => ask('_x.ai/billing')))
  return usage.windows.length ? { state: 'read', ...usage, note: 'From Grok Build’s usage.' }
    : { state: 'none', windows: [], note: USAGE_ELSEWHERE.grok }
}

/** Muse's limits: its protocol gives what it last saw, and `muse usage` (1.4.13) reads them afresh in its own words. */
async function museUsage(launcher: Launcher): Promise<Omit<ClientUsage, 'hostId' | 'label'>> {
  let version = ''
  const usage = parseMuseUsage(await askMuse(launcher, async client => { try { return await client.limits() } finally { version = client.serverVersion } }))
  if (usage.windows.length) return { state: 'read', ...usage, note: 'From Muse Code’s plan limits, as it last saw them.' }
  // An older Muse would take the word as a message to its model.
  const text = museAtLeast(version, [1, 4, 13]) ? (await runOutput(launcher, ['usage'], 20_000)).stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().slice(0, 4000) : ''
  return text ? { state: 'text', windows: [], text, note: 'From muse usage.' } : { state: 'none', windows: [], note: USAGE_ELSEWHERE.muse }
}

/** An ACP agent's own /usage, only when it lists the command: otherwise it would reach the model. */
function acpUsage(launcher: Launcher, args: string[], name: string): Promise<Omit<ClientUsage, 'hostId' | 'label'>> {
  return new Promise(resolve => {
    const cwd = fs.mkdtempSync(join(tmpdir(), 'ambio-usage-'))
    const child = spawn(launcher.command, [...launcher.args, ...args], { cwd, env: childEnv(launcher), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] })
    let done = false, buffer = '', commands: string[] = []
    const decoder = new StringDecoder('utf8')
    const client = new AcpClient({ cwd, prompt: '', readOnly: true, mcpServers: [], send: line => child.stdin?.write(`${line}\n`), onSession: () => {}, onEvent: () => {}, onCommands: list => { commands = list.map(command => command.name) } })
    const elsewhere = USAGE_ELSEWHERE[name] ?? 'This client gives no usage numbers here.'
    const finish = (usage: Omit<ClientUsage, 'hostId' | 'label'>) => { if (done) return; done = true; clearTimeout(timer); client.close(); child.stdin?.end(); child.kill(); resolve(usage) }
    const failed = () => finish({ state: 'none', windows: [], note: elsewhere })
    const timer = setTimeout(failed, 30_000)
    child.stdin?.on('error', () => {})
    child.on('error', failed)
    child.on('close', () => { failed(); fs.rm(cwd, { recursive: true, force: true }, () => {}) })
    child.stdout?.on('data', chunk => {
      buffer += decoder.write(chunk)
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() ?? ''
      for (const line of lines) client.receive(line)
    })
    child.once('spawn', () => {
      void client.open().then(async () => {
        for (let waited = 0; !commands.length && waited < 3000; waited += 100) await new Promise(done => setTimeout(done, 100))
        if (!commands.includes('usage')) { failed(); return }
        const text = await client.commandText('usage')
        await Promise.race([client.disposeSession().catch(() => {}), new Promise(done => setTimeout(done, 1000))])
        finish(text ? { state: 'text', windows: [], text, note: 'From its own /usage.' } : { state: 'none', windows: [], note: elsewhere })
      }, failed)
    })
  })
}

/** One client's usage, or where to look; never throws. */
export async function clientUsage(hostId: string, label: string, launcher: Launcher | undefined): Promise<ClientUsage> {
  const elsewhere = { state: 'none' as const, windows: [], note: USAGE_ELSEWHERE[hostId] ?? 'This client gives no usage numbers here.' }
  try {
    const usage = !launcher ? elsewhere
      : hostId === 'claude-code' ? await claudeUsage(launcher)
      : hostId === 'antigravity-cli' ? await antigravityUsage(launcher)
      : hostId === 'codex' ? await codexUsage(launcher)
      : hostId === 'copilot-cli' ? await copilotUsage(launcher)
      : hostId === 'grok' ? await grokUsage(launcher)
      : hostId === 'muse' ? await museUsage(launcher)
      : hostId === 'devin-cli' ? await acpUsage(launcher, ['acp'], hostId)
      : hostId === 'cursor-cli' ? await acpUsage(launcher, ['acp'], hostId)
      : elsewhere
    return { hostId, label, ...usage }
  } catch (error) {
    return { hostId, label, state: 'error', windows: [], note: error instanceof Error ? error.message : String(error) }
  }
}
