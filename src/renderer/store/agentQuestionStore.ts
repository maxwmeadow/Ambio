import { useEffect } from 'react'
import { create } from 'zustand'
import type { PinnedQuestion } from '../../shared/agentQuestions.ts'
import { useGraphStore } from './graphStore.ts'

/**
 * Questions agents pinned and carry on from (electron/agentQuestions.ts), as
 * the map, the conversation and the lists show them. The main process owns
 * them; this is the open project's copy.
 */
interface AgentQuestionState {
  questions: PinnedQuestion[]
  /** The tag opened into a card on the map; one at a time. */
  openId: string | null
}

export const useAgentQuestionStore = create<AgentQuestionState>(() => ({ questions: [], openId: null }))

export const openQuestionTag = (id: string | null) => useAgentQuestionStore.setState({ openId: id })

/** Questions this window asked itself, by id, with who hears the answer. */
const local = new Map<string, (answer: string) => void>()

/** The person's answer; blank leaves it to the agent. */
export const answerQuestion = async (question: PinnedQuestion, answer: string): Promise<void> => {
  const hear = local.get(question.id)
  if (hear) hear(answer)
  else await window.ambio.answerAgentQuestion(question.workspaceId, question.id, answer)
}

/**
 * Pins a question no agent process asked: the tutorial's scripted turn. It is
 * shown and answered like any other, and never reaches the main process.
 * `hear` gets the answer; the returned update moves it on, null taking it away.
 */
export function pinLocalQuestion(question: PinnedQuestion, hear: (answer: string) => void): (patch: Partial<PinnedQuestion> | null) => void {
  local.set(question.id, hear)
  useAgentQuestionStore.setState(state => ({ questions: [...state.questions.filter(item => item.id !== question.id), question] }))
  useGraphStore.getState().showAgentAsking(question)
  return patch => {
    if (!patch) local.delete(question.id)
    useAgentQuestionStore.setState(state => ({
      questions: patch ? state.questions.map(item => item.id === question.id ? { ...item, ...patch } : item) : state.questions.filter(item => item.id !== question.id),
      openId: state.openId === question.id && (!patch || (patch.state && patch.state !== 'open')) ? null : state.openId,
    }))
  }
}

/** Keeps the open project's questions here. Mounted once, with the window. */
export function useAgentQuestionFeed(workspaceId: string): void {
  useEffect(() => {
    useAgentQuestionStore.setState({ questions: [], openId: null })
    if (!workspaceId || !window.ambio?.agentQuestions) return
    let live = true, told = false
    const show = (asked: PinnedQuestion[], arriving: boolean) => {
      const here = useAgentQuestionStore.getState().questions
      const known = new Set(here.map(item => item.id))
      const questions = [...asked, ...here.filter(item => local.has(item.id))]
      useAgentQuestionStore.setState(state => ({ questions, openId: questions.some(item => item.id === state.openId && item.state === 'open') ? state.openId : null }))
      // The agent goes to what it asks about, and leaves the tag there.
      if (arriving) for (const question of questions) if (question.state === 'open' && !known.has(question.id)) useGraphStore.getState().showAgentAsking(question)
    }
    const unsubscribe = window.ambio.onAgentQuestionsChanged(change => { if (live && change.workspaceId === workspaceId) { told = true; show(change.questions, true) } })
    void window.ambio.agentQuestions(workspaceId).then(items => { if (live && !told) show(items, false) }, () => {})
    return () => { live = false; unsubscribe() }
  }, [workspaceId])
}
