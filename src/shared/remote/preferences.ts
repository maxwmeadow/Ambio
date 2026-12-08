/**
 * The person's agent choices, kept by the host so every client starts from
 * the same ones (docs/REMOTE_AND_MOBILE_PLAN.md, `agent-preferences-in-host`):
 * how much each agent may do without asking (DECISIONS 2026-11-05: chosen by
 * the person, never preselected), the model and effort each runs with, and
 * the agent last started. The desktop and the phone both read and change it.
 */
import { isAgentAccess, type AgentAccess } from '../agentDelivery.ts'

export interface AgentPreferences {
  /** The level each agent may work at, by client id. */
  access: Record<string, AgentAccess>
  /** The model each agent runs with, by client id (or `chat:<provider>`); absent: the agent's own default. */
  models: Record<string, string>
  /** The effort for an agent and model, by `thinkingKey(agent, model)`. */
  thinking: Record<string, string>
  /** The agent a conversation was last started with. */
  lastClient?: string
}

/** A change: a value sets, null forgets. */
export interface PreferencesPatch {
  access?: Record<string, AgentAccess | null>
  models?: Record<string, string | null>
  thinking?: Record<string, string | null>
  lastClient?: string
}

export const EMPTY_PREFERENCES: AgentPreferences = { access: {}, models: {}, thinking: {} }

/** Agents may have colons in their names (`chat:openai`), so a separator they never use. */
export const thinkingKey = (agent: string, model: string) => `${agent}#${model}`
export const splitThinkingKey = (key: string): [agent: string, model: string] | undefined => {
  const at = key.indexOf('#')
  return at > 0 && at < key.length - 1 ? [key.slice(0, at), key.slice(at + 1)] : undefined
}

const KEY = /^[\w:.@/#-]{1,200}$/
const VALUE = /^[\w:.@/\[\]-]{1,120}$/

function entries<T>(value: unknown, valid: (item: unknown) => item is T): Record<string, T | null> | undefined {
  if (value === undefined) return undefined
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('A preference must map names to values')
  const result: Record<string, T | null> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (!KEY.test(key)) throw new Error(`${key} is not a preference name`)
    if (item !== null && !valid(item)) throw new Error(`${String(item)} is not a value for ${key}`)
    result[key] = item as T | null
  }
  return result
}

const text = (item: unknown): item is string => typeof item === 'string' && VALUE.test(item)

/** A patch from outside, checked: names and values Ambio can use, nothing else. Throws on anything it cannot read. */
export function parsePreferencesPatch(value: unknown): PreferencesPatch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Preferences must be an object')
  const input = value as Record<string, unknown>
  const patch: PreferencesPatch = {}
  const access = entries(input.access, isAgentAccess)
  const models = entries(input.models, text)
  const thinking = entries(input.thinking, text)
  if (access) patch.access = access
  if (models) patch.models = models
  if (thinking) patch.thinking = thinking
  if (input.lastClient !== undefined) {
    if (typeof input.lastClient !== 'string' || !KEY.test(input.lastClient)) throw new Error('lastClient must be a client id')
    patch.lastClient = input.lastClient
  }
  return patch
}

/** The preferences after a patch; a patch that changes nothing gives back the same object. */
export function applyPreferences(current: AgentPreferences, patch: PreferencesPatch): AgentPreferences {
  let changed = false
  const merge = <T extends string>(base: Record<string, T>, update?: Record<string, T | null>) => {
    if (!update) return base
    const next = { ...base }
    for (const [key, value] of Object.entries(update)) {
      if (value === null) { if (key in next) { delete next[key]; changed = true } }
      else if (next[key] !== value) { next[key] = value; changed = true }
    }
    return next
  }
  const next: AgentPreferences = {
    access: merge(current.access, patch.access),
    models: merge(current.models, patch.models),
    thinking: merge(current.thinking, patch.thinking),
    ...(patch.lastClient ?? current.lastClient ? { lastClient: patch.lastClient ?? current.lastClient } : {}),
  }
  if (patch.lastClient !== undefined && patch.lastClient !== current.lastClient) changed = true
  return changed ? next : current
}

/** Stored preferences, read leniently: what cannot be read is dropped, never fatal. */
export function readPreferences(value: unknown): AgentPreferences {
  if (!value || typeof value !== 'object') return EMPTY_PREFERENCES
  const input = value as Record<string, unknown>
  const pick = <T extends string>(source: unknown, valid: (item: unknown) => item is T) => Object.fromEntries(
    Object.entries(source && typeof source === 'object' && !Array.isArray(source) ? source as Record<string, unknown> : {})
      .filter((entry): entry is [string, T] => KEY.test(entry[0]) && valid(entry[1])),
  ) as Record<string, T>
  return {
    access: pick(input.access, isAgentAccess),
    models: pick(input.models, text),
    thinking: pick(input.thinking, text),
    ...(typeof input.lastClient === 'string' && KEY.test(input.lastClient) ? { lastClient: input.lastClient } : {}),
  }
}
