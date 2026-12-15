import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useSpeechRecognitionEvent } from 'expo-speech-recognition'
import { usePalette } from './theme'

const BARS = 34

/**
 * The microphone's level while dictating, newest on the right, like the
 * desktop's dictation waveform: it moves with your voice, so you can see
 * the phone is hearing you.
 */
export function DictationWaveform() {
  const palette = usePalette()
  const [levels, setLevels] = useState<number[]>(() => new Array(BARS).fill(0))
  useSpeechRecognitionEvent('volumechange', event => {
    // iOS reports -2 to 10; below 0 is silence. Lift quiet speech, leave room for loud.
    const level = Math.sqrt(Math.min(1, Math.max(0, event.value / 10)))
    setLevels(previous => [...previous.slice(1), level])
  })
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Listening" style={styles.wave}>
      {levels.map((level, index) => (
        <View key={index} style={[styles.bar, { height: 3 + level * 25, opacity: 0.35 + level * 0.65, backgroundColor: palette.accent }]} />
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  wave: { flex: 1, height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 10 },
  bar: { width: 3, borderRadius: 1.5 },
})
