import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import type { DeliveryLauncher } from './agentDelivery.ts'
import type { AgentSignInProvider } from './agentSignIn.ts'
import type { AgentSignInState } from '../src/shared/agentSignIn.ts'
import { CODEX_CLIENT_INFO } from './codexProtocol.ts'

const AUTH_ORIGIN = 'https://auth.openai.com'
const REQUEST_TIMEOUT = 15000
const SIGN_IN_TIMEOUT = 10 * 60_000
const UPDATE_CODEX = 'Update Codex to sign in from Ambio.'

interface AccountResponse {
  account: { type: 'chatgpt'; email: string | null; planType: string } | { type: 'apiKey' | 'amazonBedrock' } | null
  requiresOpenaiAuth: boolean
}

type LoginType = 'chatgpt' | 'chatgptDeviceCode'
type LoginResponse =
  | { type: 'chatgpt'; loginId: string; authUrl: string }
  | { type: 'chatgptDeviceCode'; loginId: string; verificationUrl: string; userCode: string }
interface LoginCompleted { loginId: string | null; success: boolean; error: string | null }
class RpcError extends Error {
  readonly code: number
  constructor(code: number, message: string) {
    super(message)
    this.code = code
  }
}
class SignInError extends Error {}

function state(phase: AgentSignInState['phase'], extra: Partial<AgentSignInState> = {}): AgentSignInState {
  return { hostId: 'codex', phase, ...extra }
}

function missingMethod(error: unknown): boolean {
  // Codex versions also report an unrecognized method as an unknown enum variant.
  return error instanceof RpcError && (error.code === -32601 ||
    error.code === -32600 && /unknown variant `account\/(read|login\/start|logout)`/.test(error.message))
}

function busyPort(error: unknown): boolean {
  return error instanceof RpcError && /(?:address already in use|port .* is already in use|EADDRINUSE|os error (?:98|48|10048)\b)/i.test(error.message)
}

function accountState({ account, requiresOpenaiAuth }: AccountResponse, env: NodeJS.ProcessEnv): AgentSignInState {
  if (account?.type === 'chatgpt') {
    const plan = typeof account.planType === 'string' ? account.planType.replace(/([a-z])([A-Z])/g, '$1 $2')
      .split(/[\s_-]+/).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ') : undefined
    return state('signedIn', { account: account.email ?? undefined, plan, canSignOut: true })
  }
  if (account?.type === 'apiKey') {
    return state('signedIn', { message: 'Codex uses an API key.', canSignOut: !env.OPENAI_API_KEY && !env.CODEX_API_KEY })
  }
  if (account?.type === 'amazonBedrock') return state('signedIn', { message: 'Codex uses Amazon Bedrock.' })
  if (account === null && requiresOpenaiAuth === false) return state('signedIn', { message: 'Codex is ready with your current configuration.' })
  if (account === null && requiresOpenaiAuth === true) return state('signedOut')
  throw new SignInError('Codex returned an account status Ambio could not read.')
}

function signInUrl(value: string): string {
  let url: URL
  try { url = new URL(value) } catch { throw new SignInError('Codex returned an invalid sign-in link.') }
  if (url.origin !== AUTH_ORIGIN || url.username || url.password) throw new SignInError('Codex returned an unexpected sign-in link.')
  return url.href
}

/** A private stdio connection for the account API. It never creates a thread or writes a log. */
class CodexAccountClient {
  private readonly process
  private readonly lines
  private nextId = 0
  private pending = new Map<number, { resolve(value: any): void; reject(error: Error): void }>()
  private ended = new AbortController()
  private readonly exited: Promise<void>
  onLogin?: (completed: LoginCompleted) => void
  get signal(): AbortSignal { return this.ended.signal }

