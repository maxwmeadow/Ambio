import { useEffect, useRef, useState } from 'react'
import { Animated, Easing, Pressable, StyleSheet, Text, View } from 'react-native'
import { useReducedMotion } from 'react-native-reanimated'
import { sourceLabel, type SourceRef } from '@shared/remote/explorer.ts'
import { useConnection } from '../remote/connection'
import { Sheet } from './Picker'
import { Icon } from './Icon'
import { tap } from './feedback'
import { type, usePalette } from './theme'

export interface Destination {
  conversationId: string
  title: string
  project: string
}

function Strokes({ code = false }: { code?: boolean }) {
  const palette = usePalette()
  const colors = ['#66b9ef', '#e8c487', palette.accent]
  return <View style={{ gap: code ? 6 : 4 }}>
    {(code ? [74, 92, 45, 60, 44, 67, 55] : [74, 91, 55, 80]).map((width, i) =>
      <View key={i} style={{ width: (width + '%') as `${number}%`, height: 2.5, borderRadius: 3,
        marginLeft: code && i > 1 && i < 6 ? 6 : 0, backgroundColor: code ? colors[i % 3] : palette.muted }} />)}
  </View>
}

// Keep both devices fixed. Only the arrow travels, once, on the same baseline.
function Transfer({ sending, done }: { sending: boolean; done: boolean }) {
  const p = usePalette()
  const x = useRef(new Animated.Value(0)).current
  const reduced = useReducedMotion()
  useEffect(() => {
    if (!sending || reduced) return
    x.setValue(0)
    Animated.timing(x, { toValue: 26, duration: 440, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }).start()
  }, [sending, reduced, x])
  const bezel = { borderWidth: 2, borderColor: p.muted, backgroundColor: p.background }
  const message = { alignSelf: 'flex-end' as const, width: '80%' as const, height: 17, borderRadius: 5, borderBottomRightRadius: 1, backgroundColor: p.accent }
  const input = { borderColor: p.line, borderWidth: 1, height: 14, borderRadius: 6 }
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.art}>
    <View style={[bezel, { width: 66, height: 124, borderRadius: 16, paddingHorizontal: 7, paddingVertical: 6, justifyContent: 'space-between' }]}>
      <View style={{ alignSelf: 'center', height: 4, width: 22, backgroundColor: p.muted, borderRadius: 4 }} />
      <View style={[message, { padding: 4, gap: 3 }]}>
        {[26, 17].map(width => <View key={width} style={{ width, height: 2, backgroundColor: p.onAccent }} />)}
      </View>
      <View style={{ gap: 5 }}><View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#db8056' }} /><Strokes /></View>
      <View style={input}><View style={{ margin: 2, width: 8, height: 8, borderRadius: 4, backgroundColor: p.accent, alignSelf: 'flex-end' }} /></View>
    </View>
    <View style={{ flex: 1, minWidth: 54, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ backgroundColor: p.line, height: 1, width: '100%' }} />
      <View style={[styles.arrow, { backgroundColor: p.accent, overflow: 'hidden' }]}>
        {[-26, 0].map(left => <Animated.View key={left} style={[styles.arrow, { left, transform: [{ translateX: x }] }]}>
          <Icon name={done ? 'check' : 'right'} size={15} color={p.onAccent} />
        </Animated.View>)}
      </View>
    </View>
    <View style={{ width: '53%' }}>
      <View style={[bezel, { height: 106, borderRadius: 9, paddingTop: 8 }]}>
        <View style={{ marginLeft: 10, backgroundColor: p.muted, height: 2, width: 22, marginBottom: 6 }} />
        <View style={{ flex: 1, flexDirection: 'row', borderTopWidth: 1, borderColor: p.line }}>
          <View style={styles.pane}><Strokes /></View>
          <View style={[styles.pane, { flex: 1.5, borderColor: p.line, borderLeftWidth: 1, borderRightWidth: 1 }]}><Strokes code /></View>
          <View style={[styles.pane, { justifyContent: 'space-between' }]}><View style={message} /><Strokes /><View style={input} /></View>
        </View>
      </View>
      <View style={{ height: 6, marginHorizontal: -8, borderBottomLeftRadius: 8, borderBottomRightRadius: 8, backgroundColor: p.muted }}>
        <View style={{ width: 32, height: 2, alignSelf: 'center', backgroundColor: p.background }} />
      </View>
    </View>
  </View>
}

export function Handoff({ destination, file, onClose }: { destination: Destination; file?: SourceRef; onClose: () => void }) {
  const p = usePalette()
  const { paired, status, client } = useConnection()
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const online = status.kind === 'online'
  const name = paired?.host.name ?? 'desktop'
  const send = async () => {
    if (done) { onClose(); return }
    if (!online || !client || sending) return
    tap()
    setSending(true)
    setError('')
    try {
      await client.request('conversation.handoff', { conversationId: destination.conversationId, file })
      setDone(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Couldn’t reach desktop.')
    } finally { setSending(false) }
  }
  const disabled = !done && (!online || sending)
  return <Sheet title="Continue on desktop" open onClose={onClose} footer={
    <Pressable accessibilityRole="button" disabled={disabled} onPress={send}
      style={({ pressed }) => [styles.button, { backgroundColor: p.accent, opacity: disabled || pressed ? 0.65 : 1 }]}>
      <Text numberOfLines={1} style={[type.heading, { color: p.onAccent, flexShrink: 1 }]}>{done ? 'Done' : sending ? 'Opening…' : 'Open on ' + name}</Text>
      <Icon name={done ? 'check' : 'right'} color={p.onAccent} size={16} />
    </Pressable>}>
    <Transfer sending={sending} done={done} />
    <View style={[styles.row, { paddingVertical: 12 }]}>
      <Icon name="computer" color={p.ink} size={21} />
      <Text numberOfLines={1} style={[type.heading, { flex: 1, color: p.ink }]}>{name}</Text>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: online ? p.success : p.muted }} />
      <Text accessibilityLiveRegion="polite" style={[type.small, { color: p.muted }]}>{done ? 'Opened' : online ? 'Connected' : 'Offline'}</Text>
    </View>
    <View style={styles.row}><Icon name="thread" color={p.muted} size={16} />
      <Text numberOfLines={2} style={[type.small, { flex: 1, color: p.muted }]}>{destination.project} / {destination.title}</Text></View>
    {file && <View style={styles.row}><Icon name="code" color={p.muted} size={16} />
      <Text numberOfLines={2} ellipsizeMode="head" style={[type.small, { flex: 1, color: p.muted }]}>{sourceLabel(file)}</Text></View>}
    {!!error && <Text style={[type.small, { color: p.danger }]}>{error}</Text>}
  </Sheet>
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 10, alignItems: 'center', minHeight: 28 },
  button: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 16, minHeight: 50, justifyContent: 'center', marginTop: 18, paddingHorizontal: 16 },
  art: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, paddingVertical: 14, maxWidth: 360, alignSelf: 'center', width: '92%' },
  pane: { flex: 1, padding: 7 },
  arrow: { position: 'absolute', width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
})
