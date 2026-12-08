import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { AgentSignInPhase, AgentSignInState } from '../src/shared/agentSignIn.ts'
import { AcpClient } from './acpClient.ts'
import type { DeliveryEvent } from '../src/shared/agentDelivery.ts'
import { ANTIGRAVITY_CLI_ENV, type DriverLauncher } from './agentDrivers.ts'
import { terminateAgentProcess } from './agentProcess.ts'
import type { AgentSignInProvider } from './agentSignIn.ts'

const HOST = 'antigravity-cli'
const READ_TIMEOUT = 15_000
const LOGIN_TIMEOUT = 10 * 60_000
const TERMINAL_LINK = 'Open the following link to authenticate the ACP server:'
const GOOGLE_LINK = 'Open this link in a browser to log in with Google:'
const CALLBACK = 'https://antigravity.google/oauth-callback'
const CODE = /^[a-zA-Z0-9._~/-]{1,2048}$/
const BAD_LINK = 'Antigravity returned a sign-in link Ambio does not recognise.'
const BAD_CODE = 'That is not the code from the Antigravity page.'

function state(phase: AgentSignInPhase, message?: string): AgentSignInState {
  return { hostId: HOST, phase, ...(message ? { message } : {}) }
}

function parseUrl(value: string): URL | undefined {
  if (/[\s\x00-\x1f\x7f]/.test(value)) return undefined
  try {
    const url = new URL(value)
    if (!url.username && !url.password && !url.hash) return url
  } catch { /* malformed URL */ }
}

function singleParam(url: URL, name: string): string | undefined {
  const values = url.searchParams.getAll(name)
  return values.length === 1 && values[0] ? values[0] : undefined
}

function loginLink(raw: string) {
  const url = parseUrl(raw)
  if (!url || url.origin !== 'https://accounts.google.com'
    || !['/o/oauth2/auth', '/o/oauth2/v2/auth'].includes(url.pathname)
    || singleParam(url, 'response_type') !== 'code') return
  const nonce = singleParam(url, 'state')
  const redirect = singleParam(url, 'redirect_uri')
  if (!nonce || !redirect) return
  if (redirect === CALLBACK) return { url: url.href, nonce, acceptsCode: true }
  const loopback = parseUrl(redirect)
  if (loopback?.protocol === 'http:' && loopback.hostname === '127.0.0.1' && Number(loopback.port) >= 1024) {
    return { url: url.href, nonce, acceptsCode: false }
  }
}

function authorizationCode(value: string, nonce: string): string | undefined {
  if (CODE.test(value)) return value
  const url = parseUrl(value)
  if (!url || url.origin + url.pathname !== CALLBACK || singleParam(url, 'state') !== nonce) return
  const code = singleParam(url, 'code')
  if (code && CODE.test(code)) return value
}

export function antigravityAcpSignInRequired(error: unknown): boolean {
  if (error instanceof Error && error.cause instanceof Error) error = error.cause
  if (!(error instanceof Error) || !('code' in error)) return false
  return error.code === -32000 || (error.code === -32603 && error.message.startsWith('No browser is available here'))
}

/** This text starts agy's interactive OAuth prompt inside a print turn. */
export function antigravityPrintSignInRequired(line: string): boolean {
  return /^Authentication required\. Please visit the URL to log in:/i.test(line.trim())
}

export function antigravitySignInError(): Omit<DeliveryEvent, 'at'> {
  return { kind: 'error', text: 'Antigravity is signed out. Sign in, then send again.', signIn: HOST }
}

type WatchAgy = (child: ChildProcessWithoutNullStreams, finish: () => void, cwd: string) => void

