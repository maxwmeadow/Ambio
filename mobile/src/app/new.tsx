import { useLocalSearchParams } from 'expo-router'
import { ChatScreen } from '../ui/ChatScreen'

/** A new conversation is a chat with no turns yet: its first message creates it on the computer. */
export default function NewConversation() {
  const { workspaceId, client } = useLocalSearchParams<{ workspaceId?: string; client?: string }>()
  return <ChatScreen workspaceId={workspaceId} client={client} />
}
