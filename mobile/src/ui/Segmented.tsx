import { Pressable, StyleSheet, Text, View } from 'react-native'
import { usePalette } from './theme'

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  const palette = usePalette()
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.group, { borderColor: palette.line }]}>
      {options.map(option => {
        const selected = option.value === value
        return (
          <Pressable key={option.value} accessibilityRole="radio" accessibilityState={{ selected }} onPress={() => onChange(option.value)}
            style={[styles.option, { backgroundColor: selected ? palette.accent : palette.surface }]}>
            <Text style={{ color: selected ? palette.onAccent : palette.ink, fontWeight: selected ? '600' : '400' }}>{option.label}</Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  group: { flexDirection: 'row', borderWidth: 1, borderRadius: 10, overflow: 'hidden' },
  option: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
})
