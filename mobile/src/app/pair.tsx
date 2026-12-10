import { useRef, useState } from 'react'
import { router } from 'expo-router'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native'
import { parsePairingUrl } from '@shared/remote/protocol.ts'
import { useConnection } from '../remote/connection'
import { Button } from '../ui/Button'
import { usePalette } from '../ui/theme'

/** Scans the QR code from Settings, Devices on the computer and pairs with it. */
export default function Pair() {
  const { pair } = useConnection()
  const palette = usePalette()
  const [permission, requestPermission] = useCameraPermissions()
  const [pairing, setPairing] = useState(false)
  const [error, setError] = useState('')
  const handled = useRef(false)

  const scanned = async (data: string) => {
    if (handled.current) return
    const link = parsePairingUrl(data)
    if (!link) { setError('That is not an Ambio pairing code.'); return }
    handled.current = true
    setPairing(true)
    setError('')
    try {
      await pair(link)
      router.replace('/')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
      handled.current = false
    } finally {
      setPairing(false)
    }
  }

  return (
    <View style={styles.screen}>
      <Text style={[styles.text, { color: palette.ink }]}>
        On your computer, open Ambio's Settings, Devices, turn on remote access and choose Show pairing code. The phone reaches it through the computer's relay, or over Tailscale when both are on it.
      </Text>
      {!permission ? <ActivityIndicator />
        : !permission.granted ? (
          <View style={styles.gap}>
            <Text style={{ color: palette.muted }}>Ambio needs the camera to read the pairing code.</Text>
            <Button label="Allow the camera" onPress={() => { void requestPermission() }} />
          </View>
        ) : (
          <View style={[styles.camera, { borderColor: palette.line }]}>
            <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={pairing ? undefined : result => { void scanned(result.data) }} />
          </View>
        )}
      {pairing && <View style={styles.row}><ActivityIndicator /><Text style={{ color: palette.ink }}>Pairing…</Text></View>}
      {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 20, gap: 16 },
  text: { fontSize: 15, lineHeight: 21 },
  gap: { gap: 12 },
  camera: { aspectRatio: 1, borderRadius: 16, overflow: 'hidden', borderWidth: 1 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
})
