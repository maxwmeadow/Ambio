import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'
import { Icon } from './Icon'

/** Past the relay allowance with the running turns finished: the computer is online, but nothing crosses the relay. */
export const relayPaused = (status: ConnectionStatus) => status.kind === 'offline' && status.error?.code === 'relay-paused'

export function connectionWord(status: ConnectionStatus): { word: string; live: boolean } {
  if (relayPaused(status)) return { word: 'Connected', live: true }
  switch (status.kind) {
    case 'online': return { word: 'Connected', live: true }
    case 'connecting': return { word: status.attempt > 1 ? 'Reconnecting' : 'Connecting', live: false }
    case 'unpaired': return { word: 'Not paired', live: false }
    default: return { word: 'Offline', live: false }
  }
}

export function MachineStatus({ name, status, onPress }: { name: string; status: ConnectionStatus; onPress: () => void }) {
  const { word, live } = connectionWord(status)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${name}, ${word}. Show the computer`} onPress={onPress}
      style={({ pressed }) => [styles.button, { opacity: pressed ? 0.7 : 1 }]}>
      <View>
        <Icon name="computer" color="white" size={22} />
        <View style={[styles.dot, { backgroundColor: live ? '#80f1be' : status.kind === 'connecting' ? '#ffd090' : '#ffa097' }]} />
      </View>
      <Text numberOfLines={1} style={styles.name}>{name}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44, flexShrink: 1 },
  dot: { position: 'absolute', right: -3, bottom: 0, width: 11, height: 11, borderRadius: 6, borderWidth: 1.5, borderColor: '#183e39' },
  name: { color: 'white', fontSize: 15, fontWeight: '600', flexShrink: 1 },
})
