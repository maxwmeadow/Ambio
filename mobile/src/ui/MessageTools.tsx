import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Keyboard, PanResponder, Pressable, StyleSheet, Text, View, type ViewInstance } from 'react-native'
import { agentName } from './Artwork'
import { copyText, tap, tick } from './feedback'
import { Icon } from './Icon'
import { ActionMenu, type MenuAction, type MenuAnchor } from './NavigationBar'
import { Sheet, SheetRow, SheetSearch } from './Picker'
import { HOLD_MS, SideTouch, type MessageTouch } from './SideScroll'
import { type, usePalette } from './theme'
import { findMessages, messageKey, messagesOf, type Message } from '@shared/remote/messages.ts'
import type { TurnState } from '@shared/remote/projection.ts'

export interface MessageSelection { message: Message; anchor?: MenuAnchor }

export interface MessageActions {
  menu: (selection: MessageSelection) => void
  reply?: (message: Message) => void
  target?: string
}

export function MessageBody({ message, actions, children }: { message: Message; actions: MessageActions; children: ReactNode }) {
  const palette = usePalette()
  const offset = useRef(new Animated.Value(0)).current
  const armed = useRef(false)
  const touch = useRef<MessageTouch>({ sideways: false, hold: () => {} })
  const reset = () => {
    armed.current = false
    Animated.spring(offset, { toValue: 0, useNativeDriver: true, speed: 30, bounciness: 3 }).start()
  }
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponderCapture: () => { touch.current.sideways = false; return false },
    // Swipe left, leaving iOS's back gesture, vertical scrolling and wide tables and code alone.
    onMoveShouldSetPanResponder: (_, g) => !touch.current.sideways && g.dx < -12 && -g.dx > Math.abs(g.dy) * 2,
    onPanResponderMove: (_, g) => {
      offset.setValue(Math.min(0, Math.max(-74, g.dx * 0.78)))
      // Small reversals around the trigger must not chatter or cancel a reply.
      if (g.dx < -56 && !armed.current) {
        armed.current = true
        tick()
      } else if (g.dx > -40) armed.current = false
    },
    onPanResponderRelease: () => {
      if (armed.current) actions.reply?.(message)
      reset()
    },
    onPanResponderTerminate: reset,
  }), [actions.reply, message.id, message.side, message.text, message.author])
  const bubble = useRef<ViewInstance>(null)
  const open = (pageY: number) => {
    tap()
    const measure = () => bubble.current?.measureInWindow((_x, y, _width, height) => {
      actions.menu({ message, anchor: { top: y, bottom: y + height, touch: pageY, edge: message.side === 'prompt' ? 'right' : 'left' } })
    })
    // The transcript moves as the keyboard retracts. Measure at its resting position.
    if (Keyboard.isVisible?.()) {
      const ready = () => {
        hidden.remove()
        clearTimeout(fallback)
        requestAnimationFrame(measure)
      }
      const hidden = Keyboard.addListener('keyboardDidHide', ready)
      const fallback = setTimeout(ready, 400)
      Keyboard.dismiss()
    } else measure()
  }
  touch.current.hold = open
  return (
    <View {...(actions.reply ? pan.panHandlers : {})}>
      {actions.reply && <Animated.View pointerEvents="none" style={[styles.arrow, { opacity: offset.interpolate({ inputRange: [-48, 0], outputRange: [1, 0], extrapolate: 'clamp' }) }]}>
        <Icon name="reply" color={palette.accent} />
      </Animated.View>}
      <Animated.View style={{ transform: [{ translateX: offset }] }}>
        <Pressable ref={bubble} collapsable={false} onLongPress={event => open(event.nativeEvent.pageY)} delayLongPress={HOLD_MS} accessible={false}
          style={({ pressed }) => pressed && { opacity: 0.85 }}>
          {actions.target === messageKey(message) && <View pointerEvents="none" style={[styles.match, { backgroundColor: palette.accent }]} />}
          <SideTouch.Provider value={touch}>{children}</SideTouch.Provider>
        </Pressable>
      </Animated.View>
    </View>
  )
}

