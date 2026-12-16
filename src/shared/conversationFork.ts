/**
 * A forked conversation's first message carries the conversation it was
 * forked from, up to the reply it was forked at, for the agent to read.
 * The person sees only what they wrote.
 */
const FORK_OPEN = 'This conversation continues from an earlier one. The earlier conversation, up to where it was continued from:\n\n<earlier-conversation>\n'
const FORK_CLOSE = '\n</earlier-conversation>\n\n'

export function forkedNote(transcript: string, text: string): string {
  return `${FORK_OPEN}${transcript}${FORK_CLOSE}${text}`
}

export function forkedRequest(text: string): { text: string; forked: boolean } {
  if (!text.startsWith(FORK_OPEN)) return { text, forked: false }
  const end = text.indexOf(FORK_CLOSE)
  return end < 0 ? { text, forked: false } : { text: text.slice(end + FORK_CLOSE.length), forked: true }
}

/** A conversation so far, as the next agent reads it when it is forked. */
export function forkTranscript(turns: Array<{ you: string; agent?: string; reply?: string }>): string {
  return turns.flatMap(turn => [`You: ${turn.you}`, ...(turn.reply ? [`${turn.agent || 'Agent'}: ${turn.reply}`] : [])]).join('\n\n')
}
