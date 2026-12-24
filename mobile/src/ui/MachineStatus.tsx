import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'
import { useSettledStatus } from './ConnectionBanner'
import { tap, tick } from './feedback'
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

type Computer = { paired: { host: { id: string; name: string } }; state: { status: ConnectionStatus } }

/**
 * Every paired computer in one row that scrolls, the connected ones first. The
 * dot says it all: green connected, yellow connecting, red not connected.
 * Each is a switch for its sessions, and holding one opens its page. With a
 * single computer there is nothing to switch, so its pill opens the page.
 */
export function ComputerPills({ computers, shown, onToggle, onOpen }: {
  computers: readonly Computer[]
  /** The computers whose sessions are shown. */
  shown: ReadonlySet<string>
  onToggle: (hostId: string) => void
  onOpen: (hostId: string) => void
}) {
  const several = computers.length > 1
  const connected = (computer: Computer) => connectionWord(computer.state.status).live
  // The rest keep their order, so one that is retrying doesn't move about.
  const ordered = [...computers.filter(connected), ...computers.filter(computer => !connected(computer))]
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.pills}>
      {ordered.map(({ paired: { host }, state }) => (
        <ComputerPill key={host.id} name={host.name} status={state.status} on={several ? shown.has(host.id) : undefined}
          onToggle={() => { tick(); onToggle(host.id) }} onOpen={() => onOpen(host.id)} />
      ))}
    </ScrollView>
  )
}

function ComputerPill({ name, status, on, onToggle, onOpen }: {
  name: string; status: ConnectionStatus
  /** Absent when the pill is not a switch. */
  on?: boolean
  onToggle: () => void; onOpen: () => void
}) {
  const toggles = on !== undefined
  const ink = on === false ? '#ffffffb3' : 'white'
  const { word, live } = connectionWord(status)
  // Retries flip between connecting and offline; the dot turns red only once that has settled.
  const settled = useSettledStatus(status)
  const problem = !live && settled ? connectionWord(settled).word : undefined
  return (
    <Pressable accessibilityRole={toggles ? 'switch' : 'button'} accessibilityState={toggles ? { checked: on } : undefined}
      accessibilityLabel={`${name}, ${problem ?? word}`} accessibilityHint={toggles ? 'Shows or hides its sessions' : 'Shows the computer'}
      accessibilityActions={toggles ? [{ name: 'open', label: 'Show the computer' }] : undefined} onAccessibilityAction={onOpen}
      onPress={toggles ? onToggle : onOpen} onLongPress={toggles ? () => { tap(); onOpen() } : undefined} delayLongPress={390}
      style={({ pressed }) => [styles.pill, on && styles.on, { opacity: pressed ? 0.7 : 1 }]}>
      <View>
        <Icon name="computer" color={ink} size={20} />
        <View style={[styles.dot, { backgroundColor: live ? '#80f1be' : problem ? '#ffa097' : '#ffd090' }]} />
      </View>
      <Text numberOfLines={1} style={[styles.name, { color: ink }]}>{name}</Text>
      {!toggles && <Icon name="next" color="white" size={11} />}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  strip: { marginHorizontal: -21, flexGrow: 0 },
  pills: { gap: 8, paddingHorizontal: 21 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44, paddingHorizontal: 14, borderRadius: 22,
    backgroundColor: '#0b3536b3', borderWidth: 1, borderColor: '#ffffff55' },
  on: { backgroundColor: '#2b6b5ee6', borderColor: '#9de3cd' },
  dot: { position: 'absolute', right: -3, bottom: 0, width: 11, height: 11, borderRadius: 6, borderWidth: 1.5, borderColor: '#183e39' },
  name: { fontSize: 15, fontWeight: '600', maxWidth: 170 },
})
