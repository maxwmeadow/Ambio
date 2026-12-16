import { useEffect, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'
import { type, usePalette } from './theme'

const ACCOUNT_PROBLEMS = new Set(['account-required', 'allowance-used', 'account-mismatch', 'relay-paused'])
/** A computer that answers within this is never said to be unreachable. */
const SETTLE_MS = 2500

/**
 * The connection as it has stood for a moment: retries flip between
 * connecting and offline, and what the screen says should not flip with them.
 * Once settled, it stays until the computer is back.
 */
export function useSettledStatus(status: ConnectionStatus): ConnectionStatus | undefined {
  const [shown, setShown] = useState<ConnectionStatus>()
  useEffect(() => {
    if (status.kind === 'online') { setShown(undefined); return }
    if (status.kind === 'connecting') return
    const timer = setTimeout(() => setShown(status), shown || status.kind === 'unpaired' ? 0 : SETTLE_MS)
    return () => clearTimeout(timer)
  }, [status])
  return shown
}

/** A quiet line when the computer cannot be reached, and so what is shown is what this phone kept. */
export function ConnectionBanner({ status, stale }: { status: ConnectionStatus; stale?: boolean }) {
  const palette = usePalette()
  const settled = useSettledStatus(status)
  if (!settled) return null
  // Account and relay problems are told once (relayNotice.ts), not repeated here.
  if (settled.kind === 'offline' && settled.error && ACCOUNT_PROBLEMS.has(settled.error.code)) return null
  const text = settled.kind === 'unpaired' ? settled.message
    : stale ? 'Offline. Showing what this phone saved.'
    : 'Can’t reach your computer. Check that Ambio is open on it.'
  return (
    <View accessibilityRole="text" accessibilityLiveRegion="polite" style={styles.line}>
      <View style={[styles.dot, { backgroundColor: settled.kind === 'unpaired' ? palette.danger : palette.faint }]} />
      <Text style={[type.small, styles.text, { color: palette.muted }]}>{text}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, paddingVertical: 4 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  text: { flex: 1 },
})
