import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, View } from 'react-native'
import type { ConversationState } from '@shared/remote/projection.ts'
import { suggestedAnswer } from '@shared/remote/lookout.ts'
import { useComputers } from '../../remote/connection'
import { rememberAnswer } from '../../remote/inbox'
import { activity } from '../../remote/lookout'
import { tap } from '../../ui/feedback'
import { usePalette } from '../../ui/theme'

/** iOS opens Ambio for every action. The URL cannot supply answer text,
 * a computer, a project, a conversation, or an approval. */
export default function LiveLink() {
  const { id, action, proof } = useLocalSearchParams<{ id: string; action?: string; proof?: string }>()
  const palette = usePalette()
  const { computers, loading } = useComputers()
  const [link] = useState(() => typeof id !== 'string' ? {} : ({
    item: activity?.current().find(entry => entry.id === id) ?? activity?.recent(id),
    reply: typeof action === 'string' && typeof proof === 'string' && action.length < 8 && proof.length === 64
      ? activity?.resolve(id, action, proof) : undefined,
  }))
  const [timeout, setTimeoutReached] = useState(false)
  const handled = useRef(false)
  useEffect(() => {
    const timer = setTimeout(() => setTimeoutReached(true), 5000)
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    if (loading || handled.current) return
    const { item, reply } = link
    const computer = computers.find(c => c.paired.host.id === item?.host)
    if (!item || !computer || !computer.paired.grants.projects.some(p => p.id === item.workspace)) {
      handled.current = true
      return router.replace('/')
    }
    const { host, workspace: workspaceId, conversation: conversationId, turn } = item
    function open(answerId?: string) {
      router.replace({ pathname: '/conversation/[workspaceId]/[conversationId]', params: {
        host, workspaceId, conversationId, ...(answerId ? { answerId } : {}),
      } })
    }
    const client = computer.client
    if (!reply?.choice || !computer.paired.grants.approve) {
      handled.current = true
      return open(reply?.request)
    }
    if (!client || client.connection.kind !== 'online') {
      if (timeout) {
        handled.current = true
        Alert.alert('Reply not sent', 'Reconnect to your computer and answer in the conversation.')
        open()
      }
      return
    }
    handled.current = true
    const text = reply.choice
    const send = async () => {
      const { state } = await client.request<{ state?: ConversationState }>('conversation.open', { conversationId })
      const input = suggestedAnswer(state, item, reply, Date.now())
      if (!input) return
      tap()
      await client.request('answer', input)
      rememberAnswer(client, { conversationId, turnId: turn, id: reply.request, question: reply.question, text })
    }
    void send().catch(() => Alert.alert('Check your reply', 'Ambio couldn’t confirm that your computer received the answer.')).finally(() => open())
  }, [loading, computers, link, timeout])
  return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: palette.chat }}>
    <ActivityIndicator color={palette.accent} accessibilityLabel="Opening conversation" />
  </View>
}
