import { RUN_NEEDS_INSTALL, agentName, type AgentToolSetup, type DeliveryHost } from './agentDelivery.ts'
import type { AgentSignInPhase } from './agentSignIn.ts'

/**
 * Whether an agent Ambio runs can take a message right now: the one answer
 * behind its color in Settings, in setup and in the message box (DECISIONS
 * 2026-12-24). Whether the person also uses Ambio in sessions they start
 * themselves is a separate choice and never changes it.
 */
export type AgentReadinessState =
  | 'checking'
  | 'ready'
  | 'signIn'
  | 'signingIn'
  /** It reads Ambio's tools from its app's settings, and they are not there (Cursor). */
  | 'needsApp'
  /** Installed, but it cannot say whether it is signed in and has not answered here yet. */
  | 'untested'
  | 'testing'
  /** Found, but it stops with an error or cannot be used. */
  | 'broken'
  | 'missing'

/** Green, yellow, red and grey. */
export type AgentTone = 'ready' | 'attention' | 'broken' | 'off'

export interface AgentReadiness {
  state: AgentReadinessState
  tone: AgentTone
  /** One or two words, under the agent's name. */
  label: string
  /** The same in a sentence. */
  detail: string
  /** What the agent itself said went wrong. */
  error?: string
}

export interface AgentFacts {
  host?: Pick<DeliveryHost, 'id' | 'available' | 'discoveryError' | 'signIn' | 'worked'>
  signIn?: { phase: AgentSignInPhase; message?: string }
  /** For an agent that needs Ambio in its app's settings. */
  toolSetup?: AgentToolSetup
  /** The error its program stopped with when asked for its version. */
  startError?: string
  test?: { state: 'sending' | 'answered' | 'failed'; error?: string }
}

export function agentReadiness({ host, signIn, toolSetup, startError, test }: AgentFacts): AgentReadiness {
  if (!host) return { state: 'checking', tone: 'off', label: 'Checking', detail: 'Looking for it on this computer' }
  const name = agentName(host.id)
  if (!host.available) return host.discoveryError
    ? { state: 'broken', tone: 'broken', label: 'Can’t be used', detail: 'The program chosen for it can’t be used', error: host.discoveryError }
    : { state: 'missing', tone: 'off', label: 'Not installed', detail: 'Not installed on this computer' }
  if (startError) return { state: 'broken', tone: 'broken', label: 'Won’t start', detail: 'Found, but it stopped with an error when Ambio started it', error: startError }
  if (test?.state === 'sending') return { state: 'testing', tone: 'attention', label: 'Testing', detail: 'Waiting for its answer to a test message' }

  const needs = RUN_NEEDS_INSTALL[host.id]
  if (needs && toolSetup !== 'configured') {
    if (!toolSetup) return { state: 'checking', tone: 'off', label: 'Checking', detail: `Checking ${needs.app}’s settings` }
    return toolSetup === 'missing'
      ? { state: 'needsApp', tone: 'attention', label: 'One step left', detail: `Needs Ambio in ${needs.app}’s settings before it can use your map` }
      : { state: 'needsApp', tone: 'attention', label: 'Check settings', detail: `Ambio could not read ${needs.app}’s settings` }
  }

  if (host.signIn && signIn?.phase !== 'unavailable') switch (signIn?.phase) {
    case undefined:
    case 'checking': return { state: 'checking', tone: 'off', label: 'Checking', detail: 'Checking its sign-in' }
    case 'starting': return { state: 'signingIn', tone: 'attention', label: 'Signing in', detail: 'Opening the sign-in page' }
    case 'waiting': return { state: 'signingIn', tone: 'attention', label: 'Signing in', detail: signIn.message ?? 'Finish signing in on the page that opened' }
    case 'verifying': return { state: 'signingIn', tone: 'attention', label: 'Signing in', detail: 'Confirming the sign-in' }
    case 'signedOut': return { state: 'signIn', tone: 'attention', label: 'Sign in', detail: signIn.message ?? 'Signed out' }
    case 'failed': return { state: 'signIn', tone: 'attention', label: 'Sign in', detail: signIn.message ?? 'The sign-in did not finish' }
  }
  if (test?.state === 'failed') return { state: 'broken', tone: 'broken', label: 'Didn’t answer', detail: 'It started, but the test message did not get an answer', error: test.error }
  if (!host.signIn || signIn?.phase === 'unavailable') {
    if (!host.worked && test?.state !== 'answered') return { state: 'untested', tone: 'attention', label: 'Not tested', detail: signIn?.message ?? 'Found, but Ambio can’t check its sign-in' }
  }
  return { state: 'ready', tone: 'ready', label: 'Ready', detail: 'Ready to message' }
}

