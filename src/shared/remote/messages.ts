import { saidRequest } from '../agentSessions.ts'
import { forkTranscript } from '../conversationFork.ts'
import type { TurnState } from './projection.ts'

export type Side = 'prompt' | 'answer'
export interface Message { id: string; side: Side; author: string; text: string }
export interface Fork { transcript: string; point: Message; initial: string }

export const messageKey = (message: Pick<Message, 'id' | 'side'>) => message.side + ':' + message.id

export function messagesOf(turn: TurnState, author: string): Message[] {
  const text = saidRequest(turn.request.text).text
  const answer = turn.ended?.answer?.trim()
  const result: Message[] = [{ id: turn.id, side: 'prompt', text, author: 'You' }]
  if (answer) result.push({ id: turn.id, side: 'answer', text: answer, author })
  return result
}

/** Match desktop. Editing a prompt excludes that turn, continuing an answer includes it. */
export function forkAt(turns: TurnState[], point: Message, label: (id: string) => string): Fork | undefined {
  const index = turns.findIndex(turn => turn.id === point.id)
  if (index < 0) return
  const prompt = point.side === 'prompt'
  const transcript = forkTranscript(turns.slice(0, prompt ? index : index + 1).map(turn => ({
    you: saidRequest(turn.request.text).text, agent: label(turn.route.client), reply: turn.ended?.answer?.trim(),
  })))
  return { transcript, point, initial: prompt ? point.text : '' }
}

export type Reply = Pick<Message, 'author' | 'text'>

export function withReply(text: string, reply?: Reply) {
  return reply ? '> ' + reply.author + ' wrote:\n> ' + reply.text.replace(/\r?\n/g, '\n> ') + '\n\n' + text.trim() : text.trim()
}

/** Sent quotes are ordinary Markdown on desktop and in the agent's context. */
export function splitReply(text: string): { body: string; quote?: Reply } {
  const end = text.indexOf('\n\n')
  if (end < 0) return { body: text }
  const [header, ...lines] = text.slice(0, end).split('\n')
  if (!header.startsWith('> ') || !header.endsWith(' wrote:') || !lines.length || lines.some(line => !line.startsWith('> '))) return { body: text }
  return { body: text.slice(end + 2), quote: { author: header.slice(2, -7), text: lines.map(line => line.slice(2)).join('\n') } }
}

/** Highlight a literal match in a short excerpt even for multi-page answers. */
export function findMessages(messages: Message[], query: string) {
  const term = query.trim().toLowerCase()
  if (!term) return []
  return messages.flatMap(message => {
    const at = message.text.toLowerCase().indexOf(term)
    if (at < 0) return []
    const end = at + term.length
    const before = (at > 42 ? '…' : '') + message.text.slice(Math.max(at - 42, 0), at)
    const after = message.text.slice(end, end + 80) + (end + 80 < message.text.length ? '…' : '')
    return [{ message, before, match: message.text.slice(at, end), after }]
  })
}

export const nearEnd = (content: number, viewport: number, offset: number) => content - viewport - offset <= 44
