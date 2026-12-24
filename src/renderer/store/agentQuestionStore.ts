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

/** The person's answer; blank leaves it to the agent. */
export const answerQuestion = (question: PinnedQuestion, answer: string): Promise<void> =>
  window.ambio.answerAgentQuestion(question.workspaceId, question.id, answer)

/** Keeps the open project's questions here. Mounted once, with the window. */
export function useAgentQuestionFeed(workspaceId: string): void {
  useEffect(() => {
    useAgentQuestionStore.setState({ questions: [], openId: null })
    if (!workspaceId || !window.ambio?.agentQuestions) return
    let live = true, told = false
    const show = (questions: PinnedQuestion[], arriving: boolean) => {
      const known = new Set(useAgentQuestionStore.getState().questions.map(item => item.id))
      useAgentQuestionStore.setState(state => ({ questions, openId: questions.some(item => item.id === state.openId && item.state === 'open') ? state.openId : null }))
      // The agent goes to what it asks about, and leaves the tag there.
      if (arriving) for (const question of questions) if (question.state === 'open' && !known.has(question.id)) useGraphStore.getState().showAgentAsking(question)
    }
    const unsubscribe = window.ambio.onAgentQuestionsChanged(change => { if (live && change.workspaceId === workspaceId) { told = true; show(change.questions, true) } })
    void window.ambio.agentQuestions(workspaceId).then(items => { if (live && !told) show(items, false) }, () => {})
    return () => { live = false; unsubscribe() }
  }, [workspaceId])
}
