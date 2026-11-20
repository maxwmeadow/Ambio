import type { AgentSignInState } from '../../shared/agentSignIn'

export function agentSignInModel(state: AgentSignInState & { canSignOut?: boolean }) {
  switch (state.phase) {
    case 'checking': return { text: 'Checking sign-in…' }
    case 'signedOut': return { text: 'Signed out', start: 'Sign in' }
    case 'starting': return { text: 'Starting sign-in…', cancel: true }
    case 'waiting': return { text: 'Finish signing in on the page that opened.', cancel: true, url: state.url, userCode: state.userCode, acceptsCode: state.acceptsCode }
    case 'verifying': return { text: 'Checking sign-in…', cancel: true }
    case 'signedIn': {
      const account = state.account ? `Signed in as ${state.account}` : 'Signed in'
      const detail = state.plan ? `${state.plan} plan` : state.message
      return { text: detail ? `${account} (${detail})` : account, signOut: state.canSignOut }
    }
    case 'unavailable': return { text: state.message ?? 'Sign-in is unavailable.' }
    case 'failed': return { text: state.message ?? 'Could not sign in.', start: 'Try again' }
  }
}
