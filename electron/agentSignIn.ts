import type { AgentSignInHost, AgentSignInState, AgentSignInView } from '../src/shared/agentSignIn.ts'

export interface AgentSignInProvider {
  status(): Promise<AgentSignInState>
  /** Starts the CLI's own sign-in; emits each state; resolves with the last. */
  start(emit: (state: AgentSignInState) => void, signal: AbortSignal): Promise<AgentSignInState>
  /** For providers whose page shows a code to paste back. */
  submitCode?(code: string): Promise<void>
  signOut?(): Promise<AgentSignInState>
}

interface Connection {
  provider: AgentSignInProvider
  state?: AgentSignInView
  checkedAt: number
  check?: Promise<AgentSignInView>
  flow?: { controller: AbortController; done: Promise<AgentSignInView> }
  signingOut?: Promise<AgentSignInView>
}

export class AgentSignInRegistry {
  private connections = new Map<AgentSignInHost, Connection>()
  private changed: (state: AgentSignInView) => void

  constructor(providers: Partial<Record<AgentSignInHost, AgentSignInProvider>>, changed: (state: AgentSignInView) => void) {
    this.changed = changed
    for (const hostId of Object.keys(providers) as AgentSignInHost[]) {
      this.connections.set(hostId, { provider: providers[hostId]!, checkedAt: 0 })
    }
  }

  private connection(hostId: AgentSignInHost): Connection {
    const connection = this.connections.get(hostId)
    if (!connection) throw new Error('This agent does not support sign-in from Ambio.')
    return connection
  }

  private publish(connection: Connection, state: AgentSignInView): AgentSignInView {
    const view = { ...state, canSignOut: state.phase === 'signedIn' && !!connection.provider.signOut && state.canSignOut !== false }
    connection.state = view
    this.changed(view)
    return view
  }

  status(hostId: AgentSignInHost, refresh = false): Promise<AgentSignInView> {
    const connection = this.connection(hostId)
    if (connection.flow || connection.signingOut) return Promise.resolve(connection.state!)
    if (connection.check) return connection.check
    if (!refresh && connection.state && Date.now() - connection.checkedAt < 60000) return Promise.resolve(connection.state)
    if (!connection.state) this.publish(connection, { hostId, phase: 'checking' })
    connection.check = Promise.resolve().then(() => connection.provider.status())
      .catch(() => ({ hostId, phase: 'failed' as const, message: 'Could not check sign-in status.' }))
      .then(state => {
        if (connection.flow || connection.signingOut) return connection.state!
        connection.checkedAt = Date.now()
        return this.publish(connection, state)
      })
      .finally(() => { connection.check = undefined })
    return connection.check
  }

  start(hostId: AgentSignInHost): Promise<AgentSignInView> {
    const connection = this.connection(hostId)
    if (connection.flow || connection.signingOut) return Promise.resolve(connection.state!)
    const controller = new AbortController()
    const emit = (state: AgentSignInView) => { if (!controller.signal.aborted) this.publish(connection, state) }
    const done = Promise.resolve().then(async () => {
      await connection.check
      return connection.provider.start(emit, controller.signal)
    })
      .catch(() => ({ hostId, phase: 'failed' as const, message: 'Could not start sign-in.' }))
      .then(state => {
        connection.flow = undefined
        connection.checkedAt = Date.now()
        return this.publish(connection, controller.signal.aborted ? { hostId, phase: 'signedOut' } : state)
      })
    connection.flow = { controller, done }
    return Promise.resolve(this.publish(connection, { hostId, phase: 'starting' }))
  }

  async submitCode(hostId: AgentSignInHost, code: string): Promise<void> {
    const connection = this.connection(hostId)
    if (typeof code !== 'string' || !code.trim() || code.length > 4096 || /[\u0000-\u001f\u007f]/.test(code)) throw new Error('Paste the one-time code from the sign-in page.')
    if (!connection.flow || connection.flow.controller.signal.aborted || !connection.state?.acceptsCode || !connection.provider.submitCode) throw new Error('This agent is not waiting for a code.')
    await connection.provider.submitCode(code.trim())
  }

  cancel(hostId: AgentSignInHost): Promise<AgentSignInView> {
    const connection = this.connection(hostId)
    if (!connection.flow) return this.status(hostId)
    connection.flow.controller.abort()
    return connection.flow.done
  }

  cancelAll(): void {
    for (const connection of this.connections.values()) connection.flow?.controller.abort()
  }

  isSigningOut(hostId: string): boolean {
    return !!this.connections.get(hostId as AgentSignInHost)?.signingOut
  }

  signOut(hostId: AgentSignInHost): Promise<AgentSignInView> {
    const connection = this.connection(hostId)
    if (!connection.provider.signOut || connection.state?.canSignOut === false) throw new Error('Sign-out is unavailable for this connection.')
    if (connection.flow) return Promise.resolve(connection.state!)
    if (connection.signingOut) return connection.signingOut
    connection.signingOut = Promise.resolve().then(async () => {
      await connection.check
      return connection.provider.signOut!()
    }).then(state => {
      connection.checkedAt = 0
      return this.publish(connection, state)
    }).finally(() => { connection.signingOut = undefined })
    return connection.signingOut
  }
}
