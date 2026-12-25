import { useEffect, useRef, useState } from 'react'
import type { ChatPart, ChatSnapshot } from '../../shared/agentChat'
import type { AgentFileOperation, AgentFileStep } from '../../shared/agentFileActivity'
import type { PinnedQuestion } from '../../shared/agentQuestions'
import { TUTORIAL_ASK, TUTORIAL_CHECKOUT_FILES, TUTORIAL_PROJECT_ID, TUTORIAL_QUESTION } from '../../shared/tutorial'
import { pinLocalQuestion } from '../store/agentQuestionStore'
import { useGraphStore } from '../store/graphStore'
import { useTutorialStore } from '../store/tutorialStore'

const THREAD = 'harbor-tutorial'
const AGENT = 'tutorial'
const ANSWER = 'The checkout route calls `placeOrder`. It prices the cart, charges the card, saves the order, and sends the receipt. In the practice edit, I clarified that `priceLines` rounds tax on each line before summing the order.'

/** What the agent did with the answer to the question it pinned; undefined while there is none. */
function outcome(answer: string | undefined): string {
  if (answer === undefined) return 'I kept the comment short.'
  if (!answer) return 'You left the comment to me, so I kept it short.'
  if (answer === TUTORIAL_ASK.options[0].label) return 'You asked for the reason, so the comment also says that a line can only be charged in whole cents.'
  if (answer === TUTORIAL_ASK.options[1].label) return 'You chose to keep it short, so the comment only says what the code does.'
  return `You answered “${answer}”. In your own project the agent would now work that in.`
}

type Beat =
  | { kind: 'ask'; duration: number }
  | { kind: 'thought'; text: string; duration: number }
  | { kind: 'file'; operation: AgentFileOperation; path: string; text: string; duration: number }

const BEATS: Beat[] = [
  { kind: 'thought', text: 'I’ll follow the request from the API to the code that prices the cart.', duration: 1300 },
  { kind: 'file', operation: 'read', path: TUTORIAL_CHECKOUT_FILES[0], text: 'Found the checkout handler and its call to placeOrder.', duration: 1900 },
  { kind: 'file', operation: 'read', path: TUTORIAL_CHECKOUT_FILES[1], text: 'placeOrder calls priceLines before charging the card and saving the order.', duration: 2000 },
  { kind: 'thought', text: 'The rounding happens in pricing.ts. I’ll clarify that the function rounds tax on each line before it sums the order.', duration: 2370 },
  { kind: 'ask', duration: 2600 },
  { kind: 'file', operation: 'edit', path: TUTORIAL_CHECKOUT_FILES[2], text: 'Comment preview: Round tax on each line, then sum the line totals.', duration: 2400 },
  { kind: 'file', operation: 'read', path: TUTORIAL_CHECKOUT_FILES[3], text: 'Confirmed where the completed order is saved.', duration: 1850 },
]

const PRACTICE_DURATION = BEATS.reduce((total, beat) => total + beat.duration, 0)

function part(beat: Beat, index: number, running: boolean): ChatPart {
  const id = `${THREAD}-${index}`
  if (beat.kind === 'ask') return { id, kind: 'text', text: `I pinned a question to ${TUTORIAL_ASK.system}. I’ll keep the comment short until you answer.` }
  return beat.kind === 'thought'
    ? { id, kind: 'reasoning', text: beat.text, live: running }
    : { id, kind: 'tool', tool: `${beat.operation === 'read' ? 'Read' : 'Edit'} ${beat.path}`,
        state: running ? 'running' : 'completed', text: running ? '' : beat.text,
        fileTargets: [{ path: beat.path, operation: beat.operation }] }
}

function finishParts(answer: string | undefined): ChatPart[] {
  return [...BEATS.map((beat, index) => part(beat, index, false)), { id: `${THREAD}-answer`, kind: 'text', text: ANSWER },
    { id: `${THREAD}-outcome`, kind: 'text', text: outcome(answer) }]
}