  constructor(launcher: DeliveryLauncher, env: NodeJS.ProcessEnv) {
    const childEnv = { ...env }
    if (launcher.bundledNode) childEnv.ELECTRON_RUN_AS_NODE = '1'
    else delete childEnv.ELECTRON_RUN_AS_NODE
    this.process = spawn(launcher.command, [...launcher.args, 'app-server'], {
      cwd: tmpdir(), env: childEnv, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      detached: process.platform !== 'win32',
    })
    this.lines = createInterface({ input: this.process.stdout })
    this.lines.on('line', line => {
      let message: any
      try { message = JSON.parse(line) } catch { return }
      if (!message || typeof message !== 'object') return
      if (message.method === 'account/login/completed' && typeof message.params?.loginId === 'string') {
        this.onLogin?.(message.params)
      } else if (!message.method) {
        const reply = this.pending.get(message.id)
        if (message.error) reply?.reject(new RpcError(message.error.code, String(message.error.message ?? '')))
        else reply?.resolve(message.result)
      }
    })
    const ended = () => {
      this.ended.abort(new SignInError('Codex closed before finishing the account request.'))
      for (const reply of this.pending.values()) reply.reject(this.signal.reason)
    }
    this.process.stdin.on('error', ended)
    this.process.once('error', ended)
    this.exited = new Promise(resolve => this.process.once('close', () => { ended(); resolve() }))
  }

  async request<T>(method: string, params: unknown, timeout = REQUEST_TIMEOUT): Promise<T> {
    this.signal.throwIfAborted()
    const id = ++this.nextId
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<T>((resolve, reject) => {
        timer = setTimeout(() => reject(new SignInError('Codex did not answer the account request.')), timeout)
        this.pending.set(id, { resolve, reject })
        this.process.stdin.write(JSON.stringify({ id, method, params }) + '\n')
      })
    } finally {
      clearTimeout(timer)
      this.pending.delete(id)
    }
  }

  async initialize(): Promise<void> {
    await this.request('initialize', { clientInfo: CODEX_CLIENT_INFO })
    this.process.stdin.write('{"method":"initialized","params":{}}\n')
  }

  async close(): Promise<void> {
    this.lines.close()
    this.process.stdin.end()
    const pid = this.process.pid
    // A Node shim may have launched Codex as a child. End the group if EOF
    // does not close it promptly, so it cannot keep a callback listener open.
    const timer = setTimeout(() => {
      if (!pid) return
      try {
        if (process.platform === 'win32') {
          const killer = spawn('taskkill.exe', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
          killer.on('error', () => this.process.kill())
        } else process.kill(-pid, 'SIGKILL')
      } catch { this.process.kill() }
    }, 1000)
    try { await this.exited } finally { clearTimeout(timer) }
  }
}

