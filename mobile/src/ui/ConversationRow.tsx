import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ConversationSummary } from '@shared/remote/changes.ts'
import { ago, standing, type Standing } from '@shared/remote/inbox.ts'
import { Icon } from './Icon'
import { usePalette, type Palette } from './theme'

export const toneColour = (tone: Standing['tone'], palette: Palette) =>
  tone === 'attention' ? palette.warning : tone === 'working' ? palette.accent : tone === 'failed' ? palette.danger : palette.muted

/** One conversation on Home: its name, and on the right how it stands, or when it last moved; a dot when a turn ended since this phone looked. */
export function ConversationRow({ summary, project, now, onPress }: { summary: ConversationSummary; project?: string; now: number; onPress: () => void }) {
  const palette = usePalette()
  const state = standing(summary)
  const colour = toneColour(state.tone, palette)
  const title = summary.title ?? 'New conversation'
  const flagged = state.tone === 'attention' || state.tone === 'failed'
  const background = state.tone === 'attention' ? palette.warningSurface : state.tone === 'failed' ? palette.dangerSurface : palette.accentSoft
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, summary.unread ? 'Unread' : '', state.label, project].filter(Boolean).join(', ')} onPress={onPress}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.accentSoft : palette.raised, borderColor: palette.line }]}>
      <View style={[styles.icon, { backgroundColor: background }]}>
        {state.tone === 'working' ? <ActivityIndicator size="small" color={colour} />
          : <Icon name="thread" color={flagged ? colour : palette.accent} size={17} />}
      </View>
      <View style={styles.text}>
        <Text numberOfLines={1} style={[styles.title, { color: summary.title || summary.unread ? palette.ink : palette.muted }, summary.unread && styles.unreadTitle]}>{title}</Text>
        {(state.tone !== 'quiet' || !!project) && (
          <Text numberOfLines={1} style={[styles.detail, { color: state.tone !== 'quiet' ? colour : palette.muted }]}>
            {[state.tone !== 'quiet' ? state.label : '', project].filter(Boolean).join(' in ')}
          </Text>
        )}
      </View>
      {state.tone === 'quiet' && <Text style={[styles.when, { color: summary.unread ? palette.accent : palette.faint }]}>{ago(summary.updatedAt, now)}</Text>}
      {!!summary.unread && <View style={[styles.dot, { backgroundColor: palette.accent }]} />}
      <Icon name="next" color={palette.faint} size={13} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 11, borderRadius: 17, minHeight: 62, borderWidth: StyleSheet.hairlineWidth },
  icon: { width: 35, height: 35, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0, gap: 3 },
  title: { fontSize: 16, fontWeight: '600' },
  detail: { fontSize: 13 },
  when: { fontSize: 13 },
  unreadTitle: { fontWeight: '700' },
  dot: { width: 9, height: 9, borderRadius: 5 },
})
