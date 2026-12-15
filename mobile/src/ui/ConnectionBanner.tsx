import { StyleSheet, Text, View } from 'react-native'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'
import { usePalette } from './theme'

const ACCOUNT_PROBLEMS = new Set(['account-required', 'allowance-used', 'account-mismatch', 'relay-paused'])

/** Says when the phone is not connected, and so what it shows may be out of date. */
export function ConnectionBanner({ status, stale }: { status: ConnectionStatus; stale?: boolean }) {
  const palette = usePalette()
  if (status.kind === 'online' && !stale) return null
  // Account and relay problems are an alert to dismiss (relayNotice.ts), not a banner.
  if (status.kind === 'offline' && status.error && ACCOUNT_PROBLEMS.has(status.error.code)) return null
  const text = status.kind === 'connecting' ? (status.attempt > 1 ? 'Reconnecting to your computer.' : 'Connecting to your computer.')
    : status.kind === 'unpaired' ? status.message
    : status.kind === 'offline' ? `Can't reach your computer${status.error ? `: ${status.error.message}` : '.'} Check that Ambio is open on it.`
    : 'Catching up.'
  return (
    <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: palette.warningSurface }]}>
      <Text style={{ color: palette.warning }}>{text}{status.kind !== 'online' && stale ? ' Showing what was last received.' : ''}</Text>
    </View>
  )
}

const styles = StyleSheet.create({ banner: { borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, gap: 6 } })
