import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { AgentSignInHost, AgentSignInState } from '../../shared/agentSignIn'

/**
 * Who is signed in to each CLI, once for every place that shows it. Main owns
 * the status; it is read when a place starts showing an agent and again when
 * the window regains focus, and main announces each step of a sign-in.
 */
const useStates = create<Partial<Record<AgentSignInHost, AgentSignInState>>>(() => ({}))
const generations = new Map<AgentSignInHost, number>()
const shown = new Map<AgentSignInHost, number>()
let listening = false

function receive(state: AgentSignInState) {
  generations.set(state.hostId, (generations.get(state.hostId) ?? 0) + 1)
  useStates.setState({ [state.hostId]: state })
}

/** Ask again. An answer that a newer event or read overtook is dropped. */
export function refreshAgentSignIn(hostId: AgentSignInHost): Promise<void> {
  const api = window.ambio?.agentSignIn
  if (!api) return Promise.resolve()
  const request = (generations.get(hostId) ?? 0) + 1
  generations.set(hostId, request)
  const settle = (state: AgentSignInState) => { if (generations.get(hostId) === request) receive(state) }
  return Promise.resolve().then(() => api.status(hostId)).then(settle, () => settle({ hostId, phase: 'failed', message: 'Could not check sign-in status.' }))
}

function listen() {
  if (listening || !window.ambio?.agentSignIn) return
  listening = true
  window.ambio.agentSignIn.onChanged(receive)
  window.addEventListener('focus', () => { for (const hostId of shown.keys()) void refreshAgentSignIn(hostId) })
}

export function useAgentSignIns(hostIds: readonly AgentSignInHost[]): Partial<Record<AgentSignInHost, AgentSignInState>> {
  const key = [...new Set(hostIds)].sort().join('\n')
  const ids = useMemo(() => key ? key.split('\n') as AgentSignInHost[] : [], [key])
  useEffect(() => {
    listen()
    for (const id of ids) {
      shown.set(id, (shown.get(id) ?? 0) + 1)
      void refreshAgentSignIn(id)
    }
    return () => { for (const id of ids) { const left = shown.get(id)! - 1; if (left) shown.set(id, left); else shown.delete(id) } }
  }, [ids])
  return useStates(useShallow(states => Object.fromEntries(ids.map(id => [id, states[id]]))))
}
