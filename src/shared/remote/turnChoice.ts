/**
 * What a remote client sends a turn with, chosen as the desktop's composer
 * chooses it: the agent, its model and effort, and how much it may do without
 * asking, each starting from what the person last chose on any device
 * (preferences.ts). No access level is ever preselected (DECISIONS
 * 2026-11-05): with none remembered, the client asks before sending.
 */
import { AGENT_ACCESS, recommendedAgentAccess, type AgentAccess } from '../agentDelivery.ts'
import { thinkingKey, type AgentPreferences, type PreferencesPatch } from './preferences.ts'
import type { AgentRouteView } from './routes.ts'

export interface TurnChoice {
  client: string
  model?: string
  thinking?: string
  /** Absent: the person has not chosen one for this agent yet. */
  access?: AgentAccess
  plan: boolean
  /** A new conversation only: in the project's folder or its own worktree. */
  where?: 'here' | 'worktree'
}

/** The agent to start with: the one asked for, else the last one started, else the first. */
export function startingAgent(agents: AgentRouteView[], preferences: AgentPreferences, wanted?: string): AgentRouteView | undefined {
  return agents.find(agent => agent.client === wanted) ?? agents.find(agent => agent.client === preferences.lastClient) ?? agents[0]
}

/** An agent's choice: what this conversation last used, else what the person last chose for the agent. */
export function choiceFor(agent: AgentRouteView, preferences: AgentPreferences, previous?: Partial<TurnChoice>): TurnChoice {
  const offered = (id: string | undefined) => agent.models.find(model => model.id === id)
  const model = offered(previous?.model) ?? offered(preferences.models[agent.client])
  const levels = model?.thinkingLevels ?? []
  const level = (id: string | undefined) => levels.some(item => item.id === id) ? id : undefined
  const thinking = level(previous?.thinking) ?? (model ? level(preferences.thinking[thinkingKey(agent.client, model.id)]) : undefined) ?? model?.defaultThinking
  const allowed = (id: string | undefined) => agent.access.some(item => item.id === id) ? id as AgentAccess : undefined
  const access = allowed(previous?.access) ?? allowed(preferences.access[agent.client])
  return {
    client: agent.client, plan: previous?.plan ?? false,
    ...(model ? { model: model.id } : {}), ...(thinking ? { thinking } : {}), ...(access ? { access } : {}),
    ...(previous?.where ? { where: previous.where } : {}),
  }
}

/** The level the guide marks as recommended among those this device may choose. */
export const recommendedAccess = (agent: AgentRouteView) => recommendedAgentAccess(agent.access.map(level => level.id))

/** Why the level chosen on the computer is not offered here, when it is not. */
export function accessNote(agent: AgentRouteView, preferences: AgentPreferences): string | undefined {
  const saved = preferences.access[agent.client]
  if (!saved || agent.access.some(level => level.id === saved)) return undefined
  const label = AGENT_ACCESS.find(level => level.id === saved)?.label ?? saved
  return `Your computer runs ${agent.label} at ${label}, which is more than this phone may allow. Choose a level for this phone, or raise its limit on the computer.`
}

/** What to remember after the person changed a choice, so the desktop starts from it too. */
/**
 * What an agent that offers no access levels always does when Ambio starts it
 * (`AgentRouteView.unset`): Copilot, Cursor, Grok, Devin and Muse run with full
 * access. Undefined for agents whose level the person chooses.
 */
export function fixedAccess(agent: AgentRouteView): { label: string; detail: string; warn: boolean } | undefined {
  if (agent.access.length || !agent.unset) return undefined
  switch (agent.unset) {
    case 'full': return { label: 'Full access', warn: true, detail: `${agent.label} always runs with full access when Ambio starts it: it may change files and run commands without asking. Ambio cannot limit it.` }
    case 'commands': return { label: 'Runs commands', warn: true, detail: `${agent.label} always edits files and runs commands without asking when Ambio starts it.` }
    case 'edits': return { label: 'Edits files', warn: false, detail: `${agent.label} always edits files without asking when Ambio starts it, and asks before running commands.` }
    case 'read-only': return { label: 'Read only', warn: false, detail: `${agent.label} only reads and answers when Ambio starts it; it changes nothing.` }
  }
}

export function rememberedPatch(choice: TurnChoice, change: Partial<TurnChoice>): PreferencesPatch {
  const patch: PreferencesPatch = {}
  if (change.access) patch.access = { [choice.client]: change.access }
  if ('model' in change) patch.models = { [choice.client]: change.model ?? null }
  if (change.thinking && choice.model) patch.thinking = { [thinkingKey(choice.client, choice.model)]: change.thinking }
  return patch
}
