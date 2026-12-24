/**
 * What each route will actually let an agent do (docs/REMOTE_AND_MOBILE_PLAN.md
 * §4.2, §7.7). Policy and clients read these capabilities, never client names.
 * A route not listed here is unqualified: it counts as full access, and a
 * device may start or answer it only with the full ceiling.
 */
import { AGENT_ACCESS, CHAT_DELIVERY, type AgentAccess, type ModelOption } from '../agentDelivery.ts'
import type { ConversationSeat } from '../agentTeams.ts'
import type { EffectiveCapability } from './changes.ts'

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

/** A device's limit in words, as Settings, Devices and the phone show it. */
export const CAPABILITY_LIMITS: ReadonlyArray<{ value: EffectiveCapability; label: string; detail: string }> = [
  { value: 'read-only', label: 'Read only', detail: 'Agents started from the phone read and answer, and change nothing.' },
  { value: 'edits', label: 'Edit files', detail: 'Agents may edit files in the project, and ask before running commands.' },
  { value: 'commands', label: 'Edit and run commands', detail: 'Agents may edit files and run commands without asking.' },
  { value: 'full', label: 'Full access', detail: 'Agents may do anything they could at this computer.' },
]

export const within = (capability: EffectiveCapability, ceiling: EffectiveCapability) =>
  CAPABILITY_ORDER.indexOf(capability) <= CAPABILITY_ORDER.indexOf(ceiling)

/** A route that runs as it always does whatever is chosen: it counts as full access (plan §4.2). */
const unenforced = (client: string): RouteCapabilities => ({
  client, enforcesAccess: false, levels: {}, unset: 'full',
  canSteer: false, canInterrupt: true, approvalsSurviveRestart: false, approvalWait: 'open',
})

const ALL_FULL: RouteCapabilities['levels'] = { confirm: 'full', edits: 'full', auto: 'full', full: 'full' }

/**
 * Every route Ambio runs, with what each level really lets the agent do
 * (plan §4.2, read from `electron/agentDrivers.ts`). Main refuses a level a
 * route does not offer, so a level missing here is never run.
 */
export const ROUTES: readonly RouteCapabilities[] = [
  {
    client: 'claude-code',
    enforcesAccess: true,
    // Ask me (confirm) asks before edits and commands; Allow edits before commands; Auto
    // runs commands its own safety check allows; Full access asks for nothing.
    levels: { confirm: 'read-only', edits: 'edits', auto: 'commands', full: 'full' },
    unset: 'full',
    canSteer: true,
    canInterrupt: true,
    approvalsSurviveRestart: false,
    approvalWait: 'open',
  },
  {
    // Native Codex (App Server). Ask me keeps the project sandbox, where edits and
    // commands run without asking; Auto lets Codex's own reviewer approve leaving
    // it. With no level (exec conversations) it runs with full access.
    client: 'codex',
    enforcesAccess: true,
    levels: { confirm: 'commands', auto: 'full', full: 'full' },
    unset: 'full',
    canSteer: true,
    canInterrupt: true,
    approvalsSurviveRestart: false,
    approvalWait: 'open',
  },
  {
    // Ask me follows the person's own Antigravity settings, which as installed let
    // it edit the project without asking, so it counts as editing (agy 1.6.1).
    client: 'antigravity-cli',
    enforcesAccess: true,
    levels: { confirm: 'edits', edits: 'edits', auto: 'commands', full: 'full' },
    unset: 'full',
    canSteer: true,
    canInterrupt: true,
    approvalsSurviveRestart: false,
    approvalWait: 'open',
  },
  {
    // Copilot asks before edits and commands with its approvals on; Auto lets its
    // own review approve what it judges safe. With no level it runs with --yolo.
    client: 'copilot-cli',
    enforcesAccess: true,
    levels: { confirm: 'read-only', edits: 'edits', auto: 'commands', full: 'full' },
    unset: 'full',
    canSteer: true,
    canInterrupt: true,
    approvalsSurviveRestart: false,
    approvalWait: 'open',
  },
  {
    // Ambio chat asks before anything but reading and drawing on the map; it offers no levels.
    client: CHAT_DELIVERY,
    enforcesAccess: true,
    levels: {},
    unset: 'read-only',
    canSteer: false,
    canInterrupt: true,
    approvalsSurviveRestart: false,
    approvalWait: 'open',
  },
  // Cursor passes --force; Devin approves everything itself. Grok and
  // Muse offer levels, but each counts as full access until checked against a real install.
  unenforced('cursor-cli'),
  { ...unenforced('grok'), levels: ALL_FULL, canSteer: true },
  unenforced('devin-cli'),
  { ...unenforced('muse'), levels: ALL_FULL, canSteer: true },
]

