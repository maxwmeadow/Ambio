import { useMemo } from 'react'
import { useLocalSearchParams } from 'expo-router'
import type { SearchPart } from '@shared/conversationSearch.ts'
import { ChatScreen } from '../../../ui/ChatScreen'
import { ComputerScope } from '../../../remote/connection'

/** One conversation, live: its turns, what the agent waits on, what it changed, and the next message. */
export default function Conversation() {
  const { workspaceId, conversationId, host, answerId, find, turn, part } = useLocalSearchParams<{ workspaceId: string; conversationId: string; host?: string; answerId?: string; find?: string; turn?: string; part?: SearchPart }>()
  const match = useMemo(() => find && turn ? { query: find, turnId: turn, part: part ?? 'reply' } : undefined, [find, turn, part])
  return <ComputerScope hostId={host}><ChatScreen key={JSON.stringify([host, workspaceId, conversationId, answerId, find, turn])} answerId={answerId} match={match} workspaceId={workspaceId} conversationId={conversationId} /></ComputerScope>
}
