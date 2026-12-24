import { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Motion, { FadeIn, SlideInLeft } from 'react-native-reanimated'
import { parseBackgroundTasks, taskRunning, type BackgroundTask } from '@shared/backgroundTasks.ts'
import { elapsed } from '@shared/turnPresentation.ts'
import { useRead } from '../remote/connection'
import { Icon } from './Icon'
import { Sheet } from './Picker'
import { tick } from './feedback'
import { mono, type, usePalette } from './theme'

/**
 * The conversation's background tasks, running and ended, as the computer
 * lists them. Asked again every few seconds while the agent works or a task
 * runs, and when a turn ends.
 */
export function useBackgroundTasks(workspaceId: string | undefined, conversationId: string | undefined, ended: number, working: boolean): BackgroundTask[] {
  const [round, setRound] = useState(0)
  const enabled = !!workspaceId && !!conversationId
  const read = useRead<unknown>('task.list', { workspaceId, conversationId, all: true }, `${workspaceId}:${conversationId}:${ended}:${round}`, enabled)
  const tasks = enabled ? parseBackgroundTasks(read.data) : []
  const follow = enabled && (working || tasks.some(taskRunning))
  useEffect(() => {
    if (!follow) return
    const timer = setTimeout(() => setRound(value => value + 1), 5000)
    return () => clearTimeout(timer)
  }, [follow, round])
  return tasks
}

/** How a task ended, as the desktop's conversation says it. */
export const taskEndWords = (task: BackgroundTask) => task.state === 'stopped' ? `A background task was stopped: ${task.title}`
  : task.state === 'failed' ? `A background task failed: ${task.title}` : `A background task has finished: ${task.title}`

/**
 * Beside the agent while it runs something in the background, as on the
 * computer: how many, and a sheet with each task's output and its own Stop.
 * With nothing running it is not there at all.
 */
export function BackgroundTasksButton({ workspaceId, conversationId, tasks, working, canStop, busy, onStop }: {
  workspaceId: string
  conversationId: string
  /** The running ones. */
  tasks: BackgroundTask[]
  working: boolean
  canStop: boolean
  busy?: boolean
  onStop: (task: BackgroundTask) => void
}) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  const count = tasks.length
  useEffect(() => { if (!count) setOpen(false) }, [count])
  if (!count) return null
  const label = `Background tasks, ${count} running`
  return <>
    <Motion.View entering={SlideInLeft.duration(190)}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => { tick(); setOpen(true) }}
        style={({ pressed }) => [styles.button, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
        <Icon name="live" color={palette.accent} size={15} />
        <Text style={[styles.count, { color: palette.accent }]}>{count}</Text>
      </Pressable>
    </Motion.View>
    <Sheet title="Background tasks" open={open} onClose={() => setOpen(false)}>
      {tasks.map(task => <TaskRow key={task.id} workspaceId={workspaceId} conversationId={conversationId} task={task}
        canStop={canStop && (task.stop === 'task' || !working)} busy={busy} onStop={() => onStop(task)} />)}
    </Sheet>
  </>
}

function TaskRow({ workspaceId, conversationId, task, canStop, busy, onStop }: {
  workspaceId: string; conversationId: string; task: BackgroundTask; canStop: boolean; busy?: boolean; onStop: () => void
}) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  const [round, setRound] = useState(0)
  const output = useRead<{ output?: string }>('task.output', { workspaceId, conversationId, taskId: task.id }, `${task.id}:${round}`, open)
  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => setRound(value => value + 1), 3000)
    return () => clearTimeout(timer)
  }, [open, round])
  const text = output.data?.output?.trim() || task.detail
  return <View style={[styles.task, { borderColor: palette.line }]}>
    <View style={styles.head}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} accessibilityLabel={task.title} style={styles.title}
        onPress={() => { tick(); setOpen(value => !value) }}>
        <Icon name={open ? 'down' : 'next'} color={palette.muted} size={12} />
        <Text numberOfLines={1} style={[type.small, { flex: 1, color: palette.ink, fontWeight: '600' }]}>{task.title}</Text>
      </Pressable>
      <Text style={[type.caption, { color: palette.muted }]}>{elapsed(Date.now() - task.startedAt)}</Text>
      {canStop && (
        <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${task.title}`} disabled={busy} hitSlop={8} onPress={onStop}>
          <Text style={[type.small, { color: busy ? palette.muted : palette.danger, fontWeight: '600' }]}>Stop</Text>
        </Pressable>
      )}
    </View>
    {open && <Motion.View entering={FadeIn.duration(160)} style={[styles.output, { backgroundColor: palette.surface }]}>
      <ScrollView horizontal>
        <Text selectable style={[styles.code, { color: text ? palette.ink : palette.muted }]}>{text || (output.loading ? 'Reading…' : 'Nothing printed yet.')}</Text>
      </ScrollView>
    </Motion.View>}
  </View>
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 44, borderRadius: 22, paddingHorizontal: 13 },
  count: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  task: { paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, gap: 6 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  title: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 },
  output: { borderRadius: 12, padding: 10, maxHeight: 260 },
  code: { fontFamily: mono, fontSize: 12, lineHeight: 18 },
})
