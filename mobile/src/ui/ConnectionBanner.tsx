import { StyleSheet, Text, View } from 'react-native'
import type { Reach } from '@shared/remote/client/reach.ts'
import { type, usePalette } from './theme'

const ACCOUNT_PROBLEMS = new Set(['account-required', 'allowance-used', 'account-mismatch', 'relay-paused'])

/** A quiet line when the computer cannot be reached, and so what is shown is what this phone kept. */
export function ConnectionBanner({ reach, stale }: { reach: Reach; stale?: boolean }) {
  const palette = usePalette()
  if (reach.state !== 'unreachable') return null
  const { problem } = reach
  // Account and relay problems are told once (relayNotice.ts), not repeated here.
  if (problem?.kind === 'offline' && problem.error && ACCOUNT_PROBLEMS.has(problem.error.code)) return null
  const text = problem?.kind === 'unpaired' ? problem.message
    : stale ? 'Offline. Showing what this phone saved.'
    : 'Can’t reach your computer. Check that Ambio is open on it.'
  return (
    <View accessibilityRole="text" accessibilityLiveRegion="polite" style={styles.line}>
      <View style={[styles.dot, { backgroundColor: problem?.kind === 'unpaired' ? palette.danger : palette.faint }]} />
      <Text style={[type.small, styles.text, { color: palette.muted }]}>{text}</Text>
    </View>
  )
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, paddingVertical: 4 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  text: { flex: 1 },
})
