import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'
import { Icon } from './Icon'
import { usePalette } from './theme'

/** The paired computer and whether the phone can reach it, in a word. */
export function connectionWord(status: ConnectionStatus): { word: string; live: boolean } {
  switch (status.kind) {
    case 'online': return { word: 'Connected', live: true }
    case 'connecting': return { word: status.attempt > 1 ? 'Reconnecting' : 'Connecting', live: false }
    case 'unpaired': return { word: 'Not paired', live: false }
    default: return { word: 'Offline', live: false }
  }
}

export function MachineStatus({ name, status, onPress }: { name: string; status: ConnectionStatus; onPress: () => void }) {
  const palette = usePalette()
  const { word, live } = connectionWord(status)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${name}, ${word}. Show the computer`} onPress={onPress}
      style={({ pressed }) => [styles.chip, { backgroundColor: pressed ? palette.accentSoft : palette.surface, borderColor: palette.line }]}>
      <Icon name="computer" color={palette.muted} size={16} />
      <Text numberOfLines={1} style={[styles.name, { color: palette.ink }]}>{name}</Text>
      <View style={[styles.dot, { backgroundColor: live ? palette.success : status.kind === 'connecting' ? palette.warning : palette.danger }]} />
      <Text style={{ color: palette.muted, fontSize: 13 }}>{word}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', borderWidth: StyleSheet.hairlineWidth, borderRadius: 999, paddingHorizontal: 12, minHeight: 44, maxWidth: '100%' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  name: { fontSize: 14, fontWeight: '600', flexShrink: 1 },
})
