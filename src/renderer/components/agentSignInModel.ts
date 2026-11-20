import type { AgentSignInState } from '../../shared/agentSignIn.ts'

export function signInControls(state: AgentSignInState, compact = false) {
  const waiting = state.phase === 'waiting'
  return {
    visible: !compact || state.phase !== 'signedIn',
    start: state.phase === 'signedOut' ? 'Sign in' : state.phase === 'failed' ? 'Try again' : undefined,
    signOut: state.phase === 'signedIn' && state.canSignOut === true,
    cancel: waiting || state.phase === 'starting' || state.phase === 'verifying',
    url: waiting ? state.url : undefined,
    userCode: waiting ? state.userCode : undefined,
    acceptsCode: waiting && state.acceptsCode === true,
    useDeviceCode: waiting && state.canUseDeviceCode === true && !state.userCode && !state.acceptsCode,
  }
}

export function signInStatusText(state: AgentSignInState): string | undefined {
  switch (state.phase) {
    case 'checking': return 'Checking sign-in…'
    case 'starting': return 'Starting sign-in…'
    case 'waiting': return state.message ?? 'Finish signing in on the page that opened.'
    case 'verifying': return 'Confirming sign-in…'
    case 'signedIn': return [state.account ? `Signed in as ${state.account}` : state.message ?? 'Signed in', state.plan && (/\bplan$/i.test(state.plan) ? state.plan : `${state.plan} plan`)].filter(Boolean).join(', ')
    default: return state.message
  }
}
