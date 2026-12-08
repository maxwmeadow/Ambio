import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { ReviewView } from '@shared/remote/review.ts'
import { mono, usePalette } from './theme'

const SHOWN = 3

/**
 * What the conversation changed, under its last answer: the count, the first
 * files, and the way into the review (architecture first, then every file).
 */
export function ChangesCard({ review, onOpen, onFile }: { review: ReviewView; onOpen: () => void; onFile: (path: string, previousPath?: string) => void }) {
  const palette = usePalette()
  const files = review.files
  if (!files.length && !review.claims.length) return null
  const additions = files.reduce((sum, file) => sum + file.additions, 0)
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0)
  const more = files.length - SHOWN
  return (
    <View style={[styles.card, { borderColor: palette.line, backgroundColor: palette.surface }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Review ${files.length} changed files`} onPress={onOpen} style={({ pressed }) => [styles.head, { backgroundColor: pressed ? palette.accentSoft : palette.raised }]}>
        <Text style={{ color: palette.ink, fontSize: 15, fontWeight: '600' }}>
          {files.length === 1 ? '1 file changed' : `${files.length} files changed`}
          <Text style={{ fontFamily: mono, fontWeight: '400' }}>{'  '}<Text style={{ color: palette.success }}>+{additions}</Text> <Text style={{ color: palette.danger }}>{'−'}{deletions}</Text></Text>
        </Text>
        {review.claims.length > 0 && <Text style={{ color: review.claims.some(claim => claim.createsCycle) ? palette.warning : palette.accent, fontSize: 13 }}>
          {review.claims.length === 1 ? '1 architecture change' : `${review.claims.length} architecture changes`}
        </Text>}
      </Pressable>
      {files.slice(0, SHOWN).map(file => (
        <Pressable key={file.path} accessibilityRole="button" accessibilityLabel={`Open the diff of ${file.path}`} onPress={() => onFile(file.path, file.previousPath)}
          style={({ pressed }) => [styles.file, { borderColor: palette.line, backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
          <Text numberOfLines={1} ellipsizeMode="head" style={{ flex: 1, color: palette.ink, fontSize: 14 }}>{file.path}</Text>
          {!file.binary && <Text style={{ fontFamily: mono, fontSize: 13 }}><Text style={{ color: palette.success }}>+{file.additions}</Text> <Text style={{ color: palette.danger }}>{'−'}{file.deletions}</Text></Text>}
        </Pressable>
      ))}
      {more > 0 && (
        <Pressable accessibilityRole="button" onPress={onOpen} style={({ pressed }) => [styles.file, { borderColor: palette.line, backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
          <Text style={{ flex: 1, color: palette.muted, fontSize: 14 }}>{more === 1 ? 'View 1 more file' : `View ${more} more files`}</Text>
          <Text style={{ color: palette.muted, fontSize: 16 }}>›</Text>
        </Pressable>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, overflow: 'hidden' },
  head: { paddingHorizontal: 14, paddingVertical: 12, gap: 2 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 11, borderTopWidth: StyleSheet.hairlineWidth },
})
