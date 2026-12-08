import { useLocalSearchParams } from 'expo-router'
import { ChatScreen } from '../../../ui/ChatScreen'

/** One conversation, live: its turns, what the agent waits on, what it changed, and the next message. */
export default function Conversation() {
  const { workspaceId, conversationId } = useLocalSearchParams<{ workspaceId: string; conversationId: string }>()
  return <ChatScreen workspaceId={workspaceId} conversationId={conversationId} />
}
