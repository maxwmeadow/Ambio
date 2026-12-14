import { Pressable, StyleSheet, Text } from 'react-native'
import { usePalette } from './theme'

export function Button({ label, onPress, kind = 'primary', disabled, accessibilityLabel }: {
  label: string
  onPress: () => void
  kind?: 'primary' | 'secondary' | 'danger'
  disabled?: boolean
  accessibilityLabel?: string
}) {
  const palette = usePalette()
  const background = kind === 'primary' ? palette.accent : kind === 'danger' ? palette.dangerSurface : palette.surface
  const color = kind === 'primary' ? palette.onAccent : kind === 'danger' ? palette.danger : palette.ink
  return (
    <Pressable
      accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label} accessibilityState={{ disabled: !!disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, { backgroundColor: background, borderColor: kind === 'secondary' ? palette.line : background, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }]}>
      <Text style={[styles.label, { color }]}>{label}</Text>
    </Pressable>
  )
}

const styles = StyleSheet.create({
  button: { minHeight: 44, paddingHorizontal: 16, borderRadius: 24, paddingVertical: 9, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  label: { textAlign: 'center', fontSize: 16, fontWeight: '600' },
})
