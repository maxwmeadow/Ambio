import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { parseBackgroundTasks, type BackgroundTask } from '@shared/backgroundTasks.ts'
import { elapsed } from '@shared/turnPresentation.ts'
import { useRead } from '../remote/connection'
import { type, usePalette } from './theme'

/**
 * What the conversation's agent runs in the background, one quiet row each,
 * gone when it ends. Asked again every few seconds while the agent works or a
 * task runs, and when a turn ends.
 */
export function BackgroundTasks({ workspaceId, conversationId, ended, working, canStop, busy, onStop }: {
  workspaceId: string
  conversationId: string
  /** When the last turn ended: what it left running is known then. */
  ended: number
  working: boolean
  canStop: boolean
  busy?: boolean
  onStop: (task: BackgroundTask) => void
}) {
  const palette = usePalette()
  const [tick, setTick] = useState(0)
  const read = useRead<unknown>('task.list', { workspaceId, conversationId }, `${workspaceId}:${conversationId}:${ended}:${tick}`)
  const tasks = parseBackgroundTasks(read.data)
  const follow = working || tasks.length > 0
  useEffect(() => {
    if (!follow) return
    const timer = setTimeout(() => setTick(value => value + 1), 5000)
    return () => clearTimeout(timer)
  }, [follow, tick])
  if (!tasks.length) return null
  return (
    <View accessibilityLabel="Background tasks">
      {tasks.map(task => (
        <View key={task.id} style={[styles.row, { borderColor: palette.line }]}>
          <Text numberOfLines={1} style={[type.small, styles.title, { color: palette.ink, fontWeight: '600' }]}>{task.title}</Text>
          <Text style={[type.caption, { color: palette.muted }]}>{elapsed(Date.now() - task.startedAt)}</Text>
          {canStop && (task.stop === 'task' || !working) && (
            <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${task.title}`} disabled={busy} hitSlop={8} onPress={() => onStop(task)}>
              <Text style={[type.small, { color: busy ? palette.muted : palette.danger, fontWeight: '600' }]}>Stop</Text>
            </Pressable>
          )}
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { flex: 1 },
})
