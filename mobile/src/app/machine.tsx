import type { ReactNode } from 'react'
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { CAPABILITY_LIMITS, ROUTES } from '@shared/remote/routes.ts'
import { clientLabel } from '@shared/agentDelivery.ts'
import { ago } from '@shared/remote/inbox.ts'
import { isRelayRoute } from '@shared/remote/protocol.ts'
import { USAGE_WARNING_PERCENT, type ClientUsage, type UsageWindow } from '@shared/agentUsage.ts'
import type { ResumeEntry } from '@shared/agentResume.ts'
import { ComputerScope, useComputers, useConnection, useHostParam, useRead } from '../remote/connection'
import { Button } from '../ui/Button'
import { connectionWord } from '../ui/MachineStatus'
import { type, usePalette } from '../ui/theme'

function Section({ title, children }: { title: string; children: ReactNode }) {
  const palette = usePalette()
  return (
    <View style={styles.section}>
      <Text style={[type.caption, { color: palette.muted }]}>{title}</Text>
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.line }]}>{children}</View>
    </View>
  )
}

function Row({ label, value, tone, onPress }: { label: string; value?: string; tone?: string; onPress?: () => void }) {
  const palette = usePalette()
  const Box = onPress ? Pressable : View
  return (
    <Box accessibilityRole={onPress ? 'button' : undefined} onPress={onPress} style={[styles.row, { borderColor: palette.line }]}>
      <Text style={[type.body, { color: palette.ink, flex: 1 }]}>{label}</Text>
      {!!value && <Text style={[type.small, { color: tone ?? palette.muted }]}>{value}</Text>}
    </Box>
  )
}

const time = (iso: string) => { const at = new Date(iso); return Number.isNaN(at.getTime()) ? undefined : at.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) }

/** "40% used, resets Fri 3:40 PM". */
const windowWords = (window: UsageWindow) => {
  const resets = (window.resetsAt && time(window.resetsAt)) || window.resetsText
  return `${Math.round(window.usedPercent)}% used${resets ? `, resets ${resets}` : ''}`
}

/** When a waiting conversation continues. */
const waitingWords = (entry: ResumeEntry) => entry.state === 'gave-up' ? 'No reset in a day'
  : entry.state === 'off' ? 'Continue it by hand'
  : entry.resetAt && time(entry.resetAt) ? `Continues ${time(entry.resetAt)}` : 'Continues when it resets'

/**
 * The paired computer (plan §9.3, Machine): whether the phone reaches it, the
 * projects and agents it may use there, the agents' usage and the
 * conversations waiting for it to reset, what it may do, and forgetting it;
 * then the other computers this phone is paired with, to switch to, and pairing another.
 * What the phone may do is changed on the computer, in Settings, Devices.
 */