interface CodexSignInOptions {
  launcher(): DeliveryLauncher | undefined
  openBrowser(url: string): Promise<void>
  hasActiveRun(): boolean
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

export function codexSignIn(options: CodexSignInOptions): AgentSignInProvider {
  const env = options.env ?? process.env
  const read = async (client: CodexAccountClient) =>
    accountState(await client.request<AccountResponse>('account/read', { refreshToken: false }), env)
  let switchToCode: (() => void) | undefined

  const withClient = async (operation: (client: CodexAccountClient) => Promise<AgentSignInState>, failure: string) => {
    let client: CodexAccountClient | undefined
    try {
      const launcher = options.launcher()
      if (!launcher) return state('unavailable', { message: 'Install Codex to sign in.' })
      client = new CodexAccountClient(launcher, env)
      await client.initialize()
      return await operation(client)
    } catch (error) {
      if (missingMethod(error)) return state('unavailable', { message: UPDATE_CODEX })
      // Opaque CLI errors may contain OAuth URLs, codes or credentials.
      return state('failed', { message: error instanceof SignInError ? error.message : failure })
    } finally { await client?.close() }
  }

  return {
    status: () => withClient(read, 'Could not check whether Codex is signed in.'),
    useDeviceCode: () => switchToCode?.(),
    start: (emit, cancel) => withClient(async client => {
      const timeout = AbortSignal.timeout(options.timeoutMs ?? SIGN_IN_TIMEOUT)
      const stopped = AbortSignal.any([cancel, timeout, client.signal])
      let loginId: string | undefined
      const cancelLogin = async () => {
        if (!loginId) return
        await client.request('account/login/cancel', { loginId }, 2000)
        loginId = undefined
      }
      // Notifications can arrive before the start response. This bounded
      // buffer keeps those notifications until the login id is known.
      const completed = new Map<string, LoginCompleted>()
      let notify: ((result: LoginCompleted) => void) | undefined
      client.onLogin = result => {
        if (completed.size >= 8) completed.delete(completed.keys().next().value!)
        completed.set(result.loginId!, result)
        if (result.loginId === loginId) notify?.(result)
      }
      const startLogin = async (type: LoginType) => {
        const login = await client.request<LoginResponse>('account/login/start', { type })
        if (typeof login?.loginId !== 'string' || !login.loginId) throw new SignInError('Codex did not return a sign-in session.')
        loginId = login.loginId
        stopped.throwIfAborted()
        if (login.type !== 'chatgpt' && (login.type !== 'chatgptDeviceCode' || typeof login.userCode !== 'string' || !login.userCode)) {
          throw new SignInError('Codex returned an unsupported sign-in method.')
        }
        return login
      }
      try {
        stopped.throwIfAborted()
        const before = await read(client)
        if (before.phase === 'signedIn') return before
        stopped.throwIfAborted()
        let login: LoginResponse
        try { login = await startLogin('chatgpt') }
        catch (error) {
          if (!busyPort(error)) throw error
          login = await startLogin('chatgptDeviceCode')
        }

        for (;;) {
          const attempt = login
          const browserLogin = attempt.type === 'chatgpt'
          const url = signInUrl(browserLogin ? attempt.authUrl : attempt.verificationUrl)
          const waiting = state('waiting', { url, ...(browserLogin ? { canUseDeviceCode: true } : { userCode: attempt.userCode }) })
          let stop: () => void
          const result = await new Promise<LoginCompleted | 'device-code'>((resolve, reject) => {
            stop = () => reject(stopped.reason)
            stopped.addEventListener('abort', stop, { once: true })
            notify = resolve
            switchToCode = browserLogin ? () => resolve('device-code') : undefined
            const early = completed.get(login.loginId)
            if (stopped.aborted) stop()
            else if (early) resolve(early)
            else {
              emit(waiting)
              if (stopped.aborted) return
              void options.openBrowser(url).catch(() => {
                if (notify === resolve && !stopped.aborted) emit({ ...waiting, message: 'Open the sign-in page to continue.' })
              })
            }
          }).finally(() => {
            stopped.removeEventListener('abort', stop)
            notify = undefined
            switchToCode = undefined
          })
          stopped.throwIfAborted()
          if (result === 'device-code') {
            emit(state('starting'))
            await cancelLogin()
            stopped.throwIfAborted()
            login = await startLogin('chatgptDeviceCode')
            continue
          }

          loginId = undefined
          if (result.success !== true) {
            throw new SignInError(/expired|timed out/i.test(result.error ?? '') ? 'The Codex sign-in request expired.' : 'Codex could not complete sign-in.')
          }
          emit(state('verifying'))
          const status = await read(client)
          stopped.throwIfAborted()
          if (status.phase !== 'signedIn') throw new SignInError('Codex could not confirm sign-in.')
          return status
        }
      } catch (error) {
        if (cancel.aborted) {
          await cancelLogin().catch(() => {})
          return read(client)
        }
        if (timeout.aborted) return state('failed', { message: 'Codex sign-in timed out.' })
        throw error
      } finally { await cancelLogin().catch(() => {}) }
    }, 'Could not start Codex sign-in.'),
    signOut: async () => {
      if (options.hasActiveRun()) throw new Error('Stop Codex’s running turn first.')
      return withClient(async client => {
        const before = await read(client)
        if (before.phase !== 'signedIn') return before
        if (!before.canSignOut) throw new SignInError('This Codex account cannot be signed out from Ambio.')
        if (options.hasActiveRun()) throw new SignInError('Stop Codex’s running turn first.')
        await client.request('account/logout', {})
        const after = await read(client)
        if (after.canSignOut) throw new SignInError('Codex still reports a signed-in account.')
        return after
      }, 'Could not sign out of Codex.')
    },
  }
}
