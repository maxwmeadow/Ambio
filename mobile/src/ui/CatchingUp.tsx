import { useEffect, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text } from 'react-native'
import Motion, { FadeIn, FadeOut } from 'react-native-reanimated'
import type { Reach } from '@shared/remote/client/reach.ts'
import { type, usePalette } from './theme'

/** Most conversations are up to date sooner than this, and need no word about it. */
const SETTLE_MS = 400

/** True once `on` has lasted a moment, and false as soon as it ends. */
export function useLasting(on: boolean, ms = SETTLE_MS): boolean {
  const [lasting, setLasting] = useState(false)
  useEffect(() => {
    if (!on) { setLasting(false); return }
    const timer = setTimeout(() => setLasting(true), ms)
    return () => clearTimeout(timer)
  }, [on, ms])
  return on && lasting
}

/**
 * Over the top of a conversation while what it shows is what this phone kept:
 * the messages stay readable, and nobody takes them for the latest.
 */
export function CatchingUp({ reach }: { reach: Reach }) {
  const palette = usePalette()
  const text = reach.state === 'connected' ? 'Updating' : reach.state === 'trying' ? 'Connecting' : 'Offline, saved copy'
  return <Motion.View pointerEvents="none" entering={FadeIn.duration(160)} exiting={FadeOut.duration(160)}
    accessibilityRole="text" accessibilityLiveRegion="polite" accessible accessibilityLabel={text}
    style={[styles.pill, { borderColor: palette.line, backgroundColor: palette.raised }]}>
    {reach.state !== 'unreachable' && <ActivityIndicator size="small" color={palette.muted} />}
    <Text style={[type.small, { color: palette.muted }]}>{text}</Text>
  </Motion.View>
}

const styles = StyleSheet.create({
  pill: {
    position: 'absolute', top: 10, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 7,
    minHeight: 32, paddingHorizontal: 13, borderRadius: 16, borderWidth: 1, boxShadow: '0 3px 10px #0002',
  },
})
