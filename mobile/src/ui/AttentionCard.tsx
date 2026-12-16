import { useEffect, useState, type ReactNode } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import type { Attention } from '@shared/remote/changes.ts'
import { tap, tick } from './feedback'
import { Button } from './Button'
import { usePalette } from './theme'

function useNow(every: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), every)
    return () => clearInterval(timer)
  }, [every])
  return now
}

function waited(milliseconds: number) {
  const minutes = Math.floor(milliseconds / 60_000)
  if (minutes < 1) return 'less than a minute'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} d ${hours % 24} h`
}

/**
 * A permission request or a question the agent is waiting on. It waits until
 * someone answers, the turn is stopped or the turn ends (DECISIONS 2026-12-06);
 * only a client with its own bound gives it a deadline.
 */
export function AttentionCard({ attention, canAnswer, busy, onDecide, onAnswer, heading }: {
  attention: Attention
  canAnswer: boolean
  busy: boolean
  onDecide: (allow: boolean) => void
  heading?: ReactNode
  onAnswer?: (answers: Record<string, string>) => void
}) {
  const palette = usePalette()
  const now = useNow(attention.deadline ? 1000 : 30_000)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const questions = attention.questions ?? []
  const complete = questions.every(question => answers[question.question]?.trim())
  return (
    <View accessibilityLabel={`${attention.kind === 'question' ? 'Question' : 'Permission request'}: ${attention.title}`}
      style={[styles.card, { backgroundColor: palette.raised, borderColor: palette.line, paddingTop: heading ? 3 : 16 }]}>
      {heading ?? <Text style={[styles.kind, { color: palette.warning }]}>{attention.kind === 'question' ? 'The agent asks' : 'The agent wants to'}</Text>}
      <Text style={[styles.title, { color: palette.ink }]}>{attention.title}</Text>
      {!!attention.detail && <Text selectable style={[styles.detail, { color: palette.ink, backgroundColor: palette.surface }]}>{attention.detail}</Text>}
      {questions.map(question => (
        <View key={question.question} style={styles.question}>
          <Text style={{ color: palette.ink, fontWeight: '600' }}>{question.question}</Text>
          <View style={styles.options}>
            {(question.options ?? []).map(option => (
              <Button key={option.label} label={option.label} kind={answers[question.question] === option.label ? 'primary' : 'secondary'}
                disabled={!canAnswer || busy} onPress={() => {
                  if (answers[question.question] === option.label) return
                  tick()
                  setAnswers(current => ({ ...current, [question.question]: option.label }))
                }} />
            ))}
          </View>
          <TextInput editable={canAnswer && !busy} placeholder="Or write an answer" placeholderTextColor={palette.muted}
            value={question.options?.some(option => option.label === answers[question.question]) ? '' : answers[question.question] ?? ''}
            onChangeText={text => setAnswers(current => ({ ...current, [question.question]: text }))}
            style={[styles.input, { color: palette.ink, borderColor: palette.line, backgroundColor: palette.surface }]} />
        </View>
      ))}
      {canAnswer ? (
        <View style={styles.actions}>
          <View style={{ flex: 1 }}>
            <Button label={attention.kind === 'question' ? 'Decline' : 'Deny'} kind="danger" disabled={busy} onPress={() => { tap(); onDecide(false) }} />
          </View>
          <View style={{ flex: 1.45 }}>
            {attention.kind === 'question'
              ? <Button label="Answer" disabled={busy || !complete || !onAnswer} onPress={() => { tap(); onAnswer?.(answers) }} />
              : <Button label="Allow once" disabled={busy} onPress={() => { tap(); onDecide(true) }} />}
          </View>
        </View>
      ) : <Text style={{ color: palette.muted }}>This phone may not answer requests. Answer it on your computer.</Text>}
      {(!heading || !!attention.deadline) && <Text style={{ color: palette.muted, fontSize: 13 }}>
        {attention.deadline
          ? `Refused automatically in ${(left => `${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`)(Math.max(0, attention.deadline - now))} if nobody answers.`
          : `Waiting for an answer for ${waited(now - attention.askedAt)}.`}
      </Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 22, paddingHorizontal: 17, paddingBottom: 15, gap: 7 },
  kind: { fontSize: 15, fontWeight: '600' },
  title: { fontSize: 19, letterSpacing: -0.45, fontWeight: '600' },
  detail: { fontFamily: 'Menlo', fontSize: 13, padding: 8, borderRadius: 6 },
  question: { gap: 8 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 15 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 5 },
})
