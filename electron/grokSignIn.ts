import { spawn } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import type { AgentSignInState } from '../src/shared/agentSignIn.ts'
import { deliveryLauncherEnvironment, type DeliveryLauncher } from './agentDelivery.ts'
import { terminateAgentProcess } from './agentProcess.ts'
import type { AgentSignInProvider } from './agentSignIn.ts'
import { askGrok, grokSignInRequired } from './grokHeadless.ts'

/**
 * Grok Build's own sign-in (`grok login`), shared with the terminal. Grok opens
 * the browser itself and catches the answer; `--device-auth` gives a code to
 * confirm there instead. Written from its published source (1.x); no sign-in
 * has been run here.
 */

const hostId = 'grok' as const
const LOGIN_TIMEOUT = 10 * 60_000
const MAX_OUTPUT = 64 * 1024

const signedOut: AgentSignInState = { hostId, phase: 'signedOut' }
const unavailable = (message: string): AgentSignInState => ({ hostId, phase: 'unavailable', message })
const failed = (message: string): AgentSignInState => ({ hostId, phase: 'failed', message })

async function readStatus(launcher?: DeliveryLauncher): Promise<AgentSignInState> {
  if (!launcher) return unavailable('Install or locate Grok Build to sign in.')
  const state = await askGrok(launcher, async ({ initialized, ask, request }): Promise<AgentSignInState> => {
    const methods: unknown[] = (Array.isArray(initialized?.authMethods) ? initialized.authMethods : []).map((method: any) => method?.id)
    if (!methods.includes('cached_token')) {
      if (methods.includes('xai.api_key')) return { hostId, phase: 'signedIn', canSignOut: false, message: 'Signed in with an API key' }
      // 1.x offers a saved sign-in whenever it has one. 2.x is not known to,
      // so there the answer is whether it opens an empty session.
      if (/^[01]\./.test(String(initialized?._meta?.agentVersion ?? ''))) return signedOut
      try {
        const { sessionId } = await request('session/new', { cwd: tmpdir(), mcpServers: [] })
        await ask('_x.ai/session/delete', { sessionId })
      } catch (error) { return grokSignInRequired(error) ? signedOut : failed('Grok could not report its sign-in status.') }
    }
    const account = await ask('_x.ai/auth/info')
    return { hostId, phase: 'signedIn', canSignOut: true, ...(typeof account?.email === 'string' && account.email ? { account: account.email } : {}) }
  }, 30_000)
  return state ?? failed('Grok could not report its sign-in status.')
}

/** The sign-in page can be a company's own, so any secure address Grok gives is taken. */
function signInPage(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch { /* not a link */ }
}

type Login = { code: number | null; output: string; switched: boolean }

export class GrokSignIn implements AgentSignInProvider {
  private switchToCode?: () => void
  private readonly launcher: () => DeliveryLauncher | undefined
  private readonly hasActiveRun: () => boolean

  constructor(launcher: () => DeliveryLauncher | undefined, hasActiveRun: () => boolean) {
    this.launcher = launcher
    this.hasActiveRun = hasActiveRun
  }

  status(): Promise<AgentSignInState> { return readStatus(this.launcher()) }

  useDeviceCode(): void { this.switchToCode?.() }

  async start(emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<AgentSignInState> {
    const launcher = this.launcher()
    const status = await readStatus(launcher)
    if (signal.aborted) return signedOut
    if (!launcher || status.phase !== 'signedOut') return status
    let login = await this.run(launcher, ['login'], emit, signal)
    if (login.switched && !signal.aborted) {
      emit({ hostId, phase: 'starting' })
      login = await this.run(launcher, ['login', '--device-auth'], emit, signal)
    }
    if (signal.aborted) return signedOut
    if (login.code !== 0) {
      return /(?:unexpected|unknown|unrecognized) (?:argument|option)/i.test(login.output)
        ? unavailable('This version of Grok Build cannot sign in with a code. Sign in with the browser instead.')
        : failed('Grok did not finish signing in. Try again, or run grok login in a terminal.')
    }
    emit({ hostId, phase: 'verifying' })
    const verified = await readStatus(launcher)
    return verified.phase === 'signedIn' ? verified : failed('Grok did not finish signing in.')
  }

  private run(launcher: DeliveryLauncher, args: string[], emit: (state: AgentSignInState) => void, signal: AbortSignal, timeout = LOGIN_TIMEOUT): Promise<Login> {
    return new Promise(resolve => {
      const child = spawn(launcher.command, [...launcher.args, ...args], {
        cwd: homedir(), env: deliveryLauncherEnvironment(launcher), windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
      })
      const browser = args.length === 1 && args[0] === 'login'
      let output = '', shown = '', switched = false, stopping = false
      const stop = () => {
        if (stopping || !child.pid || child.exitCode !== null || child.signalCode !== null) return
        stopping = true
        void terminateAgentProcess(child.pid, true).catch(() => { child.kill() })
      }
      const timer = setTimeout(stop, timeout)
      signal.addEventListener('abort', stop, { once: true })
      if (browser) this.switchToCode = () => { switched = true; stop() }
      const read = (chunk: string) => {
        output = (output + chunk).slice(-MAX_OUTPUT)
        if (stopping) return
        // Whole lines only: a link or code may arrive in pieces.
        const lines = output.slice(0, output.lastIndexOf('\n') + 1).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
        const url = (lines.match(/https:\/\/\S+/g) ?? []).map(signInPage).find(Boolean)
        if (!url) return
        // Grok may choose a code by itself, and gives it after the link.
        const userCode = /\bcode\b[^\n]*:\s*\n\s*([A-Z0-9]+(?:-[A-Z0-9]+)*)\s*\n/.exec(lines)?.[1]
        if (shown === `${url} ${userCode}`) return
        shown = `${url} ${userCode}`
        emit({ hostId, phase: 'waiting', url, ...(userCode ? { userCode } : browser ? { canUseDeviceCode: true } : {}) })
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
    if (this.hasActiveRun()) throw new Error('Stop Grok’s running turn first.')
    const launcher = this.launcher()
    const status = await readStatus(launcher)
    if (!launcher || status.phase !== 'signedIn') return status
    if (!status.canSignOut) throw new Error('Grok is using an API key that is managed outside Ambio.')
    const { code } = await this.run(launcher, ['logout'], () => {}, new AbortController().signal, 30_000)
    if (code !== 0) throw new Error('Grok could not sign out.')
    return readStatus(launcher)
  }
}
