import { Linking, ScrollView, StyleSheet, Text } from 'react-native'
import type { AlertChoices } from '@shared/remote/alerts.ts'
import { changeAlertSettings, useAlertSettings } from '../remote/alertSettings'
import { useAlerts, type Delivery } from '../remote/alerts'
import { useComputers } from '../remote/connection'
import { activity } from '../remote/lookout'
import { Group, Row, SwitchRow } from '../ui/List'
import { type, usePalette } from '../ui/theme'

const KINDS: Array<{ kind: keyof AlertChoices; label: string }> = [
  { kind: 'waiting', label: 'An agent needs you' },
  { kind: 'finished', label: 'An agent finishes' },
  { kind: 'failed', label: 'An agent can’t finish' },
]
const DELIVERY: Record<Delivery, { value: string; detail?: string }> = {
  ready: { value: 'Ready' },
  relay: { value: 'Unavailable', detail: 'It isn’t connected to a relay that can send them. Check that it is signed in to your Ambio account.' },
  old: { value: 'Update needed', detail: 'Update Ambio on this computer.' },
  insecure: { value: 'Pair again', detail: 'This pairing is from before end-to-end encryption.' },
}

/** What this phone says while Ambio is closed: notifications, and the Live Activity. */
export default function NotificationSettings() {
  const settings = useAlertSettings()
  const { permission, deliveries, problem, turnOn } = useAlerts()
  const { computers } = useComputers()
  const palette = usePalette()
  if (!settings) return null
  const on = !!settings.on && permission === 'granted'
  const blocked = permission === 'denied'
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Group footer={blocked ? 'Notifications are off for Ambio in iPhone Settings.'
        : 'Only this iPhone can read what they say. Your relay and Apple see that one was sent, and whether an agent needs you, finished or couldn’t finish.'}>
        {blocked
          ? <Row label="Open iPhone Settings" last onPress={() => { void Linking.openSettings() }} />
          : <SwitchRow label="Notifications" value={on} last={!on} onChange={next => { if (next) void turnOn(); else changeAlertSettings({ on: false }) }} />}
        {on && KINDS.map(({ kind, label }, index) => (
          <SwitchRow key={kind} label={label} value={settings.choices[kind]} last={index === KINDS.length - 1}
            onChange={next => changeAlertSettings({ choices: { ...settings.choices, [kind]: next } })} />
        ))}
      </Group>
      {on && !!problem && <Text accessibilityRole="alert" style={[type.small, styles.problem, { color: palette.danger }]}>{problem}</Text>}

      {on && <Group title="Computers">
        {computers.map(({ paired, state }, index) => {
          const delivery = deliveries[paired.host.id]
          const shown = delivery ? DELIVERY[delivery] : { value: state.status.kind === 'online' ? 'Checking' : 'Not connected' }
          return <Row key={paired.host.id} label={paired.host.name} value={shown.value} detail={shown.detail}
            tone={delivery === 'ready' ? palette.success : undefined} last={index === computers.length - 1} />
        })}
      </Group>}

      {!!activity && <Group title="Dynamic Island and Lock Screen"
        footer="Starts when you send a message or open a conversation that is working. One conversation is followed at a time.">
        <SwitchRow label="Follow work automatically" value={settings.follow} onChange={follow => changeAlertSettings({ follow })} />
        <SwitchRow label="Show titles and questions" detail="Anyone who can see your screen can read them." value={settings.previews} last
          onChange={previews => changeAlertSettings({ previews })} />
      </Group>}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 24, paddingBottom: 48 },
  problem: { paddingHorizontal: 16, marginTop: -14 },
})
