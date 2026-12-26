import { useEffect, useState, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import Motion, { FadeIn, SlideInLeft } from 'react-native-reanimated'
import { parseBackgroundTasks, taskRunning, type BackgroundTask } from '@shared/backgroundTasks.ts'
import { elapsed } from '@shared/turnPresentation.ts'
import { delegationMark, delegationTime } from '@shared/teamTasks.ts'
import type { TeamTaskView } from '@shared/remote/teams.ts'
import { useRead } from '../remote/connection'
import { AgentMark } from './Artwork'
import { useOpenTask, useTaskClock } from './Team'
import { Icon } from './Icon'
import { Sheet } from './Picker'
import { tick } from './feedback'
import { mono, usePalette } from './theme'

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
 * Beside the agent while anything the conversation started is under way, as
 * on the computer: how much, and a sheet with the team's tasks, then what the
 * agent runs in the background, each with its own Stop. Gold when a task
 * needs the person. With nothing running it is not there at all.
 */
export function RunningNowButton({ workspaceId, conversationId, team, tasks, working, canStop, busy, onStop, onStopTeam }: {
  workspaceId: string
  conversationId: string
  /** The team's tasks under way. */
  team: TeamTaskView[]
  /** The background tasks still running. */
  tasks: BackgroundTask[]
  working: boolean
  canStop: boolean
  busy?: boolean
  onStop: (task: BackgroundTask) => void
  onStopTeam: (task: TeamTaskView) => void
}) {
  const palette = usePalette()
  const [open, setOpen] = useState(false)
  const openTask = useOpenTask(workspaceId)
  const now = useTaskClock(open && team.length > 0)
  const count = team.length + tasks.length
  useEffect(() => { if (!count) setOpen(false) }, [count])
  if (!count) return null
  const needsYou = team.some(task => delegationMark(task) === 'needs-you')
  const colour = needsYou ? palette.warning : palette.accent
  return <>
    <Motion.View entering={SlideInLeft.duration(190)}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Running now, ${count}${needsYou ? ', a team task needs you' : ''}`} onPress={() => { tick(); setOpen(true) }}
        style={({ pressed }) => [styles.button, { backgroundColor: needsYou ? palette.warningSurface : pressed ? palette.accentSoft : palette.surface }]}>
        <Icon name="live" color={colour} size={15} />
        <Text style={[styles.count, { color: colour }]}>{count}</Text>
      </Pressable>
    </Motion.View>
    <Sheet title="Running now" open={open} onClose={() => setOpen(false)}>
      {team.length > 0 && <Text accessibilityRole="header" style={[styles.part, { color: palette.muted }]}>Team</Text>}
      {team.map(task => {
        const mark = delegationMark(task)
        const doing = mark === 'needs-you' ? 'Needs you' : mark === 'out-of-usage' ? 'Out of usage' : [task.role, task.now].filter(Boolean).join(', ')
        return <RunningRow key={task.id} mark={<AgentMark client={task.client ?? ''} size={22} />} title={task.title || task.role} detail={doing} gold={mark !== 'working'}
          time={delegationTime(task, now)} busy={busy} onPress={task.conversationId ? () => { setOpen(false); openTask(task) } : undefined} onStop={canStop ? () => onStopTeam(task) : undefined} />
      })}
      {tasks.length > 0 && <Text accessibilityRole="header" style={[styles.part, { color: palette.muted }]}>Background tasks</Text>}
      {tasks.map(task => <TaskRow key={task.id} workspaceId={workspaceId} conversationId={conversationId} task={task}
        canStop={canStop && (task.stop === 'task' || !working)} busy={busy} onStop={() => onStop(task)} />)}
    </Sheet>
  </>
}

/** One thing under way: what it is, how it goes, how long, and its Stop. */
function RunningRow({ mark, title, detail, gold, time, expanded, busy, onPress, onStop }: {
  mark: ReactNode; title: string; detail?: string; gold?: boolean; time: string; expanded?: boolean; busy?: boolean; onPress?: () => void; onStop?: () => void
}) {
  const palette = usePalette()
  return <View style={styles.row}>
    <Pressable accessibilityRole="button" accessibilityState={expanded === undefined ? undefined : { expanded }} accessibilityLabel={[title, detail, time].filter(Boolean).join(', ')}
      disabled={!onPress} onPress={onPress} style={({ pressed }) => [styles.open, { opacity: pressed ? 0.6 : 1 }]}>
      {mark}
      <View style={styles.words}>
        <Text numberOfLines={1} style={[styles.title, { color: palette.ink }]}>{title}</Text>
        {!!detail && <Text numberOfLines={1} style={{ fontSize: 13.5, color: gold ? palette.warning : palette.muted }}>{detail}</Text>}
      </View>
      <Text style={{ fontSize: 13, color: palette.muted }}>{time}</Text>
    </Pressable>
    {onStop && <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${title}`} disabled={busy} onPress={onStop} style={styles.stop}>
      <View style={[styles.stopMark, { backgroundColor: palette.surface }]}><Icon name="stop" color={busy ? palette.muted : palette.danger} size={14} /></View>
    </Pressable>}
  </View>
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
  return <View>
    <RunningRow mark={<Icon name="code" color={palette.muted} size={20} />} title={task.title} detail={open ? undefined : task.detail} time={elapsed(Date.now() - task.startedAt)}
      expanded={open} busy={busy} onPress={() => { tick(); setOpen(value => !value) }} onStop={canStop ? onStop : undefined} />
    {open && <Motion.View entering={FadeIn.duration(160)} style={[styles.output, { backgroundColor: palette.surface }]}>
      <ScrollView horizontal>
        <Text selectable style={[styles.code, { color: text ? palette.ink : palette.muted }]}>{text || (output.loading ? 'Reading…' : 'Nothing printed yet.')}</Text>
      </ScrollView>
    </Motion.View>}
  </View>
}

const styles = StyleSheet.create({
  button: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 44, borderRadius: 22, paddingHorizontal: 9 },
  count: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  part: { fontSize: 13.5, fontWeight: '600', marginTop: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 62 },
  open: { flex: 1, minWidth: 0, minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 12 },
  words: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 16, fontWeight: '600', letterSpacing: -0.2 },
  stop: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  stopMark: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  output: { borderRadius: 12, padding: 10, maxHeight: 260 },
  code: { fontFamily: mono, fontSize: 12, lineHeight: 18 },
})
