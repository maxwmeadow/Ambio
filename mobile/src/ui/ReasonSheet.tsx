import { useEffect, useState } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import { Button } from './Button'
import { Sheet } from './Picker'
import { type, usePalette } from './theme'

/** What should change in an agent's plan: sent with the request, so the agent revises rather than proposes it again. */
export function ReasonSheet({ open, count, busy, onSend, onClose }: {
  open: boolean
  /** How many changes the request covers. */
  count: number
  busy: boolean
  onSend: (reason: string) => void
  onClose: () => void
}) {
  const palette = usePalette()
  const [reason, setReason] = useState('')
  useEffect(() => { if (open) setReason('') }, [open])
  return (
    <Sheet title="Request changes" open={open} onClose={onClose}>
      <View style={styles.body}>
        <Text style={[type.small, { color: palette.muted }]}>
          {count === 1 ? 'The agent sees what you write here and revises this change.' : `The agent sees what you write here and revises these ${count} changes.`}
        </Text>
        <TextInput accessibilityLabel="What should change?" value={reason} onChangeText={setReason} autoFocus multiline maxLength={300}
          placeholder="What should change?" placeholderTextColor={palette.faint}
          style={[styles.input, { color: palette.ink, backgroundColor: palette.surface, borderColor: palette.line }]} />
        <Button label="Send" disabled={busy || !reason.trim()} onPress={() => onSend(reason.trim())} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: 10, paddingHorizontal: 16, paddingBottom: 8 },
  input: { minHeight: 96, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 14, paddingTop: 12, fontSize: 17, textAlignVertical: 'top' },
})
