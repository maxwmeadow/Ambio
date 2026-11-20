export type AgentSignInHost = 'claude-code' | 'codex' | 'antigravity-cli'

export type AgentSignInPhase =
  | 'checking'    // status is being read
  | 'signedOut'
  | 'starting'    // the sign-in process is starting
  | 'waiting'     // waiting for the person on the provider's page
  | 'verifying'   // the provider answered; confirming the CLI is signed in
  | 'signedIn'
  | 'unavailable' // the CLI is not installed or too old to sign in from Ambio
  | 'failed'

export interface AgentSignInState {
  hostId: AgentSignInHost
  phase: AgentSignInPhase
  /** Who is signed in, as the CLI reports it (an email or account name). */
  account?: string
  /** The plan in words, when the CLI reports one ("Max", "Plus", "AI Pro"). */
  plan?: string
  /** The provider's sign-in page, while waiting. */
  url?: string
  /** A one-time code the person enters on the provider's page (device code). */
  userCode?: string
  /** The provider's page shows a code the person pastes back into Ambio. */
  acceptsCode?: boolean
  /** Plain-language status or failure for the person. */
  message?: string
}

/** The registry adds this capability to the renderer's view of the state. */
export type AgentSignInView = AgentSignInState & { canSignOut?: boolean }
