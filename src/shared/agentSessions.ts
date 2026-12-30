/**
 * Sessions agents start and message themselves (WORK `agent-sessions`): the
 * words Ambio puts around what one session sends another. The agent reads all
 * of it; the person sees who sent it and what they wrote.
 */
import { answersLine, questionAnswers } from './agentQuestions.ts'
import { isTaskWake } from './backgroundTasks.ts'
import { isResumeMessage } from './agentResume.ts'
import { forkedRequest } from './conversationFork.ts'
import { readLeadMessage } from './teamTasks.ts'

/** One session another one started. Ids are the host's (`chat:<id>` for Ambio chat). */
export interface SessionLink {
  id: string
  parentId: string
  startedAt: number
  /** The agent it was started with. Absent from links an older Ambio kept. */
  client?: string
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
  // Some clients record what they were told with its line breaks folded away.
  const head = text.match(/^<ambio-session id="([^"]*)" title="([^"]*)">\s[\s\S]*?<\/ambio-session>\s+/)
  if (!head) return { text }
  return { text: text.slice(head[0].length), from: { id: head[1], title: head[2] } }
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

/** How a session came to its news, as `sessionNews` writes it. */
const HEAD = /^### (.+)\n(.+) \(session ([^\s()]+)\)$/gm
/** One line of news as some clients record it, its line breaks folded away. */
const FOLDED_HEAD = /### ((?:(?!### ).){1,300}?) ((?:It |Its turn |The person )[^#]{1,120}?\.) \(session ([^\s()]+)\)/g

/** The sessions a turn of news is about, and how each came to it. */
export function sessionNewsItems(text: string): SessionNews[] {
  if (!isSessionNews(text)) return []
  return [...text.matchAll(text.includes('\n') ? HEAD : FOLDED_HEAD)].map(([, title, words, id]) => ({ id, title, words }))
}

/** The news without what each session said, which its own conversation holds. */
export const sessionNewsHeads = (text: string): string =>
  [NEWS_OPENER, ...sessionNewsItems(text).map(item => `### ${item.title}\n${item.words} (session ${item.id})`)].join('\n\n')

/** How it came to its news, after its name: "its turn ended". A turn that ended may have finished nothing. */
function sessionNewsWords({ words }: Pick<SessionNews, 'words'>): string {
  const said = words === 'It finished.' ? 'Its turn ended.' : words
  return `${said[0].toLowerCase()}${said.slice(1)}`.replace(/\.$/, '')
}

/** The person's answer to a card their agent waited on, which comes back to it the same way. It is no other session's news. */
export const CARD_ANSWERS = { allowed: 'The person allowed it.', denied: 'The person said no.', failed: 'The person allowed it, but it failed.' } as const

/** One line of news in its parts: the words before the name, the name, and those after it. */
export function sessionNewsParts({ title, words }: Pick<SessionNews, 'title' | 'words'>): { before: string; title: string; after: string } {
  if (words === CARD_ANSWERS.allowed) return { before: 'You allowed:', title, after: '' }
  if (words === CARD_ANSWERS.denied) return { before: 'You declined:', title, after: '' }
  if (words === CARD_ANSWERS.failed) return { before: 'You allowed:', title, after: ', but it failed' }
  return { before: 'Update from', title, after: `: ${sessionNewsWords({ words })}` }
}

/** The same turn in one line, for the person: each session and what became of it. */
export function sessionNewsLine(text: string): string {
  return sessionNewsItems(text).map(sessionNewsParts).map(({ before, title, after }) => `${before} ${title}${after}.`).join(' ') || 'Update from another session.'
}

/** A turn nobody wrote, as the one line that says what began it: a finished background task, a usage reset, or news from other sessions. */
export const turnNotice = (text: string): string | undefined => isTaskWake(text) ? text
  : isResumeMessage(text) ? 'Continued where it left off after running out of usage.' : isSessionNews(text) ? sessionNewsLine(text) : undefined

/** What was said in a message, without what Ambio put around it. `lead`: a team's lead wrote it, to the agent doing its task. */
export function saidRequest(text: string): { text: string; forked: boolean; from?: SessionSender; lead?: { tookOver?: string } } {
  const { text: said, forked } = forkedRequest(text)
  const answers = questionAnswers(said)
  if (answers) return { text: answersLine(answers), forked }
  const brief = readLeadMessage(said)
  if (brief) return { text: brief.text, forked, lead: brief.tookOver ? { tookOver: brief.tookOver } : {} }
  return { ...sessionRequest(said), forked }
}
