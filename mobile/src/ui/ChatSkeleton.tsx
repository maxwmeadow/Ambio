import { useEffect, useRef } from 'react'
import { Animated, StyleSheet, View } from 'react-native'
import { usePalette } from './theme'

/** Reserve the final layout immediately. A quick local reply skips the fade. */
export function ChatSkeleton({ composer = false }: { composer?: boolean }) {
  const palette = usePalette()
  const opacity = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const fade = Animated.timing(opacity, { toValue: 1, delay: 100, duration: 150, useNativeDriver: true })
    fade.start()
    return () => fade.stop()
  }, [opacity])
  const fill = { backgroundColor: palette.line }
  return (
    <Animated.View accessible accessibilityLabel={composer ? 'Loading agent and model' : 'Loading messages'}
      accessibilityState={{ busy: true }} style={[{ opacity }, composer ? [styles.composer, { backgroundColor: palette.raised }] : styles.turn]}>
      {composer ? <>
        <View style={[fill, styles.line, { width: '46%' }]} />
        <View style={styles.row}>
          <View style={[fill, styles.circle]} />
          <View style={[fill, styles.model]} />
          <View style={{ flex: 1 }} />
          <View style={[fill, styles.circle]} />
        </View>
      </> : <>
        <View style={[styles.request, { backgroundColor: palette.accentSoft }]} />
        <View style={styles.row}>
          <View style={[fill, styles.circle, { width: 22, height: 22 }]} />
          <View style={[fill, styles.line, { width: '30%' }]} />
        </View>
        <View style={[fill, styles.line, { width: '94%' }]} />
        <View style={[fill, styles.line, { width: '86%' }]} />
        <View style={[fill, styles.line, { width: '54%' }]} />
      </>}
    </Animated.View>
  )
}

const styles = StyleSheet.create({
  turn: { gap: 13, paddingVertical: 10 },
  request: { alignSelf: 'flex-end', width: '67%', height: 49, borderRadius: 22, borderBottomRightRadius: 6, marginBottom: 12 },
  composer: { borderRadius: 29, height: 112, padding: 18, justifyContent: 'space-between' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  circle: { width: 32, height: 32, borderRadius: 16 },
  model: { width: '42%', height: 30, borderRadius: 15 },
  line: { height: 12, borderRadius: 6 },
})
