import { useState } from 'react'
import { LEFT_TO_AGENT, QUESTION_ANSWER_MAX, receiptLine, type PinnedQuestion, type QuestionAnswer } from '../../shared/agentQuestions'
import { answerQuestion } from '../store/agentQuestionStore'
import '../styles/pinnedQuestion.css'

/** The ways to answer: one press on a choice, or the person's own words. Used on the map and in the conversation. */
export function QuestionAnswers({ question, tabbable = true }: { question: PinnedQuestion; tabbable?: boolean }) {
  const [own, setOwn] = useState('')
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState('')
  const tabIndex = tabbable ? undefined : -1
  const send = async (answer: string) => {
    if (sending) return
    setSending(true); setProblem('')
    try { await answerQuestion(question, answer) } catch { setProblem('Your answer could not be saved. Try again.') } finally { setSending(false) }
  }
  return <form className="ambio-pinned__answers" onSubmit={event => { event.preventDefault(); if (own.trim()) void send(own.trim()) }}>
    {question.options.map(option => <button key={option.label} type="button" className="ambio-pinned__option" disabled={sending} tabIndex={tabIndex} onClick={() => { void send(option.label) }}>
      {option.label}{option.description && <small>{option.description}</small>}
    </button>)}
    <div className="ambio-pinned__own">
      <input type="text" value={own} maxLength={QUESTION_ANSWER_MAX} disabled={sending} tabIndex={tabIndex} aria-label={`Your answer: ${question.question}`}
        placeholder={question.options.length ? 'Or answer in your own words…' : 'Your answer…'} onChange={event => setOwn(event.target.value)} />
      {own.trim() && <button type="submit" disabled={sending} tabIndex={tabIndex}>Send</button>}
    </div>
    {problem && <p role="alert">{problem}</p>}
    <div className="ambio-pinned__meanwhile">
      {question.meanwhile && <span>{question.meanwhile.replace(/[.\s]+$/, '')} until you answer.</span>}
      <button type="button" disabled={sending} tabIndex={tabIndex} onClick={() => { void send('') }}>You decide</button>
    </div>
  </form>
}

/** A question the agent carries on without, in its conversation. */
export function PinnedQuestionCard({ question, onShow }: { question: PinnedQuestion; onShow?: () => void }) {
  return <section className="ambio-pinned" role="group" aria-label={`Question${question.about ? ` on ${question.about.name}` : ''}: ${question.question}`}>
    <header>{question.about
      ? <>{question.agent} asks on {onShow ? <button type="button" title="Show it" onClick={onShow}>{question.about.name}</button> : question.about.name}</>
      : `${question.agent} asks`}</header>
    <strong>{question.question}</strong>
    <QuestionAnswers question={question} />
  </section>
}

/** Drawn once the agent has the answer. */
export function ReceivedMark({ label }: { label: string }) {
  return <svg className="ambio-received" viewBox="0 0 14 14" width="13" height="13" role="img" aria-label={label}><title>{label}</title><path d="m2.5 7.4 3 3 6-6.6" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
}

/** What was asked and what the person answered, checked once the agent has it. The record that stays in the conversation. */
export function AnswerRecord({ answer, agent, status, received = true }: { answer: QuestionAnswer; agent: string; status?: string; received?: boolean }) {
  const receipt = status ?? receiptLine({ state: 'received', agent })
  return <div className="ambio-pinned-answer" data-received={received || undefined} title={received ? undefined : receipt}>
    <span>{answer.question}</span>
    <strong>{answer.answer || LEFT_TO_AGENT}{received && <ReceivedMark label={receipt} />}</strong>
  </div>
}

/** An answer the transcript does not hold yet. */
export function PendingAnswer({ question }: { question: PinnedQuestion }) {
  return <AnswerRecord agent={question.agent} received={question.state === 'received'} status={receiptLine(question)}
    answer={{ id: question.id, question: question.question, answer: question.answer ?? '' }} />
}