async function runAgy(launcher: DriverLauncher, args: string[], signal: AbortSignal | undefined, timeout: number, watch: WatchAgy) {
  if (signal?.aborted) return { cancelled: true, timedOut: false, code: null }
  const cwd = await mkdtemp(join(tmpdir(), 'ambio-agy-sign-in-'))
  try {
    if (signal?.aborted) return { cancelled: true, timedOut: false, code: null }
    const env = { ...process.env, ...ANTIGRAVITY_CLI_ENV, ...(launcher.bundledNode ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }
    const child = spawn(launcher.command, [...launcher.args, ...args], {
      cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
    })
    return await new Promise<{ cancelled: boolean; timedOut: boolean; code: number | null }>((resolve, reject) => {
      let timedOut = false
      let stopping: Promise<void> | undefined
      let failure: unknown
      const finish = () => {
        if (stopping || !child.pid || child.exitCode !== null || child.signalCode !== null) return
        stopping = terminateAgentProcess(child.pid, true).catch(() => { child.kill() })
      }
      const timer = setTimeout(() => { timedOut = true; finish() }, timeout)
      child.stdin.on('error', () => { /* Early exits are reported by close. */ })
      child.once('error', error => { failure = error; finish() })
      child.once('close', code => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', finish)
        void Promise.resolve(stopping).then(() => {
          if (failure) reject(failure)
          else resolve({ cancelled: signal?.aborted ?? false, timedOut, code })
        }, reject)
      })
      signal?.addEventListener('abort', finish, { once: true })
      if (signal?.aborted) { finish(); return }
      try { watch(child, finish, cwd) } catch (error) { failure = error; finish() }
    })
  } finally {
    // agy can briefly hold files in the scratch folder after process exit.
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

function readLines(stream: NodeJS.ReadableStream, onLine: (line: string) => void, overflow: () => void, limit: number): void {
  // Bound even an unterminated line, and never retain or log the CLI's output.
  let bytes = 0
  const lines = createInterface({ input: stream, crlfDelay: Infinity })
  stream.prependListener('data', chunk => {
    bytes += Buffer.byteLength(chunk)
    if (bytes > limit) { lines.close(); stream.resume(); overflow() }
  })
  lines.on('line', line => { if (bytes <= limit && line.length <= limit) onLine(line) })
}

export class AntigravitySignIn implements AgentSignInProvider {
  private pendingCode?: (code: string) => Promise<void>

  private readonly launcher: () => DriverLauncher | undefined
  private readonly openBrowser: (url: string) => Promise<void>
  private readonly loginTimeout: number

  constructor(launcher: () => DriverLauncher | undefined, openBrowser: (url: string) => Promise<void>, loginTimeout = LOGIN_TIMEOUT) {
    this.launcher = launcher
    this.openBrowser = openBrowser
    this.loginTimeout = loginTimeout
  }

  status(): Promise<AgentSignInState> {
    return this.readStatus(this.launcher())
  }

  private async readStatus(launcher: DriverLauncher | undefined, signal?: AbortSignal, checkSupport = true): Promise<AgentSignInState> {
    if (!launcher) return state('unavailable', 'Install Antigravity to sign in.')
    try {
      if (checkSupport) {
        let supportsLogin = false
        const help = await runAgy(launcher, ['acp', '--help'], signal, READ_TIMEOUT, (child, finish) => {
          for (const stream of [child.stdout, child.stderr]) {
            readLines(stream, line => { supportsLogin ||= /^\s*--login(?:\s|$)/.test(line) }, finish, 64 * 1024)
          }
          child.stdin.end()
        })
        if (help.cancelled) return state('signedOut')
        if (help.timedOut) return state('failed', 'Antigravity did not answer. Try again.')
        if (!supportsLogin || help.code !== 0) return state('unavailable', 'Update Antigravity to sign in from Ambio.')
      }

      let result: AgentSignInState | undefined
      const probe = await runAgy(launcher, ['acp'], signal, READ_TIMEOUT, (child, finish, cwd) => {
        const acp = new AcpClient({
          cwd, prompt: '', readOnly: true, mcpServers: [],
          send: line => { child.stdin.write(line + '\n') },
          onSession: () => {}, onEvent: () => {},
        })
        child.stderr.resume()
        child.once('close', () => acp.close())
        readLines(child.stdout, line => acp.receive(line), finish, 1024 * 1024)
        // session/new checks the cached profile without initiating OAuth.
        child.once('spawn', () => {
          void acp.open().then(async () => {
            result = state('signedIn')
            const deadline = setTimeout(finish, 500)
            try { await acp.disposeSession() } catch { /* Some ACP versions do not close sessions explicitly. */ }
            finally { clearTimeout(deadline) }
          }, error => {
            if (antigravityAcpSignInRequired(error)) result = state('signedOut')
          }).finally(finish)
        })
      })
      if (probe.cancelled) return state('signedOut')
      return result ?? (probe.timedOut ? state('signedOut') : state('failed', 'Could not check Antigravity sign-in. Try again.'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return state('unavailable', 'Install Antigravity to sign in.')
      return state('failed', 'Could not check Antigravity sign-in. Try again.')
    }
  }

  async start(emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<AgentSignInState> {
    const launcher = this.launcher()
    const before = await this.readStatus(launcher, signal)
    if (signal.aborted) return state('signedOut')
    if (!launcher || before.phase !== 'signedOut') return before
    let failure: string | undefined
    let verifying = false
    let sawLink = false
    let awaitingLink = false

    try {
      const login = await runAgy(launcher, ['acp', '--login'], signal, this.loginTimeout, (child, finish) => {
        const onLine = (raw: string) => {
          if (signal.aborted || failure || sawLink) return
          const line = raw.trim()
          if (!line) return
          if (line === GOOGLE_LINK || line === TERMINAL_LINK) {
            awaitingLink = true
            return
          }
          const rawUrl = awaitingLink ? line : line.startsWith(TERMINAL_LINK)
            ? line.slice(TERMINAL_LINK.length).trim() : undefined
          if (rawUrl === undefined) return
          const link = loginLink(rawUrl)
          if (!link) { failure = BAD_LINK; finish(); return }
          sawLink = true
          if (link.acceptsCode) this.pendingCode = async value => {
            const code = authorizationCode(value, link.nonce)
            if (!code) throw new Error(BAD_CODE)
            this.pendingCode = undefined
            verifying = true
            emit(state('verifying'))
            await new Promise<void>((resolve, reject) => child.stdin.write(code + '\n', error => {
              if (!error) { resolve(); return }
              failure = 'Antigravity stopped waiting for the code. Try signing in again.'
              finish()
              reject(new Error(failure))
            }))
          }
          const waiting = { ...state('waiting', link.acceptsCode
            ? 'Sign in with Google, then paste the code the Antigravity page shows.' : undefined),
            url: link.url, acceptsCode: link.acceptsCode }
          emit(waiting)
          void this.openBrowser(link.url).catch(() => {
            if (!signal.aborted && !verifying && child.exitCode === null && child.signalCode === null && !failure) {
              emit({ ...waiting, message: 'Open the sign-in page to continue with Google.' })
            }
          })
        }
        readLines(child.stdout, onLine, () => { failure = BAD_LINK; finish() }, 64 * 1024)
        child.stderr.resume()
      })
      if (login.cancelled) return state('signedOut')
      if (login.timedOut) return state('failed', 'Antigravity sign-in timed out. Try again.')
      if (failure) return state('failed', failure)
      if (login.code !== 0 || !sawLink) return state('failed', 'Antigravity could not complete sign-in. Try again.')
      if (!verifying) emit(state('verifying'))
      const after = await this.readStatus(launcher, signal, false)
      if (signal.aborted) return state('signedOut')
      return after.phase === 'signedIn' ? after : state('failed', 'Antigravity did not confirm sign-in. Try again.')
    } catch {
      return signal.aborted ? state('signedOut') : state('failed', 'Antigravity could not complete sign-in. Try again.')
    } finally {
      this.pendingCode = undefined
    }
  }

  async submitCode(code: string): Promise<void> {
    if (!this.pendingCode) throw new Error('Antigravity is no longer waiting for a code.')
    await this.pendingCode(code.trim())
  }
}
