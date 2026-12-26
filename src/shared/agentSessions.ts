/**
 * Sessions agents start and message themselves (WORK `agent-sessions`): the
 * words Ambio puts around what one session sends another. The agent reads all
 * of it; the person sees who sent it and what they wrote.
 */
import { answersLine, questionAnswers } from './agentQuestions.ts'
import { isTaskWake } from './backgroundTasks.ts'
import { forkedRequest } from './conversationFork.ts'
import { readLeadMessage } from './teamTasks.ts'

/** One session another one started. Ids are the host's (`chat:<id>` for Ambio chat). */
export interface SessionLink {
  id: string
  parentId: string
  startedAt: number
}

const OPEN = '<ambio-session '
const CLOSE = '</ambio-session>\n\n'
const attribute = (value: string) => value.replace(/["<>&\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()

export interface SessionSender { id: string; title: string }

/** A message from one session to another. `reports`: the receiver's final answer goes back to the sender. */
export function sessionMessage(from: SessionSender, text: string, reports: boolean): string {
  const title = attribute(from.title) || 'Untitled'
  return `${OPEN}id="${attribute(from.id)}" title="${title}">\nAnother Ambio session in this project, "${title}", sent you this for the person you both work for.${
    reports ? ' Your final answer goes back to it when your turn ends, so end with what you did or found, the files you changed and what is left.' : ''}\n${CLOSE}${text}`
}

/** What a conversation is called until it has a title: the first line that was asked. */
export const requestTitle = (text: string) => saidRequest(text).text.split(/\r?\n/).find(line => line.trim())?.trim().slice(0, 70)

/** A message as the person reads it, and the session that sent it. */
export function sessionRequest(text: string): { text: string; from?: SessionSender } {
  if (!text.startsWith(OPEN)) return { text }
  const end = text.indexOf(CLOSE)
  const head = text.slice(0, text.indexOf('\n')).match(/^<ambio-session id="([^"]*)" title="([^"]*)">$/)
  if (end < 0 || !head) return { text }
  return { text: text.slice(end + CLOSE.length), from: { id: head[1], title: head[2] } }
}

export interface SessionNews { id: string; title: string; words: string; body?: string }

const NEWS_OPENER = 'News from other sessions.'

/** What came of the sessions this one started, as the turn that tells it. */
export const sessionNews = (news: readonly SessionNews[]) => [
  NEWS_OPENER,
  ...news.map(item => `### ${attribute(item.title) || 'Untitled'}\n${attribute(item.words)} (session ${item.id})${item.body ? `\n${item.body}` : ''}`),
  'Check what it says before you rely on it, then carry on or tell the person.',
].join('\n\n')

export const isSessionNews = (text: string | undefined) => !!text && text.startsWith(NEWS_OPENER)

/** The same turn in one line, for the person: each session and how it ended. */
export function sessionNewsLine(text: string): string {
  const lines = text.split('\n')
  const said = lines.flatMap((line, index) => {
    // Only a heading this file wrote: its next line names the session.
    const how = line.startsWith('### ') && lines[index + 1]?.match(/^(.*) \(session [^\s()]+\)$/)
    return how ? [`${line.slice(4)}: ${how[1]}`] : []
  })
  return said.join(' ') || 'News from another session.'
}

/** A turn nobody wrote, as the one line that says what began it: a finished background task, or news from other sessions. */
export const turnNotice = (text: string): string | undefined => isTaskWake(text) ? text : isSessionNews(text) ? sessionNewsLine(text) : undefined

/** What was said in a message, without what Ambio put around it. `lead`: a team's lead wrote it, to the agent doing its task. */
export function saidRequest(text: string): { text: string; forked: boolean; from?: SessionSender; lead?: { tookOver?: string } } {
  const { text: said, forked } = forkedRequest(text)
  const answers = questionAnswers(said)
  if (answers) return { text: answersLine(answers), forked }
  const brief = readLeadMessage(said)
  if (brief) return { text: brief.text, forked, lead: brief.tookOver ? { tookOver: brief.tookOver } : {} }
  return { ...sessionRequest(said), forked }
}
