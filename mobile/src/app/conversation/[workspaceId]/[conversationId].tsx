import { useEffect, useRef, useState } from 'react'
import { Stack, useLocalSearchParams } from 'expo-router'
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View, type ScrollViewInstance } from 'react-native'
import type { TurnMode } from '@shared/remote/changes.ts'
import { useConnection, useConversation, useRequest } from '../../../remote/connection'
import { AttentionCard } from '../../../ui/AttentionCard'
import { Button } from '../../../ui/Button'
import { ConnectionBanner } from '../../../ui/ConnectionBanner'
import { Segmented } from '../../../ui/Segmented'
import { TurnView } from '../../../ui/TurnView'
import { MODES } from '../../../ui/choices'
import { usePalette } from '../../../ui/theme'

/** One conversation, live: its turns, what the agent waits on, Stop, and the next message. */
export default function Conversation() {
  const { workspaceId, conversationId } = useLocalSearchParams<{ workspaceId: string; conversationId: string }>()
  const { paired, status } = useConnection()
  const { state, stale } = useConversation(workspaceId, conversationId)
  const { run, busy, error } = useRequest()
  const palette = usePalette()
  const [text, setText] = useState('')
  const [mode, setMode] = useState<TurnMode>('build')
  const scroll = useRef<ScrollViewInstance>(null)
  const turns = state?.turns ?? []
  const last = turns.at(-1)
  useEffect(() => { if (last) setMode(last.request.mode) }, [last?.id])

  if (!state) {
    return <View style={styles.center}><ConnectionBanner status={status} stale={stale} />{status.kind === 'online' && <ActivityIndicator />}</View>
  }
  const working = state.summary.status !== 'idle'
  const online = status.kind === 'online'
  const canConverse = !!paired?.grants.converse
  const canApprove = !!paired?.grants.approve

  const followUp = async () => {
    const result = await run('send', {
      workspaceId, conversationId, text: text.trim(), mode, client: state.summary.client,
      ...(last?.access ? { access: last.access } : {}),
    })
    if (result) setText('')
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={90}>
      <Stack.Screen options={{ title: state.summary.title ?? 'Conversation' }} />
      <ConnectionBanner status={status} stale={stale} />
      <ScrollView ref={scroll} contentContainerStyle={styles.content} onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        {turns.map(turn => <TurnView key={turn.id} turn={turn} />)}
        {state.attention.filter(item => item.kind === 'permission' || item.kind === 'question').map(attention => (
          <AttentionCard key={attention.id} attention={attention} busy={busy} canAnswer={canApprove && online}
            onDecide={allow => { void run('decide', { conversationId, attentionId: attention.id, allow, ...(attention.requestHash ? { requestHash: attention.requestHash } : {}) }) }}
            onAnswer={answers => { void run('answer', { conversationId, attentionId: attention.id, answers }) }} />
        ))}
        {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
      </ScrollView>
      <View style={[styles.composer, { borderColor: palette.line }]}>
        {working ? (
          <Button label={state.summary.status === 'stopping' ? 'Stopping…' : 'Stop'} kind="danger" disabled={!online || !canConverse || busy || state.summary.status === 'stopping'}
            onPress={() => { void run('stop', { conversationId }) }} />
        ) : canConverse ? <>
          <Segmented label="Kind of turn" value={mode} options={MODES} onChange={setMode} />
          <View style={styles.row}>
            <TextInput multiline placeholder="Reply" placeholderTextColor={palette.muted} value={text} onChangeText={setText}
              style={[styles.input, { color: palette.ink, borderColor: palette.line, backgroundColor: palette.surface }]} />
            <Button label="Send" disabled={!online || busy || !text.trim()} onPress={() => { void followUp() }} />
          </View>
        </> : <Text style={{ color: palette.muted }}>This phone may follow conversations but not send to them.</Text>}
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  content: { padding: 16, gap: 18 },
  composer: { borderTopWidth: StyleSheet.hairlineWidth, padding: 12, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, maxHeight: 140, minHeight: 44, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
})
