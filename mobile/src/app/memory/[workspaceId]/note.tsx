import { useState } from 'react'
import { Stack, useLocalSearchParams } from 'expo-router'
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native'
import { clientLabel } from '@shared/agentDelivery.ts'
import { MAX_NOTE_TITLE, memoryClientName, noteAge, type MemoryNoteText, type MemorySaveResult } from '@shared/memory.ts'
import { ComputerScope, useConnection, useRead, useRequest } from '../../../remote/connection'
import { Button } from '../../../ui/Button'
import { tap } from '../../../ui/feedback'
import { Group, Row } from '../../../ui/List'
import { Markdown } from '../../../ui/Markdown'
import { Field, leave, MemoryMessage, Theirs, useDraft, useMayEdit } from '../../../ui/Memory'
import { type, usePalette } from '../../../ui/theme'

interface Draft { title: string; text: string; base?: MemoryNoteText; theirs?: MemoryNoteText | null }

/** A client's note, to read and to change; without a note id, a new one. */
function Note() {
  const { workspaceId, clientId, noteId, conversationId } = useLocalSearchParams<{ workspaceId: string; clientId: string; noteId?: string; conversationId?: string }>()
  const at = { workspaceId, clientId, ...(conversationId ? { conversationId } : {}) }
  const palette = usePalette()
  const { paired, status } = useConnection()
  const mayEdit = useMayEdit()
  const read = useRead<MemoryNoteText>('memory.note', { ...at, noteId }, `${workspaceId}:${conversationId ?? ''}:${clientId}:${noteId}`, !!noteId)
  const { run, busy, error } = useRequest()
  const [saved, setSaved] = useState<MemoryNoteText>()
  const [draft, setDraft] = useDraft<Draft>(`${paired?.host.id}:${workspaceId}:${clientId}:${noteId ?? ''}`)
  const note = saved ?? read.data
  const name = memoryClientName(clientLabel(clientId))
  const online = status.kind === 'online'
  const editing = mayEdit && (draft ?? (noteId || saved ? undefined : { title: '', text: '' }))

  const save = async () => {
    if (!editing) return
    tap()
    // A note deleted meanwhile is made again.
    if (!editing.base || editing.theirs === null) {
      const made = await run<MemoryNoteText>('memory.create', { ...at, title: editing.title.trim(), text: editing.text })
      if (made) { setSaved(made); setDraft(undefined) }
      return
    }
    const hash = editing.theirs?.hash ?? editing.base.hash
    const result = await run<MemorySaveResult>('memory.save', { ...at, noteId: editing.base.id, title: editing.title.trim(), text: editing.text, hash })
    if (result?.status === 'saved') { setSaved(result.note); setDraft(undefined) }
    else if (result) setDraft({ ...editing, theirs: result.current })
  }
  const remove = () => Alert.alert('Delete this note?', note!.title, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => { void run('memory.delete', { ...at, noteId: note!.id }).then(done => { if (done) leave() }) } },
  ])
  const problem = !!error && <Text accessibilityRole="alert" style={[type.small, { color: palette.danger, paddingHorizontal: 4 }]}>{error}</Text>

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
      <Stack.Screen options={{ title: editing ? editing.base ? 'Edit note' : `New ${name} note` : `${name} note` }} />
      {editing ? <>
        {editing.theirs !== undefined && <Theirs base={editing.base?.text ?? ''} theirs={editing.theirs?.text ?? null}
          title={editing.theirs && editing.theirs.title !== editing.base?.title ? editing.theirs.title : undefined}
          onUse={() => { const theirs = editing.theirs!; setDraft({ title: theirs.title, text: theirs.text, base: theirs }) }} />}
        {!editing.base?.fixedTitle && <Field label="Title" value={editing.title} maxLength={MAX_NOTE_TITLE} autoFocus={!editing.base} onChange={title => setDraft({ ...editing, title })} />}
        <Field label={editing.theirs !== undefined ? 'Your version' : 'Note'} multiline value={editing.text} onChange={text => setDraft({ ...editing, text })} />
        {problem}
        <Button label={editing.theirs !== undefined ? 'Save mine' : 'Save'} disabled={busy || !online || !editing.title.trim() || !editing.text.trim()} onPress={() => { void save() }} />
        <Button kind="secondary" label="Cancel" disabled={busy} onPress={() => { setDraft(undefined); if (!editing.base) leave() }} />
      </> : !note ? <MemoryMessage text={read.error || (noteId ? 'Loading…' : 'This phone may not add notes.')} /> : <>
        <View style={{ gap: 10, paddingHorizontal: 4 }}>
          <Text accessibilityRole="header" style={[type.heading, { color: palette.ink }]}>{note.title}</Text>
          <Markdown text={note.text} />
          <Text style={[type.small, { color: palette.muted }]}>{note.readOnly ? `${name} rewrites this itself. Add a note to correct it.` : `Updated ${noteAge(note.updatedAt).replace('Just', 'just')}`}</Text>
        </View>
        {problem}
        {mayEdit && !note.readOnly && <>
          <Button kind="secondary" label="Edit" disabled={busy || !online} onPress={() => setDraft({ title: note.title, text: note.text, base: note })} />
          <Group><Row label="Delete note" destructive last onPress={remove} /></Group>
        </>}
      </>}
    </ScrollView>
  )
}

export default function NoteScreen() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><Note /></ComputerScope>
}

const styles = StyleSheet.create({ content: { padding: 16, gap: 20, paddingBottom: 48 } })
