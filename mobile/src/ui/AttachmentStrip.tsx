import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { formatBytes } from '@shared/remote/attachments.ts'
import type { DraftAttachment } from '../remote/attachments'
import { Icon } from './Icon'
import { usePalette } from './theme'

/**
 * The photos and files waiting to go with the message, above the text: a
 * thumbnail or a file's name, how far its upload is, and a button to take it
 * out. A failed upload says why and uploads again when tapped.
 */
export function AttachmentStrip({ items, onRemove, onRetry }: {
  items: DraftAttachment[]
  onRemove: (id: string) => void
  onRetry: (id: string) => void
}) {
  const palette = usePalette()
  if (!items.length) return null
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.strip}>
      {items.map(item => {
        const failed = item.state === 'failed'
        const status = failed ? `Not sent to your computer: ${item.problem ?? 'the upload failed'}. Tap to try again.`
          : item.state === 'uploading' ? `Uploading, ${Math.round(item.progress * 100)} percent` : 'Ready'
        return (
          <View key={item.id} style={styles.slot}>
            <Pressable accessibilityRole={failed ? 'button' : undefined} accessibilityLabel={`${item.name}, ${formatBytes(item.size)}. ${status}`}
              disabled={!failed} onPress={() => onRetry(item.id)}
              style={[item.kind === 'image' ? styles.image : styles.file, {
                backgroundColor: failed ? palette.dangerSurface : palette.surface, borderColor: failed ? palette.danger : palette.line,
              }]}>
              {item.kind === 'image'
                ? <Image source={{ uri: item.uri }} style={[StyleSheet.absoluteFill, failed && styles.dimmed]} resizeMode="cover" />
                : <>
                    <Icon name="document" color={failed ? palette.danger : palette.accent} size={18} />
                    <View style={styles.fileText}>
                      <Text numberOfLines={1} style={[styles.fileName, { color: palette.ink }]}>{item.name}</Text>
                      <Text numberOfLines={1} style={[styles.fileSize, { color: palette.muted }]}>{formatBytes(item.size)}</Text>
                    </View>
                  </>}
              {failed && <View style={styles.center}><Icon name="retry" color={palette.danger} size={20} /></View>}
              {item.state === 'uploading' && (
                <View style={[styles.track, { backgroundColor: palette.line }]}>
                  <View style={[styles.bar, { width: `${Math.max(6, item.progress * 100)}%`, backgroundColor: palette.accent }]} />
                </View>
              )}
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${item.name}`} hitSlop={10} onPress={() => onRemove(item.id)}
              style={[styles.remove, { backgroundColor: palette.ink, borderColor: palette.raised }]}>
              <Icon name="close" color={palette.raised} size={10} />
            </Pressable>
          </View>
        )
      })}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  strip: { gap: 10, paddingTop: 6, paddingRight: 6, paddingLeft: 2 },
  slot: { position: 'relative' },
  image: { width: 64, height: 64, borderRadius: 14, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  file: { height: 64, width: 150, borderRadius: 14, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10 },
  fileText: { flex: 1, gap: 2 },
  fileName: { fontSize: 13, fontWeight: '600' },
  fileSize: { fontSize: 12 },
  dimmed: { opacity: 0.35 },
  center: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  track: { position: 'absolute', left: 6, right: 6, bottom: 6, height: 4, borderRadius: 2, overflow: 'hidden' },
  bar: { height: 4, borderRadius: 2 },
  remove: { position: 'absolute', top: -6, right: -6, width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', borderWidth: 2 },
})
