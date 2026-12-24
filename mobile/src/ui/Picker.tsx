import { useState, type ReactNode, type Ref } from 'react'
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type PressableProps, type ScrollViewInstance, type StyleProp, type ViewStyle } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { AgentMark } from './Artwork'
import { Icon, type IconName } from './Icon'
import { type, usePalette } from './theme'

export interface PickerOption<T extends string> { value: T; label: string; detail?: string; badge?: string; icon?: IconName }

/** A sheet from the bottom of the screen; tapping outside closes it. */
export function Sheet({ title, bare, subtitle, note, open, onClose, onDismiss, controls, fixedHeight, footer, listKey, listRef, children }: {
  title: string; subtitle?: string; note?: string; open: boolean; onClose: () => void
  /** Only the content: the title is read out, not shown, and the grip closes the sheet. */
  bare?: boolean
  /** The sheet has gone (iOS): only then can another screen, such as a system picker, be shown. */
  onDismiss?: () => void
  controls?: ReactNode; children: ReactNode
  fixedHeight?: number; footer?: ReactNode; listKey?: string; listRef?: Ref<ScrollViewInstance>
}) {
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose} onDismiss={onDismiss}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Pressable accessible={false} style={styles.scrim} onPress={onClose} />
        <View accessibilityViewIsModal onAccessibilityEscape={onClose} accessibilityLabel={bare ? title : undefined} style={[styles.sheet, fixedHeight ? { height: fixedHeight } : undefined, { backgroundColor: palette.raised, paddingBottom: Math.max(insets.bottom, 16) }]}>
          {bare ? <Pressable accessibilityRole="button" accessibilityLabel={`Close ${title}`} onPress={onClose} hitSlop={16}><View style={[styles.grip, { backgroundColor: palette.line }]} /></Pressable>
            : <View style={[styles.grip, { backgroundColor: palette.line }]} />}
          {!bare && <View style={styles.header}>
            <View style={styles.text}>
              <Text accessibilityRole="header" style={[styles.title, { color: palette.ink }]}>{title}</Text>
              {!!subtitle && <Text style={[type.small, { color: palette.muted }]}>{subtitle}</Text>}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose}
              style={({ pressed }) => [styles.close, { backgroundColor: pressed ? palette.accentSoft : palette.surface }]}>
              <Icon name="close" color={palette.ink} size={16} />
            </Pressable>
          </View>}
          {!!note && <Text style={[type.small, styles.note, { color: palette.muted, backgroundColor: palette.surface }]}>{note}</Text>}
          {controls}
          <ScrollView ref={listRef} key={listKey} style={fixedHeight ? { flex: 1 } : styles.scroll} contentContainerStyle={styles.options}
            keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            {children}
          </ScrollView>
          {footer}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

export function SheetSearch({ label, value, onChange, autoFocus }: { label: string; value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  const palette = usePalette()
  return (
    <View style={[styles.search, { backgroundColor: palette.surface, borderColor: palette.line }]}>
      <Icon name="search" color={palette.muted} size={16} />
      <TextInput autoFocus={autoFocus} accessibilityLabel={label} placeholder={label} placeholderTextColor={palette.faint}
        value={value} onChangeText={onChange} autoCorrect={false} returnKeyType="search"
        style={[styles.searchInput, { color: palette.ink }]} />
      {!!value && <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onChange('')}
        hitSlop={10} style={styles.clear}>
        <Icon name="close" color={palette.muted} size={13} />
      </Pressable>}
    </View>
  )
}

/** A tappable row in a sheet. Its highlight is rounded and reaches past the content, which stays in line with the title. */
export function SheetRow({ line, trailing, onLayout, style, children, ...press }: Omit<PressableProps, 'style' | 'children'> & {
  /** A line under the row, up to the next one. */
  line?: boolean
  /** A control of its own at the right, such as Edit. */
  trailing?: ReactNode
  style?: StyleProp<ViewStyle>; children: ReactNode
}) {
  const palette = usePalette()
  return (
    <View onLayout={onLayout} style={styles.shell}>
      <Pressable {...press} style={({ pressed }) => [style, styles.highlight, !!trailing && { paddingRight: 60 }, { backgroundColor: pressed ? palette.accentSoft : 'transparent' }]}>
        {children}
      </Pressable>
      {!!trailing && <View style={styles.trailing}>{trailing}</View>}
      {line && <View style={[styles.rule, { backgroundColor: palette.line }]} />}
    </View>
  )
}

