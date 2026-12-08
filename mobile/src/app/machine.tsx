import type { ReactNode } from 'react'
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native'
import { router } from 'expo-router'
import { CAPABILITY_LIMITS, ROUTES } from '@shared/remote/routes.ts'
import { clientLabel } from '@shared/agentDelivery.ts'
import { useConnection } from '../remote/connection'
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

function Row({ label, value, tone }: { label: string; value?: string; tone?: string }) {
  const palette = usePalette()
  return (
    <View style={[styles.row, { borderColor: palette.line }]}>
      <Text style={[type.body, { color: palette.ink, flex: 1 }]}>{label}</Text>
      {!!value && <Text style={[type.small, { color: tone ?? palette.muted }]}>{value}</Text>}
    </View>
  )
}

/**
 * The paired computer (plan §9.3, Machine): whether the phone reaches it, the
 * projects and agents it may use there, what it may do, and forgetting it.
 * What the phone may do is changed on the computer, in Settings, Devices.
 */
export default function Machine() {
  const { paired, status, forget } = useConnection()
  const palette = usePalette()
  if (!paired) return null
  const grants = paired.grants
  const limit = CAPABILITY_LIMITS.find(item => item.value === grants.ceiling)
  const { word, live } = connectionWord(status)
  const route = status.kind === 'online' ? status.route.replace(/^wss?:\/\//, '') : undefined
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
        <Text style={[type.small, { color: live ? palette.success : palette.warning }]}>{word}{route ? ` over Tailscale, ${route}` : ''}</Text>
      </View>

      <Section title="Projects">
        {grants.projects.length
          ? grants.projects.map(project => <Row key={project.id} label={project.name} />)
          : <Row label="No projects" value="Choose some on the computer" />}
      </Section>

      <Section title="Agents">
        {ROUTES.map(route => <Row key={route.client} label={clientLabel(route.client)} value={route.canSteer ? 'Follow, stop, answer' : 'Follow, stop'} />)}
      </Section>

      <Section title="This phone may">
        {may.map(([label, allowed]) => <Row key={label} label={label} value={allowed ? 'Yes' : 'No'} tone={allowed ? palette.success : palette.muted} />)}
        <View style={[styles.row, styles.limit, { borderColor: palette.line }]}>
          <Text style={[type.body, { color: palette.ink }]}>Most an agent it starts may do: {limit?.label ?? grants.ceiling}</Text>
          {!!limit && <Text style={[type.small, { color: palette.muted }]}>{limit.detail}</Text>}
        </View>
      </Section>
      <Text style={[type.small, { color: palette.muted }]}>Change what this phone may do on the computer, in Settings, Devices.</Text>

      <Button label={`Forget ${paired.host.name}`} kind="danger" onPress={() => Alert.alert('Forget this computer?', 'You will need a new pairing code from the computer to connect again.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Forget', style: 'destructive', onPress: () => { void forget().then(() => router.replace('/pair')) } },
      ])} />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 18, paddingBottom: 48 },
  hero: { gap: 4 },
  section: { gap: 8 },
  card: { borderWidth: 1, borderRadius: 14, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  limit: { flexDirection: 'column', alignItems: 'flex-start', gap: 4, borderBottomWidth: 0 },
})
