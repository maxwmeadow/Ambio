/**
 * The person's agent choices, kept in the host so the desktop and every paired
 * device start from the same ones (src/shared/remote/preferences.ts). Stored
 * as one host-wide meta value; listeners hear every change, whoever made it.
 */
import { applyPreferences, readPreferences, type AgentPreferences, type PreferencesPatch } from '../../src/shared/remote/preferences.ts'
import type { HostStore } from '../store/hostStore.ts'

const KEY = 'agent-preferences'

export class AgentPreferenceStore {
  private readonly store: HostStore
  private current: AgentPreferences
  private readonly listeners = new Set<(preferences: AgentPreferences) => void>()

  constructor(store: HostStore) {
    this.store = store
    let stored: unknown
    try { stored = JSON.parse(store.meta(KEY) ?? 'null') } catch { stored = undefined }
    this.current = readPreferences(stored)
  }

  get(): AgentPreferences {
    return this.current
  }

  /** Whether nothing has been chosen yet: the desktop's first run imports what it remembered. */
  get empty() {
    const { access, models, thinking, lastClient } = this.current
    return !Object.keys(access).length && !Object.keys(models).length && !Object.keys(thinking).length && !lastClient
  }

  /** Applies a checked patch; listeners hear it only when something changed. */
  set(patch: PreferencesPatch): AgentPreferences {
    const next = applyPreferences(this.current, patch)
    if (next === this.current) return next
    this.store.transaction(() => this.store.setMeta(KEY, JSON.stringify(next)))
    this.current = next
    for (const listener of this.listeners) {
      try { listener(next) } catch (error) { console.error('[host] preferences listener failed', error) }
    }
    return next
  }

  subscribe(listener: (preferences: AgentPreferences) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}
