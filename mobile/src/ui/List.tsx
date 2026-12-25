import type { ReactNode } from 'react'
import { Platform, Pressable, StyleSheet, Switch, Text, View } from 'react-native'
import { Icon } from './Icon'
import { type, usePalette } from './theme'

/** A grouped list, as iOS Settings shows one: rows in one rounded card. */
export function Group({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
  const palette = usePalette()
  return (
    <View style={styles.group}>
      {!!title && <Text accessibilityRole="header" style={[styles.title, { color: palette.muted }]}>{title}</Text>}
      <View style={[styles.card, { backgroundColor: palette.surface }]}>{children}</View>
      {!!footer && <Text style={[type.small, styles.footer, { color: palette.muted }]}>{footer}</Text>}
    </View>
  )
}

/** One row: a label, an optional value at the right, and a chevron when it opens something. */
export function Row({ label, detail, value, tone, onPress, last, destructive }: {
  label: string
  /** A second line under the label. */
  detail?: string
  value?: string
  tone?: string
  onPress?: () => void
  last?: boolean
  destructive?: boolean
}) {
  const palette = usePalette()
  const body = (
    <>
      <View style={styles.text}>
        <Text numberOfLines={1} style={[type.body, { color: destructive ? palette.danger : palette.ink }]}>{label}</Text>
        {!!detail && <Text style={[type.small, { color: palette.muted }]}>{detail}</Text>}
      </View>
      {!!value && <Text numberOfLines={1} ellipsizeMode="middle" style={[type.body, styles.value, { color: tone ?? palette.muted }]}>{value}</Text>}
      {onPress && !destructive && <Icon name="next" color={palette.faint} size={14} />}
    </>
  )
  const line = last ? null : <View style={[styles.rule, { backgroundColor: palette.line }]} />
  if (!onPress) return <View><View style={styles.row}>{body}</View>{line}</View>
  return (
    <View>
      <Pressable accessibilityRole="button" accessibilityLabel={value ? `${label}, ${value}` : label} onPress={onPress}
        style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>{body}</Pressable>
      {line}
    </View>
  )
}

/** A row that is on or off. */
export function SwitchRow({ label, detail, value, onChange, last }: {
  label: string
  detail?: string
  value: boolean
  onChange: (value: boolean) => void
  last?: boolean
}) {
  const palette = usePalette()
  return (
    <View>
      <View style={styles.row}>
        <View style={styles.text}>
          <Text style={[type.body, { color: palette.ink }]}>{label}</Text>
          {!!detail && <Text style={[type.small, { color: palette.muted }]}>{detail}</Text>}
        </View>
        <Switch accessibilityLabel={label} accessibilityHint={detail} value={value} onValueChange={onChange} trackColor={{ true: palette.accent, false: palette.line }}
          thumbColor={Platform.OS === 'android' ? (value ? palette.onAccent : palette.raised) : undefined} ios_backgroundColor={palette.line} />
      </View>
      {!last && <View style={[styles.rule, { backgroundColor: palette.line }]} />}
    </View>
  )
}

const styles = StyleSheet.create({
  group: { gap: 7 },
  title: { fontSize: 13, fontWeight: '600', paddingHorizontal: 16 },
  footer: { paddingHorizontal: 16 },
  card: { borderRadius: 16, overflow: 'hidden' },
  row: { minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 11 },
  text: { flex: 1, gap: 2 },
  value: { maxWidth: '55%' },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
})
