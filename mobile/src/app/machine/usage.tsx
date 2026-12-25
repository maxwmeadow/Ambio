import { ScrollView, StyleSheet, Text } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { clientLabel } from '@shared/agentDelivery.ts'
import { USAGE_WARNING_PERCENT, type ClientUsage, type UsageWindow } from '@shared/agentUsage.ts'
import type { ResumeEntry } from '@shared/agentResume.ts'
import { ComputerScope, useConnection, useHostParam, useRead } from '../../remote/connection'
import { Group, Row } from '../../ui/List'
import { type, usePalette } from '../../ui/theme'

const time = (iso: string) => { const at = new Date(iso); return Number.isNaN(at.getTime()) ? undefined : at.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }

/** "Resets Fri 3:40 PM". */
const resetWords = (window: UsageWindow) => {
  const resets = (window.resetsAt && time(window.resetsAt)) || window.resetsText
  return resets ? `Resets ${resets}` : undefined
}

/** When a waiting conversation continues. */
const waitingWords = (entry: ResumeEntry) => entry.state === 'gave-up' ? 'No reset in a day'
  : entry.state === 'off' ? 'Continue it by hand'
  : entry.resetAt && time(entry.resetAt) ? `Continues ${time(entry.resetAt)}` : 'Continues when it resets'

/** The computer's agents' plan limits, and the conversations waiting for one to reset. */
function Usage() {
  const hostParam = useHostParam()
  const { paired } = useConnection()
  const palette = usePalette()
  const usage = useRead<ClientUsage[]>('usage.read', {}, 'usage', !!paired)
  const waiting = useRead<ResumeEntry[]>('resume.list', {}, 'resume', !!paired)
  if (!paired) return null
  const agents = (usage.data ?? []).filter(item => item.state !== 'none')
  return (
    <ScrollView contentContainerStyle={styles.content}>
      {agents.map(item => (
        <Group key={item.hostId} title={item.label}>
          {item.windows.length
            ? item.windows.map((window, index) => (
              <Row key={window.label} label={window.label} detail={resetWords(window)} value={`${Math.round(window.usedPercent)}%`}
                tone={window.usedPercent >= USAGE_WARNING_PERCENT ? palette.warning : undefined} last={index === item.windows.length - 1} />
            ))
            : item.text ? <Text selectable style={[type.small, styles.text, { color: palette.ink }]}>{item.text}</Text>
            : <Row label={item.state === 'error' ? 'Could not read its usage' : 'See it on the computer'} last />}
        </Group>
      ))}
      {!!waiting.data?.length && (
        <Group title="Waiting for a reset">
          {waiting.data.map((entry, index) => (
            <Row key={entry.id} label={`${entry.clientLabel ?? clientLabel(entry.client)}, ${paired.grants.projects.find(project => project.id === entry.workspaceId)?.name ?? 'a project'}`}
              detail={waitingWords(entry)} last={index === waiting.data!.length - 1}
              // A team's lead or task is followed on the computer.
              onPress={entry.kind === 'cli' || entry.kind === 'chat' ? () => router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { ...hostParam, workspaceId: entry.workspaceId, conversationId: entry.threadId } }) : undefined} />
          ))}
        </Group>
      )}
      {!agents.length && !waiting.data?.length && (
        <Group><Row label={usage.error ? 'Could not read usage' : 'No usage to show'} last /></Group>
      )}
    </ScrollView>
  )
}

export default function MachineUsage() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><Usage /></ComputerScope>
}

const styles = StyleSheet.create({ content: { padding: 16, gap: 24, paddingBottom: 48 }, text: { paddingHorizontal: 16, paddingVertical: 12 } })
