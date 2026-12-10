import { useLocalSearchParams } from 'expo-router'
import { ChatScreen } from '../../../ui/ChatScreen'
import { ComputerScope } from '../../../remote/connection'

/** One conversation, live: its turns, what the agent waits on, what it changed, and the next message. */
export default function Conversation() {
  const { workspaceId, conversationId, host } = useLocalSearchParams<{ workspaceId: string; conversationId: string; host?: string }>()
  return <ComputerScope hostId={host}><ChatScreen key={host} workspaceId={workspaceId} conversationId={conversationId} /></ComputerScope>
}
