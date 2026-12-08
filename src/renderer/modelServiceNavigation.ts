import type { ChatProviderKind } from '../shared/agentChat'

export const OPEN_MODEL_SERVICES = 'ambio:open-model-services'
export type ModelServiceDestination = ChatProviderKind | 'chatgpt'
export interface ModelServiceSetupRequest { provider?: ModelServiceDestination }

export const OPEN_TEAM_SETTINGS = 'ambio:open-team-settings'
export const OPEN_AGENT_SETTINGS = 'ambio:open-agent-settings'

/** Open Settings → Agents on the selected CLI. */
export function openAgentSettings(clientId: string): void {
  window.dispatchEvent(new CustomEvent<{ clientId: string }>(OPEN_AGENT_SETTINGS, { detail: { clientId } }))
}

/** Open Settings → Teams on one team's page. */
export function openTeamSettings(teamId: string): void {
  window.dispatchEvent(new CustomEvent<{ teamId: string }>(OPEN_TEAM_SETTINGS, { detail: { teamId } }))
}

/** Open the relevant connection form without starting sign-in or changing saved services. */
export function openModelServices(provider?: ModelServiceDestination): void {
  window.dispatchEvent(new CustomEvent<ModelServiceSetupRequest>(OPEN_MODEL_SERVICES, { detail: { provider } }))
}
