/** What this phone tells its owner while Ambio is closed: their choices, kept on this phone. */
import { useSyncExternalStore } from 'react'
import * as SecureStore from 'expo-secure-store'
import { ALERT_CHOICES, readAlertChoices, type AlertChoices } from '@shared/remote/alerts.ts'

export interface AlertSettings {
  /** Unset until the person has answered the offer. */
  on?: boolean
  choices: AlertChoices
  /** Start a Live Activity for work begun or opened here. */
  follow: boolean
  /** Show titles and short questions in it, on the Lock Screen too. */
  previews: boolean
}

const ITEM = 'ambio.alert-settings'
let settings: AlertSettings = { choices: ALERT_CHOICES, follow: true, previews: false }
let loaded = false
const listeners = new Set<() => void>()
const changed = () => { for (const listener of listeners) listener() }

export async function loadAlertSettings() {
  try {
    const kept = JSON.parse(await SecureStore.getItemAsync(ITEM) ?? '{}') as Partial<AlertSettings>
    settings = {
      ...(typeof kept.on === 'boolean' ? { on: kept.on } : {}),
      choices: readAlertChoices(kept.choices), follow: kept.follow !== false, previews: kept.previews === true,
    }
  } catch { /* the standard choices */ }
  loaded = true
  changed()
}

export function changeAlertSettings(patch: Partial<AlertSettings>) {
  settings = { ...settings, ...patch }
  changed()
  void SecureStore.setItemAsync(ITEM, JSON.stringify(settings)).catch(() => {})
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }

/** The choices; undefined until they are read, so nothing starts on a guess. */
export function useAlertSettings(): AlertSettings | undefined {
  return useSyncExternalStore(subscribe, () => (loaded ? settings : undefined))
}
