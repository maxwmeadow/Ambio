import { useEffect } from 'react'
import { create } from 'zustand'
import type { AgentVersion } from '../../shared/agentVersions'

/** The installed and newest version of each CLI, kept current by main while it checks and updates them. */
const useVersions = create<{ versions: Record<string, AgentVersion>; loaded: boolean }>(() => ({ versions: {}, loaded: false }))
let listening = false

const receive = (versions: AgentVersion[]) => useVersions.setState({ versions: Object.fromEntries(versions.map(version => [version.hostId, version])), loaded: true })

/** `check` reads every version again now, past what main remembers. */
export async function refreshAgentVersions(check = false): Promise<void> {
  if (!window.ambio?.agentVersions) return
  if (!listening) { listening = true; window.ambio.onAgentVersionsChanged(receive) }
  try { receive(await window.ambio.agentVersions(check)) } catch { /* what was last known stands */ }
}

export function useAgentVersions(active = true): Record<string, AgentVersion> {
  useEffect(() => { if (active) void refreshAgentVersions() }, [active])
  return useVersions(state => state.versions)
}

/** Main announces the progress and the outcome, a failure included. */
export async function updateAgent(hostId: string): Promise<void> {
  const version = await window.ambio.updateAgent(hostId)
  useVersions.setState(state => ({ versions: { ...state.versions, [hostId]: version } }))
}
