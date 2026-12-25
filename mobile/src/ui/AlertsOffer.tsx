import { StyleSheet, Text, View } from 'react-native'
import { changeAlertSettings, useAlertSettings } from '../remote/alertSettings'
import { useAlerts } from '../remote/alerts'
import { Button } from './Button'
import { type, usePalette } from './theme'

/** Offered once, and only when a computer can deliver them. */
export function AlertsOffer() {
  const settings = useAlertSettings()
  const { permission, deliveries, turnOn } = useAlerts()
  const palette = usePalette()
  if (!settings || settings.on !== undefined || !permission || permission === 'denied' || !Object.values(deliveries).includes('ready')) return null
  return (
    <View style={[styles.card, { backgroundColor: palette.surface }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: palette.ink }]}>Know when an agent needs you</Text>
      <Text style={[type.small, { color: palette.muted }]}>Get a notification when an agent asks something or finishes. Only this iPhone can read it.</Text>
      <View style={styles.buttons}>
        <Button label="Turn on" onPress={() => { void turnOn() }} />
        <Button label="Not now" kind="secondary" onPress={() => changeAlertSettings({ on: false })} />
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, padding: 16, gap: 6, marginBottom: 6 },
  title: { fontSize: 17, fontWeight: '600' },
  buttons: { flexDirection: 'row', gap: 10, marginTop: 8 },
})
