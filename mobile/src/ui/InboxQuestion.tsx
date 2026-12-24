import { useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import type { Attention } from '@shared/remote/changes.ts'
import { answerRequest, singleQuestion, type Session } from '@shared/remote/liveInbox.ts'
import { LEFT_TO_AGENT, receiptLine, type QuestionAnswer } from '@shared/agentQuestions.ts'
import { ago } from '@shared/remote/inbox.ts'
import { useConnection, useRequest } from '../remote/connection'
import { rememberAnswer } from '../remote/inbox'
import { useDraft } from '../remote/useDraft'
import { AgentMark, agentName } from './Artwork'
import { Icon } from './Icon'
import { tap, tick } from './feedback'
import { usePalette } from './theme'

function useAnswer(request: Attention, conversationId: string, turnId: string | undefined) {
  const { paired, client, status } = useConnection()
  const { run, busy, error } = useRequest()
  const locked = useRef(false)
  const [accepted, setAccepted] = useState(false)
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    if (!request.deadline) return
    const timer = setTimeout(() => setExpired(true), Math.max(0, request.deadline - Date.now()))
    return () => clearTimeout(timer)
  }, [request.deadline])
  const disabled = expired || busy || accepted || !paired?.grants.approve || status.kind !== 'online'
  const send = async (text: string) => {
    const input = answerRequest(conversationId, request, text)
    if (!input || (request.deadline && request.deadline <= Date.now()) || disabled || locked.current || !client) return false
    locked.current = true
    tap()
    const result = await run('answer', input)
    if (result === undefined) { locked.current = false; return false }
    setAccepted(true)
    if (turnId || request.pinned) rememberAnswer(client, { conversationId, turnId: turnId ?? '', id: request.id, question: singleQuestion(request)!.question, text, ...(request.pinned ? { pinned: { about: request.pinned.about } } : {}) })
    return true
  }
  return { send, error: expired ? 'This request has expired.' : error, disabled, busy, accepted }
}

/** The ways to answer a question the agent carries on without. */
export function PinnedQuestionCard({ request, conversationId, client, write }: { request: Attention; conversationId: string; client: string; write: () => void }) {
  const palette = usePalette()
  const question = singleQuestion(request)
  const { send, disabled, error } = useAnswer(request, conversationId, undefined)
  if (!question) return null
  return <View accessibilityLabel={`Question${request.pinned?.about ? ` on ${request.pinned.about}` : ''}: ${question.question}`}
    style={[styles.pinned, { backgroundColor: palette.raised, borderColor: palette.line, borderLeftColor: palette.warning }]}>
    <Text style={[styles.description, { color: palette.muted }]}>{agentName(client)} asks{request.pinned?.about ? ` on ${request.pinned.about}` : ''}</Text>
    <Text style={[styles.question, { color: palette.ink, marginBottom: 4 }]}>{question.question}</Text>
    {(question.options ?? []).map(option => <Pressable key={option.label} accessibilityRole="button" disabled={disabled} onPress={() => { void send(option.label) }}
      style={({ pressed }) => [styles.option, { backgroundColor: palette.accentSoft, opacity: pressed || disabled ? 0.6 : 1 }]}>
      <Text style={[styles.label, { color: palette.accent }]}>{option.label}</Text>
      {!!option.description && <Text style={[styles.description, { color: palette.muted }]}>{option.description}</Text>}
    </Pressable>)}
    {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
    <PinnedChoices request={request} disabled={disabled} write={write} leave={() => { void send('') }} />
  </View>
}

function PinnedChoices({ request, disabled, accepted, write, leave }: { request: Attention; disabled: boolean; accepted?: boolean; write: () => void; leave: () => void }) {
  const palette = usePalette()
  return <>
    {!!request.pinned?.meanwhile && <Text style={[styles.description, { color: palette.muted, marginTop: 4 }]}>{request.pinned.meanwhile.replace(/[.\s]+$/, '')} until you answer.</Text>}
    <View style={{ flexDirection: 'row' }}>
      <Pressable accessibilityRole="button" disabled={disabled} style={[styles.custom, { flex: 1 }]} onPress={() => { tick(); write() }}>
        <Icon name={accepted ? 'check' : 'new'} size={16} color={palette.accent} />
        <Text style={[styles.label, { color: palette.accent }]}>{accepted ? 'Answered' : 'Write a reply'}</Text>
      </Pressable>
      {!accepted && <Pressable accessibilityRole="button" disabled={disabled} style={[styles.custom, { flex: 1 }]} onPress={leave}>
        <Text style={[styles.label, { color: palette.accent }]}>You decide</Text>
      </Pressable>}
    </View>
  </>
}

/** What was asked and what the person answered, checked once the agent has it. */
export function AnswerRecord({ answer, agent, received = true }: { answer: QuestionAnswer; agent: string; received?: boolean }) {
  const palette = usePalette()
  const said = answer.answer || LEFT_TO_AGENT
  return <View accessible accessibilityLabel={`${answer.question} ${said}. ${receiptLine({ state: received ? 'received' : 'sending', agent })}`} style={[styles.answer, { borderColor: palette.accent }]}>
    <Text style={[styles.description, { color: palette.muted }]}>{answer.question}</Text>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, opacity: received ? 1 : 0.6 }}>
      <Text selectable style={{ flexShrink: 1, color: palette.ink, fontSize: 16, lineHeight: 22, fontWeight: '600' }}>{said}</Text>
      {received && <Icon name="check" color={palette.accent} size={14} />}
    </View>
  </View>
}

