import { useEffect, useState } from 'react'
import { StyleSheet, Text, TextInput, View } from 'react-native'
import type { Attention } from '@shared/remote/changes.ts'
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
export function AttentionCard({ attention, canAnswer, busy, onDecide, onAnswer }: {
  attention: Attention
  canAnswer: boolean
  busy: boolean
  onDecide: (allow: boolean) => void
  onAnswer: (answers: Record<string, string>) => void
}) {
  const palette = usePalette()
  const now = useNow(attention.deadline ? 1000 : 30_000)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const questions = attention.questions ?? []
  const complete = questions.every(question => answers[question.question]?.trim())
  return (
    <View accessibilityLabel={`${attention.kind === 'question' ? 'Question' : 'Permission request'}: ${attention.title}`}
      style={[styles.card, { backgroundColor: palette.warningSurface, borderColor: palette.warning }]}>
      <Text style={[styles.kind, { color: palette.warning }]}>{attention.kind === 'question' ? 'The agent asks' : 'The agent wants to'}</Text>
      <Text style={[styles.title, { color: palette.ink }]}>{attention.title}</Text>
      {!!attention.detail && <Text selectable style={[styles.detail, { color: palette.ink, backgroundColor: palette.surface }]}>{attention.detail}</Text>}
      {questions.map(question => (
        <View key={question.question} style={styles.question}>
          <Text style={{ color: palette.ink, fontWeight: '600' }}>{question.question}</Text>
          <View style={styles.options}>
            {(question.options ?? []).map(option => (
              <Button key={option.label} label={option.label} kind={answers[question.question] === option.label ? 'primary' : 'secondary'}
                disabled={!canAnswer || busy} onPress={() => setAnswers(current => ({ ...current, [question.question]: option.label }))} />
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
          {attention.kind === 'question'
            ? <Button label="Answer" disabled={busy || !complete} onPress={() => onAnswer(answers)} />
            : <Button label="Allow" disabled={busy} onPress={() => onDecide(true)} />}
          <Button label={attention.kind === 'question' ? 'Decline' : 'Deny'} kind="danger" disabled={busy} onPress={() => onDecide(false)} />
        </View>
      ) : <Text style={{ color: palette.muted }}>This phone may not answer requests. Answer it on your computer.</Text>}
      <Text style={{ color: palette.muted }}>
        {attention.deadline
          ? `Refused automatically in ${(left => `${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`)(Math.max(0, attention.deadline - now))} if nobody answers.`
          : `Waiting for an answer for ${waited(now - attention.askedAt)}.`}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 12, padding: 14, gap: 10 },
  kind: { fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 },
  title: { fontSize: 17, fontWeight: '600' },
  detail: { fontFamily: 'Menlo', fontSize: 13, padding: 8, borderRadius: 6 },
  question: { gap: 8 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 15 },
  actions: { flexDirection: 'row', gap: 10 },
})
