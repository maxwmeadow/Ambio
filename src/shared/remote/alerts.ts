/**
 * What a phone is notified about, and in what words (docs/REMOTE_AND_MOBILE_PLAN.md
 * §8.4). The computer decides, because only it has the state; the words travel
 * sealed with a key only that phone and that computer hold, so the relay and
 * Apple see the kind of alert and nothing else.
 */
import type { AgentFailure } from '../agentFailure.ts'
import { agentName } from '../agentDelivery.ts'
import type { Attention, ConversationSummary, TurnOutcome } from './changes.ts'
import { singleQuestion } from './liveInbox.ts'

export type AlertKind = 'waiting' | 'finished' | 'failed'
/** The kinds a phone wants. */
export type AlertChoices = Record<AlertKind, boolean>
export const ALERT_CHOICES: AlertChoices = { waiting: true, finished: true, failed: true }

export function readAlertChoices(value: unknown): AlertChoices {
  const given = (value && typeof value === 'object' ? value : {}) as Partial<AlertChoices>
  return { waiting: given.waiting !== false, finished: given.finished !== false, failed: given.failed !== false }
}

/** What the phone shows once it has opened the seal. Without a conversation, tapping it opens the list. */
export interface AlertText {
  title: string
  subtitle?: string
  body: string
  host: string
  workspace?: string
  conversation?: string
}

/** One thing worth an alert, and what it was about. */
export interface AlertEvent {
  kind: AlertKind
  summary: ConversationSummary
  request?: Attention
  answer?: string
  /** Why a turn failed. */
  failure?: AgentFailure
}

/** The kind a turn's end is, if it is worth an alert: a person who stopped a turn knows. */
export function endedAlert(outcome: TurnOutcome): AlertKind | undefined {
  if (outcome === 'completed') return 'finished'
  return outcome === 'failed' || outcome === 'launch-failed' ? 'failed' : undefined
}

/** One line of at most `most` letters, ending at a word. APNs carries 4 KB: every line is kept well inside it, sealed and encoded. */
export const cut = (text: string, most: number) => {
  const line = text.replace(/\s+/g, ' ').trim()
  const letters = [...line]
  if (letters.length <= most) return line
  const kept = letters.slice(0, most - 1).join('')
  const word = letters[most - 1] === ' ' ? kept : kept.replace(/\s+\S{0,24}$/, '')
  return word.trimEnd() + '…'
}

/** The first thing a reply says, without its Markdown. */
export function firstWords(markdown: string): string {
  const paragraph = markdown.replace(/```[\s\S]*?(```|$)/g, '').split(/\n\s*\n/)
    .map(part => part.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '').replace(/[*`]|__/g, '').trim())
    .find(part => part && !part.startsWith('|') && !/^[-_ ]+$/.test(part))
  return paragraph ?? ''
}

/** What the alert says happened, in one sentence, naming the agent unless its reply speaks for it. */
export function alertWords({ kind, summary, request, answer, failure }: AlertEvent): string {
  const agent = agentName(summary.client)
  if (kind === 'waiting') {
    if (request?.kind === 'permission') return `${agent} needs your approval: ${request.title}`
    const question = request && singleQuestion(request)?.question
    return question ? `${agent} asks: ${question}` : `${agent} has questions for you.`
  }
  if (kind === 'failed') return failure?.class === 'usage_limit' ? `${agent} ran out of usage.` : `${agent} couldn’t finish.`
  return (answer && firstWords(answer)) || `${agent} finished.`
}

/** The alert for what happened since the last one: about one conversation, or a count of several. */
export function alertText(events: AlertEvent[], host: string, project: (workspaceId: string) => string | undefined): { kind: AlertKind; text: AlertText } | undefined {
  // The one that needs the person most, then the latest, speaks for its conversation.
  const weight: Record<AlertKind, number> = { finished: 0, failed: 1, waiting: 2 }
  const byConversation = new Map<string, AlertEvent>()
  for (const event of events) {
    const known = byConversation.get(event.summary.id)
    if (!known || weight[event.kind] >= weight[known.kind]) byConversation.set(event.summary.id, event)
  }
  const list = [...byConversation.values()].sort((a, b) => weight[b.kind] - weight[a.kind])
  const [first] = list
  if (!first) return
  if (list.length === 1) {
    const name = project(first.summary.workspaceId)
    return { kind: first.kind, text: {
      title: cut(first.summary.title || 'Conversation', 80), ...(name ? { subtitle: cut(name, 60) } : {}), body: cut(alertWords(first), 240),
      host, workspace: first.summary.workspaceId, conversation: first.summary.id,
    } }
  }
  const count = (kind: AlertKind) => list.filter(event => event.kind === kind).length
  const waiting = count('waiting')
  const parts = [waiting && (waiting === 1 ? '1 needs you' : `${waiting} need you`), count('finished') && `${count('finished')} finished`, count('failed') && `${count('failed')} couldn’t finish`]
  return { kind: first.kind, text: { title: `${list.length} conversations`, body: parts.filter(Boolean).join(', '), host } }
}
