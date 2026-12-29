import { createContext, useContext } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { sessionNewsItems, sessionNewsWords, turnNotice } from '@shared/agentSessions.ts'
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

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  words: { fontSize: 14, lineHeight: 20 },
})
