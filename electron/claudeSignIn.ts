import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { homedir } from 'node:os'
import type { AgentSignInState, AgentSignInView } from '../src/shared/agentSignIn.ts'
import type { AgentSignInProvider } from './agentSignIn.ts'
import { deliveryLauncherEnvironment, type DeliveryLauncher } from './agentDelivery.ts'

const hostId = 'claude-code' as const
const SIGN_IN_ORIGINS = new Set([
  'https://claude.com', 'https://claude.ai', 'https://console.anthropic.com', 'https://platform.claude.com',
])
const URL_PATTERN = /https?:\/\/[^\s\x1b<>"']+/g
const PLAN_NAMES: Record<string, string> = { free: 'Free', pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise', max_5x: 'Max', max_20x: 'Max' }

type LoginStatus = {
  loggedIn?: unknown
  email?: string
  authMethod?: string
  apiProvider?: string
  subscriptionType?: string
  planTier?: string
}

function authCommand(launcher: DeliveryLauncher, args: string[], signal?: AbortSignal): Promise<{ output: string; error: string; code: number | undefined }> {
  return new Promise(resolve => {
    execFile(launcher.command, [...launcher.args, 'auth', ...args], {
      cwd: homedir(), env: deliveryLauncherEnvironment(launcher), windowsHide: true,
      timeout: 15000, maxBuffer: 64 * 1024, signal,
    }, (error, stdout, stderr) => resolve({ output: stdout, error: stderr, code: !error ? 0 : typeof error.code === 'number' ? error.code : undefined }))
  })
}

async function readStatus(launcher?: DeliveryLauncher, signal?: AbortSignal): Promise<AgentSignInView> {
  if (!launcher) return { hostId, phase: 'unavailable', message: 'Install or locate Claude Code to sign in.' }
  const { output, error, code } = await authCommand(launcher, ['status', '--json'], signal)
  let status: LoginStatus | undefined
  try { status = JSON.parse(output) } catch { /* old CLI or failed status command */ }
  if (status?.loggedIn === false) return { hostId, phase: 'signedOut' }
  if (status?.loggedIn !== true || code !== 0) {
    if (/unknown (?:command|option)|unrecognized (?:command|option)/i.test(output + error)) {
      return { hostId, phase: 'unavailable', message: 'Update Claude Code to sign in from Ambio.' }
    }
    return { hostId, phase: 'failed', message: 'Claude Code could not report its sign-in status.' }
  }
  const method = typeof status.authMethod === 'string' ? status.authMethod.toLowerCase() : ''
  const provider = typeof status.apiProvider === 'string' ? status.apiProvider.toLowerCase() : ''
  const providerName = ({ bedrock: 'Amazon Bedrock', vertex: 'Google Cloud Vertex AI', foundry: 'Microsoft Foundry' })[provider]
  const canSignOut = (!provider || provider === 'firstparty') && ['claude.ai', 'console'].includes(method)
  const plan = PLAN_NAMES[status.planTier ?? ''] ?? PLAN_NAMES[status.subscriptionType ?? '']
  const account = typeof status.email === 'string' ? status.email : undefined
  const message = providerName ?? (method === 'console' ? 'Anthropic Console' : /key|token/i.test(method) ? 'API credentials' : undefined)
  return { hostId, phase: 'signedIn', account, plan, message, canSignOut }
}

function signInUrl(text: string): string | undefined {
  for (const value of text.match(URL_PATTERN) ?? []) {
    try {
      const url = new URL(value)
      if (!url.username && !url.password && SIGN_IN_ORIGINS.has(url.origin)) return url.href
    } catch { /* wait for a valid URL from Claude Code */ }
  }
}

function authFailure(text: string, fallback: string): string {
  const failure = text.split(/\r?\n/).find(line => /^(?:error|login failed|sign.out failed)\b/i.test(line.trim()))?.trim()
  return failure?.replace(URL_PATTERN, '[link]').replace(/[\w%+/.=-]{24,}/g, '[redacted]').slice(0, 500) || fallback
}

export class ClaudeSignIn implements AgentSignInProvider {
  private submit?: (code: string) => Promise<void>
  private launcher: () => DeliveryLauncher | undefined
  private openBrowser: (url: string) => Promise<void>
  private hasActiveRun: () => boolean

  constructor(
    launcher: () => DeliveryLauncher | undefined,
    openBrowser: (url: string) => Promise<void>,
    hasActiveRun: () => boolean,
  ) {
    this.launcher = launcher
    this.openBrowser = openBrowser
    this.hasActiveRun = hasActiveRun
  }

  status(): Promise<AgentSignInView> { return readStatus(this.launcher()) }

  async start(emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<AgentSignInView> {
    const launcher = this.launcher()
    const status = await readStatus(launcher, signal)
    if (signal.aborted) return { hostId, phase: 'signedOut' }
    if (!launcher || status.phase !== 'signedOut') return status
    const child = spawn(launcher.command, [...launcher.args, 'auth', 'login', '--claudeai'], {
      cwd: homedir(), env: deliveryLauncherEnvironment(launcher), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    })
    const login = await this.waitForLogin(child, emit, signal)
    if (signal.aborted) return { hostId, phase: 'signedOut' }
    if (!login.ok) return { hostId, phase: 'failed', message: login.message }
    emit({ hostId, phase: 'verifying' })
    const verified = await readStatus(launcher, signal)
    return verified.phase === 'signedIn' ? verified : { hostId, phase: 'failed', message: 'Claude Code did not finish signing in.' }
  }

  private waitForLogin(child: ChildProcessWithoutNullStreams, emit: (state: AgentSignInState) => void, signal: AbortSignal) {
    return new Promise<{ ok: boolean; message?: string }>(resolve => {
      let output = ''
      let waiting: AgentSignInState | undefined
      let submittedCode: string | undefined
      const cancel = () => { child.stdin.destroy(); child.kill() }
      const fail = () => child.kill()
      const timer = setTimeout(cancel, 10 * 60 * 1000)
      signal.addEventListener('abort', cancel, { once: true })
      if (signal.aborted) cancel()
      const capture = (chunk: string) => {
        output = (output + chunk).slice(-65536)
        const acceptsCode = /paste (?:the )?(?:authorization )?code|enter (?:the )?code/i.test(output)
        // Wait for the rest of the line before opening a URL that arrived in chunks.
        const complete = output.slice(0, output.lastIndexOf('\n') + 1)
        const url = waiting?.url ?? signInUrl(complete)
        if (url && !waiting?.url && !/opening (?:your )?browser/i.test(output)) void this.openBrowser(url).catch(() => {})
        if ((url || acceptsCode) && (url !== waiting?.url || acceptsCode !== waiting?.acceptsCode)) {
          waiting = { hostId, phase: 'waiting', url, acceptsCode }
          emit(waiting)
        }
      }
      child.stdout.setEncoding('utf8').on('data', capture)
      child.stderr.setEncoding('utf8').on('data', capture)
      child.stdin.on('error', () => {})
      child.on('error', fail)
      this.submit = async code => {
        if (submittedCode || signal.aborted || !waiting?.acceptsCode || !child.stdin.writable) throw new Error('Claude Code is not waiting for a code.')
        submittedCode = code
        await new Promise<void>((done, reject) => child.stdin.write(`${code}\n`, error => {
          if (error) reject(new Error('Claude Code could not receive the code.'))
          else done()
        }))
      }
      child.once('close', code => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        this.submit = undefined
        const failure = submittedCode ? output.replaceAll(submittedCode, '[redacted]') : output
        resolve(code === 0 ? { ok: true } : { ok: false, message: authFailure(failure, 'Claude Code could not sign in.') })
      })
    })
  }

  async submitCode(code: string): Promise<void> {
    if (!this.submit) throw new Error('Claude Code is not waiting for a code.')
    await this.submit(code)
  }

  async signOut(): Promise<AgentSignInView> {
    if (this.hasActiveRun()) throw new Error('Stop Claude Code’s running turn first.')
    const launcher = this.launcher()
    const status = await readStatus(launcher)
    if (!launcher || status.phase !== 'signedIn') return status
    if (!status.canSignOut) throw new Error('Claude Code is using credentials that are managed outside Ambio.')
    const { code, output, error } = await authCommand(launcher, ['logout'])
    if (code !== 0) throw new Error(authFailure(error + '\n' + output, 'Claude Code could not sign out.'))
    return readStatus(launcher)
  }
}
