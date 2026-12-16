import { useEffect, useRef, useState } from 'react'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { ActivityIndicator, Animated, Easing, Linking, Modal, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions, type GestureResponderEvent } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon, type IconName } from './Icon'
import { type, usePalette } from './theme'

function Control({ icon, label, onPress }: { icon: IconName; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8}
      style={({ pressed }) => [styles.control, { opacity: pressed ? 0.7 : 1 }]}>
      <Icon name={icon} color="#ffffff" size={20} />
    </Pressable>
  )
}

/**
 * The camera in a sheet over the conversation, as a messaging app does it:
 * the chat stays in view above, and a photo taken joins the message at once.
 */
export function CameraSheet({ open, onClose, onPhoto }: { open: boolean; onClose: () => void; onPhoto: (uri: string) => void }) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const { height } = useWindowDimensions()
  const [permission, requestPermission] = useCameraPermissions()
  const camera = useRef<CameraView>(null)
  const [facing, setFacing] = useState<'back' | 'front'>('back')
  const [ready, setReady] = useState(false)
  const [taking, setTaking] = useState(false)
  const flash = useRef(new Animated.Value(0)).current
  // Zoom as expo-camera takes it: 0 is the main lens at 1×, 1 the most the camera can do.
  const [zoom, setZoom] = useState(0)
  const zoomRef = useRef(0)
  zoomRef.current = zoom
  const pinch = useRef<{ distance: number; zoom: number }>(undefined)
  const spread = (event: GestureResponderEvent) => {
    const [a, b] = event.nativeEvent.touches
    return Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY)
  }
  const pinching = useRef(PanResponder.create({
    onStartShouldSetPanResponder: event => event.nativeEvent.touches.length === 2,
    onMoveShouldSetPanResponder: event => event.nativeEvent.touches.length === 2,
    onPanResponderGrant: event => { if (event.nativeEvent.touches.length === 2) pinch.current = { distance: spread(event), zoom: zoomRef.current } },
    onPanResponderMove: event => {
      if (event.nativeEvent.touches.length !== 2) return
      if (!pinch.current) { pinch.current = { distance: spread(event), zoom: zoomRef.current }; return }
      // The camera zooms exponentially, so the spread's ratio, not its difference, moves it.
      const next = pinch.current.zoom + Math.log(spread(event) / pinch.current.distance) * 0.22
      setZoom(Math.min(1, Math.max(0, next)))
    },
    onPanResponderRelease: () => { pinch.current = undefined },
    onPanResponderTerminate: () => { pinch.current = undefined },
  })).current

  useEffect(() => {
    if (!open) { setReady(false); setTaking(false); setZoom(0); return }
    if (permission && !permission.granted && permission.canAskAgain) void requestPermission()
  }, [open, permission, requestPermission])

  const take = async () => {
    if (!camera.current || !ready || taking) return
    setTaking(true)
    flash.setValue(1)
    Animated.timing(flash, { toValue: 0, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: true }).start()
    try {
      const photo = await camera.current.takePictureAsync({ quality: 0.8 })
      if (photo?.uri) { onPhoto(photo.uri); onClose() }
    } finally {
      setTaking(false)
    }
  }

  const denied = !!permission && !permission.granted && !permission.canAskAgain
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable accessible={false} style={styles.scrim} onPress={onClose} />
        <View accessibilityViewIsModal style={[styles.sheet, { height: Math.min(height * 0.62, 620), marginBottom: Math.max(insets.bottom, 10) }]}>
          {permission?.granted ? (
            <>
              <CameraView ref={camera} style={StyleSheet.absoluteFill} facing={facing} zoom={zoom} onCameraReady={() => setReady(true)} />
              <View accessibilityHint="Pinch to zoom" style={StyleSheet.absoluteFill} {...pinching.panHandlers} />
            </>
          ) : (
            <View style={styles.center}>
              {denied ? <>
                <Text style={[type.heading, styles.ask]}>Ambio may not use the camera</Text>
                <Text style={[type.small, styles.askDetail]}>Allow it in Settings to take a photo here.</Text>
                <Pressable accessibilityRole="button" onPress={() => { void Linking.openSettings() }}
                  style={({ pressed }) => [styles.settings, { backgroundColor: palette.accent, opacity: pressed ? 0.8 : 1 }]}>
                  <Text style={[type.heading, { color: palette.onAccent }]}>Open Settings</Text>
                </Pressable>
              </> : <ActivityIndicator color="#ffffff" />}
            </View>
          )}
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: '#ffffff', opacity: flash }]} />
          <View style={[styles.grip]} />
          {zoom > 0.005 && <Pressable accessibilityRole="button" accessibilityLabel="Zoom back out" onPress={() => setZoom(0)}
            style={({ pressed }) => [styles.zoom, { opacity: pressed ? 0.7 : 1 }]}>
            <Text style={styles.zoomText}>1×</Text>
          </Pressable>}
          <View style={styles.controls}>
            <Control icon="down" label="Close the camera" onPress={onClose} />
            <Pressable accessibilityRole="button" accessibilityLabel="Take photo" disabled={!ready || taking} onPress={() => { void take() }}
              style={({ pressed }) => [styles.shutter, { opacity: !ready ? 0.5 : 1, transform: [{ scale: pressed ? 0.92 : 1 }] }]}>
              <View style={styles.shutterFill} />
            </Pressable>
            <Control icon="flip" label={facing === 'back' ? 'Use the front camera' : 'Use the back camera'}
              onPress={() => { setZoom(0); setFacing(current => current === 'back' ? 'front' : 'back') }} />
          </View>
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end' },
  scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(7,17,14,0.42)' },
  sheet: { marginHorizontal: 10, borderRadius: 34, overflow: 'hidden', backgroundColor: '#050807' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 8 },
  ask: { color: '#ffffff', textAlign: 'center' },
  askDetail: { color: '#c9d4cf', textAlign: 'center' },
  settings: { marginTop: 10, borderRadius: 22, paddingHorizontal: 20, height: 44, justifyContent: 'center' },
  grip: { position: 'absolute', top: 8, alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.7)' },
  controls: { position: 'absolute', left: 0, right: 0, bottom: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 26 },
  control: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,26,24,0.62)' },
  zoom: { position: 'absolute', bottom: 116, alignSelf: 'center', minWidth: 44, height: 32, borderRadius: 16, paddingHorizontal: 12,
    alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(20,26,24,0.62)' },
  zoomText: { color: '#ffe08a', fontSize: 14, fontWeight: '700' },
  shutter: { width: 76, height: 76, borderRadius: 38, borderWidth: 4, borderColor: 'rgba(255,255,255,0.85)', alignItems: 'center', justifyContent: 'center' },
  shutterFill: { width: 60, height: 60, borderRadius: 30, backgroundColor: '#ffffff' },
})
