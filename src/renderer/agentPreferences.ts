/**
 * The person's agent choices live in the host (src/shared/remote/preferences.ts)
 * so the phone sees what the desktop chose and the other way round. Each
 * window keeps a copy in localStorage, which the composer, the guide and
 * Settings read without waiting; this module keeps that copy in step with the
 * host and sends every change the person makes here to it. The first time the
 * host has nothing, it takes what this desktop already remembered.
 */
import { splitThinkingKey, thinkingKey, type AgentPreferences, type PreferencesPatch } from '../shared/remote/preferences.ts'
import { isAgentAccess } from '../shared/agentDelivery.ts'

const ACCESS = 'ambio:access:'
const MODEL = 'ambio:model:'
const THINKING = ':thinking:'
/** Heard by the access and model hooks when the host changed a choice. */
export const PREFERENCES_CHANGED = 'ambio:preferences-changed'
export const ACCESS_CHANGED = 'ambio:access-changed'

/** Sends a change the person made here; the host answers every window. */
export function savePreferences(patch: PreferencesPatch) {
  void window.ambio?.agentPreferences?.set(patch).catch(error => console.warn('[preferences] not saved', error))
}

/** The model key `ambio:model:<agent>` and the effort key `ambio:model:<agent>:thinking:<model>`. */
export const modelStorageKey = (agent: string) => `${MODEL}${agent}`
export const thinkingStorageKey = (agent: string, model: string) => `${MODEL}${agent}${THINKING}${model}`

function storedKeys(): string[] {
  try { return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index) ?? '').filter(Boolean) } catch { return [] }
}

/** What this window remembered before the host kept choices. */
function remembered(): PreferencesPatch {
  const access: Record<string, string> = {}
  const models: Record<string, string> = {}
  const thinking: Record<string, string> = {}
  for (const key of storedKeys()) {
    const value = localStorage.getItem(key) ?? ''
    if (!value) continue
    if (key.startsWith(ACCESS)) { if (isAgentAccess(value)) access[key.slice(ACCESS.length)] = value }
    else if (key.startsWith(MODEL)) {
      const rest = key.slice(MODEL.length)
      const at = rest.indexOf(THINKING)
      if (at > 0) thinking[thinkingKey(rest.slice(0, at), rest.slice(at + THINKING.length))] = value
      else models[rest] = value
    }
  }
  return { access, models, thinking } as PreferencesPatch
}

const isEmpty = (preferences: AgentPreferences) =>
  !Object.keys(preferences.access).length && !Object.keys(preferences.models).length && !Object.keys(preferences.thinking).length

/** Makes this window's copy match the host's: what the host forgot is forgotten here too. */
function mirror(preferences: AgentPreferences) {
  const wanted = new Map<string, string>()
  for (const [agent, level] of Object.entries(preferences.access)) wanted.set(`${ACCESS}${agent}`, level)
  for (const [agent, model] of Object.entries(preferences.models)) wanted.set(modelStorageKey(agent), model)
  for (const [key, level] of Object.entries(preferences.thinking)) {
    const split = splitThinkingKey(key)
    if (split) wanted.set(thinkingStorageKey(...split), level)
  }
  let changed = false
  try {
    for (const key of storedKeys()) {
      // An empty model is the agent's own default, which the host keeps as no entry.
      if ((key.startsWith(ACCESS) || key.startsWith(MODEL)) && !wanted.has(key) && localStorage.getItem(key)) { localStorage.removeItem(key); changed = true }
    }
    for (const [key, value] of wanted) if (localStorage.getItem(key) !== value) { localStorage.setItem(key, value); changed = true }
  } catch { return }
  if (changed) { window.dispatchEvent(new Event(ACCESS_CHANGED)); window.dispatchEvent(new Event(PREFERENCES_CHANGED)) }
}

function receive(preferences: AgentPreferences | null) {
  if (!preferences) return
  const local = remembered()
  if (isEmpty(preferences) && Object.values(local).some(entries => entries && Object.keys(entries).length)) savePreferences(local)
  else mirror(preferences)
}

let started = false

/** Called once per window: reads the host's choices and follows them. */
export function startAgentPreferences() {
  const api = window.ambio?.agentPreferences
  if (started || !api) return
  started = true
  api.onChanged(receive)
  void api.get().then(receive, () => {})
}
