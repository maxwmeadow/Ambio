import { router, Stack, useLocalSearchParams } from 'expo-router'
import { RefreshControl, ScrollView, StyleSheet } from 'react-native'
import { clientLabel } from '@shared/agentDelivery.ts'
import { memoryClientName, noteDetail } from '@shared/memory.ts'
import { ComputerScope, useHostParam } from '../../../remote/connection'
import { Button } from '../../../ui/Button'
import { Group } from '../../../ui/List'
import { MemoryMessage, MemoryRow, useMayEdit, useMemory } from '../../../ui/Memory'
import { usePalette } from '../../../ui/theme'

/** One client's notes about a project. */
function ClientNotes() {
  const { workspaceId, clientId, conversationId } = useLocalSearchParams<{ workspaceId: string; clientId: string; conversationId?: string }>()
  const host = useHostParam()
  const palette = usePalette()
  const mayEdit = useMayEdit()
  const { data, error, loading, reload } = useMemory(workspaceId, conversationId)
  const memory = data?.clients.find(item => item.clientId === clientId)
  const open = (noteId?: string) => router.push({ pathname: '/memory/[workspaceId]/note', params: { ...host, workspaceId, clientId, ...(conversationId ? { conversationId } : {}), ...(noteId ? { noteId } : {}) } })
  return (
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={!!data && loading} onRefresh={reload} tintColor={palette.muted} />}>
      <Stack.Screen options={{ title: memoryClientName(clientLabel(clientId)) }} />
      {!data ? <MemoryMessage text={error || 'Loading…'} /> : <>
        {memory?.state === 'off' && <MemoryMessage text="Off. Turn it on in Memory on your computer." />}
        {memory?.state === 'on' && !memory.notes.length && <MemoryMessage text="No notes" />}
        {!!memory?.notes.length && <Group>
          {memory.notes.map((note, index) => <MemoryRow key={note.id} label={note.title} value={noteDetail(note)} last={index === memory.notes.length - 1} onPress={() => open(note.id)} />)}
        </Group>}
        {memory?.state === 'on' && mayEdit && <Button kind="secondary" label="New note" onPress={() => open()} />}
      </>}
    </ScrollView>
  )
}

export default function ClientNotesScreen() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><ClientNotes /></ComputerScope>
}

const styles = StyleSheet.create({ content: { padding: 16, gap: 20, paddingBottom: 48 } })