function MachineScreen() {
  const hostParam = useHostParam()
  const { computers: links } = useComputers()
  const { paired, status, forget, computers } = useConnection()
  const palette = usePalette()
  const usage = useRead<ClientUsage[]>('usage.read', {}, 'usage', !!paired)
  const waiting = useRead<ResumeEntry[]>('resume.list', {}, 'resume', !!paired)
  if (!paired) return null
  const grants = paired.grants
  const limit = CAPABILITY_LIMITS.find(item => item.value === grants.ceiling)
  const { word, live } = connectionWord(status)
  const route = status.kind === 'online' ? status.route.replace(/^wss?:\/\//, '') : undefined
  const relayed = status.kind === 'online' && isRelayRoute(status.route)
  const may = [
    ['Follow conversations', true],
    ['Start and stop agents', grants.converse],
    ['Answer requests and questions', grants.approve],
    ['Commit, push and finish worktrees', grants.git],
  ] as const

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <Text style={[type.title, { color: palette.ink }]}>{paired.host.name}</Text>
        <Text style={[type.small, { color: live ? palette.success : palette.warning }]}>
          {word}{route ? (relayed ? ' through the relay, encrypted end to end' : ` directly, ${route}`) : !live && paired.lastSeen ? `, last connected ${ago(paired.lastSeen, Date.now())}` : ''}
        </Text>
      </View>

      <Section title="Projects">
        {grants.projects.length
          ? grants.projects.map(project => <Row key={project.id} label={project.name} />)
          : <Row label="No projects" value="Choose some on the computer" />}
      </Section>

      <Section title="Agents">
        {ROUTES.map(route => <Row key={route.client} label={clientLabel(route.client)} value={route.canSteer ? 'Follow, stop, answer' : 'Follow, stop'} />)}
      </Section>

      {(usage.loading && !usage.data) ? null : (
        <Section title="Usage">
          {(usage.data ?? []).filter(item => item.state !== 'none').length
            ? (usage.data ?? []).filter(item => item.state !== 'none').flatMap(item => item.windows.length
              ? item.windows.map(window => <Row key={`${item.hostId}:${window.label}`} label={`${item.label}, ${window.label}`} value={windowWords(window)}
                tone={window.usedPercent >= USAGE_WARNING_PERCENT ? palette.warning : undefined} />)
              : [<Row key={item.hostId} label={item.label} value={item.state === 'error' ? 'Could not read' : 'See the computer'} />])
            : <Row label="No usage to show" value={usage.error ? 'Could not read' : undefined} />}
        </Section>
      )}

      {!!waiting.data?.length && (
        <Section title="Waiting for usage">
          {waiting.data.map(entry => (
            <Row key={entry.id} label={`${entry.clientLabel ?? clientLabel(entry.client)}, ${grants.projects.find(project => project.id === entry.workspaceId)?.name ?? 'a project'}`}
              value={waitingWords(entry)} tone={entry.state === 'scheduled' ? undefined : palette.warning}
              // A team's lead or task is followed on the computer.
              onPress={entry.kind === 'cli' || entry.kind === 'chat' ? () => router.push({ pathname: '/conversation/[workspaceId]/[conversationId]', params: { ...hostParam, workspaceId: entry.workspaceId, conversationId: entry.threadId } }) : undefined} />
          ))}
        </Section>
      )}

      <Section title="This phone may">
        {may.map(([label, allowed]) => <Row key={label} label={label} value={allowed ? 'Yes' : 'No'} tone={allowed ? palette.success : palette.muted} />)}
        <View style={[styles.row, styles.limit, { borderColor: palette.line }]}>
          <Text style={[type.body, { color: palette.ink }]}>Most an agent it starts may do: {limit?.label ?? grants.ceiling}</Text>
          {!!limit && <Text style={[type.small, { color: palette.muted }]}>{limit.detail}</Text>}
        </View>
      </Section>
      <Text style={[type.small, { color: palette.muted }]}>Change what this phone may do on the computer, in Settings, Devices.</Text>

      <Section title={computers.length > 1 ? 'Other computers' : 'Computers'}>
        {links.filter(item => item.paired.host.id !== paired.host.id).map(({ paired: item, state }) => (
          <Row key={item.host.id} label={item.host.name}
            value={state.status.kind === 'online' ? 'Connected' : item.lastSeen ? `Last connected ${ago(item.lastSeen, Date.now())}` : 'Not connected yet'}
            onPress={() => router.push({ pathname: '/machine', params: { host: item.host.id } })} />
        ))}
        <Row label="Pair another computer" value="Scan its code" onPress={() => router.push('/pair')} />
      </Section>

      {paired.routes.some(route => isRelayRoute(route)) && (
        <Section title="Away from home">
          <Row label="Relay account" value="Sign in, usage" onPress={() => router.push('/account')} />
        </Section>
      )}

      <Button label={`Forget ${paired.host.name}`} kind="danger" onPress={() => Alert.alert('Forget this computer?', 'You will need a new pairing code from the computer to connect again.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Forget', style: 'destructive', onPress: () => { void forget().then(() => router.dismissTo(computers.length > 1 ? '/' : '/pair')) } },
      ])} />
    </ScrollView>
  )
}

/** On the computer the route names (`host`), else the one used last. */
export default function Machine() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><MachineScreen /></ComputerScope>
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 18, paddingBottom: 48 },
  hero: { gap: 4 },
  section: { gap: 8 },
  card: { borderWidth: 1, borderRadius: 14, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  limit: { flexDirection: 'column', alignItems: 'flex-start', gap: 4, borderBottomWidth: 0 },
})
