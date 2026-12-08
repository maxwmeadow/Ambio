import type { ReactNode } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { type, usePalette } from './theme'

export interface PickerOption<T extends string> { value: T; label: string; detail?: string; badge?: string }

/** A sheet from the bottom of the screen; tapping outside closes it. */
export function Sheet({ title, note, open, onClose, children }: { title: string; note?: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close" style={styles.scrim} onPress={onClose} />
      <View style={[styles.sheet, { backgroundColor: palette.raised, paddingBottom: insets.bottom + 12 }]}>
        <View style={[styles.grip, { backgroundColor: palette.line }]} />
        <Text accessibilityRole="header" style={[type.heading, styles.title, { color: palette.ink }]}>{title}</Text>
        {!!note && <Text style={[type.small, styles.note, { color: palette.warning }]}>{note}</Text>}
        <ScrollView>{children}</ScrollView>
      </View>
    </Modal>
  )
}

/** A heading inside a sheet, for a group of options. */
export function SheetSection({ label, detail }: { label: string; detail?: string }) {
  const palette = usePalette()
  return (
    <View style={styles.section}>
      <Text style={[type.caption, { color: palette.muted }]}>{label}</Text>
      {!!detail && <Text style={[type.small, { color: palette.faint }]}>{detail}</Text>}
    </View>
  )
}

/** One choice in a sheet, checked when it is the current one. */
export function SheetOption({ label, detail, badge, selected, onPress }: { label: string; detail?: string; badge?: string; selected?: boolean; onPress: () => void }) {
  const palette = usePalette()
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected: !!selected }} onPress={onPress}
      style={({ pressed }) => [styles.option, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
      <View style={styles.text}>
        <Text style={[type.body, { color: palette.ink, fontWeight: selected ? '600' : '400' }]}>
          {label}{!!badge && <Text style={{ color: palette.accent, fontSize: 13, fontWeight: '600' }}>{`   ${badge}`}</Text>}
        </Text>
        {!!detail && <Text style={[type.small, { color: palette.muted }]}>{detail}</Text>}
      </View>
      {selected && <Text style={{ color: palette.accent, fontSize: 18 }}>✓</Text>}
    </Pressable>
  )
}

/** A sheet of choices: one is chosen, and choosing closes it. */
export function Picker<T extends string>({ title, note, open, value, options, onChoose, onClose }: {
  title: string
  note?: string
  open: boolean
  value: T | undefined
  options: PickerOption<T>[]
  onChoose: (value: T) => void
  onClose: () => void
}) {
  return (
    <Sheet title={title} note={note} open={open} onClose={onClose}>
      {options.map(option => (
        <SheetOption key={option.value} label={option.label} detail={option.detail} badge={option.badge} selected={option.value === value}
          onPress={() => { onChoose(option.value); onClose() }} />
      ))}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { maxHeight: '75%', borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingTop: 8 },
  grip: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, marginBottom: 8 },
  title: { paddingHorizontal: 20, paddingVertical: 8 },
  note: { paddingHorizontal: 20, paddingBottom: 8 },
  section: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 4, gap: 2 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 12 },
  text: { flex: 1, gap: 2 },
})
