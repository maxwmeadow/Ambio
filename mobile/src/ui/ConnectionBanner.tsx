import { Pressable, StyleSheet, Text, View } from 'react-native'
import { router } from 'expo-router'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'
import { usePalette } from './theme'

/** Says when the phone is not connected, and so what it shows may be out of date. */
export function ConnectionBanner({ status, stale }: { status: ConnectionStatus; stale?: boolean }) {
  const palette = usePalette()
  if (status.kind === 'online' && !stale) return null
  // The hosted relay needs the Ambio account: say so where it can be fixed.
  const account = status.kind === 'offline' && (status.error?.code === 'account-required' || status.error?.code === 'allowance-used' || status.error?.code === 'account-mismatch')
  const text = status.kind === 'connecting' ? (status.attempt > 1 ? 'Reconnecting to your computer.' : 'Connecting to your computer.')
    : status.kind === 'unpaired' ? status.message
    // An account problem is the whole story: the computer is fine.
    : status.kind === 'offline' && account && status.error ? status.error.message
    : status.kind === 'offline' ? `Can't reach your computer${status.error ? `: ${status.error.message}` : '.'} Check that Ambio is open on it.`
    : 'Catching up.'
  return (
    <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: palette.warningSurface }]}>
      <Text style={{ color: palette.warning }}>{text}{status.kind !== 'online' && stale ? ' Showing what was last received.' : ''}</Text>
      {account && (
        <Pressable accessibilityRole="button" onPress={() => router.push('/account')} style={styles.action}>
          <Text style={{ color: palette.warning, fontWeight: '600' }}>{status.error?.code === 'account-required' ? 'Sign in' : status.error?.code === 'allowance-used' ? 'Ambio Pro' : 'Ambio account'}</Text>
        </Pressable>
      )}
    </View>
  )
}

const styles = StyleSheet.create({ banner: { borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, gap: 6 }, action: { alignSelf: 'flex-start', paddingVertical: 4 } })