/** Routes a device may start a new conversation on through the host: every one, Ambio chat included. */
export const startsRemotely = (_route: RouteCapabilities) => true

/** An agent a device may start, as `routes.list` gives it: what the composer offers for it. */
export interface AgentRouteView {
  client: string
  label: string
  /** The models the desktop's model menu offers, each with its thinking levels. */
  models: ModelOption[]
  /** The access levels this device may choose, within its limit, with what each lets the agent do. */
  access: Array<{ id: AgentAccess; label: string; effective: EffectiveCapability }>
  /** For an agent that offers no levels: what it does, which is what every turn on it may do. */
  unset?: EffectiveCapability
  canSteer: boolean
  /**
   * Set when the choice is a team (`team:<id>`, docs/AGENT_TEAMS_PLAN.md): who
   * leads it and its roles. It offers no models or levels: each member runs as
   * the person set it, within this device's limit, and `unset` is the most any
   * of them may do. `leadSeat` is where its lead runs, which decides the open
   * conversations it can take over (canTakeOver); a computer on an older Ambio
   * sends none and starts a new conversation for every team.
   */
  team?: { lead: string; roles: string[]; clients?: string[]; leadSeat?: ConversationSeat }
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown): value is string => typeof value === 'string' && value.length > 0

/**
 * The agents a computer offers, checked before a client uses them. A computer
 * on an older Ambio answers in another shape: that is undefined, so the client
 * can say the computer needs updating rather than fail. A model or level the
 * client cannot read is left out.
 */
export function parseAgentRoutes(value: unknown): AgentRouteView[] | undefined {
  if (!Array.isArray(value)) return undefined
  const views: AgentRouteView[] = []
  for (const item of value) {
    if (!record(item) || !words(item.client) || !words(item.label) || !Array.isArray(item.access) || !Array.isArray(item.models)) return undefined
    const access = item.access.filter((level): level is AgentRouteView['access'][number] =>
      record(level) && AGENT_ACCESS.some(known => known.id === level.id) && words(level.label) && CAPABILITY_ORDER.includes(level.effective as EffectiveCapability))
    const models = item.models.filter(record).filter(model => words(model.id) && words(model.label)).map(model => {
      const thinkingLevels = Array.isArray(model.thinkingLevels) ? model.thinkingLevels.filter((level): level is { id: string; label: string } => record(level) && words(level.id) && words(level.label)) : []
      return {
        id: model.id as string, label: model.label as string,
        ...(thinkingLevels.length ? { thinkingLevels } : {}),
        ...(words(model.defaultThinking) && thinkingLevels.some(level => level.id === model.defaultThinking) ? { defaultThinking: model.defaultThinking } : {}),
      }
    })
    const unset = CAPABILITY_ORDER.includes(item.unset as EffectiveCapability) ? item.unset as EffectiveCapability : undefined
    const team = record(item.team) && words(item.team.lead) && Array.isArray(item.team.roles)
      ? {
          lead: item.team.lead, roles: item.team.roles.filter(words),
          // Older computers sent only the lead's display name and the roles.
          ...(Array.isArray(item.team.clients) ? { clients: [...new Set(item.team.clients.filter(words))] } : {}),
          ...(record(item.team.leadSeat) && words(item.team.leadSeat.client) ? { leadSeat: { client: item.team.leadSeat.client, ...(words(item.team.leadSeat.connection) ? { connection: item.team.leadSeat.connection } : {}) } } : {}),
        } : undefined
    views.push({ client: item.client, label: item.label, models, access, ...(unset ? { unset } : {}), canSteer: item.canSteer === true, ...(team ? { team } : {}) })
  }
  // An agent with no level this device may choose is usable only when it says what it does without one.
  return views.filter(view => view.access.length > 0 || view.unset)
}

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
