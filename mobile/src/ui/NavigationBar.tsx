import { useEffect, useRef, useState } from 'react'
import { router } from 'expo-router'
import { Animated, Easing, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon, type IconName } from './Icon'
import { usePalette } from './theme'

export interface MenuAction { label: string; icon: IconName; onPress: () => void }

function NavigationButton({ more, open, onPress }: { more?: boolean; open?: boolean; onPress: () => void }) {
  const palette = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={more ? 'Conversation actions' : 'Back'} accessibilityState={more ? { expanded: !!open } : undefined}
      onPress={onPress} style={styles.target}>
      {({ pressed }) => (
        <View style={[styles.control, { backgroundColor: pressed || open ? palette.accentSoft : palette.surface }]}>
          <Icon name={more ? 'more' : 'back'} size={more ? 19 : 17} color={palette.accent} />
        </View>
      )}
    </Pressable>
  )
}

/** A small menu that drops from the ⋯ button, over the screen, and closes on any tap outside it. */
function ActionMenu({ open, actions, onClose }: { open: boolean; actions: MenuAction[]; onClose: () => void }) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const shown = useRef(new Animated.Value(0)).current
  const [visible, setVisible] = useState(open)
  // iOS shows one modal at a time: what was picked runs once the menu has gone.
  const chosen = useRef<MenuAction>(undefined)
  useEffect(() => {
    if (open) {
      setVisible(true)
      Animated.spring(shown, { toValue: 1, useNativeDriver: true, speed: 26, bounciness: 4 }).start()
    } else if (visible) {
      Animated.timing(shown, { toValue: 0, duration: 120, easing: Easing.in(Easing.quad), useNativeDriver: true }).start(() => setVisible(false))
    }
  }, [open])
  const run = () => { const action = chosen.current; chosen.current = undefined; action?.onPress() }
  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={onClose} onDismiss={run}>
      <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
      <Animated.View accessibilityViewIsModal accessibilityRole="menu"
        style={[styles.menu, {
          top: insets.top + 48, backgroundColor: palette.raised, borderColor: palette.line, opacity: shown,
          transform: [{ translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }, { scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }],
        }]}>
        {actions.map((action, index) => (
          <Pressable key={action.label} accessibilityRole="menuitem" onPress={() => {
            chosen.current = action
            onClose()
            if (Platform.OS !== 'ios') run()
          }}
            style={({ pressed }) => [styles.item, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line }, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
            <Text style={[styles.itemLabel, { color: palette.ink }]}>{action.label}</Text>
            <Icon name={action.icon} color={palette.accent} size={17} />
          </Pressable>
        ))}
      </Animated.View>
    </Modal>
  )
}

export function NavigationBar({ title, subtitle, actions, back = true }: {
  title: string; subtitle?: string; actions?: MenuAction[]; back?: boolean
}) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const [menu, setMenu] = useState(false)
  return (
    <View style={[styles.bar, { paddingTop: insets.top, backgroundColor: actions ? palette.chat : palette.background }]}>
      {back ? <NavigationButton onPress={() => router.canGoBack() ? router.back() : router.replace('/')} /> : <View style={styles.target} />}
      <View accessibilityRole="header" style={styles.title}>
        <Text numberOfLines={1} style={[styles.name, { color: palette.ink }]}>{title}</Text>
        {!!subtitle && <Text numberOfLines={1} style={[styles.subtitle, { color: palette.muted }]}>{subtitle}</Text>}
      </View>
      {actions?.length ? <NavigationButton more open={menu} onPress={() => setMenu(true)} /> : <View style={styles.target} />}
      {!!actions?.length && <ActionMenu open={menu} actions={actions} onClose={() => setMenu(false)} />}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  target: { width: 44, height: 52, alignItems: 'center', justifyContent: 'center' },
  control: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, alignItems: 'center', gap: 1, paddingVertical: 5 },
  name: { fontSize: 16, fontWeight: '600', letterSpacing: -0.3 },
  subtitle: { fontSize: 12 },
  menu: { position: 'absolute', right: 14, width: 236, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden',
    shadowColor: '#000000', shadowOpacity: 0.28, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, elevation: 12 },
  item: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16, minHeight: 48 },
  itemLabel: { fontSize: 16, letterSpacing: -0.2 },
})
