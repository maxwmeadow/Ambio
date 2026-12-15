import * as Clipboard from 'expo-clipboard'
import * as Haptics from 'expo-haptics'
import { Alert } from 'react-native'

export const tick = () => { void Haptics.selectionAsync().catch(() => {}) }
export const tap = () => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}) }

export async function copyText(value: string) {
  try {
    if (await Clipboard.setStringAsync(value)) { tick(); return true }
  } catch { /* show the same feedback when the clipboard is unavailable */ }
  Alert.alert('Couldn’t copy text')
  return false
}
