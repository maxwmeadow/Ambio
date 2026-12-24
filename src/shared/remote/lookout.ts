import type { Attention, TurnItem, TurnOutcome } from './changes.ts'
import { answerRequest, singleQuestion } from './liveInbox.ts'
import type { ConversationState } from './projection.ts'

/** A small, closed vocabulary. Never forward command lines, filenames or model output. */
export type Phase = 'working' | 'reading' | 'editing' | 'testing' | 'command' | 'search' |
  'waiting' | 'sent' | 'done' | 'failed' | 'stopped'
export interface LookoutUpdate {
  phase: Phase
  at: number
  prompt?: { id: string; question: string; choices: string[]; deadline?: number }
}

export function workPhase(item?: TurnItem): Phase {
  const tool = item?.tool
  if (!tool || /^(completed|failed|done|error|success)$/i.test(tool.status ?? '')) return 'working'
  if (/edit|write|patch/i.test(tool.name)) return 'editing'
  if (/search|grep|glob/i.test(tool.name)) return 'search'
  if (/read|view|list/i.test(tool.name)) return 'reading'
  if (/shell|exec|bash|terminal|command/i.test(tool.name)) {
    return /\b(test|vitest|pytest|jest|xcodebuild test)\b/i.test(tool.input || item?.text || '') ? 'testing' : 'command'
  }
  return 'working'
}

export function finalPhase(outcome?: TurnOutcome): Phase {
  if (outcome === 'completed') return 'done'
  return outcome === 'failed' || outcome === 'launch-failed' ? 'failed' : 'stopped'
}

export function waitingUpdate(attention: Attention[], preview: boolean, now: number): LookoutUpdate | undefined {
  const requests = attention.filter(item => (item.kind === 'permission' || item.kind === 'question') && !item.pinned)
  const request = requests[0]
  if (!request) return
  const waiting: LookoutUpdate = { phase: 'waiting', at: request.askedAt }
  const question = singleQuestion(request)
  if (!preview || requests.length !== 1 || !question || (request.deadline && request.deadline <= now) ||
    request.id.length > 128 || question.question.length > 76 || question.question.includes('\n')) return waiting
  const options = question.options ?? []
  // Descriptions matter. Never let a truncated option stand for a more complicated decision.
  const choices = options.length <= 2 && options.every(option =>
    !option.description && option.label.trim() && option.label.length <= 16 && !option.label.includes('\n'))
    ? options.map(option => option.label) : []
  return { ...waiting, prompt: { id: request.id, question: question.question, choices, deadline: request.deadline } }
}

export function lookoutUpdate(state: ConversationState, turnId: string, preview: boolean, now: number): LookoutUpdate {
  const turn = state.turns.findLast(item => item.id === turnId)
  if (!turn || turn.ended || state.summary.activeTurnId !== turnId) {
    return { phase: finalPhase(turn?.ended?.outcome), at: turn?.ended?.at ?? now }
  }
  return waitingUpdate(state.attention, preview, now) ?? { phase: workPhase(turn.items.at(-1)), at: turn.at }
}

export const finishedActivity = (phase: Phase) => phase === 'done' || phase === 'failed' || phase === 'stopped'

/** A valid activity link may still point to an obsolete turn or changed options. */
export function suggestedAnswer(state: ConversationState | undefined,
  target: { workspace: string; conversation: string; turn: string },
  reply: { request: string; question: string; choice?: string }, now: number) {
  if (!reply.choice || !state || state.summary.id !== target.conversation ||
      state.summary.workspaceId !== target.workspace || state.summary.activeTurnId !== target.turn) return
  const prompt = waitingUpdate(state.attention, true, now)?.prompt
  const request = state.attention.find(entry => entry.id === reply.request && entry.workspaceId === target.workspace)
  if (!request || prompt?.id !== request.id || prompt.question !== reply.question || !prompt.choices.includes(reply.choice)) return
  return answerRequest(target.conversation, request, reply.choice)
}
