import { isAgentSignInHost, type AgentSignInHost, type AgentSignInState } from '../src/shared/agentSignIn.ts'

export interface AgentSignInProvider {
  status(): Promise<AgentSignInState>
  /** Starts the CLI's own sign-in; emits each state; resolves with the last. */
  start(emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<AgentSignInState>
  /** For providers whose page shows a code to paste back. */
  submitCode?(code: string): Promise<void>
  useDeviceCode?(): void
  signOut?(): Promise<AgentSignInState>
}

const CACHE_MS = 60_000
type Flow = { state: AgentSignInState; controller: AbortController; done: Promise<void> }

export class AgentSignIn {
  private cache = new Map<AgentSignInHost, { state: AgentSignInState; expires: number }>()
  private checks = new Map<AgentSignInHost, Promise<AgentSignInState>>()
  private flows = new Map<AgentSignInHost, Flow>()
  private signOuts = new Map<AgentSignInHost, Promise<void>>()

  private readonly providers: Partial<Record<AgentSignInHost, AgentSignInProvider>>
  private readonly changed: (state: AgentSignInState) => void

  constructor(providers: Partial<Record<AgentSignInHost, AgentSignInProvider>>, changed: (state: AgentSignInState) => void) {
    this.providers = providers
    this.changed = changed
  }

  private provider(hostId: AgentSignInHost): AgentSignInProvider | undefined {
    return Object.hasOwn(this.providers, hostId) ? this.providers[hostId] : undefined
  }

  supports(hostId: string): hostId is AgentSignInHost {
    return isAgentSignInHost(hostId) && !!this.provider(hostId)
  }

  private unavailable(hostId: AgentSignInHost): AgentSignInState {
    return { hostId, phase: 'unavailable', message: 'Sign-in is unavailable for this agent.' }
  }

  private remember(state: AgentSignInState): AgentSignInState {
    this.cache.set(state.hostId, { state, expires: Date.now() + CACHE_MS })
    this.changed(state)
    return state
  }

  invalidate(hostId: AgentSignInHost): void {
    this.cache.delete(hostId)
    this.checks.delete(hostId)
  }

  /** A new authentication error invalidates any cached successful account check. */
  accountRejected(hostId: AgentSignInHost): void {
    if (this.cache.get(hostId)?.state.phase === 'signedIn') this.cache.delete(hostId)
  }

  async status(hostId: AgentSignInHost): Promise<AgentSignInState> {
    const flow = this.flows.get(hostId)
    if (flow) return flow.state
    const signingOut = this.signOuts.get(hostId)
    if (signingOut) await signingOut.catch(() => {})
    const cached = this.cache.get(hostId)
    if (cached && cached.expires > Date.now()) return cached.state
    const prior = this.checks.get(hostId)
    if (prior) return prior
    const provider = this.provider(hostId)
    if (!provider) return this.unavailable(hostId)
    const check = provider.status().catch((): AgentSignInState => ({
      hostId, phase: 'failed', message: 'Could not check sign-in status.',
    })).then(state => {
      if (this.checks.get(hostId) !== check) return this.flows.get(hostId)?.state ?? this.cache.get(hostId)?.state ?? state
      this.checks.delete(hostId)
      return this.remember(state)
    })
    this.checks.set(hostId, check)
    return check
  }

  start(hostId: AgentSignInHost, method?: 'device-code'): AgentSignInState {
    const provider = this.provider(hostId)
    const active = this.flows.get(hostId)
    if (active) {
      if (method === 'device-code' && active.state.canUseDeviceCode) provider?.useDeviceCode?.()
      return active.state
    }
    if (this.signOuts.has(hostId)) throw new Error('Wait until sign-out finishes.')
    if (!provider) return this.unavailable(hostId)
    if (method === 'device-code') throw new Error('Start signing in before requesting a code.')
    this.invalidate(hostId)
    const state: AgentSignInState = { hostId, phase: 'starting' }
    const controller = new AbortController()
    const emit = (state: AgentSignInState) => {
      flow.state = state
      this.changed(state)
    }
    const done = Promise.resolve().then(() => provider.start(emit, controller.signal))
      .catch((): AgentSignInState => ({ hostId, phase: 'failed', message: 'Could not finish signing in.' }))
      .then(state => {
        this.flows.delete(hostId)
        this.remember(state)
      })
    const flow: Flow = { state, controller, done }
    this.flows.set(hostId, flow)
    this.changed(state)
    return state
  }

  async submitCode(hostId: AgentSignInHost, code: string): Promise<void> {
    const provider = this.provider(hostId)
    if (!provider?.submitCode || !this.flows.get(hostId)?.state.acceptsCode) throw new Error('No sign-in is waiting for a code.')
    // One line only: the code is written to the CLI's stdin.
    if (typeof code !== 'string' || !code.trim() || code.length > 4096 || /[\r\n]/.test(code.trim())) throw new Error('Enter the code from the sign-in page.')
    await provider.submitCode(code.trim())
  }

  async cancel(hostId: AgentSignInHost): Promise<void> {
    const flow = this.flows.get(hostId)
    flow?.controller.abort()
    await flow?.done
  }

  async cancelAll(): Promise<void> {
    await Promise.all([...this.flows.keys()].map(hostId => this.cancel(hostId)))
  }

  isSigningOut(hostId: AgentSignInHost): boolean { return this.signOuts.has(hostId) }

  async signOut(hostId: AgentSignInHost): Promise<void> {
    const provider = this.provider(hostId)
    if (!provider?.signOut) throw new Error('Sign-out is unavailable for this agent.')
    if (this.flows.has(hostId)) throw new Error('Finish or cancel sign-in first.')
    const prior = this.signOuts.get(hostId)
    if (prior) return prior
    this.checks.delete(hostId)
    const pending = Promise.resolve().then(() => provider.signOut!()).then(state => {
      if (state.phase === 'failed') throw new Error(state.message ?? 'Could not sign out.')
      this.remember(state)
    }).finally(() => this.signOuts.delete(hostId))
    this.signOuts.set(hostId, pending)
    return pending
  }
}
