import { useEffect, useState } from 'react'
import { router } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { TEAM_TASK_WORDS, parseTeamState, teamTaskActive, type TeamTaskView } from '@shared/remote/teams.ts'
import { useHostParam, useRead } from '../remote/connection'
import { type, usePalette } from './theme'

/**
 * The tasks a team conversation's lead handed out (docs/AGENT_TEAMS_PLAN.md
 * §8), one quiet row each: what it is, who does it, how it stands. A row
 * opens the task's own conversation, where a request it waits on is answered;
 * a task under way can be stopped. Asked again every few seconds while a task
 * works, and when a lead turn ends.
 */
export function TeamTasks({ workspaceId, conversationId, ended, canStop, busy, onStop }: {
  workspaceId: string
  conversationId: string
  /** When the lead's last turn ended: its results changed. */
  ended: number
  canStop: boolean
  busy?: boolean
  onStop: (task: TeamTaskView) => void
}) {
  const palette = usePalette()
  const hostParam = useHostParam()
  const [tick, setTick] = useState(0)
  const read = useRead<unknown>('team.state', { workspaceId, conversationId }, `${workspaceId}:${conversationId}:${ended}:${tick}`)
  const team = read.data === undefined ? undefined : parseTeamState(read.data)
  const active = !!team?.tasks.some(task => teamTaskActive(task.state))
  useEffect(() => {
    if (!active) return
    const timer = setTimeout(() => setTick(value => value + 1), 5000)
    return () => clearTimeout(timer)
  }, [active, tick])
  if (!team?.tasks.length) return null
  return (
    <View accessibilityLabel={`${team.name}'s tasks`} style={styles.list}>
      <Text style={[type.caption, { color: palette.muted }]}>{team.name}</Text>
      {team.tasks.map(task => {
        const running = teamTaskActive(task.state)
        const asks = (task.waiting ?? 0) > 0
        const word = asks ? 'Needs you' : TEAM_TASK_WORDS[task.state]
        const tone = asks ? palette.warning : task.state === 'failed' ? palette.danger : task.state === 'waiting-reset' ? palette.warning : running ? palette.accent : palette.muted
        return (
          <View key={task.id} style={[styles.row, { borderColor: palette.line }]}>
            <Pressable accessibilityRole="button" disabled={!task.conversationId}
              accessibilityLabel={`${task.title}, ${task.role}${task.who ? `, ${task.who}` : ''}, ${word}. Open the task`}
              onPress={() => task.conversationId && router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { ...hostParam, workspaceId, conversationId: task.conversationId } })}
              style={({ pressed }) => [styles.body, { opacity: pressed ? 0.6 : 1 }]}>
              <Text numberOfLines={1} style={[type.small, { color: palette.ink, fontWeight: '600' }]}>{task.title || task.role}</Text>
              <Text numberOfLines={1} style={[type.caption, { color: palette.muted }]}>{[task.role, task.who].filter(Boolean).join(', ')}</Text>
            </Pressable>
            <Text style={[type.caption, { color: tone, fontWeight: asks ? '600' : '400' }]}>{word}</Text>
            {running && canStop && (
              <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${task.title || task.role}`} disabled={busy} hitSlop={8} onPress={() => onStop(task)}>
                <Text style={[type.small, { color: busy ? palette.muted : palette.danger, fontWeight: '600' }]}>Stop</Text>
              </Pressable>
            )}
          </View>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  list: { gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  body: { flex: 1, gap: 1 },
})
