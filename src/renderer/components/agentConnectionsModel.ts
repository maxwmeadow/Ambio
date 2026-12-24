import { RUN_NEEDS_INSTALL } from '../../shared/agentDelivery.ts'
import type { AgentTone } from '../../shared/agentReadiness.ts'

export type AgentConnectionState = 'live' | 'installed' | 'repair' | 'available' | 'missing'

export interface AgentPresenceEntry {
  hostId: string
  lastToolAt?: number
}

interface HostFacts {
  id: string
  detected: boolean
  configured: boolean
  unreadablePaths: string[]
  workflowInstalled: boolean
  /** Entries that are there and will not start Ambio. */
  problems?: Array<{ detail: string }>
  /** Set for an app that shares a CLI's settings and identity. */
  connectionHostId?: string
  detectionError?: string
}

/**
 * One word for where an app stands. Live wins over everything: an app that is
 * talking to Ambio is connected whatever its files look like. An app that
 * shares a CLI's identity cannot be told apart from it, so it is never said
 * to be connected.
 */
export function agentConnectionState(host: HostFacts, presence: AgentPresenceEntry[]): AgentConnectionState {
  if (!host.connectionHostId && presence.some(item => item.hostId === host.id)) return 'live'
  if (host.unreadablePaths.length > 0 || host.problems?.length) return 'repair'
  if (host.configured) return host.workflowInstalled ? 'installed' : 'repair'
  return host.detected ? 'available' : 'missing'
}

/** What a repair would fix, in one line. */
export function repairReason(host: Pick<HostFacts, 'unreadablePaths' | 'problems'>): string {
  return host.unreadablePaths.length ? 'Ambio could not read its settings file' : host.problems?.[0]?.detail ?? 'Part of its Ambio setup is missing'
}

export interface AppPresentation { state: AgentConnectionState; tone: AgentTone; label: string; detail: string }

/** An agent in another app is as usable as its Ambio setup: green once Ambio is in it. */
export function appPresentation(host: HostFacts, presence: AgentPresenceEntry[]): AppPresentation {
  const state = agentConnectionState(host, presence)
  switch (state) {
    case 'live': return { state, tone: 'ready', label: 'Connected', detail: 'Connected to this project' }
    case 'installed': return host.detected || host.connectionHostId
      ? { state, tone: 'ready', label: 'Ambio added', detail: 'Ambio added. Restart it if it was open.' }
      : { state, tone: 'off', label: 'App not found', detail: 'Ambio is in its settings, but the app was not found on this computer' }
    case 'repair': return { state, tone: 'attention', label: 'Needs repair', detail: repairReason(host) }
    case 'available': return { state, tone: 'attention', label: 'Ambio not added', detail: 'Found, but it can’t see your map yet' }
    case 'missing': return host.detectionError
      ? { state, tone: 'attention', label: 'Could not check', detail: 'Ambio could not check whether it is installed' }
      : { state, tone: 'off', label: 'Not installed', detail: 'Not installed on this computer' }
  }
}

/**
 * Where Ambio installs itself for a CLI it runs: the app the CLI reads Ambio
 * from when it can only reach Ambio that way, else the CLI's own settings.
 * Undefined for a CLI with neither, which has nothing to install.
 */
export function runIntegrationHost<T extends { id: string; modality?: string }>(runHostId: string, hosts: readonly T[]): T | undefined {
  const needs = RUN_NEEDS_INSTALL[runHostId]
  return needs ? hosts.find(host => host.id === needs.installer) : hosts.find(host => host.id === runHostId && host.modality === 'cli')
}

/** A question that changes nothing and can only be answered through Ambio's tools. */
export function connectionCheckPrompt(project: { name: string; rootPath: string }): string {
  return `Check Ambio access for project "${project.name}" (${project.rootPath}). Call Ambio's get_architecture with scope "overview" and tell me whether it answers for this project. Do not change anything.`
}