/** Ambio's own chat: ready once a model service it can use is connected. */
export function chatReadiness(providers: ReadonlyArray<{ hasKey: boolean; baseUrl: string }> | undefined): AgentReadiness {
  if (!providers) return { state: 'checking', tone: 'off', label: 'Checking', detail: 'Checking its connection' }
  return providers.some(chatProviderUsable)
    ? { state: 'ready', tone: 'ready', label: 'Ready', detail: 'Ready to message' }
    : { state: 'signIn', tone: 'attention', label: 'Connect', detail: providers.length ? 'Its connection needs a new key or sign-in' : 'Needs a connection' }
}

/** A model service on this computer needs no key. */
export function chatProviderUsable(provider: { hasKey: boolean; baseUrl: string }): boolean {
  return provider.hasKey || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(provider.baseUrl)
}

export type ReadinessTone = 'ready' | 'attention' | 'blocked' | 'neutral'
export interface DeliveryReadinessResult { tone: ReadinessTone; text: string; fix?: 'agents' | 'connections'; fixLabel?: string }

/**
 * The same answer above the message box, where it is only shown when
 * something is in the way of sending. An agent that has not answered here yet
 * can still be sent to: the message is its test.
 */
export function deliveryReadiness({ hostId, hosts, chat, ...facts }: {
  hostId: string; hosts: DeliveryHost[]
  chat?: { service: string; keyMissing: boolean; auth?: 'chatgpt' }
} & Pick<AgentFacts, 'toolSetup' | 'signIn' | 'startError'>): DeliveryReadinessResult {
  if (chat) return chat.keyMissing
    ? { tone: 'blocked', text: chat.auth === 'chatgpt' ? 'Reconnect ChatGPT to continue.' : `Re-enter the API key for ${chat.service}.`, fix: 'connections' }
    : { tone: 'ready', text: `Runs inside Ambio with ${chat.service}. Nothing else needs to be open.` }
  const host = hosts.find(item => item.id === hostId && item.route === 'run')
  if (!host) return { tone: 'blocked', text: 'Choose an agent.', fix: 'agents' }
  const { state, detail, error } = agentReadiness({ host, ...facts })
  const app = RUN_NEEDS_INSTALL[host.id]?.app
  switch (state) {
    case 'missing': return { tone: 'blocked', text: `${host.label} was not found on this computer.`, fix: 'agents' }
    case 'broken': return host.available
      ? { tone: 'attention', text: `${host.label} stopped with an error when Ambio started it: ${error}`, fix: 'agents', fixLabel: 'Fix it' }
      : { tone: 'blocked', text: error ?? `${host.label} can’t be used.`, fix: 'agents' }
    case 'needsApp': return facts.toolSetup === 'missing'
      ? { tone: 'blocked', text: `Add Ambio to ${app} to enable Ambio’s tools for this conversation.`, fix: 'agents', fixLabel: `Set up ${app}` }
      : { tone: 'attention', text: `Could not check Ambio’s tool setup for ${app}.`, fix: 'agents', fixLabel: 'Check setup' }
    case 'signIn': return { tone: 'attention', text: facts.signIn?.phase === 'failed' ? `${host.label}: ${detail}` : `${host.label} is signed out.`, fix: 'agents', fixLabel: 'Sign in' }
    case 'signingIn': return { tone: 'attention', text: `Finish signing in to ${host.label}, then send.`, fix: 'agents', fixLabel: 'Sign in' }
    case 'checking': return { tone: 'neutral', text: app ? `Checking Ambio’s tool setup for ${app}…` : `Checking ${host.label}…` }
    default: return { tone: 'ready', text: `Ambio starts ${host.label} in this project when you send. Nothing else needs to be open.` }
  }
}