export type MessageAction = 'reply' | 'reuse' | 'fork'

export function MessageMenu({ selection, canWrite, onClose, choose }: {
  selection: MessageSelection; canWrite: boolean; onClose: () => void; choose: (action: MessageAction) => void
}) {
  const palette = usePalette()
  const { message, anchor } = selection
  const [select, setSelect] = useState(false)
  if (select) return (
    <Sheet open title="Select text" onClose={onClose}>
      <Text selectable style={[type.body, styles.preview, { color: palette.ink }]}>{message.text}</Text>
    </Sheet>
  )
  const selectText: MenuAction = { label: 'Select text', icon: 'document', onPress: () => setSelect(true) }
  const actions: MenuAction[] = []
  if (canWrite) actions.push({ label: 'Reply', icon: 'reply', onPress: () => choose('reply') })
  actions.push(
    { label: 'Copy', icon: 'copy', onPress: () => { void copyText(message.text) } },
    selectText,
  )
  if (canWrite && message.side === 'prompt') actions.push({ label: 'Reuse prompt', icon: 'rename', onPress: () => choose('reuse') })
  if (canWrite) actions.push({ label: 'Fork from here', icon: 'fork', onPress: () => choose('fork') })
  return <ActionMenu anchor={anchor} actions={actions} onDismiss={action => {
    if (action !== selectText) onClose()
    action?.onPress()
  }} />
}

export function ConversationSearch({ turns, earlier, readAll, onClose, jump }: {
  /** How many older turns are not here yet, and what reads them: a search covers the whole conversation. */
  earlier: number; readAll: () => Promise<boolean>
  turns: TurnState[]; onClose: () => void; jump: (message: Message) => void
}) {
  const palette = usePalette()
  const [query, setQuery] = useState('')
  const messages = useMemo(() => turns.flatMap(turn => messagesOf(turn, agentName(turn.route.client))).reverse(), [turns])
  const results = useMemo(() => findMessages(messages, query), [messages, query])
  const [partial, setPartial] = useState(false)
  const read = () => { setPartial(false); void readAll().then(done => setPartial(!done)) }
  useEffect(() => { if (earlier) read() }, [])
  return (
    <Sheet title="Find in conversation" open fixedHeight={560} onClose={onClose}
      controls={<SheetSearch label="Search messages" autoFocus value={query} onChange={setQuery} />}>
      {!query.trim() ? <Text style={[type.small, styles.preview, { color: palette.muted }]}>Search your prompts and agent replies.</Text>
        : !results.length ? <Text style={[type.body, styles.preview, { color: palette.muted }]}>{earlier && !partial ? 'Searching older messages…' : 'No matching messages'}</Text>
        : results.map(({ message, before, match, after }) => (
          <SheetRow line key={messageKey(message)} accessibilityRole="button"
            onPress={() => { Keyboard.dismiss(); onClose(); jump(message) }}
            style={styles.result}>
            <Text style={[type.small, { color: palette.muted }]}>{message.author}</Text>
            <Text style={[type.body, { color: palette.ink }]}>{before}<Text style={{ color: palette.onAccent, backgroundColor: palette.accent }}>{match}</Text>{after}</Text>
          </SheetRow>
        ))}
      {!!query.trim() && !!earlier && (partial
        ? <SheetRow accessibilityRole="button" onPress={read} style={styles.result}><Text style={[type.small, { color: palette.accent }]}>Older messages could not be searched. Try again.</Text></SheetRow>
        : results.length > 0 && <Text style={[type.small, styles.preview, { color: palette.muted }]}>Searching older messages…</Text>)}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  arrow: { position: 'absolute', right: 12, alignSelf: 'center', top: '50%', marginTop: -9 },
  match: { position: 'absolute', top: 0, bottom: 0, left: -10, width: 3, borderRadius: 2 },
  preview: { paddingBottom: 18, paddingTop: 6 },
  result: { gap: 6, paddingVertical: 10 },
})
