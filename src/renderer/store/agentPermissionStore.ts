import { create } from 'zustand'
import { archdApi } from '../archdEndpoint.ts'
import { raiseInvitation, resolveInterruption } from './interruptionStore.ts'

/**
 * Questions from agents Ambio started: "may I run this?", or something the
 * agent asks the user outright (questions, answered with a choice or in the
 * user's own words).
 *
 * Nobody is at a started agent's keyboard, so what its turn did not already
 * allow is asked here and answered in the conversation. The daemon holds the
 * agent's request open until the answer arrives; no answer is a refusal. This
 * store is only the renderer's list of what is waiting.
 */

export interface AgentPermissionRequest {
  id: string
  workspaceId: string
  /** The turn the agent is working on, when it said. */
  messageId?: string
  /** Set when it belongs to the conversation, by the host's id, and outlives the turn that asked. */
  conversationId?: string
  hostId: string
  title: string
  detail?: string
  kind?: string
  /** Present when the agent is asking rather than asking permission. */
  questions?: AgentQuestion[]
  /** The agent carries on without it: agentQuestionStore has it instead. */
  pinned?: object
  askedAt: number
  /** Only when the agent gave a bound; otherwise it waits until answered. */
  expiresAt?: number
}

/** One thing an agent asks, with the choices it offers; the user may write their own answer. */
export interface AgentQuestion {
  question: string
  header?: string
  options?: Array<{ label: string; description?: string }>
  multiSelect?: boolean
}

interface PermissionState {
  requests: AgentPermissionRequest[]
}

export const useAgentPermissionStore = create<PermissionState>(() => ({ requests: [] }))

const interruption = (id: string) => `agent-permission-${id}`

/**
 * Answer a request: allow or deny a permission, or answer (each question's
 * text to the user's answer) or decline a question. A request that is no
 * longer waiting is simply dropped.
 */
export async function decideAgentPermission(request: AgentPermissionRequest, decision: 'allow' | 'deny' | 'answer', answers?: Record<string, string>): Promise<void> {
  drop(request.id)
  try {
    await fetch(`${archdApi()}/api/agent/permission/decide`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspaceId: request.workspaceId, id: request.id, decision, ...(answers ? { answers } : {}) }),
    })
  } catch { /* the agent's wait ends by itself, as a refusal */ }
}

function drop(id: string): void {
  resolveInterruption(interruption(id))
  useAgentPermissionStore.setState(state => ({ requests: state.requests.filter(request => request.id !== id) }))
}

function add(request: AgentPermissionRequest): void {
  if (request.pinned || (request.expiresAt && request.expiresAt <= Date.now())) return
  useAgentPermissionStore.setState(state => state.requests.some(item => item.id === request.id)
    ? state
    : { requests: [...state.requests, request].sort((a, b) => a.askedAt - b.askedAt) })
  // The agent is stopped until this is answered, so it is worth interrupting for.
  const [only] = request.questions ?? []
  if (only) {
    // One plain choice can be made from here; anything more is answered in the conversation.
    const quick = request.questions!.length === 1 && !only.multiSelect && (only.options?.length ?? 0) > 0 && only.options!.length <= 3
    raiseInvitation(
      interruption(request.id),
      `An agent is asking: ${only.question}`,
      quick ? undefined : 'Answer it in the conversation.',
      [
        ...(quick ? only.options!.map((option, index) => ({ label: option.label, primary: index === 0, run: () => { void decideAgentPermission(request, 'answer', { [only.question]: option.label }) } })) : []),
        { label: 'Don’t answer', run: () => { void decideAgentPermission(request, 'deny') } },
      ],
    )
  } else raiseInvitation(
    interruption(request.id),
    `An agent is asking: ${request.title}`,
    request.detail,
    [
      { label: 'Allow', primary: true, run: () => { void decideAgentPermission(request, 'allow') } },
      { label: 'Don’t allow', run: () => { void decideAgentPermission(request, 'deny') } },
    ],
  )
  // A question with a deadline nobody met stops being one.
  if (request.expiresAt) setTimeout(() => {
    if (useAgentPermissionStore.getState().requests.some(item => item.id === request.id)) drop(request.id)
  }, Math.max(0, request.expiresAt - Date.now()) + 500)
}

/** What is waiting in a project right now; called when a project opens. */
export async function refreshAgentPermissions(workspaceId: string): Promise<void> {
  if (!workspaceId) return
  try {
    const response = await fetch(`${archdApi()}/api/agent/permission?workspace=${encodeURIComponent(workspaceId)}`)
    if (!response.ok) return
    const { requests } = await response.json() as { requests: AgentPermissionRequest[] }
    for (const stale of useAgentPermissionStore.getState().requests) {
      if (stale.workspaceId !== workspaceId || !requests.some(item => item.id === stale.id)) drop(stale.id)
    }
    requests.forEach(add)
  } catch { /* the live events still arrive */ }
}

/** Live updates from the daemon, routed here by the sheet patch pipeline. */
export function handlePermissionPatch(patch: { type: string; payload: unknown }, workspaceId: string | null): boolean {
  if (patch.type === 'agent:permission') {
    const request = patch.payload as AgentPermissionRequest
    if (request.workspaceId === workspaceId) add(request)
    return true
  }
  if (patch.type === 'agent:permission-resolved') {
    drop((patch.payload as { id: string }).id)
    return true
  }
  return false
}
