import type { AgentQuestion, Attention, ConversationSummary } from './changes.ts'
import type { ConversationState } from './projection.ts'
import { standing } from './inbox.ts'
import { remoteWorkItems, turnWork } from '../turnPresentation.ts'
import { activityRows } from './activity.ts'

export type Session = ConversationSummary & { hostId: string }
export type Placement = 'pinned' | 'archived'
export const sessionKey = (item: Session) => JSON.stringify([item.hostId, item.workspaceId, item.id])

/** Filing applies to this turn only. A new turn or the end of a running turn resurfaces it. */
export function archiveStamp(item: ConversationSummary) {
  return item.activeTurnId ? 'turn:' + item.activeTurnId : 'ended:' + (item.lastEndedAt ?? item.updatedAt)
}

/** A question always takes priority, even in an archived conversation. */
export function homeSections(items: Session[], placement: (item: Session) => Placement | undefined) {
  const needs: Session[] = [], working: Session[] = [], pinned: Session[] = [], recent: Session[] = [], archived: Session[] = []
  for (const item of items) {
    const { tone } = standing(item)
    const saved = placement(item)
    if (tone === 'attention') needs.push(item)
    else if (saved === 'archived') archived.push(item)
    else if (tone === 'working') working.push(item)
    else if (saved === 'pinned') pinned.push(item)
    else recent.push(item)
  }
  working.sort((a, b) => Number(placement(b) === 'pinned') - Number(placement(a) === 'pinned'))
  return {
    archived,
    sections: [
      { key: 'needs', title: 'Needs you', data: needs },
      { key: 'working', title: 'Working', data: working },
      { key: 'pinned', title: 'Pinned', data: pinned },
      { key: 'recent', title: 'Recent', data: recent },
    ].filter(section => section.data.length),
  }
}

/** One tap is a whole answer. Multi-part and multi-select requests need the full form. */
export function singleQuestion(request: Attention): AgentQuestion | undefined {
  const questions = request.questions
  if (request.kind !== 'question' || questions?.length !== 1) return
  const [question] = questions
  if (!question.multiSelect && question.question.trim() && question.question.length <= 2000) return question
}

export function answerRequest(conversationId: string, request: Attention, text: string) {
  const question = singleQuestion(request)
  if (!question || !text.trim() || text.length > 10_000 || (request.conversationId && request.conversationId !== conversationId)) return
  return { conversationId, attentionId: request.id, answers: { [question.question]: text } }
}

/** A feed change and a transcript can arrive in either order. Never borrow a previous turn's clock. */
export function liveActivity(summary: ConversationSummary, state?: ConversationState) {
  const turn = state?.turns.at(-1)
  if (!state || state.summary.id !== summary.id || !turn || turn.ended || turn.id !== summary.activeTurnId) return
  const work = turnWork(remoteWorkItems(turn.items), { settling: true })
  const rows = activityRows(work, turn.rootPath, true)
  const active = rows.findLast(row => row.state === 'live' || row.state === 'waiting')
  return { start: turn.at, label: summary.status === 'running' ? active?.label : undefined }
}
