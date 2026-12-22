import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import type { AgentSignInState } from '../src/shared/agentSignIn.ts'
import { deliveryLauncherEnvironment, type DeliveryLauncher } from './agentDelivery.ts'
import { terminateAgentProcess } from './agentProcess.ts'
import type { AgentSignInProvider } from './agentSignIn.ts'
import { askCopilot } from './copilotHeadless.ts'

/**
 * Copilot CLI's own GitHub sign-in (`copilot login`), shared with the terminal.
 * Copilot opens the browser itself and catches the answer; `--device-code`
 * instead gives a code to enter on GitHub. Who is signed in comes from its
 * headless connection. Checked on 1.0.129.
 */

const hostId = 'copilot-cli' as const
const LOGIN_TIMEOUT = 10 * 60_000
const MAX_OUTPUT = 64 * 1024

const signedOut: AgentSignInState = { hostId, phase: 'signedOut' }
const unavailable = (message: string): AgentSignInState => ({ hostId, phase: 'unavailable', message })
const failed = (message: string): AgentSignInState => ({ hostId, phase: 'failed', message })

/** Copilot also uses an account that is not its own to sign out of; this says whose it is. */
const ELSEWHERE: Record<string, string> = { 'gh-cli': 'GitHub CLI' }

async function readStatus(launcher?: DeliveryLauncher): Promise<AgentSignInState> {
  if (!launcher) return unavailable('Install or locate GitHub Copilot CLI to sign in.')
  const { connected, result } = await askCopilot(launcher, 'auth.getStatus')
  if (!connected) return unavailable('Update GitHub Copilot CLI to sign in from Ambio.')
  const status = result as { isAuthenticated?: unknown; authType?: unknown; login?: unknown } | undefined
  if (status?.isAuthenticated === false) return signedOut
  if (status?.isAuthenticated !== true) return failed('Copilot could not report its sign-in status.')
  const own = status.authType === 'user'
  const source = own ? undefined : ELSEWHERE[String(status.authType)] ?? 'access token'
  const login = typeof status.login === 'string' && status.login ? status.login : undefined
  return {
    hostId, phase: 'signedIn', canSignOut: own,
    ...(login ? { account: source ? `${login} (${source})` : login } : source ? { message: `Signed in with ${source === 'access token' ? 'an access token' : `the ${source}`}` } : {}),
  }
}

/** GitHub, or a company's own GitHub (`example.ghe.com`). */
function githubPage(value: string, path: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && url.pathname === path
      && (url.hostname === 'github.com' || url.hostname.endsWith('.ghe.com'))) return url.href
  } catch { /* not a link */ }
}

type Login = { code: number | null; output: string; switched: boolean }

export class CopilotSignIn implements AgentSignInProvider {
  private switchToCode?: () => void
  private readonly launcher: () => DeliveryLauncher | undefined
  private readonly openBrowser: (url: string) => Promise<void>
  private readonly hasActiveRun: () => boolean

  constructor(launcher: () => DeliveryLauncher | undefined, openBrowser: (url: string) => Promise<void>, hasActiveRun: () => boolean) {
    this.launcher = launcher
    this.openBrowser = openBrowser
    this.hasActiveRun = hasActiveRun
  }

  status(): Promise<AgentSignInState> { return readStatus(this.launcher()) }

  useDeviceCode(): void { this.switchToCode?.() }

  async start(emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<AgentSignInState> {
    const launcher = this.launcher()
    const status = await readStatus(launcher)
    if (signal.aborted) return signedOut
    if (!launcher || status.phase !== 'signedOut') return status
    let login = await this.login(launcher, '--web-flow', emit, signal)
    if (login.switched && !signal.aborted) {
      emit({ hostId, phase: 'starting' })
      login = await this.login(launcher, '--device-code', emit, signal)
    }
    if (signal.aborted) return signedOut
    if (login.code !== 0) {
      return /(?:unexpected|unknown|unrecognized) (?:argument|option)/i.test(login.output)
        ? unavailable('Update GitHub Copilot CLI to sign in from Ambio.')
        : failed('Copilot did not finish signing in. Try again, or run copilot login in a terminal.')
    }
    emit({ hostId, phase: 'verifying' })
    const verified = await readStatus(launcher)
    return verified.phase === 'signedIn' ? verified : failed('Copilot did not finish signing in.')
  }

  private login(launcher: DeliveryLauncher, flow: '--web-flow' | '--device-code', emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<Login> {
    return new Promise(resolve => {
      const child = spawn(launcher.command, [...launcher.args, 'login', flow], {
        cwd: homedir(), env: deliveryLauncherEnvironment(launcher), windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = '', waiting = false, switched = false, stopping = false
      const stop = () => {
        if (stopping || !child.pid || child.exitCode !== null || child.signalCode !== null) return
        stopping = true
        void terminateAgentProcess(child.pid, true).catch(() => { child.kill() })
      }
      const timer = setTimeout(stop, LOGIN_TIMEOUT)
      signal.addEventListener('abort', stop, { once: true })
      if (flow === '--web-flow') this.switchToCode = () => { switched = true; stop() }
      const read = (chunk: string) => {
        output = (output + chunk).slice(-MAX_OUTPUT)
        if (waiting || stopping) return
        // Whole lines only: a link or code may arrive in pieces.
        const lines = output.slice(0, output.lastIndexOf('\n') + 1)
        if (flow === '--web-flow') {
          for (const link of lines.match(/https:\/\/\S+/g) ?? []) {
            const url = githubPage(link, '/login/oauth/authorize')
            if (!url) continue
            waiting = true
            emit({ hostId, phase: 'waiting', url, canUseDeviceCode: true })
            return
          }
        } else {
          const found = /(https:\/\/\S+) and enter code ([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(lines)
          const url = found && githubPage(found[1], '/login/device')
          if (!url) return
          waiting = true
          void this.openBrowser(url).catch(() => {})
          emit({ hostId, phase: 'waiting', url, userCode: found[2] })
        }
      }
      child.stdout.setEncoding('utf8').on('data', read)
      child.stderr.setEncoding('utf8').on('data', read)
      let ended = false
      const end = (code: number | null) => {
        if (ended) return
        ended = true
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        this.switchToCode = undefined
        resolve({ code, output, switched })
      }
      child.once('error', () => end(null))
      child.once('close', end)
      if (signal.aborted) stop()
    })
  }

  async signOut(): Promise<AgentSignInState> {
    if (this.hasActiveRun()) throw new Error('Stop Copilot’s running turn first.')
    const launcher = this.launcher()
    const status = await readStatus(launcher)
    if (!launcher || status.phase !== 'signedIn') return status
    if (!status.canSignOut) throw new Error('Copilot is using an account that is managed outside Ambio.')
    const current = (await askCopilot(launcher, 'account.getCurrentAuth')).result as { authInfo?: { type?: unknown } } | undefined
    if (current?.authInfo?.type !== 'user') throw new Error('Copilot could not sign out.')
    const { result } = await askCopilot(launcher, 'account.logout', { authInfo: current.authInfo })
    if (result === undefined) throw new Error('Copilot could not sign out.')
    // Another account Copilot knows, or the GitHub CLI's, may take over.
    return readStatus(launcher)
  }
}
