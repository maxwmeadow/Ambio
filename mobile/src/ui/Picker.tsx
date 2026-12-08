import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { type, usePalette } from './theme'

export interface PickerOption<T extends string> { value: T; label: string; detail?: string }

/** A sheet of choices from the bottom of the screen: one is chosen, and choosing closes it. */
export function Picker<T extends string>({ title, open, value, options, onChoose, onClose }: {
  title: string
  open: boolean
  value: T | undefined
  options: PickerOption<T>[]
  onChoose: (value: T) => void
  onClose: () => void
}) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" style={styles.scrim} onPress={onClose} />
      <View style={[styles.sheet, { backgroundColor: palette.raised, paddingBottom: insets.bottom + 12 }]}>
        <View style={[styles.grip, { backgroundColor: palette.line }]} />
        <Text accessibilityRole="header" style={[type.heading, styles.title, { color: palette.ink }]}>{title}</Text>
        <ScrollView>
          {options.map(option => {
            const selected = option.value === value
            return (
              <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ selected }} onPress={() => { onChoose(option.value); onClose() }}
                style={({ pressed }) => [styles.option, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
                <View style={styles.text}>
                  <Text style={[type.body, { color: palette.ink, fontWeight: selected ? '600' : '400' }]}>{option.label}</Text>
                  {!!option.detail && <Text style={[type.small, { color: palette.muted }]}>{option.detail}</Text>}
                </View>
                {selected && <Text style={{ color: palette.accent, fontSize: 18 }}>✓</Text>}
              </Pressable>
            )
          })}
        </ScrollView>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { maxHeight: '70%', borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingTop: 8 },
  grip: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 8 },
  title: { paddingHorizontal: 20, paddingVertical: 8 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 12 },
  text: { flex: 1, gap: 2 },
})