/** Feed a local lesson into the normal conversation transcript and file activity. */
export function useTutorialChat(enabled: boolean, rootPath: string) {
  const completed = useTutorialStore(state => !!state.practiced.agent)
  const [startedAt, setStartedAt] = useState<number>()
  const [beat, setBeat] = useState(0)
  // What the person said to the pinned question; undefined until they do.
  const [answer, setAnswer] = useState<string>()
  const timer = useRef<number>()
  const unpin = useRef<() => void>()
  const started = useRef(false)

  useEffect(() => {
    if (!enabled) return
    return () => {
      window.clearTimeout(timer.current)
      started.current = false
      setStartedAt(undefined)
      setBeat(0)
      setAnswer(undefined)
      unpin.current?.()
      unpin.current = undefined
      useGraphStore.setState(graph => ({
        agentCursors: Object.fromEntries(Object.entries(graph.agentCursors).filter(([id]) => id !== `thread:${THREAD}`)),
        agentAttention: Object.fromEntries(Object.entries(graph.agentAttention).filter(([, mark]) => mark.step?.threadId !== THREAD)),
        agentFileSteps: graph.agentFileSteps.filter(step => step.threadId !== THREAD),
      }))
    }
  }, [enabled])

  const send = () => {
    if (!enabled || started.current || completed) return
    started.current = true
    setStartedAt(Date.now())
    const publish = (itemId: string, update: Partial<AgentFileStep>) => {
      useGraphStore.getState().performAgentFileStep({
        workspaceId: TUTORIAL_PROJECT_ID, rootPath, agent: AGENT, threadId: THREAD,
        itemId, at: Date.now(), targets: [], ...update,
      })
    }
    const ask = () => {
      const graph = useGraphStore.getState()
      const system = graph.systems.find(item => item.name === TUTORIAL_ASK.system)
      if (!system) return
      let received: number | undefined
      const question: PinnedQuestion = {
        id: `${THREAD}-question`, workspaceId: TUTORIAL_PROJECT_ID, threadId: THREAD, client: AGENT, agent: 'Tutorial',
        question: TUTORIAL_ASK.question, options: [...TUTORIAL_ASK.options], meanwhile: TUTORIAL_ASK.meanwhile,
        about: { kind: 'system', id: system.id, name: system.name }, askedAt: Date.now(), state: 'open',
      }
      const update = pinLocalQuestion(question, said => {
        update({ state: 'sending', answer: said, answeredAt: Date.now() })
        received = window.setTimeout(() => { update({ state: 'received' }); setAnswer(said) }, 600)
      })
      unpin.current = () => { window.clearTimeout(received); update(null) }
    }
    const play = (index: number) => {
      const next = BEATS[index]
      if (!next) {
        publish('done', { ended: true })
        useTutorialStore.getState().completePractice('agent')
        return
      }
      setBeat(index)
      const id = `${THREAD}-${index}`
      const file = next.kind === 'file' ? useGraphStore.getState().files.find(item => item.relPath === next.path) : undefined
      const targets = file && next.kind === 'file' ? [{ path: file.path, operation: next.operation }] : []
      if (next.kind === 'thought') publish(id, { thought: next.text })
      else if (next.kind === 'ask') ask()
      else publish(id, { targets, phase: 'running' })
      timer.current = window.setTimeout(() => {
        if (next.kind === 'file') publish(id, { targets })
        play(index + 1)
      }, next.duration)
    }
    play(0)
  }

  const sent = enabled && (startedAt !== undefined || completed)
  const running = sent && !completed
  const at = startedAt ?? 0
  const snapshot: ChatSnapshot | null = sent ? {
    conversation: { id: THREAD, workspaceId: TUTORIAL_PROJECT_ID, rootPath, providerId: AGENT, model: AGENT,
      title: TUTORIAL_QUESTION, plan: false, state: running ? 'working' : 'idle', createdAt: at, updatedAt: at },
    messages: [
      { id: `${THREAD}-prompt`, role: 'user', createdAt: at, parts: [{ id: 'prompt', kind: 'text', text: TUTORIAL_QUESTION }] },
      { id: `${THREAD}-reply`, role: 'assistant', completedAt: completed ? at + PRACTICE_DURATION : undefined, parts: completed ? finishParts(answer) : BEATS.slice(0, beat + 1).map((item, index) => part(item, index, index === beat)) },
    ],
    approvals: [], questions: [],
  } : null
  return { snapshot, running, sent, send }
}
