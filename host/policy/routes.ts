/**
 * What each route will actually let an agent do (docs/REMOTE_AND_MOBILE_PLAN.md
 * §4.2, §7.7). Policy and clients read these capabilities, never client names.
 * A route not listed here is unqualified: it counts as full access, and a
 * device may start or answer it only with the full ceiling.
 */
import type { AgentAccess } from '../../src/shared/agentDelivery.ts'
import type { EffectiveCapability } from '../../src/shared/remote/changes.ts'

export interface RouteCapabilities {
  client: string
  /** Whether the route really holds the agent to the chosen level. */
  enforcesAccess: boolean
  /** What each offered level lets the agent do without asking. */
  levels: Partial<Record<AgentAccess, EffectiveCapability>>
  /** What the route does with no level chosen. */
  unset: EffectiveCapability
  canSteer: boolean
  canInterrupt: boolean
  /** A host restart refuses what was waiting (plan §7.6). */
  approvalsSurviveRestart: false
  /** open: an approval waits until answered while an approving device is paired; bounded: the CLI's own limit ends it. */
  approvalWait: 'open' | 'bounded'
}

export const CAPABILITY_ORDER: readonly EffectiveCapability[] = ['read-only', 'edits', 'commands', 'full']

export const within = (capability: EffectiveCapability, ceiling: EffectiveCapability) =>
  CAPABILITY_ORDER.indexOf(capability) <= CAPABILITY_ORDER.indexOf(ceiling)

/** Routes qualified for remote use. Claude Code through the Agent SDK enforces four levels and asks through the desk. */
export const ROUTES: readonly RouteCapabilities[] = [
  {
    client: 'claude-code',
    enforcesAccess: true,
    // Ask me asks before edits and commands; Allow edits before commands; Auto
    // runs commands its own safety check allows; Full access asks for nothing.
    levels: { ask: 'read-only', edits: 'edits', auto: 'commands', full: 'full' },
    unset: 'full',
    canSteer: true,
    canInterrupt: true,
    approvalsSurviveRestart: false,
    approvalWait: 'open',
  },
]

export function route(client: string): RouteCapabilities | undefined {
  return ROUTES.find(item => item.client === client)
}

/**
 * What a turn on this client at this level will be able to do. An
 * unqualified route, or a level the route does not offer, counts as full:
 * main refuses a level a route does not honour, never widens it, but policy
 * must not assume that.
 */
export function effectiveCapability(client: string, access?: AgentAccess): EffectiveCapability {
  const qualified = route(client)
  if (!qualified?.enforcesAccess) return 'full'
  if (!access) return qualified.unset
  return qualified.levels[access] ?? 'full'
}
