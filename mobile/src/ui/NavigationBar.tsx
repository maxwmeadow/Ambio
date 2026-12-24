import { useEffect, useRef, useState, type ReactNode } from 'react'
import { router } from 'expo-router'
import { Animated, Easing, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon, type IconName } from './Icon'
import { usePalette } from './theme'

export interface MenuAction { label: string; icon: IconName; onPress: () => void }

const buttons = {
  back: { label: 'Back', size: 17 },
  folder: { label: 'Explore project', size: 17 },
  more: { label: 'Conversation actions', size: 19 },
}

function NavigationButton({ icon, open, onPress }: { icon: keyof typeof buttons; open?: boolean; onPress: () => void }) {
  const palette = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={buttons[icon].label} accessibilityState={icon === 'more' ? { expanded: !!open } : undefined}
      onPress={onPress} style={styles.target}>
      {({ pressed }) => (
        <View style={[styles.control, { backgroundColor: pressed || open ? palette.accentSoft : palette.surface }]}>
          <Icon name={icon} size={buttons[icon].size} color={palette.accent} />
        </View>
      )}
    </Pressable>
  )
}

export interface MenuAnchor { top: number; bottom: number; touch: number; edge: 'left' | 'right' }

/** Prefer the edge of the message. For a reply taller than the screen,
 * stay near the finger on whichever side has room. */
function menuPosition(anchor: MenuAnchor, size: number, start: number, end: number) {
  const below = anchor.bottom + 8
  const above = anchor.top - 8 - size
  const fitsBelow = below + size <= end
  if (above >= start && (!fitsBelow || anchor.touch > (start + end) / 2)) return { top: above, up: true }
  if (fitsBelow) return { top: below, up: false }
  const up = anchor.touch > (start + end) / 2
  const top = up ? anchor.touch - 18 - size : anchor.touch + 18
  return { top: Math.max(start, Math.min(end - size, top)), up }
}

/** A compact menu shared by navigation and individual messages. The caller
 * can safely open another iOS modal once onDismiss runs. */
export function ActionMenu({ actions, anchor, onDismiss }: {
  actions: MenuAction[]; anchor?: MenuAnchor; onDismiss: (choice?: MenuAction) => void
}) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const shown = useRef(new Animated.Value(0)).current
  const [visible, setVisible] = useState(true)
  const [measured, setMeasured] = useState(0)
  const chosen = useRef<MenuAction>(undefined)
  const closing = useRef(false)
  const start = insets.top + 8
  const end = height - insets.bottom - 8
  const maxHeight = end - (anchor ? start : insets.top + 48)
  const edge = anchor?.edge ?? 'right'
  const { top, up } = anchor ? menuPosition(anchor, measured || actions.length * 48, start, end) : { top: insets.top + 48, up: false }
  useEffect(() => {
    Animated.spring(shown, { toValue: 1, useNativeDriver: true, speed: 26, bounciness: 3 }).start()
  }, [shown])
  const finish = () => onDismiss(chosen.current)
  const close = (action?: MenuAction) => {
    if (closing.current) return
    closing.current = true
    chosen.current = action
    Animated.timing(shown, { toValue: 0, duration: 110, easing: Easing.in(Easing.quad), useNativeDriver: true }).start(() => {
      setVisible(false)
      if (Platform.OS !== 'ios') finish()
    })
  }
  return (
    <Modal visible={visible} transparent animationType="none" onRequestClose={() => close()} onDismiss={finish}>
      <Pressable accessible={false} style={[StyleSheet.absoluteFill, !!anchor && styles.scrim]} onPress={() => close()} />
      <Animated.View accessibilityViewIsModal accessibilityRole="menu" onAccessibilityEscape={() => close()}
        onLayout={event => setMeasured(event.nativeEvent.layout.height)}
        style={[styles.menu, {
          top, maxHeight, [edge]: (anchor ? 20 : 14) + insets[edge], width: Math.min(anchor ? 218 : 236, width - insets.left - insets.right - 40),
          backgroundColor: palette.raised, borderColor: palette.line, opacity: shown,
          transformOrigin: edge + (up ? ' bottom' : ' top'),
          transform: [{ scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
        }]}>
        <ScrollView bounces={false} keyboardShouldPersistTaps="always">
          {actions.map((action, index) => (
            <Pressable key={action.label} accessibilityRole="menuitem" onPress={() => close(action)}
              style={({ pressed }) => [styles.item, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.line }, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
              <Text style={[styles.itemLabel, { color: palette.ink }]}>{action.label}</Text>
              <Icon name={action.icon} color={palette.accent} size={17} />
            </Pressable>
          ))}
        </ScrollView>
      </Animated.View>
    </Modal>
  )
}

export function NavigationBar({ title, subtitle, parent, actions, onExplore, beside, back = true }: {
  /** The session that started this one, above its title. */
  parent?: { title: string; onPress: () => void }
  title: string; subtitle?: string; actions?: MenuAction[]; back?: boolean
  /** Opens the project's systems and files. */
  onExplore?: () => void
  /** Beside the actions button. */
  beside?: ReactNode
}) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const [menu, setMenu] = useState(false)
  return (
    <View style={[styles.bar, { paddingTop: insets.top, backgroundColor: actions ? palette.chat : palette.background }]}>
      {back ? <NavigationButton icon="back" onPress={() => router.canGoBack() ? router.back() : router.replace('/')} /> : <View style={styles.target} />}
      <View style={styles.title}>
        {parent && <Pressable accessibilityRole="button" accessibilityLabel={`Started by ${parent.title}. Open it`} hitSlop={8} onPress={parent.onPress}>
          <Text numberOfLines={1} style={[styles.subtitle, { color: palette.accent }]}>{parent.title}</Text>
        </Pressable>}
        <View accessibilityRole="header" style={styles.names}>
          <Text numberOfLines={1} style={[styles.name, { color: palette.ink }]}>{title}</Text>
          {!!subtitle && <Text numberOfLines={1} style={[styles.subtitle, { color: palette.muted }]}>{subtitle}</Text>}
        </View>
      </View>
      <View style={styles.controls}>
        {beside}
        {onExplore && <NavigationButton icon="folder" onPress={onExplore} />}
        {actions?.length ? <NavigationButton icon="more" open={menu} onPress={() => setMenu(true)} /> : !onExplore && <View style={styles.target} />}
      </View>
      {menu && !!actions?.length && <ActionMenu actions={actions} onDismiss={action => { setMenu(false); action?.onPress() }} />}
    </View>
  )
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  target: { width: 44, height: 52, alignItems: 'center', justifyContent: 'center' },
  control: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  controls: { flexDirection: 'row', alignItems: 'center' },
  title: { flex: 1, alignItems: 'center', gap: 1, paddingVertical: 5 },
  names: { alignItems: 'center', gap: 1, maxWidth: '100%' },
  name: { fontSize: 16, fontWeight: '600', letterSpacing: -0.3 },
  subtitle: { fontSize: 12 },
  scrim: { backgroundColor: '#0002' },
  menu: { position: 'absolute', borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden',
    shadowColor: '#000000', shadowOpacity: 0.28, shadowRadius: 24, shadowOffset: { width: 0, height: 10 }, elevation: 12 },
  item: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 16, minHeight: 48 },
  itemLabel: { flexShrink: 1, paddingVertical: 10, fontSize: 16, letterSpacing: -0.2 },
})
