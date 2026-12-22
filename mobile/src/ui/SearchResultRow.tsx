import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ago } from '@shared/remote/inbox.ts'
import type { SessionResult } from '@shared/remote/sessionSearch.ts'
import { AgentMark, agentName } from './Artwork'
import { MarkedText } from './Marks'
import { usePalette } from './theme'

/** One conversation a search found: its title, when, the words around the match, and its project. */
export function SearchResultRow({ result, query, project, now, onPress }: { result: SessionResult; query: string; project?: string; now: number; onPress: () => void }) {
  const palette = usePalette()
  const title = result.title || 'New conversation'
  const when = ago(result.at, now)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, agentName(result.client), project, when, result.snippet].filter(Boolean).join(', ')} onPress={onPress}
      style={({ pressed }) => [styles.row, { borderColor: palette.line, backgroundColor: pressed ? palette.accentSoft : undefined }]}>
      <AgentMark client={result.client} size={22} />
      <View style={styles.copy}>
        <View style={styles.line}>
          <Text numberOfLines={2} style={[styles.title, { color: palette.ink }]}><MarkedText text={title} marks={{ query }} /></Text>
          <Text style={[styles.small, { color: palette.muted }]}>{when}</Text>
        </View>
        {!!result.snippet && <Text numberOfLines={3} style={[styles.snippet, { color: palette.muted }]}><MarkedText text={result.snippet} marks={{ query }} /></Text>}
        {!!project && <Text numberOfLines={1} style={[styles.small, { color: palette.muted }]}>{project}</Text>}
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 12, paddingHorizontal: 6, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth },
  copy: { flex: 1, gap: 4 },
  line: { flexDirection: 'row', gap: 8 },
  title: { flex: 1, fontSize: 16, fontWeight: '600', letterSpacing: -0.3 },
  snippet: { fontSize: 14.5, lineHeight: 20 },
  small: { fontSize: 13 },
})
