import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { reachWord, type Reach } from '@shared/remote/client/reach.ts'
import { tap, tick } from './feedback'
import { Icon } from './Icon'

type Computer = { paired: { host: { id: string; name: string } }; state: { reach: Reach } }

const ORDER = { connected: 0, trying: 1, unreachable: 2 }

/**
 * Every paired computer in one row that scrolls: the connected ones first, the
 * unreachable ones last. One being connected to spins in place of its icon;
 * then a dot says how it went, green connected, red not. Each is a switch for
 * its sessions, and holding one opens its page. With a single computer there
 * is nothing to switch, so its pill opens the page.
 */
export function ComputerPills({ computers, selected, onToggle, onOpen }: {
  computers: readonly Computer[]
  /** The computers switched on. */
  selected: ReadonlySet<string>
  onToggle: (hostId: string) => void
  onOpen: (hostId: string) => void
}) {
  const several = computers.length > 1
  // One selected keeps its place while it reconnects.
  const place = ({ paired: { host }, state: { reach } }: Computer) => ORDER[reach.state === 'trying' && selected.has(host.id) ? 'connected' : reach.state]
  const ordered = [...computers].sort((a, b) => place(a) - place(b))
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.strip} contentContainerStyle={styles.pills}>
      {ordered.map(({ paired: { host }, state }) => (
        <ComputerPill key={host.id} name={host.name} reach={state.reach} on={several ? selected.has(host.id) : undefined}
          onToggle={() => { tick(); onToggle(host.id) }} onOpen={() => onOpen(host.id)} />
      ))}
    </ScrollView>
  )
}

function ComputerPill({ name, reach, on, onToggle, onOpen }: {
  name: string; reach: Reach
  /** Absent when the pill is not a switch. */
  on?: boolean
  onToggle: () => void; onOpen: () => void
}) {
  const toggles = on !== undefined
  const trying = reach.state === 'trying'
  const ink = on === false && !trying ? '#ffffffb3' : 'white'
  return (
    <Pressable accessibilityRole={toggles ? 'switch' : 'button'} accessibilityState={{ busy: trying, ...(toggles ? { checked: on } : {}) }}
      accessibilityLabel={`${name}, ${reachWord(reach)}`} accessibilityHint={toggles ? 'Shows or hides its sessions' : 'Shows the computer'}
      accessibilityActions={toggles ? [{ name: 'open', label: 'Show the computer' }] : undefined} onAccessibilityAction={onOpen}
      onPress={toggles ? onToggle : onOpen} onLongPress={toggles ? () => { tap(); onOpen() } : undefined} delayLongPress={390}
      style={({ pressed }) => [styles.pill, on && styles.on, { opacity: pressed ? 0.7 : 1 }]}>
      <View>
        {/* The icon keeps its room under the spinner, so the pill doesn't change width when it connects. */}
        <View style={trying && styles.hidden}><Icon name="computer" color={ink} size={20} /></View>
        {trying ? <View style={styles.spinner}><ActivityIndicator size="small" color="white" /></View>
          : <View style={[styles.dot, { backgroundColor: reach.state === 'connected' ? '#80f1be' : '#ffa097' }]} />}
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
  hidden: { opacity: 0 },
  spinner: { position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' },
  dot: { position: 'absolute', right: -3, bottom: 0, width: 11, height: 11, borderRadius: 6, borderWidth: 1.5, borderColor: '#183e39' },
  name: { fontSize: 15, fontWeight: '600', maxWidth: 170 },
})
