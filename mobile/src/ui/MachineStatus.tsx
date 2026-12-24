import { useEffect, useRef, type ComponentRef } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native'
import type { ConnectionStatus } from '@shared/remote/client/remoteClient.ts'
import { useSettledStatus } from './ConnectionBanner'
import { tick } from './feedback'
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
 * Every paired computer and whether it is connected, in one row that scrolls.
 * Choosing one shows only its sessions; pressing it again opens its page. With
 * a single computer there is nothing to choose, so its pill opens the page.
 */
export function ComputerPills({ computers, value, onChoose, onOpen }: {
  computers: readonly Computer[]
  /** The chosen computer, or '' for all of them. */
  value: string
  onChoose: (hostId: string) => void
  onOpen: (hostId: string) => void
}) {
  const several = computers.length > 1
  const strip = useRef<ComponentRef<typeof ScrollView>>(null)
  const places = useRef(new Map<string, number>()).current
  const choose = (hostId: string) => { tick(); onChoose(hostId) }
  // Once the chosen pill has its new width, bring all of it into view with the edge of the one before it.
  useEffect(() => {
    strip.current?.scrollTo({ x: value ? Math.max(0, (places.get(value) ?? 0) - 48) : 0, animated: true })
  }, [value, places])
  return (
    <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.pills}>
      {several && <Pressable accessibilityRole="button" accessibilityLabel="All computers" accessibilityState={{ selected: !value }}
        onPress={() => { if (value) choose('') }}
        style={({ pressed }) => [styles.pill, !value && styles.chosen, { opacity: pressed ? 0.7 : 1 }]}>
        <Text style={[styles.name, !value && styles.chosenText]}>All</Text>
      </Pressable>}
      {computers.map(({ paired: { host }, state }) => {
        const chosen = value === host.id
        return <ComputerPill key={host.id} name={host.name} status={state.status} chosen={chosen} opens={chosen || !several}
          onPress={() => { if (chosen || !several) onOpen(host.id); else choose(host.id) }}
          onLayout={event => places.set(host.id, event.nativeEvent.layout.x)} />
      })}
    </ScrollView>
  )
}

function ComputerPill({ name, status, chosen, opens, onPress, onLayout }: {
  name: string; status: ConnectionStatus; chosen: boolean; opens: boolean; onPress: () => void; onLayout: (event: LayoutChangeEvent) => void
}) {
  const { word, live } = connectionWord(status)
  // Retries flip between connecting and offline; the pill says offline only once that has settled.
  const settled = useSettledStatus(status)
  const problem = !live && settled ? connectionWord(settled).word : undefined
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: chosen }}
      accessibilityLabel={`${name}, ${problem ?? word}`} accessibilityHint={opens ? 'Shows the computer' : 'Shows only its sessions'}
      onPress={onPress} onLayout={onLayout} style={({ pressed }) => [styles.pill, chosen && styles.chosen, { opacity: pressed ? 0.7 : 1 }]}>
      <View>
        <Icon name="computer" color={chosen ? INK : 'white'} size={20} />
        <View style={[styles.dot, { borderColor: chosen ? 'white' : '#183e39',
          backgroundColor: live ? (chosen ? '#2f9e6e' : '#80f1be') : problem ? (chosen ? '#c4483a' : '#ffa097') : (chosen ? '#c98a1f' : '#ffd090') }]} />
      </View>
      <Text numberOfLines={1} style={[styles.name, chosen && styles.chosenText]}>{name}</Text>
      {!!problem && <Text style={[styles.problem, chosen && styles.chosenText]}>{problem}</Text>}
      {opens && <Icon name="next" color={chosen ? INK : 'white'} size={11} />}
    </Pressable>
  )
}

// The pills sit on the artwork, which is dark in both themes.
const INK = '#163632'

const styles = StyleSheet.create({
  strip: { marginHorizontal: -21, flexGrow: 0 },
  pills: { gap: 8, paddingHorizontal: 21 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44, paddingHorizontal: 14, borderRadius: 22,
    backgroundColor: '#0b3536b3', borderWidth: 1, borderColor: '#ffffff55' },
  chosen: { backgroundColor: 'white', borderColor: 'white' },
  chosenText: { color: INK },
  dot: { position: 'absolute', right: -3, bottom: 0, width: 11, height: 11, borderRadius: 6, borderWidth: 1.5 },
  name: { color: 'white', fontSize: 15, fontWeight: '600', maxWidth: 170 },
  problem: { color: '#ffffffcc', fontSize: 13 },
})
