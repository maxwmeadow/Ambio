import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { Alert } from 'react-native'

// A light impact acknowledges the gesture itself, never a delayed network
// response. Selections use the quieter system tick. Leave native switches,
// scrolling and refresh controls to iOS.
let lastPulse = -Infinity
export function tick() {
  const now = performance.now()
  // Coalesce rapid slot changes during a drag. Never replay them after release.
  if (now - lastPulse < 80) return
  lastPulse = now
  void Haptics.selectionAsync().catch(() => {})
}

export function tap() {
  lastPulse = performance.now()
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
}

export async function copyText(value: string) {
  try {
    if (await Clipboard.setStringAsync(value)) { tick(); return true }
  } catch { /* show the same feedback when the clipboard is unavailable */ }
  Alert.alert('Couldn’t copy text')
  return false
}
