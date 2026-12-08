import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { ago, standing, type Standing } from '@shared/remote/inbox.ts'
import { clientLabel } from '@shared/agentDelivery.ts'
import { usePalette, type Palette } from './theme'

export const toneColour = (tone: Standing['tone'], palette: Palette) =>
  tone === 'attention' ? palette.warning : tone === 'working' ? palette.accent : tone === 'failed' ? palette.danger : palette.muted

/** One conversation in the inbox: its name, where it runs, how it stands and when it last moved. */
export function ConversationRow({ summary, project, now, onPress }: { summary: ConversationSummary; project?: string; now: number; onPress: () => void }) {
  const palette = usePalette()
  const state = standing(summary)
  const colour = toneColour(state.tone, palette)
  const title = summary.title ?? 'New conversation'
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, state.label, project].filter(Boolean).join(', ')} onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.accentSoft : palette.surface, borderColor: state.tone === 'attention' ? palette.warning : palette.line }]}>
      <View style={styles.top}>
        <Text numberOfLines={1} style={[styles.title, { color: summary.title ? palette.ink : palette.muted }]}>{title}</Text>
        <Text style={[styles.when, { color: palette.faint }]}>{ago(summary.updatedAt, now)}</Text>
      </View>
      <View style={styles.bottom}>
        {!!state.label && (
          <View style={styles.state}>
            {state.tone !== 'quiet' && <View style={[styles.dot, { backgroundColor: colour }]} />}
            <Text style={[styles.label, { color: colour }]}>{state.label}</Text>
          </View>
        )}
        <Text numberOfLines={1} style={[styles.where, { color: palette.muted }]}>{[project, clientLabel(summary.client)].filter(Boolean).join('  ')}</Text>
      </View>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, gap: 6 },
  top: { flexDirection: 'row', alignItems: 'baseline', gap: 10 },
  title: { flex: 1, fontSize: 16, fontWeight: '600' },
  when: { fontSize: 13 },
  bottom: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  state: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  label: { fontSize: 13, fontWeight: '600' },
  where: { flex: 1, fontSize: 13 },
})
