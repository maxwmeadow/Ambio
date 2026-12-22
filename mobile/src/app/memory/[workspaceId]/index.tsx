import { router, useLocalSearchParams } from 'expo-router'
import { Linking, RefreshControl, ScrollView, StyleSheet } from 'react-native'
import { clientLabel } from '@shared/agentDelivery.ts'
import { clientMemoryState, memoryClientName, memoryFileScope } from '@shared/memory.ts'
import { ComputerScope, useHostParam } from '../../../remote/connection'
import { Group } from '../../../ui/List'
import { MemoryMessage, MemoryRow, Section, useMemory } from '../../../ui/Memory'
import { usePalette } from '../../../ui/theme'

/** What each client remembers about a project, and the files that instruct it. */
function Memory() {
  const { workspaceId, conversationId } = useLocalSearchParams<{ workspaceId: string; conversationId?: string }>()
  const host = useHostParam()
  const palette = usePalette()
  const { data, error, loading, reload } = useMemory(workspaceId, conversationId)
  const name = (client: string) => memoryClientName(clientLabel(client))
  return (
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={!!data && loading} onRefresh={reload} tintColor={palette.muted} />}>
      {!data ? <MemoryMessage text={error || 'Loading…'} /> : <>
        {!data.clients.length && !data.files.length && <MemoryMessage text="No agents found on this computer." />}
        {!!data.clients.length && <Section title="For one client only">
          <Group>
            {data.clients.map((memory, index) => (
              <MemoryRow key={memory.clientId} client={memory.clientId} label={name(memory.clientId)} value={clientMemoryState(memory)} last={index === data.clients.length - 1}
                onPress={() => memory.state === 'elsewhere' ? void Linking.openURL(memory.url!) : router.push({ pathname: '/memory/[workspaceId]/client', params: { ...host, workspaceId, clientId: memory.clientId, ...(conversationId ? { conversationId } : {}) } })} />
            ))}
          </Group>
        </Section>}
        {!!data.files.length && <Section title="Instruction files">
          <Group>
            {data.files.map((file, index) => (
              <MemoryRow key={file.path} code label={file.id} detail={memoryFileScope(file)} readers={file.readers} readerNames={file.readers.map(name).join(', ')} last={index === data.files.length - 1}
                onPress={() => router.push({ pathname: '/memory/[workspaceId]/file', params: { ...host, workspaceId, fileId: file.id, ...(conversationId ? { conversationId } : {}) } })} />
            ))}
          </Group>
        </Section>}
      </>}
    </ScrollView>
  )
}

export default function MemoryScreen() {
  const { host } = useLocalSearchParams<{ host?: string }>()
  return <ComputerScope hostId={host}><Memory /></ComputerScope>
}

const styles = StyleSheet.create({ content: { padding: 16, gap: 20, paddingBottom: 48 } })
