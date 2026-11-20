import type { AgentSignInHost, AgentSignInState } from '../src/shared/agentSignIn.ts'

export interface AgentSignInProvider {
  status(): Promise<AgentSignInState>
  /** Starts the CLI's own sign-in; emits each state; resolves with the last. */
  start(emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<AgentSignInState>
  /** For providers whose page shows a code to paste back. */
  submitCode?(code: string): Promise<void>
  signOut?(): Promise<AgentSignInState>
}

interface SignInOperation {
  state: AgentSignInState
  pending: Promise<AgentSignInState>
  controller?: AbortController
}

const STATUS_TTL = 60_000

export class AgentSignIn {
  private readonly cache = new Map<AgentSignInHost, { state: AgentSignInState; expires: number }>()
  private readonly checks = new Map<AgentSignInHost, Promise<AgentSignInState>>()
  private readonly operations = new Map<AgentSignInHost, SignInOperation>()

  private readonly providers: Partial<Record<AgentSignInHost, AgentSignInProvider>>
  private readonly changed: (state: AgentSignInState) => void

  constructor(providers: Partial<Record<AgentSignInHost, AgentSignInProvider>>, changed: (state: AgentSignInState) => void) {
    this.providers = providers
    this.changed = changed
  }

  private provider(hostId: AgentSignInHost): AgentSignInProvider {
    const provider = Object.hasOwn(this.providers, hostId) && this.providers[hostId]
    if (!provider) throw new Error('This agent does not support signing in from Ambio.')
    return provider
  }

  private remember(state: AgentSignInState): AgentSignInState {
    this.cache.set(state.hostId, { state, expires: Date.now() + STATUS_TTL })
    this.changed(state)
    return state
  }

  async status(hostId: AgentSignInHost, refresh = false): Promise<AgentSignInState> {
    const provider = this.provider(hostId)
    const active = this.operations.get(hostId)
    if (active) return active.state
    const pending = this.checks.get(hostId)
    if (pending) return pending
    const cached = this.cache.get(hostId)
    if (!refresh && cached && cached.expires > Date.now()) return cached.state
    const check = Promise.resolve().then(() => provider.status()).catch((): AgentSignInState =>
      ({ hostId, phase: 'failed', message: 'Could not check sign-in. Try again.' }),
    ).then(state => this.operations.get(hostId)?.state ?? this.remember(state))
      .finally(() => this.checks.delete(hostId))
    this.checks.set(hostId, check)
    return check
  }

  async start(hostId: AgentSignInHost): Promise<AgentSignInState> {
    const provider = this.provider(hostId)
    const active = this.operations.get(hostId)
    if (active) return active.state
    const controller = new AbortController()
    return this.run(hostId, 'starting', emit => provider.start(emit, controller.signal), controller)
  }

  async submitCode(hostId: AgentSignInHost, code: string): Promise<void> {
    const provider = this.provider(hostId)
    const active = this.operations.get(hostId)
    if (!active?.state.acceptsCode || !provider.submitCode) throw new Error('There is no sign-in waiting for a code.')
    if (typeof code !== 'string' || code.length > 8192) throw new Error('Enter the code from the sign-in page.')
    await provider.submitCode(code)
  }

  async cancel(hostId: AgentSignInHost): Promise<AgentSignInState> {
    this.provider(hostId)
    const active = this.operations.get(hostId)
    active?.controller?.abort()
    return active?.pending ?? this.status(hostId)
  }

  async signOut(hostId: AgentSignInHost): Promise<AgentSignInState> {
    const provider = this.provider(hostId)
    const active = this.operations.get(hostId)
    if (active) return active.state
    if (!provider.signOut) throw new Error('This agent does not support signing out from Ambio.')
    return this.run(hostId, 'verifying', () => provider.signOut!())
  }

  async stopAll(): Promise<void> {
    const active = Array.from(this.operations.values())
    active.forEach(operation => operation.controller?.abort())
    await Promise.allSettled([...active.map(operation => operation.pending), ...this.checks.values()])
  }

  private run(hostId: AgentSignInHost, phase: 'starting' | 'verifying', act: (emit: (state: AgentSignInState) => void) => Promise<AgentSignInState>, controller?: AbortController): AgentSignInState {
    const state: AgentSignInState = { hostId, phase }
    const emit = (next: AgentSignInState) => {
      operation.state = next
      this.changed(next)
    }
    const priorCheck = this.checks.get(hostId)
    const pending = Promise.resolve(priorCheck).then(() => act(emit)).catch((): AgentSignInState =>
      ({ hostId, phase: 'failed', message: 'Could not finish sign-in. Try again.' }),
    ).then(next => {
      this.operations.delete(hostId)
      return this.remember(next)
    })
    const operation: SignInOperation = { state, controller, pending }
    this.operations.set(hostId, operation)
    this.changed(state)
    return state
  }
}
