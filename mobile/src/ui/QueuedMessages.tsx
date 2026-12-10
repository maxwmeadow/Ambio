import { Pressable, StyleSheet, Text, View } from 'react-native'
import type { QueuedMessage } from '@shared/remote/changes.ts'
import { Icon } from './Icon'
import { type, usePalette } from './theme'

/**
 * Messages waiting for the turn under way to end. The computer sends the
 * first one when the turn finishes; one it held says why. Send now puts a
 * message into the running turn where the agent takes one, or starts the
 * next turn once nothing runs.
 */
export function QueuedMessages({ queued, canSendNow, busy, onSendNow, onRemove }: {
  queued: QueuedMessage[]
  /** Whether a message can go now: the agent takes one while it works, or nothing runs. */
  canSendNow: (item: QueuedMessage) => boolean
  busy?: boolean
  onSendNow: (item: QueuedMessage) => void
  onRemove: (item: QueuedMessage) => void
}) {
  const palette = usePalette()
  if (!queued.length) return null
  return (
    <View accessibilityLabel="Queued messages" style={styles.list}>
      {queued.map((item, index) => (
        <View key={item.id} style={[styles.item, { backgroundColor: palette.surface, borderColor: palette.line }]}>
          <View style={styles.body}>
            <Text style={[type.caption, { color: palette.muted }]}>{index === 0 && !item.held ? 'Next, when the agent finishes' : 'Queued'}</Text>
            <Text numberOfLines={3} style={[type.small, { color: palette.ink }]}>{item.text}</Text>
            {!!item.attachments?.length && <Text style={[type.caption, { color: palette.muted }]}>{item.attachments.map(attachment => attachment.label).join(', ')}</Text>}
            {!!item.held && <Text style={[type.caption, { color: palette.warning }]}>{item.held}</Text>}
          </View>
          {canSendNow(item) && (
            <Pressable accessibilityRole="button" accessibilityLabel="Send now" disabled={busy} onPress={() => onSendNow(item)} hitSlop={6}
              style={({ pressed }) => [styles.button, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
              <Text style={[type.small, { color: busy ? palette.muted : palette.accent, fontWeight: '600' }]}>Send now</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" accessibilityLabel="Remove from the queue" disabled={busy} onPress={() => onRemove(item)} hitSlop={8} style={styles.remove}>
            <Icon name="close" size={15} color={palette.muted} />
          </Pressable>
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  list: { gap: 6 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, paddingLeft: 12, paddingRight: 6, paddingVertical: 8 },
  body: { flex: 1, gap: 2 },
  button: { paddingHorizontal: 8, paddingVertical: 6, borderRadius: 10 },
  remove: { padding: 6 },
})
