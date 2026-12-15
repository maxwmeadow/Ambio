import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Animated, Keyboard, PanResponder, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { agentName } from './Artwork'
import { copyText, tick } from './feedback'
import { Icon, type IconName } from './Icon'
import { Sheet, SheetSearch } from './Picker'
import { type, usePalette } from './theme'
import { findMessages, messageKey, messagesOf, type Message } from '@shared/remote/messages.ts'
import type { TurnState } from '@shared/remote/projection.ts'

export interface MessageActions {
  menu: (message: Message) => void
  reply?: (message: Message) => void
  target?: string
}

export function MessageBody({ message, actions, children }: { message: Message; actions: MessageActions; children: ReactNode }) {
  const palette = usePalette()
  const offset = useRef(new Animated.Value(0)).current
  const armed = useRef(false)
  const reset = () => {
    armed.current = false
    Animated.spring(offset, { toValue: 0, useNativeDriver: true, speed: 30, bounciness: 3 }).start()
  }
  const pan = useMemo(() => PanResponder.create({
    // Swipe left, leaving iOS's back gesture and vertical scrolling alone.
    onMoveShouldSetPanResponder: (_, g) => g.dx < -12 && -g.dx > Math.abs(g.dy) * 2,
    onPanResponderMove: (_, g) => {
      offset.setValue(Math.min(0, Math.max(-74, g.dx * 0.78)))
      if (g.dx < -56 && !armed.current) tick()
      armed.current = g.dx < -56
    },
    onPanResponderRelease: () => {
      if (armed.current) actions.reply?.(message)
      reset()
    },
    onPanResponderTerminate: reset,
  }), [actions.reply, message.id, message.side, message.text, message.author])
  const open = () => { Keyboard.dismiss(); tick(); actions.menu(message) }
  return (
    <View {...(actions.reply ? pan.panHandlers : {})}>
      {actions.reply && <Animated.View pointerEvents="none" style={[styles.arrow, { opacity: offset.interpolate({ inputRange: [-48, 0], outputRange: [1, 0], extrapolate: 'clamp' }) }]}>
        <Icon name="reply" color={palette.accent} />
      </Animated.View>}
      <Animated.View style={{ transform: [{ translateX: offset }] }}>
        <Pressable onLongPress={open} delayLongPress={390} accessible={false}
          style={({ pressed }) => pressed && { opacity: 0.85 }}>
          {actions.target === messageKey(message) && <View pointerEvents="none" style={[styles.match, { backgroundColor: palette.accent }]} />}
          {children}
        </Pressable>
      </Animated.View>
    </View>
  )
}

export type MessageAction = 'reply' | 'reuse' | 'fork'

export function MessageMenu({ message, canWrite, onClose, choose }: {
  message: Message; canWrite: boolean; onClose: () => void; choose: (action: MessageAction) => void
}) {
  const palette = usePalette()
  const [select, setSelect] = useState(false)
  const [open, setOpen] = useState(true)
  const pending = useRef<MessageAction>(undefined)
  const finish = () => {
    onClose()
    if (pending.current) choose(pending.current)
  }
  const close = (action?: MessageAction) => {
    pending.current = action
    setOpen(false)
    if (Platform.OS !== 'ios') finish()
  }
  const row = (label: string, icon: IconName, run: () => void) => (
    <Pressable accessibilityRole="button" onPress={run}
      style={({ pressed }) => [styles.row, { borderColor: palette.line, backgroundColor: pressed ? palette.accentSoft : palette.raised }]}>
      <Icon name={icon} color={palette.accent} size={19} />
      <Text style={[type.body, { color: palette.ink }]}>{label}</Text>
    </Pressable>
  )
  return (
    <Sheet open={open} title={select ? 'Select text' : message.author} onClose={() => close()} onDismiss={finish}>
      <Text selectable={select} numberOfLines={select ? undefined : 3} style={[select ? type.body : type.small, styles.preview, { color: select ? palette.ink : palette.muted }]}>{message.text}</Text>
      {!select && <>
        {canWrite && row('Reply', 'reply', () => close('reply'))}
        {row('Copy', 'copy', () => { close(); void copyText(message.text) })}
        {row('Select text', 'document', () => setSelect(true))}
        {canWrite && message.side === 'prompt' && row('Reuse prompt', 'rename', () => close('reuse'))}
        {canWrite && row('Fork from here', 'fork', () => close('fork'))}
      </>}
    </Sheet>
  )
}

export function ConversationSearch({ turns, onClose, jump }: {
  turns: TurnState[]; onClose: () => void; jump: (message: Message) => void
}) {
  const palette = usePalette()
  const [query, setQuery] = useState('')
  const messages = useMemo(() => turns.flatMap(turn => messagesOf(turn, agentName(turn.route.client))).reverse(), [turns])
  const results = useMemo(() => findMessages(messages, query), [messages, query])
  return (
    <Sheet title="Find in conversation" open fixedHeight={560} onClose={onClose}
      controls={<SheetSearch label="Search messages" autoFocus value={query} onChange={setQuery} />}>
      {!query.trim() ? <Text style={[type.small, styles.preview, { color: palette.muted }]}>Search your prompts and agent replies.</Text>
        : !results.length ? <Text style={[type.body, styles.preview, { color: palette.muted }]}>No matching messages</Text>
        : results.map(({ message, before, match, after }) => (
          <Pressable key={messageKey(message)} accessibilityRole="button"
            onPress={() => { Keyboard.dismiss(); onClose(); jump(message) }}
            style={({ pressed }) => [styles.result, { borderColor: palette.line, backgroundColor: pressed ? palette.accentSoft : palette.raised }]}>
            <Text style={[type.small, { color: palette.muted }]}>{message.author}</Text>
            <Text style={[type.body, { color: palette.ink }]}>{before}<Text style={{ color: palette.onAccent, backgroundColor: palette.accent }}>{match}</Text>{after}</Text>
          </Pressable>
        ))}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  arrow: { position: 'absolute', right: 12, alignSelf: 'center', top: '50%', marginTop: -9 },
  match: { position: 'absolute', top: 0, bottom: 0, left: -10, width: 3, borderRadius: 2 },
  preview: { paddingBottom: 18, paddingTop: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 53, borderTopWidth: StyleSheet.hairlineWidth },
  result: { gap: 6, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth },
})