/** One choice in a sheet, checked when it is the current one. */
export function SheetOption({ label, detail, badge, icon, client, mark, selected, last, trailing, onSelectedLayout, onPress }: {
  label: string; detail?: string; badge?: string; icon?: IconName; client?: string; mark?: ReactNode; selected?: boolean
  /** Ends its list: no line under it. */
  last?: boolean
  trailing?: ReactNode
  onSelectedLayout?: (y: number) => void; onPress: () => void
}) {
  const palette = usePalette()
  return (
    <SheetRow accessibilityRole="radio" accessibilityState={{ selected: !!selected }} onPress={onPress} line={!last} trailing={trailing}
      onLayout={selected && onSelectedLayout ? event => onSelectedLayout(event.nativeEvent.layout.y) : undefined} style={styles.option}>
      {mark}
      {!!client && <AgentMark client={client} />}
      {!!icon && <View style={[styles.optionIcon, { backgroundColor: selected ? palette.raised : palette.accentSoft }]}>
        <Icon name={icon} color={palette.accent} />
      </View>}
      <View style={styles.text}>
        <Text style={[type.heading, { color: selected ? palette.accent : palette.ink }]}>{label}</Text>
        {!!detail && <Text style={[type.small, { color: palette.muted }]}>{detail}</Text>}
        {!!badge && <Text style={[styles.badge, { color: palette.accent }]}>{badge}</Text>}
      </View>
      {selected && <View style={[styles.check, { backgroundColor: palette.accent }]}>
        <Icon name="check" color={palette.onAccent} size={13} />
      </View>}
    </SheetRow>
  )
}

export function NoPickerMatches() {
  const palette = usePalette()
  return <Text style={[type.body, styles.empty, { color: palette.muted }]}>No matches</Text>
}

/** A sheet of choices: one is chosen, and choosing closes it. */
export function Picker<T extends string>({ title, note, open, value, options, searchLabel, onChoose, onClose }: {
  title: string
  note?: string
  open: boolean
  value: T | undefined
  options: PickerOption<T>[]
  searchLabel?: string
  onChoose: (value: T) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const searchable = !!searchLabel && options.length > 4
  const search = searchable ? query.trim().toLowerCase() : ''
  const visible = options.filter(option => option.label.toLowerCase().includes(search))
  const close = () => { setQuery(''); onClose() }
  return (
    <Sheet title={title} note={note} open={open} onClose={close}
      controls={searchable && searchLabel ? <SheetSearch label={searchLabel} value={query} onChange={setQuery} /> : undefined}>
      {visible.map(option => (
        <SheetOption key={option.value} label={option.label} detail={option.detail} badge={option.badge} icon={option.icon} selected={option.value === value}
          onPress={() => { onChoose(option.value); close() }} />
      ))}
      {!visible.length && <NoPickerMatches />}
    </Sheet>
  )
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(7,17,14,0.48)' },
  sheet: { width: '100%', maxWidth: 560, maxHeight: '84%', borderTopLeftRadius: 32, borderTopRightRadius: 32, paddingTop: 8 },
  grip: { alignSelf: 'center', width: 32, height: 4, borderRadius: 2, marginBottom: 14 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingBottom: 14 },
  title: { fontSize: 24, fontWeight: '700', letterSpacing: -0.6 },
  close: { borderRadius: 22, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  note: { padding: 12, borderRadius: 12, marginHorizontal: 16, marginBottom: 12 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 9, borderWidth: StyleSheet.hairlineWidth,
    marginHorizontal: 16, marginBottom: 12, borderRadius: 13, paddingHorizontal: 12 },
  searchInput: { flex: 1, minHeight: 44, fontSize: 16 },
  clear: { padding: 5 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  options: { paddingHorizontal: 20, gap: 0, paddingBottom: 4 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, minHeight: 50 },
  shell: { paddingVertical: 3 },
  highlight: { marginHorizontal: -12, paddingHorizontal: 12, borderRadius: 16 },
  trailing: { position: 'absolute', right: -8, top: 0, bottom: 0, justifyContent: 'center' },
  rule: { position: 'absolute', left: 0, right: 0, bottom: 0, height: StyleSheet.hairlineWidth },
  optionIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 3 },
  badge: { fontSize: 12, fontWeight: '600' },
  check: { width: 23, height: 23, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  empty: { paddingVertical: 16, textAlign: 'center' },
})
