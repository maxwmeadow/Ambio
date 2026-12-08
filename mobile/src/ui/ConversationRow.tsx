import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { ago, standing, type Standing } from '@shared/remote/inbox.ts'
import { usePalette, type Palette } from './theme'

export const toneColour = (tone: Standing['tone'], palette: Palette) =>
  tone === 'attention' ? palette.warning : tone === 'working' ? palette.accent : tone === 'failed' ? palette.danger : palette.muted

/** One conversation on Home: its name, and on the right how it stands, or when it last moved. */
export function ConversationRow({ summary, project, now, onPress }: { summary: ConversationSummary; project?: string; now: number; onPress: () => void }) {
  const palette = usePalette()
  const state = standing(summary)
  const colour = toneColour(state.tone, palette)
  const title = summary.title ?? 'New conversation'
  const flagged = state.tone === 'attention' || state.tone === 'failed'
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, state.label, project].filter(Boolean).join(', ')} onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.surface : 'transparent' }]}>
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: summary.title ? palette.ink : palette.muted }]}>{title}</Text>
        {(flagged || !!project) && (
          <Text numberOfLines={1} style={[styles.detail, { color: flagged ? colour : palette.muted }]}>
            {[flagged ? state.label : '', project].filter(Boolean).join(' in ')}
          </Text>
        )}
      </View>
      {state.tone === 'working' ? <ActivityIndicator size="small" color={colour} />
        : flagged ? <View style={[styles.dot, { backgroundColor: colour }]} />
        : <Text style={[styles.when, { color: palette.faint }]}>{ago(summary.updatedAt, now)}</Text>}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 40, paddingRight: 16, paddingVertical: 13, borderRadius: 14 },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 17 },
  detail: { fontSize: 13 },
  when: { fontSize: 13 },
  dot: { width: 9, height: 9, borderRadius: 5 },
})
