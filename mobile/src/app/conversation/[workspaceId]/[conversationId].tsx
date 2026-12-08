import { useEffect, useRef, useState } from 'react'
import { router, Stack, useLocalSearchParams } from 'expo-router'
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { standing } from '@shared/remote/inbox.ts'
import { useConnection, useConversation, useRequest } from '../../../remote/connection'
import { AttentionCard } from '../../../ui/AttentionCard'
import { Button } from '../../../ui/Button'
import { Composer, defaultChoice, type TurnChoice } from '../../../ui/Composer'
import { ConnectionBanner } from '../../../ui/ConnectionBanner'
import { toneColour } from '../../../ui/ConversationRow'
import { TurnView } from '../../../ui/TurnView'
import { usePalette } from '../../../ui/theme'

/** One conversation, live: its turns, what the agent waits on, Stop, and the next message. */
export default function Conversation() {
  const { workspaceId, conversationId } = useLocalSearchParams<{ workspaceId: string; conversationId: string }>()
  const { paired, status, agents, agentsProblem } = useConnection()
  const { state, stale } = useConversation(workspaceId, conversationId)
  const { run, busy, error } = useRequest()
  const palette = usePalette()
  const insets = useSafeAreaInsets()
  const [text, setText] = useState('')
  const [choice, setChoice] = useState<TurnChoice>()
  const scroll = useRef<ScrollViewInstance>(null)
  const turns = state?.turns ?? []
  const last = turns.at(-1)
  const agent = agents.find(item => item.client === state?.summary.client)
  // A follow-up starts from what the last turn was sent with; Plan first is chosen each time.
  useEffect(() => {
    if (!choice && agent) setChoice(defaultChoice(agent, last ? { model: last.model, thinking: last.thinking, access: last.access } : undefined))
  }, [agent, last, choice])

  if (!state) {
    return <View style={styles.center}><ConnectionBanner status={status} stale={stale} />{status.kind === 'online' && <ActivityIndicator />}</View>
  }
  const working = state.summary.status !== 'idle'
  const online = status.kind === 'online'
  const canConverse = !!paired?.grants.converse
  const canApprove = !!paired?.grants.approve
  const project = paired?.grants.projects.find(item => item.id === workspaceId)?.name
  const now = standing(state.summary)

  const followUp = async () => {
    if (!choice) return
    const { model, thinking, access, plan } = choice
    const result = await run('send', {
      workspaceId, conversationId, text: text.trim(), client: state.summary.client, plan,
      ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), ...(access ? { access } : {}),
    })
    if (result) { setText(''); setChoice(current => current && { ...current, plan: false }) }
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <Stack.Screen options={{ title: state.summary.title ?? 'New conversation' }} />
      <ConnectionBanner status={status} stale={stale} />
      <ScrollView ref={scroll} contentContainerStyle={styles.content} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        <Text style={{ color: palette.muted, fontSize: 13 }}>
          {[project, agent?.label].filter(Boolean).join('  ')}{now.label ? '  ' : ''}<Text style={{ color: toneColour(now.tone, palette), fontWeight: '600' }}>{now.label}</Text>
        </Text>
        {turns.map(turn => <TurnView key={turn.id} turn={turn} />)}
        {turns.some(turn => turn.ended) && (
          <Button label="Review the changes" kind="secondary" accessibilityLabel="Review what this conversation changed: architecture, then files"
            onPress={() => router.push({ pathname: '/review/[workspaceId]/[conversationId]', params: { workspaceId, conversationId } })} />
        )}
        {state.attention.filter(item => item.kind === 'permission' || item.kind === 'question').map(attention => (
          <AttentionCard key={attention.id} attention={attention} busy={busy} canAnswer={canApprove && online}
            onDecide={allow => { void run('decide', { conversationId, attentionId: attention.id, allow, ...(attention.requestHash ? { requestHash: attention.requestHash } : {}) }) }}
            onAnswer={answers => { void run('answer', { conversationId, attentionId: attention.id, answers }) }} />
        ))}
        {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
      </ScrollView>
      <View style={[styles.footer, { borderColor: palette.line, backgroundColor: palette.background, paddingBottom: insets.bottom + 8 }]}>
        {working ? (
          <Button label={state.summary.status === 'stopping' ? 'Stopping…' : 'Stop'} kind="danger" disabled={!online || !canConverse || busy || state.summary.status === 'stopping'}
            onPress={() => { void run('stop', { conversationId }) }} />
        ) : canConverse && agentsProblem ? (
          <Text style={{ color: palette.warning }}>{agentsProblem}</Text>
        ) : canConverse ? (
          <Composer agents={agent ? [agent] : []} choice={choice} onChoice={setChoice} text={text} onText={setText} onSend={() => { void followUp() }}
            sendLabel="Send" busy={busy} disabled={!online || !agent} placeholder="Reply" isNew={false} />
        ) : <Text style={{ color: palette.muted }}>This phone may follow conversations but not send to them.</Text>}
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  content: { padding: 16, gap: 20 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingTop: 10 },
})
