import { useEffect, useState } from 'react'
import { router } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { parseTeamState, type TeamStateView, type TeamTaskView } from '@shared/remote/teams.ts'
import { delegationLive, delegationMark, delegationSentence, delegationWords } from '@shared/teamTasks.ts'
import { useConnection, useConversation, useHostParam, useRead, useRequest } from '../remote/connection'
import { AgentMark } from './Artwork'
import { AttentionCard } from './AttentionCard'
import { Icon } from './Icon'
import { usePalette } from './theme'

/**
 * What the team of a conversation was handed (docs/AGENT_TEAMS_PLAN.md §8).
 * Asked again every few seconds while the lead or a task works, and when a
 * turn ends.
 */
export function useTeam(workspaceId: string | undefined, conversationId: string | undefined, ended: number, working: boolean): TeamStateView | undefined {
  const [round, setRound] = useState(0)
  const enabled = !!workspaceId && !!conversationId
  const read = useRead<unknown>('team.state', { workspaceId, conversationId }, `${workspaceId}:${conversationId}:${ended}:${round}`, enabled)
  const team = (enabled && read.data !== undefined && parseTeamState(read.data)) || undefined
  const follow = !!team && (working || team.tasks.some(delegationLive))
  useEffect(() => {
    if (!follow) return
    const timer = setTimeout(() => setRound(value => value + 1), 5000)
    return () => clearTimeout(timer)
  }, [follow, round])
  return team
}

/** The time, kept current while a task works. */
export function useTaskClock(live: boolean) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  return now
}

/** Opens a task's own conversation. */
export function useOpenTask(workspaceId: string) {
  const hostParam = useHostParam()
  return (task: TeamTaskView) => {
    if (task.conversationId) router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { ...hostParam, workspaceId, conversationId: task.conversationId } })
  }
}

/** One task, after the turn that handed it out. It opens the task's own conversation, and never moves. */
export function TeamTaskLine({ task, workspaceId }: { task: TeamTaskView; workspaceId: string }) {
  const palette = usePalette()
  const open = useOpenTask(workspaceId)
  const mark = delegationMark(task)
  const now = useTaskClock(mark === 'working')
  const words = delegationWords(task, now)
  const gold = mark === 'needs-you' || mark === 'out-of-usage'
  return <View style={styles.task}>
    <Pressable accessibilityRole="button" disabled={!task.conversationId} accessibilityLabel={`${task.title}, ${task.role}, ${delegationSentence(task, now)}. Open it`}
      onPress={() => open(task)} style={({ pressed }) => [styles.line, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
      <AgentMark client={task.client ?? ''} size={20} />
      <View style={styles.words}>
        <Text numberOfLines={1} style={[styles.title, { color: palette.ink }]}>{task.title || task.role}</Text>
        <Text numberOfLines={1} style={{ fontSize: 13, color: gold ? palette.warning : mark === 'failed' ? palette.danger : palette.muted }}>
          {[task.role, mark === 'needs-you' ? 'needs you' : words].filter(Boolean).join(', ')}
        </Text>
      </View>
      {mark === 'done' ? <Icon name="check" color={palette.success} size={16} />
        : (mark === 'working' || mark === 'needs-you') && <View style={[styles.dot, { backgroundColor: gold ? palette.warning : palette.accent }]} />}
    </Pressable>
    {!task.conversationId && mark === 'failed' && !!task.summary && <Text style={{ color: palette.muted, fontSize: 14 }}>{task.summary}</Text>}
    {mark === 'needs-you' && task.conversationId && <TaskRequests workspaceId={workspaceId} conversationId={task.conversationId} />}
  </View>
}

/** What a task waits on the person for, answered in the lead's conversation. */
function TaskRequests({ workspaceId, conversationId }: { workspaceId: string; conversationId: string }) {
  const { paired, status } = useConnection()
  const { state, stale } = useConversation(workspaceId, conversationId)
  const { run, busy, error } = useRequest()
  const palette = usePalette()
  const asks = state?.attention.filter(item => item.kind === 'permission' || item.kind === 'question') ?? []
  return <>
    {asks.map(attention => <AttentionCard key={attention.id} attention={attention} busy={busy} canAnswer={!!paired?.grants.approve && status.kind === 'online' && !stale}
      onDecide={allow => { void run('decide', { conversationId, attentionId: attention.id, allow, ...(attention.requestHash ? { requestHash: attention.requestHash } : {}) }) }}
      onAnswer={answers => { void run('answer', { conversationId, attentionId: attention.id, answers }) }} />)}
    {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
  </>
}

const styles = StyleSheet.create({
  task: { gap: 10 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 54, paddingLeft: 11, paddingRight: 12, paddingVertical: 6, borderRadius: 14 },
  words: { flex: 1, minWidth: 0, gap: 1 },
  title: { fontSize: 15, fontWeight: '600', letterSpacing: -0.2 },
  dot: { width: 8, height: 8, borderRadius: 4 },
})
