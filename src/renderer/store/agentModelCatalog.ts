import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { ModelOption } from '../../shared/agentDelivery'

interface AgentModelCatalog {
  options: ModelOption[]
  loading?: boolean
  refreshing?: boolean
  error?: string
  refreshed?: boolean
}

const empty: AgentModelCatalog = { options: [] }
const useCatalogs = create<Partial<Record<string, AgentModelCatalog>>>(() => ({}))
const reads = new Map<string, Promise<ModelOption[]>>()
let listening = false

function update(hostId: string, patch: Partial<AgentModelCatalog>) {
  useCatalogs.setState(state => ({ [hostId]: { ...(state[hostId] ?? empty), ...patch } }))
}

function catalogError(error: unknown): string {
  const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : ''
  return message || 'Could not load this agent’s models.'
}

/** Main owns discovery and expiry. Renderers keep the last list visible while rereading it. */
function load(hostId: string, changed = false) {
  if (!window.ambio?.agentModels || useCatalogs.getState()[hostId]?.refreshing || (!changed && reads.has(hostId))) return
  if (!useCatalogs.getState()[hostId]) update(hostId, { loading: true })
  const request = window.ambio.agentModels(hostId)
  reads.set(hostId, request)
  const finish = (patch: Partial<AgentModelCatalog>) => {
    // A catalog notification or explicit refresh can supersede this read.
    if (reads.get(hostId) !== request) return
    reads.delete(hostId)
    update(hostId, { ...patch, loading: false })
  }
  void request.then(options => finish({ options, error: undefined }), error => finish({ error: catalogError(error) }))
}

export function useAgentModelCatalogs(hostIds: readonly string[], active = true) {
  const key = [...new Set(hostIds)].sort().join('\n')
  const ids = useMemo(() => key ? key.split('\n') : [], [key])
  const catalogs = useCatalogs(useShallow(state => Object.fromEntries(ids.map(id => [id, state[id]]))))
  useEffect(() => {
    if (!active || !ids.length) return
    if (!listening && window.ambio?.onAgentModelsChanged) {
      window.ambio.onAgentModelsChanged(hostId => {
        if (useCatalogs.getState()[hostId]) load(hostId, true)
      })
      listening = true
    }
    for (const id of ids) load(id)
  }, [active, ids])
  return catalogs
}

export async function refreshAgentModelCatalog(hostId: string) {
  if (!window.ambio?.refreshAgentModels || useCatalogs.getState()[hostId]?.refreshing) return
  reads.delete(hostId)
  update(hostId, { loading: false, refreshing: true, error: undefined, refreshed: false })
  try {
    const options = await window.ambio.refreshAgentModels(hostId)
    update(hostId, { options, refreshing: false, refreshed: true })
  } catch (error) {
    update(hostId, { error: catalogError(error), refreshing: false })
  }
}
