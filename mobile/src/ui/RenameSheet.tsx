import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Button } from './Button'
import { Sheet } from './Picker'
import { type, usePalette } from './theme'

/**
 * Names a conversation, for the phone and the desktop alike. Clearing the
 * name gives the conversation back the one its agent chose.
 */
export function RenameSheet({ open, title, busy, onRename, onClose }: {
  open: boolean
  title: string
  busy: boolean
  onRename: (title: string) => void
  onClose: () => void
}) {
  const palette = usePalette()
  const [name, setName] = useState(title)
  useEffect(() => { if (open) setName(title) }, [open, title])
  const save = () => { if (!busy) onRename(name.trim()) }
  const changed = name.trim() !== title.trim()
  return (
    <Sheet title="Rename" open={open} onClose={onClose}>
      <View style={styles.body}>
        <TextInput accessibilityLabel="Conversation name" value={name} onChangeText={setName} autoFocus selectTextOnFocus maxLength={120}
          placeholder="Name this conversation" placeholderTextColor={palette.faint} returnKeyType="done" onSubmitEditing={save}
          clearButtonMode="while-editing" style={[styles.input, { color: palette.ink, backgroundColor: palette.surface, borderColor: changed ? palette.accent : 'transparent' }]} />
        <Button label="Save" disabled={busy || !changed} onPress={save} />
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => onRename('')} hitSlop={6} style={({ pressed }) => [styles.reset, { opacity: pressed ? 0.6 : 1 }]}>
          <Text style={[type.small, { color: palette.accent, fontWeight: '600' }]}>Use the name the agent chose</Text>
        </Pressable>
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: 12, paddingBottom: 8 },
  reset: { alignSelf: 'center', paddingVertical: 6 },
  input: { minHeight: 52, borderRadius: 16, borderWidth: 1.5, paddingHorizontal: 16, fontSize: 17 },
})
