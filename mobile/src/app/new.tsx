import { useLocalSearchParams } from 'expo-router'
import { ChatScreen } from '../ui/ChatScreen'
import { ComputerScope } from '../remote/connection'

/** A new conversation is a chat with no turns yet: its first message creates it on the computer. */
export default function NewConversation() {
  const { workspaceId, client, host, model, thinking } = useLocalSearchParams<{ workspaceId?: string; client?: string; host?: string; model?: string; thinking?: string }>()
  // Choosing a project on another computer moves the screen there.
  return <ComputerScope hostId={host}><ChatScreen key={host} workspaceId={workspaceId} client={client} initialModel={model !== undefined ? { model, thinking } : undefined} /></ComputerScope>
}
