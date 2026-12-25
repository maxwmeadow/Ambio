import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { CAPABILITY_LIMITS } from '@shared/remote/routes.ts'
import { ago } from '@shared/remote/inbox.ts'
import { reachWord, relayPaused } from '@shared/remote/client/reach.ts'
import { isRelayRoute } from '@shared/remote/protocol.ts'
import { USAGE_WARNING_PERCENT, type ClientUsage } from '@shared/agentUsage.ts'
import type { ResumeEntry } from '@shared/agentResume.ts'
import { ComputerScope, useComputers, useConnection, useRead } from '../../remote/connection'
import { useAlertSettings } from '../../remote/alertSettings'
import { useAlerts } from '../../remote/alerts'
import { useAmbioAccount } from '../../remote/ambioAccount'
import { Button } from '../../ui/Button'
import { Group, Row } from '../../ui/List'
import { type, usePalette } from '../../ui/theme'

/**
 * The paired computer (plan §9.3, Machine), short: whether the phone reaches
 * it, then one row each for its projects, its agents' usage and what this
 * phone may do there, which open their own screens; then the account, the
 * other computers and pairing another; forgetting it last.
 */
function MachineScreen() {
  const { computers: links } = useComputers()
  const { paired, status, reach, forget, computers } = useConnection()
  const { signedIn, status: account } = useAmbioAccount()
  const alertSettings = useAlertSettings()
  const { permission } = useAlerts()
  const palette = usePalette()
  const usage = useRead<ClientUsage[]>('usage.read', {}, 'usage', !!paired)
  const waiting = useRead<ResumeEntry[]>('resume.list', {}, 'resume', !!paired)
  if (!paired) return null
  const host = { host: paired.host.id }
  const grants = paired.grants
  const limit = CAPABILITY_LIMITS.find(item => item.value === grants.ceiling)
  const word = reachWord(reach)
  const live = reach.state === 'connected'
  const relayed = status.kind === 'online' && isRelayRoute(status.route)
  const resets = () => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) }
  const line = relayPaused(status) ? `Connected, relay paused until ${resets()}`
    : status.kind === 'online' && status.paused ? `Connected, relay paused after this turn`
    : live ? (relayed ? `${word} through the relay` : `${word} directly`)
    : paired.lastSeen ? `${word}, last connected ${ago(paired.lastSeen, Date.now())}` : word

  // The agent nearest its limit stands for all of them.
  const windows = (usage.data ?? []).flatMap(item => item.windows.map(window => ({ label: item.label, used: window.usedPercent })))
  const top = windows.reduce<{ label: string; used: number } | undefined>((most, item) => !most || item.used > most.used ? item : most, undefined)
  const showUsage = !!usage.data?.some(item => item.state !== 'none') || !!waiting.data?.length
  const others = links.filter(item => item.paired.host.id !== paired.host.id)
  const usesRelay = paired.routes.some(route => isRelayRoute(route))

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.hero}>
        <Text style={[type.title, { color: palette.ink }]} numberOfLines={1} adjustsFontSizeToFit>{paired.host.name}</Text>
        <Text style={[type.small, { color: live ? palette.success : palette.muted }]}>{line}</Text>
      </View>

      <Group>
        <Row label="Projects" value={String(grants.projects.length)} onPress={() => router.push({ pathname: '/machine/projects', params: host })} />
        {showUsage && (
          <Row label="Agent usage" value={waiting.data?.length ? `${waiting.data.length} waiting` : top ? `${top.label} ${Math.round(top.used)}%` : undefined}
            tone={top && top.used >= USAGE_WARNING_PERCENT ? palette.warning : undefined}
            onPress={() => router.push({ pathname: '/machine/usage', params: host })} />
        )}
        <Row label="This phone may" value={limit?.label ?? grants.ceiling} last onPress={() => router.push({ pathname: '/machine/permissions', params: host })} />
      </Group>

      <Group>
        {alertSettings && <Row label="Notifications" value={alertSettings.on && permission === 'granted' ? 'On' : 'Off'} onPress={() => router.push('/notifications')} />}
        {(usesRelay || signedIn) && <Row label="Ambio account" value={account?.user.email ?? 'Sign in'} onPress={() => router.push('/account')} />}
        {others.map(({ paired: item, state }) => (
          <Row key={item.host.id} label={item.host.name} value={reachWord(state.reach)}
            onPress={() => router.push({ pathname: '/machine', params: { host: item.host.id } })} />
        ))}
        <Row label="Pair another computer" last onPress={() => router.push('/pair')} />
      </Group>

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
  content: { padding: 16, gap: 24, paddingBottom: 48 },
  hero: { gap: 4, paddingHorizontal: 4 },
})
