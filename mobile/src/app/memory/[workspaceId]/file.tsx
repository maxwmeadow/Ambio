import { useState } from 'react'
import { Stack, useLocalSearchParams } from 'expo-router'
import { ScrollView, StyleSheet, Text } from 'react-native'
import { instructionParts, type InstructionFileText, type InstructionSaveResult } from '@shared/memory.ts'
import { ComputerScope, useConnection, useRead, useRequest } from '../../../remote/connection'
import { Button } from '../../../ui/Button'
import { tap } from '../../../ui/feedback'
import { FileParts, MemoryMessage, Theirs, useDraft, useMayEdit } from '../../../ui/Memory'
import { type, usePalette } from '../../../ui/theme'

interface Draft { text: string; base: InstructionFileText; theirs?: InstructionFileText }

/** This text with the parts Ambio wrote as they are in the file now. */
function withCurrentParts(text: string, current: string): string {
  const mine = instructionParts(text), now = instructionParts(current)
  return mine.length === now.length ? mine.map((part, index) => part.ambio ? now[index].text : part.text).join('') : text
}

/** One file that instructs the clients, to read and to change. */
function File() {
  const { workspaceId, fileId, conversationId } = useLocalSearchParams<{ workspaceId: string; fileId: string; conversationId?: string }>()
  const at = { workspaceId, fileId, ...(conversationId ? { conversationId } : {}) }
  const palette = usePalette()
  const { paired, status } = useConnection()
  const mayEdit = useMayEdit()
  const read = useRead<InstructionFileText>('memory.file', at, `${workspaceId}:${conversationId ?? ''}:${fileId}`)
  const { run, busy, error } = useRequest()
  const [saved, setSaved] = useState<InstructionFileText>()
  const [draft, setDraft] = useDraft<Draft>(`${paired?.host.id}:${workspaceId}:${conversationId ?? ''}:file:${fileId}`)
  const file = saved ?? read.data
  const editing = mayEdit ? draft : undefined
  const online = status.kind === 'online'

  const save = async () => {
    if (!editing) return
    tap()
    const { theirs } = editing
    const result = await run<InstructionSaveResult>('memory.saveFile', { ...at, text: theirs ? withCurrentParts(editing.text, theirs.text) : editing.text, hash: (theirs ?? editing.base).hash })
    if (result?.status === 'saved') { setSaved(result.file); setDraft(undefined) }
    else if (result) setDraft({ ...editing, theirs: result.current })
  }

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <Stack.Screen options={{ title: fileId }} />
      {editing ? <>
        {editing.theirs && <Theirs base={editing.base.text} theirs={editing.theirs.text} onUse={() => setDraft({ text: editing.theirs!.text, base: editing.theirs! })} />}
        <FileParts text={editing.text} onChange={text => setDraft({ ...editing, text })} />
        {!!error && <Text accessibilityRole="alert" style={[type.small, { color: palette.danger, paddingHorizontal: 4 }]}>{error}</Text>}
        <Button label={editing.theirs ? 'Save mine' : 'Save'} disabled={busy || !online || editing.text === editing.base.text} onPress={() => { void save() }} />
        <Button kind="secondary" label="Cancel" disabled={busy} onPress={() => setDraft(undefined)} />
      </> : !file ? <MemoryMessage text={read.error || 'Loading…'} /> : <>
        <FileParts text={file.text} />
        {mayEdit && <Button kind="secondary" label="Edit" disabled={!online} onPress={() => setDraft({ text: file.text, base: file })} />}
      </>}
    </ScrollView>
  )
}

export default function FileScreen() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><File /></ComputerScope>
}

const styles = StyleSheet.create({ content: { padding: 16, gap: 20, paddingBottom: 48 } })
