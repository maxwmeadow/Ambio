import { useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { ChatScreen } from '../ui/ChatScreen'
import { ComputerScope, useConnection, useConversation } from '../remote/connection'
import { forkAt, messageKey, messagesOf } from '@shared/remote/messages.ts'
import { NavigationBar } from '../ui/NavigationBar'
import { ChatSkeleton } from '../ui/ChatSkeleton'
import { agentName } from '../ui/Artwork'
import { usePalette } from '../ui/theme'

/** Only ids travel in navigation. Resolve the original turn on its own computer. */
function ForkDraft({ workspace, source, point }: { workspace: string; source: string; point: string }) {
  const palette = usePalette()
  const { state, stale } = useConversation(workspace, source)
  const { client, status } = useConnection()
  // A fork carries the conversation from its start.
  const partial = !!state?.earlier
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!partial || !client || status.kind !== 'online') return
    setFailed(false)
    client.loadEarlier(source, whole => !whole.earlier).catch(() => setFailed(true))
  }, [partial, client, status.kind, source])
  const turns = state?.turns ?? []
  const turn = turns.find(item => point === 'prompt:' + item.id || point === 'answer:' + item.id)
  const message = turn && messagesOf(turn, agentName(turn.route.client)).find(item => messageKey(item) === point)
  const fork = message && forkAt(turns, message, agentName)
  if (partial || !fork || !turn || state?.summary.workspaceId !== workspace) return (
    <View style={{ flex: 1, backgroundColor: palette.chat }}>
      <NavigationBar title="Fork conversation" />
      {(stale && !state) || (partial && !failed) ? <ChatSkeleton /> : <Text style={{ color: palette.muted, padding: 20 }}>{partial ? 'The earlier messages could not be loaded. Go back and try again.' : 'This message is no longer available.'}</Text>}
    </View>
  )
  return <ChatScreen workspaceId={workspace} client={state?.summary.client} fork={{ ...fork, source, title: state.summary.title }}
    initialModel={{ model: turn.model, thinking: turn.thinking }} />
}

export default function NewConversation() {
  const { workspaceId, client, host, model, thinking, source, point } = useLocalSearchParams<{
    workspaceId?: string; client?: string; host?: string; model?: string; thinking?: string; source?: string; point?: string
  }>()
  return (
    <ComputerScope hostId={host}>
      {source && point && workspaceId ? <ForkDraft key={host} workspace={workspaceId} source={source} point={point} />
        : <ChatScreen key={host} workspaceId={workspaceId} client={client} initialModel={model !== undefined ? { model, thinking } : undefined} />}
    </ComputerScope>
  )
}
