import { createContext, useContext, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { sessionNewsItems, sessionNewsWords, turnNotice, type SessionSender } from '@shared/agentSessions.ts'
import { Icon } from './Icon'
import { tap } from './feedback'
import { usePalette } from './theme'

/** Opens another conversation of this project. */
export const OpenConversation = createContext<((id: string) => void) | undefined>(undefined)

/** A turn or message nobody wrote: a finished background task, or what became of other sessions, each opening its conversation. */
export function TurnNotice({ text }: { text: string }) {
  const palette = usePalette()
  const open = useContext(OpenConversation)
  const news = sessionNewsItems(text)
  if (!news.length) return <Text style={[styles.words, { color: palette.muted }]}>{turnNotice(text)}</Text>
  return <View>{news.map(item => <Pressable key={item.id} accessibilityRole={open ? 'button' : 'text'} accessibilityLabel={`Update from ${item.title}: ${sessionNewsWords(item)}`}
    disabled={!open} onPress={() => { tap(); open?.(item.id) }} style={({ pressed }) => [styles.line, { opacity: pressed ? 0.6 : 1 }]}>
    <Text style={[styles.words, { flexShrink: 1, color: palette.muted }]}>Update from <Text style={{ color: palette.ink, fontWeight: '500' }}>{item.title}</Text>: {sessionNewsWords(item)}</Text>
    {!!open && <Icon name="next" color={palette.faint} size={14} />}
  </Pressable>)}</View>
}

/** Lines of another agent's message shown before it is opened. */
const LETTER_HEIGHT = 154

/** What another agent, a session or a team's lead, wrote to this one: its name, which opens its conversation, and its words beside a rule. */
export function AgentLetter({ from, menu, children }: { from?: SessionSender; menu?: () => void; children: ReactNode }) {
  const palette = usePalette()
  const open = useContext(OpenConversation)
  const [height, setHeight] = useState(0)
  const [whole, setWhole] = useState(false)
  const long = height > LETTER_HEIGHT + 24
  return <View style={[styles.letter, { borderColor: palette.line }]}>
    <Pressable accessibilityRole={from && open ? 'button' : 'text'} accessibilityLabel={from ? `Message from ${from.title}` : 'Message from the lead'} hitSlop={8}
      accessibilityActions={menu ? [{ name: 'actions', label: 'Message actions' }] : undefined} onAccessibilityAction={menu}
      disabled={!from || !open} onPress={() => { tap(); open?.(from!.id) }} style={({ pressed }) => [styles.from, { opacity: pressed ? 0.6 : 1 }]}>
      <Text numberOfLines={1} style={[styles.words, { flexShrink: 1, color: palette.muted }]}>{from ? <>From <Text style={{ color: palette.ink, fontWeight: '600' }}>{from.title}</Text></> : 'From the lead'}</Text>
      {!!from && !!open && <Icon name="next" color={palette.faint} size={14} />}
    </Pressable>
    <View style={long && !whole ? { maxHeight: LETTER_HEIGHT, overflow: 'hidden' } : undefined}>
      <View style={styles.body} onLayout={event => setHeight(event.nativeEvent.layout.height)}>{children}</View>
    </View>
    {long && <Pressable accessibilityRole="button" accessibilityState={{ expanded: whole }} hitSlop={8} onPress={() => { tap(); setWhole(!whole) }} style={styles.more}>
      <Text style={[styles.words, { color: palette.muted, fontWeight: '500' }]}>{whole ? 'Show less' : 'Show all'}</Text>
    </Pressable>}
  </View>
}

const styles = StyleSheet.create({
  letter: { alignSelf: 'stretch', borderLeftWidth: 2, paddingLeft: 12, gap: 2 },
  from: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28 },
  body: { flexShrink: 0, gap: 8 },
  more: { minHeight: 32, justifyContent: 'center', alignSelf: 'flex-start' },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  words: { fontSize: 14, lineHeight: 20 },
})
