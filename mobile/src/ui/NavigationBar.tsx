import { router } from 'expo-router'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Icon } from './Icon'
import { usePalette } from './theme'

function NavigationButton({ more, onPress }: { more?: boolean; onPress: () => void }) {
  const palette = usePalette()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={more ? 'Conversation actions' : 'Back'}
      onPress={onPress} style={styles.target}>
      {({ pressed }) => (
        <View style={[styles.control, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
          <Icon name={more ? 'more' : 'back'} size={more ? 19 : 17} color={palette.accent} />
        </View>
      )}
    </Pressable>
  )
}

export function NavigationBar({ title, subtitle, onMore, back = true }: {
  title: string; subtitle?: string; onMore?: () => void; back?: boolean
}) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  return (
    <View style={[styles.bar, { paddingTop: insets.top, backgroundColor: onMore ? palette.chat : palette.background }]}>
      {back ? <NavigationButton onPress={() => router.canGoBack() ? router.back() : router.replace('/')} /> : <View style={styles.target} />}
      <View accessibilityRole="header" style={styles.title}>
        <Text numberOfLines={1} style={[styles.name, { color: palette.ink }]}>{title}</Text>
        {!!subtitle && <Text numberOfLines={1} style={[styles.subtitle, { color: palette.muted }]}>{subtitle}</Text>}
      </View>
      {onMore ? <NavigationButton more onPress={onMore} /> : <View style={styles.target} />}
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
})