export function InboxQuestion({ request, item, project, now, open }: {
  request: Attention; item: Session; project?: string; now: number; open: (id?: string) => void
}) {
  const palette = usePalette()
  const question = singleQuestion(request)
  const { send, disabled, error, accepted } = useAnswer(request, item.id, item.activeTurnId ?? undefined)
  if (!question) return null
  const options = question.options ?? []
  const short = options.length === 2 && options.every(o => !o.description && o.label.length <= 21)
  const inline = options.length <= 4 && options.every(o => o.label.trim() && o.label.length <= 120 && (o.description?.length ?? 0) < 160)
  return <View style={[styles.card, { backgroundColor: palette.raised }]}>
    <Pressable accessibilityRole="button" accessibilityLabel={'Open ' + (item.title || 'conversation')} onPress={() => open()} style={styles.header}>
      <AgentMark client={item.client} size={24} />
      <Text numberOfLines={1} style={[styles.name, { color: palette.ink }]}>{agentName(item.client)}</Text>
      <Text numberOfLines={1} style={[styles.project, { color: palette.muted }]}>{project ?? item.title}</Text>
      <Text style={[styles.age, { color: palette.muted }]}>{ago(request.askedAt, now).replace(/ min ago$/, 'm').replace(/ h ago$/, 'h')}</Text>
      <Icon name="next" color={palette.faint} size={13} />
    </Pressable>
    {!!request.pinned?.about && <Text style={[styles.description, { color: palette.muted }]}>About {request.pinned.about}</Text>}
    <Text style={[styles.question, { color: palette.ink }]}>{question.question}</Text>
    {inline && options.length > 0 && <View style={{ gap: 8, flexDirection: short ? 'row' : 'column' }}>
      {options.map((option, index) => <Pressable key={index} accessibilityRole="button" disabled={disabled}
        onPress={() => { void send(option.label) }}
        style={({ pressed }) => [styles.option, short && { flex: 1 }, { backgroundColor: palette.accentSoft, opacity: pressed || disabled ? 0.6 : 1 }]}>
        <Text style={[styles.label, { color: palette.accent, textAlign: short ? 'center' : 'left' }]}>{option.label}</Text>
        {!!option.description && <Text style={[styles.description, { color: palette.muted }]}>{option.description}</Text>}
      </Pressable>)}
    </View>}
    {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
    {!inline && <Pressable accessibilityRole="button" style={[styles.option, { backgroundColor: palette.accentSoft }]} onPress={() => open()}>
      <Text style={[styles.label, { color: palette.accent, textAlign: 'center' }]}>View all choices</Text>
    </Pressable>}
    {request.pinned ? <PinnedChoices request={request} disabled={disabled} accepted={accepted} write={() => open(request.id)} leave={() => { void send('') }} />
      : <Pressable accessibilityRole="button" disabled={disabled} style={styles.custom} onPress={() => { tick(); open(request.id) }}>
        <Icon name={accepted ? 'check' : 'new'} size={16} color={palette.accent} />
        <Text style={[styles.label, { color: palette.accent }]}>{accepted ? 'Answered' : 'Write a reply'}</Text>
      </Pressable>}
  </View>
}

/** A dedicated answer input keeps question text separate from queued messages and ordinary drafts. */
export function QuestionComposer({ request, conversationId, turnId, client, model, stale, close }: {
  request: Attention; conversationId: string; turnId?: string; client: string; model?: string; stale: boolean; close: () => void
}) {
  const palette = usePalette()
  const { paired } = useConnection()
  const { send, disabled, busy, error, accepted } = useAnswer(request, conversationId, turnId)
  const draft = useDraft(paired?.host.id ?? '', request.workspaceId, conversationId, { id: 'question:' + request.id, initial: '' })
  const ready = !stale && !disabled && !!draft.text.trim()
  return <View style={[styles.composer, { backgroundColor: palette.raised, borderColor: palette.line }]}>
    <View style={styles.top}>
      <Icon name="reply" color={palette.accent} size={15} />
      <Text numberOfLines={1} style={[styles.label, { flex: 1, color: palette.accent }]}>Replying to {agentName(client)}</Text>
      <Pressable disabled={busy} accessibilityRole="button" accessibilityLabel="Back to question options" onPress={close} style={styles.circle}>
        <Icon name="close" color={palette.muted} size={15} />
      </Pressable>
    </View>
    <TextInput autoFocus multiline maxLength={10000} editable={!busy && !accepted}
      accessibilityLabel="Answer the question" placeholder="Write your reply…" placeholderTextColor={palette.muted}
      style={[styles.input, { color: palette.ink }]} value={draft.text} onChangeText={draft.setText} />
    {!!error && <Text accessibilityRole="alert" style={{ color: palette.danger }}>{error}</Text>}
    <View style={styles.bottom}>
      <View style={[styles.agent, { backgroundColor: palette.accentSoft }]}>
        <AgentMark client={client} size={18} />
        <Text numberOfLines={1} style={[styles.label, { flexShrink: 1, color: palette.ink }]}>{model || agentName(client)}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Send answer" disabled={!ready}
        onPress={async () => { if (ready && await send(draft.text.trim())) draft.sent() }}
        style={[styles.circle, { opacity: ready ? 1 : 0.4, backgroundColor: palette.accent }]}>
        <Icon name="send" color={palette.onAccent} size={20} />
      </Pressable>
    </View>
  </View>
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 16, marginBottom: 9, borderRadius: 20, paddingHorizontal: 15, paddingTop: 4, paddingBottom: 3 },
  pinned: { borderWidth: StyleSheet.hairlineWidth, borderLeftWidth: 3, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 11, gap: 6 },
  answer: { borderLeftWidth: 2, paddingLeft: 11, gap: 2 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 8 },
  name: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  project: { flex: 1, fontSize: 13 },
  age: { fontSize: 13 },
  question: { fontSize: 17, lineHeight: 23, letterSpacing: -0.34, marginBottom: 12 },
  option: { minHeight: 44, justifyContent: 'center', borderRadius: 13, paddingVertical: 8, paddingHorizontal: 10, gap: 3 },
  label: { fontSize: 14, fontWeight: '600' },
  description: { fontSize: 13, lineHeight: 17 },
  custom: { minHeight: 44, flexDirection: 'row', gap: 7, justifyContent: 'center', alignItems: 'center', marginTop: 2 },
  composer: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 26, paddingHorizontal: 11, paddingBottom: 10 },
  top: { flexDirection: 'row', paddingLeft: 5, alignItems: 'center', gap: 7 },
  input: { fontSize: 17, minHeight: 44, maxHeight: 135, paddingHorizontal: 6, paddingVertical: 6 },
  bottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 5 },
  agent: { flexDirection: 'row', flexShrink: 1, alignItems: 'center', gap: 7, borderRadius: 22, minHeight: 38, paddingHorizontal: 12 },
  circle: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
})
