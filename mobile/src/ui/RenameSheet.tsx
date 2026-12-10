import { useEffect, useState } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'
import { Button } from './Button'
import { Sheet } from './Picker'
import { usePalette } from './theme'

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
  return (
    <Sheet title="Rename conversation" open={open} onClose={onClose}>
      <View style={styles.body}>
        <TextInput accessibilityLabel="Conversation name" value={name} onChangeText={setName} autoFocus maxLength={120}
          placeholder="Name this conversation" placeholderTextColor={palette.faint} returnKeyType="done" onSubmitEditing={save}
          clearButtonMode="while-editing" style={[styles.input, { color: palette.ink, backgroundColor: palette.surface, borderColor: palette.line }]} />
        <Button label="Save" disabled={busy || name.trim() === title.trim()} onPress={save} />
        <Button label="Use the agent's name" kind="secondary" disabled={busy} onPress={() => onRename('')} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: 10, paddingHorizontal: 16, paddingBottom: 8 },
  input: { minHeight: 48, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, fontSize: 17 },
})
