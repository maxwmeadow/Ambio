import type { AgentSignInState } from '../../shared/agentSignIn.ts'

export function agentSignInView(state: AgentSignInState, canSignOut: boolean) {
  const { phase } = state
  return {
    message: phase === 'signedIn' ? [state.account ? `Signed in as ${state.account}` : 'Signed in', state.plan].filter(Boolean).join('  ')
      : state.message ?? (phase === 'checking' ? 'Checking sign-in…'
        : phase === 'starting' ? 'Starting sign-in…'
          : phase === 'verifying' ? 'Verifying sign-in…'
            : phase === 'waiting' ? 'Finish signing in on the page that opened.' : undefined),
    start: phase === 'signedOut' ? 'Sign in' : phase === 'failed' ? 'Try again' : undefined,
    cancel: phase === 'starting' || phase === 'waiting' || phase === 'verifying',
    signOut: phase === 'signedIn' && canSignOut,
    url: phase === 'waiting' ? state.url : undefined,
    userCode: phase === 'waiting' ? state.userCode : undefined,
    acceptsCode: phase === 'waiting' && state.acceptsCode === true,
  }
}
