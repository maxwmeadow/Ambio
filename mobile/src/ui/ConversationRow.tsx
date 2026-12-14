import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { ago, standing, type Standing } from '@shared/remote/inbox.ts'
import { AgentMark, agentName } from './Artwork'
import { Icon } from './Icon'
import { usePalette, type Palette } from './theme'

export const toneColour = (tone: Standing['tone'], palette: Palette) =>
  tone === 'attention' ? palette.warning : tone === 'working' ? palette.accent : tone === 'failed' ? palette.danger : palette.muted

export function ConversationRow({ summary, project, now, onPress, first, last }: {
  summary: ConversationSummary; project?: string; now: number; onPress: () => void; first: boolean; last: boolean
}) {
  const palette = usePalette()
  const state = standing(summary)
  const colour = toneColour(state.tone, palette)
  const name = agentName(summary.client)
  const title = summary.title || 'New conversation'
  const when = ago(summary.updatedAt, now)
  const detail = [project, state.tone === 'quiet' ? (project ? name : '') : state.label].filter(Boolean).join(' / ')
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, summary.unread ? 'Unread' : '', name, project, state.label, when].filter(Boolean).join(', ')}
      onPress={onPress} style={({ pressed }) => [
        styles.row, !!project && styles.plain, first && styles.first, last && styles.last,
        { backgroundColor: pressed ? palette.accentSoft : project ? palette.chat : palette.raised },
      ]}>
      <AgentMark client={summary.client} size={project ? 26 : 22} />
      <View style={[styles.content, !first && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line }]}>
        <View style={styles.text}>
          <Text numberOfLines={2} style={[styles.title, { color: palette.ink }, summary.unread && { fontWeight: '700' }]}>{title}</Text>
          {!!detail && <View style={styles.detail}>
            {state.tone === 'working' && <ActivityIndicator size="small" color={colour} />}
            <Text numberOfLines={1} style={[styles.sub, { color: colour }]}>{detail}</Text>
          </View>}
        </View>
        <Text numberOfLines={1} style={[styles.when, { color: palette.faint }]}>{when.replace(/^(\d+) min ago$/, '$1m').replace(/^(\d+) h ago$/, '$1h')}</Text>
        {!!summary.unread && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: palette.accent }} />}
        <Icon name="next" color={palette.faint} size={12} />
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { marginHorizontal: 16, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', gap: 13 },
  plain: { paddingHorizontal: 6, gap: 17 },
  content: { flex: 1, flexDirection: 'row', gap: 7, alignItems: 'center', minHeight: 56, paddingVertical: 11 },
  first: { borderTopLeftRadius: 21, borderTopRightRadius: 21 },
  last: { borderBottomLeftRadius: 21, borderBottomRightRadius: 21 },
  text: { flex: 1, gap: 4 },
  title: { fontSize: 16, letterSpacing: -0.3, fontWeight: '600' },
  sub: { flexShrink: 1, fontSize: 14 },
  detail: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  when: { fontSize: 13, maxWidth: '31%' },
})
