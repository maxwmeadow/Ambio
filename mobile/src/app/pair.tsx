import { useRef, useState, type ReactNode } from 'react'
import { Redirect, router } from 'expo-router'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native'
import { isHostedRelay } from '@shared/remote/accounts.ts'
import { isRelayRoute, parsePairingUrl } from '@shared/remote/protocol.ts'
import { setWithoutAccount, useAmbioAccount } from '../remote/ambioAccount'
import { useConnection } from '../remote/connection'
import { Button } from '../ui/Button'
import { type, usePalette } from '../ui/theme'

const signInInstead = () => { void setWithoutAccount(false).then(() => router.replace('/welcome')) }

/**
 * Connects a computer, step by step: the account (or none), what to do in
 * Ambio on the computer, then scanning its pairing code.
 */
export default function Pair() {
  const { pair } = useConnection()
  const { signedIn, status, withoutAccount } = useAmbioAccount()
  const palette = usePalette()
  const [permission, requestPermission] = useCameraPermissions()
  const [scanning, setScanning] = useState(false)
  const [pairing, setPairing] = useState(false)
  const [error, setError] = useState<{ text: string; signIn?: boolean }>()
  const handled = useRef(false)

  const scanned = async (data: string) => {
    if (handled.current) return
    const link = parsePairingUrl(data)
    if (!link) { setError({ text: 'That is not an Ambio pairing code. Scan the code in Settings, Devices on your computer.' }); return }
    // Only Ambio's relay reaches this computer, and it needs this phone signed in.
    if (!signedIn && link.routes.length > 0 && link.routes.every(route => isRelayRoute(route) && isHostedRelay(route))) {
      setError({ text: 'This computer connects through Ambio\'s relay. Sign in on this phone with the same account first.', signIn: true })
      return
    }
    handled.current = true
    setPairing(true)
    setError(undefined)
    try {
      await pair(link)
      router.replace('/')
    } catch (failure) {
      const text = failure instanceof Error ? failure.message : String(failure)
      setError({ text, signIn: !signedIn && /sign in/i.test(text) })
      handled.current = false
    } finally {
      setPairing(false)
    }
  }

  // Neither signed in nor set up without an account: sign in first.
  if (!signedIn && !withoutAccount) return <Redirect href="/welcome" />
  const email = status?.user.email
  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <Step n={1} done title={signedIn ? 'Signed in' : 'Without an account'}>
        {signedIn
          ? <Text style={[type.small, { color: palette.muted }]}>{email ? `As ${email}.` : 'Your phone can use Ambio\'s relay.'}</Text>
          : (
            <Text style={[type.small, { color: palette.muted }]}>
              Your phone reaches the computer over Tailscale or your own relay.{' '}
              <Text style={{ color: palette.accent }} onPress={signInInstead} accessibilityRole="link">Sign in instead</Text>
            </Text>
          )}
      </Step>
      <Step n={2} title="On your computer">
        <Text style={[type.small, { color: palette.muted }]}>
          {signedIn
            ? 'Open Ambio and go to Settings, Devices. Sign in to the same account, choose Connect this computer, then Show pairing code.'
            : 'Open Ambio and go to Settings, Devices, Other ways to connect. Choose Tailscale or your own relay, then Show pairing code. For Tailscale, turn it on on this phone too.'}
        </Text>
      </Step>
      <Step n={3} title="Scan the pairing code" last>
        {!scanning ? <Button label="Scan the code" onPress={() => { setScanning(true); if (!permission?.granted) void requestPermission() }} />
          : !permission ? <ActivityIndicator />
          : !permission.granted ? (
            <View style={styles.gap}>
              <Text style={[type.small, { color: palette.muted }]}>Ambio needs the camera to read the code.</Text>
              <Button label="Allow the camera" onPress={() => { void requestPermission() }} />
            </View>
          ) : (
            <View style={[styles.camera, { borderColor: palette.line }]}>
              <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={pairing ? undefined : result => { void scanned(result.data) }} />
            </View>
          )}
        {pairing && <View style={styles.row}><ActivityIndicator /><Text style={{ color: palette.ink }}>Connecting…</Text></View>}
        {!!error && (
          <View style={styles.gap}>
            <Text accessibilityRole="alert" style={[type.small, { color: palette.danger }]}>{error.text}</Text>
            {error.signIn && <Button label="Sign in on this phone" kind="secondary" onPress={signInInstead} />}
          </View>
        )}
      </Step>
    </ScrollView>
  )
}

function Step({ n, title, done, last, children }: { n: number; title: string; done?: boolean; last?: boolean; children: ReactNode }) {
  const palette = usePalette()
  return (
    <View style={styles.step}>
      <View style={styles.rail}>
        <View style={[styles.marker, done ? { backgroundColor: palette.accent } : { borderColor: palette.accent, borderWidth: 1.5 }]}>
          <Text style={[styles.number, { color: done ? palette.onAccent : palette.accent }]}>{done ? '✓' : n}</Text>
        </View>
        {!last && <View style={[styles.line, { backgroundColor: palette.line }]} />}
      </View>
      <View style={styles.body}>
        <Text style={[type.heading, { color: palette.ink }]}>{title}</Text>
        {children}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { padding: 24, paddingBottom: 48 },
  step: { flexDirection: 'row', gap: 14 },
  rail: { alignItems: 'center', width: 28 },
  marker: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  number: { fontSize: 14, fontWeight: '700' },
  line: { width: 1.5, flex: 1, marginVertical: 6 },
  body: { flex: 1, gap: 8, paddingBottom: 28, paddingTop: 3 },
  gap: { gap: 10 },
  camera: { aspectRatio: 1, borderRadius: 16, overflow: 'hidden', borderWidth: 1 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
})
